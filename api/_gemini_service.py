import base64
import binascii
import json
import os
import re
import threading
import time
import urllib.error
import urllib.request


DEFAULT_MODEL = "gemini-3.5-flash-lite"
FALLBACK_MODELS = ("gemini-3.5-flash-lite", "gemini-3.8-flash", "gemini-flash-latest")
MODEL = os.environ.get("GEMINI_MODEL", DEFAULT_MODEL).strip() or DEFAULT_MODEL
MAX_REQUEST_BYTES = 700_000
MAX_IMAGE_BYTES = 512_000
MIN_REQUEST_INTERVAL_SECONDS = 1.8
ALLOWED_LETTERS = list("ABCDEFGHIJKLMNOPQRSTUVWXYZ")
last_request_by_client = {}
request_lock = threading.Lock()


class ApiError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def get_gemini_api_key():
    return (os.environ.get("GEMINI_API_KEY") or "").strip()


def decode_hand_image(payload):
    if not isinstance(payload, dict):
        raise ApiError(400, "Expected a JSON object containing an image.")

    image = payload.get("image")
    if not isinstance(image, str) or not image.startswith("data:image/jpeg;base64,"):
        raise ApiError(400, "Expected a base64-encoded JPEG hand crop.")

    try:
        image_bytes = base64.b64decode(image.partition(",")[2], validate=True)
    except (binascii.Error, ValueError):
        raise ApiError(400, "The hand image is not valid base64.") from None

    if not image_bytes or len(image_bytes) > MAX_IMAGE_BYTES:
        raise ApiError(413, "The cropped hand image is empty or too large.")
    if not image_bytes.startswith(b"\xff\xd8\xff"):
        raise ApiError(400, "The uploaded image is not a valid JPEG.")
    return image_bytes


def enforce_request_interval(client):
    now = time.monotonic()
    with request_lock:
        stale_clients = [
            key for key, seen_at in last_request_by_client.items()
            if now - seen_at > 60.0
        ]
        for key in stale_clients:
            del last_request_by_client[key]

        previous = last_request_by_client.get(client)
        if previous is not None and now - previous < MIN_REQUEST_INTERVAL_SECONDS:
            raise ApiError(429, "Scanning too quickly. Wait a moment and try again.")
        last_request_by_client[client] = now


def _extract_gemini_error_message(error):
    try:
        raw = error.read().decode("utf-8", errors="replace")
        data = json.loads(raw)
        message = data.get("error", {}).get("message")
        if isinstance(message, str) and message.strip():
            return message.strip()
    except (OSError, ValueError, AttributeError):
        pass
    return ""


def _extract_response_text(result):
    candidates = result.get("candidates")
    if not isinstance(candidates, list) or not candidates:
        block_reason = result.get("promptFeedback", {}).get("blockReason")
        if block_reason:
            raise ApiError(502, f"Gemini blocked the image request ({block_reason}).")
        raise ApiError(502, "Gemini returned no recognition candidates.")

    candidate = candidates[0]
    parts = candidate.get("content", {}).get("parts", [])
    text_chunks = [
        part["text"]
        for part in parts
        if isinstance(part, dict) and not part.get("thought") and isinstance(part.get("text"), str)
    ]
    combined = "".join(text_chunks).strip()
    if not combined:
        finish_reason = candidate.get("finishReason", "UNKNOWN")
        raise ApiError(502, f"Gemini returned an empty prediction ({finish_reason}).")
    return combined


def _build_generation_config(model_name):
    generation_config = {
        "maxOutputTokens": 256,
        "responseMimeType": "application/json",
        "responseSchema": {
            "type": "OBJECT",
            "properties": {
                "letter": {
                    "type": "STRING",
                    "enum": ALLOWED_LETTERS + ["NONE"],
                },
                "reason": {"type": "STRING"},
            },
            "required": ["letter", "reason"],
        },
    }
    if "gemini-2." in model_name:
        generation_config["temperature"] = 0
        if "gemini-2.5" in model_name:
            generation_config["thinkingConfig"] = {"thinkingBudget": 0}
    else:
        generation_config["thinkingConfig"] = {"thinkingLevel": "minimal"}
    return generation_config


def _call_gemini_model(image_bytes, api_key, model_name):
    prompt = (
        "Identify the sign language fingerspelling alphabet letter (A through Z) "
        "shown by the hand(s) in this cropped image. Focus on Indian Sign Language (ISL) "
        "alphabet shapes (which may use two hands or one hand), and also recognize clear "
        "single-handed A-Z fingerspelling handshapes. Return NONE only if no hand is clearly "
        "forming a letter, the hand is too blurry/cut off, or the pose is neutral/relaxed. "
        "Provide a short visual reason describing the finger positions."
    )
    request_body = {
        "systemInstruction": {
            "parts": [{
                "text": (
                    "You are an accurate visual sign language fingerspelling alphabet classifier "
                    "for letters A-Z. Always output valid JSON matching the schema."
                )
            }]
        },
        "contents": [{"parts": [
            {"text": prompt},
            {
                "inline_data": {
                    "mime_type": "image/jpeg",
                    "data": base64.b64encode(image_bytes).decode("ascii"),
                }
            },
        ]}],
        "generationConfig": _build_generation_config(model_name),
    }
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model_name}:generateContent"
    request = urllib.request.Request(
        url,
        data=json.dumps(request_body).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "x-goog-api-key": api_key,
        },
        method="POST",
    )
    with urllib.request.urlopen(request, timeout=25) as response:
        return json.loads(response.read().decode("utf-8"))


def request_gemini(image_bytes, api_key):
    if os.environ.get("GEMINI_MODEL"):
        candidate_models = (MODEL,)
    else:
        candidate_models = FALLBACK_MODELS

    result = None
    last_not_found = ""
    for model_name in candidate_models:
        try:
            result = _call_gemini_model(image_bytes, api_key, model_name)
            break
        except urllib.error.HTTPError as error:
            detail = _extract_gemini_error_message(error)
            if error.code == 404:
                last_not_found = model_name
                continue
            if error.code in (400, 401, 403):
                raise ApiError(502, f"Gemini rejected the request. Check GEMINI_API_KEY and API access. {detail}".strip()) from None
            if error.code == 429:
                raise ApiError(503, "Gemini rate limit or quota reached. Wait before scanning again.") from None
            raise ApiError(502, f"Gemini request failed with HTTP {error.code}. {detail}".strip()) from None
        except (urllib.error.URLError, TimeoutError):
            raise ApiError(502, "Could not reach Gemini. Check the backend's internet connection.") from None
        except (UnicodeDecodeError, json.JSONDecodeError):
            raise ApiError(502, "Gemini returned an invalid response.") from None

    if result is None:
        raise ApiError(502, f"Configured Gemini model '{last_not_found or MODEL}' was not found.")

    text = _extract_response_text(result)
    try:
        prediction = json.loads(text)
    except json.JSONDecodeError:
        raise ApiError(502, "Gemini did not return valid JSON for the letter prediction.") from None

    if not isinstance(prediction, dict):
        raise ApiError(502, "Gemini returned an invalid letter prediction.")
    letter = prediction.get("letter")
    reason = prediction.get("reason", "")
    if letter != "NONE" and (not isinstance(letter, str) or not re.fullmatch(r"[A-Z]", letter)):
        raise ApiError(502, "Gemini returned a letter outside the supported alphabet.")
    if not isinstance(reason, str):
        reason = ""
    return {"letter": letter, "reason": reason.strip()[:160]}
