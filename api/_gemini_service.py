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
MAX_REQUEST_BYTES = 950_000
MAX_IMAGE_BYTES = 512_000
MAX_IMAGES_PER_REQUEST = 3
MIN_REQUEST_INTERVAL_SECONDS = 1.8
ALLOWED_MODES = ("all", "words", "letters", "numbers")
NUMBER_WORDS = {
    "ZERO": "0", "ONE": "1", "TWO": "2", "THREE": "3", "FOUR": "4",
    "FIVE": "5", "SIX": "6", "SEVEN": "7", "EIGHT": "8", "NINE": "9", "TEN": "10",
}
last_request_by_client = {}
request_lock = threading.Lock()


class ApiError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def get_gemini_api_key():
    return (os.environ.get("GEMINI_API_KEY") or "").strip()


def _decode_single_jpeg(image):
    if not isinstance(image, str) or not image.startswith("data:image/jpeg;base64,"):
        raise ApiError(400, "Expected base64-encoded JPEG hand images.")

    try:
        image_bytes = base64.b64decode(image.partition(",")[2], validate=True)
    except (binascii.Error, ValueError):
        raise ApiError(400, "The hand image is not valid base64.") from None

    if not image_bytes or len(image_bytes) > MAX_IMAGE_BYTES:
        raise ApiError(413, "A hand image is empty or too large.")
    if not image_bytes.startswith(b"\xff\xd8\xff"):
        raise ApiError(400, "The uploaded image is not a valid JPEG.")
    return image_bytes


def decode_hand_images(payload):
    if not isinstance(payload, dict):
        raise ApiError(400, "Expected a JSON object containing hand images.")

    raw_images = payload.get("images")
    if raw_images is not None:
        if not isinstance(raw_images, list) or not (1 <= len(raw_images) <= MAX_IMAGES_PER_REQUEST):
            raise ApiError(400, f"Provide between 1 and {MAX_IMAGES_PER_REQUEST} JPEG images.")
        return [_decode_single_jpeg(item) for item in raw_images]

    if "image" in payload:
        return [_decode_single_jpeg(payload.get("image"))]

    raise ApiError(400, "Expected 'images' or 'image' in the JSON payload.")


def parse_recognition_mode(payload):
    mode = payload.get("mode", "all")
    if not isinstance(mode, str):
        return "all"
    normalized = mode.strip().lower()
    return normalized if normalized in ALLOWED_MODES else "all"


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


def _allowed_kinds_for_mode(mode):
    if mode == "words":
        return ["WORD", "NONE"]
    if mode == "letters":
        return ["LETTER", "NONE"]
    if mode == "numbers":
        return ["NUMBER", "NONE"]
    return ["WORD", "NUMBER", "LETTER", "NONE"]


def _build_prompt(mode):
    base = (
        "You are inspecting 1 to 3 sequential webcam frames (the close-up hand crop and/or "
        "wide upper-body context taken ~0.35s apart). "
    )
    if mode == "words":
        return (
            base
            + "Identify the sign language or everyday hand-gesture WORD or short phrase shown "
            "(for example: Hello, Namaste, Thank you, Please, Sorry, Yes, No, Good, Bad, OK, "
            "Stop, Help, Water, Food, Eat, More, Finished, Love you, Peace, Wait, Home, Friend, "
            "Name, Sorry, Come, Go). "
            "Set kind='WORD' and text to the short word/phrase (1-3 words max). "
            "Return kind='NONE' and text='NONE' only if no clear gesture/word is being signed."
        )
    if mode == "numbers":
        return (
            base
            + "Identify the hand sign NUMBER from 0 to 10 (finger counting or ISL/ASL number signs, "
            "such as 0 for closed fist/O, 1-5 for extended fingers, 6-10 for two-handed or ISL/ASL number forms). "
            "Set kind='NUMBER' and text to the digits (e.g. '0' through '10'). "
            "Return kind='NONE' and text='NONE' only if no clear number handshape is shown."
        )
    if mode == "letters":
        return (
            base
            + "Identify the sign language fingerspelling alphabet LETTER (A through Z). "
            "Focus on Indian Sign Language (ISL) two-handed or single-handed letter shapes, and also "
            "recognize clear single-handed A-Z fingerspelling handshapes. "
            "Set kind='LETTER' and text to the single uppercase letter A-Z. "
            "Return kind='NONE' and text='NONE' only if no clear alphabet letter is shown."
        )
    return (
        base
        + "Classify the hand sign as ONE of: "
        "(1) WORD: a recognizable ISL or everyday hand-sign word/phrase (e.g., Hello, Namaste, Thank you, "
        "Please, Sorry, Yes, No, Good, Bad, OK, Stop, Help, Water, Food, More, Finished, Love you, "
        "Peace, Wait, Home, Friend, Name), "
        "(2) NUMBER: a finger-counted or ISL/ASL number sign ('0' to '10'), or "
        "(3) LETTER: an ISL or single-handed fingerspelling alphabet letter ('A' to 'Z'). "
        "Choose the most natural category for the pose and context (e.g., palms together -> Namaste; "
        "thumbs up -> Yes; thumbs down -> Bad; waving/open hand by head -> Hello; raised open palm -> Stop or 5; "
        "thumb+index+pinky -> Love you; extended finger counts -> 1-5; clear alphabet shapes -> A-Z). "
        "Return kind='NONE' and text='NONE' only if the hand is relaxed, blurry, or not forming a sign."
    )


