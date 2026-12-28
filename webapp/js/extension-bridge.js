const EXT_NS = 'media-remote:ext';

export class ExtensionBridge {
  constructor({
    win = globalThis.window,
    onStatusChange = () => {},
    onMediaState = () => {},
    pingIntervalMs = 2000,
    commandTimeoutMs = 4000,
  } = {}) {
    this._win = win;
    this._onStatusChange = onStatusChange;
    this._onMediaState = onMediaState;
    this._pingIntervalMs = pingIntervalMs;
    this._commandTimeoutMs = commandTimeoutMs;

    this._connected = false;
    this._pingTimer = null;
    this._pending = new Map();
    this._reqCounter = 0;
    this._boundListener = (event) => this._handleMessage(event);
  }

  isConnected() {
    return this._connected;
  }

  start() {
    if (!this._win) return;
    this._win.addEventListener('message', this._boundListener);
    this._ping();
    this._pingTimer = setInterval(() => {
      if (!this._connected) {
        this._ping();
      }
    }, this._pingIntervalMs);
  }

  stop() {
    if (this._pingTimer) {
      clearInterval(this._pingTimer);
      this._pingTimer = null;
    }
    if (this._win) {
      this._win.removeEventListener('message', this._boundListener);
    }
    for (const { reject, timer } of this._pending.values()) {
      clearTimeout(timer);
      reject(new Error('ExtensionBridge stopped'));
    }
    this._pending.clear();
    this._connected = false;
  }

  requestState() {
    this._post({ type: 'get-state' });
  }

  sendCommand(command) {
    if (!this._connected) {
      return Promise.resolve({ ok: false, error: 'EXTENSION_NOT_CONNECTED' });
    }
    const requestId = `req-${++this._reqCounter}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this._pending.delete(requestId);
        resolve({ ok: false, error: 'EXTENSION_TIMEOUT' });
      }, this._commandTimeoutMs);

      this._pending.set(requestId, { resolve, reject: () => resolve({ ok: false, error: 'CANCELLED' }), timer });
      this._post({ type: 'command', requestId, command });
    });
  }

  _ping() {
    this._post({ type: 'ping' });
  }

  _post(payload) {
    if (!this._win) return;
    this._win.postMessage(
      { ns: EXT_NS, direction: 'to-ext', ...payload },
      this._win.location?.origin || '*'
    );
  }

  _handleMessage(event) {
    if (event.source !== this._win) return;
    const data = event.data;
    if (!data || data.ns !== EXT_NS || data.direction !== 'from-ext') return;

    if (data.type === 'pong') {
      if (!this._connected) {
        this._connected = true;
        this._onStatusChange(true);
        this.requestState();
      }
      return;
    }

    if (data.type === 'ext-disconnected') {
      if (this._connected) {
        this._connected = false;
        this._onStatusChange(false);
      }
      return;
    }

    if (data.type === 'media-state') {
      if (!this._connected) {
        this._connected = true;
        this._onStatusChange(true);
      }
      this._onMediaState(data.state);
      return;
    }

    if (data.type === 'command-result' && data.requestId) {
      const pending = this._pending.get(data.requestId);
      if (pending) {
        clearTimeout(pending.timer);
        this._pending.delete(data.requestId);
        pending.resolve({ ok: Boolean(data.ok), state: data.state, error: data.error });
      }
      if (data.state) {
        this._onMediaState(data.state);
      }
    }
  }
}
