import { useEffect, useState } from 'react';
import {
  INITIAL_CONFIG,
  sanitizeConfigForExport,
  type DotDesktopConfig,
  type HudViewState,
} from './lib/config';
import { DEFAULT_AVATAR_SRC } from './components/AvatarMark';
import { DesktopStage } from './components/DesktopStage';
import { SettingsPanel } from './components/SettingsPanel';
import { UpdaterPanel } from './components/UpdaterPanel';
import { NativeFilesPanel } from './components/NativeFilesPanel';
import { ExportModal } from './components/ExportModal';

type AppTab = 'previa' | 'ajustes' | 'atualizador' | 'nativos';

const STORAGE_KEY = 'dot-desktop.xdg-config.v1';

function loadInitialConfig(): DotDesktopConfig {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return INITIAL_CONFIG;
    return sanitizeConfigForExport(JSON.parse(raw));
  } catch {
    return INITIAL_CONFIG;
  }
}

export default function App() {
  const [tab, setTab] = useState<AppTab>('previa');
  const [hudState, setHudState] = useState<HudViewState>('chat');
  const [config, setConfig] = useState<DotDesktopConfig>(loadInitialConfig);
  const [avatarSrc, setAvatarSrc] = useState<string>(DEFAULT_AVATAR_SRC);
  const [activeCallPreview, setActiveCallPreview] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);

  // Persistência local espelhando ~/.config/dot-desktop/config.json (sanitizado)
  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(sanitizeConfigForExport(config)));
    } catch {
      // Ignora erro de quota
    }
  }, [config]);

  // Atalho de prévia: Alt+Shift+D alterna entre recolhido e chat sem interceptar campos de texto
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditing =
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT');
      if (isEditing) return;

      const isFallbackToggle = e.altKey && e.shiftKey && e.key.toLowerCase() === 'd';
      const isSuperAltD = e.metaKey && e.altKey && e.key.toLowerCase() === 'd';
      if (isFallbackToggle || isSuperAltD) {
        e.preventDefault();
        setTab('previa');
        setHudState((prev) => (prev === 'recolhido' ? 'chat' : 'recolhido'));
      }
      if (e.key === 'Escape' && exportOpen) {
        setExportOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [exportOpen]);

  return (
    <div className="min-h-screen bg-[#060C18] text-[#E6EEF8]">
      {/* Barra superior: 3 zonas limpas */}
      <header className="border-b border-[#1E304F] bg-[#060C18]/95">
        <div className="mx-auto flex h-16 max-w-[1440px] items-center justify-between gap-8 px-6">
          {/* Zona 1: wordmark único */}
          <a
            href="#previa"
            onClick={(e) => {
              e.preventDefault();
              setTab('previa');
            }}
            className="text-lg font-semibold tracking-tight text-white whitespace-nowrap shrink-0"
          >
            Dot Desktop
          </a>

          {/* Zona 2: 4 links concisos */}
          <nav aria-label="Navegação principal" className="hidden sm:flex items-center gap-6 text-sm font-medium">
            {(
              [
                { id: 'previa', label: 'Prévia' },
                { id: 'ajustes', label: 'Ajustes' },
                { id: 'atualizador', label: 'Atualizador' },
                { id: 'nativos', label: 'Arquivos nativos' },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                aria-current={tab === item.id ? 'page' : undefined}
                className={`border-b-2 py-5 transition-colors whitespace-nowrap shrink-0 ${
                  tab === item.id
                    ? 'border-[#3B82F6] text-white'
                    : 'border-transparent text-[#94A7C4] hover:text-white'
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          {/* Zona 3: 1 ação primária */}
          <button
            type="button"
            onClick={() => setExportOpen(true)}
            className="rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#1D4ED8] whitespace-nowrap shrink-0"
          >
            Exportar pacote
          </button>
        </div>

        {/* Navegação móvel compacta */}
        <nav aria-label="Navegação móvel" className="flex sm:hidden items-center gap-4 overflow-x-auto border-t border-[#1E304F] px-4 py-2.5 text-xs font-medium">
          {(
            [
              { id: 'previa', label: 'Prévia' },
              { id: 'ajustes', label: 'Ajustes' },
              { id: 'atualizador', label: 'Atualizador' },
              { id: 'nativos', label: 'Nativos' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`whitespace-nowrap shrink-0 ${
                tab === item.id ? 'text-white underline underline-offset-4 decoration-[#3B82F6]' : 'text-[#94A7C4]'
              }`}
            >
              {item.label}
            </button>
          ))}
        </nav>
      </header>

      <main className="mx-auto max-w-[1440px] px-4 py-6 sm:px-6">
        {tab === 'previa' && (
          <DesktopStage
            config={config}
            hudState={hudState}
            avatarSrc={avatarSrc}
            activeCallPreview={activeCallPreview}
            onHudStateChange={setHudState}
            onGeometryChange={(partial) =>
              setConfig((prev) => ({ ...prev, geometry: { ...prev.geometry, ...partial } }))
            }
            onToggleAlwaysOnTop={() =>
              setConfig((prev) => ({ ...prev, alwaysOnTopRequested: !prev.alwaysOnTopRequested }))
            }
            onToggleActiveCallPreview={setActiveCallPreview}
            onOpenFullSettings={() => setTab('ajustes')}
            onUpdateAudioVolume={(volume) =>
              setConfig((prev) => ({ ...prev, audio: { ...prev.audio, volume } }))
            }
            onToggleAudioEnabled={() =>
              setConfig((prev) => ({ ...prev, audio: { ...prev.audio, enabled: !prev.audio.enabled } }))
            }
            onToggleAutostart={() => setConfig((prev) => ({ ...prev, autostart: !prev.autostart }))}
          />
        )}

        {tab === 'ajustes' && (
          <SettingsPanel
            config={config}
            avatarSrc={avatarSrc}
            onChange={setConfig}
            onAvatarChange={setAvatarSrc}
            onResetDefaults={() => setConfig(INITIAL_CONFIG)}
          />
        )}

        {tab === 'atualizador' && (
          <UpdaterPanel
            config={config}
            activeCallInProgress={activeCallPreview}
            onConfigChange={setConfig}
          />
        )}

        {tab === 'nativos' && <NativeFilesPanel />}
      </main>

      <footer className="mt-8 border-t border-[#1E304F]/70 py-5">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-4 px-6 text-xs text-[#647A9C]">
          <span>Dot Desktop v{config.appVersion} · Integração oficial ChatGPT · Sem chaves API</span>
          <span>Prévia rotulada DEMONSTRAÇÃO · Homologação Ubuntu Wayland pendente</span>
        </div>
      </footer>

      <ExportModal open={exportOpen} config={config} onClose={() => setExportOpen(false)} />
    </div>
  );
}
