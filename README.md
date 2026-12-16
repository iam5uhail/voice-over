# Voice Over Studio (Free Cartesia-Style Voice Cloning & Story Studio)

A complete local web application inspired by Cartesia Playground (`https://play.cartesia.ai`) for unlimited Hindi & English story narration and voice cloning with zero paid API subscriptions.

## Quick Start

```powershell
cd C:\Users\suhai\Desktop\voice-over
npm start
```

Then open: `http://localhost:3456` (or `http://localhost:3456/?voice_id=a5136bf9-224c-4d76-b823-52bd5efcffcc`).

## Features
- **Instant Voice Clone**: Upload a 5–30 second sample (`.mp3`, `.wav`, `.m4a`, `.ogg`) or record live from your microphone. Automatically extracts pitch (`F0`), tone warmth, speaking pace, and generates a tailored acoustic clone profile.
- **Text-to-Speech Workspace**: Cartesia-style dark UI with `speed`, `volume`, `emotion`, `sample_rate`, `language` (`Auto / Hindi / English`), `pronunciation_dict_id`, prompt presets, and collapsible `History`.
- **Story Script Narrator**: Paste an entire story to auto-split into scenes, assign cloned/library voices per scene, adjust pace/emotion, and export a single merged `.mp3` or `.wav`.
- **Pro Neural Clone (Optional Free Colab T4 Bridge)**: Because your PC has 8 GB RAM without an NVIDIA GPU, `colab/colab_clone_server.py` gives you an optional free Google Colab T4 GPU backend (Chatterbox Multilingual zero-shot cloning) that plugs directly into the same UI for 95%+ voice identity cloning.
