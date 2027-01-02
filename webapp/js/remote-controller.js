import {
  MSG_TYPES,
  normalizeRoomCode,
  validateCommand,
  normalizeMediaState,
  createEmptyMediaState,
} from '../../shared/protocol.js';

export class RemoteController {
  constructor({ transport, deviceName = 'Phone Remote', onStateChange = () => {} }) {
    this._transport = transport;
    this._deviceName = deviceName;
    this._onStateChange = onStateChange;

    this.state = {
      connected: false,
      joined: false,
      roomCode: '',
      remoteId: null,
      hostEnabled: false,
      hostDisconnected: false,
      kicked: false,
      transportMode: 'relay',
      mediaState: createEmptyMediaState('WAITING_FOR_HOST'),
      lastError: null,
    };

    this._pendingRoomCode = null;
    this._tickTimer = null;
    this._scrubbing = false;
  }

  setDeviceName(name) {
    if (typeof name === 'string' && name.trim()) {
      this._deviceName = name.trim().slice(0, 32);
    }
  }

  joinRoom(code) {
    const normalized = normalizeRoomCode(code);
    if (!normalized) {
      this.state.lastError = 'Enter a valid 6-character pairing code.';
      this._emit();
      return false;
    }
    this._pendingRoomCode = normalized;
    this.state.roomCode = normalized;
    this.state.hostDisconnected = false;
    this.state.kicked = false;
    this.state.lastError = null;
    this._emit();

    if (this.state.connected) {
      this._sendJoin();
    } else {
      this._transport.connect();
    }
    return true;
  }

  leaveRoom() {
    this._stopTicker();
    this._pendingRoomCode = null;
    this._transport.disconnect();
    this.state.connected = false;
    this.state.joined = false;
    this.state.roomCode = '';
    this.state.remoteId = null;
    this.state.hostDisconnected = false;
    this.state.kicked = false;
    this.state.transportMode = 'relay';
    this.state.mediaState = createEmptyMediaState('WAITING_FOR_HOST');
    this._emit();
  }

  setScrubbing(active) {
    this._scrubbing = Boolean(active);
  }

  handleConnectionChange(connected) {
    this.state.connected = connected;
    if (connected && this._pendingRoomCode && !this.state.kicked) {
      this._sendJoin();
    }
    if (!connected) {
      this.state.transportMode = 'relay';
    }
    this._emit();
  }

  handleTransportMode(_peerId, mode) {
    this.state.transportMode = mode;
    this._emit();
  }

  sendCommand(action, value) {
    if (!this.state.joined || !this.state.hostEnabled || this.state.hostDisconnected || this.state.kicked) {
      return false;
    }
    const payload = value === undefined ? { action } : { action, value };
    const validated = validateCommand(payload);
    if (!validated.ok) return false;

    const sentVia = this._transport.sendControl(
      { type: MSG_TYPES.REMOTE_COMMAND, command: validated.command },
      'host'
    );
    return sentVia !== 'dropped';
  }

  sendQueueCommand(action, extra = {}) {
    if (!this.state.joined || !this.state.hostEnabled || this.state.hostDisconnected || this.state.kicked) {
      return false;
    }
    const validated = validateCommand({ action, ...extra });
    if (!validated.ok) return false;

    const sentVia = this._transport.sendControl(
      { type: MSG_TYPES.REMOTE_COMMAND, command: validated.command },
      'host'
    );
    return sentVia !== 'dropped';
  }

  handleIncomingMessage(msg) {
    if (!msg || typeof msg !== 'object') return;

    switch (msg.type) {
      case MSG_TYPES.ROOM_JOINED:
        this.state.joined = true;
        this.state.roomCode = msg.roomCode;
        this.state.remoteId = msg.remoteId || null;
        this.state.hostEnabled = Boolean(msg.enabled);
        this.state.hostDisconnected = false;
        this.state.kicked = false;
        this.state.lastError = null;
        this.state.mediaState = normalizeMediaState(msg.mediaState);
        this._syncTicker();
        this._emit();
        break;

      case MSG_TYPES.REMOTE_MEDIA_STATE:
        this.state.mediaState = normalizeMediaState(msg.state);
        this._syncTicker();
        this._emit();
        break;

      case MSG_TYPES.REMOTE_ENABLED_CHANGED:
        this.state.hostEnabled = Boolean(msg.enabled);
        this._emit();
        break;

      case MSG_TYPES.HOST_DISCONNECTED:
        this.state.hostDisconnected = true;
        this.state.joined = false;
        this.state.hostEnabled = false;
        this.state.lastError = 'Host closed the session.';
        this._stopTicker();
        this._emit();
        break;

      case MSG_TYPES.REMOTE_DISCONNECTED:
        this.state.kicked = true;
        this.state.joined = false;
        this.state.hostEnabled = false;
        this.state.lastError = 'Disconnected by host.';
        this._stopTicker();
        this._transport.disconnect();
        this._emit();
        break;

      case MSG_TYPES.ERROR:
        this.state.lastError = msg.message || msg.code || 'Command error';
        this._emit();
        break;

      default:
        break;
    }
  }

  _sendJoin() {
    if (!this._pendingRoomCode) return;
    this._transport.sendSignal({
      type: MSG_TYPES.REMOTE_JOIN,
      roomCode: this._pendingRoomCode,
      deviceName: this._deviceName,
    });
  }

  _syncTicker() {
    if (this.state.mediaState.available && this.state.mediaState.isPlaying) {
      if (!this._tickTimer) {
        this._tickTimer = setInterval(() => {
          if (this._scrubbing) return;
          const ms = this.state.mediaState;
          if (!ms.isPlaying || ms.duration <= 0) return;
          const next = Math.min(ms.duration, ms.currentTime + 0.5);
          if (next !== ms.currentTime) {
            this.state.mediaState = { ...ms, currentTime: next };
            this._emit();
          }
        }, 500);
      }
    } else {
      this._stopTicker();
    }
  }

  _stopTicker() {
    if (this._tickTimer) {
      clearInterval(this._tickTimer);
      this._tickTimer = null;
    }
  }

  _emit() {
    this._onStateChange({
      ...this.state,
      mediaState: { ...this.state.mediaState },
    });
  }
}
