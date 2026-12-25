import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Bell,
  ExternalLink,
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  Minus,
  Phone,
  PhoneOff,
  Pin,
  Settings,
  SlidersHorizontal,
  Volume2,
  X,
} from 'lucide-react';
import {
  buildChromeAppCommand,
  clampChatSize,
  clampHudPosition,
  type DotDesktopConfig,
  type HudViewState,
} from '../lib/config';
import {
  evaluateCallAudioAlert,
  INITIAL_ALERT_STATE,
  playConnectionAlertTone,
  type AlertEvaluatorState,
  type CallConnectionSignal,
} from '../lib/audioAlerts';
import { AvatarMark } from './AvatarMark';

const WALLPAPER_SRC = '/src/assets/images/ubuntu_dark_wallpaper_1798172455382.jpg';

interface DesktopStageProps {
  config: DotDesktopConfig;
  hudState: HudViewState;
  avatarSrc: string;
  activeCallPreview: boolean;
  onHudStateChange: (next: HudViewState) => void;
  onGeometryChange: (partial: Partial<DotDesktopConfig['geometry']>) => void;
  onToggleAlwaysOnTop: () => void;
  onToggleActiveCallPreview: (active: boolean) => void;
  onOpenFullSettings: () => void;
  onUpdateAudioVolume: (volume: number) => void;
  onToggleAudioEnabled: () => void;
  onToggleAutostart: () => void;
}

