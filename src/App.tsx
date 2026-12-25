import { useEffect, useState } from 'react';
import {
  INITIAL_CONFIG,
  sanitizeConfigForExport,
  type DotDesktopConfig,
  type HudViewState,
} from './lib/config';
import {
  INITIAL_CALL_SNAPSHOT,
  transitionCallMonitor,
  type CallEventType,
  type CallMonitorSnapshot,
} from './lib/callMonitor';
import { playConnectionAlertTone } from './lib/audioAlerts';
import { AvatarMark, DEFAULT_AVATAR_SRC } from './components/AvatarMark';
import { DesktopStage } from './components/DesktopStage';
import { SettingsPanel } from './components/SettingsPanel';
import { UpdaterPanel } from './components/UpdaterPanel';
import { NativeFilesPanel } from './components/NativeFilesPanel';
import { ExportModal } from './components/ExportModal';

type AppTab = 'previa' | 'ajustes' | 'atualizador' | 'nativos';

const STORAGE_KEY = 'dotktop.xdg-config.v2';
const LEGACY_STORAGE_KEY = 'dot-desktop.xdg-config.v1';

function loadInitialConfig(): DotDesktopConfig {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY) ?? window.localStorage.getItem(LEGACY_STORAGE_KEY);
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
  const [callSnapshot, setCallSnapshot] = useState<CallMonitorSnapshot>(INITIAL_CALL_SNAPSHOT);
  const [lastCallFeedback, setLastCallFeedback] = useState(
    'Aguardando evento sintético ou sinal suportado do cliente oficial.',
  );
  const [exportOpen, setExportOpen] = useState(false);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(sanitizeConfigForExport(config)));
    } catch {
      // Ignora erro de quota
    }
  }, [config]);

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

  const handleDispatchCallEvent = (type: CallEventType, detail?: string) => {
    const result = transitionCallMonitor(
      callSnapshot,
      {
        type,
        source: type === 'user_acknowledge' || type === 'user_reopen_call' || type === 'user_hangup' ? 'user_action' : 'synthetic_test',
        timestampMs: Date.now(),
        detail,
      },
      {
        alertsEnabled: config.audio.enabled,
        cooldownSeconds: config.audio.cooldownSeconds,
        bringToFrontOnDisconnect: config.audio.bringToFrontOnDisconnect,
      },
    );
    setCallSnapshot(result.snapshot);
    setLastCallFeedback(
      result.deduplicated ? `[Idempotente] ${result.reason}` : result.reason,
    );
    if (result.shouldPlaySound) {
      playConnectionAlertTone(result.shouldPlaySound, config.audio.volume, config.audio.distinctReconnectTone);
    }
  };

  const activeCallInProgress =
    callSnapshot.state === 'ativa' ||
    callSnapshot.state === 'conectando' ||
    callSnapshot.state === 'reconectando';

  return (
    <div className="min-h-screen bg-[#090B10] text-[#F1F5F9]">
      <header className="border-b border-[#232A37] bg-[#090B10]/95">
        <div className="mx-auto flex h-16 max-w-[1440px] items-center justify-between gap-8 px-6">
          <a
            href="#previa"
            onClick={(e) => {
              e.preventDefault();
              setTab('previa');
            }}
            className="flex items-center gap-2.5 text-lg font-semibold tracking-tight text-white whitespace-nowrap shrink-0"
          >
            <AvatarMark src={avatarSrc} size={28} />
            <span>DOTKtop</span>
          </a>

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
                    ? 'border-[#2F6FED] text-white'
                    : 'border-transparent text-[#94A3B8] hover:text-white'
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <button
            type="button"
            onClick={() => setExportOpen(true)}
            className="rounded-lg bg-[#2F6FED] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#255ED1] whitespace-nowrap shrink-0"
          >
            Exportar pacote
          </button>
        </div>

        <nav aria-label="Navegação móvel" className="flex sm:hidden items-center gap-4 overflow-x-auto border-t border-[#232A37] px-4 py-2.5 text-xs font-medium">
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
                tab === item.id ? 'text-white underline underline-offset-4 decoration-[#2F6FED]' : 'text-[#94A3B8]'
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
            callSnapshot={callSnapshot}
            lastCallFeedback={lastCallFeedback}
            onHudStateChange={setHudState}
            onGeometryChange={(partial) =>
              setConfig((prev) => ({ ...prev, geometry: { ...prev.geometry, ...partial } }))
            }
            onToggleAlwaysOnTop={() =>
              setConfig((prev) => ({ ...prev, alwaysOnTopRequested: !prev.alwaysOnTopRequested }))
            }
            onToggleAutostart={() => setConfig((prev) => ({ ...prev, autostart: !prev.autostart }))}
            onToggleFloatingHud={() =>
              setConfig((prev) => ({ ...prev, showFloatingHud: !prev.showFloatingHud }))
            }
            onToggleBringToFront={() =>
              setConfig((prev) => ({
                ...prev,
                audio: { ...prev.audio, bringToFrontOnDisconnect: !prev.audio.bringToFrontOnDisconnect },
              }))
            }
            onDispatchCallEvent={handleDispatchCallEvent}
            onOpenFullSettings={() => setTab('ajustes')}
            onUpdateAudioVolume={(volume) =>
              setConfig((prev) => ({ ...prev, audio: { ...prev.audio, volume } }))
            }
            onToggleAudioEnabled={() =>
              setConfig((prev) => ({ ...prev, audio: { ...prev.audio, enabled: !prev.audio.enabled } }))
            }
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
            activeCallInProgress={activeCallInProgress}
            onConfigChange={setConfig}
          />
        )}

        {tab === 'nativos' && <NativeFilesPanel />}
      </main>

      <footer className="mt-8 border-t border-[#232A37]/70 py-5">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-4 px-6 text-xs text-[#64748B]">
          <span>DOTKtop v{config.appVersion} · Integração oficial ChatGPT · Sem chaves API</span>
          <span>Prévia visual sem conexão real · Homologação Ubuntu Wayland pendente</span>
        </div>
      </footer>

      <ExportModal open={exportOpen} config={config} onClose={() => setExportOpen(false)} />
    </div>
  );
}
