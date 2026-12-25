#!/usr/bin/env python3
"""
DOTKtop — Monitor de estado real da chamada oficial (Ubuntu GNOME Wayland).

Implementação 04:
- Único proprietário protegido por fcntl.flock (call-monitor-host.lock): processos
  adicionais nunca apagam socket vivo nem sobrescrevem call-state.json/lock.
- Framing não-bloqueante por cliente no socket Unix (buffer de bytes bruto para UTF-8
  segmentado, múltiplas mensagens, limites rígidos e proteção de backpressure).
- Contador monotônico `seq` para impedir HUD polling de regredir snapshot mais novo.
- Watchdog ativo mesmo com host vivo: expiração de heartbeat -> estado desconhecido.
- `network_restored` / `mic_restored` apenas atualizam disponibilidade (sem falso `reconnected`).
- `user_reopen_call` não reseta o estado de chamada; aguarda confirmação real.
- Isolamento estrito de posse (/dots + sessionId/tabId); troca requer explicitHandover.
- Nova queda real após recuperação sempre emite alarme imediato (mesma ou outra causa).
- Recuperação automática opcional (`recovery.enabled`): tentativas limitadas (3, [3,10,30]s),
  bloqueada em encerramento manual, troca de conversa, auth_error, rate_limit ou service_unavailable.
- CLI (--acknowledge, --reopen, --cancel-recovery, --reset-stale, --status) encaminha ao
  host ativo com ACK real; quando offline, atualiza sem fingir hostConnected.
"""

from __future__ import annotations

import errno
import fcntl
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
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Optional

SCRIPT_DIR = Path(__file__).resolve().parent
AUDIO_SCRIPT = SCRIPT_DIR / "dotktop-audio.py"
LAUNCHER_SCRIPT = SCRIPT_DIR / "dotktop.sh"
ICON_PATH = SCRIPT_DIR / "assets" / "dotktop-icon.png"

STALE_LOCK_SECONDS = 300.0
DEFAULT_WATCHDOG_STALE_SECONDS = float(os.environ.get("DOTKTOP_WATCHDOG_STALE_SECONDS", "45.0"))
DEFAULT_WATCHDOG_INTERVAL_SECONDS = float(os.environ.get("DOTKTOP_WATCHDOG_INTERVAL", "2.0"))
MAX_SOCKET_LINE_BYTES = 65536
MAX_SOCKET_SEND_BYTES = 262144
MAX_NATIVE_MSG_BYTES = 65536

CALL_CLAIM_EVENTS = {"call_connecting", "call_active", "call_reconnecting"}
HARD_BLOCK_ERRORS = {"auth_error", "rate_limit", "service_unavailable"}
DROP_EVENTS = {"network_lost", "call_disconnected", "mic_lost", "window_closed"}
GLOBAL_EVENTS = {"network_lost", "network_restored", "mic_lost", "mic_restored"}
USER_LOCAL_COMMANDS = {"user_acknowledge", "user_reopen_call", "cancel_recovery", "reset_inactive"}

CALL_STATE_LABEL = {
    "inativa": "Chamada inativa",
    "conectando": "Conectando",
    "ativa": "Ativa",
    "reconectando": "Reconectando",
    "desconectada": "Desconectada",
    "encerramento_intencional": "Encerramento intencional",
    "desconhecido": "Estado desconhecido",
}

DEFAULT_RECOVERY_BACKOFF = [3.0, 10.0, 30.0]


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
    defaults: dict[str, Any] = {
        "alerts_enabled": True,
        "volume": 40,
        "cooldown_sec": 12.0,
        "distinct_reconnect_tone": True,
        "bring_to_front_on_disconnect": True,
        "recovery_enabled": False,
        "recovery_max_attempts": 3,
        "recovery_backoff_sec": list(DEFAULT_RECOVERY_BACKOFF),
    }
    if not path.exists():
        return defaults
    try:
        with path.open("r", encoding="utf-8") as fh:
            raw = json.load(fh)
    except Exception:
        return defaults

    audio = raw.get("audio") if isinstance(raw.get("audio"), dict) else {}
    recovery = raw.get("recovery") if isinstance(raw.get("recovery"), dict) else {}
    try:
        vol = int(audio.get("volume", defaults["volume"]))
    except (TypeError, ValueError):
        vol = defaults["volume"]
    try:
        cooldown = float(audio.get("cooldownSeconds", defaults["cooldown_sec"]))
    except (TypeError, ValueError):
        cooldown = defaults["cooldown_sec"]
    try:
        max_att = int(recovery.get("maxAttempts", defaults["recovery_max_attempts"]))
    except (TypeError, ValueError):
        max_att = defaults["recovery_max_attempts"]

    raw_backoff = recovery.get("backoffSeconds")
    if isinstance(raw_backoff, list) and raw_backoff:
        parsed_backoff: list[float] = []
        for item in raw_backoff:
            try:
                parsed_backoff.append(max(0.1, float(item)))
            except (TypeError, ValueError):
                pass
        backoff = parsed_backoff or list(DEFAULT_RECOVERY_BACKOFF)
    else:
        backoff = list(DEFAULT_RECOVERY_BACKOFF)

    return {
        "alerts_enabled": bool(audio.get("enabled", defaults["alerts_enabled"])),
        "volume": max(0, min(100, vol)),
        "cooldown_sec": max(3.0, cooldown),
        "distinct_reconnect_tone": bool(audio.get("distinctReconnectTone", defaults["distinct_reconnect_tone"])),
        "bring_to_front_on_disconnect": bool(
            audio.get("bringToFrontOnDisconnect", defaults["bring_to_front_on_disconnect"])
        ),
        "recovery_enabled": bool(recovery.get("enabled", defaults["recovery_enabled"])),
        "recovery_max_attempts": max(0, min(10, max_att)),
        "recovery_backoff_sec": backoff,
    }


