import json
import os
import sys
from http.server import BaseHTTPRequestHandler

API_DIR = os.path.dirname(os.path.abspath(__file__))
if API_DIR not in sys.path:
    sys.path.insert(0, API_DIR)

from _gemini_service import (
    MAX_REQUEST_BYTES,
    ApiError,
    decode_hand_images,
    enforce_request_interval,
    get_gemini_api_key,
    parse_recognition_mode,
    request_gemini,
)


class handler(BaseHTTPRequestHandler):
    def _send_json(self, status, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        self._send_json(405, {"error": "Method not allowed. Send a POST request with a JSON image payload."})

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Allow", "POST, OPTIONS")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()

    def do_POST(self):
        try:
            if self.headers.get_content_type() != "application/json":
                raise ApiError(415, "Send the request as application/json.")
            content_length = int(self.headers.get("Content-Length", "0"))
            if content_length <= 0 or content_length > MAX_REQUEST_BYTES:
                raise ApiError(413, "The recognition request is empty or too large.")

            payload = json.loads(self.rfile.read(content_length).decode("utf-8"))
            images = decode_hand_images(payload)
            mode = parse_recognition_mode(payload)
            api_key = get_gemini_api_key()
            if not api_key:
                raise ApiError(503, "Gemini is not configured. Add GEMINI_API_KEY to the Vercel project environment.")

            client = self.headers.get("x-forwarded-for", "unknown").split(",", 1)[0].strip()
            enforce_request_interval(client)
            self._send_json(200, request_gemini(images, api_key, mode=mode))
        except ApiError as error:
            self._send_json(error.status, {"error": str(error)})
        except (UnicodeDecodeError, json.JSONDecodeError, ValueError):
            self._send_json(400, {"error": "The request body must be valid JSON."})

    def log_message(self, format, *args):
        return
