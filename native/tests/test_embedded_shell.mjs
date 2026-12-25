import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const require = createRequire(import.meta.url);

const SHELL_DIR = path.resolve(__dirname, '..', 'embedded-shell');
const policy = require(path.join(SHELL_DIR, 'policy.js'));
const { MonitorBridge, encodeNativeFrame, createNativeFrameDecoder } = require(path.join(SHELL_DIR, 'monitor-bridge.js'));

test('validateOfficialUrl aceita apenas HTTPS chatgpt.com sem credenciais', () => {
  assert.equal(policy.validateOfficialUrl('https://chatgpt.com/dots').ok, true);
  assert.equal(policy.validateOfficialUrl('https://chatgpt.com/dots/conv-1').ok, true);
  assert.equal(policy.validateOfficialUrl('http://chatgpt.com/dots').ok, false);
  assert.equal(policy.validateOfficialUrl('https://chatgpt.com.evil.example/dots').ok, false);
  assert.equal(policy.validateOfficialUrl('https://user:pass@chatgpt.com/dots').ok, false);
  assert.equal(policy.validateOfficialUrl('file:///etc/passwd').ok, false);
});

test('classifyNavigation separa app oficial, popups SSO, links externos e protocolos inseguros', () => {
  assert.equal(policy.classifyNavigation('https://chatgpt.com/dots').action, 'allow_in_app');
  assert.equal(policy.classifyNavigation('https://auth.openai.com/u/login').action, 'auth_popup');
  assert.equal(policy.classifyNavigation('https://accounts.google.com/o/oauth2/v2/auth').action, 'auth_popup');
  assert.equal(policy.classifyNavigation('https://login.microsoftonline.com/common').action, 'auth_popup');
  assert.equal(policy.classifyNavigation('https://appleid.apple.com/auth/authorize').action, 'auth_popup');
  assert.equal(policy.classifyNavigation('https://example.org/docs').action, 'open_external');
  assert.equal(policy.classifyNavigation('https://example.org/docs', { openExternalLinksInDefaultBrowser: false }).action, 'block');
  assert.equal(policy.classifyNavigation('javascript:alert(1)').action, 'block');
  assert.equal(policy.classifyNavigation('https://user:pass@auth.openai.com/').action, 'block');
});

test('evaluatePermissionRequest aplica privilégio mínimo e consentimento explícito de microfone', () => {
  // Sem decisão prévia -> prompt explícito (nunca auto-allow)
  assert.equal(
    policy.evaluatePermissionRequest({ origin: 'https://chatgpt.com/dots', permission: 'media', mediaTypes: ['audio'], storedDecision: 'prompt' }).decision,
    'prompt',
  );
  // Aprovado pelo usuário -> allow (somente áudio)
  assert.equal(
    policy.evaluatePermissionRequest({ origin: 'https://chatgpt.com/dots', permission: 'media', mediaTypes: ['audio'], storedDecision: 'allow' }).decision,
    'allow',
  );
  // Revogado pelo usuário -> deny
  assert.equal(
    policy.evaluatePermissionRequest({ origin: 'https://chatgpt.com/dots', permission: 'media', mediaTypes: ['audio'], storedDecision: 'deny' }).decision,
    'deny',
  );
  // Câmera isolada -> sempre deny
  assert.equal(
    policy.evaluatePermissionRequest({ origin: 'https://chatgpt.com/dots', permission: 'media', mediaTypes: ['video'], storedDecision: 'allow' }).decision,
    'deny',
  );
  // Outras permissões (geolocalização, notificações, clipboard, usb) -> sempre deny
  for (const perm of ['geolocation', 'notifications', 'clipboard-read', 'display-capture', 'usb', 'serial', 'hid']) {
    assert.equal(
      policy.evaluatePermissionRequest({ origin: 'https://chatgpt.com/dots', permission: perm, mediaTypes: [], storedDecision: 'allow' }).decision,
      'deny',
    );
  }
  // Origem não oficial -> sempre deny
  assert.equal(
    policy.evaluatePermissionRequest({ origin: 'https://evil.example/', permission: 'media', mediaTypes: ['audio'], storedDecision: 'allow' }).decision,
    'deny',
  );
});

