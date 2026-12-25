'use strict';

/**
 * DOTKtop — Política pura de navegação, autenticação oficial, permissões
 * e configuração do shell autônomo incorporado (Implementação 05).
 *
 * Sem efeitos colaterais de Electron para permitir testes unitários diretos.
 */

const fs = require('fs');
const path = require('path');

const DEFAULT_OFFICIAL_URL = 'https://chatgpt.com/dots';

const OFFICIAL_AUTH_HOSTS = new Set([
  'auth.openai.com',
  'auth0.openai.com',
  'platform.openai.com',
  'accounts.google.com',
  'login.microsoftonline.com',
  'login.live.com',
  'appleid.apple.com',
  'challenges.cloudflare.com',
]);

const ALLOWED_MIC_DECISIONS = new Set(['prompt', 'allow', 'deny']);
const ALLOWED_SURFACE_MODES = new Set(['auto', 'embedded', 'webkit', 'chrome-compat']);

function isOfficialChatgptHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return h === 'chatgpt.com' || h.endsWith('.chatgpt.com');
}

function validateOfficialUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || ''));
  } catch {
    return { ok: false, reason: 'invalid_url' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, reason: 'https_required' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'credentials_forbidden' };
  }
  if (!isOfficialChatgptHost(parsed.hostname)) {
    return { ok: false, reason: 'untrusted_host' };
  }
  return { ok: true, url: parsed.toString(), origin: parsed.origin, pathname: parsed.pathname };
}

/**
 * Decide como tratar uma navegação/popup originado na superfície oficial.
 * - allow_in_app: permanece na mesma WebContentsView principal
 * - auth_popup: abre modal controlado compartilhando a partição isolada oficial
 * - open_external: abre no navegador padrão do sistema (links externos)
 * - block: rejeita protocolos inseguros ou credenciais embutidas
 */
function classifyNavigation(rawUrl, options = {}) {
  const openExternal = options.openExternalLinksInDefaultBrowser !== false;
  let parsed;
  try {
    parsed = new URL(String(rawUrl || ''));
  } catch {
    return { action: 'block', reason: 'invalid_url' };
  }
  if (parsed.protocol === 'about:' && parsed.href === 'about:blank') {
    return { action: 'auth_popup', reason: 'blank_popup_placeholder', origin: 'about:blank' };
  }
  if (parsed.protocol !== 'https:') {
    if (parsed.protocol === 'http:' && openExternal) {
      return { action: 'open_external', reason: 'external_http', url: parsed.toString() };
    }
    return { action: 'block', reason: 'protocol_not_allowed' };
  }
  if (parsed.username || parsed.password) {
    return { action: 'block', reason: 'credentials_forbidden' };
  }
  const host = parsed.hostname.toLowerCase();
  if (isOfficialChatgptHost(host)) {
    return { action: 'allow_in_app', reason: 'official_chatgpt', origin: parsed.origin, url: parsed.toString() };
  }
  if (OFFICIAL_AUTH_HOSTS.has(host)) {
    return { action: 'auth_popup', reason: 'official_auth_provider', origin: parsed.origin, url: parsed.toString() };
  }
  if (openExternal) {
    return { action: 'open_external', reason: 'external_link', origin: parsed.origin, url: parsed.toString() };
  }
  return { action: 'block', reason: 'external_blocked' };
}

function normalizeMicrophoneDecision(raw) {
  const val = String(raw || '').toLowerCase().trim();
  return ALLOWED_MIC_DECISIONS.has(val) ? val : 'prompt';
}

function normalizeSurfaceMode(raw) {
  const val = String(raw || '').toLowerCase().trim();
  return ALLOWED_SURFACE_MODES.has(val) ? val : 'auto';
}

/**
 * Política de privilégio mínimo para permissões da superfície incorporada.
 * Somente microfone (media com audio, sem video obrigatório) na origem https://chatgpt.com
 * é elegível — e exige decisão explícita do usuário (nunca concede silenciosamente).
 */
