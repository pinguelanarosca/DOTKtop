'use strict';

/**
 * DOTKtop — Aplicativo autônomo com superfície oficial incorporada
 * (Electron BrowserWindow + WebContentsView, Ubuntu GNOME/Wayland).
 *
 * Princípios:
 * - Exclusivamente https://chatgpt.com/dots (sem iframe, sem chatbot substituto,
 *   sem cópia de cookies/tokens do Chrome ou Codex Ponte Dot).
 * - Partição isolada persist:dotktop-official em XDG_DATA_HOME/dotktop/embedded-profile.
 * - Permissões de microfone explícitas e revogáveis pelo usuário (nunca auto-concedidas).
 * - Sensor read-only embarcado via preload-observer.js (sem exigir extensão Chrome).
 * - Monitor v0.4.0 preservado com mutex único, alertas, recovery opcional e updater.
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const policy = require('./policy');
const { MonitorBridge } = require('./monitor-bridge');

const SHELL_DIR = __dirname;
const NATIVE_DIR = path.resolve(SHELL_DIR, '..');
const AVATAR_PATH = path.join(NATIVE_DIR, 'assets', 'dotktop-avatar.png');
const ICON_PATH = path.join(NATIVE_DIR, 'assets', 'dotktop-icon.png');
const HUD_HTML = path.join(SHELL_DIR, 'ui', 'hud.html');
const HUD_PRELOAD = path.join(SHELL_DIR, 'preload-hud.js');
const OBSERVER_PRELOAD = path.join(SHELL_DIR, 'preload-observer.js');
const UPDATER_SH = path.join(NATIVE_DIR, 'dotktop-updater.sh');
const AUDIO_PY = path.join(NATIVE_DIR, 'dotktop-audio.py');

const HEADER_CHROME_HEIGHT = 104; // altura fixa do cabeçalho + barra de modos

function getDeclaredElectronVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(SHELL_DIR, 'package.json'), 'utf-8'));
    return String((pkg.devDependencies && pkg.devDependencies.electron) || '');
  } catch {
    return '';
  }
}

function runSelfCheck() {
  const pkgPath = path.join(SHELL_DIR, 'package.json');
  const lockPath = path.join(SHELL_DIR, 'package-lock.json');
  const required = [pkgPath, lockPath, HUD_HTML, HUD_PRELOAD, OBSERVER_PRELOAD, UPDATER_SH, AUDIO_PY];
  for (const p of required) {
    if (!fs.existsSync(p)) {
      console.error(`DOTKtop embedded-shell self-check FAIL: ausente ${p}`);
      process.exit(1);
    }
  }
  const declared = getDeclaredElectronVersion();
  if (!/^\d+\.\d+\.\d+$/.test(declared)) {
    console.error(`DOTKtop embedded-shell self-check FAIL: versão do Electron não está fixada (${declared})`);
    process.exit(1);
  }
  const okUrl = policy.validateOfficialUrl(policy.DEFAULT_OFFICIAL_URL);
  if (!okUrl.ok) {
    console.error('DOTKtop embedded-shell self-check FAIL: URL oficial inválida');
    process.exit(1);
  }
  const deniedCam = policy.evaluatePermissionRequest({
    origin: 'https://chatgpt.com',
    permission: 'media',
    mediaTypes: ['video'],
    storedDecision: 'allow',
  });
  if (deniedCam.decision !== 'deny') {
    console.error('DOTKtop embedded-shell self-check FAIL: câmera não foi bloqueada');
    process.exit(1);
  }
  // Electron 45+: display-capture é permission separada de media e deve permanecer negada por padrão
  const deniedDisplay = policy.evaluatePermissionRequest({
    origin: 'https://chatgpt.com',
    permission: 'display-capture',
    mediaTypes: [],
    storedDecision: 'allow',
  });
  if (deniedDisplay.decision !== 'deny') {
    console.error('DOTKtop embedded-shell self-check FAIL: display-capture não foi bloqueado');
    process.exit(1);
  }
  console.log(`DOTKtop embedded-shell self-check: OK (electron=${declared})`);
  process.exit(0);
}

if (process.argv.includes('--runtime-info')) {
  const info = {
    appVersion: configVersionSafe(),
    declaredElectron: getDeclaredElectronVersion(),
    effectiveElectron: (process.versions && process.versions.electron) || null,
    nodeVersion: process.versions.node,
    waylandNativeDefault: true,
    security: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      tlsValidation: true,
    },
  };
  console.log(JSON.stringify(info, null, 2));
  process.exit(0);
}

function configVersionSafe() {
  try {
    return String(JSON.parse(fs.readFileSync(path.join(SHELL_DIR, 'package.json'), 'utf-8')).version || '0.5.0');
  } catch {
    return '0.5.0';
  }
}

if (process.argv.includes('--self-check')) {
  runSelfCheck();
}

const { app, BrowserWindow, WebContentsView, globalShortcut, ipcMain, session, shell } = require('electron');

const XDG_CONFIG = process.env.XDG_CONFIG_HOME || path.join(app.getPath('home'), '.config');
const XDG_DATA = process.env.XDG_DATA_HOME || path.join(app.getPath('home'), '.local', 'share');
const XDG_STATE = process.env.XDG_STATE_HOME || path.join(app.getPath('home'), '.local', 'state');

const CONFIG_PATH = path.join(XDG_CONFIG, 'dotktop', 'config.json');
const STATE_DIR = path.join(XDG_STATE, 'dotktop');
const PID_FILE = path.join(STATE_DIR, 'dotktop-embedded.pid');

let config = policy.loadConfigSafe(CONFIG_PATH);

// Perfil totalmente isolado do Chrome/Chromium/Codex Ponte Dot
const profileDirName = policy.validateProfileDirName(config.embeddedProfileDir).value;
const isolatedUserData = path.join(XDG_DATA, 'dotktop', profileDirName);
fs.mkdirSync(isolatedUserData, { recursive: true });
fs.mkdirSync(STATE_DIR, { recursive: true });
app.setPath('userData', isolatedUserData);

// Electron 45+ usa Wayland nativo por padrão sob XDG_SESSION_TYPE=wayland.
// ELECTRON_OZONE_PLATFORM_HINT foi removido no Electron 45; override explícito
// apenas se o usuário definir DOTKTOP_OZONE_PLATFORM=x11|wayland.
const explicitOzone = String(process.env.DOTKTOP_OZONE_PLATFORM || '').toLowerCase();
if (explicitOzone === 'x11' || explicitOzone === 'wayland') {
  app.commandLine.appendSwitch('ozone-platform', explicitOzone);
}
if (process.env.XDG_SESSION_TYPE === 'wayland') {
  app.commandLine.appendSwitch('enable-features', 'WebRTCPipeWireCapturer');
}
app.commandLine.appendSwitch('disable-features', 'AutofillServerCommunication');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
  process.exit(0);
}

let mainWindow = null;
let dotView = null;
let authWindow = null;
let monitorBridge = null;
let currentMode = 'chat'; // recolhido | chat | chamada | ajustes
let lastSnapshot = null;
let pendingPermissionWaiters = new Map();
let nextPermissionId = 1;
let sessionMicAllowOnce = false;

function writePidFile() {
  try {
    fs.writeFileSync(PID_FILE, String(process.pid), 'utf-8');
  } catch {
    // melhor esforço
  }
}

function cleanupPidFile() {
  try {
    if (fs.existsSync(PID_FILE) && fs.readFileSync(PID_FILE, 'utf-8').trim() === String(process.pid)) {
      fs.unlinkSync(PID_FILE);
    }
  } catch {
    // melhor esforço
  }
}

function sendToHud(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function layoutDotView() {
  if (!mainWindow || mainWindow.isDestroyed() || !dotView) return;
  if (currentMode === 'chat' && pendingPermissionWaiters.size === 0) {
    const [w, h] = mainWindow.getContentSize();
    const top = HEADER_CHROME_HEIGHT;
    const height = Math.max(0, h - top);
    dotView.setVisible(true);
    dotView.setBounds({ x: 0, y: top, width: w, height });
  } else {
    dotView.setVisible(false);
    dotView.setBounds({ x: 0, y: 0, width: 0, height: 0 });
  }
}

function setMode(nextMode) {
  const valid = new Set(['recolhido', 'chat', 'chamada', 'ajustes']);
  currentMode = valid.has(nextMode) ? nextMode : 'chat';
  if (mainWindow && !mainWindow.isDestroyed()) {
    const [w] = mainWindow.getContentSize();
    if (currentMode === 'recolhido') {
      mainWindow.setContentSize(Math.min(w, 420), 178);
    } else if (currentMode === 'chat') {
      const targetW = Math.max(420, Number(config.geometry.chatWidth) || 460);
      const targetH = Math.max(600, Number(config.geometry.chatHeight) || 680);
      mainWindow.setContentSize(targetW, targetH);
    } else {
      mainWindow.setContentSize(Math.max(420, Math.min(w, 480)), 620);
    }
  }
  layoutDotView();
  sendToHud('dotktop:shell-status', buildShellStatus());
  return { ok: true, mode: currentMode };
}

function buildShellStatus() {
  return {
    mode: currentMode,
    appVersion: config.appVersion,
    installedSha: config.installedSha || '',
    officialUrl: config.officialUrl,
    surface: 'embedded-electron',
    declaredElectron: getDeclaredElectronVersion(),
    effectiveElectron: (process.versions && process.versions.electron) || null,
    microphoneDecision: config.permissions.microphone,
    sessionMicAllowOnce,
    externalHostActive: Boolean(monitorBridge && monitorBridge.externalHostActive),
    monitorConnected: Boolean(monitorBridge && monitorBridge.ownsHost),
    isolatedProfilePath: isolatedUserData,
    audioVolume: config.audio.volume,
    audioEnabled: config.audio.enabled,
    globalShortcut: config.globalShortcut,
  };
}

function openAuthPopup(targetUrl, officialSession) {
  if (authWindow && !authWindow.isDestroyed()) {
    authWindow.loadURL(targetUrl).catch(() => {});
    authWindow.focus();
    return;
  }
  authWindow = new BrowserWindow({
    parent: mainWindow || undefined,
    modal: true,
    width: 480,
    height: 680,
    title: 'Autenticação oficial — DOTKtop',
    backgroundColor: '#0B0E14',
    autoHideMenuBar: true,
    icon: fs.existsSync(ICON_PATH) ? ICON_PATH : undefined,
    webPreferences: {
      session: officialSession,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });

  authWindow.webContents.setWindowOpenHandler(({ url }) => {
    const decision = policy.classifyNavigation(url, config);
    if (decision.action === 'allow_in_app' || decision.action === 'auth_popup') {
      if (decision.url && decision.url !== 'about:blank') {
        authWindow.loadURL(decision.url).catch(() => {});
      }
      return { action: 'deny' };
    }
    if (decision.action === 'open_external' && decision.url) {
      shell.openExternal(decision.url).catch(() => {});
    }
    return { action: 'deny' };
  });

  authWindow.webContents.on('will-navigate', (evt, navUrl) => {
    const decision = policy.classifyNavigation(navUrl, config);
    if (decision.action === 'allow_in_app') {
      evt.preventDefault();
      if (dotView && decision.url) {
        dotView.webContents.loadURL(decision.url).catch(() => {});
      }
      if (authWindow && !authWindow.isDestroyed()) authWindow.close();
      return;
    }
    if (decision.action !== 'auth_popup') {
      evt.preventDefault();
      if (decision.action === 'open_external' && decision.url) {
        shell.openExternal(decision.url).catch(() => {});
      }
    }
  });

  authWindow.on('closed', () => {
    authWindow = null;
  });

  if (targetUrl && targetUrl !== 'about:blank') {
    authWindow.loadURL(targetUrl).catch(() => {});
  }
}

function configurePermissions(officialSession) {
  officialSession.setPermissionCheckHandler((_wc, permission, requestingOrigin, details) => {
    const effectiveDecision = sessionMicAllowOnce ? 'allow' : config.permissions.microphone;
    const res = policy.evaluatePermissionRequest({
      origin: requestingOrigin,
      permission,
      mediaTypes: details && details.mediaType ? [details.mediaType] : ['audio'],
      storedDecision: effectiveDecision,
    });
    return res.decision === 'allow';
  });

  officialSession.setPermissionRequestHandler((_wc, permission, callback, details) => {
    const origin = (details && details.requestingUrl) || '';
    const mediaTypes = (details && details.mediaTypes) || [];
    const effectiveDecision = sessionMicAllowOnce ? 'allow' : config.permissions.microphone;
    const res = policy.evaluatePermissionRequest({
      origin,
      permission,
      mediaTypes,
      storedDecision: effectiveDecision,
    });

    if (res.decision === 'allow') {
      callback(true);
      return;
    }
    if (res.decision === 'deny') {
      callback(false);
      return;
    }

    // Decisão explícita pelo usuário via banner nativo no HUD DOTKtop
    const reqId = `mic-${nextPermissionId++}`;
    const timer = setTimeout(() => {
      if (pendingPermissionWaiters.has(reqId)) {
        pendingPermissionWaiters.delete(reqId);
        layoutDotView();
        callback(false);
      }
    }, 60000);
    pendingPermissionWaiters.set(reqId, { callback, timer });
    layoutDotView();
    sendToHud('dotktop:permission-prompt', {
      id: reqId,
      origin,
      permission: 'microphone',
      audioOnly: true,
    });
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.show();
  });
}

function createMainWindow() {
  const officialSession = session.fromPartition('persist:dotktop-official');
  configurePermissions(officialSession);

  mainWindow = new BrowserWindow({
    width: Math.max(420, Number(config.geometry.chatWidth) || 460),
    height: Math.max(600, Number(config.geometry.chatHeight) || 680),
    minWidth: 380,
    minHeight: 170,
    title: 'DOTKtop',
    backgroundColor: '#090B10',
    autoHideMenuBar: true,
    icon: fs.existsSync(ICON_PATH) ? ICON_PATH : undefined,
    webPreferences: {
      preload: HUD_PRELOAD,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
    },
  });

  mainWindow.loadFile(HUD_HTML);

  dotView = new WebContentsView({
    webPreferences: {
      session: officialSession,
      preload: OBSERVER_PRELOAD,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });

  dotView.webContents.setWindowOpenHandler(({ url }) => {
    const decision = policy.classifyNavigation(url, config);
    if (decision.action === 'allow_in_app') {
      if (decision.url) dotView.webContents.loadURL(decision.url).catch(() => {});
      return { action: 'deny' };
    }
    if (decision.action === 'auth_popup') {
      openAuthPopup(decision.url || url, officialSession);
      return { action: 'deny' };
    }
    if (decision.action === 'open_external' && decision.url) {
      shell.openExternal(decision.url).catch(() => {});
    }
    return { action: 'deny' };
  });

  dotView.webContents.on('will-navigate', (evt, navUrl) => {
    const decision = policy.classifyNavigation(navUrl, config);
    if (decision.action === 'allow_in_app') return;
    evt.preventDefault();
    if (decision.action === 'auth_popup') {
      openAuthPopup(decision.url || navUrl, officialSession);
    } else if (decision.action === 'open_external' && decision.url) {
      shell.openExternal(decision.url).catch(() => {});
    }
  });

  mainWindow.contentView.addChildView(dotView);
  layoutDotView();

  const targetUrl = policy.validateOfficialUrl(config.officialUrl).ok
    ? config.officialUrl
    : policy.DEFAULT_OFFICIAL_URL;
  dotView.webContents.loadURL(targetUrl).catch(() => {});

  mainWindow.on('resize', layoutDotView);
  mainWindow.on('closed', () => {
    mainWindow = null;
    dotView = null;
  });
}

function wireIpc() {
  ipcMain.handle('dotktop:get-bootstrap', () => ({
    status: buildShellStatus(),
    snapshot: lastSnapshot,
    avatarUrl: fs.existsSync(AVATAR_PATH) ? `file://${AVATAR_PATH}` : null,
  }));

  ipcMain.handle('dotktop:set-mode', (_evt, mode) => setMode(mode));

  ipcMain.handle('dotktop:monitor-command', async (_evt, cmd) => {
    if (!monitorBridge) return { ok: false, snapshot: null };
    const res = await monitorBridge.sendCommand(cmd);
    if (cmd === 'reopen' && dotView && !dotView.webContents.isDestroyed()) {
      setMode('chat');
      dotView.webContents.focus();
    }
    return res;
  });

  ipcMain.handle('dotktop:set-mic-decision', (_evt, decision) => {
    const clean = policy.normalizeMicrophoneDecision(decision);
    sessionMicAllowOnce = false;
    config = policy.saveConfigPatch(CONFIG_PATH, { permissions: { microphone: clean } });
    sendToHud('dotktop:shell-status', buildShellStatus());
    return { ok: true, decision: clean };
  });

  ipcMain.handle('dotktop:permission-response', (_evt, payload) => {
    const { id, choice } = payload || {};
    const waiter = pendingPermissionWaiters.get(id);
    if (!waiter) return { ok: false };
    clearTimeout(waiter.timer);
    pendingPermissionWaiters.delete(id);
    if (choice === 'allow_always') {
      sessionMicAllowOnce = false;
      config = policy.saveConfigPatch(CONFIG_PATH, { permissions: { microphone: 'allow' } });
      waiter.callback(true);
    } else if (choice === 'allow_once') {
      sessionMicAllowOnce = true;
      waiter.callback(true);
    } else {
      sessionMicAllowOnce = false;
      config = policy.saveConfigPatch(CONFIG_PATH, { permissions: { microphone: 'deny' } });
      waiter.callback(false);
    }
    layoutDotView();
    sendToHud('dotktop:shell-status', buildShellStatus());
    return { ok: true };
  });

  ipcMain.handle('dotktop:reload-official', () => {
    if (dotView && !dotView.webContents.isDestroyed()) {
      dotView.webContents.reload();
      return { ok: true };
    }
    return { ok: false };
  });

  ipcMain.handle('dotktop:open-external-official', () => {
    const checked = policy.validateOfficialUrl(config.officialUrl);
    if (checked.ok) {
      shell.openExternal(checked.url).catch(() => {});
      return { ok: true };
    }
    return { ok: false };
  });

  ipcMain.handle('dotktop:test-audio', (_evt, kind) => {
    const allowed = kind === 'reconnected' ? 'reconnected' : 'disconnected';
    if (fs.existsSync(AUDIO_PY)) {
      spawn('python3', [AUDIO_PY, allowed, String(config.audio.volume || 40)], {
        detached: true,
        stdio: 'ignore',
      }).unref();
      return { ok: true };
    }
    return { ok: false };
  });

  ipcMain.handle('dotktop:run-updater', (_evt, flag) => {
    const allowed = new Set(['--check', '--update', '--rollback']);
    if (!allowed.has(flag) || !fs.existsSync(UPDATER_SH)) {
      return { exitCode: 1, output: 'Comando ou script do atualizador inválido.' };
    }
    return new Promise((resolve) => {
      const child = spawn('bash', [UPDATER_SH, flag], { env: process.env });
      let out = '';
      child.stdout.on('data', (c) => { out += c.toString('utf-8'); });
      child.stderr.on('data', (c) => { out += c.toString('utf-8'); });
      child.on('close', (code) => {
        resolve({ exitCode: code ?? 1, output: out });
      });
    });
  });

  // Eventos vindos do preload-observer.js dentro da WebContentsView oficial
  ipcMain.on('dotktop:observer-event', (_evt, msg) => {
    if (!monitorBridge || !msg || typeof msg !== 'object') return;
    monitorBridge.sendEvent({
      ...msg,
      tabId: 1,
      source: msg.source || 'embedded_observer',
    });
  });
}

function startMonitorBridge() {
  monitorBridge = new MonitorBridge({
    stateDir: STATE_DIR,
    configPath: CONFIG_PATH,
  });

  monitorBridge.on('state', (snap) => {
    if (!snap || typeof snap !== 'object') return;
    if (lastSnapshot && typeof snap.seq === 'number' && typeof lastSnapshot.seq === 'number' && snap.seq < lastSnapshot.seq) {
      return;
    }
    lastSnapshot = snap;
    sendToHud('dotktop:state', snap);

    if (
      snap.state === 'desconectada' &&
      snap.alertBanner &&
      !snap.alertBanner.acknowledged &&
      config.audio.bringToFrontOnDisconnect &&
      snap.requestForeground !== false
    ) {
      setMode('chamada');
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
      }
    }
  });

  monitorBridge.on('command', (cmd) => {
    if (dotView && !dotView.webContents.isDestroyed()) {
      dotView.webContents.send('dotktop:observer-command', cmd);
    }
  });

  monitorBridge.on('external-host', () => {
    sendToHud('dotktop:shell-status', buildShellStatus());
  });

  monitorBridge.start();
}

app.on('second-instance', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});

app.whenReady().then(() => {
  writePidFile();
  wireIpc();
  startMonitorBridge();
  createMainWindow();

  const accel = String(config.globalShortcut || 'Super+Alt+D').replace(/Super/g, 'Super');
  try {
    globalShortcut.register(accel, () => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      if (currentMode === 'recolhido') {
        setMode('chat');
      } else {
        setMode('recolhido');
      }
    });
  } catch {
    // Atalhos globais podem exigir extensão do compositor sob Wayland
  }
});

app.on('before-quit', async (evt) => {
  globalShortcut.unregisterAll();
  cleanupPidFile();
  if (monitorBridge) {
    const bridge = monitorBridge;
    monitorBridge = null;
    evt.preventDefault();
    await bridge.stop();
    app.quit();
  }
});

app.on('window-all-closed', () => {
  app.quit();
});
