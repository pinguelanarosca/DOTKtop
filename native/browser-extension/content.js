/**
 * DOTKtop — Observador read-only para https://chatgpt.com/*.
 *
 * Limites estritos de segurança:
 * - NÃO lê conteúdo de mensagens, títulos de conversa ou histórico.
 * - NÃO acessa cookies, tokens ou localStorage da sessão.
 * - NÃO chama getUserMedia, NÃO grava áudio nem intercepta tráfego de rede.
 * - Seletores visíveis da chamada oficial seguem contrato observável sujeito
 *   à homologação final com a conta autenticada do usuário.
 */

(function initDotktopCallObserver() {
  if (globalThis.__dotktopObserverInitialized) return;
  globalThis.__dotktopObserverInitialized = true;

  const HANGUP_SELECTOR = [
    'button[data-testid="end-call-button"]',
    'button[data-dot-call-action="hangup"]',
    'button[aria-label*="End call" i]',
    'button[aria-label*="Leave call" i]',
    'button[aria-label*="Encerrar chamada" i]',
    'button[aria-label*="Desligar chamada" i]',
  ].join(', ');

  const CALL_CONTAINER_SELECTOR = [
    '[data-testid="voice-call-panel"]',
    '[data-dot-call-panel="true"]',
    '[role="region"][aria-label*="call" i]',
    '[role="region"][aria-label*="chamada" i]',
  ].join(', ');

  const CONNECTING_SELECTOR = '[data-testid="voice-call-connecting"], [data-dot-call-state="connecting"]';
  const RECONNECTING_SELECTOR = '[data-testid="voice-call-reconnecting"], [data-dot-call-state="reconnecting"]';
  const DISCONNECTED_SELECTOR = '[data-testid="voice-call-disconnected"], [data-dot-call-state="disconnected"]';
  const ACTIVE_SELECTOR = '[data-testid="voice-call-active"], [data-dot-call-state="active"]';

  const SESSION_ID =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `dot-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;

  const PAGE_SCOPE = window.location.pathname.startsWith('/dots') ? '/dots' : '/other';

  let observedCallState = 'inativa'; // inativa | conectando | ativa | reconectando | desconectada | desconhecido | encerramento_intencional
  let pendingHangupUntil = 0;
  let missingSignalTimer = null;
  let lastKnownAudioInputCount = null;
  let heartbeatTimer = null;

  function isElementVisible(el) {
    if (!el || typeof el.getBoundingClientRect !== 'function') return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function findVisible(selector, root = document) {
    const nodes = root.querySelectorAll(selector);
    for (const node of nodes) {
      if (isElementVisible(node)) return node;
    }
    return null;
  }

  function sendToBackground(type, detail) {
    try {
      chrome.runtime.sendMessage({
        type,
        detail: detail || undefined,
        sessionId: SESSION_ID,
        pageScope: PAGE_SCOPE,
        timestampMs: Date.now(),
      });
    } catch {
      // Extensão desconectada ou contexto recarregado
    }
  }

  function clearMissingTimer() {
    if (missingSignalTimer !== null) {
      window.clearTimeout(missingSignalTimer);
      missingSignalTimer = null;
    }
  }

  function updateHeartbeat(live) {
    if (live && heartbeatTimer === null) {
      heartbeatTimer = window.setInterval(() => {
        if (observedCallState === 'ativa' || observedCallState === 'conectando' || observedCallState === 'reconectando') {
          sendToBackground('heartbeat');
        }
      }, 15000);
    } else if (!live && heartbeatTimer !== null) {
      window.clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  }

  function classifyCallDom() {
    const hangupBtn = findVisible(HANGUP_SELECTOR);
    const panel = findVisible(CALL_CONTAINER_SELECTOR);
    const explicitDisconnected = findVisible(DISCONNECTED_SELECTOR);
    if (explicitDisconnected) {
      return { kind: 'call_disconnected', hasControls: Boolean(hangupBtn || panel) };
    }

    const explicitReconnecting = findVisible(RECONNECTING_SELECTOR);
    if (explicitReconnecting) {
      return { kind: 'call_reconnecting', hasControls: true };
    }

    const explicitConnecting = findVisible(CONNECTING_SELECTOR);
    if (explicitConnecting) {
      return { kind: 'call_connecting', hasControls: true };
    }

    const explicitActive = findVisible(ACTIVE_SELECTOR);
    if (explicitActive || hangupBtn) {
      return { kind: 'call_active', hasControls: true };
    }

    if (panel) {
      const statusEl = panel.querySelector('[data-dot-call-status], [role="status"]');
      const statusText = statusEl ? (statusEl.getAttribute('data-dot-call-status') || statusEl.textContent || '').toLowerCase() : '';
      if (statusText.includes('reconnect') || statusText.includes('reconect')) {
        return { kind: 'call_reconnecting', hasControls: true };
      }
      if (statusText.includes('connect') || statusText.includes('conectand')) {
        return { kind: 'call_connecting', hasControls: true };
      }
      if (statusText.includes('disconnect') || statusText.includes('desconect') || statusText.includes('lost') || statusText.includes('perd')) {
        return { kind: 'call_disconnected', hasControls: true };
      }
    }

    return { kind: 'none', hasControls: false };
  }

  function evaluateDomTransition() {
    const signal = classifyCallDom();

    if (signal.kind === 'call_connecting') {
      clearMissingTimer();
      if (observedCallState !== 'conectando') {
        pendingHangupUntil = 0;
        observedCallState = 'conectando';
        updateHeartbeat(true);
        sendToBackground('call_connecting');
      }
      return;
    }

    if (signal.kind === 'call_active') {
      clearMissingTimer();
      if (observedCallState !== 'ativa') {
        pendingHangupUntil = 0;
        observedCallState = 'ativa';
        updateHeartbeat(true);
        sendToBackground('call_active');
      }
      return;
    }

    if (signal.kind === 'call_reconnecting') {
      clearMissingTimer();
      if (observedCallState !== 'reconectando') {
        pendingHangupUntil = 0;
        observedCallState = 'reconectando';
        updateHeartbeat(true);
        sendToBackground('call_reconnecting');
      }
      return;
    }

    if (signal.kind === 'call_disconnected') {
      clearMissingTimer();
      if (observedCallState === 'ativa' || observedCallState === 'conectando' || observedCallState === 'reconectando') {
        observedCallState = 'desconectada';
        updateHeartbeat(false);
        sendToBackground('network_lost', 'Indicador explícito de desconexão na interface da chamada.');
      }
      return;
    }

    // signal.kind === 'none': os controles da chamada não estão visíveis
    const wasLive =
      observedCallState === 'ativa' ||
      observedCallState === 'conectando' ||
      observedCallState === 'reconectando';

    if (!wasLive) return;

    if (Date.now() <= pendingHangupUntil) {
      clearMissingTimer();
      pendingHangupUntil = 0;
      observedCallState = 'encerramento_intencional';
      updateHeartbeat(false);
      sendToBackground('user_hangup');
      return;
    }

    // Debounce de 650ms para não confundir re-render transitório do DOM com perda de sinal
    if (missingSignalTimer === null) {
      missingSignalTimer = window.setTimeout(() => {
        missingSignalTimer = null;
        const recheck = classifyCallDom();
        if (recheck.kind !== 'none') return;
        if (Date.now() <= pendingHangupUntil) {
          pendingHangupUntil = 0;
          observedCallState = 'encerramento_intencional';
          updateHeartbeat(false);
          sendToBackground('user_hangup');
          return;
        }
        if (navigator.onLine === false) {
          observedCallState = 'desconectada';
          updateHeartbeat(false);
          sendToBackground('network_lost', 'Navegador entrou em modo offline após desaparecimento da chamada.');
          return;
        }
        // Não inventar desconexão confirmada: apenas sinal visível desapareceu
        observedCallState = 'desconhecido';
        updateHeartbeat(false);
        sendToBackground('signal_unavailable', 'Controles visíveis da chamada desapareceram sem encerramento voluntário.');
      }, 650);
    }
  }

  function markPotentialHangup(target) {
    if (!target || typeof target.closest !== 'function') return;
    if (target.closest(HANGUP_SELECTOR)) {
      pendingHangupUntil = Date.now() + 3500;
    }
  }

  document.addEventListener('pointerdown', (e) => markPotentialHangup(e.target), true);
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        markPotentialHangup(e.target);
      }
    },
    true,
  );
  document.addEventListener(
    'click',
    (e) => {
      const target = e.target;
      if (target && typeof target.closest === 'function' && target.closest(HANGUP_SELECTOR)) {
        pendingHangupUntil = Date.now() + 3500;
        if (observedCallState === 'ativa' || observedCallState === 'conectando' || observedCallState === 'reconectando' || observedCallState === 'desconhecido') {
          clearMissingTimer();
          observedCallState = 'encerramento_intencional';
          updateHeartbeat(false);
          sendToBackground('user_hangup');
        }
      }
    },
    true,
  );

  window.addEventListener('offline', () => {
    if (observedCallState === 'ativa' || observedCallState === 'conectando' || observedCallState === 'reconectando' || observedCallState === 'desconhecido') {
      observedCallState = 'desconectada';
      updateHeartbeat(false);
      sendToBackground('network_lost', 'Evento offline detectado na aba da chamada.');
    }
  });

  window.addEventListener('online', () => {
    sendToBackground('network_restored', 'Evento online detectado na aba.');
    window.setTimeout(evaluateDomTransition, 300);
  });

  // pagehide NÃO confirma queda (pode ser reload/navegação); reporta transição incerta
  window.addEventListener('pagehide', () => {
    const wasLive =
      observedCallState === 'ativa' ||
      observedCallState === 'conectando' ||
      observedCallState === 'reconectando';
    if (wasLive && Date.now() > pendingHangupUntil) {
      updateHeartbeat(false);
      sendToBackground('page_unloading', 'Aba recarregada ou navegou durante chamada.');
    }
  });

  // Observação passiva de dispositivos de entrada (SEM getUserMedia e SEM captura de áudio)
  async function checkAudioInputDevices() {
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.enumerateDevices !== 'function') return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const inputs = devices.filter((d) => d.kind === 'audioinput');
      if (lastKnownAudioInputCount !== null && lastKnownAudioInputCount > 0 && inputs.length === 0) {
        sendToBackground('mic_lost', 'Nenhum dispositivo de entrada de áudio disponível.');
      } else if (lastKnownAudioInputCount === 0 && inputs.length > 0) {
        sendToBackground('mic_restored', 'Dispositivo de entrada de áudio detectado novamente.');
      }
      lastKnownAudioInputCount = inputs.length;
    } catch {
      // Sem permissão ou API indisponível — nunca inferir erro como queda
    }
  }

  if (navigator.mediaDevices && typeof navigator.mediaDevices.addEventListener === 'function') {
    void checkAudioInputDevices();
    navigator.mediaDevices.addEventListener('devicechange', () => {
      void checkAudioInputDevices();
    });
  }

  const observer = new MutationObserver(() => {
    evaluateDomTransition();
  });

  function startObserver() {
    if (!document.body) return;
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['aria-label', 'data-dot-call-state', 'data-dot-call-status', 'class', 'hidden', 'style'],
    });
    evaluateDomTransition();
  }

  if (document.body) {
    startObserver();
  } else {
    document.addEventListener('DOMContentLoaded', startObserver, { once: true });
  }

  // Exposição apenas de diagnóstico read-only para testes de fixture DOM
  globalThis.__dotktopDomProbe = {
    classifyCallDom,
    evaluateDomTransition,
    getSessionId: () => SESSION_ID,
    getObservedState: () => observedCallState,
  };
})();
