// Ponte minimalista via Chrome Native Messaging (nenhuma porta HTTP aberta).
// Host nativo: org.dotktop.call_monitor -> dotktop-call-monitor.py --native-messaging.

let nativePort = null;

function ensurePort() {
  if (nativePort) return nativePort;
  try {
    nativePort = chrome.runtime.connectNative('org.dotktop.call_monitor');
    nativePort.onDisconnect.addListener(() => {
      nativePort = null;
    });
  } catch {
    nativePort = null;
  }
  return nativePort;
}

chrome.runtime.onMessage.addListener((message, sender) => {
  if (!sender.url || !sender.url.startsWith('https://chatgpt.com/')) return;
  if (!message || typeof message.type !== 'string') return;
  const port = ensurePort();
  if (!port) return;
  try {
    port.postMessage({
      type: message.type,
      source: 'official_extension',
      timestamp: Date.now(),
    });
  } catch {
    nativePort = null;
  }
});
