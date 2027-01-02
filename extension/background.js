import { selectBestMediaTab } from './tab-selector.js';
import { createUnavailableState } from './adapters/base.js';

export function createBackgroundRouter({
  sendMessageToTab,
  queryMediaTabs = async () => [],
  injectIntoTab = null,
} = {}) {
  const hostPorts = new Set();
  const mediaTabs = new Map();
  let unreachableMediaTabCount = 0;
  let lastTabError = '';

  function getActiveMedia() {
    const entries = Array.from(mediaTabs.entries()).map(([tabId, entry]) => ({
      tabId,
      state: entry.state,
      lastSeenAt: entry.lastSeenAt,
    }));
    const best = selectBestMediaTab(entries);
    if (!best) {
      const reason = unreachableMediaTabCount > 0 ? 'TAB_NEEDS_REFRESH' : 'NO_MEDIA_TAB';
      const state = createUnavailableState(reason);
      if (unreachableMediaTabCount > 0 && lastTabError) {
        state.errorDetail = lastTabError;
      }
      return { tabId: null, state };
    }
    return best;
  }

  function broadcastState() {
    const { state } = getActiveMedia();
    for (const port of hostPorts) {
      try {
        port.postMessage({ type: 'media-state', state });
      } catch {
        hostPorts.delete(port);
      }
    }
  }

  function registerHostPort(port) {
    hostPorts.add(port);
    const { state } = getActiveMedia();
    try {
      port.postMessage({ type: 'media-state', state });
    } catch {
      hostPorts.delete(port);
    }
  }

  function unregisterHostPort(port) {
    hostPorts.delete(port);
  }

  function updateMediaTab(tabId, state) {
    mediaTabs.set(tabId, { state, lastSeenAt: Date.now() });
    unreachableMediaTabCount = 0;
    lastTabError = '';
    broadcastState();
  }

  function removeMediaTab(tabId) {
    if (mediaTabs.delete(tabId)) {
      broadcastState();
    }
  }

  async function queryTabStateWithAutoInject(tabId) {
    try {
      const res = await sendMessageToTab(tabId, { type: 'get-state' });
      if (res?.state) return { state: res.state, error: '' };
      return { state: null, error: res?.error || 'Empty state response from YouTube Music tab' };
    } catch (firstErr) {
      const firstMsg = firstErr instanceof Error ? firstErr.message : String(firstErr);
      if (typeof injectIntoTab !== 'function') {
        return { state: null, error: firstMsg };
      }
      try {
        await injectIntoTab(tabId);
        await new Promise((r) => setTimeout(r, 40));
        const res = await sendMessageToTab(tabId, { type: 'get-state' });
        if (res?.state) return { state: res.state, error: '' };
        return { state: null, error: res?.error || 'Injected script returned empty state' };
      } catch (injectErr) {
        const injectMsg = injectErr instanceof Error ? injectErr.message : String(injectErr);
        return { state: null, error: injectMsg || firstMsg };
      }
    }
  }

  async function refreshMediaTabs() {
    let tabs = [];
    try {
      tabs = await queryMediaTabs();
    } catch (err) {
      lastTabError = err instanceof Error ? err.message : String(err);
      return;
    }
    const activeIds = new Set();
    let unreachable = 0;
    let latestErr = '';

    for (const tab of tabs) {
      if (typeof tab?.id !== 'number') continue;
      activeIds.add(tab.id);
      const { state, error } = await queryTabStateWithAutoInject(tab.id);
      if (state) {
        const prev = mediaTabs.get(tab.id);
        const unchanged =
          prev &&
          prev.state?.title === state.title &&
          prev.state?.isPlaying === state.isPlaying;
        mediaTabs.set(tab.id, {
          state,
          lastSeenAt: unchanged ? prev.lastSeenAt : Date.now(),
        });
      } else {
        unreachable += 1;
        if (error) latestErr = error;
      }
    }
    for (const tabId of Array.from(mediaTabs.keys())) {
      if (!activeIds.has(tabId)) {
        mediaTabs.delete(tabId);
      }
    }
    unreachableMediaTabCount = unreachable;
    lastTabError = unreachable > 0 ? latestErr : '';
    broadcastState();
  }

  async function handleHostCommand(command) {
    let active = getActiveMedia();
    if (active.tabId === null) {
      await refreshMediaTabs();
      active = getActiveMedia();
    }
    if (active.tabId === null) {
      return { ok: false, state: active.state, error: active.state.errorDetail || active.state.reason || 'NO_MEDIA_TAB' };
    }
    try {
      const response = await sendMessageToTab(active.tabId, { type: 'execute-command', command });
      if (response?.state) {
        updateMediaTab(active.tabId, response.state);
      }
      return response || { ok: true, state: getActiveMedia().state };
    } catch (err) {
      removeMediaTab(active.tabId);
      return { ok: false, state: getActiveMedia().state, error: err instanceof Error ? err.message : String(err) };
    }
  }

  return {
    registerHostPort,
    unregisterHostPort,
    updateMediaTab,
    removeMediaTab,
    refreshMediaTabs,
    getActiveMedia,
    handleHostCommand,
  };
}

const extApi = globalThis.chrome || globalThis.browser;

if (extApi?.runtime?.onConnect && extApi?.tabs) {
  const router = createBackgroundRouter({
    sendMessageToTab: (tabId, msg) => extApi.tabs.sendMessage(tabId, msg),
    queryMediaTabs: () => extApi.tabs.query({ url: ['https://music.youtube.com/*'] }),
    injectIntoTab: extApi.scripting?.executeScript
      ? (tabId) =>
          extApi.scripting.executeScript({
            target: { tabId },
            files: ['adapters/youtube-music-core.js', 'content-ytm.js'],
          })
      : null,
  });

  extApi.runtime.onConnect.addListener((port) => {
    if (port.name !== 'media-remote-host' && port.name !== 'media-remote-popup') return;
    router.registerHostPort(port);
    router.refreshMediaTabs();

    port.onMessage.addListener(async (msg) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'keepalive') return;
      if (msg.type === 'get-state') {
        await router.refreshMediaTabs();
        return;
      }
      if (msg.type === 'command') {
        const result = await router.handleHostCommand(msg.command);
        try {
          port.postMessage({
            type: 'command-result',
            requestId: msg.requestId,
            ok: Boolean(result.ok),
            state: result.state,
            error: result.error,
          });
        } catch {
          // Port closed before response
        }
      }
    });

    port.onDisconnect.addListener(() => {
      router.unregisterHostPort(port);
    });
  });

  extApi.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg?.type === 'ytm-state-update' && typeof sender?.tab?.id === 'number') {
      router.updateMediaTab(sender.tab.id, msg.state);
      sendResponse({ ok: true });
    }
    return false;
  });

  extApi.tabs.onRemoved.addListener((tabId) => {
    router.removeMediaTab(tabId);
  });

  extApi.tabs.onUpdated?.addListener((tabId, changeInfo, tab) => {
    if (typeof changeInfo?.url === 'string' && !changeInfo.url.startsWith('https://music.youtube.com/')) {
      router.removeMediaTab(tabId);
      return;
    }
    if (changeInfo?.status === 'complete' && typeof tab?.url === 'string' && tab.url.startsWith('https://music.youtube.com/')) {
      router.refreshMediaTabs();
    }
  });
}
