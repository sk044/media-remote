import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ROOM_CODE_ALPHABET,
  ERROR_CODES,
  generateRoomCode,
  normalizeRoomCode,
  validateCommand,
  normalizeMediaState,
  createEmptyMediaState,
  parseMessage,
} from '../shared/protocol.js';

test('generateRoomCode returns 6 unambiguous characters', () => {
  const code = generateRoomCode();
  assert.equal(code.length, 6);
  for (const ch of code) {
    assert.ok(ROOM_CODE_ALPHABET.includes(ch), `unexpected char ${ch}`);
  }
});

test('normalizeRoomCode trims, uppercases, and rejects invalid characters', () => {
  assert.equal(normalizeRoomCode(' ab23cd '), 'AB23CD');
  assert.equal(normalizeRoomCode('AB01OL'), null);
  assert.equal(normalizeRoomCode('SHORT'), null);
  assert.equal(normalizeRoomCode(123456), null);
});

test('validateCommand accepts valid actions and clamps/rejects invalid payloads', () => {
  assert.deepEqual(validateCommand({ action: 'play' }), { ok: true, command: { action: 'play' } });
  assert.deepEqual(validateCommand({ action: 'seek', value: 42.5 }), { ok: true, command: { action: 'seek', value: 42.5 } });
  assert.deepEqual(validateCommand({ action: 'setVolume', value: 1.5 }), { ok: true, command: { action: 'setVolume', value: 1 } });
  assert.deepEqual(validateCommand({ action: 'setVolume', value: -0.4 }), { ok: true, command: { action: 'setVolume', value: 0 } });

  const badSeekNeg = validateCommand({ action: 'seek', value: -5 });
  assert.equal(badSeekNeg.ok, false);
  assert.equal(badSeekNeg.code, ERROR_CODES.INVALID_COMMAND);

  const badSeekNaN = validateCommand({ action: 'seek', value: Number.NaN });
  assert.equal(badSeekNaN.ok, false);
  assert.equal(badSeekNaN.code, ERROR_CODES.INVALID_COMMAND);

  const badVol = validateCommand({ action: 'setVolume', value: 'loud' });
  assert.equal(badVol.ok, false);
  assert.equal(badVol.code, ERROR_CODES.INVALID_COMMAND);

  const badAction = validateCommand({ action: 'deleteEverything' });
  assert.equal(badAction.ok, false);
  assert.equal(badAction.code, ERROR_CODES.INVALID_COMMAND);
});

test('normalizeMediaState sanitizes missing and out-of-range fields', () => {
  const state = normalizeMediaState({
    available: true,
    adapter: 'youtube-music',
    title: 'Song',
    artist: 'Artist',
    currentTime: -10,
    duration: Number.NaN,
    volume: 3,
    isPlaying: 1,
    muted: 0,
  });
  assert.equal(state.available, true);
  assert.equal(state.currentTime, 0);
  assert.equal(state.duration, 0);
  assert.equal(state.volume, 1);
  assert.equal(state.isPlaying, true);
  assert.equal(state.muted, false);
  assert.equal(createEmptyMediaState('NO_MEDIA_TAB').reason, 'NO_MEDIA_TAB');
});

test('parseMessage rejects malformed JSON and non-object payloads', () => {
  assert.equal(parseMessage('{bad').ok, false);
  assert.equal(parseMessage('[]').ok, false);
  assert.equal(parseMessage('{"type":"ping"}').ok, true);
});

test('validateCommand supports queue commands and rejects invalid videoIds or indices', () => {
  const validTrack = {
    videoId: 'dX3k_QDnzHE',
    title: 'Midnight City',
    artist: 'M83',
    artwork: 'https://i.ytimg.com/vi/dX3k_QDnzHE/hqdefault.jpg',
    duration: 244,
  };

  const addRes = validateCommand({ action: 'queueAdd', track: validTrack });
  assert.equal(addRes.ok, true);
  assert.equal(addRes.command.action, 'queueAdd');
  assert.equal(addRes.command.track.videoId, 'dX3k_QDnzHE');

  const playNowRes = validateCommand({ action: 'queuePlayNow', track: validTrack });
  assert.equal(playNowRes.ok, true);

  assert.equal(validateCommand({ action: 'queueAdd', track: { videoId: 'bad!' } }).ok, false);
  assert.equal(validateCommand({ action: 'queueAdd', track: { videoId: 'dX3k_QDnzHE', artwork: 'javascript:alert(1)' } }).command.track.artwork, '');

  assert.deepEqual(validateCommand({ action: 'queuePlayIndex', index: 2 }), { ok: true, command: { action: 'queuePlayIndex', index: 2 } });
  assert.equal(validateCommand({ action: 'queuePlayIndex', index: -1 }).ok, false);
  assert.equal(validateCommand({ action: 'queueRemove', index: 1.5 }).ok, false);
  assert.deepEqual(validateCommand({ action: 'queueClear' }), { ok: true, command: { action: 'queueClear' } });
});

test('normalizeMediaState sanitizes playerMode, queue, and queueIndex', () => {
  const state = normalizeMediaState({
    available: true,
    playerMode: 'guest',
    queue: [
      { videoId: 'dX3k_QDnzHE', title: 'Track 1', artist: 'A1', duration: 100 },
      { videoId: 'invalid', title: 'Bad' },
    ],
    queueIndex: 5,
  });
  assert.equal(state.playerMode, 'guest');
  assert.equal(state.queue.length, 1);
  assert.equal(state.queue[0].videoId, 'dX3k_QDnzHE');
  assert.equal(state.queueIndex, 0);

  const defaultState = normalizeMediaState({ available: true });
  assert.equal(defaultState.playerMode, 'extension');
  assert.deepEqual(defaultState.queue, []);
  assert.equal(defaultState.queueIndex, -1);
});

test('validateCommand supports queueMove and preserves addedBy on tracks', () => {
  assert.deepEqual(validateCommand({ action: 'queueMove', from: 2, to: 0 }), {
    ok: true,
    command: { action: 'queueMove', from: 2, to: 0 },
  });
  assert.equal(validateCommand({ action: 'queueMove', from: -1, to: 0 }).ok, false);
  assert.equal(validateCommand({ action: 'queueMove', from: 0, to: 1.5 }).ok, false);
  assert.equal(validateCommand({ action: 'queueMove', from: 0, to: 999 }).ok, false);

  const addRes = validateCommand({
    action: 'queueAdd',
    track: { videoId: 'dX3k_QDnzHE', title: 'Song', addedBy: '  Alex  ' },
  });
  assert.equal(addRes.ok, true);
  assert.equal(addRes.command.track.addedBy, 'Alex');

  const state = normalizeMediaState({
    available: true,
    remoteCount: 3,
    lastActivity: { actor: 'Alex', text: 'reordered queue', at: 12345 },
  });
  assert.equal(state.remoteCount, 3);
  assert.deepEqual(state.lastActivity, { actor: 'Alex', text: 'reordered queue', at: 12345 });
});
