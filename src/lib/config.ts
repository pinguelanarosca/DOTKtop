/**
 * Configuração local XDG do DOTKtop.
 * Nunca armazena credenciais, tokens, cookies, conteúdo de chat ou sessões.
 */

export type HudViewState = 'recolhido' | 'chat' | 'chamada' | 'ajustes';

export type BrowserEngine = 'google-chrome' | 'chromium' | 'brave-browser';

export interface HudGeometry {
  collapsedX: number;
  collapsedY: number;
  chatWidth: number;
  chatHeight: number;
  monitorIndex: number;
  scaleFactor: number;
}

export interface AudioAlertConfig {
  enabled: boolean;
  volume: number; // 0..100
  cooldownSeconds: number;
  distinctReconnectTone: boolean;
  bringToFrontOnDisconnect: boolean;
}

export interface UpdaterConfig {
  repoUrl: string; // inicialmente vazio (REPO_URL a definir)
  branch: string; // padrão 'main'
  autoCheck: boolean;
  checkIntervalHours: number;
  autoInstall: boolean; // opt-in explícito, padrão false
}

export interface DotDesktopConfig {
  schemaVersion: 1;
  appVersion: string;
  installedSha: string;
  officialUrl: string;
  browserEngine: BrowserEngine;
  profileDirectory: string;
  autostart: boolean;
  showTrayIcon: boolean;
  showFloatingHud: boolean;
  alwaysOnTopRequested: boolean;
  globalShortcut: string;
  openExternalLinksInDefaultBrowser: boolean;
  geometry: HudGeometry;
  audio: AudioAlertConfig;
  updater: UpdaterConfig;
}

export const DEFAULT_OFFICIAL_URL = 'https://chatgpt.com/dots';
export const DEFAULT_REPO_URL = 'https://github.com/pinguelanarosca/DOTKtop.git';
export const DEFAULT_CONFIG_PATH = '~/.config/dotktop/config.json';
export const LEGACY_CONFIG_PATH = '~/.config/dot-desktop/config.json';
export const DEFAULT_AUTOSTART_PATH = '~/.config/autostart/dotktop.desktop';
export const DEFAULT_INSTALL_DIR = '~/.local/share/dotktop';
export const DEFAULT_LOG_PATH = '~/.local/state/dotktop/updater.log';

export const MIN_CHAT_WIDTH = 340;
export const MAX_CHAT_WIDTH = 720;
export const MIN_CHAT_HEIGHT = 440;
export const MAX_CHAT_HEIGHT = 820;

export const INITIAL_CONFIG: DotDesktopConfig = {
  schemaVersion: 1,
  appVersion: '0.2.0',
  installedSha: '9be5a3128bd277138be3935110277e73acd5c83a',
  officialUrl: DEFAULT_OFFICIAL_URL,
  browserEngine: 'google-chrome',
  profileDirectory: 'Default',
  autostart: false,
  showTrayIcon: true,
  showFloatingHud: true,
  alwaysOnTopRequested: false,
  globalShortcut: 'Super+Alt+D',
  openExternalLinksInDefaultBrowser: true,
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
  },
  updater: {
    repoUrl: DEFAULT_REPO_URL,
    branch: 'main',
    autoCheck: false,
    checkIntervalHours: 6,
    autoInstall: false,
  },
};

/** Atalhos reservados comuns no Ubuntu GNOME que não devem ser sobrescritos. */
const RESERVED_GNOME_SHORTCUTS: Record<string, string> = {
  'super+l': 'Bloquear tela (GNOME)',
  'super+d': 'Mostrar área de trabalho (GNOME)',
  'super+a': 'Abrir grade de aplicativos (GNOME)',
  'super+s': 'Visão geral de atividades (GNOME)',
  'super+v': 'Calendário e notificações (GNOME)',
  'super+tab': 'Alternar janelas (GNOME)',
  'alt+tab': 'Alternar janelas (GNOME)',
  'alt+f4': 'Fechar janela ativa (GNOME)',
  'alt+f2': 'Executar comando (GNOME)',
  'ctrl+alt+t': 'Abrir terminal (Ubuntu)',
  'ctrl+alt+l': 'Bloquear tela (legado)',
  'ctrl+alt+delete': 'Sair da sessão (GNOME)',
};

const FORBIDDEN_CREDENTIAL_KEY_PATTERN =
  /^(token|accessToken|refreshToken|cookie|cookies|password|secret|apiKey|sessionId|authHeader|authorization)$/i;

export interface ValidationResult {
  ok: boolean;
  error?: string;
}

