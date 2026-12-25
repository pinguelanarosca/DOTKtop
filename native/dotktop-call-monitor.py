#!/usr/bin/env python3
"""
DOTKtop — Monitor de estado real da chamada oficial (Ubuntu GNOME Wayland).

Princípios estritos:
- 7 estados distintos: inativa, conectando, ativa, reconectando, desconectada,
  encerramento_intencional, desconhecido.
- Nunca infere desconexão por silêncio, pausa, processamento ou ausência temporária de resposta.
- Nunca lê mensagens, cookies, tokens ou captura áudio.
- Lê Chrome Native Messaging (stdin/stdout com prefixo uint32 little-endian).
- Persiste estado operacional atômico em call-state.json, controla active-call.lock
  e transmite atualizações em tempo real via socket Unix call-monitor.sock para o HUD.
- Respeita integralmente ~/.config/dotktop/config.json (volume, enabled, cooldown,
  distinctReconnectTone, bringToFrontOnDisconnect).
"""

from __future__ import annotations

import json
import os
import select
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Optional

SCRIPT_DIR = Path(__file__).resolve().parent
AUDIO_SCRIPT = SCRIPT_DIR / "dotktop-audio.py"
LAUNCHER_SCRIPT = SCRIPT_DIR / "dotktop.sh"
ICON_PATH = SCRIPT_DIR / "assets" / "dotktop-icon.png"

STALE_LOCK_SECONDS = 300.0
GLOBAL_EVENTS = {"network_lost", "network_restored", "mic_lost", "mic_restored"}
USER_LOCAL_COMMANDS = {"user_acknowledge", "user_reopen_call", "reset_inactive"}

CALL_STATE_LABEL = {
    "inativa": "Chamada inativa",
    "conectando": "Conectando",
    "ativa": "Ativa",
    "reconectando": "Reconectando",
    "desconectada": "Desconectada",
    "encerramento_intencional": "Encerramento intencional",
    "desconhecido": "Estado desconhecido",
}


def get_state_dir() -> Path:
    return Path(os.environ.get("XDG_STATE_HOME", Path.home() / ".local" / "state")) / "dotktop"


def get_config_path() -> Path:
    return Path(os.environ.get("XDG_CONFIG_HOME", Path.home() / ".config")) / "dotktop" / "config.json"


def is_live(state: str) -> bool:
    return state in ("ativa", "conectando", "reconectando", "desconhecido")


def is_pid_alive(pid: Optional[int]) -> bool:
    if not isinstance(pid, int) or pid <= 0:
        return False
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def load_runtime_config(config_path: Optional[Path] = None) -> dict[str, Any]:
    path = config_path or get_config_path()
    defaults = {
        "alerts_enabled": True,
        "volume": 40,
        "cooldown_sec": 12.0,
        "distinct_reconnect_tone": True,
        "bring_to_front_on_disconnect": True,
    }
    if not path.exists():
        return defaults
    try:
        with path.open("r", encoding="utf-8") as fh:
            raw = json.load(fh)
    except Exception:
        return defaults

    audio = raw.get("audio") if isinstance(raw.get("audio"), dict) else {}
    try:
        vol = int(audio.get("volume", defaults["volume"]))
    except (TypeError, ValueError):
        vol = defaults["volume"]
    try:
        cooldown = float(audio.get("cooldownSeconds", defaults["cooldown_sec"]))
    except (TypeError, ValueError):
        cooldown = defaults["cooldown_sec"]

    return {
        "alerts_enabled": bool(audio.get("enabled", defaults["alerts_enabled"])),
        "volume": max(0, min(100, vol)),
        "cooldown_sec": max(3.0, cooldown),
        "distinct_reconnect_tone": bool(audio.get("distinctReconnectTone", defaults["distinct_reconnect_tone"])),
        "bring_to_front_on_disconnect": bool(
            audio.get("bringToFrontOnDisconnect", defaults["bring_to_front_on_disconnect"])
        ),
    }


