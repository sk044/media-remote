(() => {
  const HOST_URL = 'https://media-remote-sk044.onrender.com';
  const YTM_ORIGIN = 'https://music.youtube.com/*';
  const extApi = globalThis.chrome || globalThis.browser;

  const $ = (id) => document.getElementById(id);

  function formatTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '0:00';
    const total = Math.floor(sec);
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  let port = null;
  let reqSeq = 0;
  let isSeeking = false;
  let isVolDragging = false;

  function sendCommand(command) {
    if (!port) return;
    port.postMessage({ type: 'command', requestId: `popup-${++reqSeq}`, command });
  }

  function renderState(state) {
    const pill = $('popup-pill');
    const errBox = $('popup-error');
    const titleEl = $('popup-title');
    const artistEl = $('popup-artist');
    const artEl = $('popup-art');
    const artFallback = $('popup-art-fallback');
    const seekEl = $('popup-seek');
    const volEl = $('popup-volume');
    const muteBtn = $('btn-mute');
    const prevBtn = $('btn-prev');
    const playBtn = $('btn-play-pause');
    const nextBtn = $('btn-next');

    const available = Boolean(state?.available);
    const hasSong = available && (Boolean(state.title) || (state.duration || 0) > 0);

    if (available) {
      pill.textContent = hasSong ? (state.isPlaying ? 'Playing' : 'Paused') : 'YTM Ready';
      pill.dataset.status = 'ok';
      errBox.hidden = true;
    } else if (state?.reason === 'TAB_NEEDS_REFRESH') {
      pill.textContent = 'Sync Blocked';
      pill.dataset.status = 'error';
      errBox.textContent = state.errorDetail
        ? `Cannot reach YouTube Music tab: ${state.errorDetail}`
        : 'YouTube Music tab detected, but extension could not attach. Grant access or click Re-sync.';
      errBox.dataset.tone = 'error';
      errBox.hidden = false;
    } else {
      pill.textContent = 'No YTM Tab';
      pill.dataset.status = 'warn';
      errBox.hidden = true;
    }

    titleEl.textContent = hasSong && state.title
      ? state.title
      : available
        ? 'YouTube Music ready'
        : 'No media playing';
    artistEl.textContent = hasSong && state.artist
      ? state.artist
      : available
        ? 'Start a song in YouTube Music'
        : 'Open music.youtube.com to sync';

    if (hasSong && state.artwork) {
      artEl.src = state.artwork;
      artEl.hidden = false;
      artFallback.hidden = true;
    } else {
      artEl.hidden = true;
      artFallback.hidden = false;
    }

    const controlsDisabled = !available;
    prevBtn.disabled = controlsDisabled;
    playBtn.disabled = controlsDisabled;
    nextBtn.disabled = controlsDisabled;
    seekEl.disabled = !hasSong || (state.duration || 0) <= 0;
    volEl.disabled = controlsDisabled;
    muteBtn.disabled = controlsDisabled;

    $('icon-play').hidden = Boolean(state?.isPlaying);
    $('icon-pause').hidden = !state?.isPlaying;
    playBtn.setAttribute('aria-label', state?.isPlaying ? 'Pause' : 'Play');

    if (!isSeeking) {
      seekEl.max = String(Math.max(1, Math.floor(state?.duration || 0)));
      seekEl.value = String(Math.min(state?.duration || 0, Math.floor(state?.currentTime || 0)));
    }
    $('popup-cur').textContent = formatTime(state?.currentTime || 0);
    $('popup-dur').textContent = formatTime(state?.duration || 0);

    if (!isVolDragging) {
      volEl.value = String(Math.round((state?.muted ? 0 : (state?.volume ?? 1)) * 100));
    }
    muteBtn.textContent = state?.muted ? 'Muted' : `${Math.round((state?.volume ?? 1) * 100)}%`;
  }

  async function checkYtmPermission() {
    const grantBtn = $('btn-grant-ytm');
    if (!extApi?.permissions?.contains) return;
    try {
      const hasPerm = await extApi.permissions.contains({ origins: [YTM_ORIGIN] });
      grantBtn.hidden = hasPerm;
    } catch {
      grantBtn.hidden = true;
    }
  }

  async function init() {
    if (!extApi?.runtime?.connect) return;
    await checkYtmPermission();

    port = extApi.runtime.connect({ name: 'media-remote-popup' });
    port.onMessage.addListener((msg) => {
      if (msg?.type === 'media-state' && msg.state) {
        renderState(msg.state);
      } else if (msg?.type === 'command-result' && msg.state) {
        renderState(msg.state);
      }
    });
    port.postMessage({ type: 'get-state' });

    $('btn-prev').addEventListener('click', () => sendCommand({ action: 'previous' }));
    $('btn-play-pause').addEventListener('click', () => sendCommand({ action: 'togglePlay' }));
    $('btn-next').addEventListener('click', () => sendCommand({ action: 'next' }));
    $('btn-mute').addEventListener('click', () => sendCommand({ action: 'toggleMute' }));

    const seekEl = $('popup-seek');
    const stopSeek = () => { isSeeking = false; };
    seekEl.addEventListener('pointerdown', () => { isSeeking = true; });
    seekEl.addEventListener('pointerup', stopSeek);
    seekEl.addEventListener('pointercancel', stopSeek);
    seekEl.addEventListener('input', () => { $('popup-cur').textContent = formatTime(Number(seekEl.value)); });
    seekEl.addEventListener('change', () => {
      stopSeek();
      sendCommand({ action: 'seek', value: Number(seekEl.value) });
    });

    const volEl = $('popup-volume');
    const stopVol = () => { isVolDragging = false; };
    volEl.addEventListener('pointerdown', () => { isVolDragging = true; });
    volEl.addEventListener('pointerup', stopVol);
    volEl.addEventListener('pointercancel', stopVol);
    volEl.addEventListener('input', () => {
      const pct = Number(volEl.value);
      $('btn-mute').textContent = `${pct}%`;
      sendCommand({ action: 'setVolume', value: pct / 100 });
    });

    $('btn-refresh-sync').addEventListener('click', async () => {
      await checkYtmPermission();
      port?.postMessage({ type: 'get-state' });
    });

    $('btn-grant-ytm').addEventListener('click', async () => {
      try {
        const granted = await extApi.permissions.request({ origins: [YTM_ORIGIN] });
        if (granted) {
          $('btn-grant-ytm').hidden = true;
          port?.postMessage({ type: 'get-state' });
        }
      } catch {
        // user dismissed permission prompt
      }
    });

    $('btn-open').addEventListener('click', async () => {
      const existing = await extApi.tabs.query({ url: [`${HOST_URL}/*`] });
      if (existing.length > 0 && typeof existing[0].id === 'number') {
        await extApi.tabs.update(existing[0].id, { active: true });
      } else {
        await extApi.tabs.create({ url: HOST_URL });
      }
      window.close();
    });
  }

  init();
})();
