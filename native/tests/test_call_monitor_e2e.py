#!/usr/bin/env python3
"""
DOTKtop — Suíte de regressão ponta a ponta isolada (Implementação 03 + 04).

Não altera $HOME real, perfis do navegador, Codex Ponte Dot ou chamadas reais.
Testes DOM sintéticos rodam separadamente em fixture rotulada (não é ChatGPT real).
"""

from __future__ import annotations

import base64
import hashlib
import importlib.util
import json
import os
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

NATIVE_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = NATIVE_DIR.parent
MANIFEST_PATH = NATIVE_DIR / "browser-extension" / "manifest.json"
HOST_WRAPPER = NATIVE_DIR / "dotktop-call-monitor-host.sh"
REGISTER_HOST = NATIVE_DIR / "register-native-host.sh"
INSTALL_SH = NATIVE_DIR / "install.sh"
UNINSTALL_SH = NATIVE_DIR / "uninstall.sh"
HUD_PY = NATIVE_DIR / "dotktop-hud.py"
MONITOR_PY = NATIVE_DIR / "dotktop-call-monitor.py"
UPDATER_SH = NATIVE_DIR / "dotktop-updater.sh"


def load_module(path: Path, name: str):
    spec = importlib.util.spec_from_file_location(name, str(path))
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


def derive_chrome_extension_id(b64_key: str) -> str:
    der = base64.b64decode(b64_key)
    digest = hashlib.sha256(der).hexdigest()[:32]
    return "".join(chr(ord("a") + int(ch, 16)) for ch in digest)


def send_nm_frame(proc: subprocess.Popen, payload: dict) -> dict:
    assert proc.stdin and proc.stdout
    raw = json.dumps(payload).encode("utf-8")
    proc.stdin.write(struct.pack("=I", len(raw)) + raw)
    proc.stdin.flush()

    while True:
        hdr = proc.stdout.read(4)
        if len(hdr) < 4:
            raise AssertionError("Host não respondeu frame Native Messaging esperado")
        ln = struct.unpack("=I", hdr)[0]
        body = proc.stdout.read(ln)
        msg = json.loads(body.decode("utf-8"))
        # Ignora comandos assíncronos de recovery no stdout ao esperar ACK
        if "ok" in msg:
            return msg


def recv_sock_json_until(
    sock: socket.socket,
    predicate,
    timeout: float = 3.0,
    buf: bytearray | None = None,
) -> dict:
    deadline = time.time() + timeout
    if buf is None:
        buf = bytearray()
    while True:
        while b"\n" in buf:
            line, rest = buf.split(b"\n", 1)
            buf[:] = rest
            if not line.strip():
                continue
            data = json.loads(line.decode("utf-8"))
            if predicate(data):
                return data
        if time.time() >= deadline:
            break
        sock.settimeout(max(0.1, deadline - time.time()))
        try:
            chunk = sock.recv(4096)
        except socket.timeout:
            continue
        if not chunk:
            break
        buf.extend(chunk)
    raise AssertionError("Timeout aguardando atualização no socket Unix call-monitor.sock")


def make_fake_npm_bin(
    bin_dir: Path,
    electron_ver: str = "45.8.2",
    fail_ci: bool = False,
    crash_on_launch: bool = False,
) -> Path:
    """Cria shim de npm em diretório temporário para testar npm ci isolado sem baixar 120MB."""
    bin_dir.mkdir(parents=True, exist_ok=True)
    npm_path = bin_dir / "npm"
    if fail_ci:
        npm_path.write_text("#!/usr/bin/env bash\necho 'simulated npm ci failure' >&2\nexit 1\n", encoding="utf-8")
    else:
        body = (
            "#!/usr/bin/env bash\n"
            "set -euo pipefail\n"
            'if [[ "${1:-}" == "ci" ]]; then\n'
            "  mkdir -p node_modules/.bin node_modules/electron\n"
            f'  printf \'{{"name":"electron","version":"{electron_ver}"}}\\n\' > node_modules/electron/package.json\n'
            "  cat > node_modules/.bin/electron <<'EL'\n"
            "#!/usr/bin/env bash\n"
            f'if [[ "${{1:-}}" == "--version" ]]; then echo "v{electron_ver}"; exit 0; fi\n'
            + ("exit 1\n" if crash_on_launch else "exec sleep 30\n")
            + "EL\n"
            "  chmod +x node_modules/.bin/electron\n"
            "  exit 0\n"
            "fi\n"
            "exit 0\n"
        )
        npm_path.write_text(body, encoding="utf-8")
    npm_path.chmod(0o755)
    return bin_dir


