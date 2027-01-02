(() => {
  const NS = 'media-remote:ext';
  const VERSION = '1.0.1';
  const ALLOWED_ORIGINS = new Set(['https://media-remote-sk044.onrender.com']);
  const extApi = globalThis.chrome || globalThis.browser;
  if (!extApi?.runtime?.connect) return;

  function isMediaRemotePage() {
    const hasAppMeta = Boolean(document.querySelector('meta[name="media-remote-app"][content="true"]'));
    return hasAppMeta && ALLOWED_ORIGINS.has(window.location.origin);
  }

  if (!isMediaRemotePage()) return;
  if (window.__mediaRemoteBridgeInjected) return;
  window.__mediaRemoteBridgeInjected = true;

  let port = null;
  let keepaliveTimer = null;

  function postToPage(payload) {
    window.postMessage({ ns: NS, direction: 'from-ext', version: VERSION, ...payload }, window.location.origin);
  }

  function stopKeepalive() {
    if (keepaliveTimer) {
      clearInterval(keepaliveTimer);
      keepaliveTimer = null;
    }
  }

  function ensurePort() {
    if (port) return port;
    try {
      port = extApi.runtime.connect({ name: 'media-remote-host' });
    } catch {
      port = null;
      stopKeepalive();
      postToPage({ type: 'ext-disconnected' });
      return null;
    }
    port.onMessage.addListener((msg) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'media-state') {
        postToPage({ type: 'media-state', state: msg.state });
      } else if (msg.type === 'command-result') {
        postToPage({
          type: 'command-result',
          requestId: msg.requestId,
          ok: msg.ok,
          state: msg.state,
          error: msg.error,
        });
      }
    });
    port.onDisconnect.addListener(() => {
      port = null;
      stopKeepalive();
      // Always notify page so ExtensionBridge reconnects cleanly if SW merely slept
      postToPage({ type: 'ext-disconnected' });
    });

    if (typeof setInterval === 'function') {
      stopKeepalive();
      keepaliveTimer = setInterval(() => {
        try {
          port?.postMessage({ type: 'keepalive' });
        } catch {
          stopKeepalive();
        }
      }, 20000);
    }
    return port;
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.ns !== NS || data.direction !== 'to-ext') return;

    if (data.type === 'ping') {
      const activePort = ensurePort();
      if (activePort) {
        postToPage({ type: 'pong', requestId: data.requestId });
      }
      return;
    }

    if (data.type === 'get-state') {
      ensurePort()?.postMessage({ type: 'get-state' });
      return;
    }

    if (data.type === 'command') {
      ensurePort()?.postMessage({
        type: 'command',
        requestId: data.requestId,
        command: data.command,
      });
    }
  });
})();