@dataclass
class MonitorState:
    schema_version: int = 1
    state: str = "inativa"
    disconnect_reason: Optional[str] = None
    last_alert_at: float = 0.0
    last_drop_alert_at: float = 0.0
    last_drop_reason: Optional[str] = None
    alert_title: Optional[str] = None
    alert_body: Optional[str] = None
    alert_urgency: str = "info"
    alert_persistent: bool = False
    alert_acknowledged: bool = False
    last_event_type: Optional[str] = None
    last_event_source: Optional[str] = None
    last_cause_label: str = "Aguardando início da chamada no cliente oficial."
    last_alert_sound: Optional[str] = None
    session_id: Optional[str] = None
    tab_id: Optional[int] = None
    page_scope: Optional[str] = None
    network_available: bool = True
    mic_available: bool = True
    request_foreground: bool = False
    updated_at: float = 0.0
    last_heartbeat_at: float = 0.0
    host_pid: Optional[int] = None
    host_connected: bool = False

    def to_public_dict(self) -> dict[str, Any]:
        banner = None
        if self.alert_title and self.alert_body:
            banner = {
                "title": self.alert_title,
                "body": self.alert_body,
                "urgency": self.alert_urgency,
                "persistent": self.alert_persistent,
                "acknowledged": self.alert_acknowledged,
                "actionLabel": "Reabrir chamada" if self.state in ("desconectada", "desconhecido", "reconectando") else None,
            }
        return {
            "schemaVersion": self.schema_version,
            "state": self.state,
            "stateLabel": CALL_STATE_LABEL.get(self.state, self.state),
            "disconnectReason": self.disconnect_reason,
            "lastAlertAt": self.last_alert_at,
            "lastDropAlertAt": self.last_drop_alert_at,
            "lastDropReason": self.last_drop_reason,
            "alertBanner": banner,
            "lastEventType": self.last_event_type,
            "lastEventSource": self.last_event_source,
            "lastCauseLabel": self.last_cause_label,
            "lastAlertSound": self.last_alert_sound,
            "sessionId": self.session_id,
            "tabId": self.tab_id,
            "pageScope": self.page_scope,
            "networkAvailable": self.network_available,
            "micAvailable": self.mic_available,
            "requestForeground": self.request_foreground,
            "updatedAt": self.updated_at,
            "lastHeartbeatAt": self.last_heartbeat_at,
            "hostPid": self.host_pid,
            "hostConnected": self.host_connected,
        }

    @classmethod
    def from_public_dict(cls, data: dict[str, Any]) -> "MonitorState":
        banner = data.get("alertBanner") if isinstance(data.get("alertBanner"), dict) else {}
        return cls(
            schema_version=int(data.get("schemaVersion", 1)),
            state=str(data.get("state", "inativa")),
            disconnect_reason=data.get("disconnectReason"),
            last_alert_at=float(data.get("lastAlertAt", 0.0) or 0.0),
            last_drop_alert_at=float(data.get("lastDropAlertAt", 0.0) or 0.0),
            last_drop_reason=data.get("lastDropReason"),
            alert_title=banner.get("title"),
            alert_body=banner.get("body"),
            alert_urgency=str(banner.get("urgency", "info")),
            alert_persistent=bool(banner.get("persistent", False)),
            alert_acknowledged=bool(banner.get("acknowledged", False)),
            last_event_type=data.get("lastEventType"),
            last_event_source=data.get("lastEventSource"),
            last_cause_label=str(data.get("lastCauseLabel") or "Aguardando início da chamada no cliente oficial."),
            last_alert_sound=data.get("lastAlertSound"),
            session_id=data.get("sessionId"),
            tab_id=data.get("tabId"),
            page_scope=data.get("pageScope"),
            network_available=bool(data.get("networkAvailable", True)),
            mic_available=bool(data.get("micAvailable", True)),
            request_foreground=bool(data.get("requestForeground", False)),
            updated_at=float(data.get("updatedAt", 0.0) or 0.0),
            last_heartbeat_at=float(data.get("lastHeartbeatAt", 0.0) or 0.0),
            host_pid=data.get("hostPid"),
            host_connected=bool(data.get("hostConnected", False)),
        )


def _can_emit_alarm(
    cur: MonitorState,
    now: float,
    alerts_enabled: bool,
    cooldown_sec: float,
    reason_key: Optional[str] = None,
) -> bool:
    if not alerts_enabled:
        return False
    # Nova queda real de causa independente não é bloqueada pelo cooldown de reconexão ou outra causa
    if reason_key and cur.last_drop_reason and reason_key != cur.last_drop_reason:
        return True
    ref_ts = cur.last_drop_alert_at if reason_key else cur.last_alert_at
    if ref_ts <= 0.0:
        return True
    return (now - ref_ts) >= max(3.0, cooldown_sec)


