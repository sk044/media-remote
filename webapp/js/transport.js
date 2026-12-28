import { MSG_TYPES } from '../../shared/protocol.js';

export class HybridTransport {
  constructor({
    wsUrl,
    role = 'remote',
    WebSocketImpl = globalThis.WebSocket,
    RTCPeerConnectionImpl = globalThis.RTCPeerConnection,
    onMessage = () => {},
    onTransportMode = () => {},
    onConnectionChange = () => {},
    reconnectBaseMs = 1000,
    maxReconnectMs = 8000,
  }) {
    this._wsUrl = wsUrl;
    this._role = role;
    this._WebSocketImpl = WebSocketImpl;
    this._RTCPeerConnectionImpl = RTCPeerConnectionImpl;
    this._onMessage = onMessage;
    this._onTransportMode = onTransportMode;
    this._onConnectionChange = onConnectionChange;
    this._reconnectBaseMs = reconnectBaseMs;
    this._maxReconnectMs = maxReconnectMs;

    this._ws = null;
    this._manualClose = false;
    this._reconnectAttempts = 0;
    this._reconnectTimer = null;
    this._peers = new Map(); // peerId -> { pc, dc, pendingIce: [] }
  }

  connect() {
    this._manualClose = false;
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    if (
      this._ws &&
      (this._ws.readyState === this._WebSocketImpl.OPEN ||
        this._ws.readyState === (this._WebSocketImpl.CONNECTING ?? 0))
    ) {
      return;
    }
    this._openSocket();
  }

  disconnect() {
    this._manualClose = true;
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    this.closeAllPeers();
    if (this._ws) {
      try {
        this._ws.close();
      } catch {
        // ignore
      }
      this._ws = null;
    }
  }

  closeAllPeers() {
    for (const peerId of Array.from(this._peers.keys())) {
      this.closePeer(peerId);
    }
  }

