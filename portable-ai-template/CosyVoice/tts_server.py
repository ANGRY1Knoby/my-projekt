"""Local MYTHOS bridge for the official FunAudioLLM/CosyVoice runtime."""

import argparse
import json
import os
import sys
import threading
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


parser = argparse.ArgumentParser()
parser.add_argument("--root", required=True)
parser.add_argument("--port", type=int, default=18765)
args = parser.parse_args()

ROOT = os.path.abspath(args.root)
COSY_ROOT = os.path.join(ROOT, "CosyVoice")
REPOSITORY = os.path.join(COSY_ROOT, "repository")
MODELS_ROOT = os.path.join(COSY_ROOT, "pretrained_models")
VOICES_ROOT = os.path.join(COSY_ROOT, "voices")
OUTPUT_ROOT = os.path.join(COSY_ROOT, "output")
os.makedirs(OUTPUT_ROOT, exist_ok=True)
sys.path.insert(0, REPOSITORY)
sys.path.insert(0, os.path.join(REPOSITORY, "third_party", "Matcha-TTS"))

import torch  # noqa: E402
import torchaudio  # noqa: E402
from cosyvoice.cli.cosyvoice import AutoModel  # noqa: E402


TEMPERAMENTS = {
    "gentle": "Говори по-русски нежно, заботливо, спокойно и очень естественно.",
    "neutral": "Говори по-русски естественно, спокойно и наблюдательно.",
    "intense": "Говори по-русски напряжённо, собранно и кинематографично, не кричи.",
    "aggressive": "Говори по-русски жёстко, резко и властно, сохраняя разборчивость.",
    "whisper": "Говори по-русски тихо, близко и тревожно, с длинными паузами.",
    "royal": "Говори по-русски величественно, холодно и весомо, как оригинальный летописец суровой политической фэнтези-саги.",
}

STYLES = {
    "frontier-noir": "Интонация мрачной хроники фронтира.",
    "dynasty-drama": "Интонация большой семейной драмы о долге и доверии.",
    "political-fantasy": "Интонация суровой политико-фэнтезийной саги об интригах и цене власти; не имитируй известных актёров.",
    "arctic-horror": "Интонация тревожной истории об изоляции.",
    "epic-chronicle": "Интонация уверенного летописца судьбы поселения.",
    "space-opera": "Интонация масштабной космической экспедиции.",
    "grim-survival": "Интонация опытного свидетеля тяжёлого выживания.",
    "absurd-cosmos": "Живая интонация с тонким тёплым юмором.",
}

model_lock = threading.Lock()
loaded_model_name = None
loaded_model = None
model_loading = False


def safe_child(root, name):
    candidate = os.path.abspath(os.path.join(root, os.path.basename(str(name or ""))))
    if os.path.commonpath([root, candidate]) != os.path.abspath(root):
        raise ValueError("Недопустимый путь")
    return candidate


def select_model(requested):
    if requested:
        candidate = safe_child(MODELS_ROOT, requested)
        if os.path.isdir(candidate):
            return candidate
    directories = sorted(
        os.path.join(MODELS_ROOT, item)
        for item in os.listdir(MODELS_ROOT)
        if os.path.isdir(os.path.join(MODELS_ROOT, item))
    )
    if not directories:
        raise RuntimeError("Модель CosyVoice не найдена")
    preferred = [item for item in directories if "CosyVoice3" in os.path.basename(item)]
    return preferred[0] if preferred else directories[0]


def get_model(model_path):
    global loaded_model_name, loaded_model, model_loading
    with model_lock:
        if loaded_model is None or loaded_model_name != model_path:
            model_loading = True
            try:
                loaded_model = AutoModel(model_dir=model_path, fp16=torch.cuda.is_available())
                loaded_model_name = model_path
            finally:
                model_loading = False
        return loaded_model


def voice_metadata(voice_path):
    metadata_path = os.path.splitext(voice_path)[0] + ".json"
    try:
        with open(metadata_path, "r", encoding="utf-8") as stream:
            return json.load(stream)
    except Exception:
        return {}


def synthesize(payload):
    text = str(payload.get("text") or "").strip()[:4000]
    if not text:
        raise ValueError("Пустой текст")
    voice_path = safe_child(VOICES_ROOT, payload.get("voice"))
    if not os.path.isfile(voice_path):
        raise FileNotFoundError("Выбранный референс голоса не найден")
    model_path = select_model(payload.get("model"))
    model = get_model(model_path)
    speed = max(0.5, min(1.5, float(payload.get("speed") or 0.9)))
    temperament = TEMPERAMENTS.get(payload.get("temperament"), TEMPERAMENTS["neutral"])
    style = STYLES.get(payload.get("style"), STYLES["frontier-noir"])
    instruction = temperament + " " + style
    metadata = voice_metadata(voice_path)

    with model_lock, torch.inference_mode():
        try:
            chunks = list(model.inference_instruct2(text, instruction, voice_path, stream=False, speed=speed))
        except Exception:
            prompt_text = str(metadata.get("promptText") or "").strip()
            if not prompt_text:
                raise
            if "<|endofprompt|>" not in prompt_text:
                prompt_text = "You are a helpful assistant.<|endofprompt|>" + prompt_text
            chunks = list(model.inference_zero_shot(text, prompt_text, voice_path, stream=False, speed=speed))
    if not chunks:
        raise RuntimeError("CosyVoice не вернула аудио")
    speech = torch.cat([item["tts_speech"] for item in chunks], dim=1)
    output = os.path.join(OUTPUT_ROOT, "mythos-" + uuid.uuid4().hex + ".wav")
    torchaudio.save(output, speech.cpu(), model.sample_rate)
    return output


class Handler(BaseHTTPRequestHandler):
    def log_message(self, _format, *_args):
        return

    def send_json(self, status, value):
        body = json.dumps(value, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/health":
            self.send_json(200, {"ok": True, "ready": loaded_model is not None, "loading": model_loading, "model": loaded_model_name})
        else:
            self.send_json(404, {"detail": "Not found"})

    def do_POST(self):
        if self.path not in ("/synthesize", "/warmup"):
            self.send_json(404, {"detail": "Not found"})
            return
        try:
            length = min(65536, int(self.headers.get("Content-Length") or 0))
            payload = json.loads(self.rfile.read(length).decode("utf-8"))
            if self.path == "/warmup":
                model_path = select_model(payload.get("model"))
                get_model(model_path)
                self.send_json(200, {"ok": True, "ready": True, "model": model_path, "device": "cuda" if torch.cuda.is_available() else "cpu"})
                return
            self.send_json(200, {"ok": True, "file": synthesize(payload)})
        except Exception as error:
            self.send_json(500, {"detail": str(error)})


ThreadingHTTPServer(("127.0.0.1", args.port), Handler).serve_forever()