export function validateOfficialUrl(rawUrl: string): ValidationResult {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, error: 'Informe a URL oficial do Dot (ex.: https://chatgpt.com/dots).' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'URL inválida. Use um endereço HTTPS completo.' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Somente URLs HTTPS são permitidas para a integração oficial.' };
  }
  const hostname = parsed.hostname.toLowerCase();
  const isOfficialHost = hostname === 'chatgpt.com' || hostname.endsWith('.chatgpt.com');
  if (!isOfficialHost) {
    return {
      ok: false,
      error: 'A URL deve pertencer ao domínio oficial chatgpt.com (nenhum proxy ou domínio terceiro).',
    };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Não inclua credenciais na URL.' };
  }
  return { ok: true };
}

export function validateRepoUrl(rawUrl: string): ValidationResult {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: true }; // vazio é permitido: indica configuração pendente
  }
  if (trimmed.startsWith('file://') || trimmed.startsWith('/')) {
    return { ok: true }; // repositório local explícito para testes/homologação offline
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Endereço Git inválido. Use HTTPS ou file://.' };
  }
  if (parsed.protocol !== 'https:') {
    return {
      ok: false,
      error: 'Por segurança, o repositório remoto deve usar HTTPS (ou file:// para teste local).',
    };
  }
  if (parsed.username || parsed.password) {
    return {
      ok: false,
      error: 'Credenciais embutidas na URL não são permitidas no Dot Desktop.',
    };
  }
  return { ok: true };
}

