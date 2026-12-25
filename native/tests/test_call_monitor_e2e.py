#!/usr/bin/env python3
"""
DOTKtop — Suíte de testes ponta a ponta isolada (sem alterar HOME real nem perfis).

Valida:
1. Manifesto MV3 (permissões mínimas) e ID determinístico estável.
2. Registro opt-in/reversível do host Native Messaging (proteção contra sobrescrita alheia).
3. Contrato real via subprocesso: dotktop-call-monitor-host.sh (framing 4-byte Native Messaging)
   -> call-state.json -> active-call.lock -> socket Unix call-monitor.sock -> HUD ack/reopen.
4. Isolamento de múltiplas abas/sessões, silêncio/pagehide sem falso alarme, dedup e reconexão.
5. Config dinâmica (volume=0, audio.enabled=false), ausência de player/notify-send e recuperação de lock órfão.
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

    hdr = proc.stdout.read(4)
    if len(hdr) < 4:
        raise AssertionError("Host não respondeu frame Native Messaging esperado")
    ln = struct.unpack("=I", hdr)[0]
    body = proc.stdout.read(ln)
    return json.loads(body.decode("utf-8"))


def recv_sock_json_until(sock: socket.socket, predicate, timeout: float = 3.0) -> dict:
    deadline = time.time() + timeout
    buf = ""
    while time.time() < deadline:
        sock.settimeout(max(0.1, deadline - time.time()))
        try:
            chunk = sock.recv(4096)
        except socket.timeout:
            continue
        if not chunk:
            break
        buf += chunk.decode("utf-8")
        while "\n" in buf:
            line, buf = buf.split("\n", 1)
            line = line.strip()
            if not line:
                continue
            data = json.loads(line)
            if predicate(data):
                return data
    raise AssertionError("Timeout aguardando atualização no socket Unix call-monitor.sock")


class DotktopEndToEndTests(unittest.TestCase):
    def test_01_manifest_permissions_and_deterministic_id(self):
        manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
        self.assertEqual(manifest["manifest_version"], 3)
        self.assertEqual(manifest["permissions"], ["nativeMessaging"])
        self.assertEqual(manifest["host_permissions"], ["https://chatgpt.com/*"])
        ext_id = derive_chrome_extension_id(manifest["key"])
        self.assertEqual(ext_id, "fcackdgeooilpgnicbdoghhcfgpigbmg")

    def test_02_opt_in_host_registration_and_foreign_protection(self):
        with tempfile.TemporaryDirectory() as tmp:
            tpath = Path(tmp)
            home = tpath / "home"
            cfg_home = home / ".config"
            data_home = home / ".local" / "share"
            state_home = home / ".local" / "state"
            foreign_dir = cfg_home / "chromium" / "NativeMessagingHosts"
            foreign_dir.mkdir(parents=True, exist_ok=True)
            foreign_manifest = foreign_dir / "org.dotktop.call_monitor.json"
            foreign_manifest.write_text(
                json.dumps({"name": "org.other.app", "path": "/usr/bin/other", "type": "stdio"}),
                encoding="utf-8",
            )

            env = {
                "HOME": str(home),
                "XDG_CONFIG_HOME": str(cfg_home),
                "XDG_DATA_HOME": str(data_home),
                "XDG_STATE_HOME": str(state_home),
                "PATH": os.environ["PATH"],
            }

            # 1) install.sh padrão NÃO registra host sem --with-extension-host (opt-in)
            res_install = subprocess.run(["bash", str(INSTALL_SH)], env=env, capture_output=True, text=True, check=False)
            self.assertEqual(res_install.returncode, 0, res_install.stderr)
            chrome_manifest = cfg_home / "google-chrome" / "NativeMessagingHosts" / "org.dotktop.call_monitor.json"
            self.assertFalse(chrome_manifest.exists())
            self.assertTrue((home / ".local" / "bin" / "dotktop-call-monitor-host").exists())

            # 2) register-native-host --chromium NÃO sobrescreve manifest alheio
            res_reg_foreign = subprocess.run(
                ["bash", str(REGISTER_HOST), "--chromium"],
                env=env,
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(res_reg_foreign.returncode, 0)
            self.assertEqual(json.loads(foreign_manifest.read_text(encoding="utf-8"))["name"], "org.other.app")

            # 3) install.sh --with-extension-host --chrome registra com ID exato e passa --verify
            res_optin = subprocess.run(
                ["bash", str(INSTALL_SH), "--with-extension-host", "--chrome"],
                env=env,
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(res_optin.returncode, 0, res_optin.stderr)
            self.assertTrue(chrome_manifest.exists())
            reg_data = json.loads(chrome_manifest.read_text(encoding="utf-8"))
            self.assertEqual(reg_data["allowed_origins"], ["chrome-extension://fcackdgeooilpgnicbdoghhcfgpigbmg/"])
            self.assertTrue(os.access(reg_data["path"], os.X_OK))

            res_verify = subprocess.run(
                ["bash", str(REGISTER_HOST), "--verify", "--chrome"],
                env=env,
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(res_verify.returncode, 0, res_verify.stdout + res_verify.stderr)

            # 4) uninstall.sh remove apenas manifest DOTKtop e preserva o alheio
            res_un = subprocess.run(["bash", str(UNINSTALL_SH)], env=env, capture_output=True, text=True, check=False)
            self.assertEqual(res_un.returncode, 0, res_un.stderr)
            self.assertFalse(chrome_manifest.exists())
            self.assertTrue(foreign_manifest.exists())

    def test_03_native_messaging_host_socket_lock_sound_and_hud_roundtrip(self):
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
                json.dumps(
                    {
                        "audio": {
                            "enabled": True,
                            "volume": 35,
                            "cooldownSeconds": 3,
                            "distinctReconnectTone": True,
                            "bringToFrontOnDisconnect": True,
                        }
                    }
                ),
                encoding="utf-8",
            )

            pw_play = fake_bin / "pw-play"
            pw_play.write_text(
                f"#!/usr/bin/env bash\necho \"PW_PLAY:$*\" >> \"{calls_log}\"\n",
                encoding="utf-8",
            )
            pw_play.chmod(0o755)

            notify_send = fake_bin / "notify-send"
            notify_send.write_text(
                f"#!/usr/bin/env bash\necho \"NOTIFY:$*\" >> \"{calls_log}\"\n",
                encoding="utf-8",
            )
            notify_send.chmod(0o755)

            env = {
                "HOME": str(home),
                "XDG_CONFIG_HOME": str(home / ".config"),
                "XDG_STATE_HOME": str(home / ".local" / "state"),
                "PATH": f"{fake_bin}:{os.environ['PATH']}",
            }

            proc = subprocess.Popen(
                [str(HOST_WRAPPER)],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                env=env,
            )
            sock = None
            try:
                sock_path = state_dir / "call-monitor.sock"
                for _ in range(40):
                    if sock_path.exists():
                        break
                    time.sleep(0.05)
                self.assertTrue(sock_path.exists(), "call-monitor.sock não criado pelo host")

                sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
                sock.connect(str(sock_path))
                init_msg = recv_sock_json_until(sock, lambda d: d.get("state") == "inativa")
                self.assertTrue(init_msg["hostConnected"])

                # 1. call_connecting -> lock criado
                ack = send_nm_frame(proc, {"type": "call_connecting", "sessionId": "s1", "tabId": 7})
                self.assertEqual(ack["state"], "conectando")
                s_conn = recv_sock_json_until(sock, lambda d: d.get("state") == "conectando")
                self.assertTrue((state_dir / "active-call.lock").exists())
                self.assertEqual(s_conn["sessionId"], "s1")

                # 2. call_active
                ack = send_nm_frame(proc, {"type": "call_active", "sessionId": "s1", "tabId": 7})
                self.assertEqual(ack["state"], "ativa")
                recv_sock_json_until(sock, lambda d: d.get("state") == "ativa")
                self.assertTrue((state_dir / "active-call.lock").exists())

                # 3. Silêncio / pausa / pagehide / heartbeat e aba errada NÃO derrubam
                for benign in ("silence_or_pause", "processing_delay", "no_response_timeout", "heartbeat", "page_unloading"):
                    r = send_nm_frame(proc, {"type": benign, "sessionId": "s1", "tabId": 7})
                    self.assertEqual(r["state"], "ativa")
                r_other = send_nm_frame(proc, {"type": "window_closed", "sessionId": "stray-tab", "tabId": 99})
                self.assertEqual(r_other["state"], "ativa")
                self.assertFalse(calls_log.exists(), "Nenhum som/notificação deveria disparar em silêncio/outra aba")

                # 4. Queda real de rede -> desconectada + lock removido + som + notificação + foco
                r_drop = send_nm_frame(proc, {"type": "network_lost", "sessionId": "s1", "tabId": 7})
                self.assertEqual(r_drop["state"], "desconectada")
                drop_snap = recv_sock_json_until(sock, lambda d: d.get("state") == "desconectada")
                self.assertEqual(drop_snap["disconnectReason"], "network_lost")
                self.assertTrue(drop_snap["requestForeground"])
                self.assertTrue(drop_snap["alertBanner"]["persistent"])
                self.assertFalse((state_dir / "active-call.lock").exists())

                # Aguarda side-effects assíncronos gravarem no log
                for _ in range(30):
                    if calls_log.exists() and "PW_PLAY:" in calls_log.read_text(encoding="utf-8") and "NOTIFY:" in calls_log.read_text(encoding="utf-8"):
                        break
                    time.sleep(0.05)
                log_text = calls_log.read_text(encoding="utf-8")
                self.assertIn("PW_PLAY:", log_text)
                self.assertIn("NOTIFY:", log_text)
                self.assertIn("--urgency=critical", log_text)
                self.assertIn("--action=reopen=Reabrir chamada", log_text)

                # 5. Reconhecer pelo socket HUD persiste acknowledged=True
                sock.sendall(b'{"cmd": "acknowledge"}\n')
                ack_snap = recv_sock_json_until(
                    sock,
                    lambda d: d.get("alertBanner") and d["alertBanner"].get("acknowledged") is True,
                )
                self.assertFalse(ack_snap["alertBanner"]["persistent"])
                persisted = json.loads((state_dir / "call-state.json").read_text(encoding="utf-8"))
                self.assertTrue(persisted["alertBanner"]["acknowledged"])

                # 6. Reconexão -> som distinto + lock recriado
                prev_pw_count = log_text.count("PW_PLAY:")
                r_rec = send_nm_frame(proc, {"type": "call_active", "sessionId": "s1", "tabId": 7})
                self.assertEqual(r_rec["state"], "ativa")
                recv_sock_json_until(
                    sock,
                    lambda d: d.get("state") == "ativa" and d.get("alertBanner") and d["alertBanner"].get("title") == "Chamada reconectada",
                )
                self.assertTrue((state_dir / "active-call.lock").exists())
                for _ in range(20):
                    if calls_log.read_text(encoding="utf-8").count("PW_PLAY:") > prev_pw_count:
                        break
                    time.sleep(0.05)
                self.assertGreater(calls_log.read_text(encoding="utf-8").count("PW_PLAY:"), prev_pw_count)

                # 7. signal_unavailable durante ativa -> desconhecido mantém active-call.lock
                r_unk = send_nm_frame(proc, {"type": "signal_unavailable", "sessionId": "s1", "tabId": 7})
                self.assertEqual(r_unk["state"], "desconhecido")
                self.assertTrue((state_dir / "active-call.lock").exists())

                # 8. Encerramento voluntário -> remove lock
                r_end = send_nm_frame(proc, {"type": "user_hangup", "sessionId": "s1", "tabId": 7})
                self.assertEqual(r_end["state"], "encerramento_intencional")
                self.assertFalse((state_dir / "active-call.lock").exists())

                # 9. EOF durante chamada ativa marca desconhecido sem encerrar silenciosamente
                send_nm_frame(proc, {"type": "call_active", "sessionId": "s2", "tabId": 8})
                assert proc.stdin
                proc.stdin.close()
                proc.wait(timeout=4)
                final_state = json.loads((state_dir / "call-state.json").read_text(encoding="utf-8"))
                self.assertEqual(final_state["state"], "desconhecido")
                self.assertFalse(final_state["hostConnected"])
            finally:
                if sock:
                    sock.close()
                for stream in (proc.stdin, proc.stdout, proc.stderr):
                    if stream:
                        try:
                            stream.close()
                        except Exception:
                            pass
                if proc.poll() is None:
                    proc.terminate()
                    proc.wait(timeout=3)

    def test_04_volume_zero_disabled_missing_players_and_orphan_lock(self):
        monitor = load_module(MONITOR_PY, "dotktop_call_monitor_mod")
        hud = load_module(HUD_PY, "dotktop_hud_mod")

        with tempfile.TemporaryDirectory() as tmp:
            tpath = Path(tmp)
            cfg_file = tpath / "config.json"
            state_dir = tpath / "state"
            state_dir.mkdir(parents=True, exist_ok=True)

            # Volume 0 não dispara player
            cfg_file.write_text(json.dumps({"audio": {"enabled": True, "volume": 0}}), encoding="utf-8")
            rt_cfg = monitor.load_runtime_config(cfg_file)
            self.assertEqual(rt_cfg["volume"], 0)
            self.assertFalse(monitor.play_sound("disconnected", rt_cfg["volume"]))

            # alerts_enabled = false não toca som nem notificação
            cfg_file.write_text(json.dumps({"audio": {"enabled": False, "volume": 80}}), encoding="utf-8")
            rt_cfg2 = monitor.load_runtime_config(cfg_file)
            self.assertFalse(rt_cfg2["alerts_enabled"])

            rt = monitor.CallMonitorRuntime(state_dir=state_dir, config_path=cfg_file)
            rt.handle_event({"type": "call_active", "sessionId": "sx"}, emit_side_effects=False)
            snap = rt.handle_event({"type": "network_lost", "sessionId": "sx"}, emit_side_effects=False)
            self.assertEqual(snap["state"], "desconectada")
            self.assertIsNone(snap["lastAlertSound"])

            # PATH vazio sem player/notify-send não quebra o monitor
            old_path = os.environ.get("PATH", "")
            try:
                os.environ["PATH"] = ""
                rt.handle_event({"type": "call_active", "sessionId": "sy"}, emit_side_effects=True)
                rt.handle_event({"type": "mic_lost", "sessionId": "sy"}, emit_side_effects=True)
            finally:
                os.environ["PATH"] = old_path

            # Recuperação de lock órfão (PID morto + antigo)
            old_ts = time.time() - 900.0
            (state_dir / "active-call.lock").write_text(
                json.dumps({"pid": 999999, "state": "ativa", "updatedAt": old_ts}),
                encoding="utf-8",
            )
            recovered = monitor.recover_stale_state_and_lock(state_dir=state_dir, stale_seconds=300.0)
            self.assertTrue(recovered)
            self.assertFalse((state_dir / "active-call.lock").exists())

            # HUD detecta host morto durante chamada ativa e exibe Estado desconhecido sem inventar queda
            hud_res = hud.resolve_hud_display_state(
                {"state": "ativa", "hostPid": 999999, "hostConnected": True, "updatedAt": time.time()},
                now=time.time() + 10.0,
                pid_alive_fn=lambda _p: False,
            )
            self.assertEqual(hud_res["state"], "desconhecido")
            self.assertTrue(hud_res["shouldShowBanner"])
            self.assertEqual(hud_res["banner"]["title"], "Não foi possível confirmar a conexão")

    def test_05_updater_lock_active_defers_and_orphan_recovers(self):
        updater_sh = NATIVE_DIR / "dotktop-updater.sh"
        with tempfile.TemporaryDirectory() as tmp:
            tpath = Path(tmp)
            home = tpath / "home"
            cfg_dir = home / ".config" / "dotktop"
            state_dir = home / ".local" / "state" / "dotktop"
            data_dir = home / ".local" / "share" / "dotktop"
            cfg_dir.mkdir(parents=True, exist_ok=True)
            state_dir.mkdir(parents=True, exist_ok=True)
            data_dir.mkdir(parents=True, exist_ok=True)

            # Cria repositório Git local isolado com diretório native/ mínimo saudável
            remote_bare = tpath / "remote.git"
            work = tpath / "work"
            subprocess.run(["git", "init", "--bare", str(remote_bare)], check=True, capture_output=True)
            subprocess.run(["git", "clone", str(remote_bare), str(work)], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(work), "config", "user.email", "test@dotktop.local"], check=True)
            subprocess.run(["git", "-C", str(work), "config", "user.name", "DOTKtop Test"], check=True)
            subprocess.run(["git", "-C", str(work), "checkout", "-b", "main"], check=True, capture_output=True)
            shutil.copytree(NATIVE_DIR, work / "native", ignore=shutil.ignore_patterns("__pycache__", "tests"))
            (work / "package.json").write_text(
                json.dumps({"name": "dotktop", "version": "0.3.1", "scripts": {"build": "true"}}),
                encoding="utf-8",
            )
            subprocess.run(["git", "-C", str(work), "add", "."], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(work), "commit", "-m", "v0.3.1"], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(work), "push", "-u", "origin", "main"], check=True, capture_output=True)

            (cfg_dir / "config.json").write_text(
                json.dumps(
                    {
                        "appVersion": "0.3.0",
                        "installedSha": "0000000000000000000000000000000000000000",
                        "updater": {"repoUrl": f"file://{remote_bare}", "branch": "main"},
                    }
                ),
                encoding="utf-8",
            )

            env = {
                "HOME": str(home),
                "XDG_CONFIG_HOME": str(home / ".config"),
                "XDG_DATA_HOME": str(home / ".local" / "share"),
                "XDG_STATE_HOME": str(home / ".local" / "state"),
                "PATH": os.environ["PATH"],
            }

            # 1) Com lock ativo (PID vivo atual + estado desconhecido) -> deve adiar (exit 21)
            (state_dir / "active-call.lock").write_text(
                json.dumps({"pid": os.getpid(), "state": "desconhecido", "updatedAt": time.time()}),
                encoding="utf-8",
            )
            res_defer = subprocess.run(["bash", str(updater_sh), "--update"], env=env, capture_output=True, text=True)
            self.assertEqual(res_defer.returncode, 21, res_defer.stdout + res_defer.stderr)

            # 2) Com lock órfão (PID inexistente + antigo > 300s) -> deve recuperar e concluir (exit 0)
            (state_dir / "active-call.lock").write_text(
                json.dumps({"pid": 999999, "state": "ativa", "updatedAt": time.time() - 900.0}),
                encoding="utf-8",
            )
            res_ok = subprocess.run(["bash", str(updater_sh), "--update"], env=env, capture_output=True, text=True)
            self.assertEqual(res_ok.returncode, 0, res_ok.stdout + res_ok.stderr)
            self.assertFalse((state_dir / "active-call.lock").exists())
            updated_cfg = json.loads((cfg_dir / "config.json").read_text(encoding="utf-8"))
            self.assertEqual(updated_cfg["appVersion"], "0.3.1")

    def test_06_background_multitab_reload_and_independent_redrop(self):
        monitor = load_module(MONITOR_PY, "dotktop_call_monitor_mod")
        # 1) Nova queda real independente (mic_lost) logo após reconexão rápida NÃO deve ser suprimida pelo cooldown de reconexão
        s = monitor.MonitorState()
        s, snd1, ntf1, _ = monitor.transition(s, "call_active", 1.0, cooldown_sec=12.0, session_id="s1")
        self.assertIsNone(snd1)
        s, snd2, ntf2, _ = monitor.transition(s, "network_lost", 10.0, cooldown_sec=12.0, session_id="s1")
        self.assertEqual(snd2, "disconnected")
        self.assertTrue(ntf2)
        s, snd3, ntf3, _ = monitor.transition(s, "call_active", 13.0, cooldown_sec=12.0, session_id="s1")
        self.assertEqual(snd3, "reconnected")
        self.assertTrue(ntf3)
        s, snd4, ntf4, dedup4 = monitor.transition(s, "mic_lost", 15.0, cooldown_sec=12.0, session_id="s1")
        self.assertFalse(dedup4)
        self.assertEqual(snd4, "disconnected")
        self.assertTrue(ntf4)

        # 1b) dotktop-audio.py com volume 0 deve sair 0 sem invocar player mesmo sem player no PATH
        audio_res = subprocess.run(
            [sys.executable, str(NATIVE_DIR / "dotktop-audio.py"), "disconnected", "0"],
            env={"PATH": ""},
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(audio_res.returncode, 0, audio_res.stderr)

        # 1c) load_config faz deep-merge de audio sem apagar defaults
        hud = load_module(HUD_PY, "dotktop_hud_mod")
        with tempfile.TemporaryDirectory() as tmp:
            cfg = Path(tmp) / "config.json"
            cfg.write_text(json.dumps({"audio": {"volume": 0}}), encoding="utf-8")
            merged = hud.load_config(cfg)
            self.assertEqual(merged["audio"]["volume"], 0)
            self.assertTrue(merged["audio"]["enabled"])
            self.assertTrue(merged["audio"]["bringToFrontOnDisconnect"])

        # 2) Comando reopen retorna estado seguro para inativa sem auto-iniciar chamada
        s, snd5, ntf5, _ = monitor.transition(s, "user_reopen_call", 30.0)
        self.assertEqual(s.state, "inativa")
        self.assertIsNone(snd5)
        self.assertFalse(ntf5)

        # 3) Validação real do script MV3 background.js via Node (isolamento de múltiplas abas, reload vs fechamento)
        bg_path = NATIVE_DIR / "browser-extension" / "background.js"
        js_harness = r"""
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');