@dataclass
class RecoveryState:
    status: str = "idle"  # idle | waiting_network | waiting_native | attempting | succeeded | cancelled | blocked | exhausted | manual_required
    attempt: int = 0
    max_attempts: int = 3
    backoff_seconds: list[float] = field(default_factory=lambda: list(DEFAULT_RECOVERY_BACKOFF))
    next_attempt_at: float = 0.0
    reason: Optional[str] = None
    blocked_reason: Optional[str] = None
    conversation_key: Optional[str] = None
    cancelled: bool = False

    def to_dict(self) -> dict[str, Any]:
        return {
            "status": self.status,
            "attempt": self.attempt,
            "maxAttempts": self.max_attempts,
            "backoffSeconds": list(self.backoff_seconds),
            "nextAttemptAt": self.next_attempt_at,
            "reason": self.reason,
            "blockedReason": self.blocked_reason,
            "conversationKey": self.conversation_key,
            "cancelled": self.cancelled,
        }

    @classmethod
    def from_dict(cls, data: Any) -> "RecoveryState":
        if not isinstance(data, dict):
            return cls()
        raw_b = data.get("backoffSeconds")
        backoff = (
            [float(x) for x in raw_b if isinstance(x, (int, float))]
            if isinstance(raw_b, list) and raw_b
            else list(DEFAULT_RECOVERY_BACKOFF)
        )
        return cls(
            status=str(data.get("status", "idle")),
            attempt=int(data.get("attempt", 0) or 0),
            max_attempts=int(data.get("maxAttempts", 3) or 3),
            backoff_seconds=backoff,
            next_attempt_at=float(data.get("nextAttemptAt", 0.0) or 0.0),
            reason=data.get("reason"),
            blocked_reason=data.get("blockedReason"),
            conversation_key=data.get("conversationKey"),
            cancelled=bool(data.get("cancelled", False)),
        )


@dataclass
class MonitorState:
    schema_version: int = 2
    seq: int = 0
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
    conversation_key: Optional[str] = None
    has_reconnect_control: Optional[bool] = None
    network_available: bool = True
    mic_available: bool = True
    request_foreground: bool = False
    updated_at: float = 0.0
    last_heartbeat_at: float = 0.0
    host_pid: Optional[int] = None
    host_connected: bool = False
    recovery: RecoveryState = field(default_factory=RecoveryState)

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
            "seq": self.seq,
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
            "conversationKey": self.conversation_key,
            "hasReconnectControl": self.has_reconnect_control,
            "networkAvailable": self.network_available,
            "micAvailable": self.mic_available,
            "requestForeground": self.request_foreground,
            "updatedAt": self.updated_at,
            "lastHeartbeatAt": self.last_heartbeat_at,
            "hostPid": self.host_pid,
            "hostConnected": self.host_connected,
            "recovery": self.recovery.to_dict(),
        }

    @classmethod
    def from_public_dict(cls, data: dict[str, Any]) -> "MonitorState":
        banner = data.get("alertBanner") if isinstance(data.get("alertBanner"), dict) else {}
        return cls(
            schema_version=int(data.get("schemaVersion", 2)),
            seq=int(data.get("seq", 0) or 0),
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
            conversation_key=data.get("conversationKey"),
            has_reconnect_control=data.get("hasReconnectControl"),
            network_available=bool(data.get("networkAvailable", True)),
            mic_available=bool(data.get("micAvailable", True)),
            request_foreground=bool(data.get("requestForeground", False)),
            updated_at=float(data.get("updatedAt", 0.0) or 0.0),
            last_heartbeat_at=float(data.get("lastHeartbeatAt", 0.0) or 0.0),
            host_pid=data.get("hostPid"),
            host_connected=bool(data.get("hostConnected", False)),
            recovery=RecoveryState.from_dict(data.get("recovery")),
        )


def _clone_state(cur: MonitorState, now: float, event_type: str, source: Optional[str] = None, **updates: Any) -> MonitorState:
    payload = asdict(cur)
    payload["recovery"] = RecoveryState.from_dict(cur.recovery.to_dict())
    payload.update(updates)
    payload["updated_at"] = now
    payload["last_event_type"] = event_type
    payload["seq"] = cur.seq + 1
    if source:
        payload["last_event_source"] = source
    return MonitorState(**payload)


def _can_emit_alarm(
    cur: MonitorState,
    now: float,
    alerts_enabled: bool,
    cooldown_sec: float,
    reason_key: Optional[str] = None,
    fresh_from_active: bool = False,
) -> bool:
    if not alerts_enabled:
        return False
    # Qualquer queda real partindo de uma chamada confirmada ativa é uma nova queda independente
    if fresh_from_active:
        return True
    if reason_key and cur.last_drop_reason and reason_key != cur.last_drop_reason:
        return True
    ref_ts = cur.last_drop_alert_at if reason_key else cur.last_alert_at
    if ref_ts <= 0.0:
        return True
    return (now - ref_ts) >= max(3.0, cooldown_sec)


