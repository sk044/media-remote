import { selectBestMediaTab } from './tab-selector.js';
import { createUnavailableState } from './adapters/base.js';

export function createBackgroundRouter({
  sendMessageToTab,
  queryMediaTabs = async () => [],
} = {}) {
  const hostPorts = new Set();
  const mediaTabs = new Map();

  function getActiveMedia() {
    const entries = Array.from(mediaTabs.entries()).map(([tabId, entry]) => ({
      tabId,
      state: entry.state,
      lastSeenAt: entry.lastSeenAt,
    }));
    const best = selectBestMediaTab(entries);
    if (!best) {
      return { tabId: null, state: createUnavailableState('NO_MEDIA_TAB') };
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
    broadcastState();
  }

  function removeMediaTab(tabId) {
    if (mediaTabs.delete(tabId)) {
      broadcastState();
    }
  }

  async function refreshMediaTabs() {
    let tabs = [];
    try {
      tabs = await queryMediaTabs();
    } catch {
      return;
    }
    const activeIds = new Set();
    for (const tab of tabs) {
      if (typeof tab?.id !== 'number') continue;
      activeIds.add(tab.id);
      try {
        const res = await sendMessageToTab(tab.id, { type: 'get-state' });
        if (res?.state) {
          const prev = mediaTabs.get(tab.id);
          const unchanged =
            prev &&
            prev.state?.title === res.state.title &&
            prev.state?.isPlaying === res.state.isPlaying;
          mediaTabs.set(tab.id, {
            state: res.state,
            lastSeenAt: unchanged ? prev.lastSeenAt : Date.now(),
          });
        }
      } catch {
        // Content script may not be ready yet in that tab.
      }
    }
    for (const tabId of Array.from(mediaTabs.keys())) {
      if (!activeIds.has(tabId)) {
        mediaTabs.delete(tabId);
      }
    }
    broadcastState();
  }

  async function handleHostCommand(command) {
    const active = getActiveMedia();
    if (active.tabId === null) {
      return { ok: false, state: active.state, error: 'NO_MEDIA_TAB' };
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
  });

  extApi.runtime.onConnect.addListener((port) => {
    if (port.name !== 'media-remote-host') return;
    router.registerHostPort(port);
    router.refreshMediaTabs();

    port.onMessage.addListener(async (msg) => {
      if (!msg || typeof msg !== 'object') return;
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

  extApi.tabs.onUpdated?.addListener((tabId, changeInfo) => {
    if (typeof changeInfo?.url === 'string' && !changeInfo.url.startsWith('https://music.youtube.com/')) {
      router.removeMediaTab(tabId);
    }
  });
}