test('loadConfigSafe/saveConfigPatch migra v2 -> v3 preservando preferências e bloqueia path traversal', () => {
  assert.equal(policy.validateProfileDirName('../chrome').ok, false);
  assert.equal(policy.validateProfileDirName('embedded-profile').ok, true);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dotktop-pol-'));
  try {
    const cfgPath = path.join(tmp, 'config.json');
    fs.writeFileSync(cfgPath, JSON.stringify({ schemaVersion: 2, appVersion: '0.4.0', audio: { volume: 65, enabled: true } }));
    const loaded = policy.loadConfigSafe(cfgPath);
    assert.equal(loaded.audio.volume, 65);
    assert.equal(loaded.permissions.microphone, 'prompt');
    assert.equal(loaded.surfaceMode, 'auto');

    const saved = policy.saveConfigPatch(cfgPath, { permissions: { microphone: 'allow' } });
    assert.equal(saved.schemaVersion, 3);
    assert.equal(saved.permissions.microphone, 'allow');
    assert.equal(saved.audio.volume, 65);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('preload-observer.js está sincronizado com native/browser-extension/content.js', () => {
  const out = execFileSync('node', [path.join(SHELL_DIR, 'scripts', 'sync-observer.mjs'), '--check'], { encoding: 'utf-8' });
  assert.match(out, /OBSERVER_SYNC_OK/);
});

test('Electron 45.8.2 está fixado com lockfile íntegro e segurança estrita em --runtime-info', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(SHELL_DIR, 'package.json'), 'utf-8'));
  const lock = JSON.parse(fs.readFileSync(path.join(SHELL_DIR, 'package-lock.json'), 'utf-8'));
  assert.equal(pkg.devDependencies.electron, '45.8.2');
  assert.equal(lock.lockfileVersion, 3);
  assert.equal(lock.packages['node_modules/electron'].version, '45.8.2');
  assert.ok(lock.packages['node_modules/electron'].integrity);

  const raw = execFileSync('node', [path.join(SHELL_DIR, 'main.js'), '--runtime-info'], { encoding: 'utf-8' });
  const info = JSON.parse(raw);
  assert.equal(info.declaredElectron, '45.8.2');
  assert.equal(info.waylandNativeDefault, true);
  assert.deepEqual(info.security, {
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    webSecurity: true,
    tlsValidation: true,
  });
});

test('native frame encoder/decoder suporta UTF-8 multi-byte fragmentado', () => {
  const payload = { type: 'call_disconnected', detail: 'Conexão perdida — áudio indisponível' };
  const frame = encodeNativeFrame(payload);
  const received = [];
  const decode = createNativeFrameDecoder((m) => received.push(m));
  decode(frame.subarray(0, 3));
  decode(frame.subarray(3, 19));
  decode(frame.subarray(19));
  assert.equal(received.length, 1);
  assert.deepEqual(received[0], payload);
});

test('MonitorBridge integra ponta a ponta com dotktop-call-monitor.py e respeita flock exit 24', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dotktop-bridge-'));
  const cfgDir = path.join(tmp, '.config', 'dotktop');
  const stateDir = path.join(tmp, '.local', 'state', 'dotktop');
  fs.mkdirSync(cfgDir, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });
  const cfgPath = path.join(cfgDir, 'config.json');
  fs.writeFileSync(cfgPath, JSON.stringify({ audio: { enabled: true, volume: 0, cooldownSeconds: 5 } }));

  const bridge1 = new MonitorBridge({ stateDir, configPath: cfgPath });
  const bridge2 = new MonitorBridge({ stateDir, configPath: cfgPath });

  const states = [];
  bridge1.on('state', (s) => states.push(s));

  const externalHostPromise = new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout aguardando exit 24 do segundo host')), 4000);
    bridge2.once('external-host', (info) => {
      clearTimeout(t);
      resolve(info);
    });
  });

  const waitForState = (pred, timeoutMs = 4000) =>
    new Promise((resolve, reject) => {
      const hit = states.find(pred);
      if (hit) return resolve(hit);
      const timer = setTimeout(() => reject(new Error('timeout aguardando estado do monitor')), timeoutMs);
      const handler = (s) => {
        if (pred(s)) {
          clearTimeout(timer);
          bridge1.off('state', handler);
          resolve(s);
        }
      };
      bridge1.on('state', handler);
    });

  try {
    bridge1.start();
    await waitForState((s) => s.state === 'inativa');

    // Segundo host deve ser recusado (exit 24) sem quebrar o primeiro
    bridge2.start();
    const extInfo = await externalHostPromise;
    assert.equal(extInfo.code, 24);
    assert.equal(fs.existsSync(path.join(stateDir, 'call-monitor.sock')), true);

    // Ativa chamada -> lock criado
    assert.equal(bridge1.sendEvent({ type: 'call_active', sessionId: 'emb-1', tabId: 1, pageScope: '/dots', conversationKey: '/dots' }), true);
    await waitForState((s) => s.state === 'ativa');
    assert.equal(fs.existsSync(path.join(stateDir, 'active-call.lock')), true);

    // Queda -> alerta persistente
    bridge1.sendEvent({ type: 'network_lost', sessionId: 'emb-1', tabId: 1, pageScope: '/dots', conversationKey: '/dots' });
    const dropSnap = await waitForState((s) => s.state === 'desconectada');
    assert.equal(dropSnap.alertBanner.acknowledged, false);

    // ACK real via Unix socket
    const ackRes = await bridge1.sendCommand('acknowledge');
    assert.equal(ackRes.ok, true);
    assert.equal(ackRes.snapshot.alertBanner.acknowledged, true);

    // Reopen não reseta estado para inativa
    const reopenRes = await bridge1.sendCommand('reopen');
    assert.equal(reopenRes.ok, true);
    assert.equal(reopenRes.snapshot.state, 'desconectada');
  } finally {
    await bridge2.stop();
    await bridge1.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