  sendSignal(msg) {
    if (!this._ws || this._ws.readyState !== this._WebSocketImpl.OPEN) return false;
    try {
      this._ws.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  sendP2P(msg, targetPeerId = 'host') {
    const peer = this._peers.get(targetPeerId);
    if (peer?.dc && peer.dc.readyState === 'open') {
      try {
        peer.dc.send(JSON.stringify(msg));
        return true;
      } catch {
        this._setPeerMode(targetPeerId, 'relay');
      }
    }
    return false;
  }

  sendControl(msg, targetPeerId = 'host') {
    if (this.sendP2P(msg, targetPeerId)) {
      return 'p2p';
    }
    return this.sendSignal(msg) ? 'relay' : 'dropped';
  }

  getPeerMode(peerId = 'host') {
    const peer = this._peers.get(peerId);
    if (peer?.dc && peer.dc.readyState === 'open') return 'p2p';
    return 'relay';
  }

  async initiatePeer(peerId) {
    if (typeof this._RTCPeerConnectionImpl !== 'function') {
      this._setPeerMode(peerId, 'relay');
      return;
    }
    this.closePeer(peerId);
    try {
      const pc = new this._RTCPeerConnectionImpl({ iceServers: [] });
      const dc = pc.createDataChannel('media-remote', { ordered: true });
      const entry = { pc, dc, pendingIce: [] };
      this._peers.set(peerId, entry);
      this._wirePeerConnection(peerId, entry);
      this._wireDataChannel(peerId, dc);

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      this.sendSignal({ type: MSG_TYPES.SIGNAL_OFFER, targetId: peerId, sdp: offer });
    } catch {
      this.closePeer(peerId);
      this._setPeerMode(peerId, 'relay');
    }
  }

  async handleSignalMessage(msg) {
    const peerId = msg.fromId || 'host';
    if (typeof this._RTCPeerConnectionImpl !== 'function') {
      this._setPeerMode(peerId, 'relay');
      return;
    }

    try {
      if (msg.type === MSG_TYPES.SIGNAL_OFFER) {
        this.closePeer(peerId);
        const pc = new this._RTCPeerConnectionImpl({ iceServers: [] });
        const entry = { pc, dc: null, pendingIce: [] };
        this._peers.set(peerId, entry);
        this._wirePeerConnection(peerId, entry);

        pc.addEventListener('datachannel', (ev) => {
          entry.dc = ev.channel;
          this._wireDataChannel(peerId, ev.channel);
        });

        await pc.setRemoteDescription(msg.sdp);
        for (const cand of entry.pendingIce) {
          await pc.addIceCandidate(cand);
        }
        entry.pendingIce = [];

        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        this.sendSignal({
          type: MSG_TYPES.SIGNAL_ANSWER,
          ...(this._role === 'host' ? { targetId: peerId } : {}),
          sdp: answer,
        });
        return;
      }

      const entry = this._peers.get(peerId);
      if (!entry) return;

      if (msg.type === MSG_TYPES.SIGNAL_ANSWER) {
        await entry.pc.setRemoteDescription(msg.sdp);
        for (const cand of entry.pendingIce) {
          await entry.pc.addIceCandidate(cand);
        }
        entry.pendingIce = [];
        return;
      }

      if (msg.type === MSG_TYPES.SIGNAL_ICE && msg.candidate) {
        if (entry.pc.remoteDescription) {
          await entry.pc.addIceCandidate(msg.candidate);
        } else {
          entry.pendingIce.push(msg.candidate);
        }
      }
    } catch {
      this.closePeer(peerId);
      this._setPeerMode(peerId, 'relay');
    }
  }

  closePeer(peerId) {
    const entry = this._peers.get(peerId);
    if (!entry) return;
    this._peers.delete(peerId);
    try {
      entry.dc?.close?.();
    } catch {
      // ignore
    }
    try {
      entry.pc?.close?.();
    } catch {
      // ignore
    }
  }

  _openSocket() {
    if (!this._WebSocketImpl) return;
    const ws = new this._WebSocketImpl(this._wsUrl);
    this._ws = ws;

    ws.addEventListener('open', () => {
      this._reconnectAttempts = 0;
      this._onConnectionChange(true);
    });

    ws.addEventListener('message', (event) => {
      let data;
      try {
        data = JSON.parse(event.data);
      } catch {
        return;
      }
      if (
        data.type === MSG_TYPES.SIGNAL_OFFER ||
        data.type === MSG_TYPES.SIGNAL_ANSWER ||
        data.type === MSG_TYPES.SIGNAL_ICE
      ) {
        this.handleSignalMessage(data);
        return;
      }
      this._onMessage(data, 'relay');
    });

    ws.addEventListener('close', () => {
      if (this._manualClose) return;
      this._onConnectionChange(false);
      const delay = Math.min(this._maxReconnectMs, this._reconnectBaseMs * (2 ** this._reconnectAttempts));
      this._reconnectAttempts += 1;
      this._reconnectTimer = setTimeout(() => this._openSocket(), delay);
    });

    ws.addEventListener('error', () => {
      // Close event handles reconnect
    });
  }

  _wirePeerConnection(peerId, entry) {
    const { pc } = entry;
    pc.addEventListener('icecandidate', (ev) => {
      if (!ev.candidate) return;
      this.sendSignal({
        type: MSG_TYPES.SIGNAL_ICE,
        ...(this._role === 'host' ? { targetId: peerId } : {}),
        candidate: ev.candidate,
      });
    });

    pc.addEventListener('connectionstatechange', () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected' || pc.connectionState === 'closed') {
        this._setPeerMode(peerId, 'relay');
      }
    });
  }

  _wireDataChannel(peerId, dc) {
    if (!dc) return;
    if (dc.readyState === 'open') {
      this._setPeerMode(peerId, 'p2p');
    }
    dc.addEventListener('open', () => {
      this._setPeerMode(peerId, 'p2p');
    });
    dc.addEventListener('close', () => {
      this._setPeerMode(peerId, 'relay');
    });
    dc.addEventListener('error', () => {
      this._setPeerMode(peerId, 'relay');
    });
    dc.addEventListener('message', (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        this._onMessage(msg, 'p2p', peerId);
      } catch {
        // ignore malformed P2P payload
      }
    });
  }

  _setPeerMode(peerId, mode) {
    this._onTransportMode(peerId, mode);
  }
}