def transition(
    cur: MonitorState,
    event_type: str,
    now: float,
    alerts_enabled: bool = True,
    cooldown_sec: float = 12.0,
    distinct_reconnect_tone: bool = True,
    bring_to_front: bool = True,
    detail: Optional[str] = None,
    source: Optional[str] = None,
    session_id: Optional[str] = None,
    tab_id: Optional[int] = None,
    page_scope: Optional[str] = None,
) -> tuple[MonitorState, Optional[str], bool, bool]:
    """
    Retorna: (novo_estado, som_a_tocar, notificar, deduplicado)
    """
    # Isolamento de sessão: eventos de outra aba sem chamada ativa não sobrescrevem chamada em curso
    if (
        session_id
        and cur.session_id
        and session_id != cur.session_id
        and is_live(cur.state)
        and event_type not in ("call_connecting", "call_active", "call_reconnecting")
        and event_type not in GLOBAL_EVENTS
        and event_type not in USER_LOCAL_COMMANDS
    ):
        return cur, None, False, True

    def clone(**updates: Any) -> MonitorState:
        payload = asdict(cur)
        payload.update(updates)
        payload["updated_at"] = now
        if source:
            payload["last_event_source"] = source
        payload["last_event_type"] = event_type
        return MonitorState(**payload)

    # 1. Silêncio, pausa, processamento e demora de resposta NUNCA indicam queda
    if event_type in ("silence_or_pause", "processing_delay", "no_response_timeout"):
        labels = {
            "silence_or_pause": "Silêncio ou pausa observados — chamada preservada.",
            "processing_delay": "Processamento em andamento — não é perda de conexão.",
            "no_response_timeout": "Ausência temporária de resposta — não é perda confirmada de conexão.",
        }
        return (
            clone(
                request_foreground=False,
                last_cause_label=detail or labels[event_type],
            ),
            None,
            False,
            False,
        )

    # 2. Heartbeat da chamada ativa (atualiza timestamp sem alterar estado/alarme)
    if event_type == "heartbeat":
        if not is_live(cur.state):
            return cur, None, False, True
        return (
            clone(
                last_heartbeat_at=now,
                request_foreground=False,
            ),
            None,
            False,
            False,
        )

    # 3. Aba em recarga/navegação (pagehide NÃO confirma queda)
    if event_type == "page_unloading":
        return (
            clone(
                request_foreground=False,
                last_cause_label=detail or "Aba oficial recarregando ou navegando; aguardando sinal.",
            ),
            None,
            False,
            False,
        )

    # 4. Reconhecimento explícito / reabrir / reset
    if event_type == "user_acknowledge":
        return (
            clone(
                alert_acknowledged=True,
                alert_persistent=False,
                request_foreground=False,
            ),
            None,
            False,
            False,
        )

    if event_type == "user_reopen_call":
        return (
            MonitorState(
                state="inativa",
                network_available=cur.network_available,
                mic_available=cur.mic_available,
                last_event_type=event_type,
                last_event_source=source or "user_action",
                last_cause_label="Cliente oficial aberto para o usuário reconectar manualmente.",
                updated_at=now,
                host_pid=cur.host_pid,
                host_connected=cur.host_connected,
            ),
            None,
            False,
            False,
        )

    if event_type == "reset_inactive":
        return (
            MonitorState(
                state="inativa",
                network_available=cur.network_available,
                mic_available=cur.mic_available,
                last_event_type=event_type,
                last_event_source=source or "user_action",
                last_cause_label="Monitor retornado para chamada inativa.",
                updated_at=now,
                host_pid=cur.host_pid,
                host_connected=cur.host_connected,
            ),
            None,
            False,
            False,
        )

    # 5. Encerramento voluntário nunca dispara alarme de falha
    if event_type == "user_hangup":
        return (
            MonitorState(
                state="encerramento_intencional",
                network_available=cur.network_available,
                mic_available=cur.mic_available,
                last_event_type=event_type,
                last_event_source=source or "user_action",
                last_cause_label=detail or "Chamada encerrada voluntariamente pelo usuário.",
                updated_at=now,
                host_pid=cur.host_pid,
                host_connected=cur.host_connected,
            ),
            None,
            False,
            False,
        )

    # 6. Conectando
    if event_type == "call_connecting":
        if cur.state == "conectando" and (not session_id or session_id == cur.session_id):
            return clone(last_heartbeat_at=now, request_foreground=False), None, False, True
        return (
            MonitorState(
                state="conectando",
                network_available=cur.network_available,
                mic_available=cur.mic_available,
                last_event_type=event_type,
                last_event_source=source or "official_extension",
                last_cause_label=detail or "Conectando à chamada oficial.",
                session_id=session_id or cur.session_id,
                tab_id=tab_id if tab_id is not None else cur.tab_id,
                page_scope=page_scope or cur.page_scope,
                updated_at=now,
                last_heartbeat_at=now,
                host_pid=cur.host_pid,
                host_connected=cur.host_connected,
            ),
            None,
            False,
            False,
        )

    # 7. Retorno de rede / microfone
    if event_type == "network_restored":
        was_network_drop = cur.state == "desconectada" and cur.disconnect_reason == "network_lost"
        if not was_network_drop:
            return (
                clone(
                    network_available=True,
                    request_foreground=False,
                    last_cause_label=detail or "Conectividade de rede restaurada.",
                ),
                None,
                False,
                False,
            )
        play = "reconnected" if (alerts_enabled and distinct_reconnect_tone) else None
        notify = bool(alerts_enabled)
        return (
            clone(
                state="reconectando",
                network_available=True,
                alert_title="Rede restaurada",
                alert_body="Verifique ou reabra a chamada no cliente oficial.",
                alert_urgency="info",
                alert_persistent=False,
                alert_acknowledged=False,
                last_alert_at=now if notify else cur.last_alert_at,
                last_alert_sound=play or cur.last_alert_sound,
                last_cause_label=detail or "Conectividade restaurada após queda.",
                request_foreground=False,
            ),
            play,
            notify,
            False,
        )

    if event_type == "mic_restored":
        return (
            clone(
                mic_available=True,
                request_foreground=False,
                last_cause_label=detail or "Dispositivo de microfone disponível novamente.",
            ),
            None,
            False,
            False,
        )

    # 8. Chamada ativa / reconexão confirmada
    if event_type == "call_active":
        if cur.state == "ativa" and (not session_id or session_id == cur.session_id):
            return clone(last_heartbeat_at=now, request_foreground=False), None, False, True
        recovered = cur.state in ("desconectada", "reconectando", "desconhecido")
        sound = "reconnected" if (recovered and alerts_enabled and distinct_reconnect_tone) else None
        notify = bool(recovered and alerts_enabled)
        nxt = MonitorState(
            state="ativa",
            last_alert_at=now if notify else cur.last_alert_at,
            last_drop_alert_at=cur.last_drop_alert_at,
            last_drop_reason=cur.last_drop_reason,
            alert_title="Chamada reconectada" if recovered else None,
            alert_body="Conexão oficial restabelecida." if recovered else None,
            alert_urgency="info",
            alert_persistent=False,
            alert_acknowledged=False,
            last_event_type=event_type,
            last_event_source=source or "official_extension",
            last_cause_label=(
                "Reconexão confirmada na chamada oficial." if recovered else (detail or "Chamada ativa confirmada.")
            ),
            last_alert_sound=sound or cur.last_alert_sound,
            session_id=session_id or cur.session_id,
            tab_id=tab_id if tab_id is not None else cur.tab_id,
            page_scope=page_scope or cur.page_scope,
            network_available=cur.network_available,
            mic_available=cur.mic_available,
            request_foreground=False,
            updated_at=now,
            last_heartbeat_at=now,
            host_pid=cur.host_pid,
            host_connected=cur.host_connected,
        )
        return nxt, sound, notify, False

    if event_type == "call_reconnecting":
        if cur.state == "reconectando":
            return clone(last_heartbeat_at=now, request_foreground=False), None, False, True
        return (
            clone(
                state="reconectando",
                alert_title="Reconectando chamada",
                alert_body="Aguardando confirmação da conexão pelo cliente oficial.",
                alert_urgency="warning",
                alert_persistent=True,
                alert_acknowledged=False,
                last_cause_label=detail or "Cliente oficial tentando reconectar.",
                session_id=session_id or cur.session_id,
                tab_id=tab_id if tab_id is not None else cur.tab_id,
                page_scope=page_scope or cur.page_scope,
                last_heartbeat_at=now,
                request_foreground=False,
            ),
            None,
            False,
            False,
        )

    # 9. Quedas confirmadas (rede / microfone / janela fechada)
    if event_type in ("network_lost", "mic_lost", "window_closed"):
        net_avail = False if event_type == "network_lost" else cur.network_available
        mic_avail = False if event_type == "mic_lost" else cur.mic_available
        if cur.state == "desconectada" and cur.disconnect_reason == event_type:
            return clone(network_available=net_avail, mic_available=mic_avail, request_foreground=False), None, False, True
        if not is_live(cur.state):
            return (
                clone(
                    network_available=net_avail,
                    mic_available=mic_avail,
                    request_foreground=False,
                    last_cause_label=detail or f"{event_type} registrado fora de chamada ativa.",
                ),
                None,
                False,
                False,
            )

        can_alarm = _can_emit_alarm(cur, now, alerts_enabled, cooldown_sec, reason_key=event_type)
        title = "Microfone desconectado" if event_type == "mic_lost" else "Chamada desconectada"
        body_map = {
            "network_lost": "Perda real de rede detectada durante a chamada ativa.",
            "mic_lost": "Dispositivo de entrada perdido durante a chamada ativa.",
            "window_closed": "Janela oficial da chamada foi encerrada enquanto ativa.",
        }
        sound = "disconnected" if can_alarm else None
        nxt = clone(
            state="desconectada",
            disconnect_reason=event_type,
            last_alert_at=now if can_alarm else cur.last_alert_at,
            last_drop_alert_at=now if can_alarm else cur.last_drop_alert_at,
            last_drop_reason=event_type if can_alarm else cur.last_drop_reason,
            alert_title=title,
            alert_body=detail or body_map[event_type],
            alert_urgency="critical",
            alert_persistent=True,
            alert_acknowledged=False,
            last_alert_sound=sound or cur.last_alert_sound,
            last_cause_label=detail or body_map[event_type],
            network_available=net_avail,
            mic_available=mic_avail,
            request_foreground=bool(can_alarm and bring_to_front),
        )
        return nxt, sound, can_alarm, False

    # 10. Sinal indisponível durante chamada ativa -> Estado desconhecido (sem falsa certeza)
    if event_type == "signal_unavailable":
        if not is_live(cur.state):
            return (
                clone(
                    request_foreground=False,
                    last_cause_label=detail or "Sinal de estado da chamada indisponível.",
                ),
                None,
                False,
                False,
            )
        if cur.state == "desconhecido":
            return cur, None, False, True
        can_alarm = _can_emit_alarm(cur, now, alerts_enabled, cooldown_sec, reason_key="unknown")
        sound = "unknown_warning" if can_alarm else None
        nxt = clone(
            state="desconhecido",
            disconnect_reason="unknown",
            last_alert_at=now if can_alarm else cur.last_alert_at,
            last_drop_alert_at=now if can_alarm else cur.last_drop_alert_at,
            last_drop_reason="unknown" if can_alarm else cur.last_drop_reason,
            alert_title="Não foi possível confirmar a conexão",
            alert_body=detail or "Sinal do cliente oficial indisponível; verifique sem assumir queda confirmada.",
            alert_urgency="warning",
            alert_persistent=True,
            alert_acknowledged=False,
            last_alert_sound=sound or cur.last_alert_sound,
            last_cause_label=detail or "Sinal do cliente oficial indisponível; estado não pôde ser confirmado.",
            request_foreground=False,
        )
        return nxt, sound, can_alarm, False

    return cur, None, False, False


