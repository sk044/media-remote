export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const ROOM_CODE_LENGTH = 6;

export const COMMANDS = Object.freeze([
  'play',
  'pause',
  'togglePlay',
  'next',
  'previous',
  'seek',
  'setVolume',
  'toggleMute',
  'queueAdd',
  'queuePlayNow',
  'queuePlayIndex',
  'queueMove',
  'queueRemove',
  'queueClear',
]);

const COMMAND_SET = new Set(COMMANDS);
const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const MAX_QUEUE_LENGTH = 50;

function sanitizeHttpUrl(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.href;
    }
  } catch {
    // ignore invalid URL
  }
  return '';
}

export function sanitizeTrack(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const videoId = typeof raw.videoId === 'string' ? raw.videoId.trim() : '';
  if (!VIDEO_ID_RE.test(videoId)) return null;
  const duration =
    typeof raw.duration === 'number' && Number.isFinite(raw.duration) && raw.duration >= 0
      ? raw.duration
      : 0;
  return {
    videoId,
    title: typeof raw.title === 'string' ? raw.title.trim().slice(0, 160) : '',
    artist: typeof raw.artist === 'string' ? raw.artist.trim().slice(0, 120) : '',
    artwork: sanitizeHttpUrl(raw.artwork),
    duration,
    ...(typeof raw.addedBy === 'string' && raw.addedBy.trim()
      ? { addedBy: raw.addedBy.trim().slice(0, 32) }
      : {}),
  };
}

export const ERROR_CODES = Object.freeze({
  INVALID_MESSAGE: 'INVALID_MESSAGE',
  ROOM_NOT_FOUND: 'ROOM_NOT_FOUND',
  REMOTE_DISABLED: 'REMOTE_DISABLED',
  INVALID_COMMAND: 'INVALID_COMMAND',
  NOT_AUTHORIZED: 'NOT_AUTHORIZED',
  HOST_DISCONNECTED: 'HOST_DISCONNECTED',
});

export const MSG_TYPES = Object.freeze({
  HOST_CREATE: 'host:create',
  HOST_SET_ENABLED: 'host:set-enabled',
  HOST_DISCONNECT_REMOTE: 'host:disconnect-remote',
  HOST_MEDIA_STATE: 'host:media-state',
  REMOTE_JOIN: 'remote:join',
  REMOTE_COMMAND: 'remote:command',
  ROOM_CREATED: 'room:created',
  ROOM_JOINED: 'room:joined',
  ROOM_STATE: 'room:state',
  HOST_REMOTE_JOINED: 'host:remote-joined',
  HOST_REMOTE_LEFT: 'host:remote-left',
  HOST_COMMAND: 'host:command',
  REMOTE_MEDIA_STATE: 'remote:media-state',
  REMOTE_ENABLED_CHANGED: 'remote:enabled-changed',
  REMOTE_DISCONNECTED: 'remote:disconnected',
  HOST_DISCONNECTED: 'host:disconnected',
  SIGNAL_OFFER: 'signal:offer',
  SIGNAL_ANSWER: 'signal:answer',
  SIGNAL_ICE: 'signal:ice',
  ERROR: 'error',
});

function defaultRandomBytes(n) {
  const bytes = new Uint8Array(n);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
}

export function generateRoomCode(randomBytesFn = defaultRandomBytes) {
  const bytes = randomBytesFn(ROOM_CODE_LENGTH);
  let code = '';
  for (let i = 0; i < ROOM_CODE_LENGTH; i += 1) {
    code += ROOM_CODE_ALPHABET[bytes[i] % ROOM_CODE_ALPHABET.length];
  }
  return code;
}

export function normalizeRoomCode(input) {
  if (typeof input !== 'string') return null;
  const cleaned = input.trim().toUpperCase();
  if (cleaned.length !== ROOM_CODE_LENGTH) return null;
  for (const ch of cleaned) {
    if (!ROOM_CODE_ALPHABET.includes(ch)) return null;
  }
  return cleaned;
}

