(() => {
  const TITLE_SELECTORS = [
    'yt-formatted-string.title.ytmusic-player-bar',
    '.content-info-wrapper .title.ytmusic-player-bar',
    '.title.ytmusic-player-bar',
  ];

  const ARTIST_SELECTORS = [
    '.content-info-wrapper .byline.ytmusic-player-bar',
    'yt-formatted-string.byline.ytmusic-player-bar',
    '.byline.ytmusic-player-bar',
  ];

  const ARTWORK_SELECTORS = [
    'img.image.ytmusic-player-bar',
    'ytmusic-player-bar img.image',
    '.image.ytmusic-player-bar',
  ];

  const PLAY_PAUSE_SELECTORS = [
    'ytmusic-player-bar #play-pause-button',
    'ytmusic-player-bar .play-pause-button',
    '#play-pause-button',
  ];

  const NEXT_SELECTORS = [
    'ytmusic-player-bar .next-button button',
    'ytmusic-player-bar .next-button',
    'tp-yt-paper-icon-button.next-button',
    '.next-button',
  ];

  const PREV_SELECTORS = [
    'ytmusic-player-bar .previous-button button',
    'ytmusic-player-bar .previous-button',
    'tp-yt-paper-icon-button.previous-button',
    '.previous-button',
  ];

  function queryFirst(doc, selectors) {
    if (!doc || typeof doc.querySelector !== 'function') return null;
    for (const sel of selectors) {
      const el = doc.querySelector(sel);
      if (el) return el;
    }
    return null;
  }

  function readText(el) {
    if (!el || typeof el.textContent !== 'string') return '';
    return el.textContent.replace(/\s+/g, ' ').trim();
  }

  function createYouTubeMusicAdapter({
    doc = globalThis.document,
    nav = globalThis.navigator,
  } = {}) {
    const id = 'youtube-music';

    function matches(url) {
      try {
        const parsed = new URL(url);
        return parsed.hostname === 'music.youtube.com';
      } catch {
        return false;
      }
    }

    function getVideo() {
      return doc ? doc.querySelector('video') : null;
    }

    function getMetadata() {
      const mediaMeta = nav?.mediaSession?.metadata;
      const titleEl = doc ? queryFirst(doc, TITLE_SELECTORS) : null;
      const artistEl = doc ? queryFirst(doc, ARTIST_SELECTORS) : null;
      const artEl = doc ? queryFirst(doc, ARTWORK_SELECTORS) : null;

      const title = readText(titleEl) || (typeof mediaMeta?.title === 'string' ? mediaMeta.title.trim() : '');
      const artist = readText(artistEl) || (typeof mediaMeta?.artist === 'string' ? mediaMeta.artist.trim() : '');
      const mediaArt = Array.isArray(mediaMeta?.artwork) && mediaMeta.artwork.length > 0
        ? mediaMeta.artwork[mediaMeta.artwork.length - 1]?.src || ''
        : '';
      const artwork = (artEl && typeof artEl.src === 'string' && artEl.src) || mediaArt || '';

      return { title, artist, artwork };
    }

    function getState() {
      const video = getVideo();
      const { title, artist, artwork } = getMetadata();
      if (!video) {
        return {
          available: true,
          adapter: id,
          reason: 'IDLE_NO_SONG',
          title,
          artist,
          artwork,
          isPlaying: false,
          currentTime: 0,
          duration: 0,
          volume: 1,
          muted: false,
          updatedAt: Date.now(),
        };
      }
      const currentTime = Number.isFinite(video.currentTime) && video.currentTime >= 0 ? video.currentTime : 0;
      const duration = Number.isFinite(video.duration) && video.duration >= 0 ? video.duration : 0;
      const volume = Number.isFinite(video.volume) ? Math.min(1, Math.max(0, video.volume)) : 1;

      return {
        available: true,
        adapter: id,
        reason: title || duration > 0 ? null : 'IDLE_NO_SONG',
        title,
        artist,
        artwork,
        isPlaying: !video.paused,
        currentTime,
        duration,
        volume,
        muted: Boolean(video.muted),
        updatedAt: Date.now(),
      };
    }

    async function execute(command) {
      const video = getVideo();
      const action = command?.action;

      if (!video) {
        if (action === 'play' || action === 'togglePlay') {
          const playBtn = queryFirst(doc, PLAY_PAUSE_SELECTORS);
          if (playBtn) {
            playBtn.click();
            return { ok: true, state: getState() };
          }
        }
        return { ok: false, state: getState(), error: 'No active track loaded in YouTube Music yet' };
      }

      try {
        switch (action) {
          case 'play':
            try {
              await video.play();
            } catch {
              const btn = queryFirst(doc, PLAY_PAUSE_SELECTORS);
              if (btn && video.paused) btn.click();
              else throw new Error('Playback blocked by browser');
            }
            break;
          case 'pause':
            video.pause();
            break;
          case 'togglePlay':
            if (video.paused) {
              try {
                await video.play();
              } catch {
                const btn = queryFirst(doc, PLAY_PAUSE_SELECTORS);
                if (btn) btn.click();
                else throw new Error('Playback blocked by browser');
              }
            } else {
              video.pause();
            }
            break;
          case 'next': {
            const nextBtn = queryFirst(doc, NEXT_SELECTORS);
            if (!nextBtn) return { ok: false, state: getState(), error: 'Next button not found' };
            nextBtn.click();
            break;
          }
          case 'previous': {
            const prevBtn = queryFirst(doc, PREV_SELECTORS);
            if (!prevBtn) return { ok: false, state: getState(), error: 'Previous button not found' };
            prevBtn.click();
            break;
          }
          case 'seek': {
            const raw = command.value;
            if (typeof raw !== 'number' || !Number.isFinite(raw)) {
              return { ok: false, state: getState(), error: 'Invalid seek value' };
            }
            const maxTime = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
            video.currentTime = Math.min(maxTime, Math.max(0, raw));
            break;
          }
          case 'setVolume': {
            const raw = command.value;
            if (typeof raw !== 'number' || !Number.isFinite(raw)) {
              return { ok: false, state: getState(), error: 'Invalid volume value' };
            }
            const clamped = Math.min(1, Math.max(0, raw));
            video.volume = clamped;
            if (clamped > 0 && video.muted) {
              video.muted = false;
            }
            break;
          }
          case 'toggleMute':
            video.muted = !video.muted;
            break;
          default:
            return { ok: false, state: getState(), error: `Unsupported action: ${String(action)}` };
        }
        return { ok: true, state: getState() };
      } catch (err) {
        return { ok: false, state: getState(), error: err instanceof Error ? err.message : String(err) };
      }
    }

    function subscribe(onChange) {
      let lastTimeEmit = 0;
      let lastMutationEmit = 0;
      let lastFingerprint = '';
      let boundVideo = null;
      let observedTarget = null;
      const videoEvents = ['play', 'pause', 'volumechange', 'loadedmetadata', 'durationchange', 'ended', 'seeking', 'seeked'];

      const fingerprint = (s) =>
        `${s.available}|${s.reason}|${s.title}|${s.artist}|${s.artwork}|${s.isPlaying}|${Math.floor(s.currentTime)}|${Math.floor(s.duration)}|${Math.round(s.volume * 100)}|${s.muted}`;

      const emit = (force = false) => {
        const state = getState();
        const fp = fingerprint(state);
        if (!force && fp === lastFingerprint) return;
        lastFingerprint = fp;
        onChange(state);
      };

      const emitThrottled = () => {
        const now = Date.now();
        if (now - lastTimeEmit >= 500) {
          lastTimeEmit = now;
          emit();
        }
      };

      const bindVideo = () => {
        const current = getVideo();
        if (current === boundVideo) return;
        if (boundVideo) {
          for (const evt of videoEvents) boundVideo.removeEventListener(evt, emit);
          boundVideo.removeEventListener('timeupdate', emitThrottled);
        }
        boundVideo = current;
        if (boundVideo) {
          for (const evt of videoEvents) boundVideo.addEventListener(evt, emit);
          boundVideo.addEventListener('timeupdate', emitThrottled);
          emit(true);
        }
      };

      let observer = null;
      const attachObserver = () => {
        if (typeof globalThis.MutationObserver !== 'function' || !doc?.body) return;
        const desired = doc.querySelector('ytmusic-player-bar') || doc.body;
        if (observer && observedTarget === desired) return;
        if (observer) observer.disconnect();
        observedTarget = desired;
        observer = new globalThis.MutationObserver(() => {
          const now = Date.now();
          if (now - lastMutationEmit < 200) return;
          lastMutationEmit = now;
          bindVideo();
          attachObserver();
          emit();
        });
        observer.observe(desired, {
          subtree: true,
          childList: true,
          characterData: true,
          attributes: true,
          attributeFilter: ['src', 'title'],
        });
      };

      bindVideo();
      attachObserver();

      const rescanTimer = setInterval(() => {
        bindVideo();
        attachObserver();
      }, 2000);

      return () => {
        clearInterval(rescanTimer);
        if (observer) observer.disconnect();
        if (boundVideo) {
          for (const evt of videoEvents) boundVideo.removeEventListener(evt, emit);
          boundVideo.removeEventListener('timeupdate', emitThrottled);
        }
      };
    }

    return { id, matches, getState, execute, subscribe };
  }

  globalThis.__createYouTubeMusicAdapter = createYouTubeMusicAdapter;
})();
