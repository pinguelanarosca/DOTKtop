/**
 * Lógica e síntese local de avisos sonoros discretos de chamada.
 * Regra estrita: nunca confundir silêncio, pausa ou encerramento intencional
 * com perda de conexão, e aplicar cooldown para evitar repetição incessante.
 */

export type CallConnectionSignal =
  | 'unknown'
  | 'connected'
  | 'silence_or_pause'
  | 'connection_lost'
  | 'intentional_end';

export type SoundAlertKind = 'disconnected' | 'reconnected' | 'unknown_warning';

export interface AlertEvaluatorState {
  previousSignal: CallConnectionSignal;
  lastAlertTimestampMs: number | null;
  lostAlertActive: boolean;
}

export interface AlertDecision {
  shouldPlay: boolean;
  kind: SoundAlertKind | null;
  reason: string;
  nextState: AlertEvaluatorState;
}

export const INITIAL_ALERT_STATE: AlertEvaluatorState = {
  previousSignal: 'unknown',
  lastAlertTimestampMs: null,
  lostAlertActive: false,
};

export function evaluateCallAudioAlert(
  state: AlertEvaluatorState,
  signal: CallConnectionSignal,
  options: {
    enabled: boolean;
    cooldownSeconds: number;
    nowMs: number;
  },
): AlertDecision {
  const cooldownMs = Math.max(3, options.cooldownSeconds) * 1000;
  const elapsedMs = state.lastAlertTimestampMs === null ? Number.POSITIVE_INFINITY : options.nowMs - state.lastAlertTimestampMs;

  if (signal === 'silence_or_pause') {
    return {
      shouldPlay: false,
      kind: null,
      reason: 'Silêncio ou pausa não é tratado como queda de conexão.',
      nextState: { ...state, previousSignal: signal },
    };
  }

  if (signal === 'intentional_end') {
    return {
      shouldPlay: false,
      kind: null,
      reason: 'Encerramento intencional não emite alerta de desconexão.',
      nextState: {
        previousSignal: signal,
        lastAlertTimestampMs: state.lastAlertTimestampMs,
        lostAlertActive: false,
      },
    };
  }

  if (signal === 'unknown') {
    return {
      shouldPlay: false,
      kind: null,
      reason: 'Sinal de conexão indisponível no cliente oficial; nenhum alerta disparado.',
      nextState: { ...state, previousSignal: signal },
    };
  }

  if (signal === 'connection_lost') {
    if (!options.enabled) {
      return {
        shouldPlay: false,
        kind: null,
        reason: 'Avisos sonoros desativados nos ajustes locais.',
        nextState: { ...state, previousSignal: signal, lostAlertActive: true },
      };
    }
    if (state.lostAlertActive) {
      return {
        shouldPlay: false,
        kind: null,
        reason: 'Queda já sinalizada; suprimindo repetição até reconexão.',
        nextState: { ...state, previousSignal: signal },
      };
    }
    if (elapsedMs < cooldownMs) {
      return {
        shouldPlay: false,
        kind: null,
        reason: 'Intervalo mínimo entre avisos (cooldown) ainda ativo.',
        nextState: { ...state, previousSignal: signal },
      };
    }
    return {
      shouldPlay: true,
      kind: 'disconnected',
      reason: 'Perda real de conexão detectada.',
      nextState: {
        previousSignal: signal,
        lastAlertTimestampMs: options.nowMs,
        lostAlertActive: true,
      },
    };
  }

  // signal === 'connected'
  if (state.lostAlertActive) {
    if (!options.enabled) {
      return {
        shouldPlay: false,
        kind: null,
        reason: 'Reconexão detectada, mas avisos sonoros estão desativados.',
        nextState: { ...state, previousSignal: signal, lostAlertActive: false },
      };
    }
    return {
      shouldPlay: true,
      kind: 'reconnected',
      reason: 'Reconexão confirmada após perda real de conexão.',
      nextState: {
        previousSignal: signal,
        lastAlertTimestampMs: options.nowMs,
        lostAlertActive: false,
      },
    };
  }

  return {
    shouldPlay: false,
    kind: null,
    reason: 'Conexão normal mantida.',
    nextState: { ...state, previousSignal: signal },
  };
}

/**
 * Reproduz um sinal breve e discreto via Web Audio API (sem capturar áudio).
 * Queda: dois pulsos suaves descendentes (520Hz -> 360Hz).
 * Reconexão: dois pulsos suaves ascendentes (440Hz -> 620Hz).
 */
let sharedAudioContext: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;
  if (!sharedAudioContext) {
    sharedAudioContext = new AudioCtx();
  }
  return sharedAudioContext;
}

export function playConnectionAlertTone(
  kind: SoundAlertKind,
  volumePercent: number,
  distinctReconnectTone = true,
): boolean {
  const ctx = getAudioContext();
  if (!ctx) return false;
  if (ctx.state === 'suspended') {
    void ctx.resume();
  }

  const gainLevel = Math.min(0.28, Math.max(0.01, (volumePercent / 100) * 0.24));
  const now = ctx.currentTime;

  const tones =
    kind === 'disconnected'
      ? [
          { freq: 520, start: 0, dur: 0.14 },
          { freq: 340, start: 0.17, dur: 0.24 },
        ]
      : kind === 'unknown_warning'
        ? [
            { freq: 440, start: 0, dur: 0.1 },
            { freq: 440, start: 0.16, dur: 0.1 },
          ]
        : distinctReconnectTone
          ? [
              { freq: 440, start: 0, dur: 0.12 },
              { freq: 640, start: 0.15, dur: 0.2 },
            ]
          : [{ freq: 520, start: 0, dur: 0.18 }];

  for (const tone of tones) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(tone.freq, now + tone.start);

    gain.gain.setValueAtTime(0.0001, now + tone.start);
    gain.gain.exponentialRampToValueAtTime(gainLevel, now + tone.start + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + tone.start + tone.dur);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now + tone.start);
    osc.stop(now + tone.start + tone.dur + 0.02);
  }
  return true;
}