function evaluatePermissionRequest({ origin, permission, mediaTypes, storedDecision }) {
  let host = '';
  let protocol = '';
  try {
    const parsed = new URL(String(origin || ''));
    host = parsed.hostname.toLowerCase();
    protocol = parsed.protocol;
  } catch {
    return { decision: 'deny', reason: 'invalid_origin' };
  }

  if (protocol !== 'https:' || !isOfficialChatgptHost(host)) {
    return { decision: 'deny', reason: 'untrusted_origin' };
  }

  if (permission !== 'media') {
    return { decision: 'deny', reason: `permission_blocked:${String(permission || 'unknown')}` };
  }

  const types = Array.isArray(mediaTypes) ? mediaTypes.map((t) => String(t).toLowerCase()) : [];
  const wantsAudio = types.length === 0 || types.includes('audio');
  const wantsVideo = types.includes('video');

  if (wantsVideo && !wantsAudio) {
    return { decision: 'deny', reason: 'camera_not_enabled' };
  }
  if (!wantsAudio) {
    return { decision: 'deny', reason: 'non_audio_media_blocked' };
  }

  const userDecision = normalizeMicrophoneDecision(storedDecision);
  if (userDecision === 'allow') {
    return { decision: 'allow', reason: wantsVideo ? 'audio_only_user_approved' : 'user_approved_microphone', audioOnly: true };
  }
  if (userDecision === 'deny') {
    return { decision: 'deny', reason: 'user_denied_microphone' };
  }
  return { decision: 'prompt', reason: 'explicit_user_consent_required', audioOnly: true };
}

function validateProfileDirName(name) {
  const s = String(name || '').trim();
  if (!s || s === '.' || s === '..' || s.includes('/') || s.includes('\\') || s.includes('\0')) {
    return { ok: false, value: 'embedded-profile' };
  }
  return { ok: true, value: s };
}

function getDefaultConfig() {
  return {
    schemaVersion: 3,
    appVersion: '0.5.0',
    installedSha: '',
    officialUrl: DEFAULT_OFFICIAL_URL,
    surfaceMode: 'auto',
    embeddedProfileDir: 'embedded-profile',
    browserEngine: 'google-chrome',
    profileDirectory: 'Default',
    autostart: false,
    showTrayIcon: true,
    showFloatingHud: true,
    alwaysOnTopRequested: false,
    globalShortcut: 'Super+Alt+D',
    openExternalLinksInDefaultBrowser: true,
    permissions: {
      microphone: 'prompt',
    },
    geometry: {
      collapsedX: 96,
      collapsedY: 28,
      chatWidth: 420,
      chatHeight: 600,
      monitorIndex: 0,
      scaleFactor: 1,
    },
    audio: {
      enabled: true,
      volume: 40,
      cooldownSeconds: 12,
      distinctReconnectTone: true,
      bringToFrontOnDisconnect: true,
      preferredInputDevice: 'default',
      preferredOutputDevice: 'default',
    },
    recovery: {
      enabled: false,
      maxAttempts: 3,
      backoffSeconds: [3, 10, 30],
    },
    updater: {
      repoUrl: 'https://github.com/pinguelanarosca/DOTKtop.git',
      branch: 'main',
      autoCheck: false,
      checkIntervalHours: 6,
      autoInstall: false,
    },
  };
}

function mergeConfig(base, loaded) {
  const out = { ...base };
  if (!loaded || typeof loaded !== 'object') return out;
  for (const [k, v] of Object.entries(loaded)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])) {
      out[k] = { ...base[k], ...v };
    } else {
      out[k] = v;
    }
  }
  out.surfaceMode = normalizeSurfaceMode(out.surfaceMode);
  out.permissions = {
    ...(base.permissions || {}),
    ...(out.permissions || {}),
    microphone: normalizeMicrophoneDecision(out.permissions && out.permissions.microphone),
  };
  const checkedUrl = validateOfficialUrl(out.officialUrl);
  if (!checkedUrl.ok) {
    out.officialUrl = DEFAULT_OFFICIAL_URL;
  }
  out.embeddedProfileDir = validateProfileDirName(out.embeddedProfileDir).value;
  return out;
}

function loadConfigSafe(configPath) {
  const base = getDefaultConfig();
  if (!configPath || !fs.existsSync(configPath)) return base;
  try {
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
    return mergeConfig(base, raw);
  } catch {
    return base;
  }
}

function saveConfigPatch(configPath, patch) {
  const current = loadConfigSafe(configPath);
  const next = mergeConfig(current, patch);
  next.schemaVersion = Math.max(3, Number(next.schemaVersion) || 3);
  const dir = path.dirname(configPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(dir, `.config.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(tmpPath, JSON.stringify(next, null, 2) + '\n', { encoding: 'utf-8', mode: 0o600 });
  fs.renameSync(tmpPath, configPath);
  return next;
}

module.exports = {
  DEFAULT_OFFICIAL_URL,
  OFFICIAL_AUTH_HOSTS,
  ALLOWED_MIC_DECISIONS,
  ALLOWED_SURFACE_MODES,
  isOfficialChatgptHost,
  validateOfficialUrl,
  classifyNavigation,
  normalizeMicrophoneDecision,
  normalizeSurfaceMode,
  evaluatePermissionRequest,
  validateProfileDirName,
  getDefaultConfig,
  mergeConfig,
  loadConfigSafe,
  saveConfigPatch,
};
