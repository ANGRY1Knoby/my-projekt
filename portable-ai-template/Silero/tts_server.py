#!/usr/bin/env python3
"""Small local HTTP wrapper around Silero Russian TTS v5.5."""

import argparse
import json
import os
import re
import threading
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import torch
import torchaudio


SAMPLE_RATE = 48000
FEMALE_SPEAKERS = {"baya", "kseniya", "xenia"}
MODEL = None
MODEL_DEVICE = "cpu"
MODEL_LOCK = threading.Lock()


def normalize_russian_text(value):
    text = str(value or "").strip()
    replacements = (
        (r"\bMAN\.AI\b", "Мэн Эй-Ай"),
        (r"\bRimWorld\b", "Римворлд"),
        (r"\bNorland\b", "Норланд"),
        (r"\bNPC\b", "эн-пэ-сэ"),
        (r"\bНПС\b", "эн-пэ-сэ"),
        (r"\bAI\b", "эй-ай"),
        (r"\bИИ\b", "искусственный интеллект"),
    )
    for pattern, replacement in replacements:
        text = re.sub(pattern, replacement, text, flags=re.IGNORECASE)
    text = re.sub(r"\s+", " ", text)
    return text[:4000]


def load_model(model_path):
    global MODEL, MODEL_DEVICE
    if MODEL is not None:
        return MODEL
    with MODEL_LOCK:
        if MODEL is not None:
            return MODEL
        torch.set_num_threads(max(1, min(4, os.cpu_count() or 1)))
        MODEL_DEVICE = "cuda" if torch.cuda.is_available() else "cpu"
        importer = torch.package.PackageImporter(str(model_path))
        model = importer.load_pickle("tts_models", "model")
        model.to(torch.device(MODEL_DEVICE))
        MODEL = model
        return MODEL


def synthesize(model_path, output_root, text, speaker):
    selected = speaker if speaker in FEMALE_SPEAKERS else "kseniya"
    normalized = normalize_russian_text(text)
    if not normalized:
        raise ValueError("Введите текст для озвучивания.")
    model = load_model(model_path)
    with MODEL_LOCK, torch.inference_mode():
        audio = model.apply_tts(
            text=normalized,
            speaker=selected,
            sample_rate=SAMPLE_RATE,
            put_accent=True,
            put_stress_homo=True,
            put_yo=True,
            put_yo_homo=True,
            stress_single_vowel=True,
        )
    output_root.mkdir(parents=True, exist_ok=True)
    output = output_root / f"man-games-silero-{uuid.uuid4().hex}.wav"
    waveform = audio.detach().cpu()
    if waveform.ndim == 1:
        waveform = waveform.unsqueeze(0)
    torchaudio.save(str(output), waveform, SAMPLE_RATE, encoding="PCM_S", bits_per_sample=16)
    return output


def create_handler(model_path, output_root):
    class Handler(BaseHTTPRequestHandler):
        server_version = "MAN.GAMES-Silero/1.0"

        def log_message(self, _format, *_args):
            return

        def send_json(self, status, payload):
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def read_json(self):
            length = int(self.headers.get("Content-Length", "0") or "0")
            if length <= 0:
                return {}
            return json.loads(self.rfile.read(min(length, 64 * 1024)).decode("utf-8"))

        def do_GET(self):
            if self.path != "/health":
                self.send_json(404, {"ok": False, "detail": "Not found"})
                return
            self.send_json(200, {
                "ok": True,
                "ready": MODEL is not None,
                "device": MODEL_DEVICE,
                "model": "v5_5_ru",
                "voices": sorted(FEMALE_SPEAKERS),
            })

        def do_POST(self):
            try:
                payload = self.read_json()
                if self.path == "/warmup":
                    model = load_model(model_path)
                    with MODEL_LOCK, torch.inference_mode():
                        model.apply_tts(
                            text="Готово.",
                            speaker="kseniya",
                            sample_rate=SAMPLE_RATE,
                            put_accent=True,
                            put_stress_homo=True,
                            put_yo=True,
                            put_yo_homo=True,
                            stress_single_vowel=True,
                        )
                    self.send_json(200, {
                        "ok": True,
                        "ready": True,
                        "device": MODEL_DEVICE,
                        "model": "v5_5_ru",
                    })
                    return
                if self.path == "/synthesize":
                    output = synthesize(
                        model_path,
                        output_root,
                        payload.get("text", ""),
                        str(payload.get("voice", "kseniya")),
                    )
                    self.send_json(200, {
                        "ok": True,
                        "file": str(output),
                        "voice": str(payload.get("voice", "kseniya")),
                        "sampleRate": SAMPLE_RATE,
                    })
                    return
                self.send_json(404, {"ok": False, "detail": "Not found"})
            except Exception as error:
                self.send_json(500, {"ok": False, "detail": str(error)})

    return Handler


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--port", type=int, default=18766)
    args = parser.parse_args()
    model_path = Path(args.model).resolve()
    output_root = Path(args.output).resolve()
    if not model_path.is_file():
        raise FileNotFoundError(f"Silero model not found: {model_path}")
    output_root.mkdir(parents=True, exist_ok=True)
    for stale_audio in output_root.glob("man-games-silero-*.wav"):
        try:
            stale_audio.unlink()
        except OSError:
            pass
    server = ThreadingHTTPServer(
        ("127.0.0.1", args.port),
        create_handler(model_path, output_root),
    )
    server.serve_forever()


if __name__ == "__main__":
    main()
