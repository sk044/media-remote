import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { HostController } from '../webapp/js/host-controller.js';
import { HybridTransport } from '../webapp/js/transport.js';
import { ExtensionBridge } from '../webapp/js/extension-bridge.js';
import { createYouTubeMusicAdapter } from '../extension/adapters/youtube-music.js';
import { createBackgroundRouter } from '../extension/background.js';
import { createMediaRemoteServer } from '../server/app.js';
import { MSG_TYPES } from '../shared/protocol.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function runContentWebapp({ origin, hasMetaTag }) {
  const code = fs.readFileSync(path.join(root, 'extension/content-webapp.js'), 'utf8');
  const winListeners = [];
  const posted = [];
  let connectCount = 0;
  let disconnectCb = null;

  const url = new URL(origin);
  const win = {
    location: { hostname: url.hostname, origin: url.origin },
    addEventListener(type, fn) { if (type === 'message') winListeners.push(fn); },
    postMessage(msg) { posted.push(msg); },
  };
  const doc = {
    querySelector(sel) {
      if (sel === 'meta[name="media-remote-app"][content="true"]') return hasMetaTag ? {} : null;
      return null;
    },
  };
  const chrome = {
    runtime: {
      connect() {
        connectCount += 1;
        return {
          onMessage: { addListener() {} },
          onDisconnect: { addListener(fn) { disconnectCb = fn; } },
          postMessage() {},
        };
      },
    },
  };

  vm.runInNewContext(code, { window: win, document: doc, chrome, globalThis: { chrome } });
  const dispatchPing = () => {
    winListeners.forEach((fn) => fn({ source: win, data: { ns: 'media-remote:ext', direction: 'to-ext', type: 'ping' } }));
  };
  return { dispatchPing, posted, getConnectCount: () => connectCount, triggerDisconnect: () => disconnectCb?.() };
}

test('Critical #1 & Important #12: content-webapp requires BOTH exact hosted origin AND app meta tag, and notifies disconnect', () => {
  // Public site spoofing meta tag -> MUST be blocked
  const evil = runContentWebapp({ origin: 'https://evil.example.com', hasMetaTag: true });
  evil.dispatchPing();
  assert.equal(evil.getConnectCount(), 0);
  assert.equal(evil.posted.length, 0);

  // Allowed origin without meta tag -> MUST be blocked
  const noMeta = runContentWebapp({ origin: 'https://media-remote-sk044.onrender.com', hasMetaTag: false });
  noMeta.dispatchPing();
  assert.equal(noMeta.getConnectCount(), 0);

  // Exact hosted Render origin with meta tag -> allowed & disconnect notifies page
  const hosted = runContentWebapp({ origin: 'https://media-remote-sk044.onrender.com', hasMetaTag: true });
  hosted.dispatchPing();
  assert.equal(hosted.getConnectCount(), 1);
  assert.equal(hosted.posted.at(-1)?.type, 'pong');

  hosted.triggerDisconnect();
  assert.equal(hosted.posted.at(-1)?.type, 'ext-disconnected');
});

test('Important #12: ExtensionBridge marks disconnected on ext-disconnected message', () => {
  const listeners = [];
  const statuses = [];
  const fakeWin = {
    location: { origin: 'http://127.0.0.1:3000' },
    addEventListener(type, fn) { if (type === 'message') listeners.push(fn); },
    removeEventListener() {},
    postMessage(msg) {
      if (msg.type === 'ping') {
        listeners.forEach((fn) => fn({ source: fakeWin, data: { ns: 'media-remote:ext', direction: 'from-ext', type: 'pong' } }));
      }
    },
  };
  const bridge = new ExtensionBridge({ win: fakeWin, onStatusChange: (c) => statuses.push(c) });
  try {
    bridge.start();
    assert.equal(bridge.isConnected(), true);
    listeners.forEach((fn) => fn({ source: fakeWin, data: { ns: 'media-remote:ext', direction: 'from-ext', type: 'ext-disconnected' } }));
    assert.equal(bridge.isConnected(), false);
    assert.equal(statuses.at(-1), false);
  } finally {
    bridge.stop();
  }
});

