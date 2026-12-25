#!/usr/bin/env python3
"""
DOTKtop — HUD Nativo Estilizado para Ubuntu GNOME Wayland (GTK 4 + CSS).

Reproduz a identidade visual aprovada (grafite quase preto, azul apenas em detalhes
funcionais, avatar real de boina) com os 4 estados em Gtk.Stack:
1. Recolhido (compacto)
2. Chat (atalho dedicado para a janela oficial Chrome/Chromium --app=)
3. Chamada (avatar + estado real via call-monitor.sock / call-state.json + alerta persistente)
4. Ajustes & Atualizador (configuração XDG + disparo REAL do dotktop-updater.sh)

Limitações honestas GNOME Wayland:
- Clientes Wayland padrão não podem forçar posição absoluta (x,y) nem keep-above
  arbitrário sem extensão do compositor.
- Na desconexão confirmada, win.present() solicita atenção do compositor; quando o
  Wayland apenas exibe aviso de janela pronta, a notificação crítica persistente
  via notify-send + sinal sonoro garantem que o usuário não continue falando sozinho.
"""

from __future__ import annotations

import json
import os
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any, Optional

SCRIPT_DIR = Path(__file__).resolve().parent
LAUNCHER = SCRIPT_DIR / "dotktop.sh"
UPDATER = SCRIPT_DIR / "dotktop-updater.sh"
AUDIO = SCRIPT_DIR / "dotktop-audio.py"
CALL_MONITOR = SCRIPT_DIR / "dotktop-call-monitor.py"
HOST_WRAPPER = SCRIPT_DIR / "dotktop-call-monitor-host.sh"
REGISTER_HOST = SCRIPT_DIR / "register-native-host.sh"
AVATAR_PATH = SCRIPT_DIR / "assets" / "dotktop-avatar.png"

STALE_HOST_SECONDS = 45.0

STATE_LABELS = {
    "inativa": "Chamada inativa",
    "conectando": "Conectando",
    "ativa": "Ativa",
    "reconectando": "Reconectando",
    "desconectada": "Desconectada",
    "encerramento_intencional": "Encerramento intencional",
    "desconhecido": "Estado desconhecido",
}

GTK_CSS = b"""
window, .dot-shell {
  background-color: #0B0E14;
  color: #F1F5F9;
}
.dot-card {
  background-color: #11151C;
  border: 1px solid #232A37;
  border-radius: 14px;
  padding: 14px;
}
.dot-title {
  font-weight: 700;
  font-size: 14px;
  color: #F1F5F9;
}
.dot-muted {
  color: #94A3B8;
  font-size: 12px;
}
.dot-badge {
  background: #171C26;
  border: 1px solid #262E3D;
  border-radius: 8px;
  padding: 3px 8px;
  font-size: 11px;
  font-weight: 600;
  color: #CBD5E1;
}
.dot-badge-live {
  background: #0F291E;
  border-color: #15803D;
  color: #86EFAC;
}
.dot-badge-warn {
  background: #2A1F0B;
  border-color: #92400E;
  color: #FDE68A;
}
.dot-badge-danger {
  background: #2A1215;
  border-color: #991B1B;
  color: #FCA5A5;
}
.dot-btn-primary {
  background: #2F6FED;
  color: #FFFFFF;
  border: none;
  border-radius: 10px;
  padding: 8px 14px;
  font-weight: 600;
}
.dot-btn-primary:hover {
  background: #255ED1;
}
.dot-btn-subtle {
  background: #171C26;
  color: #E2E8F0;
  border: 1px solid #262E3D;
  border-radius: 10px;
  padding: 7px 12px;
}
.dot-btn-danger {
  background: #B91C1C;
  color: #FFFFFF;
  border: none;
  border-radius: 10px;
  padding: 8px 14px;
  font-weight: 600;
}
.dot-alert-critical {
  background-color: #2A1215;
  border: 1px solid #7F1D1D;
  border-radius: 12px;
  padding: 12px;
  color: #FECACA;
}
.dot-alert-warning {
  background-color: #2A1F0B;
  border: 1px solid #92400E;
  border-radius: 12px;
  padding: 12px;
  color: #FDE68A;
}
.dot-alert-info {
  background-color: #0F1E33;
  border: 1px solid #1D4ED8;
  border-radius: 12px;
  padding: 12px;
  color: #BFDBFE;
}
"""


