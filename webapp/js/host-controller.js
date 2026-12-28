import {
  MSG_TYPES,
  ERROR_CODES,
  validateCommand,
  normalizeMediaState,
  createEmptyMediaState,
} from '../../shared/protocol.js';

export class HostController {
  constructor({ bridge, transport, onStateChange = () => {} }) {
    this._bridge = bridge;
    this._transport = transport;
    this._onStateChange = onStateChange;

    this.state = {
      connected: false,
      roomCode: null,
      enabled: false,
      extensionConnected: false,
      mediaState: createEmptyMediaState('NO_EXTENSION'),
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
    this._transport.disconnect();
  }

  handleConnectionChange(connected) {
    this.state.connected = connected;
    if (connected) {
      this._transport.sendSignal({ type: MSG_TYPES.HOST_CREATE });
    }
    this._emit();
  }

  handleExtensionStatus(connected) {
    this.state.extensionConnected = connected;
    if (!connected) {
      this.state.mediaState = createEmptyMediaState('NO_EXTENSION');
      this._broadcastMediaState();
    }
    this._emit();
  }

  handleExtensionMediaState(rawState) {
    this.state.mediaState = normalizeMediaState(rawState);
    this._broadcastMediaState();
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
    for (const remote of this.state.remotes) {
      if (this._transport.getPeerMode(remote.id) === 'p2p') {
        this._transport.sendControl(
          { type: MSG_TYPES.REMOTE_ENABLED_CHANGED, enabled: this.state.enabled },
          remote.id
        );
      }
    }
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
            this._transport.sendControl(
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
        const result = await this._bridge.sendCommand(validated.command);
        if (result?.state) {
          this.handleExtensionMediaState(result.state);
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
    let anyRelay = this.state.remotes.length === 0;
    for (const remote of this.state.remotes) {
      if (this._transport.getPeerMode(remote.id) === 'p2p') {
        this._transport.sendControl(
          { type: MSG_TYPES.REMOTE_MEDIA_STATE, state: this.state.mediaState },
          remote.id
        );
      } else {
        anyRelay = true;
      }
    }
    if (anyRelay) {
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
