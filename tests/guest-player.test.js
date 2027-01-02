import test from 'node:test';
import assert from 'node:assert/strict';
import { GuestPlayer } from '../webapp/js/guest-player.js';
import { HostController } from '../webapp/js/host-controller.js';
import { RemoteController } from '../webapp/js/remote-controller.js';
import { MSG_TYPES } from '../shared/protocol.js';

function createMockYtFactory() {
  const loaded = [];
  let stateCb = null;
  let errorCb = null;
  const player = {
    _playing: false,
    _time: 0,
    _duration: 240,
    _volume: 80,
    _muted: false,
    loadVideoById(id) { loaded.push(id); this._playing = true; this._time = 0; stateCb?.({ data: 1 }); },
    playVideo() { this._playing = true; stateCb?.({ data: 1 }); },
    pauseVideo() { this._playing = false; stateCb?.({ data: 2 }); },
    stopVideo() { this._playing = false; this._time = 0; },
    seekTo(sec) { this._time = sec; },
    setVolume(pct) { this._volume = pct; },
    getVolume() { return this._volume; },
    mute() { this._muted = true; },
    unMute() { this._muted = false; },
    isMuted() { return this._muted; },
    getCurrentTime() { return this._time; },
    getDuration() { return this._duration; },
    getPlayerState() { return this._playing ? 1 : 2; },
    destroy() { this._destroyed = true; },
  };
  const factory = async ({ onStateChange, onError }) => {
    stateCb = onStateChange;
    errorCb = onError;
    return player;
  };
  return {
    factory,
    player,
    loaded,
    triggerEnded: () => stateCb?.({ data: 0 }),
    triggerError: (code) => errorCb?.({ data: code }),
  };
}

const trackA = { videoId: 'aaaaaaaaaaa', title: 'Track A', artist: 'Artist A', artwork: 'https://i.ytimg.com/vi/aaaaaaaaaaa/hqdefault.jpg', duration: 240 };
const trackB = { videoId: 'bbbbbbbbbbb', title: 'Track B', artist: 'Artist B', artwork: 'https://i.ytimg.com/vi/bbbbbbbbbbb/hqdefault.jpg', duration: 180 };

test('GuestPlayer manages queue, playback controls, auto-advance on end, and embed-error skip', async () => {
  const yt = createMockYtFactory();
  const states = [];
  const notices = [];
  const gp = new GuestPlayer({
    playerFactory: yt.factory,
    onMediaState: (s) => states.push(structuredClone(s)),
    onErrorNotice: (msg) => notices.push(msg),
    pollIntervalMs: 60000,
  });

  try {
    gp.start();
    assert.equal(states.at(-1).playerMode, 'guest');
    assert.equal(states.at(-1).available, true);

    await gp.sendCommand({ action: 'queueAdd', track: trackA });
    assert.deepEqual(yt.loaded, ['aaaaaaaaaaa']);
    assert.equal(states.at(-1).title, 'Track A');
    assert.equal(states.at(-1).queueIndex, 0);

    await gp.sendCommand({ action: 'queueAdd', track: trackB });
    assert.equal(states.at(-1).queue.length, 2);
    assert.equal(states.at(-1).queueIndex, 0);

    await gp.sendCommand({ action: 'pause' });
    assert.equal(yt.player._playing, false);

    await gp.sendCommand({ action: 'seek', value: 50 });
    assert.equal(yt.player._time, 50);

    await gp.sendCommand({ action: 'setVolume', value: 0.4 });
    assert.equal(yt.player._volume, 40);

    // Track ends -> auto-advances to Track B
    yt.triggerEnded();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(yt.loaded.at(-1), 'bbbbbbbbbbb');
    assert.equal(states.at(-1).title, 'Track B');
    assert.equal(states.at(-1).queueIndex, 1);

    // Embed error on Track A -> notifies and skips forward to Track B
    await gp.sendCommand({ action: 'queuePlayIndex', index: 0 });
    yt.triggerError(150);
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(notices.length >= 1);
    assert.equal(states.at(-1).queueIndex, 1);

    // Remove current track -> falls back cleanly
    await gp.sendCommand({ action: 'queueRemove', index: 1 });
    assert.equal(states.at(-1).queue.length, 1);
    assert.equal(states.at(-1).queueIndex, 0);
  } finally {
    gp.stop();
  }
});

