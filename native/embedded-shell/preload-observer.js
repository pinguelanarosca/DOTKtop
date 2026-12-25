/**
 * ARQUIVO GERADO POR scripts/sync-observer.mjs a partir de ../browser-extension/content.js.
 * NÃO edite manualmente — edite content.js e execute: npm run sync-observer.
 *
 * Preload sandbox-safe do DOTKtop para a WebContentsView oficial https://chatgpt.com/*.
 * Mantém contextIsolation=true e nodeIntegration=false: o shim chrome.runtime existe
 * exclusivamente no escopo isolado do preload (nunca é exposto à página chatgpt.com).
 */
(function attachDotktopEmbeddedBridge() {
  if (typeof require === 'function') {
    try {
      const { ipcRenderer } = require('electron');
      const listeners = [];
      const shimChrome = {
        runtime: {
          sendMessage(msg) {
            try {
              ipcRenderer.send('dotktop:observer-event', msg);
            } catch {
              // canal fechado durante encerramento
            }
          },
          onMessage: {
            addListener(fn) {
              if (typeof fn === 'function') listeners.push(fn);
            },
          },
        },
      };
      // Disponível somente no mundo isolado do preload (sandbox)
      globalThis.__dotktopEmbeddedChrome = shimChrome;
      ipcRenderer.on('dotktop:observer-command', (_evt, cmd) => {
        for (const fn of listeners) {
          try {
            fn(cmd, { id: 'dotktop-embedded' }, (reply) => {
              if (cmd && cmd.requestId) {
                ipcRenderer.send('dotktop:observer-reply', { requestId: cmd.requestId, reply });
              }
            });
          } catch {
            // erro isolado do listener
          }
        }
      });
    } catch {
      // Ambiente de fixture/teste sem módulo electron: usa globalThis.chrome pré-definido
    }
  }
})();

