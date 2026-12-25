/**
 * DOTKtop — Service worker MV3 (ponte Native Messaging).
 *
 * Isola o estado por tabId + sessionId para que múltiplas abas do ChatGPT
 * nunca sobrescrevam uma chamada ativa em outra aba.
 * Não abre portas HTTP, não lê histórico/mensagens e não armazena tokens.
 */

const HOST_NAME = 'org.dotktop.call_monitor';
let nativePort = null;
let activeCallTabId = null;
let activeCallSessionId = null;
const tabSessions = new Map(); // tabId -> { sessionId, pageScope, state, pendingUnloadTimer }

const LIVE_STATES = new Set(['call_connecting', 'call_active', 'call_reconnecting', 'heartbeat', 'page_unloading']);

function ensurePort() {
  if (nativePort) return nativePort;
  try {
    nativePort = chrome.runtime.connectNative(HOST_NAME);
    nativePort.onMessage.addListener(() => {
      // Consome resposta estruturada do host sem manter buffer retido
    });
    nativePort.onDisconnect.addListener(() => {
      void chrome.runtime?.lastError;
      nativePort = null;
    });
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

function isOriginAllowed(sender) {
  const url = sender && (sender.url || (sender.tab && sender.tab.url));
  return typeof url === 'string' && url.startsWith('https://chatgpt.com/');
}

chrome.runtime.onMessage.addListener((message, sender) => {
  if (!isOriginAllowed(sender)) return;
  if (!message || typeof message.type !== 'string') return;

  const tabId = sender.tab && typeof sender.tab.id === 'number' ? sender.tab.id : null;
  const sessionId = typeof message.sessionId === 'string' ? message.sessionId : 'unknown-session';
  const pageScope = typeof message.pageScope === 'string' ? message.pageScope : '/other';
  const type = message.type;

  if (tabId !== null) {
    const prev = tabSessions.get(tabId);
    if (prev && prev.pendingUnloadTimer) {
      clearTimeout(prev.pendingUnloadTimer);
      prev.pendingUnloadTimer = null;
    }

    if (type === 'heartbeat' && activeCallTabId !== null && activeCallTabId !== tabId) {
      return;
    }

    // Impede que uma aba sem chamada (ex.: outro chat) sobrescreva uma aba com chamada ativa
    if (
      activeCallTabId !== null &&
      activeCallTabId !== tabId &&
      !LIVE_STATES.has(type) &&
      type !== 'network_lost' &&
      type !== 'network_restored'
    ) {
      return;
    }

    if (type === 'call_connecting' || type === 'call_active' || type === 'call_reconnecting') {
      // Se outra aba assumir explicitamente uma nova chamada, transfere a posse ativa
      activeCallTabId = tabId;
      activeCallSessionId = sessionId;
    }

    if (type === 'page_unloading') {
      if (tabId !== activeCallTabId) return;
      // Aguarda brevemente: se a aba for fechada, tabs.onRemoved envia window_closed;
      // caso contrário, foi reload/navegação -> envia signal_unavailable.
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
            timestampMs: Date.now(),
          });
        }
      }, 1500);
      tabSessions.set(tabId, { sessionId, pageScope, state: 'page_unloading', pendingUnloadTimer: timer });
      return;
    }

    if (type === 'user_hangup') {
      if (tabId !== activeCallTabId && activeCallTabId !== null) return;
      activeCallTabId = null;
      activeCallSessionId = null;
    }

    tabSessions.set(tabId, { sessionId, pageScope, state: type, pendingUnloadTimer: null });
  }

  forwardToHost({
    type,
    detail: typeof message.detail === 'string' ? message.detail : undefined,
    source: 'official_extension',
    tabId,
    sessionId,
    pageScope,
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

    // Somente a aba dona da chamada ativa dispara window_closed
    if (tabId === activeCallTabId && tracked.state !== 'user_hangup') {
      const closedSessionId = activeCallSessionId || tracked.sessionId;
      activeCallTabId = null;
      activeCallSessionId = null;
      forwardToHost({
        type: 'window_closed',
        detail: 'Aba da chamada foi fechada pelo navegador.',
        source: 'window_lifecycle',
        tabId,
        sessionId: closedSessionId,
        pageScope: tracked.pageScope,
        timestampMs: Date.now(),
      });
    }
  });
}