def _init_recovery_for_drop(
    reason: str,
    cur: MonitorState,
    now: float,
    recovery_enabled: bool,
    max_attempts: int,
    backoff_sec: list[float],
    net_available: bool,
    has_control: Optional[bool],
) -> RecoveryState:
    if not recovery_enabled:
        return RecoveryState(
            status="manual_required",
            max_attempts=max_attempts,
            backoff_seconds=list(backoff_sec),
            reason="Recuperação automática desativada nas preferências.",
            blocked_reason="disabled",
            conversation_key=cur.conversation_key,
        )
    if reason in HARD_BLOCK_ERRORS:
        return RecoveryState(
            status="blocked",
            max_attempts=max_attempts,
            backoff_seconds=list(backoff_sec),
            reason="Recuperação automática bloqueada por erro não recuperável.",
            blocked_reason=reason,
            conversation_key=cur.conversation_key,
        )
    if reason == "window_closed":
        return RecoveryState(
            status="manual_required",
            max_attempts=max_attempts,
            backoff_seconds=list(backoff_sec),
            reason="Aba da chamada foi fechada; reabra manualmente o cliente oficial.",
            blocked_reason="window_closed",
            conversation_key=cur.conversation_key,
        )
    if reason == "mic_lost":
        return RecoveryState(
            status="manual_required",
            max_attempts=max_attempts,
            backoff_seconds=list(backoff_sec),
            reason="Verifique o dispositivo de microfone antes de retomar.",
            blocked_reason="mic_lost",
            conversation_key=cur.conversation_key,
        )
    if has_control is False:
        return RecoveryState(
            status="manual_required",
            max_attempts=max_attempts,
            backoff_seconds=list(backoff_sec),
            reason="Controle oficial de retomada indisponível na interface atual.",
            blocked_reason="no_control_available",
            conversation_key=cur.conversation_key,
        )
    if max_attempts <= 0:
        return RecoveryState(
            status="manual_required",
            max_attempts=0,
            backoff_seconds=list(backoff_sec),
            reason="Limite de tentativas configurado como 0.",
            blocked_reason="zero_max_attempts",
            conversation_key=cur.conversation_key,
        )
    delay = backoff_sec[0] if backoff_sec else DEFAULT_RECOVERY_BACKOFF[0]
    if not net_available:
        return RecoveryState(
            status="waiting_network",
            attempt=0,
            max_attempts=max_attempts,
            backoff_seconds=list(backoff_sec),
            next_attempt_at=0.0,
            reason="Aguardando rede disponível para iniciar recuperação.",
            conversation_key=cur.conversation_key,
        )
    return RecoveryState(
        status="waiting_native",
        attempt=0,
        max_attempts=max_attempts,
        backoff_seconds=list(backoff_sec),
        next_attempt_at=now + delay,
        reason="Aguardando recuperação nativa do cliente oficial antes da 1ª tentativa.",
        conversation_key=cur.conversation_key,
    )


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
    conversation_key: Optional[str] = None,
    explicit_handover: bool = False,
    has_reconnect_control: Optional[bool] = None,
    recovery_enabled: bool = False,
    recovery_max_attempts: int = 3,
    recovery_backoff_sec: Optional[list[float]] = None,
) -> tuple[MonitorState, Optional[str], bool, bool]:
    """
    Retorna: (novo_estado, som_a_tocar, notificar, deduplicado)
    """
    backoff = list(recovery_backoff_sec or DEFAULT_RECOVERY_BACKOFF)

    # Isolamento estrito de posse:
    # 1) Escopo /other nunca assume ou contamina chamada sem handover explícito.
    if (
        page_scope
        and page_scope != "/dots"
        and event_type in (CALL_CLAIM_EVENTS | DROP_EVENTS | {"signal_unavailable", "heartbeat", "scope_changed"})
        and not explicit_handover
        and event_type not in USER_LOCAL_COMMANDS
    ):
        if not (session_id and cur.session_id and session_id == cur.session_id):
            return cur, None, False, True

    # 2) Se há chamada viva ou pendente de outra sessão/aba, bloqueia tomada sem explicit_handover.
    if (
        session_id
        and cur.session_id
        and session_id != cur.session_id
        and is_live(cur.state)
        and not explicit_handover
        and event_type not in USER_LOCAL_COMMANDS
    ):
        if event_type in (CALL_CLAIM_EVENTS | DROP_EVENTS | GLOBAL_EVENTS | {"signal_unavailable", "heartbeat", "scope_changed"}):
            return cur, None, False, True

    # 3) Eventos globais de rede/mic com tab_id diferente da aba dona são ignorados.
    if (
        event_type in GLOBAL_EVENTS
        and tab_id is not None
        and cur.tab_id is not None
        and tab_id != cur.tab_id
        and is_live(cur.state)
        and not explicit_handover
    ):
        return cur, None, False, True

    # 1. Silêncio, pausa, processamento e demora de resposta NUNCA indicam queda
    if event_type in ("silence_or_pause", "processing_delay", "no_response_timeout"):
        labels = {
            "silence_or_pause": "Silêncio ou pausa observados — chamada preservada.",
            "processing_delay": "Processamento em andamento — não é perda de conexão.",
            "no_response_timeout": "Ausência temporária de resposta — não é perda confirmada de conexão.",
        }
        return _clone_state(cur, now, event_type, source, request_foreground=False, last_cause_label=detail or labels[event_type]), None, False, False

    # 2. Heartbeat da chamada ativa (atualiza timestamp sem alterar estado/alarme)
    if event_type == "heartbeat":
        if not is_live(cur.state):
            return cur, None, False, True
        return _clone_state(
            cur,
            now,
            event_type,
            source,
            last_heartbeat_at=now,
            has_reconnect_control=has_reconnect_control if has_reconnect_control is not None else cur.has_reconnect_control,
            request_foreground=False,
        ), None, False, False

    # 3. Mudança de rota/conversa SPA — bloqueia recuperação automática se trocou de conversa
    if event_type == "scope_changed":
        new_conv = conversation_key or cur.conversation_key
        changed_conv = bool(cur.conversation_key and new_conv and new_conv != cur.conversation_key)
        rec = RecoveryState.from_dict(cur.recovery.to_dict())
        if changed_conv and rec.status in ("waiting_network", "waiting_native", "attempting"):
            rec.status = "blocked"
            rec.blocked_reason = "conversation_changed"
            rec.reason = "Recuperação automática bloqueada porque a conversa foi alterada."
            rec.next_attempt_at = 0.0
        return _clone_state(
            cur,
            now,
            event_type,
            source,
            page_scope=page_scope or cur.page_scope,
            conversation_key=new_conv,
            recovery=rec,
            last_cause_label=detail or cur.last_cause_label,
            request_foreground=False,
        ), None, False, False

    # 4. Aba em recarga/navegação (pagehide NÃO confirma queda)
    if event_type == "page_unloading":
        return _clone_state(
            cur,
            now,
            event_type,
            source,
            request_foreground=False,
            last_cause_label=detail or "Aba oficial recarregando ou navegando; aguardando sinal.",
        ), None, False, False

    # 5. Reconhecimento explícito / cancelamento de recuperação / reabrir / reset
    if event_type == "user_acknowledge":
        return _clone_state(
            cur,
            now,
            event_type,
            source or "user_action",
            alert_acknowledged=True,
            alert_persistent=False,
            request_foreground=False,
        ), None, False, False

    if event_type == "cancel_recovery":
        rec = RecoveryState.from_dict(cur.recovery.to_dict())
        rec.status = "cancelled"
        rec.cancelled = True
        rec.next_attempt_at = 0.0
        rec.reason = "Recuperação automática cancelada pelo usuário."
        return _clone_state(
            cur,
            now,
            event_type,
            source or "user_action",
            recovery=rec,
            last_cause_label="Recuperação automática cancelada pelo usuário.",
            request_foreground=False,
        ), None, False, False

    # Reabrir chamada NÃO reseta o estado de chamada; aguarda confirmação real (call_active/user_hangup)
    if event_type == "user_reopen_call":
        return _clone_state(
            cur,
            now,
            event_type,
            source or "user_action",
            last_cause_label="Cliente oficial focado/aberto; aguardando confirmação real de retomada.",
            request_foreground=False,
        ), None, False, False

    if event_type == "reset_inactive":
        return MonitorState(
            seq=cur.seq + 1,
            state="inativa",
            network_available=cur.network_available,
            mic_available=cur.mic_available,
            last_event_type=event_type,
            last_event_source=source or "user_action",
            last_cause_label="Monitor retornado para chamada inativa.",
            updated_at=now,
            host_pid=cur.host_pid,
            host_connected=cur.host_connected,
        ), None, False, False

    # 6. Encerramento voluntário nunca dispara alarme e sempre bloqueia recuperação automática
    if event_type == "user_hangup":
        return MonitorState(
            seq=cur.seq + 1,
            state="encerramento_intencional",
            network_available=cur.network_available,
            mic_available=cur.mic_available,
            last_event_type=event_type,
            last_event_source=source or "user_action",
            last_cause_label=detail or "Chamada encerrada voluntariamente pelo usuário.",
            updated_at=now,
            host_pid=cur.host_pid,
            host_connected=cur.host_connected,
            recovery=RecoveryState(
                status="blocked",
                max_attempts=recovery_max_attempts,
                backoff_seconds=backoff,
                blocked_reason="manual_hangup",
                reason="Encerramento manual confirmado; retomada automática bloqueada.",
                conversation_key=cur.conversation_key,
            ),
        ), None, False, False

    # 7. Retorno de rede / microfone: APENAS atualiza disponibilidade (NÃO toca reconnected nem muda para ativa!)
    if event_type == "network_restored":
        rec = RecoveryState.from_dict(cur.recovery.to_dict())
        if cur.state == "desconectada" and rec.status == "waiting_network":
            delay = rec.backoff_seconds[0] if rec.backoff_seconds else DEFAULT_RECOVERY_BACKOFF[0]
            rec.status = "waiting_native"
            rec.next_attempt_at = now + delay
            rec.reason = "Rede disponível; aguardando recuperação nativa do cliente oficial."
        return _clone_state(
            cur,
            now,
            event_type,
            source,
            network_available=True,
            recovery=rec,
            request_foreground=False,
            last_cause_label=detail or "Rede disponível novamente; aguardando confirmação real da chamada.",
        ), None, False, False

    if event_type == "mic_restored":
        return _clone_state(
            cur,
            now,
            event_type,
            source,
            mic_available=True,
            request_foreground=False,
            last_cause_label=detail or "Dispositivo de microfone disponível novamente; aguardando confirmação da chamada.",
        ), None, False, False

    # 8. Resultado de tentativa automática de retomada
    if event_type == "recovery_attempt_result":
        rec = RecoveryState.from_dict(cur.recovery.to_dict())
        ok = bool(detail == "ok" or source == "recovery_ok")
        if rec.cancelled or rec.status == "cancelled":
            return cur, None, False, True
        if not ok:
            reason_code = detail or "attempt_failed"
            if reason_code in HARD_BLOCK_ERRORS or reason_code in ("conversation_changed", "no_control_available"):
                rec.status = "blocked" if reason_code in HARD_BLOCK_ERRORS or reason_code == "conversation_changed" else "manual_required"
                rec.blocked_reason = reason_code
                rec.next_attempt_at = 0.0
                rec.reason = f"Recuperação automática interrompida: {reason_code}."
            elif rec.attempt >= rec.max_attempts:
                rec.status = "exhausted"
                rec.next_attempt_at = 0.0
                rec.reason = "Tentativas automáticas esgotadas; retome manualmente no cliente oficial."
            else:
                idx = min(rec.attempt, len(rec.backoff_seconds) - 1)
                rec.status = "waiting_native"
                rec.next_attempt_at = now + rec.backoff_seconds[idx]
                rec.reason = f"Tentativa {rec.attempt}/{rec.max_attempts} não confirmada ({reason_code})."
        return _clone_state(cur, now, event_type, source or "recovery_controller", recovery=rec, request_foreground=False), None, False, False

    # 9. Conectando
    if event_type == "call_connecting":
        if cur.state == "conectando" and (not session_id or session_id == cur.session_id):
            return _clone_state(cur, now, event_type, source, last_heartbeat_at=now, request_foreground=False), None, False, True
        return _clone_state(
            cur,
            now,
            event_type,
            source or "official_extension",
            state="conectando",
            disconnect_reason=None,
            last_cause_label=detail or "Conectando à chamada oficial.",
            session_id=session_id or cur.session_id,
            tab_id=tab_id if tab_id is not None else cur.tab_id,
            page_scope=page_scope or cur.page_scope or "/dots",
            conversation_key=conversation_key or cur.conversation_key,
            has_reconnect_control=has_reconnect_control if has_reconnect_control is not None else cur.has_reconnect_control,
            last_heartbeat_at=now,
            request_foreground=False,
        ), None, False, False

    # 10. Chamada ativa — ÚNICO evento que confirma reconexão e dispara som `reconnected`
    if event_type == "call_active":
        if cur.state == "ativa" and (not session_id or session_id == cur.session_id):
            return _clone_state(cur, now, event_type, source, last_heartbeat_at=now, request_foreground=False), None, False, True
        recovered = cur.state in ("desconectada", "reconectando", "desconhecido")
        sound = "reconnected" if (recovered and alerts_enabled and distinct_reconnect_tone) else None
        notify = bool(recovered and alerts_enabled)
        rec = RecoveryState(
            status="succeeded" if recovered else "idle",
            attempt=cur.recovery.attempt if recovered else 0,
            max_attempts=recovery_max_attempts,
            backoff_seconds=backoff,
            reason="Chamada ativa confirmada pelo cliente oficial." if recovered else None,
            conversation_key=conversation_key or cur.conversation_key,
        )
        nxt = MonitorState(
            seq=cur.seq + 1,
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
            last_cause_label="Reconexão confirmada na chamada oficial." if recovered else (detail or "Chamada ativa confirmada."),
            last_alert_sound=sound or cur.last_alert_sound,
            session_id=session_id or cur.session_id,
            tab_id=tab_id if tab_id is not None else cur.tab_id,
            page_scope=page_scope or cur.page_scope or "/dots",
            conversation_key=conversation_key or cur.conversation_key,
            has_reconnect_control=has_reconnect_control if has_reconnect_control is not None else cur.has_reconnect_control,
            network_available=cur.network_available,
            mic_available=cur.mic_available,
            request_foreground=False,
            updated_at=now,
            last_heartbeat_at=now,
            host_pid=cur.host_pid,
            host_connected=cur.host_connected,
            recovery=rec,
        )
        return nxt, sound, notify, False

    if event_type == "call_reconnecting":
        if cur.state == "reconectando":
            return _clone_state(cur, now, event_type, source, last_heartbeat_at=now, request_foreground=False), None, False, True
        return _clone_state(
            cur,
            now,
            event_type,
            source or "official_extension",
            state="reconectando",
            alert_title="Reconectando chamada",
            alert_body="Aguardando confirmação da conexão pelo cliente oficial.",
            alert_urgency="warning",
            alert_persistent=True,
            alert_acknowledged=False,
            last_cause_label=detail or "Cliente oficial tentando reconectar.",
            session_id=session_id or cur.session_id,
            tab_id=tab_id if tab_id is not None else cur.tab_id,
            page_scope=page_scope or cur.page_scope or "/dots",
            conversation_key=conversation_key or cur.conversation_key,
            last_heartbeat_at=now,
            request_foreground=False,
        ), None, False, False

    # 11. Quedas confirmadas ou erros bloqueantes (rede / transporte / microfone / janela / auth / rate / serviço)
    if event_type in (DROP_EVENTS | HARD_BLOCK_ERRORS):
        net_avail = False if event_type == "network_lost" else cur.network_available
        mic_avail = False if event_type == "mic_lost" else cur.mic_available
        has_ctrl = has_reconnect_control if has_reconnect_control is not None else cur.has_reconnect_control

        if cur.state == "desconectada" and cur.disconnect_reason == event_type:
            return _clone_state(
                cur,
                now,
                event_type,
                source,
                network_available=net_avail,
                mic_available=mic_avail,
                has_reconnect_control=has_ctrl,
                request_foreground=False,
            ), None, False, True

        if not is_live(cur.state):
            return _clone_state(
                cur,
                now,
                event_type,
                source,
                network_available=net_avail,
                mic_available=mic_avail,
                has_reconnect_control=has_ctrl,
                request_foreground=False,
                last_cause_label=detail or f"{event_type} registrado fora de chamada ativa.",
            ), None, False, False

        fresh_from_active = cur.state == "ativa"
        can_alarm = _can_emit_alarm(
            cur,
            now,
            alerts_enabled,
            cooldown_sec,
            reason_key=event_type,
            fresh_from_active=fresh_from_active,
        )
        title_map = {
            "network_lost": "Chamada desconectada",
            "call_disconnected": "Chamada desconectada",
            "mic_lost": "Microfone desconectado",
            "window_closed": "Chamada desconectada",
            "auth_error": "Autenticação necessária",
            "rate_limit": "Limite de uso atingido",
            "service_unavailable": "Serviço indisponível",
        }
        body_map = {
            "network_lost": "Perda real de rede detectada durante a chamada ativa.",
            "call_disconnected": "Perda de transporte ou encerramento inesperado detectado na interface oficial.",
            "mic_lost": "Dispositivo de entrada perdido durante a chamada ativa.",
            "window_closed": "Janela oficial da chamada foi encerrada enquanto ativa.",
            "auth_error": "Sessão expirada ou erro de autenticação no cliente oficial.",
            "rate_limit": "Limite de uso atingido; retomada automática bloqueada.",
            "service_unavailable": "Serviço de voz indisponível no momento.",
        }
        rec = _init_recovery_for_drop(
            event_type,
            cur,
            now,
            recovery_enabled,
            recovery_max_attempts,
            backoff,
            net_avail,
            has_ctrl,
        )
        sound = "disconnected" if can_alarm else None
        nxt = _clone_state(
            cur,
            now,
            event_type,
            source,
            state="desconectada",
            disconnect_reason=event_type,
            last_alert_at=now if can_alarm else cur.last_alert_at,
            last_drop_alert_at=now if can_alarm else cur.last_drop_alert_at,
            last_drop_reason=event_type if can_alarm else cur.last_drop_reason,
            alert_title=title_map[event_type],
            alert_body=detail or body_map[event_type],
            alert_urgency="critical",
            alert_persistent=True,
            alert_acknowledged=False,
            last_alert_sound=sound or cur.last_alert_sound,
            last_cause_label=detail or body_map[event_type],
            network_available=net_avail,
            mic_available=mic_avail,
            has_reconnect_control=has_ctrl,
            request_foreground=bool(can_alarm and bring_to_front),
            recovery=rec,
        )
        return nxt, sound, can_alarm, False

    # 12. Sinal indisponível durante chamada ativa -> Estado desconhecido (sem falsa certeza)
    if event_type == "signal_unavailable":
        if not is_live(cur.state):
            return _clone_state(
                cur,
                now,
                event_type,
                source,
                request_foreground=False,
                last_cause_label=detail or "Sinal de estado da chamada indisponível.",
            ), None, False, False
        if cur.state == "desconhecido":
            return cur, None, False, True
        can_alarm = _can_emit_alarm(cur, now, alerts_enabled, cooldown_sec, reason_key="unknown", fresh_from_active=(cur.state == "ativa"))
        sound = "unknown_warning" if can_alarm else None
        nxt = _clone_state(
            cur,
            now,
            event_type,
            source,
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
                "conversationKey": state.conversation_key,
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
                    seq=st.seq + 1,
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
    if msg_len == 0 or msg_len > MAX_NATIVE_MSG_BYTES:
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


class _SocketClient:
    """Cliente Unix socket não-bloqueante com framing por bytes e controle de backpressure."""

    def __init__(self, sock: socket.socket) -> None:
        self.sock = sock
        self.sock.setblocking(False)
        self.recv_buf = bytearray()
        self.send_buf = bytearray()
        self.closed = False


def send_socket_command_with_ack(state_dir: Path, cmd_name: str, timeout: float = 1.2) -> tuple[bool, Optional[dict[str, Any]]]:
    sock_path = state_dir / "call-monitor.sock"
    if not sock_path.exists():
        return False, None
    client = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    client.settimeout(timeout)
    try:
        client.connect(str(sock_path))
        req = (json.dumps({"cmd": cmd_name}, ensure_ascii=False) + "\n").encode("utf-8")
        client.sendall(req)
        deadline = time.time() + timeout
        buf = bytearray()
        while time.time() < deadline:
            remaining = max(0.05, deadline - time.time())
            client.settimeout(remaining)
            try:
                chunk = client.recv(4096)
            except socket.timeout:
                break
            if not chunk:
                break
            buf.extend(chunk)
            while b"\n" in buf:
                line_bytes, rest = buf.split(b"\n", 1)
                buf = bytearray(rest)
                if not line_bytes:
                    continue
                try:
                    data = json.loads(line_bytes.decode("utf-8"))
                except Exception:
                    continue
                if data.get("ack") == cmd_name and data.get("ok") is True:
                    return True, data.get("snapshot") or data
        return False, None
    except OSError:
        return False, None
    finally:
        try:
            client.close()
        except OSError:
            pass


class CallMonitorRuntime:
    """Coordena único proprietário, persistência atômica, lock, watchdog e socket Unix."""

    def __init__(
        self,
        state_dir: Optional[Path] = None,
        config_path: Optional[Path] = None,
        acquire_host_lock: bool = True,
        emit_host_outbound=None,
    ) -> None:
        self.state_dir = state_dir or get_state_dir()
        self.config_path = config_path or get_config_path()
        self.state_file = self.state_dir / "call-state.json"
        self.lock_file = self.state_dir / "active-call.lock"
        self.owner_lock_file = self.state_dir / "call-monitor-host.lock"
        self.legacy_log = self.state_dir / "call-monitor.log"
        self.sock_path = self.state_dir / "call-monitor.sock"
        self._lock = threading.RLock()
        self._clients: list[_SocketClient] = []
        self._stop_event = threading.Event()
        self._server_sock: Optional[socket.socket] = None
        self._server_thread: Optional[threading.Thread] = None
        self._watchdog_thread: Optional[threading.Thread] = None
        self._owner_fd: Optional[int] = None
        self._emit_host_outbound = emit_host_outbound

        self.state_dir.mkdir(parents=True, exist_ok=True)
        if acquire_host_lock:
            self._acquire_owner_lock()

        recover_stale_state_and_lock(self.state_dir)
        self.state = self._load_initial_state()
        self.state.host_pid = os.getpid()
        self.state.host_connected = True
        self.state.updated_at = time.time()
        self._persist()

    def _acquire_owner_lock(self) -> None:
        fd = os.open(str(self.owner_lock_file), os.O_CREAT | os.O_RDWR, 0o600)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            owner_info = {}
            try:
                os.lseek(fd, 0, os.SEEK_SET)
                raw = os.read(fd, 2048).decode("utf-8", errors="ignore").strip()
                if raw:
                    owner_info = json.loads(raw)
            except Exception:
                pass
            os.close(fd)
            raise RuntimeError(f"host_already_running:{owner_info.get('pid', 'unknown')}")
        os.ftruncate(fd, 0)
        os.lseek(fd, 0, os.SEEK_SET)
        meta = json.dumps({"pid": os.getpid(), "startedAt": time.time(), "sockPath": str(self.sock_path)}).encode("utf-8")
        os.write(fd, meta)
        self._owner_fd = fd

    def _release_owner_lock(self) -> None:
        if self._owner_fd is not None:
            try:
                fcntl.flock(self._owner_fd, fcntl.LOCK_UN)
            except OSError:
                pass
            try:
                os.close(self._owner_fd)
            except OSError:
                pass
            self._owner_fd = None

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
            "seq": self.state.seq,
            "event": event_type,
            "state": self.state.state,
            "disconnectReason": self.state.disconnect_reason,
            "sessionId": self.state.session_id,
            "conversationKey": self.state.conversation_key,
        }
        if extra:
            entry.update(extra)
        with self.legacy_log.open("a", encoding="utf-8") as logf:
            logf.write(json.dumps(entry, ensure_ascii=False) + "\n")

    def _enqueue_client_locked(self, client: _SocketClient, payload_bytes: bytes) -> None:
        if client.closed:
            return
        if len(client.send_buf) + len(payload_bytes) > MAX_SOCKET_SEND_BYTES:
            # Backpressure: derruba cliente lento/travado sem bloquear monitor ou alertas
            client.closed = True
            return
        client.send_buf.extend(payload_bytes)

    def _broadcast_locked(self) -> None:
        line = (json.dumps(self.state.to_public_dict(), ensure_ascii=False) + "\n").encode("utf-8")
        for client in self._clients:
            self._enqueue_client_locked(client, line)

    def _send_ack_locked(self, client: _SocketClient, cmd: str, ok: bool = True, extra: Optional[dict[str, Any]] = None) -> None:
        body: dict[str, Any] = {"ok": ok, "ack": cmd, "snapshot": self.state.to_public_dict()}
        if extra:
            body.update(extra)
        self._enqueue_client_locked(client, (json.dumps(body, ensure_ascii=False) + "\n").encode("utf-8"))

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
                conversation_key=msg.get("conversationKey"),
                explicit_handover=bool(msg.get("explicitHandover", False)),
                has_reconnect_control=msg.get("hasReconnectControl"),
                recovery_enabled=cfg["recovery_enabled"],
                recovery_max_attempts=cfg["recovery_max_attempts"],
                recovery_backoff_sec=cfg["recovery_backoff_sec"],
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

    def tick_watchdog_and_recovery(self, now: Optional[float] = None, emit_side_effects: bool = True) -> dict[str, Any]:
        ts = time.time() if now is None else now
        cfg = load_runtime_config(self.config_path)
        stale_sec = float(os.environ.get("DOTKTOP_WATCHDOG_STALE_SECONDS", str(DEFAULT_WATCHDOG_STALE_SECONDS)))
        pending_outbound: Optional[dict[str, Any]] = None
        snd: Optional[str] = None
        ntf = False
        alert_title: Optional[str] = None
        alert_body: Optional[str] = None

        with self._lock:
            # 1. Watchdog de ausência de eventos/heartbeat mesmo com host vivo
            if self.state.state in ("ativa", "conectando", "reconectando"):
                ref = self.state.last_heartbeat_at or self.state.updated_at
                if ref > 0 and (ts - ref) > stale_sec:
                    nxt, snd, ntf, _ = transition(
                        self.state,
                        "signal_unavailable",
                        ts,
                        alerts_enabled=cfg["alerts_enabled"],
                        cooldown_sec=cfg["cooldown_sec"],
                        detail="Heartbeat expirado mesmo com host ativo; verifique a janela oficial.",
                        source="watchdog",
                    )
                    nxt.host_pid = os.getpid()
                    nxt.host_connected = True
                    self.state = nxt
                    alert_title = nxt.alert_title
                    alert_body = nxt.alert_body
                    self._persist()
                    self._broadcast_locked()
                    self._append_log("watchdog_expired", {"sound": snd, "notify": ntf})

            # 2. Recuperação automática opcional (somente em queda involuntária autorizada)
            rec = self.state.recovery
            if (
                self.state.state == "desconectada"
                and rec.status == "waiting_native"
                and not rec.cancelled
                and self.state.network_available
                and rec.next_attempt_at > 0
                and ts >= rec.next_attempt_at
            ):
                if rec.attempt >= rec.max_attempts:
                    rec.status = "exhausted"
                    rec.next_attempt_at = 0.0
                    rec.reason = "Tentativas automáticas esgotadas; retome manualmente."
                    self.state.seq += 1
                    self.state.updated_at = ts
                    self._persist()
                    self._broadcast_locked()
                else:
                    rec.attempt += 1
                    rec.status = "attempting"
                    rec.next_attempt_at = 0.0
                    rec.reason = f"Executando tentativa {rec.attempt}/{rec.max_attempts} no controle oficial."
                    self.state.seq += 1
                    self.state.updated_at = ts
                    self._persist()
                    self._broadcast_locked()
                    pending_outbound = {
                        "cmd": "attempt_reconnect",
                        "conversationKey": rec.conversation_key or self.state.conversation_key,
                        "attempt": rec.attempt,
                    }

            snapshot = self.state.to_public_dict()

        if pending_outbound and self._emit_host_outbound:
            try:
                self._emit_host_outbound(pending_outbound)
            except Exception:
                pass

        if emit_side_effects:
            if snd and cfg["alerts_enabled"] and cfg["volume"] > 0:
                play_sound(snd, cfg["volume"])
            if ntf and cfg["alerts_enabled"] and alert_title and alert_body:
                send_desktop_notification(alert_title, alert_body, critical=False, offer_reopen=True)

        return snapshot

    def start_background_services(self) -> None:
        self.start_socket_server()
        interval = max(0.2, float(os.environ.get("DOTKTOP_WATCHDOG_INTERVAL", str(DEFAULT_WATCHDOG_INTERVAL_SECONDS))))

        def _wd_loop() -> None:
            while not self._stop_event.wait(interval):
                self.tick_watchdog_and_recovery(emit_side_effects=True)

        self._watchdog_thread = threading.Thread(target=_wd_loop, daemon=True)
        self._watchdog_thread.start()

    def start_socket_server(self) -> None:
        # Como já detemos call-monitor-host.lock com flock exclusivo, o socket anterior é garantidamente órfão
        if self.sock_path.exists():
            try:
                self.sock_path.unlink()
            except OSError:
                pass
        srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        srv.bind(str(self.sock_path))
        os.chmod(self.sock_path, 0o600)
        srv.listen(16)
        srv.setblocking(False)
        self._server_sock = srv

        def _loop() -> None:
            while not self._stop_event.is_set():
                with self._lock:
                    # Fecha clientes marcados como overflow/erro
                    active: list[_SocketClient] = []
                    for c in self._clients:
                        if c.closed:
                            try:
                                c.sock.close()
                            except OSError:
                                pass
                        else:
                            active.append(c)
                    self._clients = active
                    rlist = [srv] + [c.sock for c in self._clients]
                    wlist = [c.sock for c in self._clients if c.send_buf]

                try:
                    readable, writable, _ = select.select(rlist, wlist, [], 0.15)
                except OSError:
                    break

                # Accept e reads
                for sock in readable:
                    if sock is srv:
                        try:
                            conn, _ = srv.accept()
                            client = _SocketClient(conn)
                            with self._lock:
                                self._clients.append(client)
                                initial = (json.dumps(self.state.to_public_dict(), ensure_ascii=False) + "\n").encode("utf-8")
                                self._enqueue_client_locked(client, initial)
                        except OSError:
                            pass
                    else:
                        client = self._find_client(sock)
                        if not client:
                            continue
                        try:
                            chunk = sock.recv(4096)
                        except BlockingIOError:
                            continue
                        except OSError:
                            chunk = b""
                        if not chunk:
                            client.closed = True
                            continue
                        client.recv_buf.extend(chunk)
                        if len(client.recv_buf) > MAX_SOCKET_LINE_BYTES * 2:
                            client.closed = True
                            continue
                        while b"\n" in client.recv_buf:
                            raw_line, rest = client.recv_buf.split(b"\n", 1)
                            client.recv_buf = bytearray(rest)
                            if len(raw_line) > MAX_SOCKET_LINE_BYTES:
                                client.closed = True
                                break
                            if not raw_line.strip():
                                continue
                            try:
                                text = raw_line.decode("utf-8")
                            except UnicodeDecodeError:
                                with self._lock:
                                    self._send_ack_locked(client, "parse", ok=False, extra={"error": "invalid_utf8"})
                                continue
                            self._handle_socket_command(client, text)

                # Flush de escrita não-bloqueante (evita bloquear monitor por cliente lento)
                for sock in writable:
                    client = self._find_client(sock)
                    if not client or client.closed or not client.send_buf:
                        continue
                    try:
                        sent = sock.send(client.send_buf)
                        if sent > 0:
                            del client.send_buf[:sent]
                    except BlockingIOError:
                        continue
                    except OSError as exc:
                        if exc.errno in (errno.EAGAIN, errno.EWOULDBLOCK):
                            continue
                        client.closed = True

        self._server_thread = threading.Thread(target=_loop, daemon=True)
        self._server_thread.start()

    def _find_client(self, sock: socket.socket) -> Optional[_SocketClient]:
        with self._lock:
            for c in self._clients:
                if c.sock is sock:
                    return c
        return None

    def _handle_socket_command(self, client: _SocketClient, raw_line: str) -> None:
        try:
            req = json.loads(raw_line)
        except Exception:
            with self._lock:
                self._send_ack_locked(client, "parse", ok=False, extra={"error": "invalid_json"})
            return
        cmd = str(req.get("cmd", ""))
        if cmd in ("subscribe", "status", "ping"):
            with self._lock:
                self._send_ack_locked(client, cmd, ok=True)
        elif cmd == "acknowledge":
            self.handle_event({"type": "user_acknowledge", "source": "user_action"}, emit_side_effects=False)
            with self._lock:
                self._send_ack_locked(client, cmd, ok=True)
        elif cmd == "reopen":
            self.handle_event({"type": "user_reopen_call", "source": "user_action"}, emit_side_effects=False)
            with self._lock:
                self._send_ack_locked(client, cmd, ok=True)
        elif cmd == "cancel_recovery":
            self.handle_event({"type": "cancel_recovery", "source": "user_action"}, emit_side_effects=False)
            with self._lock:
                self._send_ack_locked(client, cmd, ok=True)
        elif cmd == "event" and os.environ.get("DOTKTOP_ALLOW_SOCKET_EVENTS") == "1":
            ev = req.get("payload")
            if isinstance(ev, dict):
                self.handle_event(ev, emit_side_effects=bool(req.get("emitSideEffects", True)))
                with self._lock:
                    self._send_ack_locked(client, cmd, ok=True)
        else:
            with self._lock:
                self._send_ack_locked(client, cmd, ok=False, extra={"error": "unknown_cmd"})

    def shutdown_on_eof(self) -> None:
        eof_snd: Optional[str] = None
        eof_ntf = False
        eof_title: Optional[str] = None
        eof_body: Optional[str] = None
        cfg = load_runtime_config(self.config_path)

        with self._lock:
            self.state.host_connected = False
            self.state.updated_at = time.time()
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
        if self._watchdog_thread:
            self._watchdog_thread.join(timeout=1.5)
        if self._server_thread:
            self._server_thread.join(timeout=1.5)
        with self._lock:
            for c in list(self._clients):
                try:
                    c.sock.close()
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
        self._release_owner_lock()