test('Critical #2: HostController closes all P2P peers on ROOM_CREATED and WS disconnect', () => {
  let closeAllCalls = 0;
  const host = new HostController({
    bridge: { start() {}, stop() {}, isConnected: () => true, sendCommand: async () => ({ ok: true }) },
    transport: {
      connect() {},
      disconnect() {},
      sendSignal() {},
      sendControl() { return 'relay'; },
      sendP2P() { return false; },
      initiatePeer: async () => {},
      closePeer() {},
      closeAllPeers() { closeAllCalls += 1; },
      getPeerMode: () => 'relay',
    },
  });

  host.handleIncomingMessage({ type: MSG_TYPES.ROOM_CREATED, roomCode: 'ABC234', enabled: false });
  assert.equal(closeAllCalls, 1);
  host.handleConnectionChange(false);
  assert.equal(closeAllCalls, 2);
});

test('Critical #3 & Important #4: broken P2P DataChannel falls back to HOST_MEDIA_STATE (never invalid server msg) and new remote gets cached state', () => {
  const signals = [];
  const host = new HostController({
    bridge: { start() {}, stop() {}, isConnected: () => true, sendCommand: async () => ({ ok: true }) },
    transport: {
      connect() {},
      disconnect() {},
      sendSignal(m) { signals.push(m); },
      sendControl() { throw new Error('HostController should use sendP2P + sendSignal, not sendControl fallback'); },
      sendP2P() { return false; }, // simulate failed DataChannel send
      initiatePeer: async () => {},
      closePeer() {},
      closeAllPeers() {},
      getPeerMode: () => 'p2p',
    },
  });

  host.handleIncomingMessage({ type: MSG_TYPES.ROOM_CREATED, roomCode: 'ABC234', enabled: false });
  host.handleIncomingMessage({ type: MSG_TYPES.HOST_REMOTE_JOINED, remote: { id: 'r1', deviceName: 'P1' } });
  signals.length = 0;

  host.handleExtensionMediaState({ available: true, title: 'Live Song', isPlaying: true });
  // Must have fallen back to HOST_MEDIA_STATE (valid Client->Server type), never REMOTE_MEDIA_STATE
  assert.ok(signals.some((m) => m.type === MSG_TYPES.HOST_MEDIA_STATE));
  assert.equal(signals.some((m) => m.type === MSG_TYPES.REMOTE_MEDIA_STATE), false);

  // When a second remote joins, host pushes current state so it isn't stale
  signals.length = 0;
  host.handleIncomingMessage({ type: MSG_TYPES.HOST_REMOTE_JOINED, remote: { id: 'r2', deviceName: 'P2' } });
  assert.ok(signals.some((m) => m.type === MSG_TYPES.HOST_MEDIA_STATE && m.state.title === 'Live Song'));
});

test('Important #5 & #6: YouTubeMusicAdapter rejects null/empty/boolean seek & volume and throttles/dedups observer', async () => {
  const video = { paused: false, currentTime: 40, duration: 200, volume: 0.6, muted: false, addEventListener() {}, removeEventListener() {} };
  let observerCb = null;
  const origMO = globalThis.MutationObserver;
  globalThis.MutationObserver = class FakeMO {
    constructor(cb) { observerCb = cb; }
    observe() {}
    disconnect() {}
  };
  try {
    const doc = {
      body: {},
      querySelector(sel) {
        if (sel === 'video') return video;
        if (sel.includes('title.ytmusic-player-bar')) return { textContent: 'Track' };
        return null;
      },
    };
    const adapter = createYouTubeMusicAdapter({ doc, nav: {} });

    for (const badVal of [null, '', false, true, []]) {
      const sRes = await adapter.execute({ action: 'seek', value: badVal });
      assert.equal(sRes.ok, false, `seek should reject ${JSON.stringify(badVal)}`);
      assert.equal(video.currentTime, 40);

      const vRes = await adapter.execute({ action: 'setVolume', value: badVal });
      assert.equal(vRes.ok, false, `setVolume should reject ${JSON.stringify(badVal)}`);
      assert.equal(video.volume, 0.6);
    }

    let emits = 0;
    const unsub = adapter.subscribe(() => { emits += 1; });
    const before = emits;
    for (let i = 0; i < 20; i += 1) observerCb?.();
    assert.ok(emits - before <= 1, `Expected deduplicated/throttled emits, got ${emits - before}`);
    unsub();
  } finally {
    globalThis.MutationObserver = origMO;
  }
});