def get_config_path() -> Path:
    return Path(os.environ.get("XDG_CONFIG_HOME", Path.home() / ".config")) / "dotktop" / "config.json"


def get_state_dir() -> Path:
    return Path(os.environ.get("XDG_STATE_HOME", Path.home() / ".local" / "state")) / "dotktop"


def load_config(config_path: Optional[Path] = None) -> dict[str, Any]:
    path = config_path or get_config_path()
    defaults = {
        "appVersion": "0.5.0",
        "installedSha": "",
        "officialUrl": "https://chatgpt.com/dots",
        "surfaceMode": "auto",
        "autostart": False,
        "alwaysOnTopRequested": False,
        "globalShortcut": "Super+Alt+D",
        "permissions": {"microphone": "prompt"},
        "audio": {
            "enabled": True,
            "volume": 40,
            "cooldownSeconds": 12,
            "distinctReconnectTone": True,
            "bringToFrontOnDisconnect": True,
        },
        "recovery": {
            "enabled": False,
            "maxAttempts": 3,
            "backoffSeconds": [3, 10, 30],
        },
        "updater": {"repoUrl": "https://github.com/pinguelanarosca/DOTKtop.git", "branch": "main"},
    }
    if not path.exists():
        return defaults
    try:
        with path.open("r", encoding="utf-8") as fh:
            loaded = json.load(fh)
        if isinstance(loaded, dict):
            for key, val in loaded.items():
                if isinstance(val, dict) and isinstance(defaults.get(key), dict):
                    merged = dict(defaults[key])
                    merged.update(val)
                    defaults[key] = merged
                else:
                    defaults[key] = val
        return defaults
    except Exception:
        return defaults


def _is_pid_alive(pid: Any) -> bool:
    if not isinstance(pid, int) or pid <= 0:
        return False
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def read_call_state_file(state_dir: Optional[Path] = None) -> Optional[dict[str, Any]]:
    state_file = (state_dir or get_state_dir()) / "call-state.json"
    if not state_file.exists():
        return None
    try:
        return json.loads(state_file.read_text(encoding="utf-8"))
    except Exception:
        return None


def send_monitor_command(cmd_name: str, state_dir: Optional[Path] = None, timeout: float = 1.2) -> tuple[bool, Optional[dict[str, Any]]]:
    """Envia comando ao monitor e só retorna True com ACK explícito confirmado."""
    sdir = state_dir or get_state_dir()
    sock_path = sdir / "call-monitor.sock"
    if sock_path.exists():
        sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        sock.settimeout(timeout)
        try:
            sock.connect(str(sock_path))
            sock.sendall((json.dumps({"cmd": cmd_name}, ensure_ascii=False) + "\n").encode("utf-8"))
            deadline = time.time() + timeout
            buf = bytearray()
            while time.time() < deadline:
                sock.settimeout(max(0.05, deadline - time.time()))
                try:
                    chunk = sock.recv(4096)
                except socket.timeout:
                    break
                if not chunk:
                    break
                buf.extend(chunk)
                while b"\n" in buf:
                    raw_line, rest = buf.split(b"\n", 1)
                    buf = bytearray(rest)
                    if not raw_line.strip():
                        continue
                    try:
                        parsed = json.loads(raw_line.decode("utf-8"))
                    except Exception:
                        continue
                    if parsed.get("ack") == cmd_name:
                        return bool(parsed.get("ok") is True), parsed.get("snapshot")
            return False, None
        except OSError:
            pass
        finally:
            try:
                sock.close()
            except OSError:
                pass

    # Fallback CLI seguro apenas se o host não estiver acessível em socket
    cli_flag = {
        "acknowledge": "--acknowledge",
        "reopen": "--reopen",
        "cancel_recovery": "--cancel-recovery",
    }.get(cmd_name)
    if cli_flag and CALL_MONITOR.exists():
        try:
            env = os.environ.copy()
            env["XDG_STATE_HOME"] = str(sdir.parent)
            res = subprocess.run(
                [sys.executable, str(CALL_MONITOR), cli_flag],
                env=env,
                capture_output=True,
                text=True,
                timeout=3.0,
                check=False,
            )
            if res.returncode == 0 and res.stdout.strip():
                return True, json.loads(res.stdout)
        except Exception:
            return False, None
    return False, None


