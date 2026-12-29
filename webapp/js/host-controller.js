import {
  MSG_TYPES,
  ERROR_CODES,
  validateCommand,
  normalizeMediaState,
  createEmptyMediaState,
} from '../../shared/protocol.js';

export class HostController {
  constructor({ bridge, guestPlayer = null, transport, onStateChange = () => {} }) {
    this._bridge = bridge;
    this._guestPlayer = guestPlayer;
    this._transport = transport;
    this._onStateChange = onStateChange;

    this.state = {
      connected: false,
      roomCode: null,
      enabled: false,
      playerMode: 'extension',
      extensionConnected: false,
      mediaState: createEmptyMediaState('NO_EXTENSION', 'extension'),
      remotes: [], // [{ id, deviceName, joinedAt, transportMode }]
      lastError: null,
    };
  }

  start() {
    this._bridge.start();
    this._transport.connect();
    this._emit();
  }

  stop() {
    this._bridge.stop();
    this._guestPlayer?.stop();
    this._transport.disconnect();
  }

  setPlayerMode(mode) {
    const nextMode = mode === 'guest' && this._guestPlayer ? 'guest' : 'extension';
    if (nextMode === this.state.playerMode) return;
    this.state.playerMode = nextMode;
    this.state.lastError = null;

    if (nextMode === 'guest') {
      this._guestPlayer.start();
      this.state.mediaState = normalizeMediaState(this._guestPlayer.getState());
    } else {
      this._guestPlayer?.stop();
      this.state.mediaState = createEmptyMediaState(
        this.state.extensionConnected ? 'NO_MEDIA_TAB' : 'NO_EXTENSION',
        'extension'
      );
      this._bridge.requestState?.();
    }

    this._broadcastMediaState();
    this._emit();
  }

  async runLocalGuestCommand(command) {
    if (this.state.playerMode !== 'guest' || !this._guestPlayer) return { ok: false };
    const validated = validateCommand(command);
    if (!validated.ok) return validated;
    const result = await this._guestPlayer.sendCommand(validated.command);
    if (result?.state) {
      this.handleGuestMediaState(result.state);
    }
    return result;
  }

  handleConnectionChange(connected) {
    this.state.connected = connected;
    if (connected) {
      this._transport.sendSignal({ type: MSG_TYPES.HOST_CREATE });
    } else {
      this._transport.closeAllPeers?.();
    }
    this._emit();
  }

  handleExtensionStatus(connected) {
    this.state.extensionConnected = connected;
    if (!connected && this.state.playerMode === 'extension') {
      this.state.mediaState = createEmptyMediaState('NO_EXTENSION', 'extension');
      this._broadcastMediaState();
    }
    this._emit();
  }

  handleExtensionMediaState(rawState) {
    if (this.state.playerMode !== 'extension') return;
    this.state.mediaState = normalizeMediaState({ ...rawState, playerMode: 'extension' });
    this._broadcastMediaState();
    this._emit();
  }

  handleGuestMediaState(rawState) {
    if (this.state.playerMode !== 'guest') return;
    this.state.mediaState = normalizeMediaState({ ...rawState, playerMode: 'guest' });
    this._broadcastMediaState();
    this._emit();
  }

  handleGuestError(message) {
    this.state.lastError = message;
    this._emit();
  }

  handleTransportMode(peerId, mode) {
    const remote = this.state.remotes.find((r) => r.id === peerId);
    if (remote) {
      remote.transportMode = mode;
      this._emit();
    }
  }

  setEnabled(enabled) {
    this.state.enabled = Boolean(enabled);
    this._transport.sendSignal({ type: MSG_TYPES.HOST_SET_ENABLED, enabled: this.state.enabled });
    this._emit();
  }

  disconnectRemote(remoteId) {
    this._transport.closePeer(remoteId);
    this._transport.sendSignal({ type: MSG_TYPES.HOST_DISCONNECT_REMOTE, remoteId });
    this.state.remotes = this.state.remotes.filter((r) => r.id !== remoteId);
    this._emit();
  }

  async handleIncomingMessage(msg, channel = 'relay', peerId = null) {
    if (!msg || typeof msg !== 'object') return;

    switch (msg.type) {
      case MSG_TYPES.ROOM_CREATED:
        this._transport.closeAllPeers?.();
        this.state.roomCode = msg.roomCode;
        this.state.enabled = Boolean(msg.enabled);
        this.state.remotes = [];
        this.state.lastError = null;
        this._broadcastMediaState();
        this._emit();
        break;

      case MSG_TYPES.HOST_REMOTE_JOINED: {
        const remote = {
          id: msg.remote.id,
          deviceName: msg.remote.deviceName || 'Remote Device',
          joinedAt: msg.remote.joinedAt || Date.now(),
          transportMode: 'relay',
        };
        this.state.remotes = [...this.state.remotes.filter((r) => r.id !== remote.id), remote];
        this._transport.sendSignal({
          type: MSG_TYPES.HOST_MEDIA_STATE,
          state: this.state.mediaState,
        });
        this._emit();
        this._transport.initiatePeer(remote.id);
        break;
      }

      case MSG_TYPES.HOST_REMOTE_LEFT:
        this._transport.closePeer(msg.remoteId);
        this.state.remotes = this.state.remotes.filter((r) => r.id !== msg.remoteId);
        this._emit();
        break;

      case MSG_TYPES.HOST_COMMAND:
      case MSG_TYPES.REMOTE_COMMAND: {
        const sourceId = msg.remoteId || peerId;
        if (!this.state.enabled) {
          if (channel === 'p2p' && sourceId) {
            this._transport.sendP2P?.(
              {
                type: MSG_TYPES.ERROR,
                code: ERROR_CODES.REMOTE_DISABLED,
                message: 'Remote control is currently disabled by the host',
              },
              sourceId
            );
          }
          return;
        }
        const validated = validateCommand(msg.command);
        if (!validated.ok) return;
        const activeTarget = this.state.playerMode === 'guest' && this._guestPlayer
          ? this._guestPlayer
          : this._bridge;
        const result = await activeTarget.sendCommand(validated.command);
        if (result?.state) {
          if (this.state.playerMode === 'guest') {
            this.handleGuestMediaState(result.state);
          } else {
            this.handleExtensionMediaState(result.state);
          }
        }
        break;
      }

      case MSG_TYPES.ERROR:
        this.state.lastError = msg.message || msg.code || 'Unknown error';
        this._emit();
        break;

      default:
        break;
    }
  }

  _broadcastMediaState() {
    let needsRelay = this.state.remotes.length === 0;
    for (const remote of this.state.remotes) {
      if (this._transport.getPeerMode(remote.id) === 'p2p') {
        const sentP2P = this._transport.sendP2P
          ? this._transport.sendP2P(
              { type: MSG_TYPES.REMOTE_MEDIA_STATE, state: this.state.mediaState },
              remote.id
            )
          : false;
        if (!sentP2P) {
          needsRelay = true;
        }
      } else {
        needsRelay = true;
      }
    }
    if (needsRelay) {
      this._transport.sendSignal({
        type: MSG_TYPES.HOST_MEDIA_STATE,
        state: this.state.mediaState,
      });
    }
  }

  _emit() {
    this._onStateChange({
      ...this.state,
      remotes: this.state.remotes.map((r) => ({ ...r })),
      mediaState: { ...this.state.mediaState },
    });
  }
}
