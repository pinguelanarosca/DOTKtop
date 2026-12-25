#!/usr/bin/env python3
"""
DOTKtop — Diagnóstico honesto de Prova de Conceito e Runtime (Correção 05A).

Exibe backend efetivo, versão declarada vs versão efetiva do Electron,
presença do lockfile, metadados do release ativo e impedimentos reais.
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
RELEASE_META = SCRIPT_DIR.parent / "release-meta.json"


def _read_json(path: Path) -> dict[str, Any]:
    if not path.exists():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def probe_node_compat() -> dict[str, Any]:
    node_bin = shutil.which("node")
    if not node_bin:
        return {"available": False, "version": None, "compatible": False, "required": ">=22.12.0"}
    try:
        ver = subprocess.check_output([node_bin, "-v"], text=True, timeout=3).strip().lstrip("v")
        parts = [int(x) for x in ver.split(".")[:2]]
        ok = parts[0] > 22 or (parts[0] == 22 and parts[1] >= 12)
        return {"available": True, "version": ver, "compatible": ok, "required": ">=22.12.0"}
    except Exception:
        return {"available": True, "version": None, "compatible": False, "required": ">=22.12.0"}


def probe_electron_runtime() -> dict[str, Any]:
    pkg = _read_json(EMBEDDED_DIR / "package.json")
    declared = str((pkg.get("devDependencies") or {}).get("electron") or "")
    lock_present = (EMBEDDED_DIR / "package-lock.json").exists()
    local_bin = EMBEDDED_DIR / "node_modules" / ".bin" / "electron"
    installed_pkg = _read_json(EMBEDDED_DIR / "node_modules" / "electron" / "package.json")
    installed_ver = str(installed_pkg.get("version") or "") or None

    bin_exists = local_bin.exists() and os.access(local_bin, os.X_OK)
    bin_reported: Optional[str] = None
    bin_ok = False
    if bin_exists:
        try:
            out = subprocess.check_output([str(local_bin), "--version"], text=True, timeout=8, stderr=subprocess.STDOUT).strip()
            bin_reported = out.lstrip("v") if out else None
            bin_ok = True
        except Exception:
            bin_ok = False

    effective_ver = bin_reported or installed_ver
    version_matches = bool(effective_ver and declared and effective_ver == declared)
    available = bool(bin_exists and bin_ok and version_matches)

    return {
        "available": available,
        "binary": str(local_bin) if bin_exists else None,
        "binaryExecutable": bin_ok,
        "declaredVersion": declared or None,
        "installedVersion": installed_ver,
        "effectiveVersion": effective_ver,
        "versionMatches": version_matches,
        "lockfilePresent": lock_present,
        "observerPreloadReady": (EMBEDDED_DIR / "preload-observer.js").exists(),
        "waylandNativeDefault": True,
        "installHint": "./native/install.sh (executa npm ci isolado e valida binário Electron)",
    }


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
    node_info = probe_node_compat()
    emb = probe_electron_runtime()
    webkit = probe_webkit_summary()
    gtk4_ok = probe_gtk4()
    chrome_bin = find_browser_compat()
    rel_meta = _read_json(RELEASE_META)

    if emb["available"]:
        recommended = "embedded"
        active_backend = f"embedded-electron ({emb['effectiveVersion']})"
    elif webkit.get("available"):
        recommended = "webkit"
        active_backend = f"webkitgtk ({webkit.get('webkitNamespace')} {webkit.get('webkitVersion')})"
    elif gtk4_ok or chrome_bin:
        recommended = "chrome-compat"
        active_backend = "chrome-compat (HUD GTK4 + navegador externo)"
    else:
        recommended = "unavailable"
        active_backend = "unavailable"

    blockers: list[str] = []
    if not node_info["compatible"]:
        blockers.append(f"Node.js compatível ausente (atual: {node_info['version']}; exigido: {node_info['required']}).")
    if not emb["lockfilePresent"]:
        blockers.append("Lockfile native/embedded-shell/package-lock.json ausente.")
    if not emb["available"]:
        if emb["binary"] and not emb["versionMatches"]:
            blockers.append(
                f"Versão do Electron divergente (esperado {emb['declaredVersion']}, efetivo {emb['effectiveVersion']})."
            )
        elif emb["binary"] and not emb["binaryExecutable"]:
            blockers.append("Binário Electron presente mas falhou ao executar --version.")
        else:
            blockers.append(
                f"Electron {emb['declaredVersion'] or 'fixado'} não instalado neste release ({EMBEDDED_DIR}/node_modules/.bin/electron)."
            )
    if not webkit.get("available"):
        blockers.append(str(webkit.get("error") or "WebKitGTK indisponível."))
    if not os.environ.get("WAYLAND_DISPLAY") and not os.environ.get("DISPLAY"):
        blockers.append("Nenhuma sessão gráfica Wayland/X11 ativa (homologação visual/WebRTC real pendente).")
    if not shutil.which("pactl") and not shutil.which("pw-play"):
        blockers.append("Utilitários PipeWire/PulseAudio (pactl/pw-play) ausentes.")

    return {
        "recommendedMode": recommended,
        "activeBackend": active_backend,
        "releaseMeta": rel_meta or None,
        "node": node_info,
        "session": {
            "xdgSessionType": os.environ.get("XDG_SESSION_TYPE", ""),
            "waylandDisplay": os.environ.get("WAYLAND_DISPLAY", ""),
            "display": os.environ.get("DISPLAY", ""),
        },
        "engines": {
            "embeddedElectron": emb,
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

    emb = report["engines"]["embeddedElectron"]
    wk = report["engines"]["webkitGtk"]
    cc = report["engines"]["chromeCompat"]
    print("DOTKtop — Diagnóstico de Runtime e Prova de Conceito (05A)")
    print(f"Backend efetivo disponível agora: {report['activeBackend']}")
    print(
        f"- Electron (declarado {emb['declaredVersion']} | efetivo {emb['effectiveVersion'] or 'ausente'} "
        f"| lockfile {'OK' if emb['lockfilePresent'] else 'AUSENTE'}): "
        f"{'DISPONÍVEL' if emb['available'] else 'INDISPONÍVEL'}"
    )
    if report["releaseMeta"]:
        rm = report["releaseMeta"]
        print(f"  Release instalado: v{rm.get('version', '?')} · SHA {str(rm.get('sha', ''))[:7] or 'artifact'}")
    print(f"- Node.js: {report['node']['version'] or 'ausente'} (exigido {report['node']['required']})")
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