def apply_offline_cli_command(state_dir: Path, cmd_name: str, ev_type: str) -> dict[str, Any]:
    """Encaminha ao host vivo com ACK; se comprovadamente offline, persiste sem fingir hostConnected."""
    ok, snap = send_socket_command_with_ack(state_dir, cmd_name, timeout=1.0)
    if ok and isinstance(snap, dict):
        return snap

    owner_lock = state_dir / "call-monitor-host.lock"
    state_file = state_dir / "call-state.json"
    state_dir.mkdir(parents=True, exist_ok=True)
    # Tenta flock breve para garantir que nenhum host vivo esteja subindo neste instante
    fd = os.open(str(owner_lock), os.O_CREAT | os.O_RDWR, 0o600)
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise RuntimeError("Host ativo ocupado ou sem ACK; estado não sobrescrito.")

        cur = MonitorState()
        if state_file.exists():
            try:
                cur = MonitorState.from_public_dict(json.loads(state_file.read_text(encoding="utf-8")))
            except Exception:
                pass
        nxt, _, _, _ = transition(cur, ev_type, time.time(), source="user_action")
        nxt.host_connected = False
        nxt.host_pid = None
        _atomic_write_json(state_file, nxt.to_public_dict())
        sync_active_call_lock(nxt, state_dir)
        return nxt.to_public_dict()
    finally:
        try:
            fcntl.flock(fd, fcntl.LOCK_UN)
        except OSError:
            pass
        os.close(fd)


