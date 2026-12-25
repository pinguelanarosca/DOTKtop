/**
 * Monitor de estado real da chamada oficial do DOTKtop.
 *
 * Objetivo: nunca deixar o usuário falando sozinho após perda real de conexão,
 * SEM confundir silêncio, pausa, processamento ou ausência temporária de resposta
 * com desconexão, e SEM inventar API ou endpoint privado do ChatGPT.
 */

export type CallState =
  | 'inativa'
  | 'conectando'
  | 'ativa'
  | 'reconectando'
  | 'desconectada'
  | 'encerramento_intencional'
  | 'desconhecido';

export type CallEventSource =
  | 'official_extension'
  | 'network_observer'
  | 'audio_device_observer'
  | 'window_lifecycle'
  | 'user_action'
  | 'synthetic_test';

export type CallEventType =
  | 'call_connecting'
  | 'call_active'
  | 'call_reconnecting'
  | 'window_closed'
  | 'network_lost'
  | 'network_restored'
  | 'mic_lost'
  | 'mic_restored'
  | 'silence_or_pause'
  | 'processing_delay'
  | 'no_response_timeout'
  | 'heartbeat'
  | 'page_unloading'
  | 'user_hangup'
  | 'signal_unavailable'
  | 'user_acknowledge'
  | 'user_reopen_call'
  | 'reset_inactive';

export type AlertSoundKind = 'disconnected' | 'reconnected' | 'unknown_warning';

export interface CallEvent {
  type: CallEventType;
  source: CallEventSource;
  timestampMs: number;
  detail?: string;
}

export interface CallAlertBanner {
  title: string;
  body: string;
  urgency: 'critical' | 'warning' | 'info';
  actionLabel?: 'Reabrir chamada';
  persistent: boolean;
  acknowledged: boolean;
}

export interface CallMonitorSnapshot {
  state: CallState;
  lastEventType: CallEventType | null;
  lastEventSource: CallEventSource | null;
  lastCauseLabel: string;
  disconnectReason: 'window_closed' | 'network_lost' | 'mic_lost' | 'unknown' | null;
  networkAvailable: boolean;
  micAvailable: boolean;
  alertBanner: CallAlertBanner | null;
  lastAlertAtMs: number | null;
  lastAlertSound: AlertSoundKind | null;
  requestForeground: boolean;
}

export interface CallMonitorOptions {
  alertsEnabled: boolean;
  cooldownSeconds: number;
  bringToFrontOnDisconnect: boolean;
}

export interface CallTransitionResult {
  snapshot: CallMonitorSnapshot;
  shouldPlaySound: AlertSoundKind | null;
  shouldNotify: boolean;
  shouldRequestFocus: boolean;
  reason: string;
  deduplicated: boolean;
}

export const CALL_STATE_LABEL: Record<CallState, string> = {
  inativa: 'Chamada inativa',
  conectando: 'Conectando',
  ativa: 'Ativa',
  reconectando: 'Reconectando',
  desconectada: 'Desconectada',
  encerramento_intencional: 'Encerramento intencional',
  desconhecido: 'Estado desconhecido',
};

export const INITIAL_CALL_SNAPSHOT: CallMonitorSnapshot = {
  state: 'inativa',
  lastEventType: null,
  lastEventSource: null,
  lastCauseLabel: 'Aguardando início da chamada no cliente oficial.',
  disconnectReason: null,
  networkAvailable: true,
  micAvailable: true,
  alertBanner: null,
  lastAlertAtMs: null,
  lastAlertSound: null,
  requestForeground: false,
};

function isCallPotentiallyLive(state: CallState): boolean {
  return state === 'ativa' || state === 'conectando' || state === 'reconectando' || state === 'desconhecido';
}

function canEmitAlarm(snapshot: CallMonitorSnapshot, nowMs: number, options: CallMonitorOptions): boolean {
  if (!options.alertsEnabled) return false;
  if (snapshot.lastAlertAtMs === null) return true;
  const cooldownMs = Math.max(3, options.cooldownSeconds) * 1000;
  return nowMs - snapshot.lastAlertAtMs >= cooldownMs;
}