test('Important #7 & #8: Server handles ws error without crashing, sets maxPayload, and reports lanReachable', async () => {
  const app = createMediaRemoteServer({
    host: '127.0.0.1',
    port: 0,
    networkInterfacesFn: () => ({ wlan0: [{ family: 'IPv4', internal: false, address: '192.168.1.9' }] }),
  });
  const info = await app.start();
  try {
    assert.ok(app.wss.options.maxPayload <= 65536, 'maxPayload must be capped <= 64KiB');
    const net = await fetch(`http://127.0.0.1:${info.port}/api/network-info`).then((r) => r.json());
    assert.equal(net.lanReachable, false);

    // Connect a WS client and emit an error event on server-side ws -> must not crash
    const clientWs = new WebSocket(`ws://127.0.0.1:${info.port}/ws`);
    await new Promise((r) => clientWs.addEventListener('open', r, { once: true }));
    const [serverWs] = app.wss.clients;
    assert.doesNotThrow(() => serverWs.emit('error', new Error('simulated socket error')));
    clientWs.close();
  } finally {
    await app.stop();
  }
});

test('Important #11: HybridTransport.connect deduplicates sockets and disconnect suppresses reconnect', () => {
  const created = [];
  const connEvents = [];
  class FakeWS {
    constructor() {
      this.readyState = 1;
      this._l = new Map();
      created.push(this);
    }
    addEventListener(t, fn) { this._l.set(t, [...(this._l.get(t) || []), fn]); }
    send() {}
    close() { this.readyState = 3; (this._l.get('close') || []).forEach((fn) => fn({})); }
  }
  FakeWS.CONNECTING = 0;
  FakeWS.OPEN = 1;

  const t = new HybridTransport({
    wsUrl: 'ws://127.0.0.1:3000/ws',
    WebSocketImpl: FakeWS,
    onConnectionChange: (c) => connEvents.push(c),
  });
  t.connect();
  t.connect();
  assert.equal(created.length, 1, 'duplicate connect() must not open second WebSocket');

  t.disconnect();
  assert.equal(connEvents.length, 0, 'manual disconnect() must not emit unexpected disconnect event');
});

test('Important #13: background refreshMediaTabs preserves lastSeenAt and handles queryMediaTabs failure safely', async () => {
  const router = createBackgroundRouter({
    sendMessageToTab: async (tabId) => ({
      ok: true,
      state: { available: true, isPlaying: false, title: tabId === 1 ? 'Older' : 'Newer' },
    }),
    queryMediaTabs: async () => { throw new Error('tabs permission unavailable'); },
  });

  // Should not throw when queryMediaTabs rejects
  await assert.doesNotReject(() => router.refreshMediaTabs());

  // Preserve lastSeenAt when state hasn't changed
  const tabs = [{ id: 1 }, { id: 2 }];
  const router2 = createBackgroundRouter({
    sendMessageToTab: async (tabId) => ({
      ok: true,
      state: { available: true, isPlaying: false, title: tabId === 1 ? 'Tab1' : 'Tab2' },
    }),
    queryMediaTabs: async () => tabs,
  });
  router2.updateMediaTab(2, { available: true, isPlaying: false, title: 'Tab2' });
  await new Promise((r) => setTimeout(r, 15));
  router2.updateMediaTab(1, { available: true, isPlaying: false, title: 'Tab1' });
  // Tab 1 is newer than Tab 2; refresh iterates [1, 2] -> must NOT make Tab 2 newer than Tab 1!
  await router2.refreshMediaTabs();
  assert.equal(router2.getActiveMedia().tabId, 1);
});