def run_self_test() -> int:
    s = MonitorState()
    s, snd, ntf, _ = transition(s, "call_active", 1.0, session_id="s1", tab_id=10, page_scope="/dots", conversation_key="/dots")
    assert s.state == "ativa" and snd is None and not ntf
    s, snd, ntf, _ = transition(s, "silence_or_pause", 2.0, session_id="s1", page_scope="/dots")
    assert s.state == "ativa" and snd is None and not ntf
    # Isolamento de outra aba sem handover explícito
    s, snd, ntf, dedup = transition(s, "call_active", 3.0, session_id="other-tab", tab_id=20, page_scope="/dots")
    assert dedup and s.session_id == "s1"
    # Queda real -> som e alerta
    s, snd, ntf, _ = transition(s, "network_lost", 10.0, session_id="s1", page_scope="/dots")
    assert s.state == "desconectada" and snd == "disconnected" and ntf and s.request_foreground
    # Retorno de rede NÃO toca reconnected antes de call_active
    s, snd, ntf, _ = transition(s, "network_restored", 12.0, session_id="s1", page_scope="/dots")
    assert s.state == "desconectada" and s.network_available and snd is None and not ntf
    # Reconexão confirmada -> som distinto
    s, snd, ntf, _ = transition(s, "call_active", 13.0, session_id="s1", page_scope="/dots")
    assert s.state == "ativa" and snd == "reconnected" and ntf
    # Mesma causa derrubando novamente após recuperação -> novo alarme imediato
    s, snd, ntf, dedup = transition(s, "network_lost", 14.0, session_id="s1", page_scope="/dots", cooldown_sec=30.0)
    assert not dedup and snd == "disconnected" and ntf
    # Reabrir chamada NÃO reseta estado
    s, _, _, _ = transition(s, "user_reopen_call", 15.0)
    assert s.state == "desconectada"
    # Encerramento voluntário -> bloqueia recuperação automática
    s, snd, ntf, _ = transition(s, "user_hangup", 20.0, session_id="s1", page_scope="/dots", recovery_enabled=True)
    assert s.state == "encerramento_intencional" and snd is None and not ntf and s.recovery.blocked_reason == "manual_hangup"

    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)
        cfg_file = tmp_path / "config.json"
        cfg_file.write_text(json.dumps({"audio": {"enabled": True, "volume": 0}}), encoding="utf-8")
        rt = CallMonitorRuntime(state_dir=tmp_path / "state", config_path=cfg_file)
        try:
            rt.handle_event({"type": "call_active", "sessionId": "abc", "tabId": 1, "pageScope": "/dots"}, emit_side_effects=False)
            assert rt.state_file.exists() and rt.lock_file.exists()
            rt.handle_event({"type": "user_hangup", "sessionId": "abc", "pageScope": "/dots"}, emit_side_effects=False)
            assert not rt.lock_file.exists()
        finally:
            rt.shutdown_on_eof()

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
        snap = apply_offline_cli_command(state_dir, "acknowledge", "user_acknowledge")
        print(json.dumps(snap, indent=2, ensure_ascii=False))
        return 0

    if "--reopen" in sys.argv:
        snap = apply_offline_cli_command(state_dir, "reopen", "user_reopen_call")
        print(json.dumps(snap, indent=2, ensure_ascii=False))
        return 0

    if "--cancel-recovery" in sys.argv:
        snap = apply_offline_cli_command(state_dir, "cancel_recovery", "cancel_recovery")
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
        write_lock = threading.Lock()

        def emit_stdout(obj: dict[str, Any]) -> None:
            with write_lock:
                write_native_message(obj)

        try:
            rt = CallMonitorRuntime(state_dir=state_dir, emit_host_outbound=emit_stdout)
        except RuntimeError as exc:
            err_msg = str(exc)
            try:
                emit_stdout({"ok": False, "error": err_msg})
            except OSError:
                pass
            print(f"DOTKtop call-monitor recusou instância duplicada: {err_msg}", file=sys.stderr)
            return 24

        rt.start_background_services()
        try:
            while True:
                msg = read_native_message()
                if msg is None:
                    break
                if msg.get("type") == "recovery_attempt_result":
                    detail = "ok" if msg.get("ok") else str(msg.get("reason") or "attempt_failed")
                    snap = rt.handle_event(
                        {
                            "type": "recovery_attempt_result",
                            "detail": detail,
                            "source": "recovery_ok" if msg.get("ok") else "recovery_controller",
                            "sessionId": msg.get("sessionId"),
                            "tabId": msg.get("tabId"),
                            "conversationKey": msg.get("conversationKey"),
                        },
                        emit_side_effects=False,
                    )
                else:
                    snap = rt.handle_event(msg, emit_side_effects=True)
                try:
                    emit_stdout({"ok": True, "seq": snap["seq"], "state": snap["state"], "updatedAt": snap["updatedAt"]})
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
                "note": "Use --native-messaging, --status, --acknowledge, --reopen, --cancel-recovery, --reset-stale ou --self-test.",
            },
            indent=2,
            ensure_ascii=False,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