class DotktopRegressionTests(unittest.TestCase):
    def test_01_manifest_permissions_and_id_unchanged(self):
        manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
        self.assertEqual(manifest["manifest_version"], 3)
        self.assertEqual(manifest["permissions"], ["nativeMessaging"])
        self.assertEqual(manifest["host_permissions"], ["https://chatgpt.com/*"])
        self.assertEqual(derive_chrome_extension_id(manifest["key"]), "fcackdgeooilpgnicbdoghhcfgpigbmg")

    def test_02_install_version_sha_sync_and_opt_in_host(self):
        with tempfile.TemporaryDirectory() as tmp:
            tpath = Path(tmp)
            home = tpath / "home"
            cfg_home = home / ".config"
            data_home = home / ".local" / "share"
            state_home = home / ".local" / "state"
            foreign_dir = cfg_home / "chromium" / "NativeMessagingHosts"
            foreign_dir.mkdir(parents=True, exist_ok=True)
            foreign_manifest = foreign_dir / "org.dotktop.call_monitor.json"
            foreign_manifest.write_text(json.dumps({"name": "org.other.app", "path": "/usr/bin/other", "type": "stdio"}), encoding="utf-8")

            fake_npm = make_fake_npm_bin(tpath / "fake-npm", electron_ver="45.8.2")
            env = {
                "HOME": str(home),
                "XDG_CONFIG_HOME": str(cfg_home),
                "XDG_DATA_HOME": str(data_home),
                "XDG_STATE_HOME": str(state_home),
                "PATH": f"{fake_npm}:{os.environ['PATH']}",
            }
            pkg_ver = json.loads((REPO_ROOT / "package.json").read_text(encoding="utf-8"))["version"]

            res = subprocess.run(["bash", str(INSTALL_SH)], env=env, capture_output=True, text=True, check=False)
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
            meta = json.loads((data_home / "dotktop" / "current" / "release-meta.json").read_text(encoding="utf-8"))
            self.assertEqual(meta["version"], pkg_ver)
            self.assertEqual(meta["embeddedRuntime"]["installedVersion"], "45.8.2")
            self.assertTrue(meta["embeddedRuntime"]["ok"])
            self.assertTrue((data_home / "dotktop" / "current" / "native" / "embedded-shell" / "node_modules" / ".bin" / "electron").exists())
            # Sem git no container, NÃO deve inventar SHA zerado nem commit antigo
            self.assertNotEqual(meta["sha"], "0000000000000000000000000000000000000000")
            self.assertEqual(meta["shaSource"], "artifact")

            # Diagnóstico instalado reporta backend efetivo e versão efetiva do Electron
            poc_res = subprocess.run([sys.executable, str(data_home / "dotktop" / "current" / "native" / "dotktop-poc-check.py"), "--json"], env=env, capture_output=True, text=True, check=True)
            poc = json.loads(poc_res.stdout)
            self.assertEqual(poc["activeBackend"], "embedded-electron (45.8.2)")
            self.assertEqual(poc["engines"]["embeddedElectron"]["effectiveVersion"], "45.8.2")
            self.assertTrue(poc["engines"]["embeddedElectron"]["versionMatches"])

            chrome_manifest = cfg_home / "google-chrome" / "NativeMessagingHosts" / "org.dotktop.call_monitor.json"
            self.assertFalse(chrome_manifest.exists())

            subprocess.run(["bash", str(REGISTER_HOST), "--chromium"], env=env, capture_output=True, text=True, check=True)
            self.assertEqual(json.loads(foreign_manifest.read_text(encoding="utf-8"))["name"], "org.other.app")

            subprocess.run(["bash", str(INSTALL_SH), "--with-extension-host", "--chrome"], env=env, capture_output=True, text=True, check=True)
            self.assertTrue(chrome_manifest.exists())
            self.assertEqual(subprocess.run(["bash", str(REGISTER_HOST), "--verify", "--chrome"], env=env, capture_output=True).returncode, 0)
            subprocess.run(["bash", str(UNINSTALL_SH)], env=env, capture_output=True, text=True, check=True)
            self.assertFalse(chrome_manifest.exists())
            self.assertTrue(foreign_manifest.exists())

    def test_03_single_owner_host_fragmented_ipc_watchdog_and_offline_cli(self):
        with tempfile.TemporaryDirectory() as tmp:
            tpath = Path(tmp)
            home = tpath / "home"
            cfg_dir = home / ".config" / "dotktop"
            state_dir = home / ".local" / "state" / "dotktop"
            fake_bin = tpath / "bin"
            calls_log = tpath / "side_effects.log"
            cfg_dir.mkdir(parents=True, exist_ok=True)
            fake_bin.mkdir(parents=True, exist_ok=True)

            (cfg_dir / "config.json").write_text(
                json.dumps({"audio": {"enabled": True, "volume": 35, "cooldownSeconds": 12, "distinctReconnectTone": True, "bringToFrontOnDisconnect": True}}),
                encoding="utf-8",
            )
            for tool, tag in (("pw-play", "PW_PLAY"), ("notify-send", "NOTIFY")):
                p = fake_bin / tool
                p.write_text(f"#!/usr/bin/env bash\necho \"{tag}:$*\" >> \"{calls_log}\"\n", encoding="utf-8")
                p.chmod(0o755)

            env = {
                "HOME": str(home),
                "XDG_CONFIG_HOME": str(home / ".config"),
                "XDG_STATE_HOME": str(home / ".local" / "state"),
                "PATH": f"{fake_bin}:{os.environ['PATH']}",
                "DOTKTOP_WATCHDOG_STALE_SECONDS": "1.2",
                "DOTKTOP_WATCHDOG_INTERVAL": "0.25",
            }

            proc1 = subprocess.Popen([str(HOST_WRAPPER)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env)
            sock = None
            frag_sock = None
            try:
                sock_path = state_dir / "call-monitor.sock"
                for _ in range(40):
                    if sock_path.exists():
                        break
                    time.sleep(0.05)
                self.assertTrue(sock_path.exists())

                # Segundo host concorrente deve ser RECUSADO (exit 24) sem apagar o socket vivo!
                proc2 = subprocess.Popen([str(HOST_WRAPPER)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env)
                proc2.wait(timeout=3)
                self.assertEqual(proc2.returncode, 24)
                for s in (proc2.stdin, proc2.stdout, proc2.stderr):
                    if s:
                        s.close()
                self.assertTrue(sock_path.exists(), "Host secundário destruiu o socket vivo!")

                sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
                sock.connect(str(sock_path))
                sock_buf = bytearray()
                recv_sock_json_until(sock, lambda d: d.get("state") == "inativa", buf=sock_buf)

                # Ativa chamada em /dots
                r = send_nm_frame(proc1, {"type": "call_active", "sessionId": "s1", "tabId": 7, "pageScope": "/dots", "conversationKey": "/dots"})
                self.assertEqual(r["state"], "ativa")
                self.assertTrue((state_dir / "active-call.lock").exists())

                # Outra aba /other e outra sessão /dots sem handover são rejeitadas
                send_nm_frame(proc1, {"type": "call_active", "sessionId": "other", "tabId": 99, "pageScope": "/other", "conversationKey": "/c/1"})
                send_nm_frame(proc1, {"type": "network_lost", "sessionId": "other2", "tabId": 88, "pageScope": "/dots"})
                st_after = json.loads((state_dir / "call-state.json").read_text(encoding="utf-8"))
                self.assertEqual(st_after["state"], "ativa")
                self.assertEqual(st_after["sessionId"], "s1")

                # Framing fragmentado partindo caractere UTF-8 multi-byte ao meio + múltiplas mensagens no mesmo fluxo
                frag_sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
                frag_sock.connect(str(sock_path))
                frag_buf = bytearray()
                payload_bytes = '{"cmd":"ping","note":"conexão"}\n{"cmd":"status"}\n'.encode("utf-8")
                split_idx = payload_bytes.index(b"\xc3\xa3") + 1
                frag_sock.sendall(payload_bytes[:split_idx])
                time.sleep(0.05)
                frag_sock.sendall(payload_bytes[split_idx:])
                recv_sock_json_until(frag_sock, lambda d: d.get("ack") == "ping" and d.get("ok") is True, buf=frag_buf)
                recv_sock_json_until(frag_sock, lambda d: d.get("ack") == "status" and d.get("ok") is True, buf=frag_buf)

                # Volume 0 não deve acionar pw-play diretamente
                pw_before_mute = calls_log.read_text(encoding="utf-8").count("PW_PLAY:") if calls_log.exists() else 0
                audio_res = subprocess.run([sys.executable, str(NATIVE_DIR / "dotktop-audio.py"), "disconnected", "0"], env=env, capture_output=True, text=True, check=False)
                self.assertEqual(audio_res.returncode, 0)
                pw_after_mute = calls_log.read_text(encoding="utf-8").count("PW_PLAY:") if calls_log.exists() else 0
                self.assertEqual(pw_after_mute, pw_before_mute)

                # Queda -> network_restored NÃO toca reconnected nem volta para ativa
                send_nm_frame(proc1, {"type": "network_lost", "sessionId": "s1", "tabId": 7, "pageScope": "/dots"})
                for _ in range(30):
                    if calls_log.exists() and "PW_PLAY:" in calls_log.read_text(encoding="utf-8"):
                        break
                    time.sleep(0.05)
                pw_after_drop = calls_log.read_text(encoding="utf-8").count("PW_PLAY:")
                send_nm_frame(proc1, {"type": "network_restored", "sessionId": "s1", "tabId": 7, "pageScope": "/dots"})
                time.sleep(0.25)
                st_restored = json.loads((state_dir / "call-state.json").read_text(encoding="utf-8"))
                self.assertEqual(st_restored["state"], "desconectada")
                self.assertTrue(st_restored["networkAvailable"])
                self.assertEqual(calls_log.read_text(encoding="utf-8").count("PW_PLAY:"), pw_after_drop)

                # Reabrir chamada NÃO reseta estado para inativa
                hud = load_module(HUD_PY, "dotktop_hud_mod")
                ok_reopen, snap_reopen = hud.send_monitor_command("reopen", state_dir)
                self.assertTrue(ok_reopen)
                self.assertEqual(snap_reopen["state"], "desconectada")

                # ACK real via socket em acknowledge
                ok_ack, snap_ack = hud.send_monitor_command("acknowledge", state_dir)
                self.assertTrue(ok_ack)
                self.assertTrue(snap_ack["alertBanner"]["acknowledged"])

                # Reconexão real -> ativa + som distinto
                send_nm_frame(proc1, {"type": "call_active", "sessionId": "s1", "tabId": 7, "pageScope": "/dots"})
                for _ in range(25):
                    if calls_log.read_text(encoding="utf-8").count("PW_PLAY:") > pw_after_drop:
                        break
                    time.sleep(0.05)
                self.assertGreater(calls_log.read_text(encoding="utf-8").count("PW_PLAY:"), pw_after_drop)

                # Watchdog expira MESMO com host vivo -> estado desconhecido + lock preservado
                recv_sock_json_until(sock, lambda d: d.get("state") == "desconhecido", timeout=3.0, buf=sock_buf)
                self.assertTrue((state_dir / "active-call.lock").exists())

                # Encerra host e confirma CLI offline --acknowledge não finge hostConnected=True
                assert proc1.stdin
                proc1.stdin.close()
                proc1.wait(timeout=4)
                off_res = subprocess.run([sys.executable, str(MONITOR_PY), "--acknowledge"], env=env, capture_output=True, text=True, check=True)
                off_json = json.loads(off_res.stdout)
                self.assertFalse(off_json["hostConnected"])
                self.assertIsNone(off_json["hostPid"])
            finally:
                for s in (sock, frag_sock):
                    if s:
                        s.close()
                for stream in (proc1.stdin, proc1.stdout, proc1.stderr):
                    if stream:
                        try:
                            stream.close()
                        except Exception:
                            pass
                if proc1.poll() is None:
                    proc1.terminate()
                    proc1.wait(timeout=3)

    def test_04_recovery_state_machine_same_cause_redrop_and_hud_seq_guard(self):
        monitor = load_module(MONITOR_PY, "dotktop_call_monitor_mod")
        hud = load_module(HUD_PY, "dotktop_hud_mod")

        # Guarda monotônica evita polling antigo sobrescrever snapshot mais novo
        self.assertFalse(hud.should_apply_snapshot(10, {"seq": 9}))
        self.assertTrue(hud.should_apply_snapshot(10, {"seq": 10}))
        self.assertTrue(hud.should_apply_snapshot(10, {"seq": 11}))

        # Mesma causa derrubando novamente após recuperação imediata -> novo alarme
        s = monitor.MonitorState()
        s, _, _, _ = monitor.transition(s, "call_active", 1.0, session_id="s1", page_scope="/dots", conversation_key="/dots")
        s, snd1, ntf1, _ = monitor.transition(s, "network_lost", 10.0, cooldown_sec=30.0, session_id="s1", page_scope="/dots", recovery_enabled=True, has_reconnect_control=True)
        self.assertEqual(snd1, "disconnected")
        self.assertTrue(ntf1)
        self.assertEqual(s.recovery.status, "waiting_network")

        # Rede volta -> aguarda recuperação nativa, sem som reconnected
        s, snd_nr, ntf_nr, _ = monitor.transition(s, "network_restored", 12.0, session_id="s1", page_scope="/dots")
        self.assertIsNone(snd_nr)
        self.assertFalse(ntf_nr)
        self.assertEqual(s.recovery.status, "waiting_native")

        # Reconexão real confirma ativa e fecha recuperação
        s, snd_rc, _, _ = monitor.transition(s, "call_active", 14.0, session_id="s1", page_scope="/dots", recovery_enabled=True)
        self.assertEqual(snd_rc, "reconnected")
        self.assertEqual(s.recovery.status, "succeeded")

        # Nova queda PELA MESMA CAUSA logo após 1s -> alerta imediato (não bloqueado por cooldown antigo!)
        s, snd2, ntf2, dedup2 = monitor.transition(s, "network_lost", 15.0, cooldown_sec=30.0, session_id="s1", page_scope="/dots", recovery_enabled=True, has_reconnect_control=True)
        self.assertFalse(dedup2)
        self.assertEqual(snd2, "disconnected")
        self.assertTrue(ntf2)

        # Cancelamento manual interrompe recuperação imediatamente
        s, _, _, _ = monitor.transition(s, "cancel_recovery", 16.0)
        self.assertEqual(s.recovery.status, "cancelled")

        # Esgotamento de tentativas (3) via runtime ticker
        with tempfile.TemporaryDirectory() as tmp:
            tpath = Path(tmp)
            cfg_file = tpath / "config.json"
            cfg_file.write_text(
                json.dumps({"audio": {"enabled": False}, "recovery": {"enabled": True, "maxAttempts": 3, "backoffSeconds": [0.1, 0.1, 0.1]}}),
                encoding="utf-8",
            )
            emitted = []
            rt = monitor.CallMonitorRuntime(state_dir=tpath / "state", config_path=cfg_file, emit_host_outbound=lambda m: emitted.append(m))
            try:
                rt.handle_event({"type": "call_active", "sessionId": "r1", "pageScope": "/dots", "conversationKey": "/dots", "hasReconnectControl": True}, emit_side_effects=False)
                rt.handle_event({"type": "call_disconnected", "sessionId": "r1", "pageScope": "/dots", "conversationKey": "/dots", "hasReconnectControl": True}, emit_side_effects=False)
                for expected_attempt in (1, 2, 3):
                    time.sleep(0.15)
                    rt.tick_watchdog_and_recovery(emit_side_effects=False)
                    self.assertEqual(len(emitted), expected_attempt)
                    self.assertEqual(emitted[-1]["attempt"], expected_attempt)
                    rt.handle_event({"type": "recovery_attempt_result", "detail": "no_response", "sessionId": "r1", "pageScope": "/dots"}, emit_side_effects=False)
                self.assertEqual(rt.state.recovery.status, "exhausted")

                # Erros bloqueantes (auth_error, rate_limit, service_unavailable) e troca de conversa bloqueiam recuperação
                rt.handle_event({"type": "call_active", "sessionId": "r1", "pageScope": "/dots", "conversationKey": "/dots"}, emit_side_effects=False)
                rt.handle_event({"type": "auth_error", "sessionId": "r1", "pageScope": "/dots", "conversationKey": "/dots"}, emit_side_effects=False)
                self.assertEqual(rt.state.recovery.status, "blocked")
                self.assertEqual(rt.state.recovery.blocked_reason, "auth_error")

                rt.handle_event({"type": "call_active", "sessionId": "r2", "pageScope": "/dots", "conversationKey": "/dots/a", "hasReconnectControl": True}, emit_side_effects=False)
                rt.handle_event({"type": "call_disconnected", "sessionId": "r2", "pageScope": "/dots", "conversationKey": "/dots/a", "hasReconnectControl": True}, emit_side_effects=False)
                rt.handle_event({"type": "scope_changed", "sessionId": "r2", "pageScope": "/dots", "conversationKey": "/dots/b"}, emit_side_effects=False)
                self.assertEqual(rt.state.recovery.status, "blocked")
                self.assertEqual(rt.state.recovery.blocked_reason, "conversation_changed")
            finally:
                rt.shutdown_on_eof()

    def test_05_updater_individual_bash_check_same_sha_and_failed_hud_rollback(self):
        with tempfile.TemporaryDirectory() as tmp:
            tpath = Path(tmp)
            home = tpath / "home"
            cfg_dir = home / ".config" / "dotktop"
            state_dir = home / ".local" / "state" / "dotktop"
            data_dir = home / ".local" / "share" / "dotktop"
            cfg_dir.mkdir(parents=True, exist_ok=True)
            state_dir.mkdir(parents=True, exist_ok=True)
            data_dir.mkdir(parents=True, exist_ok=True)

            remote_bare = tpath / "remote.git"
            work = tpath / "work"
            subprocess.run(["git", "init", "--bare", str(remote_bare)], check=True, capture_output=True)
            subprocess.run(["git", "clone", str(remote_bare), str(work)], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(work), "config", "user.email", "test@dotktop.local"], check=True)
            subprocess.run(["git", "-C", str(work), "config", "user.name", "DOTKtop Test"], check=True)
            subprocess.run(["git", "-C", str(work), "checkout", "-b", "main"], check=True, capture_output=True)
            shutil.copytree(NATIVE_DIR, work / "native", ignore=shutil.ignore_patterns("__pycache__", "tests"))
            (work / "package.json").write_text(json.dumps({"name": "dotktop", "version": "0.4.1", "scripts": {"build": "true"}}), encoding="utf-8")
            subprocess.run(["git", "-C", str(work), "add", "."], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(work), "commit", "-m", "v0.4.1"], check=True, capture_output=True)
            sha_v1 = subprocess.check_output(["git", "-C", str(work), "rev-parse", "HEAD"], text=True).strip()
            subprocess.run(["git", "-C", str(work), "push", "-u", "origin", "main"], check=True, capture_output=True)

            fake_npm = make_fake_npm_bin(tpath / "fake-npm", electron_ver="45.8.2")
            env = {
                "HOME": str(home),
                "XDG_CONFIG_HOME": str(home / ".config"),
                "XDG_DATA_HOME": str(home / ".local" / "share"),
                "XDG_STATE_HOME": str(home / ".local" / "state"),
                "PATH": f"{fake_npm}:{os.environ['PATH']}",
            }

            # 1) SHA igual -> exit 0 sem reinstalar
            (cfg_dir / "config.json").write_text(
                json.dumps({"appVersion": "0.4.1", "installedSha": sha_v1, "updater": {"repoUrl": f"file://{remote_bare}", "branch": "main"}}),
                encoding="utf-8",
            )
            r_eq = subprocess.run(["bash", str(UPDATER_SH), "--update"], env=env, capture_output=True, text=True)
            self.assertEqual(r_eq.returncode, 0, r_eq.stdout + r_eq.stderr)
            self.assertIn("coincidem", r_eq.stdout)

            # 2) Segundo script .sh com erro de sintaxe -> run_health_check DEVE falhar (exit 19)
            (work / "native" / "zzz-broken.sh").write_text("#!/usr/bin/env bash\nif then fi\n", encoding="utf-8")
            subprocess.run(["git", "-C", str(work), "add", "."], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(work), "commit", "-m", "broken second sh"], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(work), "push"], check=True, capture_output=True)
            r_bad = subprocess.run(["bash", str(UPDATER_SH), "--update"], env=env, capture_output=True, text=True)
            self.assertEqual(r_bad.returncode, 19, r_bad.stdout + r_bad.stderr)

            # 3) Lock ativo desconhecido -> adia (exit 21)
            (state_dir / "active-call.lock").write_text(json.dumps({"pid": os.getpid(), "state": "desconhecido", "updatedAt": time.time()}), encoding="utf-8")
            (work / "native" / "zzz-broken.sh").unlink()
            subprocess.run(["git", "-C", str(work), "add", "-A"], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(work), "commit", "-m", "fix sh"], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(work), "push"], check=True, capture_output=True)
            r_defer = subprocess.run(["bash", str(UPDATER_SH), "--update"], env=env, capture_output=True, text=True)
            self.assertEqual(r_defer.returncode, 21, r_defer.stdout + r_defer.stderr)
            (state_dir / "active-call.lock").unlink()

            # 4) Novo HUD que morre imediatamente no restart -> rollback automático para release anterior!
            old_rel = data_dir / "releases" / "prev-ok"
            shutil.copytree(NATIVE_DIR, old_rel / "native", ignore=shutil.ignore_patterns("__pycache__", "tests"))
            (old_rel / "release-meta.json").write_text(json.dumps({"version": "0.4.1", "sha": sha_v1}), encoding="utf-8")
            os.symlink(str(old_rel), str(data_dir / "current"))

            # Sobe HUD dummy vivo representando o processo atual
            fake_hud = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)", "dotktop-hud.py"])
            try:
                (state_dir / "dotktop-hud.pid").write_text(str(fake_hud.pid), encoding="utf-8")
                # Injeta falha real pós --self-check (morre quando não é --self-check)
                hud_target = work / "native" / "dotktop-hud.py"
                hud_src = hud_target.read_text(encoding="utf-8")
                hud_target.write_text(
                    hud_src.replace('if "--self-check" in sys.argv:', 'if "--self-check" not in sys.argv:\n        raise SystemExit(1)\n    if "--self-check" in sys.argv:'),
                    encoding="utf-8",
                )
                (work / "package.json").write_text(json.dumps({"name": "dotktop", "version": "0.4.2", "scripts": {"build": "true"}}), encoding="utf-8")
                subprocess.run(["git", "-C", str(work), "add", "-A"], check=True, capture_output=True)
                subprocess.run(["git", "-C", str(work), "commit", "-m", "v0.4.2 crash hud"], check=True, capture_output=True)
                subprocess.run(["git", "-C", str(work), "push"], check=True, capture_output=True)

                r_rb = subprocess.run(["bash", str(UPDATER_SH), "--update"], env=env, capture_output=True, text=True)
                self.assertEqual(r_rb.returncode, 19, r_rb.stdout + r_rb.stderr)
                self.assertEqual(os.path.realpath(str(data_dir / "current")), os.path.realpath(str(old_rel)))
                cfg_after = json.loads((cfg_dir / "config.json").read_text(encoding="utf-8"))
                self.assertEqual(cfg_after["appVersion"], "0.4.1")
                self.assertEqual(cfg_after["installedSha"], sha_v1)
            finally:
                if fake_hud.poll() is None:
                    fake_hud.terminate()
                    fake_hud.wait(timeout=3)

    def test_06_background_js_isolation_handover_and_reconfirm(self):
        bg_path = NATIVE_DIR / "browser-extension" / "background.js"
        js_harness = r"""
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');

const posted = [];
const sentToTabs = [];
let onMessageCb = null;
let onRemovedCb = null;

const sandbox = {
  console, Map, Set, setTimeout, clearTimeout, Date,
  chrome: {
    runtime: {
      lastError: null,
      connectNative: () => ({
        onMessage: { addListener: () => {} },
        onDisconnect: { addListener: () => {} },
        postMessage: (m) => posted.push(m),
      }),
      onMessage: { addListener: (cb) => { onMessageCb = cb; } },
    },
    tabs: {
      query: (_q, cb) => cb([
        { id: 1, url: 'https://chatgpt.com/dots' },
        { id: 2, url: 'https://chatgpt.com/c/other-chat' },
      ]),
      sendMessage: (tabId, msg, cb) => { sentToTabs.push({ tabId, msg }); if (cb) cb({ ok: true }); },
      onRemoved: { addListener: (cb) => { onRemovedCb = cb; } },
    },
  },
};

vm.runInNewContext(fs.readFileSync(process.argv[1], 'utf8'), sandbox);

// Ao acordar, reconfirma apenas abas /dots (não /c/other-chat)
assert.ok(sentToTabs.some(s => s.tabId === 1 && s.msg.cmd === 'reconfirm_state'));
assert.ok(!sentToTabs.some(s => s.tabId === 2));

// Aba /other NÃO assume posse
onMessageCb({ type: 'call_active', sessionId: 'other-s', pageScope: '/other', conversationKey: '/c/other-chat' }, { url: 'https://chatgpt.com/c/other-chat', tab: { id: 2 } });
assert.strictEqual(posted.length, 0);

// Aba 1 (/dots) assume posse
onMessageCb({ type: 'call_active', sessionId: 's1', pageScope: '/dots', conversationKey: '/dots/1' }, { url: 'https://chatgpt.com/dots/1', tab: { id: 1 } });
// Aba 3 (/dots) tenta roubar posse sem handover -> bloqueado!
onMessageCb({ type: 'call_active', sessionId: 's3', pageScope: '/dots', conversationKey: '/dots/3' }, { url: 'https://chatgpt.com/dots/3', tab: { id: 3 } });
// Evento global network_lost vindo da aba 3 -> bloqueado!
onMessageCb({ type: 'network_lost', sessionId: 's3', pageScope: '/dots', conversationKey: '/dots/3' }, { url: 'https://chatgpt.com/dots/3', tab: { id: 3 } });
assert.deepStrictEqual(posted.map(p => p.type), ['call_active']);

// Handover explícito da aba 3 -> permitido
onMessageCb({ type: 'call_active', sessionId: 's3', pageScope: '/dots', conversationKey: '/dots/3', explicitHandover: true }, { url: 'https://chatgpt.com/dots/3', tab: { id: 3 } });
assert.strictEqual(posted[posted.length - 1].sessionId, 's3');

// Fechar aba 1 (ex-dona) não dispara window_closed
onRemovedCb(1);
assert.ok(!posted.some(p => p.type === 'window_closed'));
console.log('BG_V4_ISOLATION_OK');
"""
        res = subprocess.run(["node", "-e", js_harness, str(bg_path)], capture_output=True, text=True, check=False)
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertIn("BG_V4_ISOLATION_OK", res.stdout)

    def test_07_autonomous_poc_probe_and_embedded_health_check(self):
        # 1. Diagnóstico honesto do ambiente (sem fingir homologação real autenticada)
        poc_res = subprocess.run([sys.executable, str(NATIVE_DIR / "dotktop-poc-check.py"), "--json"], capture_output=True, text=True, check=True)
        poc = json.loads(poc_res.stdout)
        self.assertIn(poc["recommendedMode"], ("embedded", "webkit", "chrome-compat", "unavailable"))
        self.assertFalse(poc["realHomologation"]["chatgptDotAuthenticated"])
        self.assertFalse(poc["realHomologation"]["officialVoiceWebRTC"])
        self.assertTrue(poc["engines"]["embeddedElectron"]["observerPreloadReady"])

        # 2. dotktop.sh --probe --json encaminha para dotktop-poc-check.py
        probe_res = subprocess.run(["bash", str(NATIVE_DIR / "dotktop.sh"), "--probe", "--json"], capture_output=True, text=True, check=True)
        self.assertEqual(json.loads(probe_res.stdout)["recommendedMode"], poc["recommendedMode"])

        # 3. Self-check do backend alternativo WebKitGTK e do shell Electron
        subprocess.run([sys.executable, str(NATIVE_DIR / "dotktop-webkit.py"), "--self-check"], check=True, capture_output=True, text=True)
        subprocess.run(["node", str(NATIVE_DIR / "embedded-shell" / "main.js"), "--self-check"], check=True, capture_output=True, text=True)

        # 4. Atualizador rejeita release com JS quebrado dentro de native/embedded-shell/
        with tempfile.TemporaryDirectory() as tmp:
            tpath = Path(tmp)
            home = tpath / "home"
            cfg_dir = home / ".config" / "dotktop"
            cfg_dir.mkdir(parents=True, exist_ok=True)
            remote_bare = tpath / "remote.git"
            work = tpath / "work"
            subprocess.run(["git", "init", "--bare", str(remote_bare)], check=True, capture_output=True)
            subprocess.run(["git", "clone", str(remote_bare), str(work)], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(work), "config", "user.email", "test@dotktop.local"], check=True)
            subprocess.run(["git", "-C", str(work), "config", "user.name", "DOTKtop Test"], check=True)
            subprocess.run(["git", "-C", str(work), "checkout", "-b", "main"], check=True, capture_output=True)
            shutil.copytree(NATIVE_DIR, work / "native", ignore=shutil.ignore_patterns("__pycache__", "tests", "node_modules"))
            (work / "native" / "embedded-shell" / "bad.js").write_text("function broken( { return ;", encoding="utf-8")
            (work / "package.json").write_text(json.dumps({"name": "dotktop", "version": "0.5.1", "scripts": {"build": "true"}}), encoding="utf-8")
            subprocess.run(["git", "-C", str(work), "add", "."], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(work), "commit", "-m", "bad embedded js"], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(work), "push", "-u", "origin", "main"], check=True, capture_output=True)
            (cfg_dir / "config.json").write_text(
                json.dumps({"appVersion": "0.5.0", "installedSha": "", "updater": {"repoUrl": f"file://{remote_bare}", "branch": "main"}}),
                encoding="utf-8",
            )
            fake_npm = make_fake_npm_bin(tpath / "fake-npm", electron_ver="45.8.2")
            env = {
                "HOME": str(home),
                "XDG_CONFIG_HOME": str(home / ".config"),
                "XDG_DATA_HOME": str(home / ".local" / "share"),
                "XDG_STATE_HOME": str(home / ".local" / "state"),
                "PATH": f"{fake_npm}:{os.environ['PATH']}",
            }
            r_bad_js = subprocess.run(["bash", str(UPDATER_SH), "--update"], env=env, capture_output=True, text=True)
            self.assertEqual(r_bad_js.returncode, 19, r_bad_js.stdout + r_bad_js.stderr)

    def test_08_runtime_install_failure_and_embedded_rollback(self):
        with tempfile.TemporaryDirectory() as tmp:
            tpath = Path(tmp)
            home = tpath / "home"
            cfg_home = home / ".config"
            data_home = home / ".local" / "share"
            state_home = home / ".local" / "state"
            cfg_dir = cfg_home / "dotktop"
            state_dir = state_home / "dotktop"
            profile_dir = data_home / "dotktop" / "embedded-profile"
            cfg_dir.mkdir(parents=True, exist_ok=True)
            state_dir.mkdir(parents=True, exist_ok=True)
            profile_dir.mkdir(parents=True, exist_ok=True)
            sentinel = profile_dir / "session-sentinel.txt"
            sentinel.write_text("user-isolated-profile", encoding="utf-8")

            # 1. Instalação limpa v0.5.0 com runtime OK
            ok_npm = make_fake_npm_bin(tpath / "npm-ok", electron_ver="45.8.2", crash_on_launch=False)
            env_ok = {
                "HOME": str(home),
                "XDG_CONFIG_HOME": str(cfg_home),
                "XDG_DATA_HOME": str(data_home),
                "XDG_STATE_HOME": str(state_home),
                "PATH": f"{ok_npm}:{os.environ['PATH']}",
            }
            r_inst = subprocess.run(["bash", str(INSTALL_SH)], env=env_ok, capture_output=True, text=True)
            self.assertEqual(r_inst.returncode, 0, r_inst.stdout + r_inst.stderr)
            current_link = data_home / "dotktop" / "current"
            rel_v1 = os.path.realpath(str(current_link))

            # 2. Falha no npm ci durante reinstalação preserva release ativo intacto
            fail_npm = make_fake_npm_bin(tpath / "npm-fail", fail_ci=True)
            env_fail = dict(env_ok, PATH=f"{fail_npm}:{os.environ['PATH']}")
            r_fail = subprocess.run(["bash", str(INSTALL_SH)], env=env_fail, capture_output=True, text=True)
            self.assertEqual(r_fail.returncode, 19, r_fail.stdout + r_fail.stderr)
            self.assertEqual(os.path.realpath(str(current_link)), rel_v1)

            # 3. Versão divergente (35.7.5 vs 45.8.2) é rejeitada por install-runtime.sh
            mismatch_npm = make_fake_npm_bin(tpath / "npm-mismatch", electron_ver="35.7.5")
            env_mismatch = dict(env_ok, PATH=f"{mismatch_npm}:{os.environ['PATH']}")
            stage_copy = tpath / "mismatch-shell"
            shutil.copytree(NATIVE_DIR / "embedded-shell", stage_copy, ignore=shutil.ignore_patterns("node_modules"))
            r_mis = subprocess.run(
                ["bash", str(stage_copy / "install-runtime.sh"), str(stage_copy)],
                env=env_mismatch,
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(r_mis.returncode, 0)

            # 4. Atualização em que o novo processo autônomo falha ao iniciar faz rollback automático
            # restaurando release anterior + runtime compatível e preservando embedded-profile
            remote_bare = tpath / "remote.git"
            work = tpath / "work"
            subprocess.run(["git", "init", "--bare", str(remote_bare)], check=True, capture_output=True)
            subprocess.run(["git", "clone", str(remote_bare), str(work)], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(work), "config", "user.email", "test@dotktop.local"], check=True)
            subprocess.run(["git", "-C", str(work), "config", "user.name", "DOTKtop Test"], check=True)
            subprocess.run(["git", "-C", str(work), "checkout", "-b", "main"], check=True, capture_output=True)
            shutil.copytree(NATIVE_DIR, work / "native", ignore=shutil.ignore_patterns("__pycache__", "tests", "node_modules"))
            (work / "package.json").write_text(json.dumps({"name": "dotktop", "version": "0.5.1", "scripts": {"build": "true"}}), encoding="utf-8")
            subprocess.run(["git", "-C", str(work), "add", "."], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(work), "commit", "-m", "v0.5.1"], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(work), "push", "-u", "origin", "main"], check=True, capture_output=True)

            (cfg_dir / "config.json").write_text(
                json.dumps({"appVersion": "0.5.0", "installedSha": "", "updater": {"repoUrl": f"file://{remote_bare}", "branch": "main"}}),
                encoding="utf-8",
            )
            crash_npm = make_fake_npm_bin(tpath / "npm-crash", electron_ver="45.8.2", crash_on_launch=True)
            env_crash = dict(env_ok, PATH=f"{crash_npm}:{os.environ['PATH']}")

            fake_emb = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)", "embedded-shell"])
            try:
                (state_dir / "dotktop-embedded.pid").write_text(str(fake_emb.pid), encoding="utf-8")
                r_upd = subprocess.run(["bash", str(UPDATER_SH), "--update"], env=env_crash, capture_output=True, text=True)
                self.assertEqual(r_upd.returncode, 19, r_upd.stdout + r_upd.stderr)
                self.assertEqual(os.path.realpath(str(current_link)), rel_v1)
                self.assertTrue((current_link / "native" / "embedded-shell" / "node_modules" / ".bin" / "electron").exists())
                self.assertEqual(sentinel.read_text(encoding="utf-8"), "user-isolated-profile")
                cfg_after = json.loads((cfg_dir / "config.json").read_text(encoding="utf-8"))
                self.assertEqual(cfg_after["appVersion"], "0.5.0")
            finally:
                if fake_emb.poll() is None:
                    fake_emb.terminate()
                    fake_emb.wait(timeout=3)
                # Limpa eventual processo fake_emb reiniciado pelo rollback
                pid_file = state_dir / "dotktop-embedded.pid"
                if pid_file.exists():
                    try:
                        pid = int(pid_file.read_text(encoding="utf-8").strip())
                        os.kill(pid, 15)
                    except Exception:
                        pass


if __name__ == "__main__":
    unittest.main(verbosity=2)