export function DesktopStage({
  config,
  hudState,
  avatarSrc,
  activeCallPreview,
  onHudStateChange,
  onGeometryChange,
  onToggleAlwaysOnTop,
  onToggleActiveCallPreview,
  onOpenFullSettings,
  onUpdateAudioVolume,
  onToggleAudioEnabled,
  onToggleAutostart,
}: DesktopStageProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [wallpaperFailed, setWallpaperFailed] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const [isDraggingHud, setIsDraggingHud] = useState(false);
  const [isResizing, setIsResizing] = useState(false);
  const [mutedPreview, setMutedPreview] = useState(false);
  const [callSeconds, setCallSeconds] = useState(0);
  const [alertState, setAlertState] = useState<AlertEvaluatorState>(INITIAL_ALERT_STATE);
  const [lastAlertNote, setLastAlertNote] = useState('Aguardando sinal suportado do cliente oficial.');
  const [windowClosedNote, setWindowClosedNote] = useState<string | null>(null);

  const dragOriginRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
  const resizeOriginRef = useRef<{ startX: number; startY: number; origW: number; origH: number } | null>(null);

  // Relógio local apenas para a prévia da barra GNOME
  const [clockLabel, setClockLabel] = useState(() =>
    new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit' }).format(new Date()),
  );

  useEffect(() => {
    const id = window.setInterval(() => {
      setClockLabel(new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit' }).format(new Date()));
    }, 30000);
    return () => window.clearInterval(id);
  }, []);

  // Contador visual da prévia de chamada (somente quando o usuário inicia a demonstração)
  useEffect(() => {
    if (hudState !== 'chamada' || !activeCallPreview) {
      return;
    }
    const id = window.setInterval(() => {
      setCallSeconds((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [hudState, activeCallPreview]);

  // Arraste da bolha recolhida
  useEffect(() => {
    if (!isDraggingHud) return;
    const handleMove = (e: PointerEvent) => {
      const origin = dragOriginRef.current;
      const stage = stageRef.current;
      if (!origin || !stage) return;
      const rect = stage.getBoundingClientRect();
      const clamped = clampHudPosition(
        origin.origX + (e.clientX - origin.startX),
        origin.origY + (e.clientY - origin.startY),
        rect.width,
        rect.height - 32,
        60,
        16,
      );
      onGeometryChange({ collapsedX: clamped.x, collapsedY: clamped.y });
    };
    const handleUp = () => {
      setIsDraggingHud(false);
      dragOriginRef.current = null;
    };
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
    };
  }, [isDraggingHud, onGeometryChange]);

  // Redimensionamento da janela de chat
  useEffect(() => {
    if (!isResizing) return;
    const handleMove = (e: PointerEvent) => {
      const origin = resizeOriginRef.current;
      if (!origin) return;
      const next = clampChatSize(origin.origW + (e.clientX - origin.startX), origin.origH + (e.clientY - origin.startY));
      onGeometryChange({ chatWidth: next.width, chatHeight: next.height });
    };
    const handleUp = () => {
      setIsResizing(false);
      resizeOriginRef.current = null;
    };
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
    };
  }, [isResizing, onGeometryChange]);

  const formatDuration = (sec: number) => {
    const mins = Math.floor(sec / 60);
    const rem = sec % 60;
    return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  };

  const handleSimulatedAudioSignal = (signal: CallConnectionSignal) => {
    const decision = evaluateCallAudioAlert(alertState, signal, {
      enabled: config.audio.enabled,
      cooldownSeconds: config.audio.cooldownSeconds,
      nowMs: Date.now(),
    });
    setAlertState(decision.nextState);
    setLastAlertNote(decision.reason);
    if (decision.shouldPlay && decision.kind) {
      playConnectionAlertTone(decision.kind, config.audio.volume, config.audio.distinctReconnectTone);
    }
  };

  const handleDirectToneTest = (kind: 'disconnected' | 'reconnected') => {
    if (!config.audio.enabled) {
      setLastAlertNote('Avisos sonoros estão desativados nos ajustes locais.');
      return;
    }
    const ok = playConnectionAlertTone(kind, config.audio.volume, config.audio.distinctReconnectTone);
    setLastAlertNote(
      ok
        ? kind === 'disconnected'
          ? `Prévia sonora local: queda de conexão (${config.audio.volume}%).`
          : `Prévia sonora local: reconexão (${config.audio.volume}%).`
        : 'Web Audio API indisponível neste navegador.',
    );
  };

  const stageWindowWidth = maximized ? 'calc(100% - 88px)' : `${Math.min(config.geometry.chatWidth, 620)}px`;
  const stageWindowHeight = maximized ? 'calc(100% - 56px)' : `${Math.min(config.geometry.chatHeight, 620)}px`;

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_320px] items-stretch">
      {/* Palco Ubuntu GNOME Wayland */}
      <div
        ref={stageRef}
        data-testid="desktop-stage"
        className="relative min-h-[680px] overflow-hidden rounded-xl border border-[#1E304F] bg-[#060C18] select-none"
      >
        {!wallpaperFailed && (
          <img
            src={WALLPAPER_SRC}
            alt="Papel de parede escuro inspirado no Ubuntu GNOME"
            referrerPolicy="no-referrer"
            onError={() => setWallpaperFailed(true)}
            className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-90"
          />
        )}
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-[#040811]/60 via-transparent to-[#040811]/70" />

        {/* Barra superior GNOME ilustrativa */}
        <div className="relative z-10 flex h-8 items-center justify-between border-b border-white/10 bg-[#050A14]/80 px-4 text-xs text-[#C7D4EA] backdrop-blur-md">
          <div className="flex items-center gap-3">
            <span className="font-medium text-white">Atividades</span>
            <span className="text-[#647A9C]">·</span>
            <span className="truncate text-[#94A7C4]">Ubuntu GNOME Wayland (DEMONSTRAÇÃO)</span>
          </div>
          <div className="tabular-nums font-medium">{clockLabel}</div>
          <div className="flex items-center gap-3">
            {config.showTrayIcon && (
              <button
                type="button"
                onClick={() => onHudStateChange(hudState === 'recolhido' ? 'chat' : 'recolhido')}
                aria-label="Alternar Dot Desktop pela bandeja"
                className="flex items-center gap-1.5 rounded px-1.5 py-0.5 text-[#C7D4EA] transition-colors hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2"
              >
                <AvatarMark src={avatarSrc} size={18} alt="Ícone de bandeja Dot Desktop" />
                <span className="hidden sm:inline">Dot</span>
              </button>
            )}
          </div>
        </div>

        {/* Dock lateral mínima */}
        <div
          aria-label="Dock do Ubuntu"
          className="absolute top-12 left-3 z-10 hidden sm:flex flex-col items-center gap-2 rounded-xl border border-white/10 bg-[#070E1C]/75 p-2 backdrop-blur-md"
        >
          <button
            type="button"
            onClick={() => onHudStateChange(hudState === 'recolhido' ? 'chat' : 'recolhido')}
            title="Dot Desktop (dock)"
            aria-label="Abrir ou recolher Dot Desktop pelo dock"
            className={`rounded-lg p-1 transition-colors ${hudState !== 'recolhido' ? 'bg-[#172540]' : 'hover:bg-white/10'}`}
          >
            <AvatarMark src={avatarSrc} size={32} alt="Ícone do Dot Desktop no dock" />
          </button>
          <div className="h-px w-6 bg-white/10" />
          <div className="flex h-9 w-9 items-center justify-center rounded-lg text-[#647A9C]">
            <ExternalLink size={16} aria-hidden="true" />
          </div>
        </div>

        {/* Nota discreta quando usuário fecha o HUD */}
        {windowClosedNote && hudState === 'recolhido' && (
          <div className="absolute top-12 right-4 z-20 max-w-xs rounded-lg border border-[#2B4269] bg-[#0C1526]/95 px-3.5 py-2.5 text-xs text-[#C7D4EA] backdrop-blur-md">
            <div className="flex items-start justify-between gap-3">
              <span>{windowClosedNote}</span>
              <button
                type="button"
                aria-label="Dispensar aviso"
                onClick={() => setWindowClosedNote(null)}
                className="text-[#94A7C4] hover:text-white"
              >
                <X size={14} aria-hidden="true" />
              </button>
            </div>
          </div>
        )}

        {/* Estado 1: Recolhido — HUD flutuante pequeno e movível */}
        {hudState === 'recolhido' && config.showFloatingHud && (
          <div
            data-testid="hud-collapsed-bubble"
            style={{
              left: `${config.geometry.collapsedX}px`,
              top: `${config.geometry.collapsedY + 40}px`,
            }}
            className="absolute z-20 flex items-center gap-2 rounded-2xl border border-[#2B4269] bg-[#0C1526]/95 p-1.5 shadow-2xl backdrop-blur-md transition-shadow hover:border-[#3B82F6]"
          >
            <button
              type="button"
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                dragOriginRef.current = {
                  startX: e.clientX,
                  startY: e.clientY,
                  origX: config.geometry.collapsedX,
                  origY: config.geometry.collapsedY,
                };
                setIsDraggingHud(true);
              }}
              onClick={() => {
                if (!isDraggingHud) {
                  setWindowClosedNote(null);
                  onHudStateChange('chat');
                }
              }}
              aria-label="Expandir janela do Dot Desktop (arraste para mover)"
              className="flex cursor-grab items-center gap-2.5 rounded-xl px-1.5 py-1 text-left active:cursor-grabbing focus-visible:outline-2 focus-visible:outline-offset-2"
            >
              <AvatarMark src={avatarSrc} size={42} />
              <div className="pr-2">
                <div className="text-sm font-semibold leading-tight text-white">Dot</div>
                <div className="text-[11px] leading-tight text-[#94A7C4]">Clique ou arraste</div>
              </div>
            </button>
          </div>
        )}

        {hudState === 'recolhido' && !config.showFloatingHud && (
          <div className="absolute inset-0 z-10 flex items-center justify-center p-6">
            <div className="max-w-sm rounded-xl border border-[#1E304F] bg-[#0C1526]/90 p-5 text-center backdrop-blur-md">
              <p className="text-sm font-medium text-white">HUD flutuante oculto</p>
              <p className="mt-1.5 text-xs text-[#94A7C4]">
                O acesso permanece disponível pela bandeja superior, pelo dock ou pelo atalho{' '}
                <span className="font-mono text-[#E6EEF8]">{config.globalShortcut}</span>.
              </p>
              <button
                type="button"
                onClick={() => onHudStateChange('chat')}
                className="mt-4 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-[#1D4ED8] whitespace-nowrap"
              >
                Abrir janela de chat
              </button>
            </div>
          </div>
        )}

        {/* Estados 2, 3 e 4: Janela dedicada */}
        {hudState !== 'recolhido' && (
          <div className="relative z-20 flex min-h-[648px] items-center justify-center p-4 sm:pl-20">
            <section
              data-testid={`hud-window-${hudState}`}
              aria-label={`Janela Dot Desktop — ${hudState}`}
              style={{ width: stageWindowWidth, height: stageWindowHeight }}
              className="relative flex max-w-full flex-col overflow-hidden rounded-2xl border border-[#2B4269]/90 bg-[#0C1526]/96 shadow-2xl backdrop-blur-md transition-[border-color] duration-150"
            >
              {/* Barra de título compacta */}
              <header className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-[#1E304F] bg-[#091120] px-3.5">
                <div className="flex min-w-0 items-center gap-2.5">
                  <AvatarMark src={avatarSrc} size={28} />
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold leading-tight text-white">Dot Desktop</div>
                    <div className="truncate text-[11px] leading-tight text-[#94A7C4]">
                      {hudState === 'chat'
                        ? 'DEMONSTRAÇÃO'
                        : hudState === 'chamada'
                          ? 'Chamada · PRÉVIA'
                          : 'Ajustes locais'}
                    </div>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={onToggleAlwaysOnTop}
                    title={
                      config.alwaysOnTopRequested
                        ? 'Sempre acima solicitado (sujeito ao suporte Wayland)'
                        : 'Solicitar fixar acima das janelas'
                    }
                    aria-label="Solicitar janela sempre acima"
                    aria-pressed={config.alwaysOnTopRequested}
                    className={`flex h-7 w-7 items-center justify-center rounded-md transition-colors ${
                      config.alwaysOnTopRequested
                        ? 'bg-[#2563EB]/25 text-[#93C5FD]'
                        : 'text-[#94A7C4] hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    <Pin size={14} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onHudStateChange(hudState === 'chamada' ? 'chat' : 'chamada')}
                    aria-label={hudState === 'chamada' ? 'Voltar ao chat' : 'Abrir tela de chamada'}
                    title={hudState === 'chamada' ? 'Voltar ao chat' : 'Chamada'}
                    className={`flex h-7 w-7 items-center justify-center rounded-md transition-colors ${
                      hudState === 'chamada'
                        ? 'bg-[#2563EB]/25 text-[#93C5FD]'
                        : 'text-[#94A7C4] hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    <Phone size={14} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onHudStateChange(hudState === 'ajustes' ? 'chat' : 'ajustes')}
                    aria-label="Abrir ajustes locais rápidos"
                    title="Ajustes locais"
                    className={`flex h-7 w-7 items-center justify-center rounded-md transition-colors ${
                      hudState === 'ajustes'
                        ? 'bg-[#2563EB]/25 text-[#93C5FD]'
                        : 'text-[#94A7C4] hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    <Settings size={14} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onHudStateChange('recolhido')}
                    aria-label="Recolher para HUD flutuante"
                    title="Recolher (preserva sessão)"
                    className="flex h-7 w-7 items-center justify-center rounded-md text-[#94A7C4] transition-colors hover:bg-white/10 hover:text-white"
                  >
                    <Minus size={14} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setMaximized((prev) => !prev)}
                    aria-label={maximized ? 'Restaurar tamanho' : 'Maximizar janela'}
                    title={maximized ? 'Restaurar' : 'Maximizar'}
                    className="flex h-7 w-7 items-center justify-center rounded-md text-[#94A7C4] transition-colors hover:bg-white/10 hover:text-white"
                  >
                    {maximized ? <Minimize2 size={13} aria-hidden="true" /> : <Maximize2 size={13} aria-hidden="true" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMaximized(false);
                      setWindowClosedNote(
                        'Janela recolhida nesta prévia. No Ubuntu, fechar encerra apenas a janela Dot Desktop e preserva Codex Ponte Dot.',
                      );
                      onHudStateChange('recolhido');
                    }}
                    aria-label="Fechar janela Dot Desktop"
                    title="Fechar apenas Dot Desktop"
                    className="flex h-7 w-7 items-center justify-center rounded-md text-[#94A7C4] transition-colors hover:bg-[#DC2626]/20 hover:text-[#FCA5A5]"
                  >
                    <X size={14} aria-hidden="true" />
                  </button>
                </div>
              </header>

              {/* Conteúdo: Estado 2 — Chat */}
              {hudState === 'chat' && (
                <div className="flex flex-1 flex-col justify-between overflow-y-auto p-5">
                  <div className="space-y-4">
                    <div className="flex items-start gap-3">
                      <AvatarMark src={avatarSrc} size={46} />
                      <div className="min-w-0">
                        <h3 className="text-base font-semibold text-white">Conversa oficial do Dot</h3>
                        <p className="mt-0.5 text-xs leading-relaxed text-[#94A7C4]">
                          Sem outros chats, seletor de modelos ou barras laterais. Esta prévia web não embute{' '}
                          <span className="font-mono text-[#C7D4EA]">iframe</span> nem imita respostas do Dot.
                        </p>
                      </div>
                    </div>

                    <div className="border-t border-[#1E304F] pt-4 text-xs leading-relaxed text-[#C7D4EA] space-y-2.5">
                      <p>
                        No Ubuntu, o Dot Desktop abre a URL oficial diretamente em modo janela independente Chrome ou
                        Chromium, reutilizando o perfil autenticado escolhido por você.
                      </p>
                      <div className="rounded-lg bg-[#070D19] p-3 font-mono text-[11px] leading-relaxed text-[#93C5FD] break-words whitespace-pre-wrap">
                        {buildChromeAppCommand(config)}
                      </div>
                    </div>

                    <div className="border-t border-[#1E304F] pt-4 space-y-2 text-xs text-[#94A7C4]">
                      <div className="flex items-center justify-between gap-4">
                        <span>Autenticação e cookies</span>
                        <span className="text-[#E6EEF8]">Login humano no fluxo oficial</span>
                      </div>
                      <div className="flex items-center justify-between gap-4">
                        <span>Chat, anexos e chamadas</span>
                        <span className="text-[#E6EEF8]">Cliente oficial ChatGPT</span>
                      </div>
                      <div className="flex items-center justify-between gap-4">
                        <span>Links externos</span>
                        <span className="text-[#E6EEF8]">
                          {config.openExternalLinksInDefaultBrowser ? 'Navegador padrão' : 'Na própria janela'}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-4">
                        <span>Recolher janela</span>
                        <span className="text-[#E6EEF8]">Preserva sessão e Ponte Dot</span>
                      </div>
                    </div>
                  </div>

                  <div className="mt-5 flex flex-wrap items-center gap-2.5 border-t border-[#1E304F] pt-4">
                    <a
                      href={config.officialUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex flex-1 items-center justify-center gap-2 rounded-lg bg-[#2563EB] px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#1D4ED8] whitespace-nowrap"
                    >
                      <span>Abrir Dot oficial</span>
                      <ExternalLink size={14} aria-hidden="true" />
                    </a>
                    <button
                      type="button"
                      onClick={() => onHudStateChange('chamada')}
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#2B4269] px-3.5 py-2.5 text-xs font-medium text-[#E6EEF8] transition-colors hover:bg-[#172540] whitespace-nowrap"
                    >
                      <Phone size={14} aria-hidden="true" />
                      <span>Ir para chamada</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Conteúdo: Estado 3 — Chamada */}
              {hudState === 'chamada' && (
                <div className="flex flex-1 flex-col items-center justify-between overflow-y-auto p-5 text-center">
                  <div className="flex flex-col items-center pt-3">
                    <AvatarMark src={avatarSrc} size={96} className="ring-2 ring-[#2B4269]" />
                    <h3 className="mt-4 text-lg font-semibold text-white">Dot — Chamada oficial</h3>
                    <p className="mt-1 tabular-nums font-mono text-sm text-[#94A7C4]">
                      {activeCallPreview ? formatDuration(callSeconds) : '00:00'} · DEMONSTRAÇÃO
                    </p>
                    <p className="mt-3 max-w-xs text-xs leading-relaxed text-[#94A7C4]">
                      Sinal de fala, escuta e conexão depende de mecanismo suportado pelo cliente oficial. Nenhum áudio
                      é capturado ou retransmitido pelo Dot Desktop.
                    </p>
                  </div>

                  {/* Testador honesto dos avisos sonoros locais */}
                  <div className="w-full space-y-2.5 border-t border-[#1E304F] pt-4 text-left">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-[#E6EEF8]">Avisos sonoros de conexão</span>
                      <span className="tabular-nums text-[#94A7C4]">
                        {config.audio.enabled ? `Volume ${config.audio.volume}%` : 'Desativado'}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => handleDirectToneTest('disconnected')}
                        className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#2B4269] bg-[#111D33] px-2.5 py-2 text-xs text-[#E6EEF8] transition-colors hover:bg-[#172540] whitespace-nowrap"
                      >
                        <Bell size={13} aria-hidden="true" />
                        <span>Som queda</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDirectToneTest('reconnected')}
                        className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#2B4269] bg-[#111D33] px-2.5 py-2 text-xs text-[#E6EEF8] transition-colors hover:bg-[#172540] whitespace-nowrap"
                      >
                        <Volume2 size={13} aria-hidden="true" />
                        <span>Som reconexão</span>
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleSimulatedAudioSignal('silence_or_pause')}
                        className="rounded-md px-2 py-1.5 text-[11px] text-[#94A7C4] hover:bg-[#172540] hover:text-white text-center"
                      >
                        Testar pausa
                      </button>
                      <button
                        type="button"
                        onClick={() => handleSimulatedAudioSignal('connection_lost')}
                        className="rounded-md px-2 py-1.5 text-[11px] text-[#94A7C4] hover:bg-[#172540] hover:text-white text-center"
                      >
                        Simular queda
                      </button>
                      <button
                        type="button"
                        onClick={() => handleSimulatedAudioSignal('connected')}
                        className="rounded-md px-2 py-1.5 text-[11px] text-[#94A7C4] hover:bg-[#172540] hover:text-white text-center"
                      >
                        Simular retorno
                      </button>
                      <button
                        type="button"
                        onClick={() => handleSimulatedAudioSignal('intentional_end')}
                        className="rounded-md px-2 py-1.5 text-[11px] text-[#94A7C4] hover:bg-[#172540] hover:text-white text-center"
                      >
                        Fim intencional
                      </button>
                    </div>
                    <p className="text-[11px] leading-relaxed text-[#94A7C4]" aria-live="polite">
                      {lastAlertNote}
                    </p>
                  </div>

                  {/* Controles principais da chamada (prévia) */}
                  <div className="mt-4 flex w-full items-center justify-center gap-3 border-t border-[#1E304F] pt-4">
                    <button
                      type="button"
                      onClick={() => onHudStateChange('chat')}
                      aria-label="Voltar ao chat sem encerrar"
                      title="Voltar ao chat"
                      className="flex h-11 w-11 items-center justify-center rounded-full border border-[#2B4269] bg-[#111D33] text-[#E6EEF8] transition-colors hover:bg-[#172540]"
                    >
                      <ArrowLeft size={18} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setMutedPreview((m) => !m)}
                      aria-label={mutedPreview ? 'Reativar microfone (prévia)' : 'Silenciar microfone (prévia)'}
                      aria-pressed={mutedPreview}
                      className={`flex h-11 w-11 items-center justify-center rounded-full border transition-colors ${
                        mutedPreview
                          ? 'border-[#3B82F6] bg-[#2563EB]/20 text-[#93C5FD]'
                          : 'border-[#2B4269] bg-[#111D33] text-[#E6EEF8] hover:bg-[#172540]'
                      }`}
                    >
                      {mutedPreview ? <MicOff size={18} aria-hidden="true" /> : <Mic size={18} aria-hidden="true" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (activeCallPreview) {
                          handleSimulatedAudioSignal('intentional_end');
                          onToggleActiveCallPreview(false);
                          setCallSeconds(0);
                        } else {
                          onToggleActiveCallPreview(true);
                        }
                      }}
                      aria-label={activeCallPreview ? 'Encerrar prévia de chamada' : 'Iniciar prévia local do cronômetro'}
                      title={activeCallPreview ? 'Encerrar prévia' : 'Iniciar prévia local'}
                      className={`flex h-11 px-4 items-center justify-center gap-2 rounded-full text-xs font-semibold text-white transition-colors ${
                        activeCallPreview ? 'bg-[#DC2626] hover:bg-[#B91C1C]' : 'bg-[#2563EB] hover:bg-[#1D4ED8]'
                      }`}
                    >
                      {activeCallPreview ? <PhoneOff size={16} aria-hidden="true" /> : <Phone size={16} aria-hidden="true" />}
                      <span>{activeCallPreview ? 'Encerrar' : 'Prévia'}</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Conteúdo: Estado 4 — Ajustes locais rápidos */}
              {hudState === 'ajustes' && (
                <div className="flex flex-1 flex-col justify-between overflow-y-auto p-5">
                  <div className="space-y-4">
                    <div>
                      <h3 className="text-base font-semibold text-white">Ajustes locais (rápidos)</h3>
                      <p className="mt-0.5 text-xs text-[#94A7C4]">
                        Preferências salvas localmente em formato XDG, sem credenciais ou sessões.
                      </p>
                    </div>

                    <div className="divide-y divide-[#1E304F] text-xs">
                      <label className="flex cursor-pointer items-center justify-between py-3 gap-3">
                        <span className="text-[#E6EEF8]">Autostart no login (opt-in)</span>
                        <input
                          type="checkbox"
                          checked={config.autostart}
                          onChange={onToggleAutostart}
                          className="h-4 w-4 accent-[#3B82F6]"
                        />
                      </label>
                      <label className="flex cursor-pointer items-center justify-between py-3 gap-3">
                        <span className="text-[#E6EEF8]">Sempre acima (quando suportado)</span>
                        <input
                          type="checkbox"
                          checked={config.alwaysOnTopRequested}
                          onChange={onToggleAlwaysOnTop}
                          className="h-4 w-4 accent-[#3B82F6]"
                        />
                      </label>
                      <label className="flex cursor-pointer items-center justify-between py-3 gap-3">
                        <span className="text-[#E6EEF8]">Avisos sonoros de chamada</span>
                        <input
                          type="checkbox"
                          checked={config.audio.enabled}
                          onChange={onToggleAudioEnabled}
                          className="h-4 w-4 accent-[#3B82F6]"
                        />
                      </label>
                      <div className="py-3 space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-[#E6EEF8]">Volume dos avisos</span>
                          <span className="tabular-nums font-mono text-[#94A7C4]">{config.audio.volume}%</span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={100}
                          value={config.audio.volume}
                          onChange={(e) => onUpdateAudioVolume(Number(e.target.value))}
                          aria-label="Volume dos avisos de chamada"
                          className="w-full accent-[#3B82F6]"
                        />
                      </div>
                      <div className="py-3 flex items-center justify-between gap-3">
                        <span className="text-[#94A7C4]">Atalho global</span>
                        <span className="font-mono text-[#E6EEF8]">{config.globalShortcut}</span>
                      </div>
                    </div>
                  </div>

                  <div className="mt-4 flex items-center gap-2 border-t border-[#1E304F] pt-4">
                    <button
                      type="button"
                      onClick={onOpenFullSettings}
                      className="inline-flex flex-1 items-center justify-center gap-2 rounded-lg bg-[#2563EB] px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#1D4ED8] whitespace-nowrap"
                    >
                      <SlidersHorizontal size={14} aria-hidden="true" />
                      <span>Todos os ajustes XDG</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onHudStateChange('chat')}
                      className="rounded-lg border border-[#2B4269] px-3.5 py-2 text-xs font-medium text-[#E6EEF8] hover:bg-[#172540] whitespace-nowrap"
                    >
                      Voltar
                    </button>
                  </div>
                </div>
              )}

              {/* Alça de redimensionamento */}
              {!maximized && (
                <button
                  type="button"
                  aria-label="Arrastar para redimensionar a janela"
                  onPointerDown={(e) => {
                    if (e.button !== 0) return;
                    resizeOriginRef.current = {
                      startX: e.clientX,
                      startY: e.clientY,
                      origW: config.geometry.chatWidth,
                      origH: config.geometry.chatHeight,
                    };
                    setIsResizing(true);
                  }}
                  className="absolute right-0 bottom-0 flex h-5 w-5 cursor-nwse-resize items-end justify-end p-1 text-[#647A9C] hover:text-[#93C5FD]"
                >
                  <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
                    <path d="M9 1L1 9M9 5L5 9" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                  </svg>
                </button>
              )}
            </section>
          </div>
        )}
      </div>

      {/* Painel lateral enxuto de controle dos 4 estados */}
      <aside className="flex flex-col justify-between gap-6 rounded-xl border border-[#1E304F] bg-[#0C1526] p-5">
        <div className="space-y-6">
          <div>
            <p className="text-xs text-[#94A7C4]">
              DEMONSTRAÇÃO · v{config.appVersion} · Wayland / GNOME
            </p>
            <h1 className="mt-2 text-xl font-semibold tracking-tight text-white">
              Quatro estados do HUD
            </h1>
            <p className="mt-2 text-xs leading-relaxed text-[#94A7C4]">
              Prévia interativa da experiência desktop. A integração real com login, anexos e chamadas ocorre na janela
              oficial do Chrome/Chromium no Ubuntu.
            </p>
          </div>

          <div className="space-y-2">
            <div className="text-xs font-medium text-[#E6EEF8]">Alternar estado</div>
            <div className="grid grid-cols-2 gap-1.5 rounded-lg bg-[#070D19] p-1">
              {(
                [
                  { id: 'recolhido', label: 'Recolhido' },
                  { id: 'chat', label: 'Chat' },
                  { id: 'chamada', label: 'Chamada' },
                  { id: 'ajustes', label: 'Ajustes' },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onHudStateChange(item.id)}
                  aria-pressed={hudState === item.id}
                  className={`rounded-md px-3 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
                    hudState === item.id
                      ? 'bg-[#2563EB] text-white'
                      : 'text-[#94A7C4] hover:bg-[#172540] hover:text-white'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2.5 border-t border-[#1E304F] pt-5 text-xs">
            <div className="font-medium text-[#E6EEF8]">Geometria persistida</div>
            <div className="flex items-center justify-between text-[#94A7C4]">
              <span>Janela de chat</span>
              <span className="tabular-nums font-mono text-[#E6EEF8]">
                {config.geometry.chatWidth}×{config.geometry.chatHeight}
              </span>
            </div>
            <div className="flex items-center justify-between text-[#94A7C4]">
              <span>Posição recolhida</span>
              <span className="tabular-nums font-mono text-[#E6EEF8]">
                {config.geometry.collapsedX}, {config.geometry.collapsedY}
              </span>
            </div>
            <div className="flex items-center justify-between text-[#94A7C4]">
              <span>Monitor / escala</span>
              <span className="tabular-nums font-mono text-[#E6EEF8]">
                #{config.geometry.monitorIndex} · {config.geometry.scaleFactor.toFixed(2)}×
              </span>
            </div>
            <div className="flex items-center justify-between text-[#94A7C4]">
              <span>Atalho global</span>
              <span className="font-mono text-[#E6EEF8]">{config.globalShortcut}</span>
            </div>
          </div>

          <div className="space-y-2 border-t border-[#1E304F] pt-5">
            <div className="text-xs font-medium text-[#E6EEF8]">Presets de tamanho</div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => onGeometryChange({ chatWidth: 420, chatHeight: 600 })}
                className="flex-1 rounded-lg border border-[#1E304F] px-2.5 py-1.5 text-xs font-mono tabular-nums text-[#C7D4EA] hover:bg-[#172540]"
              >
                420×600
              </button>
              <button
                type="button"
                onClick={() => onGeometryChange({ chatWidth: 480, chatHeight: 640 })}
                className="flex-1 rounded-lg border border-[#1E304F] px-2.5 py-1.5 text-xs font-mono tabular-nums text-[#C7D4EA] hover:bg-[#172540]"
              >
                480×640
              </button>
            </div>
          </div>
        </div>

        <div className="border-t border-[#1E304F] pt-4 text-[11px] leading-relaxed text-[#94A7C4]">
          Dica: pressione <span className="font-mono text-[#E6EEF8]">{config.globalShortcut}</span> (ou Alt+Shift+D) para
          alternar entre recolhido e chat nesta prévia.
        </div>
      </aside>
    </div>
  );
}
