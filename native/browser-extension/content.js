/**
 * DOTKtop — Observador read-only opcional para https://chatgpt.com/*.
 *
 * Limites estritos de segurança:
 * - NÃO lê conteúdo de mensagens nem histórico.
 * - NÃO acessa cookies, tokens ou localStorage da sessão.
 * - NÃO captura microfone/áudio nem intercepta tráfego de rede.
 * - Os seletores visíveis da chamada oficial precisam ser homologados
 *   com a conta autenticada real no Ubuntu antes de anunciar suporte pleno.
 */

(function observeDotktopCallState() {
  let lastEmitted = null;

  function emit(type) {
    if (type === lastEmitted && type !== 'user_hangup') return;
    lastEmitted = type;
    try {
      chrome.runtime.sendMessage({ type });
    } catch {
      // Extensão desconectada ou recarregada
    }
  }

  window.addEventListener('offline', () => emit('network_lost'));
  window.addEventListener('online', () => emit('network_restored'));
  window.addEventListener('pagehide', () => emit('window_closed'));

  // Emite somente se houver sinal visível explícito — nunca inventa desconexão por silêncio.
  const observer = new MutationObserver(() => {
    const endCallButton = document.querySelector(
      'button[aria-label*="End" i][aria-label*="call" i], button[aria-label*="Encerrar" i][aria-label*="chamada" i]',
    );
    if (endCallButton) {
      emit('call_active');
    }
  });

  if (document.body) {
    observer.observe(document.body, { childList: true, subtree: true });
  }
})();