def _build_generation_config(model_name, mode):
    generation_config = {
        "maxOutputTokens": 256,
        "responseMimeType": "application/json",
        "responseSchema": {
            "type": "OBJECT",
            "properties": {
                "kind": {
                    "type": "STRING",
                    "enum": _allowed_kinds_for_mode(mode),
                },
                "text": {"type": "STRING"},
                "reason": {"type": "STRING"},
            },
            "required": ["kind", "text", "reason"],
        },
    }
    if "gemini-2." in model_name:
        generation_config["temperature"] = 0
        if "gemini-2.5" in model_name:
            generation_config["thinkingConfig"] = {"thinkingBudget": 0}
    else:
        generation_config["thinkingConfig"] = {"thinkingLevel": "minimal"}
    return generation_config


def _call_gemini_model(image_list, api_key, model_name, mode):
    parts = [{"text": _build_prompt(mode)}]
    for image_bytes in image_list:
        parts.append({
            "inline_data": {
                "mime_type": "image/jpeg",
                "data": base64.b64encode(image_bytes).decode("ascii"),
            }
        })

    request_body = {
        "systemInstruction": {
            "parts": [{
                "text": (
                    "You are an accurate visual sign language classifier for words, numbers (0-10), "
                    "and fingerspelling letters (A-Z). Always output valid JSON matching the schema."
                )
            }]
        },
        "contents": [{"parts": parts}],
        "generationConfig": _build_generation_config(model_name, mode),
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


def _normalize_prediction(prediction, mode):
    if not isinstance(prediction, dict):
        raise ApiError(502, "Gemini returned an invalid sign prediction.")

    kind = prediction.get("kind")
    raw_text = prediction.get("text", "")
    reason = prediction.get("reason", "")
    if not isinstance(reason, str):
        reason = ""
    reason = reason.strip()[:160]

    allowed_kinds = _allowed_kinds_for_mode(mode)
    if kind not in allowed_kinds:
        raise ApiError(502, "Gemini returned an unsupported sign category.")

    if not isinstance(raw_text, str):
        raw_text = ""
    cleaned = " ".join(raw_text.strip().split())

    if kind == "NONE" or not cleaned or cleaned.upper() == "NONE":
        return {"kind": "NONE", "text": "NONE", "reason": reason}

    if kind == "LETTER":
        upper = cleaned.upper()
        if not re.fullmatch(r"[A-Z]", upper):
            raise ApiError(502, "Gemini returned an invalid alphabet letter.")
        return {"kind": "LETTER", "text": upper, "reason": reason}

    if kind == "NUMBER":
        digits = NUMBER_WORDS.get(cleaned.upper(), cleaned)
        if not re.fullmatch(r"\d{1,2}", digits):
            raise ApiError(502, "Gemini returned an invalid number sign.")
        return {"kind": "NUMBER", "text": digits, "reason": reason}

    # WORD
    safe_word = re.sub(r"[^A-Za-z0-9 '\-]", "", cleaned).strip()[:40]
    if not safe_word:
        return {"kind": "NONE", "text": "NONE", "reason": reason}
    if safe_word.isupper() or safe_word.islower():
        safe_word = safe_word.capitalize()
    return {"kind": "WORD", "text": safe_word, "reason": reason}


def request_gemini(image_input, api_key, mode="all"):
    image_list = image_input if isinstance(image_input, list) else [image_input]
    mode = mode if mode in ALLOWED_MODES else "all"

    if os.environ.get("GEMINI_MODEL"):
        candidate_models = (MODEL,)
    else:
        candidate_models = FALLBACK_MODELS

    result = None
    last_not_found = ""
    for model_name in candidate_models:
        try:
            result = _call_gemini_model(image_list, api_key, model_name, mode)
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
        raise ApiError(502, "Gemini did not return valid JSON for the sign prediction.") from None

    return _normalize_prediction(prediction, mode)
