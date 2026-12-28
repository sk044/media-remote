(() => {
  const NS = 'media-remote:ext';
  const VERSION = '1.0.0';
  const extApi = globalThis.chrome || globalThis.browser;
  if (!extApi?.runtime?.connect) return;

  function isLocalOrLanHost(host) {
    return (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '[::1]' ||
      host.endsWith('.local') ||
      host.startsWith('192.168.') ||
      host.startsWith('10.') ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    );
  }

  function isMediaRemotePage() {
    const hasAppMeta = Boolean(document.querySelector('meta[name="media-remote-app"][content="true"]'));
    return hasAppMeta && isLocalOrLanHost(window.location.hostname);
  }

  if (!isMediaRemotePage()) return;
  if (window.__mediaRemoteBridgeInjected) return;
  window.__mediaRemoteBridgeInjected = true;

  let port = null;

  function postToPage(payload) {
    window.postMessage({ ns: NS, direction: 'from-ext', version: VERSION, ...payload }, window.location.origin);
  }

  function ensurePort() {
    if (port) return port;
    try {
      port = extApi.runtime.connect({ name: 'media-remote-host' });
    } catch {
      port = null;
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
      postToPage({ type: 'ext-disconnected' });
    });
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