export function validateBranchName(branch: string): ValidationResult {
  const trimmed = branch.trim();
  if (!trimmed) {
    return { ok: false, error: 'Informe uma branch válida (ex.: main).' };
  }
  if (trimmed.includes('..') || /[\s~^:?*[\\]/.test(trimmed) || trimmed.startsWith('-') || trimmed.endsWith('.lock')) {
    return { ok: false, error: 'Nome de branch inválido segundo as regras do Git.' };
  }
  return { ok: true };
}

export function validateProfileDirectory(profile: string): ValidationResult {
  const trimmed = profile.trim();
  if (!trimmed) {
    return { ok: false, error: 'Informe o nome do diretório do perfil (ex.: Default ou Profile 1).' };
  }
  if (trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('..')) {
    return { ok: false, error: 'Use apenas o nome da pasta do perfil, sem caminhos relativos.' };
  }
  return { ok: true };
}

export function normalizeShortcut(shortcut: string): string {
  return shortcut
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace('<super>', 'super+')
    .replace('<primary>', 'ctrl+')
    .replace('<control>', 'ctrl+')
    .replace('<ctrl>', 'ctrl+')
    .replace('<alt>', 'alt+')
    .replace('<shift>', 'shift+')
    .replace(/\++/g, '+');
}

export function checkShortcutConflict(shortcut: string): { hasConflict: boolean; conflictWith?: string; error?: string } {
  const normalized = normalizeShortcut(shortcut);
  if (!normalized || normalized.length < 3) {
    return { hasConflict: false, error: 'Defina uma combinação com modificador (ex.: Super+Alt+D).' };
  }
  const hasModifier =
    normalized.includes('super+') ||
    normalized.includes('ctrl+') ||
    normalized.includes('alt+');
  if (!hasModifier) {
    return { hasConflict: false, error: 'Use ao menos um modificador (Super, Ctrl ou Alt) para evitar conflitos ao digitar.' };
  }
  const conflict = RESERVED_GNOME_SHORTCUTS[normalized];
  if (conflict) {
    return { hasConflict: true, conflictWith: conflict };
  }
  return { hasConflict: false };
}

export function clampChatSize(width: number, height: number): { width: number; height: number } {
  return {
    width: Math.round(Math.min(MAX_CHAT_WIDTH, Math.max(MIN_CHAT_WIDTH, Number.isFinite(width) ? width : 420))),
    height: Math.round(Math.min(MAX_CHAT_HEIGHT, Math.max(MIN_CHAT_HEIGHT, Number.isFinite(height) ? height : 600))),
  };
}

export function clampHudPosition(
  x: number,
  y: number,
  stageWidth: number,
  stageHeight: number,
  bubbleSize = 56,
  margin = 12,
): { x: number; y: number } {
  const maxX = Math.max(margin, stageWidth - bubbleSize - margin);
  const maxY = Math.max(margin, stageHeight - bubbleSize - margin);
  return {
    x: Math.round(Math.min(maxX, Math.max(margin, Number.isFinite(x) ? x : margin))),
    y: Math.round(Math.min(maxY, Math.max(margin, Number.isFinite(y) ? y : margin))),
  };
}

export function clampVolume(volume: number): number {
  if (!Number.isFinite(volume)) return 35;
  return Math.round(Math.min(100, Math.max(0, volume)));
}

/**
 * Remove recursivamente quaisquer chaves sensíveis inesperadas antes de persistir ou exportar.
 */
export function sanitizeConfigForExport(input: unknown): DotDesktopConfig {
  const stripSecrets = (value: unknown): unknown => {
    if (Array.isArray(value)) {
      return value.map(stripSecrets);
    }
    if (value && typeof value === 'object') {
      const clean: Record<string, unknown> = {};
      for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
        if (FORBIDDEN_CREDENTIAL_KEY_PATTERN.test(key)) continue;
        clean[key] = stripSecrets(val);
      }
      return clean;
    }
    return value;
  };

  const stripped = stripSecrets(input) as Partial<DotDesktopConfig>;
  const clampedSize = clampChatSize(
    stripped.geometry?.chatWidth ?? INITIAL_CONFIG.geometry.chatWidth,
    stripped.geometry?.chatHeight ?? INITIAL_CONFIG.geometry.chatHeight,
  );

  return {
    schemaVersion: 1,
    appVersion: typeof stripped.appVersion === 'string' ? stripped.appVersion : INITIAL_CONFIG.appVersion,
    installedSha: typeof stripped.installedSha === 'string' ? stripped.installedSha : INITIAL_CONFIG.installedSha,
    officialUrl:
      typeof stripped.officialUrl === 'string' && validateOfficialUrl(stripped.officialUrl).ok
        ? stripped.officialUrl.trim()
        : DEFAULT_OFFICIAL_URL,
    browserEngine:
      stripped.browserEngine === 'chromium' || stripped.browserEngine === 'brave-browser'
        ? stripped.browserEngine
        : 'google-chrome',
    profileDirectory:
      typeof stripped.profileDirectory === 'string' && validateProfileDirectory(stripped.profileDirectory).ok
        ? stripped.profileDirectory.trim()
        : 'Default',
    autostart: Boolean(stripped.autostart),
    showTrayIcon: stripped.showTrayIcon ?? INITIAL_CONFIG.showTrayIcon,
    showFloatingHud: stripped.showFloatingHud ?? INITIAL_CONFIG.showFloatingHud,
    alwaysOnTopRequested: Boolean(stripped.alwaysOnTopRequested),
    globalShortcut:
      typeof stripped.globalShortcut === 'string' && stripped.globalShortcut.trim()
        ? stripped.globalShortcut.trim()
        : INITIAL_CONFIG.globalShortcut,
    openExternalLinksInDefaultBrowser:
      stripped.openExternalLinksInDefaultBrowser ?? INITIAL_CONFIG.openExternalLinksInDefaultBrowser,
    geometry: {
      collapsedX: Math.max(0, Math.round(stripped.geometry?.collapsedX ?? INITIAL_CONFIG.geometry.collapsedX)),
      collapsedY: Math.max(0, Math.round(stripped.geometry?.collapsedY ?? INITIAL_CONFIG.geometry.collapsedY)),
      chatWidth: clampedSize.width,
      chatHeight: clampedSize.height,
      monitorIndex: Math.max(0, Math.round(stripped.geometry?.monitorIndex ?? 0)),
      scaleFactor: Math.min(3, Math.max(1, Number(stripped.geometry?.scaleFactor ?? 1))),
    },
    audio: {
      enabled: stripped.audio?.enabled ?? INITIAL_CONFIG.audio.enabled,
      volume: clampVolume(stripped.audio?.volume ?? INITIAL_CONFIG.audio.volume),
      cooldownSeconds: Math.min(60, Math.max(3, Math.round(stripped.audio?.cooldownSeconds ?? 12))),
      distinctReconnectTone: stripped.audio?.distinctReconnectTone ?? true,
      bringToFrontOnDisconnect: stripped.audio?.bringToFrontOnDisconnect ?? true,
    },
    updater: {
      repoUrl:
        typeof stripped.updater?.repoUrl === 'string' && validateRepoUrl(stripped.updater.repoUrl).ok
          ? stripped.updater.repoUrl.trim()
          : '',
      branch:
        typeof stripped.updater?.branch === 'string' && validateBranchName(stripped.updater.branch).ok
          ? stripped.updater.branch.trim()
          : 'main',
      autoCheck: Boolean(stripped.updater?.autoCheck),
      checkIntervalHours: Math.min(72, Math.max(1, Math.round(stripped.updater?.checkIntervalHours ?? 6))),
      autoInstall: Boolean(stripped.updater?.autoInstall),
    },
  };
}

export function buildChromeAppCommand(config: DotDesktopConfig): string {
  const safeUrl = validateOfficialUrl(config.officialUrl).ok ? config.officialUrl.trim() : DEFAULT_OFFICIAL_URL;
  const safeProfile = validateProfileDirectory(config.profileDirectory).ok
    ? config.profileDirectory.trim()
    : 'Default';
  return [
    config.browserEngine,
    `--profile-directory="${safeProfile}"`,
    `--app="${safeUrl}"`,
    '--class=DOTKtop',
    `--window-size=${config.geometry.chatWidth},${config.geometry.chatHeight}`,
  ].join(' ');
}
