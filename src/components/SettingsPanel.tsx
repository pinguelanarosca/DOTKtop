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
        : 'Preferências locais atualizadas.',
    );
  };

  const handleAvatarUpload = (file: File | null) => {
    if (!file || !file.type.startsWith('image/')) return;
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
      <div className="space-y-8 rounded-2xl border border-[#232A37] bg-[#11151C] p-6">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#232A37] pb-5">
          <div>
            <p className="text-xs text-[#94A3B8]">{DEFAULT_CONFIG_PATH} · sem credenciais ou sessões</p>
            <h1 className="mt-1.5 text-2xl font-semibold tracking-tight text-[#F1F5F9]">Ajustes do DOTKtop</h1>
          </div>
          <button
            type="button"
            onClick={() => {
              onResetDefaults();
              setUrlDraft(DEFAULT_OFFICIAL_URL);
              setProfileDraft('Default');
              setShortcutDraft('Super+Alt+D');
              onAvatarChange(DEFAULT_AVATAR_SRC);
              setSaveNotice('Configurações restauradas para os padrões DOTKtop v0.2.0.');
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#2B3344] px-3 py-2 text-xs font-medium text-[#E2E8F0] hover:bg-[#161B24] whitespace-nowrap"
          >
            <RotateCcw size={13} aria-hidden="true" />
            <span>Restaurar padrões</span>
          </button>
        </div>

        <form onSubmit={handleSaveIdentity} className="space-y-5">
          <h2 className="text-sm font-semibold text-[#F1F5F9]">Integração oficial e navegador</h2>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="sm:col-span-2 space-y-1.5">
              <label htmlFor="official-url" className="block text-xs font-medium text-[#CBD5E1]">
                URL oficial do Dot
              </label>
              <input
                id="official-url"
                type="url"
                value={urlDraft}
                onChange={(e) => setUrlDraft(e.target.value)}
                className="w-full rounded-lg border border-[#2B3344] bg-[#090B10] px-3.5 py-2 font-mono text-xs text-white focus:border-[#2F6FED] focus:outline-none"
              />
              {!urlValidation.ok && (
                <p className="text-xs text-[#FCA5A5]" role="alert">
                  {urlValidation.error}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <label htmlFor="browser-engine" className="block text-xs font-medium text-[#CBD5E1]">
                Navegador (app-mode)
              </label>
              <select
                id="browser-engine"
                value={config.browserEngine}
                onChange={(e) => onChange({ ...config, browserEngine: e.target.value as BrowserEngine })}
                className="w-full rounded-lg border border-[#2B3344] bg-[#090B10] px-3.5 py-2 text-xs text-white focus:border-[#2F6FED] focus:outline-none"
              >
                <option value="google-chrome">Google Chrome</option>
                <option value="chromium">Chromium</option>
                <option value="brave-browser">Brave Browser</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="profile-dir" className="block text-xs font-medium text-[#CBD5E1]">
                Perfil do navegador
              </label>
              <input
                id="profile-dir"
                type="text"
                value={profileDraft}
                onChange={(e) => setProfileDraft(e.target.value)}
                className="w-full rounded-lg border border-[#2B3344] bg-[#090B10] px-3.5 py-2 font-mono text-xs text-white focus:border-[#2F6FED] focus:outline-none"
              />
              {!profileValidation.ok && (
                <p className="text-xs text-[#FCA5A5]" role="alert">
                  {profileValidation.error}
                </p>
              )}
            </div>

            <div className="sm:col-span-2 space-y-1.5">
              <label htmlFor="global-shortcut" className="block text-xs font-medium text-[#CBD5E1]">
                Atalho global (não sobrescreve atalhos existentes)
              </label>
              <input
                id="global-shortcut"
                type="text"
                value={shortcutDraft}
                onChange={(e) => setShortcutDraft(e.target.value)}
                className="w-full rounded-lg border border-[#2B3344] bg-[#090B10] px-3.5 py-2 font-mono text-xs text-white focus:border-[#2F6FED] focus:outline-none"
              />
              {shortcutCheck.error && (
                <p className="text-xs text-[#FCA5A5]" role="alert">
                  {shortcutCheck.error}
                </p>
              )}
              {shortcutCheck.hasConflict && (
                <p className="text-xs text-[#FCD34D]" role="alert">
                  Conflito detectado com atalho reservado: {shortcutCheck.conflictWith}.
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="submit"
              className="rounded-lg bg-[#2F6FED] px-4 py-2 text-xs font-semibold text-white hover:bg-[#255ED1] whitespace-nowrap"
            >
              Salvar preferências
            </button>
            {saveNotice && (
              <span className="text-xs text-[#94A3B8]" aria-live="polite">
                {saveNotice}
              </span>
            )}
          </div>
        </form>

        <div className="space-y-4 border-t border-[#232A37] pt-6">
          <h2 className="text-sm font-semibold text-[#F1F5F9]">Comportamento desktop e alertas de chamada</h2>
          <div className="divide-y divide-[#232A37] text-xs">
            <label className="flex cursor-pointer items-start justify-between gap-4 py-3">
              <div>
                <div className="font-medium text-[#F1F5F9]">Autostart ao iniciar sessão GNOME</div>
                <div className="mt-0.5 text-[#94A3B8]">Opt-in explícito em {DEFAULT_AUTOSTART_PATH}</div>
              </div>
              <input
                type="checkbox"
                checked={config.autostart}
                onChange={(e) => onChange({ ...config, autostart: e.target.checked })}
                className="mt-1 h-4 w-4 accent-[#2F6FED]"
              />
            </label>
            <label className="flex cursor-pointer items-start justify-between gap-4 py-3">
              <div>
                <div className="font-medium text-[#F1F5F9]">Trazer HUD para primeiro plano em desconexão confirmada</div>
                <div className="mt-0.5 text-[#94A3B8]">
                  Alternativa automática no Wayland: notificação crítica persistente + bandeja
                </div>
              </div>
              <input
                type="checkbox"
                checked={config.audio.bringToFrontOnDisconnect}
                onChange={(e) =>
                  onChange({
                    ...config,
                    audio: { ...config.audio, bringToFrontOnDisconnect: e.target.checked },
                  })
                }
                className="mt-1 h-4 w-4 accent-[#2F6FED]"
              />
            </label>
            <label className="flex cursor-pointer items-start justify-between gap-4 py-3">
              <div>
                <div className="font-medium text-[#F1F5F9]">Solicitar janela sempre acima</div>
                <div className="mt-0.5 text-[#94A3B8]">Sujeito ao suporte real do compositor GNOME Wayland</div>
              </div>
              <input
                type="checkbox"
                checked={config.alwaysOnTopRequested}
                onChange={(e) => onChange({ ...config, alwaysOnTopRequested: e.target.checked })}
                className="mt-1 h-4 w-4 accent-[#2F6FED]"
              />
            </label>
          </div>

          <div className="grid grid-cols-1 gap-4 pt-2 sm:grid-cols-2 text-xs">
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label htmlFor="audio-volume" className="text-[#CBD5E1]">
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
                className="w-full accent-[#2F6FED]"
              />
            </div>
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label htmlFor="audio-cooldown" className="text-[#CBD5E1]">
                  Intervalo mínimo (cooldown)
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
                className="w-full accent-[#2F6FED]"
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-2 pt-2">
            <button
              type="button"
              onClick={() => playConnectionAlertTone('disconnected', config.audio.volume)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#2B3344] px-3 py-1.5 text-xs text-[#E2E8F0] hover:bg-[#161B24]"
            >
              <Volume2 size={13} aria-hidden="true" />
              <span>Testar queda</span>
            </button>
            <button
              type="button"
              onClick={() => playConnectionAlertTone('reconnected', config.audio.volume)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#2B3344] px-3 py-1.5 text-xs text-[#E2E8F0] hover:bg-[#161B24]"
            >
              <Volume2 size={13} aria-hidden="true" />
              <span>Testar reconexão</span>
            </button>
            <button
              type="button"
              onClick={() => playConnectionAlertTone('unknown_warning', config.audio.volume)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#2B3344] px-3 py-1.5 text-xs text-[#E2E8F0] hover:bg-[#161B24]"
            >
              <Volume2 size={13} aria-hidden="true" />
              <span>Testar incerteza</span>
            </button>
          </div>
        </div>
      </div>

      <div className="space-y-6">
        <div className="rounded-2xl border border-[#232A37] bg-[#11151C] p-5 space-y-4">
          <h2 className="text-sm font-semibold text-[#F1F5F9]">Avatar aprovado (boina)</h2>
          <div className="flex items-center gap-4">
            <AvatarMark src={avatarSrc} size={64} />
            <div className="text-xs leading-relaxed text-[#94A3B8]">
              Extraído da referência visual anexada (<span className="font-mono text-[#E2E8F0]">public/assets/dotktop-avatar.png</span>).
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
              className="inline-flex flex-1 items-center justify-center gap-2 rounded-lg border border-[#2B3344] px-3 py-2 text-xs font-medium text-[#E2E8F0] hover:bg-[#161B24] whitespace-nowrap"
            >
              <Upload size={13} aria-hidden="true" />
              <span>Substituir imagem</span>
            </button>
            {avatarSrc !== DEFAULT_AVATAR_SRC && (
              <button
                type="button"
                onClick={() => onAvatarChange(DEFAULT_AVATAR_SRC)}
                className="rounded-lg border border-[#232A37] px-3 py-2 text-xs text-[#94A3B8] hover:text-white whitespace-nowrap"
              >
                Original
              </button>
            )}
          </div>
        </div>

        <div className="rounded-2xl border border-[#232A37] bg-[#11151C] p-5 space-y-3">
          <div>
            <h2 className="text-sm font-semibold text-[#F1F5F9]">Configuração XDG</h2>
            <p className="mt-0.5 text-[11px] text-[#94A3B8]">Prévia sanitizada de {DEFAULT_CONFIG_PATH}</p>
          </div>
          <pre className="max-h-[420px] overflow-auto rounded-lg bg-[#090B10] p-3.5 font-mono text-[11px] leading-relaxed text-[#CBD5E1]">
            {cleanPreviewJson}
          </pre>
        </div>
      </div>
    </div>
  );
}