export function transitionCallMonitor(
  current: CallMonitorSnapshot,
  event: CallEvent,
  options: CallMonitorOptions,
): CallTransitionResult {
  const baseNoAlert = (
    next: CallMonitorSnapshot,
    reason: string,
    deduplicated = false,
  ): CallTransitionResult => ({
    snapshot: { ...next, requestForeground: false },
    shouldPlaySound: null,
    shouldNotify: false,
    shouldRequestFocus: false,
    reason,
    deduplicated,
  });

  // 1. Silêncio, pausa, processamento, heartbeat e pagehide NUNCA indicam queda
  if (
    event.type === 'silence_or_pause' ||
    event.type === 'processing_delay' ||
    event.type === 'no_response_timeout' ||
    event.type === 'heartbeat' ||
    event.type === 'page_unloading'
  ) {
    const labelMap: Record<typeof event.type, string> = {
      silence_or_pause: 'Silêncio ou pausa observados — chamada preservada.',
      processing_delay: 'Processamento em andamento — não é perda de conexão.',
      no_response_timeout: 'Ausência temporária de resposta — não é perda confirmada de conexão.',
      heartbeat: current.lastCauseLabel,
      page_unloading: 'Aba oficial recarregando ou navegando; aguardando sinal.',
    };
    return baseNoAlert(
      {
        ...current,
        lastEventType: event.type,
        lastEventSource: event.source,
        lastCauseLabel: event.detail || labelMap[event.type],
      },
      labelMap[event.type],
    );
  }

  // 2. Reconhecimento explícito do alerta pelo usuário
  if (event.type === 'user_acknowledge') {
    return baseNoAlert(
      {
        ...current,
        lastEventType: event.type,
        lastEventSource: event.source,
        alertBanner: current.alertBanner ? { ...current.alertBanner, acknowledged: true, persistent: false } : null,
      },
      'Alerta reconhecido pelo usuário.',
    );
  }

  // 3. Reabrir chamada apenas encaminha ao cliente oficial (nunca inicia chamada automaticamente)
  if (event.type === 'user_reopen_call') {
    return baseNoAlert(
      {
        ...current,
        state: 'inativa',
        lastEventType: event.type,
        lastEventSource: event.source,
        lastCauseLabel: 'Cliente oficial aberto para o usuário reconectar manualmente.',
        alertBanner: null,
      },
      'Encaminhado ao cliente oficial sem iniciar chamada automaticamente.',
    );
  }

  if (event.type === 'reset_inactive') {
    return baseNoAlert(
      {
        ...INITIAL_CALL_SNAPSHOT,
        networkAvailable: current.networkAvailable,
        micAvailable: current.micAvailable,
        lastEventType: event.type,
        lastEventSource: event.source,
      },
      'Monitor retornado para chamada inativa.',
    );
  }

  // 4. Encerramento voluntário nunca dispara alarme de falha
  if (event.type === 'user_hangup') {
    return baseNoAlert(
      {
        ...current,
        state: 'encerramento_intencional',
        disconnectReason: null,
        lastEventType: event.type,
        lastEventSource: event.source,
        lastCauseLabel: 'Chamada encerrada voluntariamente pelo usuário.',
        alertBanner: null,
      },
      'Encerramento voluntário: nenhum alarme de falha emitido.',
    );
  }

  // 5. Início / conexão
  if (event.type === 'call_connecting') {
    if (current.state === 'conectando') {
      return baseNoAlert(current, 'Evento conectando duplicado ignorado.', true);
    }
    return baseNoAlert(
      {
        ...current,
        state: 'conectando',
        disconnectReason: null,
        lastEventType: event.type,
        lastEventSource: event.source,
        lastCauseLabel: event.detail || 'Conectando à chamada oficial.',
        alertBanner: null,
      },
      'Transição para conectando.',
    );
  }

  // 6. Retorno de rede ou microfone
  if (event.type === 'network_restored') {
    const wasLostByNetwork = current.state === 'desconectada' && current.disconnectReason === 'network_lost';
    const nextSnap: CallMonitorSnapshot = {
      ...current,
      networkAvailable: true,
      lastEventType: event.type,
      lastEventSource: event.source,
      lastCauseLabel: event.detail || 'Conectividade de rede restaurada.',
    };
    if (!wasLostByNetwork) {
      return baseNoAlert(nextSnap, 'Rede restaurada.');
    }
    const play = options.alertsEnabled ? 'reconnected' : null;
    return {
      snapshot: {
        ...nextSnap,
        state: 'reconectando',
        alertBanner: {
          title: 'Rede restaurada',
          body: 'Verifique ou reabra a chamada no cliente oficial.',
          urgency: 'info',
          actionLabel: 'Reabrir chamada',
          persistent: false,
          acknowledged: false,
        },
        lastAlertAtMs: play ? event.timestampMs : current.lastAlertAtMs,
        lastAlertSound: play ?? current.lastAlertSound,
        requestForeground: false,
      },
      shouldPlaySound: play,
      shouldNotify: Boolean(play),
      shouldRequestFocus: false,
      reason: 'Rede restaurada após queda durante chamada.',
      deduplicated: false,
    };
  }

  if (event.type === 'mic_restored') {
    return baseNoAlert(
      {
        ...current,
        micAvailable: true,
        lastEventType: event.type,
        lastEventSource: event.source,
        lastCauseLabel: event.detail || 'Dispositivo de microfone disponível novamente.',
      },
      'Microfone restaurado.',
    );
  }

  // 7. Chamada ativa / reconexão confirmada
  if (event.type === 'call_active') {
    if (current.state === 'ativa') {
      return baseNoAlert(current, 'Evento ativa duplicado ignorado.', true);
    }
    const recoveredFromDrop =
      current.state === 'desconectada' || current.state === 'reconectando' || current.state === 'desconhecido';
    const play: AlertSoundKind | null = recoveredFromDrop && options.alertsEnabled ? 'reconnected' : null;
    return {
      snapshot: {
        ...current,
        state: 'ativa',
        disconnectReason: null,
        lastEventType: event.type,
        lastEventSource: event.source,
        lastCauseLabel: recoveredFromDrop
          ? 'Reconexão confirmada na chamada oficial.'
          : event.detail || 'Chamada ativa confirmada.',
        alertBanner: recoveredFromDrop
          ? {
              title: 'Chamada reconectada',
              body: 'A conexão com a chamada oficial foi restabelecida.',
              urgency: 'info',
              persistent: false,
              acknowledged: false,
            }
          : null,
        lastAlertAtMs: play ? event.timestampMs : current.lastAlertAtMs,
        lastAlertSound: play ?? current.lastAlertSound,
        requestForeground: false,
      },
      shouldPlaySound: play,
      shouldNotify: recoveredFromDrop && options.alertsEnabled,
      shouldRequestFocus: false,
      reason: recoveredFromDrop ? 'Reconexão confirmada.' : 'Chamada ativa.',
      deduplicated: false,
    };
  }

  if (event.type === 'call_reconnecting') {
    if (current.state === 'reconectando') {
      return baseNoAlert(current, 'Evento reconectando duplicado ignorado.', true);
    }
    return baseNoAlert(
      {
        ...current,
        state: 'reconectando',
        lastEventType: event.type,
        lastEventSource: event.source,
        lastCauseLabel: event.detail || 'Cliente oficial tentando reconectar.',
        alertBanner: {
          title: 'Reconectando chamada',
          body: 'Aguardando confirmação da conexão pelo cliente oficial.',
          urgency: 'warning',
          persistent: true,
          acknowledged: false,
        },
      },
      'Transição para reconectando.',
    );
  }

  // 8. Perda de dispositivo de entrada (evento distinto de queda de rede)
  if (event.type === 'mic_lost') {
    const nextBase: CallMonitorSnapshot = {
      ...current,
      micAvailable: false,
      lastEventType: event.type,
      lastEventSource: event.source,
      lastCauseLabel: event.detail || 'Microfone indisponível ou desconectado.',
    };
    if (current.state === 'desconectada' && current.disconnectReason === 'mic_lost') {
      return baseNoAlert(nextBase, 'Perda de microfone já sinalizada.', true);
    }
    if (!isCallPotentiallyLive(current.state)) {
      return baseNoAlert(nextBase, 'Perda de microfone registrada fora de chamada ativa.');
    }
    const allow = canEmitAlarm(current, event.timestampMs, options);
    const play: AlertSoundKind | null = allow ? 'disconnected' : null;
    return {
      snapshot: {
        ...nextBase,
        state: 'desconectada',
        disconnectReason: 'mic_lost',
        alertBanner: {
          title: 'Microfone desconectado',
          body: 'O dispositivo de entrada foi perdido durante a chamada ativa. Verifique o áudio ou reabra a chamada.',
          urgency: 'critical',
          actionLabel: 'Reabrir chamada',
          persistent: true,
          acknowledged: false,
        },
        lastAlertAtMs: play ? event.timestampMs : current.lastAlertAtMs,
        lastAlertSound: play ?? current.lastAlertSound,
        requestForeground: allow && options.bringToFrontOnDisconnect,
      },
      shouldPlaySound: play,
      shouldNotify: allow,
      shouldRequestFocus: allow && options.bringToFrontOnDisconnect,
      reason: 'Perda de dispositivo de entrada durante chamada ativa.',
      deduplicated: false,
    };
  }

  // 9. Perda de rede ou fechamento da janela durante chamada ativa
  if (event.type === 'network_lost' || event.type === 'window_closed') {
    const reasonKey = event.type === 'network_lost' ? 'network_lost' : 'window_closed';
    const nextBase: CallMonitorSnapshot = {
      ...current,
      networkAvailable: event.type === 'network_lost' ? false : current.networkAvailable,
      lastEventType: event.type,
      lastEventSource: event.source,
      lastCauseLabel:
        event.detail ||
        (reasonKey === 'network_lost'
          ? 'Perda de conectividade de rede detectada.'
          : 'Janela dedicada da chamada foi encerrada.'),
    };

    if (current.state === 'desconectada' && current.disconnectReason === reasonKey) {
      return baseNoAlert(nextBase, 'Desconexão já sinalizada; suprimindo repetição.', true);
    }
    if (!isCallPotentiallyLive(current.state)) {
      return baseNoAlert(nextBase, `${reasonKey} registrado fora de chamada ativa.`);
    }

    const allow = canEmitAlarm(current, event.timestampMs, options);
    const play: AlertSoundKind | null = allow ? 'disconnected' : null;
    return {
      snapshot: {
        ...nextBase,
        state: 'desconectada',
        disconnectReason: reasonKey,
        alertBanner: {
          title: 'Chamada desconectada',
          body:
            reasonKey === 'network_lost'
              ? 'Perda real de rede confirmada durante a chamada ativa.'
              : 'A janela oficial da chamada foi fechada enquanto a chamada estava ativa.',
          urgency: 'critical',
          actionLabel: 'Reabrir chamada',
          persistent: true,
          acknowledged: false,
        },
        lastAlertAtMs: play ? event.timestampMs : current.lastAlertAtMs,
        lastAlertSound: play ?? current.lastAlertSound,
        requestForeground: allow && options.bringToFrontOnDisconnect,
      },
      shouldPlaySound: play,
      shouldNotify: allow,
      shouldRequestFocus: allow && options.bringToFrontOnDisconnect,
      reason: reasonKey === 'network_lost' ? 'Perda real de rede.' : 'Encerramento da janela oficial.',
      deduplicated: false,
    };
  }

  // 10. Estado desconhecido durante chamada ativa: nunca afirma desconexão comprovada
  if (event.type === 'signal_unavailable') {
    if (!isCallPotentiallyLive(current.state)) {
      return baseNoAlert(
        {
          ...current,
          lastEventType: event.type,
          lastEventSource: event.source,
          lastCauseLabel: event.detail || 'Sinal de estado da chamada indisponível.',
        },
        'Sinal indisponível fora de chamada ativa.',
      );
    }
    if (current.state === 'desconhecido') {
      return baseNoAlert(current, 'Aviso de estado desconhecido já exibido.', true);
    }
    const allow = canEmitAlarm(current, event.timestampMs, options);
    const play: AlertSoundKind | null = allow ? 'unknown_warning' : null;
    return {
      snapshot: {
        ...current,
        state: 'desconhecido',
        disconnectReason: 'unknown',
        lastEventType: event.type,
        lastEventSource: event.source,
        lastCauseLabel: event.detail || 'Sinal do cliente oficial indisponível; estado não pôde ser confirmado.',
        alertBanner: {
          title: 'Não foi possível confirmar a conexão',
          body: 'O sinal observável da chamada ficou indisponível. Verifique o cliente oficial sem assumir queda confirmada.',
          urgency: 'warning',
          actionLabel: 'Reabrir chamada',
          persistent: true,
          acknowledged: false,
        },
        lastAlertAtMs: play ? event.timestampMs : current.lastAlertAtMs,
        lastAlertSound: play ?? current.lastAlertSound,
        requestForeground: false,
      },
      shouldPlaySound: play,
      shouldNotify: allow,
      shouldRequestFocus: false,
      reason: 'Estado desconhecido durante chamada ativa.',
      deduplicated: false,
    };
  }

  return baseNoAlert(current, 'Evento ignorado.');
}