def should_apply_snapshot(last_seq: int, incoming: Optional[dict[str, Any]]) -> bool:
    if not isinstance(incoming, dict):
        return False
    inc_seq = incoming.get("seq")
    if isinstance(inc_seq, int) and last_seq > 0 and inc_seq < last_seq:
        return False
    return True


def resolve_hud_display_state(
    raw_snap: Optional[dict[str, Any]],
    now: Optional[float] = None,
    cfg: Optional[dict[str, Any]] = None,
    pid_alive_fn=_is_pid_alive,
) -> dict[str, Any]:
    now_ts = time.time() if now is None else now
    audio_cfg = (cfg or {}).get("audio") if isinstance((cfg or {}).get("audio"), dict) else {}
    bring_to_front = bool(audio_cfg.get("bringToFrontOnDisconnect", True))

    if not raw_snap:
        return {
            "seq": 0,
            "state": "inativa",
            "stateLabel": "Chamada inativa",
            "causeLabel": "Aguardando sinal suportado do cliente oficial (extensão opt-in ou ações do HUD).",
            "banner": None,
            "recovery": {"status": "idle", "attempt": 0, "maxAttempts": 3, "reason": None},
            "shouldShowBanner": False,
            "shouldPresentWindow": False,
            "lastAlertAt": 0.0,
        }

    state = str(raw_snap.get("state", "inativa"))
    cause_label = str(raw_snap.get("lastCauseLabel") or "Aguardando sinal suportado.")
    banner = raw_snap.get("alertBanner") if isinstance(raw_snap.get("alertBanner"), dict) else None
    updated_at = float(raw_snap.get("updatedAt", 0.0) or 0.0)
    host_pid = raw_snap.get("hostPid")
    host_connected = bool(raw_snap.get("hostConnected", False))
    last_alert_at = float(raw_snap.get("lastAlertAt", 0.0) or 0.0)

    # Se uma chamada parecia viva mas o observador caiu ou parou de enviar heartbeat,
    # sinalizar estado desconhecido honestamente (sem inventar queda confirmada).
    if state in ("ativa", "conectando", "reconectando"):
        stale_by_age = updated_at > 0 and (now_ts - updated_at) > STALE_HOST_SECONDS
        dead_host = (host_pid is not None and not pid_alive_fn(host_pid)) or (not host_connected and stale_by_age)
        if stale_by_age or dead_host:
            state = "desconhecido"
            cause_label = "Observador sem sinal recente; verifique a chamada no cliente oficial."
            banner = {
                "title": "Não foi possível confirmar a conexão",
                "body": "O observador da extensão ficou inativo durante a chamada. Confira a janela oficial.",
                "urgency": "warning",
                "persistent": True,
                "acknowledged": False,
                "actionLabel": "Reabrir chamada",
            }

    acknowledged = bool(banner.get("acknowledged", False)) if banner else True
    show_banner = bool(banner and not acknowledged)
    should_present = bool(
        state == "desconectada"
        and show_banner
        and bring_to_front
        and bool(raw_snap.get("requestForeground", True))
    )

    recovery = raw_snap.get("recovery") if isinstance(raw_snap.get("recovery"), dict) else {"status": "idle", "attempt": 0, "maxAttempts": 3, "reason": None}
    return {
        "seq": int(raw_snap.get("seq", 0) or 0),
        "state": state,
        "stateLabel": STATE_LABELS.get(state, state),
        "causeLabel": cause_label,
        "banner": banner,
        "recovery": recovery,
        "shouldShowBanner": show_banner,
        "shouldPresentWindow": should_present,
        "lastAlertAt": last_alert_at,
    }


