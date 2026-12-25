import { useRef, useState } from 'react';
import { RotateCcw, Upload, Volume2 } from 'lucide-react';
import {
  checkShortcutConflict,
  DEFAULT_AUTOSTART_PATH,
  DEFAULT_CONFIG_PATH,
  DEFAULT_OFFICIAL_URL,
  sanitizeConfigForExport,
  validateOfficialUrl,
  validateProfileDirectory,
  type BrowserEngine,
  type DotDesktopConfig,
} from '../lib/config';
import { playConnectionAlertTone } from '../lib/audioAlerts';
import { AvatarMark, DEFAULT_AVATAR_SRC } from './AvatarMark';

interface SettingsPanelProps {
  config: DotDesktopConfig;
  avatarSrc: string;
  onChange: (next: DotDesktopConfig) => void;
  onAvatarChange: (src: string) => void;
  onResetDefaults: () => void;
}

export function SettingsPanel({
  config,
  avatarSrc,
  onChange,
  onAvatarChange,
  onResetDefaults,
}: SettingsPanelProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [urlDraft, setUrlDraft] = useState(config.officialUrl);
  const [profileDraft, setProfileDraft] = useState(config.profileDirectory);
  const [shortcutDraft, setShortcutDraft] = useState(config.globalShortcut);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);

  const urlValidation = validateOfficialUrl(urlDraft);
  const profileValidation = validateProfileDirectory(profileDraft);
  const shortcutCheck = checkShortcutConflict(shortcutDraft);

  const handleSaveIdentity = (e: React.FormEvent) => {
    e.preventDefault();
    if (!urlValidation.ok || !profileValidation.ok || shortcutCheck.error) {
      setSaveNotice('Corrija os campos destacados antes de salvar.');
      return;
    }
    onChange({
      ...config,
      officialUrl: urlDraft.trim(),
      profileDirectory: profileDraft.trim(),
      globalShortcut: shortcutDraft.trim(),
    });
    setSaveNotice(
      shortcutCheck.hasConflict
        ? `Salvo, mas atenção: ${shortcutDraft} pode conflitar com "${shortcutCheck.conflictWith}".`
        : 'Preferências locais atualizadas com sucesso.',
    );
  };

  const handleAvatarUpload = (file: File | null) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setSaveNotice('Selecione um arquivo de imagem válido (PNG, JPG ou WebP).');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        onAvatarChange(reader.result);
        setSaveNotice(`Avatar atualizado localmente com "${file.name}".`);
      }
    };
    reader.readAsDataURL(file);
  };

  const cleanPreviewJson = JSON.stringify(sanitizeConfigForExport(config), null, 2);

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
      <div className="space-y-8 rounded-xl border border-[#1E304F] bg-[#0C1526] p-6">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#1E304F] pb-5">
          <div>
            <p className="text-xs text-[#94A7C4]">{DEFAULT_CONFIG_PATH} · sem credenciais ou sessões</p>
            <h1 className="mt-1.5 text-2xl font-semibold tracking-tight text-white">Ajustes locais</h1>
          </div>
          <button
            type="button"
            onClick={() => {
              onResetDefaults();
              setUrlDraft(DEFAULT_OFFICIAL_URL);
              setProfileDraft('Default');
              setShortcutDraft('Super+Alt+D');
              onAvatarChange(DEFAULT_AVATAR_SRC);
              setSaveNotice('Configurações restauradas para os padrões v0.1.');
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#2B4269] px-3 py-2 text-xs font-medium text-[#E6EEF8] hover:bg-[#172540] whitespace-nowrap"
          >
            <RotateCcw size={13} aria-hidden="true" />
            <span>Restaurar padrões</span>
          </button>
        </div>

        {/* Integração oficial */}
        <form onSubmit={handleSaveIdentity} className="space-y-5">
          <h2 className="text-sm font-semibold text-white">Integração oficial e navegador</h2>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="sm:col-span-2 space-y-1.5">
              <label htmlFor="official-url" className="block text-xs font-medium text-[#C7D4EA]">
                URL oficial do Dot
              </label>
              <input
                id="official-url"
                type="url"
                value={urlDraft}
                onChange={(e) => setUrlDraft(e.target.value)}
                className="w-full rounded-lg border border-[#2B4269] bg-[#070D19] px-3.5 py-2 font-mono text-xs text-white focus:border-[#3B82F6] focus:outline-none"
                placeholder="https://chatgpt.com/dots"
              />
              {!urlValidation.ok && (
                <p className="text-xs text-[#FCA5A5]" role="alert">
                  {urlValidation.error}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <label htmlFor="browser-engine" className="block text-xs font-medium text-[#C7D4EA]">
                Navegador (app-mode)
              </label>
              <select
                id="browser-engine"
                value={config.browserEngine}
                onChange={(e) => onChange({ ...config, browserEngine: e.target.value as BrowserEngine })}
                className="w-full rounded-lg border border-[#2B4269] bg-[#070D19] px-3.5 py-2 text-xs text-white focus:border-[#3B82F6] focus:outline-none"
              >
                <option value="google-chrome">Google Chrome</option>
                <option value="chromium">Chromium</option>
                <option value="brave-browser">Brave Browser</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="profile-dir" className="block text-xs font-medium text-[#C7D4EA]">
                Perfil do navegador
              </label>
              <input
                id="profile-dir"
                type="text"
                value={profileDraft}
                onChange={(e) => setProfileDraft(e.target.value)}
                className="w-full rounded-lg border border-[#2B4269] bg-[#070D19] px-3.5 py-2 font-mono text-xs text-white focus:border-[#3B82F6] focus:outline-none"
                placeholder="Default"
              />
              {!profileValidation.ok && (
                <p className="text-xs text-[#FCA5A5]" role="alert">
                  {profileValidation.error}
                </p>
              )}
            </div>

            <div className="sm:col-span-2 space-y-1.5">
              <label htmlFor="global-shortcut" className="block text-xs font-medium text-[#C7D4EA]">
                Atalho global (sem sobrescrever atalhos existentes)
              </label>
              <input
                id="global-shortcut"
                type="text"
                value={shortcutDraft}
                onChange={(e) => setShortcutDraft(e.target.value)}
                className="w-full rounded-lg border border-[#2B4269] bg-[#070D19] px-3.5 py-2 font-mono text-xs text-white focus:border-[#3B82F6] focus:outline-none"
                placeholder="Super+Alt+D"
              />
              {shortcutCheck.error && (
                <p className="text-xs text-[#FCA5A5]" role="alert">
                  {shortcutCheck.error}
                </p>
              )}
              {shortcutCheck.hasConflict && (
                <p className="text-xs text-[#FCD34D]" role="alert">
                  Conflito detectado com atalho reservado: {shortcutCheck.conflictWith}. Escolha outra combinação.
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="submit"
              className="rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#1D4ED8] whitespace-nowrap"
            >
              Salvar preferências
            </button>
            {saveNotice && (
              <span className="text-xs text-[#94A7C4]" aria-live="polite">
                {saveNotice}
              </span>
            )}
          </div>
        </form>

        {/* Comportamento desktop e Wayland */}
        <div className="space-y-4 border-t border-[#1E304F] pt-6">
          <h2 className="text-sm font-semibold text-white">Comportamento desktop e Wayland</h2>
          <div className="divide-y divide-[#1E304F] text-xs">
            <label className="flex cursor-pointer items-start justify-between gap-4 py-3">
              <div>
                <div className="font-medium text-[#E6EEF8]">Autostart ao iniciar sessão GNOME</div>
                <div className="mt-0.5 text-[#94A7C4]">Opt-in explícito em {DEFAULT_AUTOSTART_PATH}</div>
              </div>
              <input
                type="checkbox"
                checked={config.autostart}
                onChange={(e) => onChange({ ...config, autostart: e.target.checked })}
                className="mt-1 h-4 w-4 accent-[#3B82F6]"
              />
            </label>
            <label className="flex cursor-pointer items-start justify-between gap-4 py-3">
              <div>
                <div className="font-medium text-[#E6EEF8]">Mostrar HUD flutuante recolhido</div>
                <div className="mt-0.5 text-[#94A7C4]">Acesso compacto com avatar na área de trabalho</div>
              </div>
              <input
                type="checkbox"
                checked={config.showFloatingHud}
                onChange={(e) => onChange({ ...config, showFloatingHud: e.target.checked })}
                className="mt-1 h-4 w-4 accent-[#3B82F6]"
              />
            </label>
            <label className="flex cursor-pointer items-start justify-between gap-4 py-3">
              <div>
                <div className="font-medium text-[#E6EEF8]">Ícone na bandeja e dock</div>
                <div className="mt-0.5 text-[#94A7C4]">Sem status online inventado</div>
              </div>
              <input
                type="checkbox"
                checked={config.showTrayIcon}
                onChange={(e) => onChange({ ...config, showTrayIcon: e.target.checked })}
                className="mt-1 h-4 w-4 accent-[#3B82F6]"
              />
            </label>
            <label className="flex cursor-pointer items-start justify-between gap-4 py-3">
              <div>
                <div className="font-medium text-[#E6EEF8]">Solicitar janela sempre acima</div>
                <div className="mt-0.5 text-[#94A7C4]">
                  No GNOME Wayland padrão, exige suporte do compositor/extensão; caso bloqueado, usa atalho global.
                </div>
              </div>
              <input
                type="checkbox"
                checked={config.alwaysOnTopRequested}
                onChange={(e) => onChange({ ...config, alwaysOnTopRequested: e.target.checked })}
                className="mt-1 h-4 w-4 accent-[#3B82F6]"
              />
            </label>
            <label className="flex cursor-pointer items-start justify-between gap-4 py-3">
              <div>
                <div className="font-medium text-[#E6EEF8]">Links externos no navegador padrão</div>
                <div className="mt-0.5 text-[#94A7C4]">Mantém a janela dedicada focada apenas na conversa do Dot</div>
              </div>
              <input
                type="checkbox"
                checked={config.openExternalLinksInDefaultBrowser}
                onChange={(e) => onChange({ ...config, openExternalLinksInDefaultBrowser: e.target.checked })}
                className="mt-1 h-4 w-4 accent-[#3B82F6]"
              />
            </label>
          </div>
        </div>

        {/* Avisos sonoros */}
        <div className="space-y-4 border-t border-[#1E304F] pt-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-sm font-semibold text-white">Avisos sonoros de chamada</h2>
            <button
              type="button"
              onClick={() => playConnectionAlertTone('disconnected', config.audio.volume, config.audio.distinctReconnectTone)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#2B4269] px-3 py-1.5 text-xs text-[#E6EEF8] hover:bg-[#172540] whitespace-nowrap"
            >
              <Volume2 size={13} aria-hidden="true" />
              <span>Ouvir tom de queda</span>
            </button>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 text-xs">
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label htmlFor="audio-volume" className="text-[#C7D4EA]">
                  Volume dos alertas
                </label>
                <span className="tabular-nums font-mono text-white">{config.audio.volume}%</span>
              </div>
              <input
                id="audio-volume"
                type="range"
                min={0}
                max={100}
                value={config.audio.volume}
                onChange={(e) => onChange({ ...config, audio: { ...config.audio, volume: Number(e.target.value) } })}
                className="w-full accent-[#3B82F6]"
              />
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label htmlFor="audio-cooldown" className="text-[#C7D4EA]">
                  Cooldown mínimo
                </label>
                <span className="tabular-nums font-mono text-white">{config.audio.cooldownSeconds}s</span>
              </div>
              <input
                id="audio-cooldown"
                type="range"
                min={3}
                max={60}
                value={config.audio.cooldownSeconds}
                onChange={(e) =>
                  onChange({ ...config, audio: { ...config.audio, cooldownSeconds: Number(e.target.value) } })
                }
                className="w-full accent-[#3B82F6]"
              />
            </div>
          </div>
        </div>
      </div>

      {/* Coluna direita: Avatar local + JSON XDG */}
      <div className="space-y-6">
        <div className="rounded-xl border border-[#1E304F] bg-[#0C1526] p-5 space-y-4">
          <h2 className="text-sm font-semibold text-white">Avatar de boina</h2>
          <div className="flex items-center gap-4">
            <AvatarMark src={avatarSrc} size={64} />
            <div className="text-xs leading-relaxed text-[#94A7C4]">
              O arquivo <span className="font-mono text-[#E6EEF8]">Dot-Desktop-Conceito.png</span> não estava anexado
              nesta sessão. Você pode carregá-lo localmente abaixo para pré-visualizar imediatamente.
            </div>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="hidden"
            onChange={(e) => handleAvatarUpload(e.target.files?.[0] ?? null)}
          />
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex flex-1 items-center justify-center gap-2 rounded-lg border border-[#2B4269] px-3 py-2 text-xs font-medium text-[#E6EEF8] hover:bg-[#172540] whitespace-nowrap"
            >
              <Upload size={13} aria-hidden="true" />
              <span>Carregar imagem</span>
            </button>
            {avatarSrc !== DEFAULT_AVATAR_SRC && (
              <button
                type="button"
                onClick={() => onAvatarChange(DEFAULT_AVATAR_SRC)}
                className="rounded-lg border border-[#1E304F] px-3 py-2 text-xs text-[#94A7C4] hover:text-white whitespace-nowrap"
              >
                Padrão
              </button>
            )}
          </div>
        </div>

        <div className="rounded-xl border border-[#1E304F] bg-[#0C1526] p-5 space-y-3">
          <div>
            <h2 className="text-sm font-semibold text-white">Configuração XDG (sem segredos)</h2>
            <p className="mt-0.5 text-[11px] text-[#94A7C4]">Prévia sanitizada do arquivo {DEFAULT_CONFIG_PATH}</p>
          </div>
          <pre className="max-h-[420px] overflow-auto rounded-lg bg-[#070D19] p-3.5 font-mono text-[11px] leading-relaxed text-[#C7D4EA]">
            {cleanPreviewJson}
          </pre>
        </div>
      </div>
    </div>
  );
}
