import configExampleRaw from '../../native/config.example.json?raw';
import dotDesktopShRaw from '../../native/dot-desktop.sh?raw';
import updaterShRaw from '../../native/dot-desktop-updater.sh?raw';
import installShRaw from '../../native/install.sh?raw';
import uninstallShRaw from '../../native/uninstall.sh?raw';
import hudPyRaw from '../../native/dot-desktop-hud.py?raw';
import audioPyRaw from '../../native/dot-desktop-audio.py?raw';
import hotkeyShRaw from '../../native/dot-desktop-gnome-hotkey.sh?raw';
import readmeUbuntuRaw from '../../native/README-UBUNTU.md?raw';

export interface NativeFileEntry {
  id: string;
  filename: string;
  path: string;
  role: string;
  language: 'bash' | 'python' | 'json' | 'markdown';
  content: string;
}

export const NATIVE_FILES: NativeFileEntry[] = [
  {
    id: 'install',
    filename: 'install.sh',
    path: 'native/install.sh',
    role: 'Instalador idempotente sem sudo (escopo do usuário)',
    language: 'bash',
    content: installShRaw,
  },
  {
    id: 'uninstall',
    filename: 'uninstall.sh',
    path: 'native/uninstall.sh',
    role: 'Desinstalador restrito aos arquivos do projeto',
    language: 'bash',
    content: uninstallShRaw,
  },
  {
    id: 'launcher',
    filename: 'dot-desktop.sh',
    path: 'native/dot-desktop.sh',
    role: 'Lançador Chrome/Chromium --app com validação HTTPS oficial',
    language: 'bash',
    content: dotDesktopShRaw,
  },
  {
    id: 'updater',
    filename: 'dot-desktop-updater.sh',
    path: 'native/dot-desktop-updater.sh',
    role: 'Atualizador Git atômico com validação de SHA e rollback',
    language: 'bash',
    content: updaterShRaw,
  },
  {
    id: 'hud',
    filename: 'dot-desktop-hud.py',
    path: 'native/dot-desktop-hud.py',
    role: 'Adaptador HUD nativo leve GTK4 (Ubuntu Wayland)',
    language: 'python',
    content: hudPyRaw,
  },
  {
    id: 'audio',
    filename: 'dot-desktop-audio.py',
    path: 'native/dot-desktop-audio.py',
    role: 'Emissor local de alertas sonoros (PipeWire/PulseAudio)',
    language: 'python',
    content: audioPyRaw,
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
    id: 'config',
    filename: 'config.example.json',
    path: 'native/config.example.json',
    role: 'Modelo XDG sem credenciais, sessões ou histórico',
    language: 'json',
    content: configExampleRaw,
  },
  {
    id: 'readme',
    filename: 'README-UBUNTU.md',
    path: 'native/README-UBUNTU.md',
    role: 'Instruções de instalação, uso, atualização e limitações Wayland',
    language: 'markdown',
    content: readmeUbuntuRaw,
  },
];