def _atomic_write_json(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{path.name}.", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, indent=2, ensure_ascii=False)
            fh.write("\n")
        os.replace(tmp_name, path)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def sync_active_call_lock(state: MonitorState, state_dir: Optional[Path] = None) -> None:
    lock_file = (state_dir or get_state_dir()) / "active-call.lock"
    if is_live(state.state):
        _atomic_write_json(
            lock_file,
            {
                "pid": os.getpid(),
                "state": state.state,
                "sessionId": state.session_id,
                "updatedAt": state.updated_at or time.time(),
            },
        )
    elif lock_file.exists():
        try:
            lock_file.unlink()
        except OSError:
            pass


def recover_stale_state_and_lock(
    state_dir: Optional[Path] = None,
    stale_seconds: float = STALE_LOCK_SECONDS,
    force: bool = False,
) -> bool:
    sdir = state_dir or get_state_dir()
    lock_file = sdir / "active-call.lock"
    state_file = sdir / "call-state.json"
    now = time.time()
    recovered = False

    if lock_file.exists():
        stale_lock = force
        if not stale_lock:
            try:
                data = json.loads(lock_file.read_text(encoding="utf-8"))
                pid = data.get("pid")
                updated = float(data.get("updatedAt", 0.0) or 0.0)
                if not is_pid_alive(pid) and (now - updated) >= stale_seconds:
                    stale_lock = True
            except Exception:
                try:
                    if (now - lock_file.stat().st_mtime) >= stale_seconds:
                        stale_lock = True
                except OSError:
                    stale_lock = True
        if stale_lock:
            try:
                lock_file.unlink()
                recovered = True
            except OSError:
                pass

    if state_file.exists():
        try:
            raw = json.loads(state_file.read_text(encoding="utf-8"))
            st = MonitorState.from_public_dict(raw)
            pid_alive = is_pid_alive(st.host_pid)
            age = now - (st.updated_at or now)
            if is_live(st.state) and (force or (not pid_alive and age >= stale_seconds)):
                st = MonitorState(
                    state="inativa",
                    last_cause_label="Estado órfão anterior recuperado após encerramento inesperado.",
                    updated_at=now,
                    host_connected=False,
                )
                _atomic_write_json(state_file, st.to_public_dict())
                recovered = True
        except Exception:
            pass

    return recovered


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

    def _run() -> None:
        try:
            res = subprocess.run(cmd, capture_output=True, text=True, timeout=30, check=False)
            if res.stdout.strip() == "reopen" and LAUNCHER_SCRIPT.exists():
                subprocess.Popen([str(LAUNCHER_SCRIPT), "--reopen-call"], start_new_session=True)
        except Exception:
            pass

    threading.Thread(target=_run, daemon=True).start()


def play_sound(kind: str, volume: int) -> bool:
    if volume <= 0 or not AUDIO_SCRIPT.exists():
        return False
    try:
        subprocess.Popen([sys.executable, str(AUDIO_SCRIPT), kind, str(volume)], start_new_session=True)
        return True
    except Exception:
        return False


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
        real_sources = [line for line in out.splitlines() if ".monitor" not in line and line.strip()]
        return len(real_sources) > 0
    except Exception:
        return None


def read_native_message(stream=None) -> Optional[dict]:
    buf = stream or sys.stdin.buffer
    raw_len = buf.read(4)
    if len(raw_len) < 4:
        return None
    msg_len = struct.unpack("=I", raw_len)[0]
    if msg_len == 0 or msg_len > 65536:
        return None
    payload = buf.read(msg_len)
    if len(payload) < msg_len:
        return None
    return json.loads(payload.decode("utf-8"))


def write_native_message(payload: dict, stream=None) -> None:
    buf = stream or sys.stdout.buffer
    raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    buf.write(struct.pack("=I", len(raw)))
    buf.write(raw)
    buf.flush()


class CallMonitorRuntime:
    """Coordena estado, persistência atômica, lock de chamada ativa e socket Unix para o HUD."""

    def __init__(self, state_dir: Optional[Path] = None, config_path: Optional[Path] = None) -> None:
        self.state_dir = state_dir or get_state_dir()
        self.config_path = config_path or get_config_path()
        self.state_file = self.state_dir / "call-state.json"
        self.lock_file = self.state_dir / "active-call.lock"
        self.event_log = self.state_dir / "call-log.jsonl"
        self.legacy_log = self.state_dir / "call-monitor.log"
        self.sock_path = self.state_dir / "call-monitor.sock"
        self._lock = threading.RLock()
        self._clients: list[socket.socket] = []
        self._stop_event = threading.Event()
        self._server_sock: Optional[socket.socket] = None
        self._server_thread: Optional[threading.Thread] = None

        self.state_dir.mkdir(parents=True, exist_ok=True)
        recover_stale_state_and_lock(self.state_dir)
        self.state = self._load_initial_state()
        self.state.host_pid = os.getpid()
        self.state.host_connected = True
        self.state.updated_at = time.time()
        self._persist()

    def _load_initial_state(self) -> MonitorState:
        if self.state_file.exists():
            try:
                data = json.loads(self.state_file.read_text(encoding="utf-8"))
                return MonitorState.from_public_dict(data)
            except Exception:
                pass
        return MonitorState()

    def _persist(self) -> None:
        _atomic_write_json(self.state_file, self.state.to_public_dict())
        sync_active_call_lock(self.state, self.state_dir)

    def _append_log(self, event_type: str, extra: Optional[dict[str, Any]] = None) -> None:
        entry = {
            "ts": round(time.time(), 3),
            "event": event_type,
            "state": self.state.state,
            "disconnectReason": self.state.disconnect_reason,
            "sessionId": self.state.session_id,
        }
        if extra:
            entry.update(extra)
        with self.legacy_log.open("a", encoding="utf-8") as logf:
            logf.write(json.dumps(entry, ensure_ascii=False) + "\n")

    def _broadcast_locked(self) -> None:
        line = (json.dumps(self.state.to_public_dict(), ensure_ascii=False) + "\n").encode("utf-8")
        dead: list[socket.socket] = []
        for client in self._clients:
            try:
                client.sendall(line)
            except OSError:
                dead.append(client)
        for client in dead:
            self._clients.remove(client)
            try:
                client.close()
            except OSError:
                pass

    def handle_event(self, msg: dict[str, Any], emit_side_effects: bool = True) -> dict[str, Any]:
        ev_type = str(msg.get("type", ""))
        cfg = load_runtime_config(self.config_path)
        now = time.time()

        with self._lock:
            nxt, snd, ntf, dedup = transition(
                self.state,
                ev_type,
                now,
                alerts_enabled=cfg["alerts_enabled"],
                cooldown_sec=cfg["cooldown_sec"],
                distinct_reconnect_tone=cfg["distinct_reconnect_tone"],
                bring_to_front=cfg["bring_to_front_on_disconnect"],
                detail=msg.get("detail"),
                source=msg.get("source"),
                session_id=msg.get("sessionId"),
                tab_id=msg.get("tabId"),
                page_scope=msg.get("pageScope"),
            )
            nxt.host_pid = os.getpid()
            nxt.host_connected = True
            self.state = nxt
            self._persist()
            self._broadcast_locked()
            self._append_log(ev_type, {"sound": snd, "notify": ntf, "deduplicated": dedup, "volume": cfg["volume"]})
            snapshot = self.state.to_public_dict()

        if emit_side_effects:
            if snd and cfg["alerts_enabled"] and cfg["volume"] > 0:
                play_sound(snd, cfg["volume"])
            if ntf and cfg["alerts_enabled"] and nxt.alert_title and nxt.alert_body:
                send_desktop_notification(
                    nxt.alert_title,
                    nxt.alert_body,
                    critical=(nxt.state == "desconectada"),
                    offer_reopen=(nxt.state in ("desconectada", "desconhecido", "reconectando")),
                )

        return snapshot

    def start_socket_server(self) -> None:
        if self.sock_path.exists():
            try:
                self.sock_path.unlink()
            except OSError:
                pass
        srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        srv.bind(str(self.sock_path))
        os.chmod(self.sock_path, 0o600)
        srv.listen(8)
        srv.setblocking(False)
        self._server_sock = srv

        def _loop() -> None:
            while not self._stop_event.is_set():
                with self._lock:
                    watch: list[socket.socket] = [srv] + list(self._clients)
                try:
                    readable, _, _ = select.select(watch, [], [], 0.2)
                except OSError:
                    break

                for sock in readable:
                    if sock is srv:
                        try:
                            conn, _ = srv.accept()
                            conn.setblocking(True)
                            with self._lock:
                                self._clients.append(conn)
                                initial = (
                                    json.dumps(self.state.to_public_dict(), ensure_ascii=False) + "\n"
                                ).encode("utf-8")
                                conn.sendall(initial)
                        except OSError:
                            pass
                    else:
                        try:
                            chunk = sock.recv(4096)
                        except OSError:
                            chunk = b""
                        if not chunk:
                            with self._lock:
                                if sock in self._clients:
                                    self._clients.remove(sock)
                            try:
                                sock.close()
                            except OSError:
                                pass
                            continue
                        for line in chunk.decode("utf-8", errors="ignore").splitlines():
                            line = line.strip()
                            if not line:
                                continue
                            self._handle_socket_command(sock, line)

        self._server_thread = threading.Thread(target=_loop, daemon=True)
        self._server_thread.start()

    def _handle_socket_command(self, sock: socket.socket, raw_line: str) -> None:
        try:
            req = json.loads(raw_line)
        except Exception:
            return
        cmd = str(req.get("cmd", ""))
        if cmd in ("subscribe", "status"):
            with self._lock:
                snap = self.state.to_public_dict()
            try:
                sock.sendall((json.dumps(snap, ensure_ascii=False) + "\n").encode("utf-8"))
            except OSError:
                pass
        elif cmd == "acknowledge":
            self.handle_event({"type": "user_acknowledge", "source": "user_action"}, emit_side_effects=False)
        elif cmd == "reopen":
            self.handle_event({"type": "user_reopen_call", "source": "user_action"}, emit_side_effects=False)
        elif cmd == "event" and os.environ.get("DOTKTOP_ALLOW_SOCKET_EVENTS") == "1":
            ev = req.get("payload")
            if isinstance(ev, dict):
                self.handle_event(ev, emit_side_effects=bool(req.get("emitSideEffects", True)))

    def shutdown_on_eof(self) -> None:
        eof_snd: Optional[str] = None
        eof_ntf = False
        eof_title: Optional[str] = None
        eof_body: Optional[str] = None
        cfg = load_runtime_config(self.config_path)

        with self._lock:
            self.state.host_connected = False
            self.state.updated_at = time.time()
            # Se o canal do navegador fechou inesperadamente durante chamada viva, marca desconhecido sem inventar queda confirmada
            if self.state.state in ("ativa", "conectando", "reconectando"):
                nxt, eof_snd, eof_ntf, _ = transition(
                    self.state,
                    "signal_unavailable",
                    time.time(),
                    alerts_enabled=cfg["alerts_enabled"],
                    cooldown_sec=cfg["cooldown_sec"],
                    detail="Canal Native Messaging encerrado durante chamada; verifique o cliente oficial.",
                    source="window_lifecycle",
                )
                nxt.host_connected = False
                nxt.host_pid = None
                self.state = nxt
                eof_title = nxt.alert_title
                eof_body = nxt.alert_body
                self._persist()
                self._broadcast_locked()
                self._append_log("native_host_eof", {"sound": eof_snd, "notify": eof_ntf})
            else:
                self.state.host_pid = None
                self._persist()
                self._broadcast_locked()

        if eof_snd and cfg["alerts_enabled"] and cfg["volume"] > 0:
            play_sound(eof_snd, cfg["volume"])
        if eof_ntf and cfg["alerts_enabled"] and eof_title and eof_body:
            send_desktop_notification(eof_title, eof_body, critical=False, offer_reopen=True)

        self._stop_event.set()
        if self._server_thread:
            self._server_thread.join(timeout=1.5)
        with self._lock:
            for c in list(self._clients):
                try:
                    c.close()
                except OSError:
                    pass
            self._clients.clear()
        if self._server_sock:
            try:
                self._server_sock.close()
            except OSError:
                pass
        if self.sock_path.exists():
            try:
                self.sock_path.unlink()
            except OSError:
                pass


def run_self_test() -> int:
    s = MonitorState()
    s, snd, ntf, _ = transition(s, "call_active", 1.0, session_id="s1", tab_id=10)
    assert s.state == "ativa" and snd is None and not ntf
    s, snd, ntf, _ = transition(s, "silence_or_pause", 2.0, session_id="s1")
    assert s.state == "ativa" and snd is None and not ntf
    # Isolamento de outra aba sem chamada ativa
    s, snd, ntf, dedup = transition(s, "signal_unavailable", 3.0, session_id="other-tab")
    assert dedup and s.state == "ativa"
    # Queda real de rede -> som e alerta
    s, snd, ntf, _ = transition(s, "network_lost", 20.0)
    assert s.state == "desconectada" and snd == "disconnected" and ntf and s.request_foreground
    s, snd, ntf, dup = transition(s, "network_lost", 50.0)
    assert dup and snd is None and not ntf
    # Reconexão -> som distinto
    s, snd, ntf, _ = transition(s, "call_active", 55.0, session_id="s1")
    assert s.state == "ativa" and snd == "reconnected" and ntf
    # Encerramento voluntário -> zero alarme
    s, snd, ntf, _ = transition(s, "user_hangup", 60.0, session_id="s1")
    assert s.state == "encerramento_intencional" and snd is None and not ntf
    # Sinal indisponível durante chamada ativa -> desconhecido
    s2 = MonitorState(state="ativa", session_id="s2")
    s2, snd2, _, _ = transition(s2, "signal_unavailable", 10.0, session_id="s2")
    assert s2.state == "desconhecido" and snd2 == "unknown_warning"

    # Teste de persistência, lock, volume=0 e config dinâmica em diretório temporário
    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)
        cfg_file = tmp_path / "config.json"
        cfg_file.write_text(json.dumps({"audio": {"enabled": True, "volume": 0, "cooldownSeconds": 5}}), encoding="utf-8")
        rt_cfg = load_runtime_config(cfg_file)
        assert rt_cfg["volume"] == 0 and rt_cfg["cooldown_sec"] == 5.0
        assert play_sound("disconnected", rt_cfg["volume"]) is False

        rt = CallMonitorRuntime(state_dir=tmp_path / "state", config_path=cfg_file)
        rt.handle_event({"type": "call_active", "sessionId": "abc", "tabId": 1}, emit_side_effects=False)
        assert rt.state_file.exists() and rt.lock_file.exists()
        rt.handle_event({"type": "user_hangup", "sessionId": "abc"}, emit_side_effects=False)
        assert not rt.lock_file.exists()

    print("DOTKtop call-monitor self-test: OK")
    return 0


