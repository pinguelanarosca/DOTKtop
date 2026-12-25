#!/usr/bin/env python3
"""
DOTKtop — Diagnóstico honesto de Prova de Conceito (PoC) do modo autônomo.

Inspeciona o ambiente real sem fingir disponibilidade nem alterar perfis/sistema:
- Shell Chromium incorporado (Electron + WebContentsView) — modo principal recomendado
- Backend nativo GTK + WebKitGTK — alternativa nativa leve (com ressalvas WebRTC/SSO)
- Fallback compatível v0.4.0 (HUD + Chrome externo + extensão MV3 opt-in)
- Áudio (pactl / pw-play), notificações (notify-send), rede (nmcli), Wayland/X11
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any, Optional

SCRIPT_DIR = Path(__file__).resolve().parent
EMBEDDED_DIR = SCRIPT_DIR / "embedded-shell"


def find_electron_binary() -> Optional[str]:
    local_bin = EMBEDDED_DIR / "node_modules" / ".bin" / "electron"
    if local_bin.exists() and os.access(local_bin, os.X_OK):
        return str(local_bin)
    global_bin = shutil.which("electron")
    return global_bin


def probe_webkit_summary() -> dict[str, Any]:
    wk_script = SCRIPT_DIR / "dotktop-webkit.py"
    if not wk_script.exists():
        return {"available": False, "error": "dotktop-webkit.py ausente"}
    try:
        out = subprocess.check_output([sys.executable, str(wk_script), "--probe"], text=True, timeout=5)
        return json.loads(out)
    except Exception as exc:
        return {"available": False, "error": str(exc)}


def probe_gtk4() -> bool:
    try:
        subprocess.check_call(
            [sys.executable, "-c", "import gi; gi.require_version('Gtk', '4.0')"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=5,
        )
        return True
    except Exception:
        return False


def find_browser_compat() -> Optional[str]:
    for candidate in ("google-chrome", "chromium", "chromium-browser", "brave-browser"):
        found = shutil.which(candidate)
        if found:
            return found
    return None


def collect_report() -> dict[str, Any]:
    electron_bin = find_electron_binary()
    webkit = probe_webkit_summary()
    gtk4_ok = probe_gtk4()
    chrome_bin = find_browser_compat()
    observer_ready = (EMBEDDED_DIR / "preload-observer.js").exists()

    if electron_bin:
        recommended = "embedded"
    elif webkit.get("available"):
        recommended = "webkit"
    elif gtk4_ok or chrome_bin:
        recommended = "chrome-compat"
    else:
        recommended = "unavailable"

    blockers: list[str] = []
    if not electron_bin:
        blockers.append("Electron não instalado em native/embedded-shell/node_modules/.bin/electron nem no PATH.")
    if not webkit.get("available"):
        blockers.append(str(webkit.get("error") or "WebKitGTK indisponível."))
    if not os.environ.get("WAYLAND_DISPLAY") and not os.environ.get("DISPLAY"):
        blockers.append("Nenhuma sessão gráfica Wayland/X11 ativa (impossível homologar janela/WebRTC real neste ambiente).")
    if not shutil.which("pactl") and not shutil.which("pw-play"):
        blockers.append("Utilitários PipeWire/PulseAudio (pactl/pw-play) ausentes.")

    return {
        "recommendedMode": recommended,
        "session": {
            "xdgSessionType": os.environ.get("XDG_SESSION_TYPE", ""),
            "waylandDisplay": os.environ.get("WAYLAND_DISPLAY", ""),
            "display": os.environ.get("DISPLAY", ""),
        },
        "engines": {
            "embeddedElectron": {
                "available": bool(electron_bin),
                "binary": electron_bin,
                "observerPreloadReady": observer_ready,
                "installHint": f"npm --prefix {EMBEDDED_DIR} install",
            },
            "webkitGtk": webkit,
            "chromeCompat": {
                "available": bool(chrome_bin),
                "binary": chrome_bin,
                "gtk4HudAvailable": gtk4_ok,
            },
        },
        "systemTools": {
            "node": shutil.which("node"),
            "npm": shutil.which("npm"),
            "git": shutil.which("git"),
            "pactl": shutil.which("pactl"),
            "pwPlay": shutil.which("pw-play"),
            "notifySend": shutil.which("notify-send"),
            "nmcli": shutil.which("nmcli"),
            "xdgOpen": shutil.which("xdg-open"),
        },
        "realHomologation": {
            "chatgptDotAuthenticated": False,
            "officialVoiceWebRTC": False,
            "reason": "Requer sessão Ubuntu gráfica autenticada pelo usuário em https://chatgpt.com/dots.",
        },
        "blockers": blockers,
    }


def main() -> int:
    report = collect_report()
    if "--json" in sys.argv:
        print(json.dumps(report, ensure_ascii=False, indent=2))
        return 0

    print("DOTKtop — Diagnóstico de Prova de Conceito (Implementação 05)")
    print(f"Modo recomendado disponível agora: {report['recommendedMode']}")
    emb = report["engines"]["embeddedElectron"]
    wk = report["engines"]["webkitGtk"]
    cc = report["engines"]["chromeCompat"]
    print(f"- Shell incorporado (Electron + WebContentsView): {'DISPONÍVEL' if emb['available'] else 'INDISPONÍVEL'}")
    if not emb["available"]:
        print(f"  Instalação opcional no Ubuntu: {emb['installHint']}")
    print(f"- Fallback GTK/WebKitGTK: {'DISPONÍVEL' if wk.get('available') else 'INDISPONÍVEL'}")
    print(f"- Modo compatível Chrome + HUD GTK4: {'DISPONÍVEL' if (cc['available'] or cc['gtk4HudAvailable']) else 'INDISPONÍVEL'}")
    if report["blockers"]:
        print("Impedimentos reais detectados neste ambiente:")
        for b in report["blockers"]:
            print(f"  * {b}")
    print("Homologação real em https://chatgpt.com/dots autenticado: PENDENTE (exige sessão Ubuntu do usuário).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
