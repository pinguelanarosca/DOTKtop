/**
 * DOTKtop — Service worker MV3 (ponte Native Messaging).
 *
 * Implementação 04:
 * - Restringe posse automática da chamada ao escopo oficial /dots (sem /other roubar estado).
 * - Impede transferência silenciosa entre abas; troca exige explicitHandover === true.
 * - Eventos globais (rede/mic) não contaminam o estado se vierem de aba alheia sem posse.
 * - Ao reconectar Native Messaging ou reiniciar o service worker, reconfirma o estado
 *   das abas /dots abertas em vez de esperar a próxima mutação do DOM.
 * - Encaminha comando attempt_reconnect somente à aba/conversa proprietária.
 */

const HOST_NAME = 'org.dotktop.call_monitor';
let nativePort = null;
let activeCallTabId = null;
let activeCallSessionId = null;
let activeConversationKey = null;
let reconnectTimer = null;
const tabSessions = new Map(); // tabId -> { sessionId, pageScope, conversationKey, state, pendingUnloadTimer }

const CALL_CLAIM_EVENTS = new Set(['call_connecting', 'call_active', 'call_reconnecting']);
const GLOBAL_DEVICE_EVENTS = new Set(['network_lost', 'network_restored', 'mic_lost', 'mic_restored']);

function isDotsScope(scope) {
  return scope === '/dots';
}

function isOriginAllowed(sender) {
  const url = sender && (sender.url || (sender.tab && sender.tab.url));
  return typeof url === 'string' && url.startsWith('https://chatgpt.com/');
}

function requestReconfirmOnDotsTabs() {
  if (!chrome.tabs || typeof chrome.tabs.query !== 'function' || typeof chrome.tabs.sendMessage !== 'function') {
    return;
  }
  try {
    chrome.tabs.query({ url: 'https://chatgpt.com/*' }, (tabs) => {
      if (!Array.isArray(tabs)) return;
      for (const tab of tabs) {
        if (!tab || typeof tab.id !== 'number') continue;
        const url = typeof tab.url === 'string' ? tab.url : '';
        const isTarget = tab.id === activeCallTabId || url.startsWith('https://chatgpt.com/dots');
        if (!isTarget) continue;
        try {
          chrome.tabs.sendMessage(tab.id, { cmd: 'reconfirm_state' }, () => {
            void chrome.runtime?.lastError;
          });
        } catch {
          // Aba ainda sem content script
        }
      }
    });
  } catch {
    // Sem API de query no contexto atual
  }
}

function handleHostMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  if (msg.cmd === 'reconfirm_state') {
    requestReconfirmOnDotsTabs();
    return;
  }
  if (msg.cmd === 'attempt_reconnect') {
    if (activeCallTabId === null) {
      forwardToHost({
        type: 'recovery_attempt_result',
        ok: false,
        reason: 'no_active_call_tab',
        sessionId: activeCallSessionId,
        conversationKey: msg.conversationKey || activeConversationKey,
        timestampMs: Date.now(),
      });
      return;
    }
    if (msg.conversationKey && activeConversationKey && msg.conversationKey !== activeConversationKey) {
      forwardToHost({
        type: 'recovery_attempt_result',
        ok: false,
        reason: 'conversation_changed',
        sessionId: activeCallSessionId,
        conversationKey: activeConversationKey,
        timestampMs: Date.now(),
      });
      return;
    }
    if (chrome.tabs && typeof chrome.tabs.sendMessage === 'function') {
      chrome.tabs.sendMessage(
        activeCallTabId,
        { cmd: 'attempt_reconnect', conversationKey: msg.conversationKey || activeConversationKey },
        (res) => {
          void chrome.runtime?.lastError;
          forwardToHost({
            type: 'recovery_attempt_result',
            ok: Boolean(res && res.ok),
            reason: (res && res.reason) || (res && res.ok ? 'clicked_official_control' : 'tab_unreachable'),
            sessionId: activeCallSessionId,
            tabId: activeCallTabId,
            conversationKey: activeConversationKey,
            timestampMs: Date.now(),
          });
        },
      );
    }
  }
}

function scheduleReconnect() {
  if (reconnectTimer !== null) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (ensurePort()) {
      requestReconfirmOnDotsTabs();
    }
  }, 2000);
}

function ensurePort() {
  if (nativePort) return nativePort;
  try {
    nativePort = chrome.runtime.connectNative(HOST_NAME);
    nativePort.onMessage.addListener(handleHostMessage);
    nativePort.onDisconnect.addListener(() => {
      void chrome.runtime?.lastError;
      nativePort = null;
      if (activeCallTabId !== null) {
        scheduleReconnect();
      }
    });
    // Reconfirma estado assim que o host conecta/reconecta
    requestReconfirmOnDotsTabs();
  } catch {
    nativePort = null;
  }
  return nativePort;
}

function forwardToHost(payload) {
  const port = ensurePort();
  if (!port) return false;
  try {
    port.postMessage(payload);
    return true;
  } catch {
    nativePort = null;
    return false;
  }
}

