import base64
import binascii
import json
import os
import re
import threading
import time
import urllib.error
import urllib.request


MODEL = os.environ.get("GEMINI_MODEL", "gemini-2.5-flash")
MAX_REQUEST_BYTES = 700_000
MAX_IMAGE_BYTES = 512_000
MIN_REQUEST_INTERVAL_SECONDS = 2.5
ALLOWED_LETTERS = list("ABCDEFGHIJKLMNOPQRSTUVWXYZ")
last_request_by_client = {}
request_lock = threading.Lock()


class ApiError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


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
        previous = last_request_by_client.get(client)
        if previous is not None and now - previous < MIN_REQUEST_INTERVAL_SECONDS:
            raise ApiError(429, "Scanning too quickly. Wait a moment and try again.")
        last_request_by_client[client] = now


def request_gemini(image_bytes, api_key):
    prompt = (
        "Classify the handshape in this image as one Indian Sign Language (ISL) "
        "fingerspelling alphabet letter A through Z. This is experimental: do "
        "not guess. If the hand is unclear, absent, moving, not an alphabet "
        "handshape, or you cannot distinguish it, return NONE. Do not translate "
        "a word or infer intent. Return only the requested JSON."
    )
    request_body = {
        "systemInstruction": {
            "parts": [{"text": "You are a cautious visual ISL fingerspelling alphabet classifier."}]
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
        "generationConfig": {
            "temperature": 0,
            "maxOutputTokens": 80,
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
        },
    }
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{MODEL}:generateContent"
    request = urllib.request.Request(
        url,
        data=json.dumps(request_body).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "x-goog-api-key": api_key,
        },
        method="POST",
    )

    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            result = json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as error:
        if error.code in (400, 401, 403):
            raise ApiError(502, "Gemini rejected the request. Check the API key and Gemini API access.") from None
        if error.code == 429:
            raise ApiError(503, "Gemini rate limit or quota reached. Wait before scanning again.") from None
        raise ApiError(502, f"Gemini request failed with HTTP {error.code}.") from None
    except (urllib.error.URLError, TimeoutError):
        raise ApiError(502, "Could not reach Gemini. Check the backend's internet connection.") from None
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise ApiError(502, "Gemini returned an invalid response.") from None

    try:
        text = result["candidates"][0]["content"]["parts"][0]["text"]
        prediction = json.loads(text)
    except (KeyError, IndexError, TypeError, json.JSONDecodeError):
        raise ApiError(502, "Gemini did not return a readable letter prediction.") from None

    if not isinstance(prediction, dict):
        raise ApiError(502, "Gemini returned an invalid letter prediction.")
    letter = prediction.get("letter")
    reason = prediction.get("reason", "")
    if letter != "NONE" and (not isinstance(letter, str) or not re.fullmatch(r"[A-Z]", letter)):
        raise ApiError(502, "Gemini returned a letter outside the supported alphabet.")
    if not isinstance(reason, str):
        reason = ""
    return {"letter": letter, "reason": reason[:160]}
