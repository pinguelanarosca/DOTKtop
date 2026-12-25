#!/usr/bin/env python3
"""
DOTKtop — Backend alternativo GTK + WebKitGTK (PoC / fallback nativo leve).

Observações honestas sobre WebKitGTK vs Shell Chromium (Electron):
- WebKitGTK permite incorporar https://chatgpt.com/dots em janela GTK nativa com
  perfil isolado e permissão explícita UserMediaPermissionRequest (microfone).
- Porém, fluxos de SSO/passkeys/Turnstile e cancelamento de eco WebRTC sob
  Ubuntu GNOME Wayland + PipeWire costumam ter menor paridade que Chromium.
- Por isso o modo principal recomendado é native/embedded-shell (Electron),
  mantendo dotktop-webkit.py como alternativa nativa suportada.
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

SCRIPT_DIR = Path(__file__).resolve().parent
CONTENT_JS = SCRIPT_DIR / "browser-extension" / "content.js"
OFFICIAL_AUTH_HOSTS = {
    "auth.openai.com",
    "auth0.openai.com",
    "platform.openai.com",
    "accounts.google.com",
    "login.microsoftonline.com",
    "login.live.com",
    "appleid.apple.com",
    "challenges.cloudflare.com",
}


def is_official_url(raw_url: str) -> bool:
    try:
        u = urlparse(raw_url or "")
    except Exception:
        return False
    host = (u.hostname or "").lower()
    return u.scheme == "https" and not (u.username or u.password) and (host == "chatgpt.com" or host.endswith(".chatgpt.com"))


def is_allowed_auth_url(raw_url: str) -> bool:
    try:
        u = urlparse(raw_url or "")
    except Exception:
        return False
    host = (u.hostname or "").lower()
    return u.scheme == "https" and not (u.username or u.password) and host in OFFICIAL_AUTH_HOSTS


def probe_webkit() -> dict[str, Any]:
    result: dict[str, Any] = {
        "available": False,
        "gtkVersion": None,
        "webkitNamespace": None,
        "webkitVersion": None,
        "caveats": [
            "Passkeys/SSO/Turnstile e cancelamento de eco WebRTC no PipeWire podem ter menor paridade no WebKitGTK do que no Chromium.",
            "Use preferencialmente native/embedded-shell (Electron + WebContentsView) como modo principal.",
        ],
    }
    try:
        import gi  # type: ignore
    except Exception as exc:
        result["error"] = f"PyGObject indisponível: {exc}"
        return result

    for gtk_ver, wk_ns, wk_ver in (("4.0", "WebKit", "6.0"), ("3.0", "WebKit2", "4.1"), ("3.0", "WebKit2", "4.0")):
        try:
            gi.require_version("Gtk", gtk_ver)
            gi.require_version(wk_ns, wk_ver)
            __import__("gi.repository", fromlist=["Gtk", wk_ns])
            result.update(
                {
                    "available": True,
                    "gtkVersion": gtk_ver,
                    "webkitNamespace": wk_ns,
                    "webkitVersion": wk_ver,
                }
            )
            return result
        except Exception:
            continue

    result["error"] = "WebKitGTK (6.0/4.1/4.0) não encontrado no sistema."
    return result


def get_config_path() -> Path:
    return Path(os.environ.get("XDG_CONFIG_HOME", Path.home() / ".config")) / "dotktop" / "config.json"


def get_profile_dir() -> Path:
    base = Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local" / "share")) / "dotktop" / "webkit-profile"
    base.mkdir(parents=True, exist_ok=True)
    return base


def get_state_dir() -> Path:
    base = Path(os.environ.get("XDG_STATE_HOME", Path.home() / ".local" / "state")) / "dotktop"
    base.mkdir(parents=True, exist_ok=True)
    return base


def load_official_url() -> str:
    p = get_config_path()
    default_url = "https://chatgpt.com/dots"
    if not p.exists():
        return default_url
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
        candidate = str(data.get("officialUrl", default_url))
        return candidate if is_official_url(candidate) else default_url
    except Exception:
        return default_url


def run_self_check() -> int:
    assert is_official_url("https://chatgpt.com/dots")
    assert not is_official_url("https://chatgpt.com.evil.com/dots")
    assert not is_official_url("http://chatgpt.com/dots")
    assert is_allowed_auth_url("https://auth.openai.com/login")
    assert not is_allowed_auth_url("https://evil.example/login")
    assert CONTENT_JS.exists(), f"Sensor compartilhado ausente: {CONTENT_JS}"
    print("DOTKtop WebKitGTK fallback self-check: OK")
    return 0


def launch_webkit_window() -> int:
    info = probe_webkit()
    if not info["available"]:
        print(json.dumps(info, ensure_ascii=False, indent=2), file=sys.stderr)
        return 3

    import gi  # type: ignore

    gtk_ver = info["gtkVersion"]
    wk_ns = info["webkitNamespace"]
    wk_ver = info["webkitVersion"]
    gi.require_version("Gtk", gtk_ver)
    gi.require_version(wk_ns, wk_ver)
    from gi.repository import Gtk  # type: ignore
    wk_mod = __import__("gi.repository", fromlist=[wk_ns])
    WebKit = getattr(wk_mod, wk_ns)

    profile_dir = get_profile_dir()
    state_dir = get_state_dir()
    pid_file = state_dir / "dotktop-webkit.pid"
    pid_file.write_text(str(os.getpid()), encoding="utf-8")

    url = load_official_url()

    # Injeta apenas sensor read-only compartilhado via UserContentManager
    ucm = WebKit.UserContentManager()
    if CONTENT_JS.exists():
        bridge_header = (
            "(function(){window.__dotktopEvents=[];"
            "window.chrome={runtime:{sendMessage(m){try{window.webkit.messageHandlers.dotktop.postMessage(JSON.stringify(m));}catch(e){}},"
            "onMessage:{addListener(){}}}};"
            "})();\n"
        )
        script_src = bridge_header + CONTENT_JS.read_text(encoding="utf-8")
        inject_time = WebKit.UserScriptInjectionTime.END if hasattr(WebKit, "UserScriptInjectionTime") else 1
        frames = WebKit.UserContentInjectedFrames.TOP_FRAME if hasattr(WebKit, "UserContentInjectedFrames") else 1
        ucm.add_script(WebKit.UserScript(script_src, frames, inject_time, None, None))
        ucm.register_script_message_handler("dotktop")

    def on_script_msg(_ucm, js_result):
        try:
            raw = js_result.to_string() if hasattr(js_result, "to_string") else js_result.get_js_value().to_string()
            payload = json.loads(raw)
            ev_path = state_dir / "webkit-observer-events.jsonl"
            with ev_path.open("a", encoding="utf-8") as fh:
                fh.write(json.dumps(payload, ensure_ascii=False) + "\n")
        except Exception:
            pass

    ucm.connect("script-message-received::dotktop", on_script_msg)

    def on_permission_request(view, req):
        req_uri = view.get_uri() or ""
        is_media = type(req).__name__.endswith("UserMediaPermissionRequest")
        if is_media and is_official_url(req_uri):
            # Nunca auto-concede microfone: exige confirmação explícita do usuário
            if gtk_ver == "3.0":
                dialog = Gtk.MessageDialog(
                    transient_for=view.get_toplevel(),
                    modal=True,
                    message_type=Gtk.MessageType.QUESTION,
                    buttons=Gtk.ButtonsType.YES_NO,
                    text="Permitir microfone para chatgpt.com?",
                )
                dialog.format_secondary_text("O acesso será usado apenas durante chamadas de voz oficiais do Dot.")
                resp = dialog.run()
                dialog.destroy()
                if resp == Gtk.ResponseType.YES:
                    req.allow()
                else:
                    req.deny()
                return True
        req.deny()
        return True

    def on_decide_policy(_view, decision, decision_type):
        nav_enum = getattr(WebKit.PolicyDecisionType, "NAVIGATION_ACTION", None)
        new_enum = getattr(WebKit.PolicyDecisionType, "NEW_WINDOW_ACTION", None)
        if decision_type in (nav_enum, new_enum):
            action = decision.get_navigation_action()
            uri = action.get_request().get_uri() or ""
            if is_official_url(uri) or is_allowed_auth_url(uri):
                decision.use()
            else:
                decision.ignore()
            return True
        return False

    try:
        if gtk_ver == "4.0":
            session = WebKit.NetworkSession.new(str(profile_dir / "data"), str(profile_dir / "cache"))
            webview = WebKit.WebView(network_session=session, user_content_manager=ucm)
            settings = webview.get_settings()
            settings.set_enable_webrtc(True)
            settings.set_enable_media_stream(True)
            webview.connect("permission-request", on_permission_request)
            webview.connect("decide-policy", on_decide_policy)
            webview.load_uri(url)

            app = Gtk.Application(application_id="org.dotktop.webkit")

            def on_activate(a):
                win = Gtk.ApplicationWindow(application=a)
                win.set_title("DOTKtop (WebKitGTK)")
                win.set_default_size(460, 680)
                win.set_child(webview)
                win.present()

            app.connect("activate", on_activate)
            return app.run(None)

        data_mgr = WebKit.WebsiteDataManager(
            base_data_directory=str(profile_dir / "data"),
            base_cache_directory=str(profile_dir / "cache"),
        )
        ctx = WebKit.WebContext.new_with_website_data_manager(data_mgr)
        webview = WebKit.WebView.new_with_context(ctx)
        settings = webview.get_settings()
        settings.set_enable_media_stream(True)
        webview.connect("permission-request", on_permission_request)
        webview.connect("decide-policy", on_decide_policy)
        webview.load_uri(url)

        win = Gtk.Window(title="DOTKtop (WebKitGTK)")
        win.set_default_size(460, 680)
        win.connect("destroy", Gtk.main_quit)
        win.add(webview)
        win.show_all()
        Gtk.main()
        return 0
    finally:
        if pid_file.exists():
            try:
                if pid_file.read_text(encoding="utf-8").strip() == str(os.getpid()):
                    pid_file.unlink()
            except OSError:
                pass


def main() -> int:
    if "--self-check" in sys.argv:
        return run_self_check()
    if "--probe" in sys.argv:
        print(json.dumps(probe_webkit(), ensure_ascii=False, indent=2))
        return 0
    return launch_webkit_window()


if __name__ == "__main__":
    raise SystemExit(main())
