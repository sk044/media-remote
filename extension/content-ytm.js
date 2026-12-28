(async () => {
  const extApi = globalThis.chrome || globalThis.browser;
  if (!extApi?.runtime?.getURL) return;

  const { createYouTubeMusicAdapter } = await import(extApi.runtime.getURL('adapters/youtube-music.js'));
  const adapter = createYouTubeMusicAdapter({ doc: document, nav: navigator });

  const pushState = (state) => {
    try {
      extApi.runtime.sendMessage({ type: 'ytm-state-update', state }, () => {
        void extApi.runtime.lastError;
      });
    } catch {
      // Extension context may have reloaded.
    }
  };

  adapter.subscribe(pushState);
  pushState(adapter.getState());

  extApi.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg !== 'object') return false;

    if (msg.type === 'get-state') {
      sendResponse({ ok: true, state: adapter.getState() });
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
})();
