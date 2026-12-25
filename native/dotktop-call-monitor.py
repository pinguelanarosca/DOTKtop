#!/usr/bin/env python3
"""
DOTKtop — Monitor de estado real da chamada oficial (Ubuntu GNOME Wayland).

Princípios estritos:
- 7 estados distintos: inativa, conectando, ativa, reconectando, desconectada,
  encerramento_intencional, desconhecido.
- Nunca infere desconexão por silêncio, pausa, processamento ou ausência temporária de resposta.
- Nunca lê mensagens, cookies, tokens ou captura áudio.
- Suporta Chrome Native Messaging (stdin/stdout com prefixo de 4 bytes) quando a extensão
  read-only opcional para https://chatgpt.com/* estiver autorizada pelo usuário.
- Emite som discreto via dotktop-audio.py e notificação crítica persistente via notify-send.
"""

import json
import os
import shutil
import struct
import subprocess
import sys
import time
from dataclasses import dataclass, asdict
from pathlib import Path
from typing import Optional

SCRIPT_DIR = Path(__file__).resolve().parent
STATE_DIR = Path(os.environ.get("XDG_STATE_HOME", Path.home() / ".local" / "state")) / "dotktop"
CONFIG_PATH = Path(os.environ.get("XDG_CONFIG_HOME", Path.home() / ".config")) / "dotktop" / "config.json"
EVENT_LOG = STATE_DIR / "call-monitor.log"
AUDIO_SCRIPT = SCRIPT_DIR / "dotktop-audio.py"
LAUNCHER_SCRIPT = SCRIPT_DIR / "dotktop.sh"
ICON_PATH = SCRIPT_DIR / "assets" / "dotktop-icon.png"


@dataclass
class MonitorState:
    state: str = "inativa"
    disconnect_reason: Optional[str] = None
    last_alert_at: float = 0.0
    alert_title: Optional[str] = None
    alert_body: Optional[str] = None
    alert_persistent: bool = False
    alert_acknowledged: bool = False


def is_live(state: str) -> bool:
    return state in ("ativa", "conectando", "reconectando", "desconhecido")


def transition(
    cur: MonitorState,
    event_type: str,
    now: float,
    alerts_enabled: bool = True,
    cooldown_sec: float = 12.0,
) -> tuple[MonitorState, Optional[str], bool, bool]:
    """
    Retorna: (novo_estado, som_a_tocar, notificar, deduplicado)
    """
    if event_type in ("silence_or_pause", "processing_delay", "no_response_timeout"):
        return cur, None, False, False

    if event_type == "user_acknowledge":
        nxt = MonitorState(**asdict(cur))
        nxt.alert_acknowledged = True
        nxt.alert_persistent = False
        return nxt, None, False, False

    if event_type == "user_hangup":
        return MonitorState(state="encerramento_intencional"), None, False, False

    if event_type == "call_connecting":
        if cur.state == "conectando":
            return cur, None, False, True
        return MonitorState(state="conectando"), None, False, False

    if event_type == "call_active":
        if cur.state == "ativa":
            return cur, None, False, True
        recovered = cur.state in ("desconectada", "reconectando", "desconhecido")
        sound = "reconnected" if (recovered and alerts_enabled) else None
        nxt = MonitorState(
            state="ativa",
            last_alert_at=now if sound else cur.last_alert_at,
            alert_title="Chamada reconectada" if recovered else None,
            alert_body="Conexão oficial restabelecida." if recovered else None,
        )
        return nxt, sound, bool(recovered and alerts_enabled), False

    if event_type in ("network_lost", "mic_lost", "window_closed"):
        if cur.state == "desconectada" and cur.disconnect_reason == event_type:
            return cur, None, False, True
        if not is_live(cur.state):
            return cur, None, False, False
        can_alarm = alerts_enabled and (cur.last_alert_at == 0.0 or (now - cur.last_alert_at) >= cooldown_sec)
        title = "Microfone desconectado" if event_type == "mic_lost" else "Chamada desconectada"
        body_map = {
            "network_lost": "Perda real de rede detectada durante a chamada ativa.",
            "mic_lost": "Dispositivo de entrada perdido durante a chamada ativa.",
            "window_closed": "Janela oficial da chamada foi encerrada enquanto ativa.",
        }
        nxt = MonitorState(
            state="desconectada",
            disconnect_reason=event_type,
            last_alert_at=now if can_alarm else cur.last_alert_at,
            alert_title=title,
            alert_body=body_map[event_type],
            alert_persistent=True,
            alert_acknowledged=False,
        )
        return nxt, ("disconnected" if can_alarm else None), can_alarm, False

    if event_type == "signal_unavailable":
        if not is_live(cur.state):
            return cur, None, False, False
        if cur.state == "desconhecido":
            return cur, None, False, True
        can_alarm = alerts_enabled and (cur.last_alert_at == 0.0 or (now - cur.last_alert_at) >= cooldown_sec)
        nxt = MonitorState(
            state="desconhecido",
            disconnect_reason="unknown",
            last_alert_at=now if can_alarm else cur.last_alert_at,
            alert_title="Não foi possível confirmar a conexão",
            alert_body="Sinal do cliente oficial indisponível; verifique sem assumir queda confirmada.",
            alert_persistent=True,
            alert_acknowledged=False,
        )
        return nxt, ("unknown_warning" if can_alarm else None), can_alarm, False

    return cur, None, False, False