const posted = [];
let onMessageCb = null;
let onRemovedCb = null;

const sandbox = {
  console,
  Map,
  Set,
  setTimeout,
  clearTimeout,
  Date,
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
      onRemoved: { addListener: (cb) => { onRemovedCb = cb; } },
    },
  },
};

vm.runInNewContext(fs.readFileSync(process.argv[1], 'utf8'), sandbox);

// Aba 1 inicia chamada ativa
onMessageCb({ type: 'call_active', sessionId: 'call-tab-1', pageScope: '/dots' }, { url: 'https://chatgpt.com/dots', tab: { id: 1 } });
// Aba 2 (outro chat) fecha sem ter chamada -> NÃO deve sobrescrever nem enviar window_closed
onMessageCb({ type: 'signal_unavailable', sessionId: 'chat-tab-2', pageScope: '/other' }, { url: 'https://chatgpt.com/c/123', tab: { id: 2 } });
onRemovedCb(2);
assert.deepStrictEqual(posted.map(p => p.type), ['call_active']);

// Aba 1 recarrega (page_unloading sem tabs.onRemoved) -> após 1.5s envia signal_unavailable
onMessageCb({ type: 'page_unloading', sessionId: 'call-tab-1', pageScope: '/dots' }, { url: 'https://chatgpt.com/dots', tab: { id: 1 } });
setTimeout(() => {
  assert.ok(posted.some(p => p.type === 'signal_unavailable' && p.tabId === 1));
  // Aba 1 retoma chamada, encerra voluntariamente e fecha -> NÃO deve disparar window_closed
  onMessageCb({ type: 'call_active', sessionId: 'call-tab-1b', pageScope: '/dots' }, { url: 'https://chatgpt.com/dots', tab: { id: 1 } });
  onMessageCb({ type: 'user_hangup', sessionId: 'call-tab-1b', pageScope: '/dots' }, { url: 'https://chatgpt.com/dots', tab: { id: 1 } });
  onRemovedCb(1);
  assert.ok(!posted.some(p => p.type === 'window_closed'));

  // Aba 3 com chamada ativa fecha sem user_hangup -> deve disparar window_closed
  onMessageCb({ type: 'call_active', sessionId: 'call-tab-3', pageScope: '/dots' }, { url: 'https://chatgpt.com/dots', tab: { id: 3 } });
  onRemovedCb(3);
  assert.ok(posted.some(p => p.type === 'window_closed' && p.tabId === 3 && p.sessionId === 'call-tab-3'));
  console.log('BG_ISOLATION_OK');
}, 1700);
"""
        res = subprocess.run(["node", "-e", js_harness, str(bg_path)], capture_output=True, text=True, check=False)
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertIn("BG_ISOLATION_OK", res.stdout)


if __name__ == "__main__":
    unittest.main(verbosity=2)
