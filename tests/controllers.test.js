import test from 'node:test';
import assert from 'node:assert/strict';
import { HostController } from '../webapp/js/host-controller.js';
import { RemoteController } from '../webapp/js/remote-controller.js';
import { MSG_TYPES } from '../shared/protocol.js';

test('HostController double-enforces opt-in gating even on direct P2P commands (Review Focus #1)', async () => {
  const extCommands = [];
  const transportSent = [];
  const host = new HostController({
    bridge: {
      start() {},
      stop() {},
      isConnected: () => true,
      sendCommand: async (cmd) => { extCommands.push(cmd); return { ok: true }; },
    },
    transport: {
      connect() {},
      disconnect() {},
      sendSignal(m) { transportSent.push(m); },
      sendControl(m) { transportSent.push(m); return 'relay'; },
      initiatePeer: async () => {},
      closePeer() {},
      getPeerMode: () => 'relay',
    },
  });

  // Disabled by default -> incoming command MUST NOT reach extension
  await host.handleIncomingMessage({ type: MSG_TYPES.HOST_COMMAND, remoteId: 'r1', command: { action: 'play' } });
  assert.equal(extCommands.length, 0);

  // Enable -> command reaches extension
  host.setEnabled(true);
  await host.handleIncomingMessage({ type: MSG_TYPES.HOST_COMMAND, remoteId: 'r1', command: { action: 'play' } });
  assert.deepEqual(extCommands, [{ action: 'play' }]);
});

test('RemoteController reflects host disabled and host disconnected states cleanly (Review Focus #3)', () => {
  const sent = [];
  const snapshots = [];
  const remote = new RemoteController({
    transport: {
      connect() {},
      disconnect() {},
      sendSignal(m) { sent.push(m); },
      sendControl(m) { sent.push(m); return 'relay'; },
      getPeerMode: () => 'relay',
    },
    onStateChange: (s) => snapshots.push(structuredClone(s)),
  });

  remote.handleIncomingMessage({
    type: MSG_TYPES.ROOM_JOINED,
    roomCode: 'ABC234',
    enabled: false,
    mediaState: { available: true, title: 'Song A', artist: 'Artist A', currentTime: 10, duration: 120, volume: 0.8, isPlaying: true },
  });
  assert.equal(snapshots.at(-1).hostEnabled, false);
  assert.equal(remote.sendCommand('play'), false);

  remote.handleIncomingMessage({ type: MSG_TYPES.REMOTE_ENABLED_CHANGED, enabled: true });
  assert.equal(remote.sendCommand('play'), true);
  assert.equal(sent.at(-1).type, MSG_TYPES.REMOTE_COMMAND);

  remote.handleIncomingMessage({ type: MSG_TYPES.HOST_DISCONNECTED });
  assert.equal(snapshots.at(-1).hostDisconnected, true);
  assert.equal(remote.sendCommand('pause'), false);
});
