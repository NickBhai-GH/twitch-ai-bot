"""Kokoro TTS micro-server for the Twitch bot.

Loads the bm_george voice once, then serves POST /speak {"text": "..."} -> writes a
WAV into public/tts/ and returns {"file": "<name>.wav", "duration": <seconds>}.
CPU by default (Kokoro-82M is tiny and fast per sentence; keeps the GPU free).
"""
import json
import os
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Lock

import numpy as np
import soundfile as sf
from kokoro import KPipeline

VOICE = os.environ.get("KOKORO_VOICE", "bm_george")
LANG = os.environ.get("KOKORO_LANG", "b")  # 'b' = British English
SR = 24000
PORT = int(os.environ.get("TTS_PORT", "5111"))
OUT_DIR = Path(__file__).parent / "public" / "tts"
OUT_DIR.mkdir(parents=True, exist_ok=True)

print(f"[tts] loading Kokoro voice={VOICE} lang={LANG} ...", flush=True)
_pipe = KPipeline(lang_code=LANG, repo_id="hexgrad/Kokoro-82M")
_lock = Lock()
print("[tts] model loaded, ready.", flush=True)


def synth(text: str) -> tuple[str, float]:
    chunks = []
    with _lock:  # Kokoro isn't reentrant; serialize requests
        for _, _, audio in _pipe(text, voice=VOICE):
            a = audio.detach().cpu().numpy() if hasattr(audio, "detach") else np.asarray(audio)
            chunks.append(a)
    full = chunks[0] if len(chunks) == 1 else np.concatenate(chunks)
    name = f"{int(time.time())}_{uuid.uuid4().hex[:8]}.wav"
    sf.write(OUT_DIR / name, full, SR)
    return name, len(full) / SR


def sweep_old(max_age_s: int = 300):
    now = time.time()
    for f in OUT_DIR.glob("*.wav"):
        try:
            if now - f.stat().st_mtime > max_age_s:
                f.unlink()
        except OSError:
            pass


class Handler(BaseHTTPRequestHandler):
    def _send(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/health":
            self._send(200, {"ok": True, "voice": VOICE})
        else:
            self._send(404, {"error": "not found"})

    def do_POST(self):
        if self.path != "/speak":
            return self._send(404, {"error": "not found"})
        try:
            length = int(self.headers.get("Content-Length", 0))
            data = json.loads(self.rfile.read(length) or b"{}")
            text = (data.get("text") or "").strip()[:600]
            if not text:
                return self._send(400, {"error": "empty text"})
            sweep_old()
            name, dur = synth(text)
            self._send(200, {"file": name, "duration": round(dur, 2)})
        except Exception as e:  # noqa: BLE001
            self._send(500, {"error": str(e)})

    def log_message(self, *args):  # quieter logs
        pass


if __name__ == "__main__":
    print(f"[tts] listening on http://127.0.0.1:{PORT}", flush=True)
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
