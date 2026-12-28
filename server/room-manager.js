import crypto from 'node:crypto';
import {
  MSG_TYPES,
  ERROR_CODES,
  generateRoomCode,
  normalizeRoomCode,
  validateCommand,
  normalizeMediaState,
  createEmptyMediaState,
} from '../shared/protocol.js';

function defaultIdGenerator() {
  return crypto.randomUUID().slice(0, 8);
}

function sanitizeDeviceName(raw) {
  if (typeof raw !== 'string') return 'Remote Device';
  const trimmed = raw.trim().slice(0, 48);
  return trimmed || 'Remote Device';
}

export class RoomManager {
  constructor({ codeGenerator = generateRoomCode, idGenerator = defaultIdGenerator } = {}) {
    this._codeGenerator = codeGenerator;
    this._idGenerator = idGenerator;
    this._rooms = new Map();
    this._clientMeta = new Map();
  }

  getRoomCount() {
    return this._rooms.size;
  }

  getRoom(code) {
    const normalized = normalizeRoomCode(code);
    if (!normalized) return null;
    const room = this._rooms.get(normalized);
    if (!room) return null;
    return {
      roomCode: room.roomCode,
      enabled: room.enabled,
      mediaState: room.mediaState,
      remotes: Array.from(room.remotes.values()).map(({ id, deviceName, joinedAt }) => ({
        id,
        deviceName,
        joinedAt,
      })),
    };
  }

  handleMessage(client, msg) {
    if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') {
      this._sendError(client, ERROR_CODES.INVALID_MESSAGE, 'Message missing valid type');
      return;
    }