def run_self_check() -> int:
    assert LAUNCHER.exists(), f"Launcher ausente: {LAUNCHER}"
    assert UPDATER.exists(), f"Updater ausente: {UPDATER}"
    assert AUDIO.exists(), f"Audio ausente: {AUDIO}"
    assert CALL_MONITOR.exists(), f"Call monitor ausente: {CALL_MONITOR}"
    assert HOST_WRAPPER.exists(), f"Wrapper Native Messaging ausente: {HOST_WRAPPER}"
    assert REGISTER_HOST.exists(), f"Script de registro Native Messaging ausente: {REGISTER_HOST}"

    # Verifica resolução de estado offline/desconhecido em modo headless
    d1 = resolve_hud_display_state(None, now=100.0)
    assert d1["state"] == "inativa" and not d1["shouldShowBanner"]
    d2 = resolve_hud_display_state(
        {
            "state": "ativa",
            "updatedAt": 10.0,
            "hostPid": 999999,
            "hostConnected": True,
        },
        now=100.0,
        pid_alive_fn=lambda _pid: False,
    )
    assert d2["state"] == "desconhecido" and d2["shouldShowBanner"]
    print("DOTKtop HUD self-check: OK")
    return 0


def main() -> int:
    if "--self-check" in sys.argv:
        return run_self_check()

    try:
        import gi
        gi.require_version("Gtk", "4.0")
        from gi.repository import Gdk, GLib, Gtk
    except Exception as exc:
        print(
            f"GTK4/PyGObject indisponível ({exc}). Fallback: executando {LAUNCHER} --chat",
            file=sys.stderr,
        )
        subprocess.Popen([str(LAUNCHER), "--chat"], start_new_session=True)
        return 0

    state_dir = get_state_dir()
    state_dir.mkdir(parents=True, exist_ok=True)
    pid_file = state_dir / "dotktop-hud.pid"
    pid_file.write_text(str(os.getpid()), encoding="utf-8")

    cfg = load_config()

    class DotktopHudApp(Gtk.Application):
        def __init__(self):
            super().__init__(application_id="org.dotktop.hud")
            self._stop_sock = threading.Event()
            self._last_presented_alert_at = 0.0
            self._last_applied_seq = 0

        def do_activate(self):
            provider = Gtk.CssProvider()
            provider.load_from_data(GTK_CSS)
            Gtk.StyleContext.add_provider_for_display(
                Gdk.Display.get_default(),
                provider,
                Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION,
            )

            win = Gtk.ApplicationWindow(application=self)
            win.set_title("DOTKtop")
            win.set_default_size(420, 580)
            win.add_css_class("dot-shell")

            root = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=10)
            root.set_margin_top(14)
            root.set_margin_bottom(14)
            root.set_margin_start(14)
            root.set_margin_end(14)

            # Cabeçalho com avatar de boina + badge em tempo real
            header = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=10)
            if AVATAR_PATH.exists():
                pic = Gtk.Picture.new_for_filename(str(AVATAR_PATH))
                pic.set_size_request(34, 34)
                header.append(pic)
            title_box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=1)
            title_box.set_hexpand(True)
            lbl_title = Gtk.Label(label="DOTKtop", xalign=0)
            lbl_title.add_css_class("dot-title")
            lbl_sub = Gtk.Label(label="Conversa oficial · HUD nativo", xalign=0)
            lbl_sub.add_css_class("dot-muted")
            title_box.append(lbl_title)
            title_box.append(lbl_sub)
            header.append(title_box)

            lbl_badge = Gtk.Label(label="Chamada inativa")
            lbl_badge.add_css_class("dot-badge")
            header.append(lbl_badge)
            root.append(header)

            stack = Gtk.Stack()
            stack.set_vexpand(True)

            nav = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=6)
            for page_id, label in [
                ("recolhido", "Recolhido"),
                ("chat", "Chat"),
                ("chamada", "Chamada"),
                ("ajustes", "Ajustes"),
            ]:
                btn = Gtk.Button(label=label)
                btn.add_css_class("dot-btn-subtle")
                btn.set_hexpand(True)
                btn.connect("clicked", lambda _b, pid=page_id: stack.set_visible_child_name(pid))
                nav.append(btn)
            root.append(nav)

            # 01 RECOLHIDO
            p_col = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=10)
            p_col.add_css_class("dot-card")
            lbl_col_status = Gtk.Label(label="Estado atual: Chamada inativa", xalign=0, wrap=True)
            lbl_col_status.add_css_class("dot-muted")
            p_col.append(Gtk.Label(label=f"Atalho global configurado: {cfg.get('globalShortcut', 'Super+Alt+D')}", xalign=0))
            p_col.append(lbl_col_status)
            btn_expand = Gtk.Button(label="Abrir Chat Oficial do Dot")
            btn_expand.add_css_class("dot-btn-primary")
            btn_expand.connect("clicked", lambda _b: subprocess.Popen([str(LAUNCHER), "--chat"], start_new_session=True))
            p_col.append(btn_expand)
            stack.add_named(p_col, "recolhido")

            # 02 CHAT
            p_chat = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=12)
            p_chat.add_css_class("dot-card")
            lbl_chat = Gtk.Label(
                label="Modo compatível ativo (sem janela incorporada). Para usar o Dot oficial na mesma janela sem Chrome externo, instale o shell incorporado (dotktop-poc-check).",
                wrap=True,
                xalign=0,
            )
            lbl_chat.add_css_class("dot-muted")
            p_chat.append(lbl_chat)
            btn_open_chat = Gtk.Button(label="Abrir chat oficial (modo compatível)")
            btn_open_chat.add_css_class("dot-btn-primary")
            btn_open_chat.connect("clicked", lambda _b: subprocess.Popen([str(LAUNCHER), "--chat"], start_new_session=True))
            p_chat.append(btn_open_chat)
            stack.add_named(p_chat, "chat")

            # 03 CHAMADA
            p_call = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=12)
            p_call.add_css_class("dot-card")
            if AVATAR_PATH.exists():
                big = Gtk.Picture.new_for_filename(str(AVATAR_PATH))
                big.set_size_request(104, 104)
                big.set_halign(Gtk.Align.CENTER)
                p_call.append(big)
            lbl_state = Gtk.Label(label="Estado: Chamada inativa", wrap=True, xalign=0)
            lbl_state.add_css_class("dot-title")
            lbl_cause = Gtk.Label(label="Aguardando sinal suportado do cliente oficial.", wrap=True, xalign=0)
            lbl_cause.add_css_class("dot-muted")
            p_call.append(lbl_state)
            p_call.append(lbl_cause)

            # Banner persistente de alerta real
            alert_box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=8)
            alert_box.add_css_class("dot-alert-critical")
            lbl_alert_title = Gtk.Label(label="", wrap=True, xalign=0)
            lbl_alert_title.add_css_class("dot-title")
            lbl_alert_body = Gtk.Label(label="", wrap=True, xalign=0)
            lbl_recovery = Gtk.Label(label="", wrap=True, xalign=0)
            lbl_recovery.add_css_class("dot-muted")
            lbl_recovery.set_visible(False)
            alert_actions = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=8)

            def on_reopen_clicked(_b):
                ok, snap = send_monitor_command("reopen", state_dir)
                subprocess.Popen([str(LAUNCHER), "--reopen-call"], start_new_session=True)
                if ok and snap:
                    apply_raw_snapshot(snap)

            def on_ack_clicked(_b):
                ok, snap = send_monitor_command("acknowledge", state_dir)
                if ok and snap:
                    apply_raw_snapshot(snap)

            def on_cancel_recovery(_b):
                ok, snap = send_monitor_command("cancel_recovery", state_dir)
                if ok and snap:
                    apply_raw_snapshot(snap)

            btn_alert_reopen = Gtk.Button(label="Reabrir chamada")
            btn_alert_reopen.add_css_class("dot-btn-primary")
            btn_alert_reopen.set_hexpand(True)
            btn_alert_reopen.connect("clicked", on_reopen_clicked)

            btn_alert_ack = Gtk.Button(label="Reconhecer")
            btn_alert_ack.add_css_class("dot-btn-subtle")
            btn_alert_ack.connect("clicked", on_ack_clicked)

            btn_cancel_rec = Gtk.Button(label="Cancelar retomada")
            btn_cancel_rec.add_css_class("dot-btn-subtle")
            btn_cancel_rec.connect("clicked", on_cancel_recovery)
            btn_cancel_rec.set_visible(False)

            alert_actions.append(btn_alert_reopen)
            alert_actions.append(btn_alert_ack)
            alert_box.append(lbl_alert_title)
            alert_box.append(lbl_alert_body)
            alert_box.append(lbl_recovery)
            alert_box.append(btn_cancel_rec)
            alert_box.append(alert_actions)
            alert_box.set_visible(False)
            p_call.append(alert_box)

            btn_reopen = Gtk.Button(label="Reabrir chamada no cliente oficial")
            btn_reopen.add_css_class("dot-btn-primary")
            btn_reopen.connect("clicked", on_reopen_clicked)
            p_call.append(btn_reopen)

            snd_row = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=8)
            for kind, text in [("disconnected", "Testar queda"), ("reconnected", "Testar reconexão")]:
                b = Gtk.Button(label=text)
                b.add_css_class("dot-btn-subtle")
                b.set_hexpand(True)
                b.connect(
                    "clicked",
                    lambda _b, k=kind: subprocess.Popen(
                        [sys.executable, str(AUDIO), k, str(load_config().get("audio", {}).get("volume", 40))],
                        start_new_session=True,
                    ),
                )
                snd_row.append(b)
            p_call.append(snd_row)
            stack.add_named(p_call, "chamada")

            # 04 AJUSTES & ATUALIZADOR REAL
            p_cfg = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=10)
            p_cfg.add_css_class("dot-card")
            lbl_ver = Gtk.Label(
                label=f"Versão {cfg.get('appVersion', '0.5.0')} · SHA {str(cfg.get('installedSha', ''))[:7] or 'artifact'} · modo compatível",
                xalign=0,
            )
            lbl_ver.add_css_class("dot-muted")
            p_cfg.append(lbl_ver)

            log_view = Gtk.TextView()
            log_view.set_editable(False)
            log_view.set_wrap_mode(Gtk.WrapMode.WORD_CHAR)
            log_buf = log_view.get_buffer()
            log_buf.set_text("Pronto para consultar o repositório Git configurado.\n")
            scroller = Gtk.ScrolledWindow()
            scroller.set_min_content_height(140)
            scroller.set_vexpand(True)
            scroller.set_child(log_view)

            def run_updater_flag(flag: str):
                def worker():
                    res = subprocess.run([str(UPDATER), flag], capture_output=True, text=True)
                    out = (res.stdout or "") + (res.stderr or "")
                    text = f"$ dotktop-updater {flag} (exit {res.returncode})\n{out}\n"
                    GLib.idle_add(lambda: log_buf.insert(log_buf.get_end_iter(), text))
                threading.Thread(target=worker, daemon=True).start()

            upd_row = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=6)
            for flag, lbl in [("--check", "Verificar"), ("--update", "Atualizar"), ("--rollback", "Rollback")]:
                ub = Gtk.Button(label=lbl)
                ub.add_css_class("dot-btn-primary" if flag == "--update" else "dot-btn-subtle")
                ub.set_hexpand(True)
                ub.connect("clicked", lambda _b, f=flag: run_updater_flag(f))
                upd_row.append(ub)

            p_cfg.append(upd_row)
            p_cfg.append(scroller)
            stack.add_named(p_cfg, "ajustes")

            def apply_raw_snapshot(raw: Optional[dict[str, Any]]) -> bool:
                if raw is not None and not should_apply_snapshot(self._last_applied_seq, raw):
                    return False
                current_cfg = load_config()
                resolved = resolve_hud_display_state(raw, cfg=current_cfg)
                if resolved["seq"] > self._last_applied_seq:
                    self._last_applied_seq = resolved["seq"]
                st = resolved["state"]
                lbl_badge.set_label(resolved["stateLabel"])
                for cls in ("dot-badge-live", "dot-badge-warn", "dot-badge-danger"):
                    lbl_badge.remove_css_class(cls)
                if st == "ativa":
                    lbl_badge.add_css_class("dot-badge-live")
                elif st in ("conectando", "reconectando", "desconhecido"):
                    lbl_badge.add_css_class("dot-badge-warn")
                elif st == "desconectada":
                    lbl_badge.add_css_class("dot-badge-danger")

                lbl_state.set_label(f"Estado: {resolved['stateLabel']}")
                lbl_cause.set_label(resolved["causeLabel"])
                lbl_col_status.set_label(f"Estado atual: {resolved['stateLabel']}")

                rec = resolved.get("recovery") or {}
                rec_status = rec.get("status", "idle")
                rec_reason = rec.get("reason") or ""
                if rec_status in ("waiting_network", "waiting_native", "attempting"):
                    lbl_recovery.set_label(f"Retomada ({rec.get('attempt', 0)}/{rec.get('maxAttempts', 3)}): {rec_reason}")
                    lbl_recovery.set_visible(True)
                    btn_cancel_rec.set_visible(True)
                elif rec_status in ("blocked", "exhausted", "cancelled", "manual_required") and rec_reason:
                    lbl_recovery.set_label(f"Retomada: {rec_reason}")
                    lbl_recovery.set_visible(True)
                    btn_cancel_rec.set_visible(False)
                else:
                    lbl_recovery.set_visible(False)
                    btn_cancel_rec.set_visible(False)

                if resolved["shouldShowBanner"] and resolved["banner"]:
                    b = resolved["banner"]
                    for cls in ("dot-alert-critical", "dot-alert-warning", "dot-alert-info"):
                        alert_box.remove_css_class(cls)
                    urgency = b.get("urgency", "info")
                    if urgency == "critical":
                        alert_box.add_css_class("dot-alert-critical")
                    elif urgency == "warning":
                        alert_box.add_css_class("dot-alert-warning")
                    else:
                        alert_box.add_css_class("dot-alert-info")
                    lbl_alert_title.set_label(str(b.get("title", "Aviso de chamada")))
                    lbl_alert_body.set_label(str(b.get("body", "")))
                    alert_box.set_visible(True)
                else:
                    alert_box.set_visible(False)

                if resolved["shouldPresentWindow"] and resolved["lastAlertAt"] > self._last_presented_alert_at:
                    self._last_presented_alert_at = resolved["lastAlertAt"]
                    stack.set_visible_child_name("chamada")
                    win.present()

                return False

            def socket_listener():
                sock_path = state_dir / "call-monitor.sock"
                buf = ""
                while not self._stop_sock.is_set():
                    if not sock_path.exists():
                        time.sleep(0.8)
                        continue
                    client = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
                    client.settimeout(2.0)
                    try:
                        client.connect(str(sock_path))
                        while not self._stop_sock.is_set():
                            try:
                                data = client.recv(4096)
                            except socket.timeout:
                                continue
                            if not data:
                                break
                            buf += data.decode("utf-8", errors="ignore")
                            while "\n" in buf:
                                line, buf = buf.split("\n", 1)
                                line = line.strip()
                                if not line:
                                    continue
                                try:
                                    parsed = json.loads(line)
                                    GLib.idle_add(apply_raw_snapshot, parsed)
                                except Exception:
                                    pass
                    except OSError:
                        time.sleep(0.8)
                    finally:
                        try:
                            client.close()
                        except OSError:
                            pass

            def poll_fallback() -> bool:
                apply_raw_snapshot(read_call_state_file(state_dir))
                return not self._stop_sock.is_set()

            apply_raw_snapshot(read_call_state_file(state_dir))
            threading.Thread(target=socket_listener, daemon=True).start()
            GLib.timeout_add(1200, poll_fallback)

            def on_close_request(_w):
                self._stop_sock.set()
                return False

            win.connect("close-request", on_close_request)

            stack.set_visible_child_name("chat")
            root.append(stack)
            win.set_child(root)
            win.present()

    try:
        return DotktopHudApp().run(None)
    finally:
        if pid_file.exists():
            try:
                if pid_file.read_text(encoding="utf-8").strip() == str(os.getpid()):
                    pid_file.unlink()
            except Exception:
                pass


if __name__ == "__main__":
    raise SystemExit(main())
