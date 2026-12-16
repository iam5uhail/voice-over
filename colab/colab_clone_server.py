# pyright: reportMissingImports=false
"""
FREE Neural Voice Cloning Server for Google Colab (T4 GPU)
----------------------------------------------------------
Paste and run this in a free Google Colab T4 notebook to get true 95%+
zero-shot voice cloning (Chatterbox Multilingual) inside your local
Voice Over Studio UI without any paid subscriptions.

Colab Setup Cells:
  Cell 1:
    !pip install -q chatterbox-tts fastapi uvicorn python-multipart soundfile
    !wget -q https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 -O /usr/local/bin/cloudflared && chmod +x /usr/local/bin/cloudflared

  Cell 2:
    Run this script (python colab_clone_server.py), copy the https://*.trycloudflare.com
    URL printed in the logs, and paste it in Voice Over Studio -> Engine & Colab GPU.
"""

import io
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time
from typing import Any, Optional

import soundfile as sf  # type: ignore
import torch  # type: ignore
from fastapi import FastAPI, File, Form, HTTPException, UploadFile  # type: ignore
from fastapi.responses import Response  # type: ignore
import uvicorn  # type: ignore

os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")

try:
    from chatterbox.mtl_tts import ChatterboxMultilingualTTS  # type: ignore
    HAS_MTL = True
except Exception:
    ChatterboxMultilingualTTS = None
    from chatterbox.tts import ChatterboxTTS  # type: ignore
    HAS_MTL = False

app = FastAPI(title="Free Voice Over Studio - Colab Neural Clone Worker")

device = "cuda" if torch.cuda.is_available() else "cpu"
model: Any = None


def get_model() -> Any:
    global model
    if model is None:
        print(f"Loading Chatterbox model on {device}...")
        if HAS_MTL and ChatterboxMultilingualTTS is not None:
            model = ChatterboxMultilingualTTS.from_pretrained(device=device)
        else:
            model = ChatterboxTTS.from_pretrained(device=device)
        print("Model loaded successfully!")
    return model


@app.on_event("startup")
def on_startup() -> None:
    get_model()


@app.get("/health")
def health():
    return {"ok": True, "device": device, "multilingual": HAS_MTL}


def apply_ffmpeg_speed(wav_bytes: bytes, speed: float) -> bytes:
    """Adjust speaking speed cleanly via ffmpeg atempo (avoids deprecated torchaudio.sox_effects)."""
    if abs(speed - 1.0) < 0.02 or shutil.which("ffmpeg") is None:
        return wav_bytes

    clamped = max(0.5, min(2.0, float(speed)))
    in_fd, in_path = tempfile.mkstemp(suffix=".wav")
    out_fd, out_path = tempfile.mkstemp(suffix=".wav")
    os.close(in_fd)
    os.close(out_fd)
    try:
        with open(in_path, "wb") as f:
            f.write(wav_bytes)
        subprocess.run(
            ["ffmpeg", "-y", "-i", in_path, "-af", f"atempo={clamped:.2f}", out_path],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=True,
            timeout=60,
        )
        with open(out_path, "rb") as f:
            return f.read()
    except Exception:
        return wav_bytes
    finally:
        for p in (in_path, out_path):
            if os.path.exists(p):
                try:
                    os.remove(p)
                except Exception:
                    pass


@app.post("/tts")
async def synthesize(
    text: str = Form(...),
    language: str = Form("hi"),
    exaggeration: float = Form(0.35),
    cfg_weight: float = Form(0.45),
    temperature: float = Form(0.45),
    speed: float = Form(1.0),
    speaker_wav: Optional[UploadFile] = File(None),
):
    clean_text = text.strip()
    if not clean_text:
        raise HTTPException(status_code=400, detail="Text cannot be empty.")

    tts_model = get_model()
    prompt_path: Optional[str] = None
    try:
        if speaker_wav is not None:
            raw_bytes = await speaker_wav.read()
            if len(raw_bytes) > 500:
                fd, prompt_path = tempfile.mkstemp(suffix=".wav")
                os.close(fd)
                with open(prompt_path, "wb") as f:
                    f.write(raw_bytes)

        chunks = [c.strip() for c in re.split(r"(?<=[.!?।])\s+", clean_text) if c.strip()]
        if not chunks:
            chunks = [clean_text]

        wav_parts = []
        for chunk in chunks:
            kwargs: dict[str, Any] = {
                "text": chunk,
                "exaggeration": exaggeration,
                "cfg_weight": cfg_weight,
                "temperature": temperature,
            }
            if HAS_MTL:
                kwargs["language_id"] = language
            if prompt_path:
                kwargs["audio_prompt_path"] = prompt_path

            with torch.no_grad():
                wav = tts_model.generate(**kwargs)
            wav_parts.append(wav.detach().cpu())

        full_wav = torch.cat(wav_parts, dim=-1) if len(wav_parts) > 1 else wav_parts[0]
        audio_np = full_wav.squeeze().numpy().reshape(-1)

        buf = io.BytesIO()
        sf.write(buf, audio_np, tts_model.sr, format="WAV")
        wav_bytes = apply_ffmpeg_speed(buf.getvalue(), speed)
        return Response(content=wav_bytes, media_type="audio/wav")
    finally:
        if prompt_path and os.path.exists(prompt_path):
            try:
                os.remove(prompt_path)
            except Exception:
                pass


def launch_cloudflared() -> None:
    time.sleep(2)
    proc = subprocess.Popen(
        ["cloudflared", "tunnel", "--url", "http://127.0.0.1:8000"],
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )
    if proc.stdout is None:
        return
    for line in proc.stdout:
        if "trycloudflare.com" in line:
            print("\n" + "=" * 64)
            print("PASTE THIS URL INTO VOICE OVER STUDIO -> ENGINE & COLAB GPU:")
            print(line.strip())
            print("=" * 64 + "\n")


if __name__ == "__main__":
    if os.path.exists("/usr/local/bin/cloudflared"):
        threading.Thread(target=launch_cloudflared, daemon=True).start()
    uvicorn.run(app, host="0.0.0.0", port=8000)
