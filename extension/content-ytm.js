(() => {
  const extApi = globalThis.chrome || globalThis.browser;
  if (!extApi?.runtime?.onMessage || typeof globalThis.__createYouTubeMusicAdapter !== 'function') return;
  if (window.__mediaRemoteYtmInjected) return;
  window.__mediaRemoteYtmInjected = true;

  const adapter = globalThis.__createYouTubeMusicAdapter({ doc: document, nav: navigator });

  // Register message listener FIRST so background get-state / execute-command always work
  extApi.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg !== 'object') return false;

    if (msg.type === 'get-state') {
      try {
        sendResponse({ ok: true, state: adapter.getState() });
      } catch (err) {
        sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
      return false;
    }

    if (msg.type === 'execute-command') {
      adapter
        .execute(msg.command)
        .then((result) => sendResponse(result))
        .catch((err) => sendResponse({ ok: false, state: adapter.getState(), error: String(err) }));
      return true;
    }

    return false;
  });

  const pushState = (state) => {
    try {
      extApi.runtime.sendMessage({ type: 'ytm-state-update', state }, () => {
        void extApi.runtime.lastError;
      });
    } catch {
      // Extension context may have reloaded.
    }
  };

  try {
    adapter.subscribe(pushState);
    pushState(adapter.getState());
  } catch {
    // Listener remains active even if DOM observer setup fails on initial load.
  }
})();