chrome.runtime.onMessage.addListener((message, sender) => {
  if (!isOriginAllowed(sender)) return;
  if (!message || typeof message.type !== 'string') return;

  const tabId = sender.tab && typeof sender.tab.id === 'number' ? sender.tab.id : null;
  const sessionId = typeof message.sessionId === 'string' ? message.sessionId : 'unknown-session';
  const pageScope = typeof message.pageScope === 'string' ? message.pageScope : '/other';
  const conversationKey =
    typeof message.conversationKey === 'string' ? message.conversationKey : pageScope;
  const explicitHandover = message.explicitHandover === true;
  const type = message.type;

  if (tabId !== null) {
    const prev = tabSessions.get(tabId);
    if (prev && prev.pendingUnloadTimer) {
      clearTimeout(prev.pendingUnloadTimer);
      prev.pendingUnloadTimer = null;
    }

    // Rejeita eventos de escopo /other que não sejam da aba proprietária (exceto handover explícito)
    if (!isDotsScope(pageScope) && tabId !== activeCallTabId && !explicitHandover) {
      return;
    }

    // Se outra aba tentar assumir chamada ativa sem handover explícito, bloqueia contaminação
    if (activeCallTabId !== null && activeCallTabId !== tabId) {
      if (explicitHandover && CALL_CLAIM_EVENTS.has(type)) {
        activeCallTabId = tabId;
        activeCallSessionId = sessionId;
        activeConversationKey = conversationKey;
      } else {
        return;
      }
    }

    // Se não há aba dona, somente escopo oficial /dots (ou handover explícito) assume posse
    if (activeCallTabId === null && CALL_CLAIM_EVENTS.has(type)) {
      if (!isDotsScope(pageScope) && !explicitHandover) return;
      activeCallTabId = tabId;
      activeCallSessionId = sessionId;
      activeConversationKey = conversationKey;
    }

    // Eventos globais de rede/mic só encaminham se pertencerem à aba proprietária
    if (GLOBAL_DEVICE_EVENTS.has(type) && activeCallTabId !== null && tabId !== activeCallTabId) {
      return;
    }

    if (type === 'scope_changed') {
      tabSessions.set(tabId, {
        sessionId,
        pageScope,
        conversationKey,
        state: prev ? prev.state : 'inativa',
        pendingUnloadTimer: null,
      });
      if (tabId === activeCallTabId) {
        activeConversationKey = conversationKey;
        forwardToHost({
          type: 'scope_changed',
          detail: message.detail,
          source: 'official_extension',
          tabId,
          sessionId,
          pageScope,
          conversationKey,
          timestampMs: typeof message.timestampMs === 'number' ? message.timestampMs : Date.now(),
        });
      }
      return;
    }

    if (type === 'page_unloading') {
      if (tabId !== activeCallTabId) return;
      const timer = setTimeout(() => {
        const current = tabSessions.get(tabId);
        if (!current) return;
        current.pendingUnloadTimer = null;
        if (activeCallTabId === tabId && activeCallSessionId === sessionId) {
          forwardToHost({
            type: 'signal_unavailable',
            detail: 'Aba recarregada ou navegou sem restaurar controles da chamada.',
            source: 'official_extension',
            tabId,
            sessionId,
            pageScope,
            conversationKey: current.conversationKey,
            timestampMs: Date.now(),
          });
        }
      }, 1500);
      tabSessions.set(tabId, {
        sessionId,
        pageScope,
        conversationKey,
        state: 'page_unloading',
        pendingUnloadTimer: timer,
      });
      return;
    }

    if (type === 'observer_state') {
      tabSessions.set(tabId, {
        sessionId,
        pageScope,
        conversationKey,
        state: message.observedState || 'inativa',
        pendingUnloadTimer: null,
      });
      return;
    }

    if (type === 'user_hangup') {
      if (tabId !== activeCallTabId && activeCallTabId !== null) return;
      activeCallTabId = null;
      activeCallSessionId = null;
      activeConversationKey = null;
    }

    tabSessions.set(tabId, {
      sessionId,
      pageScope,
      conversationKey,
      state: type,
      pendingUnloadTimer: null,
    });
  }

  forwardToHost({
    type,
    detail: typeof message.detail === 'string' ? message.detail : undefined,
    source: 'official_extension',
    tabId,
    sessionId,
    pageScope,
    conversationKey,
    explicitHandover,
    errorKind: typeof message.errorKind === 'string' ? message.errorKind : undefined,
    hasReconnectControl: typeof message.hasReconnectControl === 'boolean' ? message.hasReconnectControl : undefined,
    timestampMs: typeof message.timestampMs === 'number' ? message.timestampMs : Date.now(),
  });
});

if (chrome.tabs && chrome.tabs.onRemoved) {
  chrome.tabs.onRemoved.addListener((tabId) => {
    const tracked = tabSessions.get(tabId);
    if (!tracked) return;
    if (tracked.pendingUnloadTimer) {
      clearTimeout(tracked.pendingUnloadTimer);
    }
    tabSessions.delete(tabId);

    if (tabId === activeCallTabId && tracked.state !== 'user_hangup') {
      const closedSessionId = activeCallSessionId || tracked.sessionId;
      const closedConv = activeConversationKey || tracked.conversationKey;
      activeCallTabId = null;
      activeCallSessionId = null;
      activeConversationKey = null;
      forwardToHost({
        type: 'window_closed',
        detail: 'Aba da chamada foi fechada pelo navegador.',
        source: 'window_lifecycle',
        tabId,
        sessionId: closedSessionId,
        pageScope: tracked.pageScope,
        conversationKey: closedConv,
        timestampMs: Date.now(),
      });
    }
  });
}

// Reconfirma estado assim que o service worker desperta
ensurePort();
requestReconfirmOnDotsTabs();