/* DOTKTOP_SHARED_OBSERVER_BEGIN */
const chrome = globalThis.__dotktopEmbeddedChrome || globalThis.chrome;
/**
 * DOTKtop — Observador read-only para https://chatgpt.com/*.
 *
 * Implementação 04:
 * - Classificação estrita: estados explícitos primeiro, desconexão antes de conexão
 *   (regex com fronteira de palavra — evita "disconnect" casar com "connect").
 * - Botão de desligar isolado nunca prova chamada ativa se houver estado explícito de transição/queda.
 * - Observação restrita de characterData/atributos apenas dentro de contêineres/status de chamada
 *   (jamais lê mensagens do chat, histórico, cookies, tokens ou áudio).
 * - Clique em encerrar marca intenção pendente; só confirma user_hangup quando a interface
 *   realmente remover os controles ou confirmar término (clique abortado mantém a chamada).
 * - Escopo SPA dinâmico (/dots vs /other + conversationKey sem query/hash).
 * - Comando attempt_reconnect opcional: aciona apenas controle oficial visível/habilitado
 *   na mesma conversa, sem recarregar página nem simular sucesso.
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

  const RECONNECT_BTN_SELECTOR = [
    'button[data-testid="reconnect-call-button"]',
    'button[data-testid="retry-call-button"]',
    'button[data-dot-call-action="reconnect"]',
    'button[aria-label*="Reconnect" i]',
    'button[aria-label*="Reconectar" i]',
    'button[aria-label*="Try again" i]',
    'button[aria-label*="Tentar novamente" i]',
  ].join(', ');

  const START_CALL_BTN_SELECTOR = [
    'button[data-testid="start-voice-call-button"]',
    'button[data-dot-call-action="start-call"]',
    'button[aria-label*="Start voice" i]',
    'button[aria-label*="Start call" i]',
    'button[aria-label*="Iniciar chamada" i]',
  ].join(', ');

  const CALL_CONTAINER_SELECTOR = [
    '[data-testid="voice-call-panel"]',
    '[data-dot-call-panel="true"]',
    '[role="region"][aria-label*="call" i]',
    '[role="region"][aria-label*="chamada" i]',
  ].join(', ');

  const STATUS_NODE_SELECTOR = [
    '[data-dot-call-status]',
    '[data-testid="voice-call-status"]',
    '[role="status"]',
  ].join(', ');

  const DISCONNECTED_SELECTOR = '[data-testid="voice-call-disconnected"], [data-dot-call-state="disconnected"]';
  const RECONNECTING_SELECTOR = '[data-testid="voice-call-reconnecting"], [data-dot-call-state="reconnecting"]';
  const CONNECTING_SELECTOR = '[data-testid="voice-call-connecting"], [data-dot-call-state="connecting"]';
  const ACTIVE_SELECTOR = '[data-testid="voice-call-active"], [data-dot-call-state="active"]';

  const AUTH_ERR_SELECTOR = '[data-dot-call-error="auth"], [data-testid="auth-required-banner"]';
  const RATE_LIMIT_SELECTOR = '[data-dot-call-error="rate_limit"], [data-testid="rate-limit-banner"]';
  const SERVICE_ERR_SELECTOR = '[data-dot-call-error="service_unavailable"], [data-testid="service-unavailable-banner"]';

  const RE_DISCONNECTED = /\b(disconnect\w*|desconect\w*|call ended|chamada encerrada|lost connection|conex[ãa]o perdida|offline|failed|falhou)\b/i;
  const RE_RECONNECTING = /\b(reconnect\w*|reconect\w*)\b/i;
  const RE_CONNECTING = /\b(connecting|conectando|calling|chamando|ringing|tocando)\b/i;
  const RE_ACTIVE = /\b(connected|conectad[oa]|active|in call|em chamada|live|ativa)\b/i;

  const RE_AUTH_ERR = /\b(sign in|log in|session expired|unauthorized|fazer login|sess[ãa]o expirada|erro de autentica[çc][ãa]o)\b/i;
  const RE_RATE_LIMIT = /\b(rate limit|usage limit|too many requests|limite de uso|limite atingido)\b/i;
  const RE_SERVICE_ERR = /\b(service unavailable|server error|indispon[ií]vel|tente novamente mais tarde)\b/i;

  const SESSION_ID =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `dot-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;

  function getCurrentPageScope() {
    const p = window.location.pathname || '/';
    return p === '/dots' || p.startsWith('/dots/') ? '/dots' : '/other';
  }

  function getCurrentConversationKey() {
    const p = (window.location.pathname || '/').replace(/\/+$/, '') || '/';
    return p;
  }

  let currentPageScope = getCurrentPageScope();
  let currentConversationKey = getCurrentConversationKey();
  let observedCallState = 'inativa'; // inativa | conectando | ativa | reconectando | desconectada | desconhecido | encerramento_intencional
  let pendingHangupUntil = 0;
  let pendingHangupTimer = null;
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

  function findVisibleEnabledButton(selector) {
    const nodes = document.querySelectorAll(selector);
    for (const node of nodes) {
      if (isElementVisible(node) && !node.disabled && node.getAttribute('aria-disabled') !== 'true') {
        return node;
      }
    }
    return null;
  }

  function detectErrorKind(panel) {
    if (findVisible(AUTH_ERR_SELECTOR)) return 'auth_error';
    if (findVisible(RATE_LIMIT_SELECTOR)) return 'rate_limit';
    if (findVisible(SERVICE_ERR_SELECTOR)) return 'service_unavailable';
    if (panel) {
      const statusNodes = panel.querySelectorAll(STATUS_NODE_SELECTOR);
      for (const el of statusNodes) {
        if (!isElementVisible(el)) continue;
        const txt = `${el.getAttribute('data-dot-call-status') || ''} ${el.textContent || ''}`;
        if (RE_AUTH_ERR.test(txt)) return 'auth_error';
        if (RE_RATE_LIMIT.test(txt)) return 'rate_limit';
        if (RE_SERVICE_ERR.test(txt)) return 'service_unavailable';
      }
    }
    return null;
  }

  function hasRecoveryControl() {
    return Boolean(findVisibleEnabledButton(RECONNECT_BTN_SELECTOR) || findVisibleEnabledButton(START_CALL_BTN_SELECTOR));
  }

  function syncSpaLocation() {
    const nextScope = getCurrentPageScope();
    const nextConv = getCurrentConversationKey();
    const changed = nextScope !== currentPageScope || nextConv !== currentConversationKey;
    currentPageScope = nextScope;
    currentConversationKey = nextConv;
    if (changed) {
      sendToBackground('scope_changed', `Escopo atualizado para ${nextConv}`);
    }
    return changed;
  }

  function sendToBackground(type, detail, extra) {
    try {
      chrome.runtime.sendMessage({
        type,
        detail: detail || undefined,
        sessionId: SESSION_ID,
        pageScope: currentPageScope,
        conversationKey: currentConversationKey,
        hasReconnectControl: hasRecoveryControl(),
        timestampMs: Date.now(),
        ...(extra || {}),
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

  function clearPendingHangup() {
    pendingHangupUntil = 0;
    if (pendingHangupTimer !== null) {
      window.clearTimeout(pendingHangupTimer);
      pendingHangupTimer = null;
    }
  }

  function updateHeartbeat(live) {
    if (live && heartbeatTimer === null) {
      heartbeatTimer = window.setInterval(() => {
        if (observedCallState === 'ativa' || observedCallState === 'conectando' || observedCallState === 'reconectando') {
          syncSpaLocation();
          sendToBackground('heartbeat');
        }
      }, 15000);
    } else if (!live && heartbeatTimer !== null) {
      window.clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  }

  function classifyStatusText(rawText) {
    const text = (rawText || '').trim();
    if (!text) return null;
    // Ordem estrita: desconexão -> reconectando -> conectando -> ativa
    if (RE_DISCONNECTED.test(text)) return 'call_disconnected';
    if (RE_RECONNECTING.test(text)) return 'call_reconnecting';
    if (RE_CONNECTING.test(text)) return 'call_connecting';
    if (RE_ACTIVE.test(text)) return 'call_active';
    return null;
  }

  function classifyCallDom() {
    const hangupBtn = findVisible(HANGUP_SELECTOR);
    const panel = findVisible(CALL_CONTAINER_SELECTOR);
    const errorKind = detectErrorKind(panel);
    const canRecover = hasRecoveryControl();

    if (errorKind === 'auth_error' || errorKind === 'rate_limit' || errorKind === 'service_unavailable') {
      return {
        kind: errorKind,
        hasControls: Boolean(hangupBtn || panel),
        errorKind,
        hasReconnectControl: canRecover,
      };
    }

    // 1. Estados explícitos por atributo/testid (desconexão sempre tem prioridade)
    if (findVisible(DISCONNECTED_SELECTOR)) {
      return { kind: 'call_disconnected', hasControls: Boolean(hangupBtn || panel), errorKind: null, hasReconnectControl: canRecover };
    }
    if (findVisible(RECONNECTING_SELECTOR)) {
      return { kind: 'call_reconnecting', hasControls: true, errorKind: null, hasReconnectControl: canRecover };
    }
    if (findVisible(CONNECTING_SELECTOR)) {
      return { kind: 'call_connecting', hasControls: true, errorKind: null, hasReconnectControl: canRecover };
    }

    // 2. Texto/status explícito dentro do painel de chamada (antes de usar hangupBtn como prova)
    if (panel) {
      const statusNodes = panel.querySelectorAll(STATUS_NODE_SELECTOR);
      for (const statusEl of statusNodes) {
        if (!isElementVisible(statusEl)) continue;
        const raw = `${statusEl.getAttribute('data-dot-call-status') || ''} ${statusEl.textContent || ''}`;
        const textKind = classifyStatusText(raw);
        if (textKind) {
          return {
            kind: textKind,
            hasControls: true,
            errorKind: null,
            hasReconnectControl: canRecover,
          };
        }
      }
    }

    // 3. Apenas se não houver estado explícito conflitante, aceitar indicador ativo ou botão de desligar
    if (findVisible(ACTIVE_SELECTOR) || hangupBtn) {
      return { kind: 'call_active', hasControls: true, errorKind: null, hasReconnectControl: canRecover };
    }

    return { kind: 'none', hasControls: false, errorKind: null, hasReconnectControl: canRecover };
  }

  function evaluateDomTransition(forceEmit = false) {
    syncSpaLocation();
    const signal = classifyCallDom();

    if (signal.kind === 'auth_error' || signal.kind === 'rate_limit' || signal.kind === 'service_unavailable') {
      clearMissingTimer();
      clearPendingHangup();
      if (forceEmit || observedCallState !== 'desconectada') {
        observedCallState = 'desconectada';
        updateHeartbeat(false);
        const detailMap = {
          auth_error: 'Erro de autenticação ou sessão expirada detectado no cliente oficial.',
          rate_limit: 'Limite de uso ou taxa atingido no cliente oficial.',
          service_unavailable: 'Serviço de chamada indisponível no cliente oficial.',
        };
        sendToBackground(signal.kind, detailMap[signal.kind], { errorKind: signal.kind });
      }
      return;
    }

    if (signal.kind === 'call_connecting') {
      clearMissingTimer();
      if (forceEmit || observedCallState !== 'conectando') {
        observedCallState = 'conectando';
        updateHeartbeat(true);
        sendToBackground('call_connecting');
      }
      return;
    }

    if (signal.kind === 'call_active') {
      clearMissingTimer();
      if (forceEmit || observedCallState !== 'ativa') {
        observedCallState = 'ativa';
        updateHeartbeat(true);
        sendToBackground('call_active');
      }
      return;
    }

    if (signal.kind === 'call_reconnecting') {
      clearMissingTimer();
      if (forceEmit || observedCallState !== 'reconectando') {
        observedCallState = 'reconectando';
        updateHeartbeat(true);
        sendToBackground('call_reconnecting');
      }
      return;
    }

    if (signal.kind === 'call_disconnected') {
      clearMissingTimer();
      const wasLive =
        observedCallState === 'ativa' ||
        observedCallState === 'conectando' ||
        observedCallState === 'reconectando';
      if (Date.now() <= pendingHangupUntil) {
        clearPendingHangup();
        observedCallState = 'encerramento_intencional';
        updateHeartbeat(false);
        sendToBackground('user_hangup', 'Encerramento voluntário confirmado pela interface da chamada.');
        return;
      }
      if (wasLive || (forceEmit && observedCallState === 'desconectada')) {
        observedCallState = 'desconectada';
        updateHeartbeat(false);
        sendToBackground('call_disconnected', 'Indicador explícito de desconexão na interface da chamada.');
      }
      return;
    }

    // signal.kind === 'none': os controles da chamada não estão visíveis
    const wasLive =
      observedCallState === 'ativa' ||
      observedCallState === 'conectando' ||
      observedCallState === 'reconectando';

    if (!wasLive) {
      if (forceEmit) {
        sendToBackground('observer_state', `Estado atual: ${observedCallState}`, { observedState: observedCallState });
      }
      return;
    }

    if (Date.now() <= pendingHangupUntil) {
      clearMissingTimer();
      clearPendingHangup();
      observedCallState = 'encerramento_intencional';
      updateHeartbeat(false);
      sendToBackground('user_hangup', 'Controles da chamada encerrados após ação voluntária.');
      return;
    }

    // Debounce de 650ms para não confundir re-render transitório do DOM com perda de sinal
    if (missingSignalTimer === null) {
      missingSignalTimer = window.setTimeout(() => {
        missingSignalTimer = null;
        const recheck = classifyCallDom();
        if (recheck.kind !== 'none') {
          evaluateDomTransition();
          return;
        }
        if (Date.now() <= pendingHangupUntil) {
          clearPendingHangup();
          observedCallState = 'encerramento_intencional';
          updateHeartbeat(false);
          sendToBackground('user_hangup', 'Controles da chamada encerrados após ação voluntária.');
          return;
        }
        if (navigator.onLine === false) {
          observedCallState = 'desconectada';
          updateHeartbeat(false);
          sendToBackground('network_lost', 'Navegador em modo offline após desaparecimento da chamada.');
          return;
        }
        observedCallState = 'desconhecido';
        updateHeartbeat(false);
        sendToBackground('signal_unavailable', 'Controles visíveis da chamada desapareceram sem encerramento voluntário.');
      }, 650);
    }
  }

  function markHangupIntent(target) {
    if (!target || typeof target.closest !== 'function') return;
    if (!target.closest(HANGUP_SELECTOR)) return;
    pendingHangupUntil = Date.now() + 4000;
    if (pendingHangupTimer !== null) {
      window.clearTimeout(pendingHangupTimer);
    }
    // Se os controles ainda estiverem visíveis após o prazo, clique foi abortado/cancelado
    pendingHangupTimer = window.setTimeout(() => {
      pendingHangupTimer = null;
      if (Date.now() > pendingHangupUntil) {
        pendingHangupUntil = 0;
        evaluateDomTransition();
      }
    }, 4100);
  }

  document.addEventListener('pointerdown', (e) => markHangupIntent(e.target), true);
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        markHangupIntent(e.target);
      }
    },
    true,
  );
  // Click apenas reforça intenção pendente — confirmação só ocorre quando a UI encerrar/desaparecer
  document.addEventListener('click', (e) => markHangupIntent(e.target), true);

  window.addEventListener('offline', () => {
    if (observedCallState === 'ativa' || observedCallState === 'conectando' || observedCallState === 'reconectando' || observedCallState === 'desconhecido') {
      observedCallState = 'desconectada';
      updateHeartbeat(false);
      sendToBackground('network_lost', 'Evento offline detectado na aba da chamada.');
    }
  });

  window.addEventListener('online', () => {
    sendToBackground('network_restored', 'Conectividade do navegador restabelecida; aguardando confirmação real da chamada.');
    window.setTimeout(() => evaluateDomTransition(), 300);
  });

  window.addEventListener('popstate', () => {
    syncSpaLocation();
    evaluateDomTransition();
  });
  window.addEventListener('hashchange', () => {
    syncSpaLocation();
    evaluateDomTransition();
  });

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

  function isRelevantMutation(mutation) {
    if (mutation.type !== 'characterData') return true;
    const node = mutation.target;
    const el = node && node.nodeType === 1 ? node : node && node.parentElement;
    if (!el || typeof el.closest !== 'function') return false;
    return Boolean(el.closest(`${CALL_CONTAINER_SELECTOR}, ${STATUS_NODE_SELECTOR}`));
  }

  function executeRecoveryAttempt(expectedConversationKey) {
    syncSpaLocation();
    if (expectedConversationKey && expectedConversationKey !== currentConversationKey) {
      return { ok: false, reason: 'conversation_changed' };
    }
    const current = classifyCallDom();
    if (current.kind === 'call_active' || current.kind === 'call_connecting' || current.kind === 'call_reconnecting') {
      return { ok: false, reason: 'already_live_or_connecting' };
    }
    if (current.errorKind) {
      return { ok: false, reason: current.errorKind };
    }
    const btn = findVisibleEnabledButton(RECONNECT_BTN_SELECTOR) || findVisibleEnabledButton(START_CALL_BTN_SELECTOR);
    if (!btn) {
      return { ok: false, reason: 'no_control_available' };
    }
    btn.click();
    return { ok: true, action: btn.getAttribute('data-testid') || btn.getAttribute('data-dot-call-action') || 'official_button' };
  }

  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage && typeof chrome.runtime.onMessage.addListener === 'function') {
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (!msg || typeof msg.cmd !== 'string') return;
      if (msg.cmd === 'reconfirm_state') {
        syncSpaLocation();
        evaluateDomTransition(true);
        sendResponse({
          ok: true,
          sessionId: SESSION_ID,
          pageScope: currentPageScope,
          conversationKey: currentConversationKey,
          observedState: observedCallState,
          hasReconnectControl: hasRecoveryControl(),
        });
        return;
      }
      if (msg.cmd === 'attempt_reconnect') {
        const res = executeRecoveryAttempt(msg.conversationKey);
        sendResponse(res);
        return;
      }
    });
  }

  const observer = new MutationObserver((mutations) => {
    for (const m of mutations) {
      if (isRelevantMutation(m)) {
        evaluateDomTransition();
        return;
      }
    }
  });

  function startObserver() {
    if (!document.body) return;
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['aria-label', 'data-dot-call-state', 'data-dot-call-status', 'data-dot-call-error', 'class', 'hidden', 'style', 'disabled', 'aria-disabled'],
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
    classifyStatusText,
    evaluateDomTransition,
    executeRecoveryAttempt,
    getSessionId: () => SESSION_ID,
    getPageScope: () => currentPageScope,
    getConversationKey: () => currentConversationKey,
    getObservedState: () => observedCallState,
    hasPendingHangup: () => Date.now() <= pendingHangupUntil,
  };
})();

/* DOTKTOP_SHARED_OBSERVER_END */
