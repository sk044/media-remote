import { sanitizeTrack } from '../../shared/protocol.js';

const MAX_QUEUE = 50;
let ytApiPromise = null;

function loadYouTubeIframeApi() {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.reject(new Error('YouTube IFrame API requires a browser environment'));
  }
  if (window.YT?.Player) {
    return Promise.resolve(window.YT);
  }
  if (ytApiPromise) return ytApiPromise;

  ytApiPromise = new Promise((resolve, reject) => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      if (typeof prev === 'function') prev();
      resolve(window.YT);
    };
    const script = document.createElement('script');
    script.src = 'https://www.youtube.com/iframe_api';
    script.async = true;
    script.onerror = () => {
      ytApiPromise = null;
      reject(new Error('Failed to load YouTube IFrame API'));
    };
    document.head.appendChild(script);
  });
  return ytApiPromise;
}

function createDefaultYouTubePlayerFactory(getContainerEl) {
  return async ({ onStateChange, onError }) => {
    const YT = await loadYouTubeIframeApi();
    const container = getContainerEl();
    if (!container) throw new Error('Guest player container missing');

    // Create a fresh mount node inside container so YT.Player can replace it cleanly
    container.replaceChildren();
    const mount = document.createElement('div');
    container.appendChild(mount);

    return new Promise((resolve) => {
      const player = new YT.Player(mount, {
        width: '100%',
        height: '100%',
        playerVars: {
          autoplay: 1,
          playsinline: 1,
          rel: 0,
          modestbranding: 1,
          origin: window.location.origin,
        },
        events: {
          onReady: () => resolve(player),
          onStateChange,
          onError,
        },
      });
    });
  };
}

export class GuestPlayer {
  constructor({
    getContainerEl = () => null,
    playerFactory = null,
    onMediaState = () => {},
    onErrorNotice = () => {},
    pollIntervalMs = 500,
  } = {}) {
    this._playerFactory = playerFactory || createDefaultYouTubePlayerFactory(getContainerEl);
    this._onMediaState = onMediaState;
    this._onErrorNotice = onErrorNotice;
    this._pollIntervalMs = pollIntervalMs;

    this._active = false;
    this._player = null;
    this._playerPromise = null;
    this._pollTimer = null;

    this._queue = [];
    this._queueIndex = -1;
    this._isPlaying = false;
    this._currentTime = 0;
    this._duration = 0;
    this._volume = 1;
    this._muted = false;
    this._consecutiveErrors = 0;
  }

  isConnected() {
    return this._active;
  }

  start() {
    if (this._active) {
      this._emitState();
      return;
    }
    this._active = true;
    this._pollTimer = setInterval(() => this._syncFromPlayer(), this._pollIntervalMs);
    this._emitState();
  }

  stop() {
    this._active = false;
    if (this._pollTimer) {
      clearInterval(this._pollTimer);
      this._pollTimer = null;
    }
    if (this._player) {
      try {
        this._player.pauseVideo?.();
        this._player.destroy?.();
      } catch {
        // ignore teardown errors
      }
      this._player = null;
    }
    this._playerPromise = null;
    this._isPlaying = false;
  }

  getState() {
    const current = this._queueIndex >= 0 ? this._queue[this._queueIndex] : null;
    return {
      available: this._active,
      playerMode: 'guest',
      adapter: 'youtube-guest',
      reason: this._active ? null : 'GUEST_INACTIVE',
      title: current ? current.title : '',
      artist: current ? current.artist : '',
      artwork: current ? current.artwork : '',
      isPlaying: Boolean(current && this._isPlaying),
      currentTime: current ? this._currentTime : 0,
      duration: current ? (this._duration || current.duration || 0) : 0,
      volume: this._volume,
      muted: this._muted,
      queue: this._queue.map((t) => ({ ...t })),
      queueIndex: this._queueIndex,
      updatedAt: Date.now(),
    };
  }

