import configExampleRaw from '../../native/config.example.json?raw';
import dotktopShRaw from '../../native/dotktop.sh?raw';
import legacyShimRaw from '../../native/dot-desktop.sh?raw';
import updaterShRaw from '../../native/dotktop-updater.sh?raw';
import installShRaw from '../../native/install.sh?raw';
import uninstallShRaw from '../../native/uninstall.sh?raw';
import hudPyRaw from '../../native/dotktop-hud.py?raw';
import callMonitorPyRaw from '../../native/dotktop-call-monitor.py?raw';
import audioPyRaw from '../../native/dotktop-audio.py?raw';
import hotkeyShRaw from '../../native/dot-desktop-gnome-hotkey.sh?raw';
import extManifestRaw from '../../native/browser-extension/manifest.json?raw';
import extBgRaw from '../../native/browser-extension/background.js?raw';
import extContentRaw from '../../native/browser-extension/content.js?raw';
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
    role: 'HUD nativo estilizado GTK 4 + CSS grafite (4 estados + updater real)',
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
    role: 'Monitor real de 7 estados da chamada + Native Messaging + notify-send',
    language: 'python',
    content: callMonitorPyRaw,
  },
  {
    id: 'updater',
    filename: 'dotktop-updater.sh',
    path: 'native/dotktop-updater.sh',
    role: 'Atualizador Git atômico com mutex, health check e rollback consistente',
    language: 'bash',
    content: updaterShRaw,
  },
  {
    id: 'install',
    filename: 'install.sh',
    path: 'native/install.sh',
    role: 'Instalador DOTKtop sem sudo com ícone próprio e migração legada',
    language: 'bash',
    content: installShRaw,
  },
  {
    id: 'uninstall',
    filename: 'uninstall.sh',
    path: 'native/uninstall.sh',
    role: 'Desinstalador restrito aos arquivos DOTKtop',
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
    role: 'Extensão MV3 read-only opcional (apenas chatgpt.com + nativeMessaging)',
    language: 'json',
    content: extManifestRaw,
  },
  {
    id: 'ext-content',
    filename: 'content.js',
    path: 'native/browser-extension/content.js',
    role: 'Observador read-only de eventos visíveis da chamada (sem ler mensagens)',
    language: 'javascript',
    content: extContentRaw,
  },
  {
    id: 'ext-bg',
    filename: 'background.js',
    path: 'native/browser-extension/background.js',
    role: 'Ponte Chrome Native Messaging sem portas HTTP abertas',
    language: 'javascript',
    content: extBgRaw,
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
    role: 'Modelo XDG DOTKtop v0.2.0 sem credenciais',
    language: 'json',
    content: configExampleRaw,
  },
  {
    id: 'readme',
    filename: 'README-UBUNTU.md',
    path: 'native/README-UBUNTU.md',
    role: 'Guia de instalação, extensão read-only, atualizador e limites Wayland',
    language: 'markdown',
    content: readmeUbuntuRaw,
  },
];
