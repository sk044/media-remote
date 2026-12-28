import test from 'node:test';
import assert from 'node:assert/strict';
import { RoomManager } from '../server/room-manager.js';
import { MSG_TYPES, ERROR_CODES } from '../shared/protocol.js';

function createMockClient() {
  const messages = [];
  return {
    messages,
    closed: false,
    send(payload) { messages.push(payload); },
    close() { this.closed = true; },
  };
}

test('host creates room disabled by default; remote joins and commands are blocked until enabled', () => {
  const rm = new RoomManager({ codeGenerator: () => 'ABC234', idGenerator: () => 'rem-1' });
  const host = createMockClient();
  const remote = createMockClient();

  rm.handleMessage(host, { type: MSG_TYPES.HOST_CREATE });
  assert.equal(host.messages.at(-1).type, MSG_TYPES.ROOM_CREATED);
  assert.equal(host.messages.at(-1).roomCode, 'ABC234');
  assert.equal(host.messages.at(-1).enabled, false);

  rm.handleMessage(remote, { type: MSG_TYPES.REMOTE_JOIN, roomCode: 'abc234', deviceName: 'Pixel' });
  assert.equal(remote.messages.at(-1).type, MSG_TYPES.ROOM_JOINED);
  assert.equal(remote.messages.at(-1).enabled, false);
  assert.equal(host.messages.at(-1).type, MSG_TYPES.HOST_REMOTE_JOINED);
  assert.equal(host.messages.at(-1).remote.id, 'rem-1');

  // Review Focus #1: commands rejected when host toggle is OFF
  rm.handleMessage(remote, { type: MSG_TYPES.REMOTE_COMMAND, command: { action: 'play' } });
  assert.equal(remote.messages.at(-1).type, MSG_TYPES.ERROR);
  assert.equal(remote.messages.at(-1).code, ERROR_CODES.REMOTE_DISABLED);
  assert.equal(host.messages.filter((m) => m.type === MSG_TYPES.HOST_COMMAND).length, 0);

  // Enable remote control -> command forwarded
  rm.handleMessage(host, { type: MSG_TYPES.HOST_SET_ENABLED, enabled: true });
  assert.equal(remote.messages.at(-1).type, MSG_TYPES.REMOTE_ENABLED_CHANGED);
  assert.equal(remote.messages.at(-1).enabled, true);

  rm.handleMessage(remote, { type: MSG_TYPES.REMOTE_COMMAND, command: { action: 'seek', value: 30 } });
  const forwarded = host.messages.at(-1);
  assert.equal(forwarded.type, MSG_TYPES.HOST_COMMAND);
  assert.equal(forwarded.remoteId, 'rem-1');
  assert.deepEqual(forwarded.command, { action: 'seek', value: 30 });
});

test('host can broadcast media state, relay WebRTC signals, and disconnect a remote', () => {
  const rm = new RoomManager({ codeGenerator: () => 'XYZ789', idGenerator: () => 'rem-2' });
  const host = createMockClient();
  const remote = createMockClient();

  rm.handleMessage(host, { type: MSG_TYPES.HOST_CREATE });
  rm.handleMessage(remote, { type: MSG_TYPES.REMOTE_JOIN, roomCode: 'XYZ789', deviceName: 'Phone' });

  rm.handleMessage(host, { type: MSG_TYPES.HOST_MEDIA_STATE, state: { available: true, title: 'Track 1', isPlaying: true } });
  assert.equal(remote.messages.at(-1).type, MSG_TYPES.REMOTE_MEDIA_STATE);
  assert.equal(remote.messages.at(-1).state.title, 'Track 1');

  rm.handleMessage(host, { type: MSG_TYPES.SIGNAL_OFFER, targetId: 'rem-2', sdp: { type: 'offer', sdp: 'v=0' } });
  assert.equal(remote.messages.at(-1).type, MSG_TYPES.SIGNAL_OFFER);
  assert.equal(remote.messages.at(-1).fromId, 'host');

  rm.handleMessage(remote, { type: MSG_TYPES.SIGNAL_ANSWER, sdp: { type: 'answer', sdp: 'v=0' } });
  assert.equal(host.messages.at(-1).type, MSG_TYPES.SIGNAL_ANSWER);
  assert.equal(host.messages.at(-1).fromId, 'rem-2');

  rm.handleMessage(host, { type: MSG_TYPES.HOST_DISCONNECT_REMOTE, remoteId: 'rem-2' });
  assert.equal(remote.messages.at(-1).type, MSG_TYPES.REMOTE_DISCONNECTED);
  assert.equal(rm.getRoom('XYZ789').remotes.length, 0);
});

test('host disconnect notifies all remotes and cleans up room (Review Focus #3)', () => {
  const rm = new RoomManager({ codeGenerator: () => 'DEF456', idGenerator: () => 'rem-3' });
  const host = createMockClient();
  const remote = createMockClient();

  rm.handleMessage(host, { type: MSG_TYPES.HOST_CREATE });
  rm.handleMessage(remote, { type: MSG_TYPES.REMOTE_JOIN, roomCode: 'DEF456' });

  rm.handleDisconnect(host);
  assert.equal(remote.messages.at(-1).type, MSG_TYPES.HOST_DISCONNECTED);
  assert.equal(rm.getRoom('DEF456'), null);
  assert.equal(rm.getRoomCount(), 0);
});
