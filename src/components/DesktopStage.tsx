import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronUp,
  ExternalLink,
  Maximize2,
  MessageSquare,
  Mic,
  MicOff,
  Minimize2,
  Minus,
  Phone,
  PhoneOff,
  Pin,
  Settings,
  Volume2,
  WifiOff,
  X,
} from 'lucide-react';
import {
  buildChromeAppCommand,
  clampChatSize,
  clampHudPosition,
  type DotDesktopConfig,
  type HudViewState,
} from '../lib/config';
import { playConnectionAlertTone } from '../lib/audioAlerts';
import {
  CALL_STATE_LABEL,
  type CallEventType,
  type CallMonitorSnapshot,
} from '../lib/callMonitor';
import { AvatarMark } from './AvatarMark';

interface DesktopStageProps {
  config: DotDesktopConfig;
  hudState: HudViewState;
  avatarSrc: string;
  callSnapshot: CallMonitorSnapshot;
  lastCallFeedback: string;
  onHudStateChange: (next: HudViewState) => void;
  onGeometryChange: (partial: Partial<DotDesktopConfig['geometry']>) => void;
  onToggleAlwaysOnTop: () => void;
  onToggleAutostart: () => void;
  onToggleFloatingHud: () => void;
  onToggleBringToFront: () => void;
  onDispatchCallEvent: (type: CallEventType, detail?: string) => void;
  onOpenFullSettings: () => void;
  onUpdateAudioVolume: (volume: number) => void;
  onToggleAudioEnabled: () => void;
}

const WAVE_BARS = [0.35, 0.72, 0.48, 0.95, 0.62, 1.0, 0.78, 0.45, 0.85, 0.55, 0.38];

function SwitchRow({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  onChange: () => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4 py-3">
      <div className="min-w-0">
        <div className="text-[13px] font-medium text-[#F1F5F9]">{label}</div>
        <div className="mt-0.5 text-[11px] text-[#94A3B8]">{hint}</div>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        onClick={onChange}
        className={`relative h-5 w-9 shrink-0 rounded-full transition-colors duration-150 ${
          checked ? 'bg-[#2F6FED]' : 'bg-[#252C3B]'
        }`}
      >
        <span
          className={`absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white transition-transform duration-150 ${
            checked ? 'translate-x-4' : 'translate-x-0'
          }`}
        />
      </button>
    </div>
  );
}