    switch (msg.type) {
      case MSG_TYPES.HOST_CREATE:
        this._handleHostCreate(client);
        break;
      case MSG_TYPES.HOST_SET_ENABLED:
        this._handleHostSetEnabled(client, msg);
        break;
      case MSG_TYPES.HOST_MEDIA_STATE:
        this._handleHostMediaState(client, msg);
        break;
      case MSG_TYPES.HOST_DISCONNECT_REMOTE:
        this._handleHostDisconnectRemote(client, msg);
        break;
      case MSG_TYPES.REMOTE_JOIN:
        this._handleRemoteJoin(client, msg);
        break;
      case MSG_TYPES.REMOTE_COMMAND:
        this._handleRemoteCommand(client, msg);
        break;
      case MSG_TYPES.SIGNAL_OFFER:
      case MSG_TYPES.SIGNAL_ANSWER:
      case MSG_TYPES.SIGNAL_ICE:
        this._handleSignal(client, msg);
        break;
      default:
        this._sendError(client, ERROR_CODES.INVALID_MESSAGE, `Unknown message type: ${msg.type}`);
    }
  }

  handleDisconnect(client) {
    const meta = this._clientMeta.get(client);
    if (!meta) return;
    this._clientMeta.delete(client);

    const room = this._rooms.get(meta.roomCode);
    if (!room) return;

    if (meta.role === 'host') {
      for (const remoteEntry of room.remotes.values()) {
        this._clientMeta.delete(remoteEntry.client);
        this._safeSend(remoteEntry.client, {
          type: MSG_TYPES.HOST_DISCONNECTED,
          roomCode: room.roomCode,
        });
      }
      room.remotes.clear();
      this._rooms.delete(room.roomCode);
      return;
    }

    if (meta.role === 'remote') {
      if (room.remotes.delete(meta.remoteId)) {
        this._safeSend(room.host, {
          type: MSG_TYPES.HOST_REMOTE_LEFT,
          remoteId: meta.remoteId,
        });
      }
    }
  }

  _handleHostCreate(client) {
    if (this._clientMeta.has(client)) {
      this.handleDisconnect(client);
    }
    let roomCode = null;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const candidate = normalizeRoomCode(this._codeGenerator());
      if (candidate && !this._rooms.has(candidate)) {
        roomCode = candidate;
        break;
      }
    }
    if (!roomCode) {
      this._sendError(client, ERROR_CODES.INVALID_MESSAGE, 'Failed to allocate unique room code');
      return;
    }

    const room = {
      roomCode,
      host: client,
      enabled: false,
      mediaState: createEmptyMediaState('NO_EXTENSION'),
      remotes: new Map(),
      createdAt: Date.now(),
    };
    this._rooms.set(roomCode, room);
    this._clientMeta.set(client, { role: 'host', roomCode, remoteId: null });

    this._safeSend(client, {
      type: MSG_TYPES.ROOM_CREATED,
      roomCode,
      enabled: false,
    });
  }

  _handleHostSetEnabled(client, msg) {
    const room = this._requireHostRoom(client);
    if (!room) return;

    room.enabled = Boolean(msg.enabled);
    for (const remoteEntry of room.remotes.values()) {
      this._safeSend(remoteEntry.client, {
        type: MSG_TYPES.REMOTE_ENABLED_CHANGED,
        enabled: room.enabled,
      });
    }
  }

  _handleHostMediaState(client, msg) {
    const room = this._requireHostRoom(client);
    if (!room) return;

    room.mediaState = normalizeMediaState(msg.state);
    for (const remoteEntry of room.remotes.values()) {
      this._safeSend(remoteEntry.client, {
        type: MSG_TYPES.REMOTE_MEDIA_STATE,
        state: room.mediaState,
      });
    }
  }

  _handleHostDisconnectRemote(client, msg) {
    const room = this._requireHostRoom(client);
    if (!room) return;

    const remoteId = typeof msg.remoteId === 'string' ? msg.remoteId : '';
    const remoteEntry = room.remotes.get(remoteId);
    if (!remoteEntry) return;

    room.remotes.delete(remoteId);
    this._clientMeta.delete(remoteEntry.client);
    this._safeSend(remoteEntry.client, {
      type: MSG_TYPES.REMOTE_DISCONNECTED,
      reason: 'DISCONNECTED_BY_HOST',
    });
    this._safeSend(room.host, {
      type: MSG_TYPES.HOST_REMOTE_LEFT,
      remoteId,
    });
  }

  _handleRemoteJoin(client, msg) {
    if (this._clientMeta.has(client)) {
      this.handleDisconnect(client);
    }

    const roomCode = normalizeRoomCode(msg.roomCode);
    if (!roomCode || !this._rooms.has(roomCode)) {
      this._sendError(client, ERROR_CODES.ROOM_NOT_FOUND, 'Room code not found or expired');
      return;
    }

    const room = this._rooms.get(roomCode);
    const remoteId = String(this._idGenerator());
    const deviceName = sanitizeDeviceName(msg.deviceName);
    const joinedAt = Date.now();

    room.remotes.set(remoteId, { id: remoteId, deviceName, joinedAt, client });
    this._clientMeta.set(client, { role: 'remote', roomCode, remoteId });

    this._safeSend(client, {
      type: MSG_TYPES.ROOM_JOINED,
      roomCode,
      remoteId,
      enabled: room.enabled,
      mediaState: room.mediaState,
    });

    this._safeSend(room.host, {
      type: MSG_TYPES.HOST_REMOTE_JOINED,
      remote: { id: remoteId, deviceName, joinedAt },
    });
  }

  _handleRemoteCommand(client, msg) {
    const meta = this._clientMeta.get(client);
    if (!meta || meta.role !== 'remote') {
      this._sendError(client, ERROR_CODES.NOT_AUTHORIZED, 'Only connected remotes may send commands');
      return;
    }

    const room = this._rooms.get(meta.roomCode);
    if (!room) {
      this._sendError(client, ERROR_CODES.HOST_DISCONNECTED, 'Host is no longer connected');
      return;
    }

    if (!room.enabled) {
      this._sendError(client, ERROR_CODES.REMOTE_DISABLED, 'Remote control is currently disabled by the host');
      return;
    }

    const validated = validateCommand(msg.command);
    if (!validated.ok) {
      this._sendError(client, validated.code, validated.message);
      return;
    }

    this._safeSend(room.host, {
      type: MSG_TYPES.HOST_COMMAND,
      remoteId: meta.remoteId,
      command: validated.command,
    });
  }

  _handleSignal(client, msg) {
    const meta = this._clientMeta.get(client);
    if (!meta) {
      this._sendError(client, ERROR_CODES.NOT_AUTHORIZED, 'Must join a room before signaling');
      return;
    }

    const room = this._rooms.get(meta.roomCode);
    if (!room) return;

    if (meta.role === 'host') {
      const target = room.remotes.get(msg.targetId);
      if (!target) return;
      this._safeSend(target.client, {
        type: msg.type,
        fromId: 'host',
        ...(msg.sdp !== undefined ? { sdp: msg.sdp } : {}),
        ...(msg.candidate !== undefined ? { candidate: msg.candidate } : {}),
      });
      return;
    }

    if (meta.role === 'remote') {
      this._safeSend(room.host, {
        type: msg.type,
        fromId: meta.remoteId,
        ...(msg.sdp !== undefined ? { sdp: msg.sdp } : {}),
        ...(msg.candidate !== undefined ? { candidate: msg.candidate } : {}),
      });
    }
  }

  _requireHostRoom(client) {
    const meta = this._clientMeta.get(client);
    if (!meta || meta.role !== 'host') {
      this._sendError(client, ERROR_CODES.NOT_AUTHORIZED, 'Host authorization required');
      return null;
    }
    const room = this._rooms.get(meta.roomCode);
    if (!room) {
      this._sendError(client, ERROR_CODES.ROOM_NOT_FOUND, 'Room does not exist');
      return null;
    }
    return room;
  }

  _sendError(client, code, message) {
    this._safeSend(client, { type: MSG_TYPES.ERROR, code, message });
  }

  _safeSend(client, payload) {
    try {
      client.send(payload);
    } catch {
      // Ignore write errors from half-closed sockets; close handler cleans up.
    }
  }
}
