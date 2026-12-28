import test from 'node:test';
import assert from 'node:assert/strict';
import { HybridTransport } from '../webapp/js/transport.js';
import { ExtensionBridge } from '../webapp/js/extension-bridge.js';
import { MSG_TYPES } from '../shared/protocol.js';

function createFakeWsFactory() {
  const instances = [];
  class FakeWS {
    constructor(url) {
      this.url = url;
      this.readyState = 1;
      this.sent = [];
      this._listeners = new Map();
      instances.push(this);
      queueMicrotask(() => this._emit('open', {}));
    }
    addEventListener(type, fn) {
      const arr = this._listeners.get(type) || [];
      arr.push(fn);
      this._listeners.set(type, arr);
    }
    send(data) { this.sent.push(JSON.parse(data)); }
    close() { this.readyState = 3; this._emit('close', {}); }
    _emit(type, ev) { (this._listeners.get(type) || []).forEach((fn) => fn(ev)); }
  }
  FakeWS.OPEN = 1;
  return { FakeWS, instances };
}

test('HybridTransport falls back to WebSocket relay when RTCPeerConnection is unavailable or throws (Review Focus #5)', async () => {
  const { FakeWS, instances } = createFakeWsFactory();
  const modes = [];
  const transport = new HybridTransport({
    wsUrl: 'ws://127.0.0.1:3000/ws',
    role: 'host',
    WebSocketImpl: FakeWS,
    RTCPeerConnectionImpl: class BrokenRTC {
      constructor() { throw new Error('UDP blocked'); }
    },
    onTransportMode: (peerId, mode) => modes.push({ peerId, mode }),
  });

  transport.connect();
  await new Promise((r) => setTimeout(r, 10));
  await transport.initiatePeer('rem-1');

  assert.equal(transport.getPeerMode('rem-1'), 'relay');
  const used = transport.sendControl({ type: MSG_TYPES.HOST_MEDIA_STATE, state: { title: 'Test' } }, 'rem-1');
  assert.equal(used, 'relay');
  assert.equal(instances[0].sent.at(-1).type, MSG_TYPES.HOST_MEDIA_STATE);
});

test('HybridTransport prefers open WebRTC DataChannel when P2P succeeds', async () => {
  const { FakeWS } = createFakeWsFactory();
  const p2pSent = [];
  class MockRTC {
    createDataChannel() {
      return {
        readyState: 'open',
        send: (d) => p2pSent.push(JSON.parse(d)),
        addEventListener() {},
        close() {},
      };
    }
    async createOffer() { return { type: 'offer', sdp: 'v=0' }; }
    async setLocalDescription() {}
    addEventListener() {}
    close() {}
  }
  const transport = new HybridTransport({
    wsUrl: 'ws://127.0.0.1:3000/ws',
    role: 'host',
    WebSocketImpl: FakeWS,
    RTCPeerConnectionImpl: MockRTC,
  });

  transport.connect();
  await new Promise((r) => setTimeout(r, 10));
  await transport.initiatePeer('rem-1');

  const used = transport.sendControl({ type: MSG_TYPES.REMOTE_MEDIA_STATE, state: { title: 'P2P' } }, 'rem-1');
  assert.equal(used, 'p2p');
  assert.equal(p2pSent[0].state.title, 'P2P');
});

test('ExtensionBridge detects pong, receives media-state, and sends commands over postMessage', async () => {
  const listeners = [];
  const posted = [];
  const fakeWin = {
    location: { origin: 'http://127.0.0.1:3000' },
    addEventListener(type, fn) { if (type === 'message') listeners.push(fn); },
    removeEventListener() {},
    postMessage(msg) {
      posted.push(msg);
      if (msg.type === 'ping') {
        listeners.forEach((fn) => fn({ source: fakeWin, data: { ns: 'media-remote:ext', direction: 'from-ext', type: 'pong', version: '1.0.0' } }));
      }
      if (msg.type === 'command') {
        listeners.forEach((fn) => fn({ source: fakeWin, data: { ns: 'media-remote:ext', direction: 'from-ext', type: 'command-result', requestId: msg.requestId, ok: true } }));
      }
    },
  };

  let connected = false;
  const bridge = new ExtensionBridge({ win: fakeWin, onStatusChange: (c) => { connected = c; } });
  bridge.start();
  assert.equal(connected, true);

  const res = await bridge.sendCommand({ action: 'play' });
  assert.equal(res.ok, true);
  bridge.stop();
});