export function DesktopStage({
  config,
  hudState,
  avatarSrc,
  callSnapshot,
  lastCallFeedback,
  onHudStateChange,
  onGeometryChange,
  onToggleAlwaysOnTop,
  onToggleAutostart,
  onToggleFloatingHud,
  onToggleBringToFront,
  onDispatchCallEvent,
  onOpenFullSettings,
  onUpdateAudioVolume,
  onToggleAudioEnabled,
}: DesktopStageProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [maximized, setMaximized] = useState(false);
  const [isDraggingHud, setIsDraggingHud] = useState(false);
  const [isResizing, setIsResizing] = useState(false);
  const [mutedPreview, setMutedPreview] = useState(false);
  const [callSeconds, setCallSeconds] = useState(0);
  const [windowClosedNote, setWindowClosedNote] = useState<string | null>(null);

  const dragOriginRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
  const resizeOriginRef = useRef<{ startX: number; startY: number; origW: number; origH: number } | null>(null);

  const [clockLabel, setClockLabel] = useState(() =>
    new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit' }).format(new Date()),
  );

  useEffect(() => {
    const id = window.setInterval(() => {
      setClockLabel(new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit' }).format(new Date()));
    }, 30000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (callSnapshot.state !== 'ativa') {
      if (callSnapshot.state === 'inativa' || callSnapshot.state === 'encerramento_intencional') {
        setCallSeconds(0);
      }
      return;
    }
    const id = window.setInterval(() => {
      setCallSeconds((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [callSnapshot.state]);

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
        64,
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
    const hrs = Math.floor(sec / 3600);
    const mins = Math.floor((sec % 3600) / 60);
    const rem = sec % 60;
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  };

  const stageWindowWidth = maximized ? 'calc(100% - 88px)' : `${Math.min(config.geometry.chatWidth, 620)}px`;
  const stageWindowHeight = maximized ? 'calc(100% - 56px)' : `${Math.min(config.geometry.chatHeight, 620)}px`;

  const stateColor =
    callSnapshot.state === 'ativa'
      ? 'text-[#4ADE80]'
      : callSnapshot.state === 'desconectada'
        ? 'text-[#F87171]'
        : callSnapshot.state === 'desconhecido' || callSnapshot.state === 'reconectando'
          ? 'text-[#FBBF24]'
          : 'text-[#94A3B8]';

  const hasVisibleAlert = Boolean(callSnapshot.alertBanner && !callSnapshot.alertBanner.acknowledged);

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_336px] items-stretch">
      {/* Palco Ubuntu GNOME Wayland em grafite quase preto */}
      <div
        ref={stageRef}
        data-testid="desktop-stage"
        className="relative min-h-[684px] overflow-hidden rounded-2xl border border-[#232A37] bg-[#0B0D12] select-none"
        style={{
          backgroundImage:
            'radial-gradient(circle at 72% 82%, rgba(47,111,237,0.10), transparent 45%), radial-gradient(circle at 20% 15%, rgba(255,255,255,0.03), transparent 40%)',
        }}
      >
        {/* Barra superior minimalista GNOME */}
        <div className="relative z-10 flex h-8 items-center justify-between border-b border-white/[0.06] bg-[#090B10]/90 px-4 text-xs text-[#CBD5E1]">
          <div className="flex items-center gap-2.5">
            <span className="font-medium text-[#F1F5F9]">Atividades</span>
            <span className="text-[#475569]">·</span>
            <span className="truncate text-[#94A3B8]">PRÉVIA · SEM CONEXÃO REAL</span>
          </div>
          <div className="tabular-nums font-medium text-[#E2E8F0]">{clockLabel}</div>
          <div className="flex items-center gap-2">
            {config.showTrayIcon && (
              <button
                type="button"
                onClick={() => onHudStateChange(hudState === 'recolhido' ? 'chat' : 'recolhido')}
                aria-label="Alternar DOTKtop pela bandeja"
                className="relative flex items-center gap-1.5 rounded px-1.5 py-0.5 text-[#CBD5E1] transition-colors hover:bg-white/[0.07]"
              >
                <AvatarMark src={avatarSrc} size={18} alt="Ícone de bandeja DOTKtop" />
                <span className="hidden sm:inline text-[11px]">DOTKtop</span>
                {hasVisibleAlert && (
                  <span
                    className={`h-2 w-2 rounded-full ${
                      callSnapshot.alertBanner?.urgency === 'critical' ? 'bg-[#EF4444]' : 'bg-[#F59E0B]'
                    }`}
                    aria-label="Alerta pendente na bandeja"
                  />
                )}
              </button>
            )}
          </div>
        </div>

        {/* Dock lateral discreta */}
        <div
          aria-label="Dock do Ubuntu"
          className="absolute top-12 left-3 z-10 hidden sm:flex flex-col items-center gap-2 rounded-xl border border-white/[0.07] bg-[#11151C]/85 p-1.5"
        >
          <button
            type="button"
            onClick={() => onHudStateChange(hudState === 'recolhido' ? 'chat' : 'recolhido')}
            title="DOTKtop (dock)"
            aria-label="Abrir ou recolher DOTKtop pelo dock"
            className={`rounded-lg p-1 transition-colors ${hudState !== 'recolhido' ? 'bg-[#1D2330]' : 'hover:bg-white/[0.06]'}`}
          >
            <AvatarMark src={avatarSrc} size={32} alt="Ícone DOTKtop no dock" />
          </button>
        </div>

        {/* Esboço sutil de janela de fundo (referência visual) */}
        {hudState === 'recolhido' && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-16 left-20 hidden md:block h-[420px] w-[360px] rounded-xl border border-white/[0.06] bg-[#11151C]/45 p-6"
          >
            <div className="space-y-3">
              <div className="h-2.5 w-32 rounded bg-white/[0.08]" />
              <div className="h-2 w-56 rounded bg-white/[0.05]" />
              <div className="h-2 w-48 rounded bg-white/[0.05]" />
              <div className="h-2 w-52 rounded bg-white/[0.05]" />
              <div className="mt-6 h-2 w-40 rounded bg-white/[0.04]" />
            </div>
          </div>
        )}

        {/* Aviso ao fechar */}
        {windowClosedNote && hudState === 'recolhido' && (
          <div className="absolute top-12 right-4 z-20 max-w-xs rounded-lg border border-[#313B4D] bg-[#11151C] px-3.5 py-2.5 text-xs text-[#CBD5E1]">
            <div className="flex items-start justify-between gap-3">
              <span>{windowClosedNote}</span>
              <button
                type="button"
                aria-label="Dispensar aviso"
                onClick={() => setWindowClosedNote(null)}
                className="text-[#94A3B8] hover:text-white"
              >
                <X size={14} aria-hidden="true" />
              </button>
            </div>
          </div>
        )}

        {/* 01 / RECOLHIDO */}
        {hudState === 'recolhido' && config.showFloatingHud && (
          <div
            data-testid="hud-collapsed-bubble"
            style={{
              left: `${config.geometry.collapsedX}px`,
              top: `${config.geometry.collapsedY + 40}px`,
            }}
            className="absolute z-20"
          >
            <div className="mb-2 inline-block rounded-lg border border-[#232A37] bg-[#161B24]/95 px-2.5 py-1 text-[11px] text-[#CBD5E1]">
              Clique para abrir · <span className="font-mono text-[#F1F5F9]">{config.globalShortcut}</span>
            </div>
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
              aria-label="Expandir janela do DOTKtop (arraste para mover)"
              className="flex cursor-grab items-center gap-3 rounded-2xl border border-[#2B3344] bg-[#11151C]/98 px-3 py-2 shadow-2xl transition-colors hover:border-[#2F6FED] active:cursor-grabbing"
            >
              <AvatarMark src={avatarSrc} size={38} />
              <div className="pr-2 text-left">
                <div className="text-sm font-semibold leading-tight text-[#F1F5F9]">DOTKtop</div>
                <div className="text-[11px] leading-tight text-[#94A3B8]">
                  {hasVisibleAlert ? callSnapshot.alertBanner?.title : 'Acesso rápido'}
                </div>
              </div>
              <ChevronUp size={15} className="text-[#94A3B8]" aria-hidden="true" />
            </button>
          </div>
        )}

        {hudState === 'recolhido' && !config.showFloatingHud && (
          <div className="absolute inset-0 z-10 flex items-center justify-center p-6">
            <div className="max-w-sm rounded-xl border border-[#232A37] bg-[#11151C] p-5 text-center">
              <p className="text-sm font-medium text-[#F1F5F9]">Acesso flutuante oculto</p>
              <p className="mt-1.5 text-xs text-[#94A3B8]">
                Use a bandeja superior, o dock ou o atalho{' '}
                <span className="font-mono text-[#F1F5F9]">{config.globalShortcut}</span>.
              </p>
              <button
                type="button"
                onClick={() => onHudStateChange('chat')}
                className="mt-4 rounded-lg bg-[#2F6FED] px-4 py-2 text-xs font-semibold text-white hover:bg-[#255ED1]"
              >
                Abrir DOTKtop
              </button>
            </div>
          </div>
        )}

        {/* 02 CHAT / 03 CHAMADA / 04 AJUSTES */}
        {hudState !== 'recolhido' && (
          <div className="relative z-20 flex min-h-[652px] items-center justify-center p-4 sm:pl-20">
            <section
              data-testid={`hud-window-${hudState}`}
              aria-label={`Janela DOTKtop — ${hudState}`}
              style={{ width: stageWindowWidth, height: stageWindowHeight }}
              className={`relative flex max-w-full flex-col overflow-hidden rounded-2xl border bg-[#11151C] shadow-2xl transition-colors duration-150 ${
                hasVisibleAlert && callSnapshot.alertBanner?.urgency === 'critical'
                  ? 'border-[#B91C1C]'
                  : hasVisibleAlert && callSnapshot.alertBanner?.urgency === 'warning'
                    ? 'border-[#B45309]'
                    : 'border-[#252D3D]'
              }`}
            >
              {/* Barra de título fiel à referência */}
              <header className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-[#232A37] bg-[#0D1017] px-3.5">
                <div className="flex min-w-0 items-center gap-2.5">
                  <AvatarMark src={avatarSrc} size={26} />
                  <span className="truncate text-sm font-semibold text-[#F1F5F9]">
                    {hudState === 'chamada'
                      ? 'Chamada com Dot'
                      : hudState === 'ajustes'
                        ? 'Ajustes do DOTKtop'
                        : 'DOTKtop'}
                  </span>
                </div>

                <div className="flex shrink-0 items-center gap-0.5">
                  <button
                    type="button"
                    onClick={onToggleAlwaysOnTop}
                    title={
                      config.alwaysOnTopRequested
                        ? 'Manter sobre janelas solicitado (sujeito ao Wayland)'
                        : 'Manter sobre janelas'
                    }
                    aria-label="Solicitar janela sempre acima"
                    aria-pressed={config.alwaysOnTopRequested}
                    className={`flex h-7 w-7 items-center justify-center rounded-md transition-colors ${
                      config.alwaysOnTopRequested
                        ? 'bg-[#2F6FED]/20 text-[#93C5FD]'
                        : 'text-[#94A3B8] hover:bg-white/[0.06] hover:text-white'
                    }`}
                  >
                    <Pin size={14} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onHudStateChange(hudState === 'chamada' ? 'chat' : 'chamada')}
                    aria-label={hudState === 'chamada' ? 'Voltar ao chat' : 'Abrir tela de chamada'}
                    className={`flex h-7 w-7 items-center justify-center rounded-md transition-colors ${
                      hudState === 'chamada'
                        ? 'bg-[#2F6FED]/20 text-[#93C5FD]'
                        : 'text-[#94A3B8] hover:bg-white/[0.06] hover:text-white'
                    }`}
                  >
                    <Phone size={14} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onHudStateChange(hudState === 'ajustes' ? 'chat' : 'ajustes')}
                    aria-label="Abrir ajustes rápidos"
                    className={`flex h-7 w-7 items-center justify-center rounded-md transition-colors ${
                      hudState === 'ajustes'
                        ? 'bg-[#2F6FED]/20 text-[#93C5FD]'
                        : 'text-[#94A3B8] hover:bg-white/[0.06] hover:text-white'
                    }`}
                  >
                    <Settings size={14} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onHudStateChange('recolhido')}
                    aria-label="Recolher DOTKtop"
                    className="flex h-7 w-7 items-center justify-center rounded-md text-[#94A3B8] hover:bg-white/[0.06] hover:text-white"
                  >
                    <Minus size={14} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setMaximized((prev) => !prev)}
                    aria-label={maximized ? 'Restaurar tamanho' : 'Maximizar janela'}
                    className="flex h-7 w-7 items-center justify-center rounded-md text-[#94A3B8] hover:bg-white/[0.06] hover:text-white"
                  >
                    {maximized ? <Minimize2 size={13} aria-hidden="true" /> : <Maximize2 size={13} aria-hidden="true" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMaximized(false);
                      setWindowClosedNote(
                        'Prévia recolhida. No Ubuntu, fechar encerra apenas o DOTKtop e preserva Codex Ponte Dot.',
                      );
                      onHudStateChange('recolhido');
                    }}
                    aria-label="Fechar janela DOTKtop"
                    className="flex h-7 w-7 items-center justify-center rounded-md text-[#94A3B8] hover:bg-[#DC2626]/20 hover:text-[#FCA5A5]"
                  >
                    <X size={14} aria-hidden="true" />
                  </button>
                </div>
              </header>

              {/* Faixa persistente de alerta real de conexão */}
              {hasVisibleAlert && callSnapshot.alertBanner && (
                <div
                  role="alert"
                  data-testid="call-alert-banner"
                  className={`shrink-0 border-b px-4 py-3 text-xs ${
                    callSnapshot.alertBanner.urgency === 'critical'
                      ? 'border-[#7F1D1D] bg-[#281216] text-[#FECACA]'
                      : callSnapshot.alertBanner.urgency === 'warning'
                        ? 'border-[#78350F] bg-[#261B0D] text-[#FDE68A]'
                        : 'border-[#1E3A5F] bg-[#102033] text-[#BFDBFE]'
                  }`}
                >
                  <div className="flex items-start gap-2.5">
                    {callSnapshot.alertBanner.urgency === 'critical' ? (
                      <WifiOff size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
                    ) : (
                      <AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
                    )}
                    <div className="min-w-0 flex-1 space-y-2">
                      <div>
                        <div className="font-semibold text-white">{callSnapshot.alertBanner.title}</div>
                        <p className="mt-0.5 leading-snug opacity-90">{callSnapshot.alertBanner.body}</p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {callSnapshot.alertBanner.actionLabel && (
                          <a
                            href={config.officialUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={() => onDispatchCallEvent('user_reopen_call')}
                            className="inline-flex items-center gap-1.5 rounded-md bg-[#2F6FED] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#255ED1]"
                          >
                            <span>{callSnapshot.alertBanner.actionLabel}</span>
                            <ExternalLink size={11} aria-hidden="true" />
                          </a>
                        )}
                        <button
                          type="button"
                          onClick={() => onDispatchCallEvent('user_acknowledge')}
                          className="rounded-md border border-white/20 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-white/10"
                        >
                          Reconhecer
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* 02 / CHAT */}
              {hudState === 'chat' && (
                <div className="flex flex-1 flex-col justify-between overflow-hidden">
                  <div className="flex items-center justify-between border-b border-[#232A37] px-4 py-2 text-xs text-[#94A3B8]">
                    <span>Conversa privada</span>
                    <button
                      type="button"
                      onClick={() => onHudStateChange('chamada')}
                      className="inline-flex items-center gap-1.5 text-[#CBD5E1] hover:text-white"
                    >
                      <Phone size={12} aria-hidden="true" />
                      <span>Chamada</span>
                    </button>
                  </div>

                  <div className="flex-1 space-y-4 overflow-y-auto p-5 text-xs">
                    <div className="text-center text-[11px] text-[#64748B]">
                      Prévia visual · sem captura nem simulação de respostas
                    </div>

                    <div className="rounded-xl border border-[#232A37] bg-[#161B24] p-4 leading-relaxed text-[#CBD5E1]">
                      <div className="font-medium text-[#F1F5F9]">Janela dedicada oficial</div>
                      <p className="mt-1 text-[#94A3B8]">
                        No Ubuntu, o DOTKtop abre a conversa autenticada diretamente no Chrome/Chromium sem lista de
                        outros chats ou modelos, preservando anexos e o Codex Ponte Dot.
                      </p>
                    </div>

                    <div className="rounded-lg bg-[#090B10] p-3 font-mono text-[11px] leading-relaxed text-[#93C5FD] break-words whitespace-pre-wrap">
                      {buildChromeAppCommand(config)}
                    </div>
                  </div>

                  <div className="border-t border-[#232A37] bg-[#0D1017] p-3.5 space-y-2">
                    <a
                      href={config.officialUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#2F6FED] px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#255ED1]"
                    >
                      <span>Abrir chat oficial no Chrome</span>
                      <ExternalLink size={13} aria-hidden="true" />
                    </a>
                    <div className="text-center text-[10px] text-[#64748B]">
                      Mesma conta · autenticação humana · sem iframe
                    </div>
                  </div>
                </div>
              )}

              {/* 03 / CHAMADA */}
              {hudState === 'chamada' && (
                <div className="flex flex-1 flex-col items-center justify-between overflow-y-auto p-6 text-center">
                  <div className="flex flex-col items-center pt-2">
                    <div
                      className={`rounded-full p-2.5 ring-1 transition-colors ${
                        callSnapshot.state === 'desconectada'
                          ? 'bg-[#281216]/70 ring-[#B91C1C]/70'
                          : callSnapshot.state === 'desconhecido'
                            ? 'bg-[#261B0D]/70 ring-[#B45309]/70'
                            : 'bg-[#161B24]/80 ring-[#2B3344]'
                      }`}
                    >
                      <AvatarMark src={avatarSrc} size={108} className="ring-0" />
                    </div>
                    <h3 className="mt-4 text-lg font-semibold text-[#F1F5F9]">Dot</h3>
                    <p className="mt-1 tabular-nums font-mono text-xs text-[#94A3B8]">
                      <span>{formatDuration(callSeconds)}</span>
                      <span className="mx-1.5">·</span>
                      <span className={stateColor}>{CALL_STATE_LABEL[callSnapshot.state]}</span>
                    </p>

                    {/* Onda discreta: anima somente quando ativa */}
                    <div className="mt-5 flex h-8 items-center justify-center gap-1" aria-hidden="true">
                      {WAVE_BARS.map((height, idx) => (
                        <span
                          key={idx}
                          style={{
                            height: `${Math.round(height * 28)}px`,
                            animationDelay: `${idx * 90}ms`,
                          }}
                          className={`w-1 rounded-full transition-colors ${
                            callSnapshot.state === 'ativa'
                              ? 'bg-[#2F6FED] animate-dot-wave'
                              : callSnapshot.state === 'desconectada'
                                ? 'bg-[#B91C1C]/60'
                                : 'bg-[#252C3B]'
                          }`}
                        />
                      ))}
                    </div>

                    <p className="mt-3 max-w-xs text-[11px] leading-relaxed text-[#94A3B8]">
                      {callSnapshot.lastCauseLabel}
                    </p>
                  </div>

                  {/* Controles circulares fiéis à referência */}
                  <div className="mt-6 w-full space-y-3">
                    <div className="flex items-center justify-center gap-4">
                      <button
                        type="button"
                        onClick={() => setMutedPreview((m) => !m)}
                        aria-label={mutedPreview ? 'Reativar microfone (prévia)' : 'Silenciar microfone (prévia)'}
                        aria-pressed={mutedPreview}
                        className={`flex h-11 w-11 items-center justify-center rounded-full border transition-colors ${
                          mutedPreview
                            ? 'border-[#2F6FED] bg-[#2F6FED]/20 text-[#93C5FD]'
                            : 'border-[#2B3344] bg-[#161B24] text-[#E2E8F0] hover:bg-[#1D2330]'
                        }`}
                      >
                        {mutedPreview ? <MicOff size={17} aria-hidden="true" /> : <Mic size={17} aria-hidden="true" />}
                      </button>
                      <button
                        type="button"
                        onClick={() => onHudStateChange('chat')}
                        aria-label="Voltar ao chat"
                        className="flex h-11 w-11 items-center justify-center rounded-full border border-[#2B3344] bg-[#161B24] text-[#E2E8F0] hover:bg-[#1D2330]"
                      >
                        <MessageSquare size={17} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onDispatchCallEvent('user_hangup')}
                        aria-label="Encerramento voluntário (sem alarme)"
                        className="flex h-11 w-11 items-center justify-center rounded-full bg-[#B91C1C] text-white transition-colors hover:bg-[#991B1B]"
                      >
                        <PhoneOff size={17} aria-hidden="true" />
                      </button>
                    </div>
                    <div className="text-[11px] text-[#64748B]">Microfone · Chat · Encerrar (voluntário)</div>
                  </div>
                </div>
              )}

              {/* 04 / AJUSTES (layout idêntico à referência) */}
              {hudState === 'ajustes' && (
                <div className="flex flex-1 flex-col justify-between overflow-y-auto px-5 py-4">
                  <div className="space-y-4">
                    <div>
                      <div className="text-[11px] font-medium tracking-wide text-[#64748B]">DESKTOP</div>
                      <div className="mt-1 divide-y divide-[#232A37]">
                        <SwitchRow
                          label="Manter sobre as janelas"
                          hint="Quando suportado pelo compositor Wayland"
                          checked={config.alwaysOnTopRequested}
                          onChange={onToggleAlwaysOnTop}
                        />
                        <SwitchRow
                          label="Iniciar com Ubuntu"
                          hint="Somente o ícone recolhido (opt-in)"
                          checked={config.autostart}
                          onChange={onToggleAutostart}
                        />
                        <SwitchRow
                          label="Mostrar acesso flutuante"
                          hint="Alternativa ao ícone na bandeja"
                          checked={config.showFloatingHud}
                          onChange={onToggleFloatingHud}
                        />
                        <SwitchRow
                          label="Primeiro plano ao desconectar"
                          hint="Ou notificação crítica persistente no Wayland"
                          checked={config.audio.bringToFrontOnDisconnect}
                          onChange={onToggleBringToFront}
                        />
                        <div className="flex items-center justify-between gap-3 py-3">
                          <div>
                            <div className="text-[13px] font-medium text-[#F1F5F9]">Atalho global</div>
                            <div className="text-[11px] text-[#94A3B8]">Abrir ou recolher</div>
                          </div>
                          <span className="rounded-md border border-[#2B3344] bg-[#161B24] px-2.5 py-1 font-mono text-[11px] text-[#E2E8F0]">
                            {config.globalShortcut}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="border-t border-[#232A37] pt-3 space-y-2">
                      <div className="text-[11px] font-medium tracking-wide text-[#64748B]">CONVERSA</div>
                      <a
                        href={config.officialUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center justify-between rounded-xl border border-[#232A37] bg-[#161B24] px-3.5 py-2.5 hover:border-[#2F6FED]"
                      >
                        <div>
                          <div className="text-xs font-medium text-[#F1F5F9]">Abrir o chat oficial do Dot</div>
                          <div className="text-[11px] text-[#94A3B8]">Mesma conta · sessão normal</div>
                        </div>
                        <ExternalLink size={13} className="text-[#94A3B8]" aria-hidden="true" />
                      </a>
                      <div className="rounded-xl border border-[#232A37] bg-[#161B24] px-3.5 py-2.5">
                        <div className="text-xs font-medium text-[#F1F5F9]">Codex Ponte Dot</div>
                        <div className="text-[11px] text-[#94A3B8]">Instância separada e preservada</div>
                      </div>
                    </div>

                    <div className="border-t border-[#232A37] pt-3 space-y-2">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-[#E2E8F0]">Volume dos avisos</span>
                        <span className="tabular-nums font-mono text-[#94A3B8]">{config.audio.volume}%</span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        value={config.audio.volume}
                        onChange={(e) => onUpdateAudioVolume(Number(e.target.value))}
                        aria-label="Volume dos avisos de chamada"
                        className="w-full accent-[#2F6FED]"
                      />
                    </div>
                  </div>

                  <div className="mt-4 flex gap-2 border-t border-[#232A37] pt-3.5">
                    <button
                      type="button"
                      onClick={onOpenFullSettings}
                      className="flex-1 rounded-lg bg-[#2F6FED] px-3 py-2 text-xs font-semibold text-white hover:bg-[#255ED1]"
                    >
                      Ajustes XDG completos
                    </button>
                    <button
                      type="button"
                      onClick={onToggleAudioEnabled}
                      className="rounded-lg border border-[#2B3344] px-3 py-2 text-xs text-[#CBD5E1] hover:bg-[#161B24]"
                    >
                      {config.audio.enabled ? 'Silenciar' : 'Ativar som'}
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
                  className="absolute right-0 bottom-0 flex h-5 w-5 cursor-nwse-resize items-end justify-end p-1 text-[#64748B] hover:text-[#93C5FD]"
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

      {/* Painel lateral: Laboratório de estados + Monitor sintético rotulado */}
      <aside className="flex flex-col justify-between gap-5 rounded-2xl border border-[#232A37] bg-[#11151C] p-5">
        <div className="space-y-5">
          <div>
            <p className="text-[11px] text-[#94A3B8]">PRÉVIA WEB · SEM CONEXÃO REAL</p>
            <h1 className="mt-1.5 text-lg font-semibold tracking-tight text-[#F1F5F9]">Estados do HUD</h1>
          </div>

          <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-[#090B10] p-1">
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
                className={`rounded-lg px-3 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
                  hudState === item.id ? 'bg-[#2F6FED] text-white' : 'text-[#94A3B8] hover:bg-[#161B24] hover:text-white'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          {/* Monitor de transições (explicitamente rotulado TESTE SINTÉTICO) */}
          <div className="space-y-2.5 border-t border-[#232A37] pt-4">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-[#F1F5F9]">Monitor de chamada</span>
              <span className="text-[10px] font-mono text-[#94A3B8]">TESTE SINTÉTICO</span>
            </div>
            <div className="grid grid-cols-2 gap-1.5 text-[11px]">
              <button
                type="button"
                onClick={() => {
                  onHudStateChange('chamada');
                  onDispatchCallEvent('call_active');
                }}
                className="rounded-lg border border-[#232A37] bg-[#161B24] px-2.5 py-1.5 text-[#E2E8F0] hover:border-[#2F6FED]"
              >
                Ativa
              </button>
              <button
                type="button"
                onClick={() => onDispatchCallEvent('silence_or_pause')}
                className="rounded-lg border border-[#232A37] bg-[#161B24] px-2.5 py-1.5 text-[#E2E8F0] hover:border-[#2F6FED]"
              >
                Silêncio/pausa
              </button>
              <button
                type="button"
                onClick={() => {
                  onHudStateChange('chamada');
                  onDispatchCallEvent('network_lost');
                }}
                className="rounded-lg border border-[#232A37] bg-[#161B24] px-2.5 py-1.5 text-[#FCA5A5] hover:border-[#B91C1C]"
              >
                Queda de rede
              </button>
              <button
                type="button"
                onClick={() => {
                  onHudStateChange('chamada');
                  onDispatchCallEvent('mic_lost');
                }}
                className="rounded-lg border border-[#232A37] bg-[#161B24] px-2.5 py-1.5 text-[#FCA5A5] hover:border-[#B91C1C]"
              >
                Perda de mic
              </button>
              <button
                type="button"
                onClick={() => {
                  onHudStateChange('chamada');
                  onDispatchCallEvent('window_closed');
                }}
                className="rounded-lg border border-[#232A37] bg-[#161B24] px-2.5 py-1.5 text-[#FCA5A5] hover:border-[#B91C1C]"
              >
                Janela fechada
              </button>
              <button
                type="button"
                onClick={() => {
                  onHudStateChange('chamada');
                  onDispatchCallEvent('signal_unavailable');
                }}
                className="rounded-lg border border-[#232A37] bg-[#161B24] px-2.5 py-1.5 text-[#FCD34D] hover:border-[#B45309]"
              >
                Desconhecido
              </button>
              <button
                type="button"
                onClick={() => onDispatchCallEvent('user_hangup')}
                className="rounded-lg border border-[#232A37] bg-[#161B24] px-2.5 py-1.5 text-[#CBD5E1] hover:bg-[#1D2330]"
              >
                Fim voluntário
              </button>
              <button
                type="button"
                onClick={() => onDispatchCallEvent('reset_inactive')}
                className="rounded-lg border border-[#232A37] bg-[#161B24] px-2.5 py-1.5 text-[#94A3B8] hover:text-white"
              >
                Reset inativa
              </button>
            </div>
            <p className="text-[11px] leading-relaxed text-[#94A3B8]" aria-live="polite">
              {lastCallFeedback}
            </p>
          </div>

          {/* Sons discretos diferenciáveis */}
          <div className="space-y-2 border-t border-[#232A37] pt-4">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-[#F1F5F9]">Testar sons ({config.audio.volume}%)</span>
              <Volume2 size={13} className="text-[#94A3B8]" aria-hidden="true" />
            </div>
            <div className="grid grid-cols-3 gap-1.5 text-[11px]">
              <button
                type="button"
                onClick={() => playConnectionAlertTone('disconnected', config.audio.volume)}
                className="rounded-lg border border-[#232A37] bg-[#161B24] py-1.5 text-[#E2E8F0] hover:bg-[#1D2330]"
              >
                Queda
              </button>
              <button
                type="button"
                onClick={() => playConnectionAlertTone('reconnected', config.audio.volume)}
                className="rounded-lg border border-[#232A37] bg-[#161B24] py-1.5 text-[#E2E8F0] hover:bg-[#1D2330]"
              >
                Retorno
              </button>
              <button
                type="button"
                onClick={() => playConnectionAlertTone('unknown_warning', config.audio.volume)}
                className="rounded-lg border border-[#232A37] bg-[#161B24] py-1.5 text-[#E2E8F0] hover:bg-[#1D2330]"
              >
                Incerteza
              </button>
            </div>
          </div>

          <div className="space-y-2 border-t border-[#232A37] pt-4 text-xs">
            <div className="flex items-center justify-between text-[#94A3B8]">
              <span>Janela</span>
              <span className="tabular-nums font-mono text-[#F1F5F9]">
                {config.geometry.chatWidth}×{config.geometry.chatHeight}
              </span>
            </div>
            <div className="flex items-center justify-between text-[#94A3B8]">
              <span>Recolhido</span>
              <span className="tabular-nums font-mono text-[#F1F5F9]">
                {config.geometry.collapsedX}, {config.geometry.collapsedY}
              </span>
            </div>
          </div>
        </div>

        <div className="border-t border-[#232A37] pt-3.5 text-[11px] leading-relaxed text-[#64748B]">
          Atalho da prévia: <span className="font-mono text-[#CBD5E1]">Alt+Shift+D</span>
        </div>
      </aside>
    </div>
  );
}