def send_desktop_notification(title: str, body: str, critical: bool, offer_reopen: bool) -> None:
    if not shutil.which("notify-send"):
        return
    cmd = ["notify-send", "--app-name=DOTKtop"]
    if ICON_PATH.exists():
        cmd += ["--icon", str(ICON_PATH)]
    if critical:
        cmd += ["--urgency=critical", "--expire-time=0"]
    if offer_reopen:
        cmd += ["--action=reopen=Reabrir chamada"]
    cmd += [title, body]
    try:
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=10, check=False)
        if res.stdout.strip() == "reopen" and LAUNCHER_SCRIPT.exists():
            subprocess.Popen([str(LAUNCHER_SCRIPT), "--reopen-call"], start_new_session=True)
    except Exception:
        pass


def play_sound(kind: str, volume: int) -> None:
    if AUDIO_SCRIPT.exists():
        subprocess.Popen([sys.executable, str(AUDIO_SCRIPT), kind, str(volume)], start_new_session=True)


def check_network_available() -> Optional[bool]:
    if not shutil.which("nmcli"):
        return None
    try:
        out = subprocess.check_output(["nmcli", "-t", "-f", "CONNECTIVITY", "general"], text=True, timeout=3).strip()
        return out in ("full", "limited")
    except Exception:
        return None


def check_mic_available() -> Optional[bool]:
    if not shutil.which("pactl"):
        return None
    try:
        out = subprocess.check_output(["pactl", "list", "short", "sources"], text=True, timeout=3)
        # Ignora fontes monitor (loopback de saída)
        real_sources = [line for line in out.splitlines() if ".monitor" not in line and line.strip()]
        return len(real_sources) > 0
    except Exception:
        return None


def read_native_message() -> Optional[dict]:
    raw_len = sys.stdin.buffer.read(4)
    if len(raw_len) < 4:
        return None
    msg_len = struct.unpack("=I", raw_len)[0]
    if msg_len > 65536:
        return None
    payload = sys.stdin.buffer.read(msg_len)
    if len(payload) < msg_len:
        return None
    return json.loads(payload.decode("utf-8"))


def run_self_test() -> int:
    s = MonitorState()
    s, snd, ntf, _ = transition(s, "call_active", 1.0)
    assert s.state == "ativa" and snd is None and not ntf
    s, snd, ntf, _ = transition(s, "silence_or_pause", 2.0)
    assert s.state == "ativa" and snd is None and not ntf
    s, snd, ntf, _ = transition(s, "network_lost", 20.0)
    assert s.state == "desconectada" and snd == "disconnected" and ntf
    s, snd, ntf, dup = transition(s, "network_lost", 50.0)
    assert dup and snd is None and not ntf
    s, snd, ntf, _ = transition(s, "call_active", 55.0)
    assert s.state == "ativa" and snd == "reconnected" and ntf
    s, snd, ntf, _ = transition(s, "user_hangup", 60.0)
    assert s.state == "encerramento_intencional" and snd is None and not ntf
    s2 = MonitorState(state="ativa")
    s2, snd2, _, _ = transition(s2, "signal_unavailable", 10.0)
    assert s2.state == "desconhecido" and snd2 == "unknown_warning"
    print("DOTKtop call-monitor self-test: OK")
    return 0


def main() -> int:
    if "--self-test" in sys.argv:
        return run_self_test()

    STATE_DIR.mkdir(parents=True, exist_ok=True)
    if "--native-messaging" in sys.argv:
        state = MonitorState()
        while True:
            msg = read_native_message()
            if msg is None:
                break
            ev_type = str(msg.get("type", ""))
            state, snd, ntf, _ = transition(state, ev_type, time.time())
            if snd:
                play_sound(snd, 40)
            if ntf and state.alert_title and state.alert_body:
                send_desktop_notification(
                    state.alert_title,
                    state.alert_body,
                    critical=(state.state == "desconectada"),
                    offer_reopen=(state.state in ("desconectada", "desconhecido")),
                )
            with EVENT_LOG.open("a", encoding="utf-8") as logf:
                logf.write(json.dumps({"ts": time.time(), "event": ev_type, "state": state.state}) + "\n")
        return 0

    print(
        json.dumps(
            {
                "network_available": check_network_available(),
                "mic_available": check_mic_available(),
                "audio_script": str(AUDIO_SCRIPT),
                "note": "Use --native-messaging (extensão read-only autorizada) ou --self-test.",
            },
            indent=2,
            ensure_ascii=False,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