export function validateCommand(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, code: ERROR_CODES.INVALID_COMMAND, message: 'Command payload must be an object' };
  }
  const { action, value } = payload;
  if (typeof action !== 'string' || !COMMAND_SET.has(action)) {
    return { ok: false, code: ERROR_CODES.INVALID_COMMAND, message: `Unsupported command action: ${String(action)}` };
  }
  if (action === 'seek') {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      return { ok: false, code: ERROR_CODES.INVALID_COMMAND, message: 'Seek value must be a finite number >= 0' };
    }
    return { ok: true, command: { action, value } };
  }
  if (action === 'setVolume') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return { ok: false, code: ERROR_CODES.INVALID_COMMAND, message: 'Volume value must be a finite number' };
    }
    const clamped = Math.min(1, Math.max(0, value));
    return { ok: true, command: { action, value: clamped } };
  }
  if (action === 'queueAdd' || action === 'queuePlayNow') {
    const track = sanitizeTrack(payload.track);
    if (!track) {
      return { ok: false, code: ERROR_CODES.INVALID_COMMAND, message: 'Track requires a valid 11-character YouTube videoId' };
    }
    return { ok: true, command: { action, track } };
  }
  if (action === 'queuePlayIndex' || action === 'queueRemove') {
    const { index } = payload;
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= MAX_QUEUE_LENGTH) {
      return { ok: false, code: ERROR_CODES.INVALID_COMMAND, message: 'Index must be a non-negative integer' };
    }
    return { ok: true, command: { action, index } };
  }
  if (action === 'queueMove') {
    const { from, to } = payload;
    const validFrom = typeof from === 'number' && Number.isInteger(from) && from >= 0 && from < MAX_QUEUE_LENGTH;
    const validTo = typeof to === 'number' && Number.isInteger(to) && to >= 0 && to < MAX_QUEUE_LENGTH;
    if (!validFrom || !validTo) {
      return { ok: false, code: ERROR_CODES.INVALID_COMMAND, message: 'queueMove requires valid integer from and to indices' };
    }
    return { ok: true, command: { action, from, to } };
  }
  return { ok: true, command: { action } };
}

export function createEmptyMediaState(reason = null, playerMode = 'extension') {
  return {
    available: false,
    playerMode: playerMode === 'guest' ? 'guest' : 'extension',
    adapter: null,
    reason,
    title: '',
    artist: '',
    artwork: '',
    isPlaying: false,
    currentTime: 0,
    duration: 0,
    volume: 1,
    muted: false,
    queue: [],
    queueIndex: -1,
    remoteCount: 0,
    lastActivity: null,
    updatedAt: Date.now(),
  };
}

function sanitizeActivity(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const text = typeof raw.text === 'string' ? raw.text.trim().slice(0, 120) : '';
  if (!text) return null;
  const actor = typeof raw.actor === 'string' ? raw.actor.trim().slice(0, 32) : 'Someone';
  const at = typeof raw.at === 'number' && Number.isFinite(raw.at) ? raw.at : Date.now();
  return { actor: actor || 'Someone', text, at };
}

export function normalizeMediaState(raw) {
  if (!raw || typeof raw !== 'object') {
    return createEmptyMediaState('NO_MEDIA_TAB');
  }
  const available = Boolean(raw.available);
  const playerMode = raw.playerMode === 'guest' ? 'guest' : 'extension';
  const currentTime =
    typeof raw.currentTime === 'number' && Number.isFinite(raw.currentTime) && raw.currentTime >= 0
      ? raw.currentTime
      : 0;
  const duration =
    typeof raw.duration === 'number' && Number.isFinite(raw.duration) && raw.duration >= 0
      ? raw.duration
      : 0;
  const volume =
    typeof raw.volume === 'number' && Number.isFinite(raw.volume)
      ? Math.min(1, Math.max(0, raw.volume))
      : 1;
  const updatedAt =
    typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt)
      ? raw.updatedAt
      : Date.now();
  const queue = Array.isArray(raw.queue)
    ? raw.queue.map(sanitizeTrack).filter(Boolean).slice(0, MAX_QUEUE_LENGTH)
    : [];
  let queueIndex = -1;
  if (queue.length > 0 && typeof raw.queueIndex === 'number' && Number.isInteger(raw.queueIndex)) {
    queueIndex = Math.min(queue.length - 1, Math.max(-1, raw.queueIndex));
  }
  const remoteCount =
    typeof raw.remoteCount === 'number' && Number.isInteger(raw.remoteCount) && raw.remoteCount >= 0
      ? raw.remoteCount
      : 0;

  return {
    available,
    playerMode,
    adapter: typeof raw.adapter === 'string' && raw.adapter ? raw.adapter : null,
    reason: typeof raw.reason === 'string' && raw.reason ? raw.reason : null,
    ...(typeof raw.errorDetail === 'string' && raw.errorDetail.trim()
      ? { errorDetail: raw.errorDetail.trim().slice(0, 200) }
      : {}),
    title: typeof raw.title === 'string' ? raw.title : '',
    artist: typeof raw.artist === 'string' ? raw.artist : '',
    artwork: sanitizeHttpUrl(raw.artwork),
    isPlaying: Boolean(raw.isPlaying),
    currentTime,
    duration,
    volume,
    muted: Boolean(raw.muted),
    queue,
    queueIndex,
    remoteCount,
    lastActivity: sanitizeActivity(raw.lastActivity),
    updatedAt,
  };
}

export function parseMessage(raw) {
  if (typeof raw !== 'string') {
    return { ok: false, code: ERROR_CODES.INVALID_MESSAGE, message: 'Message must be a JSON string' };
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, code: ERROR_CODES.INVALID_MESSAGE, message: 'Message must be a JSON object' };
    }
    return { ok: true, data: parsed };
  } catch {
    return { ok: false, code: ERROR_CODES.INVALID_MESSAGE, message: 'Malformed JSON' };
  }
}
