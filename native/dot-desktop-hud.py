#!/usr/bin/env python3
"""
Dot Desktop v0.1 — Adaptador HUD nativo leve para Ubuntu GNOME Wayland.

Usa GTK 4 (PyGObject) quando instalado no sistema.
Limitação honesta do GNOME Shell Wayland:
- Clientes Wayland não podem impor posicionamento absoluto arbitrário (x,y)
  nem forçar 'sempre acima' (keep-above) sem extensão do compositor.
- Quando suportado (ex.: compositores wlroots ou sessão X11), gtk-layer-shell
  permite âncora flutuante persistente; no GNOME Wayland padrão, o HUD atua
  como janela leve dedicada que abre/focaliza/recolhe a janela oficial Chrome.
"""

import json
import os
import subprocess
import sys
from pathlib import Path

CONFIG_PATH = Path(os.environ.get("XDG_CONFIG_HOME", Path.home() / ".config")) / "dot-desktop" / "config.json"
LAUNCHER = Path(__file__).resolve().parent / "dot-desktop.sh"
UPDATER = Path(__file__).resolve().parent / "dot-desktop-updater.sh"


def load_config():
    if not CONFIG_PATH.exists():
        return {"officialUrl": "https://chatgpt.com/dots", "alwaysOnTopRequested": False}
    with CONFIG_PATH.open("r", encoding="utf-8") as fh:
        return json.load(fh)


def launch_official():
    subprocess.Popen([str(LAUNCHER)], start_new_session=True)


def run_updater_check():
    return subprocess.run([str(UPDATER), "--check"], capture_output=True, text=True)


def main():
    try:
        import gi
        gi.require_version("Gtk", "4.0")
        from gi.repository import Gtk
    except Exception as exc:
        print(
            f"GTK4/PyGObject indisponível ({exc}). "
            "Alternativa imediata: execute dot-desktop.sh diretamente para abrir a janela oficial.",
            file=sys.stderr,
        )
        launch_official()
        return

    cfg = load_config()
    session_type = os.environ.get("XDG_SESSION_TYPE", "desconhecido")

    class DotHudApp(Gtk.Application):
        def __init__(self):
            super().__init__(application_id="local.dotdesktop.hud")

        def do_activate(self):
            win = Gtk.ApplicationWindow(application=self)
            win.set_title("Dot Desktop")
            win.set_default_size(260, 128)
            win.set_resizable(False)

            box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=8)
            box.set_margin_top(14)
            box.set_margin_bottom(14)
            box.set_margin_start(14)
            box.set_margin_end(14)

            btn_open = Gtk.Button(label="Abrir Chat Dot Oficial")
            btn_open.connect("clicked", lambda _b: launch_official())
            box.append(btn_open)

            btn_update = Gtk.Button(label="Verificar atualização")
            btn_update.connect("clicked", lambda _b: run_updater_check())
            box.append(btn_update)

            note = Gtk.Label(
                label=f"Sessão: {session_type} · Sem status online inventado"
            )
            note.set_wrap(True)
            box.append(note)

            if cfg.get("alwaysOnTopRequested") and session_type == "wayland":
                wayland_note = Gtk.Label(
                    label="Nota Wayland: sempre acima depende do GNOME Shell."
                )
                wayland_note.set_wrap(True)
                box.append(wayland_note)

            win.set_child(box)
            win.present()

    app = DotHudApp()
    app.run(None)


if __name__ == "__main__":
    main()