test('Dual-Mode HostController routes queue commands to GuestPlayer ONLY when opt-in enabled', async () => {
  const yt = createMockYtFactory();
  const signals = [];
  let host;
  const guestPlayer = new GuestPlayer({
    playerFactory: yt.factory,
    onMediaState: (s) => host.handleGuestMediaState(s),
    pollIntervalMs: 60000,
  });

  host = new HostController({
    bridge: { start() {}, stop() {}, isConnected: () => false, sendCommand: async () => ({ ok: false }) },
    guestPlayer,
    transport: {
      connect() {},
      disconnect() {},
      sendSignal(m) { signals.push(m); },
      sendP2P() { return false; },
      initiatePeer: async () => {},
      closePeer() {},
      closeAllPeers() {},
      getPeerMode: () => 'relay',
    },
  });

  try {
    host.setPlayerMode('guest');
    assert.equal(host.state.playerMode, 'guest');
    assert.equal(host.state.mediaState.playerMode, 'guest');

    // Disabled by default -> queueAdd MUST be blocked
    await host.handleIncomingMessage({ type: MSG_TYPES.HOST_COMMAND, remoteId: 'r1', command: { action: 'queueAdd', track: trackA } });
    assert.equal(yt.loaded.length, 0);

    // Enable remote control -> queueAdd plays in GuestPlayer
    host.setEnabled(true);
    await host.handleIncomingMessage({ type: MSG_TYPES.HOST_COMMAND, remoteId: 'r1', command: { action: 'queueAdd', track: trackA } });
    assert.deepEqual(yt.loaded, ['aaaaaaaaaaa']);
  } finally {
    guestPlayer.stop();
  }
});

test('RemoteController sends validated queue commands when guest mode and host enabled', () => {
  const sent = [];
  const remote = new RemoteController({
    transport: {
      connect() {},
      disconnect() {},
      sendSignal(m) { sent.push(m); },
      sendControl(m) { sent.push(m); return 'relay'; },
      getPeerMode: () => 'relay',
    },
  });

  remote.handleIncomingMessage({
    type: MSG_TYPES.ROOM_JOINED,
    roomCode: 'ABC234',
    enabled: true,
    mediaState: { available: true, playerMode: 'guest', queue: [], queueIndex: -1 },
  });

  assert.equal(remote.sendQueueCommand('queueAdd', { track: trackA }), true);
  assert.equal(sent.at(-1).command.action, 'queueAdd');
  assert.equal(sent.at(-1).command.track.videoId, 'aaaaaaaaaaa');

  assert.equal(remote.sendQueueCommand('queueRemove', { index: 0 }), true);
  assert.equal(sent.at(-1).command.action, 'queueRemove');
  assert.equal(sent.at(-1).command.index, 0);

  assert.equal(remote.sendQueueCommand('queueMove', { from: 1, to: 0 }), true);
  assert.equal(sent.at(-1).command.action, 'queueMove');
  assert.equal(sent.at(-1).command.from, 1);
  assert.equal(sent.at(-1).command.to, 0);
});