  async sendCommand(command) {
    if (!this._active) {
      return { ok: false, error: 'GUEST_PLAYER_INACTIVE' };
    }

    const action = command?.action;
    try {
      switch (action) {
        case 'queueAdd': {
          const track = sanitizeTrack(command.track);
          if (!track) return { ok: false, error: 'INVALID_TRACK' };
          if (this._queue.length >= MAX_QUEUE) {
            return { ok: false, error: 'QUEUE_FULL' };
          }
          this._queue.push(track);
          if (this._queueIndex === -1) {
            await this._loadIndex(0);
          } else {
            this._emitState();
          }
          return { ok: true, state: this.getState() };
        }

        case 'queuePlayNow': {
          const track = sanitizeTrack(command.track);
          if (!track) return { ok: false, error: 'INVALID_TRACK' };
          if (this._queue.length >= MAX_QUEUE) {
            this._queue.pop();
          }
          const insertAt = this._queueIndex >= 0 ? this._queueIndex + 1 : 0;
          this._queue.splice(insertAt, 0, track);
          await this._loadIndex(insertAt);
          return { ok: true, state: this.getState() };
        }

        case 'queuePlayIndex': {
          const idx = command.index;
          if (!Number.isInteger(idx) || idx < 0 || idx >= this._queue.length) {
            return { ok: false, error: 'INVALID_INDEX' };
          }
          await this._loadIndex(idx);
          return { ok: true, state: this.getState() };
        }

        case 'queueMove': {
          const { from, to } = command;
          if (
            !Number.isInteger(from) ||
            !Number.isInteger(to) ||
            from < 0 ||
            from >= this._queue.length ||
            to < 0 ||
            to >= this._queue.length
          ) {
            return { ok: false, error: 'INVALID_INDEX' };
          }
          if (from === to) {
            return { ok: true, state: this.getState() };
          }
          const [moved] = this._queue.splice(from, 1);
          this._queue.splice(to, 0, moved);
          if (this._queueIndex === from) {
            this._queueIndex = to;
          } else if (from < this._queueIndex && to >= this._queueIndex) {
            this._queueIndex -= 1;
          } else if (from > this._queueIndex && to <= this._queueIndex) {
            this._queueIndex += 1;
          }
          this._emitState();
          return { ok: true, state: this.getState() };
        }

        case 'queueRemove': {
          const idx = command.index;
          if (!Number.isInteger(idx) || idx < 0 || idx >= this._queue.length) {
            return { ok: false, error: 'INVALID_INDEX' };
          }
          this._queue.splice(idx, 1);
          if (this._queue.length === 0) {
            this._queueIndex = -1;
            this._isPlaying = false;
            this._currentTime = 0;
            this._duration = 0;
            this._player?.stopVideo?.();
            this._emitState();
          } else if (idx < this._queueIndex) {
            this._queueIndex -= 1;
            this._emitState();
          } else if (idx === this._queueIndex) {
            const nextIdx = Math.min(this._queueIndex, this._queue.length - 1);
            await this._loadIndex(nextIdx);
          } else {
            this._emitState();
          }
          return { ok: true, state: this.getState() };
        }

        case 'queueClear':
          this._queue = [];
          this._queueIndex = -1;
          this._isPlaying = false;
          this._currentTime = 0;
          this._duration = 0;
          this._player?.stopVideo?.();
          this._emitState();
          return { ok: true, state: this.getState() };

        case 'play': {
          if (this._queueIndex === -1 && this._queue.length > 0) {
            await this._loadIndex(0);
          } else if (this._player && this._queueIndex >= 0) {
            this._player.playVideo();
            this._isPlaying = true;
            this._emitState();
          }
          return { ok: true, state: this.getState() };
        }

        case 'pause':
          if (this._player) {
            this._player.pauseVideo();
            this._isPlaying = false;
            this._emitState();
          }
          return { ok: true, state: this.getState() };

        case 'togglePlay':
          if (this._isPlaying) {
            return this.sendCommand({ action: 'pause' });
          }
          return this.sendCommand({ action: 'play' });

        case 'next':
          if (this._queueIndex + 1 < this._queue.length) {
            await this._loadIndex(this._queueIndex + 1);
          }
          return { ok: true, state: this.getState() };

        case 'previous':
          if (this._player && this._currentTime > 3) {
            this._player.seekTo(0, true);
            this._currentTime = 0;
            this._emitState();
          } else if (this._queueIndex > 0) {
            await this._loadIndex(this._queueIndex - 1);
          }
          return { ok: true, state: this.getState() };

        case 'seek': {
          const raw = command.value;
          if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) {
            return { ok: false, error: 'INVALID_SEEK' };
          }
          const maxDur = this._duration || this._queue[this._queueIndex]?.duration || 0;
          const clamped = maxDur > 0 ? Math.min(maxDur, raw) : raw;
          this._player?.seekTo(clamped, true);
          this._currentTime = clamped;
          this._emitState();
          return { ok: true, state: this.getState() };
        }

        case 'setVolume': {
          const raw = command.value;
          if (typeof raw !== 'number' || !Number.isFinite(raw)) {
            return { ok: false, error: 'INVALID_VOLUME' };
          }
          const clamped = Math.min(1, Math.max(0, raw));
          this._volume = clamped;
          const pct = Math.round(clamped * 100);
          this._player?.setVolume(pct);
          if (clamped > 0 && this._muted) {
            this._muted = false;
            this._player?.unMute();
          }
          this._emitState();
          return { ok: true, state: this.getState() };
        }

        case 'toggleMute':
          this._muted = !this._muted;
          if (this._muted) {
            this._player?.mute();
          } else {
            this._player?.unMute();
          }
          this._emitState();
          return { ok: true, state: this.getState() };

        default:
          return { ok: false, error: `UNSUPPORTED_ACTION:${String(action)}` };
      }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async _ensurePlayer() {
    if (this._player) return this._player;
    if (!this._playerPromise) {
      this._playerPromise = this._playerFactory({
        onStateChange: (ev) => this._handleYtStateChange(ev),
        onError: (ev) => this._handleYtError(ev),
      }).then((player) => {
        if (!this._active) {
          player.destroy?.();
          return null;
        }
        this._player = player;
        this._player.setVolume?.(Math.round(this._volume * 100));
        if (this._muted) this._player.mute?.();
        return player;
      });
    }
    return this._playerPromise;
  }

  async _loadIndex(index) {
    const track = this._queue[index];
    if (!track) return;
    this._queueIndex = index;
    this._currentTime = 0;
    this._duration = track.duration || 0;
    this._isPlaying = true;
    this._emitState();

    const player = await this._ensurePlayer();
    if (!player || !this._active) return;
    player.loadVideoById(track.videoId);
    this._syncFromPlayer();
  }

  _handleYtStateChange(ev) {
    if (!this._active) return;
    const code = ev?.data;
    if (code === 1) {
      this._consecutiveErrors = 0;
      this._isPlaying = true;
      this._syncFromPlayer(true);
    } else if (code === 2) {
      this._isPlaying = false;
      this._syncFromPlayer(true);
    } else if (code === 0) {
      // Ended -> advance queue
      if (this._queueIndex + 1 < this._queue.length) {
        this._loadIndex(this._queueIndex + 1);
      } else {
        this._isPlaying = false;
        this._emitState();
      }
    }
  }

  _handleYtError(ev) {
    if (!this._active) return;
    const code = ev?.data;
    const currentTitle = this._queue[this._queueIndex]?.title || 'This track';
    this._consecutiveErrors += 1;

    if (code === 101 || code === 150 || code === 100) {
      this._onErrorNotice(`"${currentTitle}" cannot be embedded by YouTube — skipping.`);
    } else {
      this._onErrorNotice(`Playback error (code ${code}) on "${currentTitle}".`);
    }

    if (this._queueIndex + 1 < this._queue.length && this._consecutiveErrors <= this._queue.length) {
      this._loadIndex(this._queueIndex + 1);
    } else {
      this._isPlaying = false;
      this._emitState();
    }
  }

  _syncFromPlayer(force = false) {
    if (!this._active || !this._player || this._queueIndex < 0) return;
    try {
      const t = this._player.getCurrentTime?.();
      const d = this._player.getDuration?.();
      const v = this._player.getVolume?.();
      const m = this._player.isMuted?.();
      let changed = force;

      if (typeof t === 'number' && Number.isFinite(t) && t >= 0 && Math.abs(t - this._currentTime) >= 0.4) {
        this._currentTime = t;
        changed = true;
      }
      if (typeof d === 'number' && Number.isFinite(d) && d > 0 && d !== this._duration) {
        this._duration = d;
        changed = true;
      }
      if (typeof v === 'number' && Number.isFinite(v)) {
        const normVol = Math.min(1, Math.max(0, v / 100));
        if (Math.abs(normVol - this._volume) >= 0.01) {
          this._volume = normVol;
          changed = true;
        }
      }
      if (typeof m === 'boolean' && m !== this._muted) {
        this._muted = m;
        changed = true;
      }
      if (changed) {
        this._emitState();
      }
    } catch {
      // Player might still be initializing
    }
  }

  _emitState() {
    this._onMediaState(this.getState());
  }
}
