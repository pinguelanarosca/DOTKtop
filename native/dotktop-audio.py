#!/usr/bin/env python3
"""
DOTKtop — Emissor local de avisos sonoros discretos de chamada.
Usa apenas biblioteca padrão Python (wave/math) + pw-play/paplay/aplay.
NÃO captura áudio, NÃO grava microfone, NÃO retransmite chamadas.

Perfis distintos:
- disconnected: dois pulsos suaves descendentes (520Hz -> 340Hz)
- reconnected: dois pulsos suaves ascendentes (440Hz -> 640Hz)
- unknown_warning: dois pulsos breves neutros (440Hz -> 440Hz)
"""

import math
import shutil
import struct
import subprocess
import sys
import tempfile
import wave

SAMPLE_RATE = 44100


def synth_tone_wav(path: str, notes: list[tuple[float, float]], volume_percent: int) -> None:
    amp = max(0.01, min(0.35, (volume_percent / 100.0) * 0.28))
    frames = bytearray()
    for freq, duration in notes:
        total = int(SAMPLE_RATE * duration)
        fade = max(1, int(SAMPLE_RATE * 0.02))
        for i in range(total):
            env = 1.0
            if i < fade:
                env = i / fade
            elif i > total - fade:
                env = (total - i) / fade
            sample = amp * env * math.sin(2.0 * math.pi * freq * (i / SAMPLE_RATE))
            frames += struct.pack("<h", int(sample * 32767))
        frames += b"\x00\x00" * int(SAMPLE_RATE * 0.03)
    with wave.open(path, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(SAMPLE_RATE)
        wf.writeframes(bytes(frames))


def get_notes(kind: str) -> list[tuple[float, float]] | None:
    if kind == "disconnected":
        return [(520.0, 0.14), (340.0, 0.24)]
    if kind == "reconnected":
        return [(440.0, 0.12), (640.0, 0.20)]
    if kind == "unknown_warning":
        return [(440.0, 0.10), (440.0, 0.10)]
    return None


def play_alert(kind: str, volume_percent: int = 40) -> int:
    notes = get_notes(kind)
    if notes is None:
        print(
            "Uso: dotktop-audio.py [disconnected|reconnected|unknown_warning] [volume 0-100]",
            file=sys.stderr,
        )
        return 2

    volume = max(0, min(100, int(volume_percent)))
    if volume <= 0:
        return 0

    player = shutil.which("pw-play") or shutil.which("paplay") or shutil.which("aplay")
    if not player:
        print("Nenhum player local encontrado (pw-play/paplay/aplay).", file=sys.stderr)
        return 3

    with tempfile.NamedTemporaryFile(suffix=".wav") as tmp:
        synth_tone_wav(tmp.name, notes, volume)
        res = subprocess.run([player, tmp.name], check=False)
        return res.returncode


if __name__ == "__main__":
    alert_kind = sys.argv[1] if len(sys.argv) > 1 else ""
    try:
        vol = int(sys.argv[2]) if len(sys.argv) > 2 else 40
    except ValueError:
        vol = 40
    raise SystemExit(play_alert(alert_kind, vol))
