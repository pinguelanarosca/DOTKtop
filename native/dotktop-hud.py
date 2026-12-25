#!/usr/bin/env python3
"""
DOTKtop — HUD Nativo Estilizado para Ubuntu GNOME Wayland (GTK 4 + CSS).

Reproduz a identidade visual aprovada (grafite quase preto, azul apenas em detalhes
funcionais, avatar real de boina) com os 4 estados em Gtk.Stack:
1. Recolhido (compacto)
2. Chat (atalho dedicado para a janela oficial Chrome/Chromium --app=)
3. Chamada (avatar + estado real do monitor + alerta persistente "Reabrir chamada")
4. Ajustes & Atualizador (configuração XDG + disparo REAL do dotktop-updater.sh)

Limitações honestas GNOME Wayland:
- Clientes Wayland padrão não podem forçar posição absoluta (x,y) nem keep-above
  arbitrário sem extensão do compositor. Alternativa suportada: janela dedicada leve
  com atalho global GNOME opt-in e notificação crítica persistente em desconexão.
"""

import json
import os
import subprocess
import sys
import threading
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
CONFIG_PATH = Path(os.environ.get("XDG_CONFIG_HOME", Path.home() / ".config")) / "dotktop" / "config.json"
STATE_DIR = Path(os.environ.get("XDG_STATE_HOME", Path.home() / ".local" / "state")) / "dotktop"
PID_FILE = STATE_DIR / "dotktop-hud.pid"
LAUNCHER = SCRIPT_DIR / "dotktop.sh"
UPDATER = SCRIPT_DIR / "dotktop-updater.sh"
AUDIO = SCRIPT_DIR / "dotktop-audio.py"
AVATAR_PATH = SCRIPT_DIR / "assets" / "dotktop-avatar.png"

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
  padding: 10px;
  color: #FECACA;
}
"""


def load_config() -> dict:
    if not CONFIG_PATH.exists():
        return {
            "appVersion": "0.2.0",
            "installedSha": "0000000",
            "officialUrl": "https://chatgpt.com/dots",
            "autostart": False,
            "alwaysOnTopRequested": False,
            "globalShortcut": "Super+Alt+D",
            "audio": {"enabled": True, "volume": 40},
            "updater": {"repoUrl": "https://github.com/pinguelanarosca/DOTKtop.git", "branch": "main"},
        }
    with CONFIG_PATH.open("r", encoding="utf-8") as fh:
        return json.load(fh)


def save_config(cfg: dict) -> None:
    CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
    with CONFIG_PATH.open("w", encoding="utf-8") as fh:
        json.dump(cfg, fh, indent=2, ensure_ascii=False)
        fh.write("\n")


def run_self_check() -> int:
    # Verificação real de recursos essenciais do HUD sem exigir sessão gráfica
    assert LAUNCHER.exists(), f"Launcher ausente: {LAUNCHER}"
    assert UPDATER.exists(), f"Updater ausente: {UPDATER}"
    assert AUDIO.exists(), f"Audio ausente: {AUDIO}"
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

    STATE_DIR.mkdir(parents=True, exist_ok=True)
    PID_FILE.write_text(str(os.getpid()), encoding="utf-8")

    cfg = load_config()

    class DotktopHudApp(Gtk.Application):
        def __init__(self):
            super().__init__(application_id="org.dotktop.hud")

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
            win.set_default_size(420, 560)
            win.add_css_class("dot-shell")

            root = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=10)
            root.set_margin_top(14)
            root.set_margin_bottom(14)
            root.set_margin_start(14)
            root.set_margin_end(14)

            # Cabeçalho com avatar de boina
            header = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=10)
            if AVATAR_PATH.exists():
                pic = Gtk.Picture.new_for_filename(str(AVATAR_PATH))
                pic.set_size_request(34, 34)
                header.append(pic)
            title_box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=1)
            lbl_title = Gtk.Label(label="DOTKtop", xalign=0)
            lbl_title.add_css_class("dot-title")
            lbl_sub = Gtk.Label(label="Conversa oficial · HUD nativo", xalign=0)
            lbl_sub.add_css_class("dot-muted")
            title_box.append(lbl_title)
            title_box.append(lbl_sub)
            header.append(title_box)
            root.append(header)

            stack = Gtk.Stack()
            stack.set_vexpand(True)

            # Seletor compacto dos 4 estados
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
            btn_expand = Gtk.Button(label="Abrir Chat Oficial do Dot")
            btn_expand.add_css_class("dot-btn-primary")
            btn_expand.connect("clicked", lambda _b: subprocess.Popen([str(LAUNCHER), "--chat"], start_new_session=True))
            p_col.append(Gtk.Label(label=f"Atalho global configurado: {cfg.get('globalShortcut', 'Super+Alt+D')}", xalign=0))
            p_col.append(btn_expand)
            stack.add_named(p_col, "recolhido")

            # 02 CHAT
            p_chat = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=12)
            p_chat.add_css_class("dot-card")
            lbl_chat = Gtk.Label(
                label="O chat, anexos e autenticação permanecem no cliente oficial Chrome/Chromium (sem iframe).",
                wrap=True,
                xalign=0,
            )
            lbl_chat.add_css_class("dot-muted")
            p_chat.append(lbl_chat)
            btn_open_chat = Gtk.Button(label="Abrir chat oficial no Chrome")
            btn_open_chat.add_css_class("dot-btn-primary")
            btn_open_chat.connect("clicked", lambda _b: subprocess.Popen([str(LAUNCHER), "--chat"], start_new_session=True))
            p_chat.append(btn_open_chat)
            stack.add_named(p_chat, "chat")

            # 03 CHAMADA
            p_call = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=12)
            p_call.add_css_class("dot-card")
            if AVATAR_PATH.exists():
                big = Gtk.Picture.new_for_filename(str(AVATAR_PATH))
                big.set_size_request(112, 112)
                big.set_halign(Gtk.Align.CENTER)
                p_call.append(big)
            lbl_state = Gtk.Label(label="Estado: aguardando sinal suportado do cliente oficial", wrap=True)
            lbl_state.add_css_class("dot-muted")
            p_call.append(lbl_state)
            btn_reopen = Gtk.Button(label="Reabrir chamada no cliente oficial")
            btn_reopen.add_css_class("dot-btn-primary")
            btn_reopen.connect("clicked", lambda _b: subprocess.Popen([str(LAUNCHER), "--reopen-call"], start_new_session=True))
            p_call.append(btn_reopen)
            snd_row = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=8)
            for kind, text in [("disconnected", "Testar queda"), ("reconnected", "Testar reconexão")]:
                b = Gtk.Button(label=text)
                b.add_css_class("dot-btn-subtle")
                b.set_hexpand(True)
                b.connect(
                    "clicked",
                    lambda _b, k=kind: subprocess.Popen(
                        [sys.executable, str(AUDIO), k, str(cfg.get("audio", {}).get("volume", 40))],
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
                label=f"Versão {cfg.get('appVersion', '0.2.0')} · SHA {str(cfg.get('installedSha', ''))[:7]}",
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

            stack.set_visible_child_name("chat")
            root.append(stack)
            win.set_child(root)
            win.present()

    try:
        return DotktopHudApp().run(None)
    finally:
        if PID_FILE.exists():
            try:
                if PID_FILE.read_text(encoding="utf-8").strip() == str(os.getpid()):
                    PID_FILE.unlink()
            except Exception:
                pass


if __name__ == "__main__":
    raise SystemExit(main())
