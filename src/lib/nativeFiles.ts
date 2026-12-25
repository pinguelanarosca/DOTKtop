import configExampleRaw from '../../native/config.example.json?raw';
import dotktopShRaw from '../../native/dotktop.sh?raw';
import legacyShimRaw from '../../native/dot-desktop.sh?raw';
import updaterShRaw from '../../native/dotktop-updater.sh?raw';
import installShRaw from '../../native/install.sh?raw';
import uninstallShRaw from '../../native/uninstall.sh?raw';
import hudPyRaw from '../../native/dotktop-hud.py?raw';
import callMonitorPyRaw from '../../native/dotktop-call-monitor.py?raw';
import callMonitorHostShRaw from '../../native/dotktop-call-monitor-host.sh?raw';
import registerNativeHostShRaw from '../../native/register-native-host.sh?raw';
import audioPyRaw from '../../native/dotktop-audio.py?raw';
import hotkeyShRaw from '../../native/dot-desktop-gnome-hotkey.sh?raw';
import extManifestRaw from '../../native/browser-extension/manifest.json?raw';
import extBgRaw from '../../native/browser-extension/background.js?raw';
import extContentRaw from '../../native/browser-extension/content.js?raw';
import extReadmeRaw from '../../native/browser-extension/README.md?raw';
import readmeUbuntuRaw from '../../native/README-UBUNTU.md?raw';

export interface NativeFileEntry {
  id: string;
  filename: string;
  path: string;
  role: string;
  language: 'bash' | 'python' | 'json' | 'javascript' | 'markdown';
  content: string;
}

export const NATIVE_FILES: NativeFileEntry[] = [
  {
    id: 'hud',
    filename: 'dotktop-hud.py',
    path: 'native/dotktop-hud.py',
    role: 'HUD nativo GTK 4 conectado ao monitor real via socket Unix e call-state.json',
    language: 'python',
    content: hudPyRaw,
  },
  {
    id: 'launcher',
    filename: 'dotktop.sh',
    path: 'native/dotktop.sh',
    role: 'Lançador com readlink -f (fix symlink), validação HTTPS e modo HUD',
    language: 'bash',
    content: dotktopShRaw,
  },
  {
    id: 'call-monitor',
    filename: 'dotktop-call-monitor.py',
    path: 'native/dotktop-call-monitor.py',
    role: 'Monitor real de 7 estados + Native Messaging + active-call.lock + socket IPC',
    language: 'python',
    content: callMonitorPyRaw,
  },
  {
    id: 'call-monitor-host',
    filename: 'dotktop-call-monitor-host.sh',
    path: 'native/dotktop-call-monitor-host.sh',
    role: 'Wrapper executável Native Messaging (org.dotktop.call_monitor)',
    language: 'bash',
    content: callMonitorHostShRaw,
  },
  {
    id: 'register-native-host',
    filename: 'register-native-host.sh',
    path: 'native/register-native-host.sh',
    role: 'Registro opt-in, reversível e no escopo do usuário do host Native Messaging',
    language: 'bash',
    content: registerNativeHostShRaw,
  },
  {
    id: 'updater',
    filename: 'dotktop-updater.sh',
    path: 'native/dotktop-updater.sh',
    role: 'Atualizador Git atômico com mutex, recuperação de lock órfão e rollback',
    language: 'bash',
    content: updaterShRaw,
  },
  {
    id: 'install',
    filename: 'install.sh',
    path: 'native/install.sh',
    role: 'Instalador DOTKtop sem sudo com --with-extension-host opt-in',
    language: 'bash',
    content: installShRaw,
  },
  {
    id: 'uninstall',
    filename: 'uninstall.sh',
    path: 'native/uninstall.sh',
    role: 'Desinstalador restrito aos arquivos e manifests DOTKtop',
    language: 'bash',
    content: uninstallShRaw,
  },
  {
    id: 'audio',
    filename: 'dotktop-audio.py',
    path: 'native/dotktop-audio.py',
    role: 'Emissor local com 3 tons distintos (queda, reconexão, incerteza)',
    language: 'python',
    content: audioPyRaw,
  },
  {
    id: 'ext-manifest',
    filename: 'manifest.json',
    path: 'native/browser-extension/manifest.json',
    role: 'Extensão MV3 read-only com ID fixo (apenas chatgpt.com + nativeMessaging)',
    language: 'json',
    content: extManifestRaw,
  },
  {
    id: 'ext-content',
    filename: 'content.js',
    path: 'native/browser-extension/content.js',
    role: 'Observador read-only de sinais visíveis da chamada (sem ler mensagens)',
    language: 'javascript',
    content: extContentRaw,
  },
  {
    id: 'ext-bg',
    filename: 'background.js',
    path: 'native/browser-extension/background.js',
    role: 'Ponte Chrome Native Messaging com isolamento por tabId + sessionId',
    language: 'javascript',
    content: extBgRaw,
  },
  {
    id: 'ext-readme',
    filename: 'README.md',
    path: 'native/browser-extension/README.md',
    role: 'Guia de carga manual MV3, autorização e verificação do host Native Messaging',
    language: 'markdown',
    content: extReadmeRaw,
  },
  {
    id: 'hotkey',
    filename: 'dot-desktop-gnome-hotkey.sh',
    path: 'native/dot-desktop-gnome-hotkey.sh',
    role: 'Atalho global GNOME opt-in sem sobrescrever existentes',
    language: 'bash',
    content: hotkeyShRaw,
  },
  {
    id: 'legacy-shim',
    filename: 'dot-desktop.sh',
    path: 'native/dot-desktop.sh',
    role: 'Compatibilidade legada encaminhando para dotktop.sh',
    language: 'bash',
    content: legacyShimRaw,
  },
  {
    id: 'config',
    filename: 'config.example.json',
    path: 'native/config.example.json',
    role: 'Modelo XDG DOTKtop sem credenciais',
    language: 'json',
    content: configExampleRaw,
  },
  {
    id: 'readme',
    filename: 'README-UBUNTU.md',
    path: 'native/README-UBUNTU.md',
    role: 'Guia de instalação, fluxo ponta a ponta, atualizador e limites Wayland',
    language: 'markdown',
    content: readmeUbuntuRaw,
  },
];