def main() -> int:
    if "--self-test" in sys.argv:
        return run_self_test()

    state_dir = get_state_dir()
    state_dir.mkdir(parents=True, exist_ok=True)

    if "--reset-stale" in sys.argv:
        changed = recover_stale_state_and_lock(state_dir, force=True)
        print(json.dumps({"recovered": changed, "stateDir": str(state_dir)}, ensure_ascii=False))
        return 0

    if "--acknowledge" in sys.argv:
        rt = CallMonitorRuntime(state_dir=state_dir)
        snap = rt.handle_event({"type": "user_acknowledge", "source": "user_action"}, emit_side_effects=False)
        print(json.dumps(snap, indent=2, ensure_ascii=False))
        return 0

    if "--reopen" in sys.argv:
        rt = CallMonitorRuntime(state_dir=state_dir)
        snap = rt.handle_event({"type": "user_reopen_call", "source": "user_action"}, emit_side_effects=False)
        print(json.dumps(snap, indent=2, ensure_ascii=False))
        return 0

    if "--status" in sys.argv:
        state_file = state_dir / "call-state.json"
        lock_file = state_dir / "active-call.lock"
        data = json.loads(state_file.read_text(encoding="utf-8")) if state_file.exists() else MonitorState().to_public_dict()
        data["activeCallLockExists"] = lock_file.exists()
        print(json.dumps(data, indent=2, ensure_ascii=False))
        return 0

    if "--native-messaging" in sys.argv:
        rt = CallMonitorRuntime(state_dir=state_dir)
        rt.start_socket_server()
        try:
            while True:
                msg = read_native_message()
                if msg is None:
                    break
                snap = rt.handle_event(msg, emit_side_effects=True)
                try:
                    write_native_message({"ok": True, "state": snap["state"], "updatedAt": snap["updatedAt"]})
                except OSError:
                    pass
        finally:
            rt.shutdown_on_eof()
        return 0

    print(
        json.dumps(
            {
                "network_available": check_network_available(),
                "mic_available": check_mic_available(),
                "audio_script": str(AUDIO_SCRIPT),
                "state_dir": str(state_dir),
                "note": "Use --native-messaging (extensão read-only autorizada), --status, --acknowledge, --reset-stale ou --self-test.",
            },
            indent=2,
            ensure_ascii=False,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
