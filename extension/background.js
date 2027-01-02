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

  function getActiveMedia() {
    const entries = Array.from(mediaTabs.entries()).map(([tabId, entry]) => ({
      tabId,
      state: entry.state,
      lastSeenAt: entry.lastSeenAt,
    }));
    const best = selectBestMediaTab(entries);
    if (!best) {
      const reason = unreachableMediaTabCount > 0 ? 'TAB_NEEDS_REFRESH' : 'NO_MEDIA_TAB';
      return { tabId: null, state: createUnavailableState(reason) };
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
    broadcastState();
  }

  function removeMediaTab(tabId) {
    if (mediaTabs.delete(tabId)) {
      broadcastState();
    }
  }

  async function queryTabStateWithAutoInject(tabId) {
    try {
      return await sendMessageToTab(tabId, { type: 'get-state' });
    } catch {
      if (typeof injectIntoTab !== 'function') {
        return null;
      }
      try {
        await injectIntoTab(tabId);
        return await sendMessageToTab(tabId, { type: 'get-state' });
      } catch {
        return null;
      }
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
    let unreachable = 0;

    for (const tab of tabs) {
      if (typeof tab?.id !== 'number') continue;
      activeIds.add(tab.id);
      const res = await queryTabStateWithAutoInject(tab.id);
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
      } else {
        unreachable += 1;
      }
    }
    for (const tabId of Array.from(mediaTabs.keys())) {
      if (!activeIds.has(tabId)) {
        mediaTabs.delete(tabId);
      }
    }
    unreachableMediaTabCount = unreachable;
    broadcastState();
  }

  async function handleHostCommand(command) {
    let active = getActiveMedia();
    if (active.tabId === null) {
      await refreshMediaTabs();
      active = getActiveMedia();
    }
    if (active.tabId === null) {
      return { ok: false, state: active.state, error: active.state.reason || 'NO_MEDIA_TAB' };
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
    if (port.name !== 'media-remote-host') return;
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

  extApi.tabs.onUpdated?.addListener((tabId, changeInfo) => {
    if (typeof changeInfo?.url === 'string' && !changeInfo.url.startsWith('https://music.youtube.com/')) {
      router.removeMediaTab(tabId);
    }
  });
}