test('GuestPlayer queueMove reorders tracks and preserves active queueIndex without restarting playback', async () => {
  const yt = createMockYtFactory();
  const trackC = { videoId: 'ccccccccccc', title: 'Track C', artist: 'Artist C', artwork: '', duration: 200 };
  const gp = new GuestPlayer({ playerFactory: yt.factory, pollIntervalMs: 60000 });
  try {
    gp.start();
    await gp.sendCommand({ action: 'queueAdd', track: trackA });
    await gp.sendCommand({ action: 'queueAdd', track: trackB });
    await gp.sendCommand({ action: 'queueAdd', track: trackC });
    await gp.sendCommand({ action: 'queuePlayIndex', index: 1 }); // playing Track B (index 1)
    const loadCountBefore = yt.loaded.length;

    // Move Track C (2) above Track B (to index 0) -> [C, A, B], current index shifts 1 -> 2
    await gp.sendCommand({ action: 'queueMove', from: 2, to: 0 });
    let s = gp.getState();
    assert.deepEqual(s.queue.map((t) => t.videoId), ['ccccccccccc', 'aaaaaaaaaaa', 'bbbbbbbbbbb']);
    assert.equal(s.queueIndex, 2);
    assert.equal(s.title, 'Track B');
    assert.equal(yt.loaded.length, loadCountBefore, 'reordering must not reload playing video');

    // Move currently playing Track B (2) to index 0 -> [B, C, A], current index becomes 0
    await gp.sendCommand({ action: 'queueMove', from: 2, to: 0 });
    s = gp.getState();
    assert.deepEqual(s.queue.map((t) => t.videoId), ['bbbbbbbbbbb', 'ccccccccccc', 'aaaaaaaaaaa']);
    assert.equal(s.queueIndex, 0);
    assert.equal(s.title, 'Track B');

    // Move Track C (1) after Track A (2) -> [B, A, C], current index stays 0
    await gp.sendCommand({ action: 'queueMove', from: 1, to: 2 });
    s = gp.getState();
    assert.deepEqual(s.queue.map((t) => t.videoId), ['bbbbbbbbbbb', 'aaaaaaaaaaa', 'ccccccccccc']);
    assert.equal(s.queueIndex, 0);
  } finally {
    gp.stop();
  }
});

test('Multi-user HostController serializes concurrent edits, stamps addedBy, and broadcasts remoteCount + lastActivity', async () => {
  const yt = createMockYtFactory();
  const broadcasts = [];
  let host;
  const guestPlayer = new GuestPlayer({
    playerFactory: yt.factory,
    onMediaState: (s) => host.handleGuestMediaState(s),
    pollIntervalMs: 60000,
  });

  host = new HostController({
    bridge: { start() {}, stop() {}, isConnected: () => false, sendCommand: async () => ({ ok: false }) },
    guestPlayer,
    transport: {
      connect() {},
      disconnect() {},
      sendSignal(m) { broadcasts.push(m); },
      sendP2P() { return false; },
      initiatePeer: async () => {},
      closePeer() {},
      closeAllPeers() {},
      getPeerMode: () => 'relay',
    },
  });

  try {
    host.setPlayerMode('guest');
    host.setEnabled(true);
    await host.handleIncomingMessage({ type: MSG_TYPES.HOST_REMOTE_JOINED, remote: { id: 'r1', deviceName: 'Shubham' } });
    await host.handleIncomingMessage({ type: MSG_TYPES.HOST_REMOTE_JOINED, remote: { id: 'r2', deviceName: 'Alex' } });
    assert.equal(host.state.mediaState.remoteCount, 2);

    // Both users add tracks concurrently
    await Promise.all([
      host.handleIncomingMessage({ type: MSG_TYPES.HOST_COMMAND, remoteId: 'r1', command: { action: 'queueAdd', track: trackA } }),
      host.handleIncomingMessage({ type: MSG_TYPES.HOST_COMMAND, remoteId: 'r2', command: { action: 'queueAdd', track: trackB } }),
    ]);

    assert.equal(host.state.mediaState.queue.length, 2);
    assert.equal(host.state.mediaState.queue[0].addedBy, 'Shubham');
    assert.equal(host.state.mediaState.queue[1].addedBy, 'Alex');
    assert.equal(host.state.mediaState.lastActivity.actor, 'Alex');
    assert.equal(host.state.mediaState.remoteCount, 2);

    // Alex reorders queue so Track B is first; Shubham toggles pause
    await host.handleIncomingMessage({ type: MSG_TYPES.HOST_COMMAND, remoteId: 'r2', command: { action: 'queueMove', from: 1, to: 0 } });
    assert.deepEqual(host.state.mediaState.queue.map((t) => t.videoId), ['bbbbbbbbbbb', 'aaaaaaaaaaa']);
    assert.equal(host.state.mediaState.lastActivity.actor, 'Alex');

    await host.handleIncomingMessage({ type: MSG_TYPES.HOST_COMMAND, remoteId: 'r1', command: { action: 'pause' } });
    assert.equal(host.state.mediaState.isPlaying, false);
    assert.equal(host.state.mediaState.lastActivity.actor, 'Shubham');
  } finally {
    guestPlayer.stop();
  }
});
