import { normalizeRoomCode } from '../../shared/protocol.js';
import { HybridTransport } from './transport.js';
import { ExtensionBridge } from './extension-bridge.js';
import { GuestPlayer } from './guest-player.js';
import { HostController } from './host-controller.js';
import { RemoteController } from './remote-controller.js';
import { enableQueueDragReorder } from './queue-dnd.js';

function $(id) {
  return document.getElementById(id);
}

function formatTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const total = Math.floor(sec);
  const mins = Math.floor(total / 60);
  const rem = total % 60;
  return `${mins}:${String(rem).padStart(2, '0')}`;
}

function buildWsUrl() {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws`;
}

function detectDeviceName() {
  const ua = navigator.userAgent || '';
  if (/Android/i.test(ua)) return 'Android Phone';
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/iPad/i.test(ua)) return 'iPad';
  if (/CrOS/i.test(ua)) return 'Chromebook';
  if (/Windows/i.test(ua)) return 'Windows Browser';
  if (/Macintosh/i.test(ua)) return 'Mac Browser';
  if (/Linux/i.test(ua)) return 'Linux Browser';
  return 'Web Remote';
}

let activeMode = 'landing';
let hostController = null;
let remoteController = null;
let networkOrigin = window.location.origin;
let lanReachable = true;
let sessionToken = 0;
let isSeekDragging = false;
let isVolDragging = false;
let isHostQueueDragging = false;
let isRemoteQueueDragging = false;
const suggestionCache = new Map(); // seedKey -> Track[]
let lastHostSuggestionKey = null;
let lastRemoteSuggestionKey = null;
let latestHostSuggestions = [];
let latestRemoteSuggestions = [];

function getStoredUserName() {
  try {
    return (window.localStorage.getItem('media-remote:name') || '').trim();
  } catch {
    return '';
  }
}

function saveUserName(name) {
  try {
    if (name && name.trim()) {
      window.localStorage.setItem('media-remote:name', name.trim().slice(0, 24));
    }
  } catch {
    // ignore storage failures
  }
}

const views = {
  landing: $('view-landing'),
  host: $('view-host'),
  remote: $('view-remote'),
};

function showView(name) {
  activeMode = name;
  for (const [key, el] of Object.entries(views)) {
    el.hidden = key !== name;
  }
}

async function fetchNetworkOrigin() {
  try {
    const res = await fetch('/api/network-info');
    if (!res.ok) return;
    const data = await res.json();
    if (data?.suggestedOrigin) {
      networkOrigin = data.suggestedOrigin;
    }
    if (typeof data?.lanReachable === 'boolean') {
      lanReachable = data.lanReachable;
    }
  } catch {
    networkOrigin = window.location.origin;
  }
}

function updateHostQr(roomCode) {
  const qrImg = $('host-qr-img');
  const shareInput = $('host-share-url');
  if (!roomCode) {
    qrImg.removeAttribute('src');
    shareInput.value = '';
    return;
  }
  const shareUrl = `${networkOrigin}/?room=${roomCode}`;
  shareInput.value = shareUrl;
  qrImg.src = `/api/qr?text=${encodeURIComponent(shareUrl)}`;
}

function renderHostState(s) {
  const isGuest = s.playerMode === 'guest';

  const extPill = $('pill-extension');
  if (isGuest) {
    extPill.textContent = 'Source: Built-In Guest Player';
    extPill.dataset.status = 'ok';
  } else {
    extPill.textContent = s.extensionConnected ? 'Extension: Connected' : 'Extension: Not detected';
    extPill.dataset.status = s.extensionConnected ? 'ok' : 'warn';
  }

  const extBtn = $('btn-source-extension');
  const guestBtn = $('btn-source-guest');
  extBtn.classList.toggle('is-active', !isGuest);
  extBtn.setAttribute('aria-pressed', String(!isGuest));
  guestBtn.classList.toggle('is-active', isGuest);
  guestBtn.setAttribute('aria-pressed', String(isGuest));

  $('host-guest-card').hidden = !isGuest;
  const noticeEl = $('host-guest-notice');
  if (isGuest && s.lastError) {
    noticeEl.textContent = s.lastError;
    noticeEl.hidden = false;
  } else {
    noticeEl.hidden = true;
  }

  const setupDrawer = $('host-setup-drawer');
  if (setupDrawer) {
    setupDrawer.hidden = isGuest;
    if (!isGuest && s.extensionConnected && !setupDrawer.dataset.userToggled) {
      setupDrawer.open = false;
    }
  }

  const mediaPill = $('pill-media');
  if (isGuest) {
    mediaPill.textContent = s.mediaState.queueIndex >= 0
      ? `Guest Queue: ${s.mediaState.queue.length} track${s.mediaState.queue.length === 1 ? '' : 's'}`
      : 'Guest Player: Ready for songs';
    mediaPill.dataset.status = 'ok';
  } else if (s.mediaState.available) {
    mediaPill.textContent = s.mediaState.reason === 'IDLE_NO_SONG'
      ? 'Tab: YouTube Music (Play a song)'
      : `Tab: ${s.mediaState.adapter === 'youtube-music' ? 'YouTube Music' : s.mediaState.adapter || 'Media'}`;
    mediaPill.dataset.status = 'ok';
  } else if (s.mediaState.reason === 'TAB_NEEDS_REFRESH') {
    mediaPill.textContent = 'Tab: Refresh YouTube Music';
    mediaPill.dataset.status = 'warn';
  } else {
    mediaPill.textContent = s.extensionConnected ? 'Tab: Open YouTube Music' : 'Tab: Waiting for extension';
    mediaPill.dataset.status = 'warn';
  }

  const wsPill = $('pill-server');
  wsPill.textContent = s.connected ? 'Wi-Fi Server: Online' : 'Wi-Fi Server: Reconnecting…';
  wsPill.dataset.status = s.connected ? 'ok' : 'error';

  const toggle = $('host-enable-toggle');
  toggle.checked = s.enabled;
  $('host-enable-label').textContent = s.enabled
    ? 'Remote control is ENABLED'
    : 'Remote control is PAUSED (opt-in)';

  const lanWarn = $('host-lan-warning');
  if (lanWarn) lanWarn.hidden = lanReachable;

  const codeEl = $('host-room-code');
  if (codeEl.textContent !== (s.roomCode || '------')) {
    codeEl.textContent = s.roomCode || '------';
    updateHostQr(s.roomCode);
  }

  if (isGuest) {
    if (!isHostQueueDragging) {
      renderQueueList($('host-queue-list'), $('host-queue-count'), s.mediaState.queue, s.mediaState.queueIndex, {
        interactive: true,
        onPlayIndex: (index) => hostController?.runLocalGuestCommand({ action: 'queuePlayIndex', index }),
        onRemove: (index) => hostController?.runLocalGuestCommand({ action: 'queueRemove', index }),
      });
    }
    $('btn-host-queue-clear').disabled = s.mediaState.queue.length === 0;
    syncSuggestionsPanel({
      panel: 'host',
      queue: s.mediaState.queue,
      queueIndex: s.mediaState.queueIndex,
      interactive: true,
      onPlayNow: (track) => hostController?.runLocalGuestCommand({ action: 'queuePlayNow', track }),
      onQueueAdd: (track) => hostController?.runLocalGuestCommand({ action: 'queueAdd', track }),
    });
  }

  const npTitle = $('host-np-title');
  const npArtist = $('host-np-artist');
  const npArt = $('host-np-art');
  const npState = $('host-np-state');
  if (isGuest) {
    if (s.mediaState.queueIndex >= 0 && s.mediaState.title) {
      npTitle.textContent = s.mediaState.title;
      npArtist.textContent = s.mediaState.artist || 'YouTube';
      npState.textContent = s.mediaState.isPlaying ? 'Playing' : 'Paused';
      if (s.mediaState.artwork) {
        npArt.src = s.mediaState.artwork;
        npArt.hidden = false;
      } else {
        npArt.hidden = true;
      }
    } else {
      npTitle.textContent = 'Guest Player ready';
      npArtist.textContent = 'Search & queue songs from your phone or above.';
      npState.textContent = 'Ready';
      npArt.hidden = true;
    }
  } else if (s.mediaState.available) {
    npTitle.textContent = s.mediaState.title || 'YouTube Music ready';
    npArtist.textContent = s.mediaState.artist || 'Play any track in YouTube Music';
    npState.textContent = s.mediaState.isPlaying ? 'Playing' : 'Paused';
    if (s.mediaState.artwork) {
      npArt.src = s.mediaState.artwork;
      npArt.hidden = false;
    } else {
      npArt.hidden = true;
    }
  } else {
    npTitle.textContent = s.mediaState.reason === 'TAB_NEEDS_REFRESH'
      ? 'YouTube Music tab needs permission or reload'
      : 'No media tab detected';
    npArtist.textContent = s.mediaState.reason === 'TAB_NEEDS_REFRESH'
      ? (s.mediaState.errorDetail
          ? `Details: ${s.mediaState.errorDetail}`
          : 'Open the extension popup to grant YouTube Music access or click Re-sync.')
      : s.extensionConnected
        ? 'Open music.youtube.com in another tab on this browser.'
        : 'Install & enable the Media Remote Bridge extension below.';
    npState.textContent = 'Idle';
    npArt.hidden = true;
  }

  const list = $('host-remotes-list');
  list.replaceChildren();
  if (s.remotes.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'remote-empty';
    empty.textContent = 'No phones connected yet. Scan the QR code from your phone on the same Wi-Fi.';
    list.appendChild(empty);
  } else {
    for (const rem of s.remotes) {
      const li = document.createElement('li');
      li.className = 'remote-item';

      const info = document.createElement('div');
      info.className = 'remote-item-info';

      const name = document.createElement('strong');
      name.textContent = rem.deviceName;
      const badge = document.createElement('span');
      badge.className = `transport-tag ${rem.transportMode === 'p2p' ? 'is-p2p' : ''}`;
      badge.textContent = rem.transportMode === 'p2p' ? 'Wi-Fi P2P' : 'Wi-Fi Relay';

      info.append(name, badge);

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-danger btn-sm';
      btn.textContent = 'Disconnect';
      btn.addEventListener('click', () => hostController?.disconnectRemote(rem.id));

      li.append(info, btn);
      list.appendChild(li);
    }
  }
}

function renderRemoteState(s) {
  const joinCard = $('remote-join-card');
  const playerCard = $('remote-player-card');
  const showPlayer = s.joined || s.hostDisconnected || s.kicked;
  joinCard.hidden = showPlayer;
  playerCard.hidden = !showPlayer;

  const joinErr = $('remote-join-error');
  joinErr.textContent = !showPlayer && s.lastError ? s.lastError : '';
  joinErr.hidden = !joinErr.textContent;

  if (!showPlayer) return;

  $('remote-room-badge').textContent = `Room ${s.roomCode || '------'}`;
  const usersBadge = $('remote-users-badge');
  const rc = s.mediaState.remoteCount || 0;
  if (s.joined && rc > 0) {
    usersBadge.textContent = `${rc} ${rc === 1 ? 'user' : 'users'}`;
    usersBadge.hidden = false;
  } else {
    usersBadge.hidden = true;
  }

  const activityBar = $('remote-activity-bar');
  const act = s.mediaState.lastActivity;
  if (s.joined && act && act.text) {
    activityBar.textContent = `${act.actor} ${act.text}`;
    activityBar.hidden = false;
  } else {
    activityBar.hidden = true;
  }

  const tBadge = $('remote-transport-badge');
  tBadge.textContent = s.transportMode === 'p2p' ? 'Wi-Fi P2P' : 'Wi-Fi Relay';
  tBadge.className = `transport-tag ${s.transportMode === 'p2p' ? 'is-p2p' : ''}`;

  const banner = $('remote-status-banner');
  if (s.hostDisconnected) {
    banner.textContent = 'Host disconnected. Reopen Host Mode on your desktop to reconnect.';
    banner.dataset.tone = 'error';
    banner.hidden = false;
  } else if (s.kicked) {
    banner.textContent = 'Disconnected by the host device.';
    banner.dataset.tone = 'error';
    banner.hidden = false;
  } else if (!s.connected) {
    banner.textContent = 'Reconnecting to Wi-Fi server…';
    banner.dataset.tone = 'warn';
    banner.hidden = false;
  } else if (!s.hostEnabled) {
    banner.textContent = 'Remote control is paused by host. Flip the switch ON on your desktop.';
    banner.dataset.tone = 'warn';
    banner.hidden = false;
  } else if (!s.mediaState.available) {
    banner.textContent = 'Waiting for YouTube Music tab on the host desktop…';
    banner.dataset.tone = 'info';
    banner.hidden = false;
  } else {
    banner.hidden = true;
  }

  const ms = s.mediaState;
  const isGuestMode = ms.playerMode === 'guest';
  const hasTrack = isGuestMode ? ms.queueIndex >= 0 && Boolean(ms.title) : ms.available;

  $('remote-track-title').textContent = hasTrack && ms.title
    ? ms.title
    : isGuestMode
      ? 'Guest Player Ready'
      : 'Nothing playing';
  $('remote-track-artist').textContent = hasTrack && ms.artist
    ? ms.artist
    : isGuestMode
      ? 'Search for a song or paste a YouTube link below'
      : 'Open YouTube Music on your desktop';

  const artImg = $('remote-artwork');
  const artFallback = $('remote-artwork-fallback');
  if (hasTrack && ms.artwork) {
    artImg.src = ms.artwork;
    artImg.hidden = false;
    artFallback.hidden = true;
  } else {
    artImg.hidden = true;
    artFallback.hidden = false;
  }

  const remoteInteractive = s.joined && s.hostEnabled && !s.hostDisconnected && !s.kicked;
  const controlsDisabled = !remoteInteractive || !hasTrack;
  const seekSlider = $('remote-seek');
  const volSlider = $('remote-volume');
  const prevBtn = $('btn-prev');
  const playBtn = $('btn-play-pause');
  const nextBtn = $('btn-next');
  const muteBtn = $('btn-mute');

  prevBtn.disabled = controlsDisabled;
  playBtn.disabled = controlsDisabled;
  nextBtn.disabled = controlsDisabled;
  seekSlider.disabled = controlsDisabled || ms.duration <= 0;
  volSlider.disabled = !remoteInteractive || !ms.available;
  muteBtn.disabled = !remoteInteractive || !ms.available;

  const guestCard = $('remote-guest-card');
  guestCard.hidden = !isGuestMode;
  if (isGuestMode) {
    $('remote-search-input').disabled = !remoteInteractive;
    $('btn-remote-search').disabled = !remoteInteractive;
    $('btn-queue-clear').disabled = !remoteInteractive || ms.queue.length === 0;
    $('btn-remote-refresh-suggestions').disabled = !remoteInteractive;
    for (const btn of $('remote-search-results').querySelectorAll('button')) {
      btn.disabled = !remoteInteractive;
    }
    if (!isRemoteQueueDragging) {
      renderQueueList($('remote-queue-list'), $('remote-queue-count'), ms.queue, ms.queueIndex, {
        interactive: remoteInteractive,
        onPlayIndex: (index) => remoteController?.sendQueueCommand('queuePlayIndex', { index }),
        onRemove: (index) => remoteController?.sendQueueCommand('queueRemove', { index }),
      });
    }
    syncSuggestionsPanel({
      panel: 'remote',
      queue: ms.queue,
      queueIndex: ms.queueIndex,
      interactive: remoteInteractive,
      onPlayNow: (track) => remoteController?.sendQueueCommand('queuePlayNow', { track }),
      onQueueAdd: (track) => remoteController?.sendQueueCommand('queueAdd', { track }),
    });
  }

  playBtn.setAttribute('aria-label', ms.isPlaying ? 'Pause' : 'Play');
  playBtn.dataset.playing = ms.isPlaying ? 'true' : 'false';
  $('icon-play').hidden = ms.isPlaying;
  $('icon-pause').hidden = !ms.isPlaying;

  if (!isSeekDragging) {
    seekSlider.max = String(Math.max(1, Math.floor(ms.duration || 0)));
    seekSlider.value = String(Math.min(ms.duration || 0, Math.floor(ms.currentTime || 0)));
  }
  $('remote-time-current').textContent = formatTime(ms.currentTime);
  $('remote-time-duration').textContent = formatTime(ms.duration);

  if (!isVolDragging) {
    volSlider.value = String(Math.round((ms.muted ? 0 : ms.volume) * 100));
  }
  muteBtn.dataset.muted = ms.muted ? 'true' : 'false';
  muteBtn.textContent = ms.muted ? 'Muted' : `${Math.round(ms.volume * 100)}%`;
}

async function enterHostMode() {
  teardownActiveMode();
  const token = sessionToken;
  showView('host');
  await fetchNetworkOrigin();
  if (token !== sessionToken || activeMode !== 'host') return;

  const bridge = new ExtensionBridge({
    onStatusChange: (connected) => hostController?.handleExtensionStatus(connected),
    onMediaState: (state) => hostController?.handleExtensionMediaState(state),
  });
  const guestPlayer = new GuestPlayer({
    getContainerEl: () => $('host-guest-stage'),
    onMediaState: (state) => hostController?.handleGuestMediaState(state),
    onErrorNotice: (msg) => hostController?.handleGuestError(msg),
  });
  const transport = new HybridTransport({
    wsUrl: buildWsUrl(),
    role: 'host',
    onMessage: (msg, channel, peerId) => hostController?.handleIncomingMessage(msg, channel, peerId),
    onTransportMode: (peerId, mode) => hostController?.handleTransportMode(peerId, mode),
    onConnectionChange: (connected) => hostController?.handleConnectionChange(connected),
  });

  hostController = new HostController({
    bridge,
    guestPlayer,
    transport,
    onStateChange: renderHostState,
  });
  hostController.start();
}

function renderSearchResults(listEl, results, { onPlayNow, onQueueAdd, disabled = false }) {
  listEl.replaceChildren();
  if (!results.length) {
    listEl.hidden = true;
    return;
  }
  listEl.hidden = false;
  for (const track of results) {
    const li = document.createElement('li');
    li.className = 'track-row';

    if (track.artwork) {
      const img = document.createElement('img');
      img.className = 'track-thumb';
      img.src = track.artwork;
      img.alt = '';
      li.appendChild(img);
    }

    const meta = document.createElement('div');
    meta.className = 'track-meta';
    const title = document.createElement('strong');
    title.textContent = track.title || track.videoId;
    const sub = document.createElement('span');
    sub.textContent = track.duration > 0
      ? `${track.artist || 'YouTube'} · ${formatTime(track.duration)}`
      : (track.artist || 'YouTube');
    meta.append(title, sub);

    const actions = document.createElement('div');
    actions.className = 'track-actions';

    const playBtn = document.createElement('button');
    playBtn.type = 'button';
    playBtn.className = 'btn btn-primary btn-sm';
    playBtn.textContent = 'Play';
    playBtn.disabled = disabled;
    playBtn.addEventListener('click', () => onPlayNow(track));

    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'btn btn-secondary btn-sm';
    addBtn.textContent = '+ Queue';
    addBtn.disabled = disabled;
    addBtn.addEventListener('click', () => onQueueAdd(track));

    actions.append(playBtn, addBtn);
    li.append(meta, actions);
    listEl.appendChild(li);
  }
}

function renderQueueList(listEl, countEl, queue, currentIndex, { interactive, onPlayIndex, onRemove }) {
  countEl.textContent = String(queue.length);
  listEl.replaceChildren();
  if (queue.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'remote-empty';
    empty.textContent = 'Queue is empty. Search or pick a suggestion to play songs.';
    listEl.appendChild(empty);
    return;
  }
  queue.forEach((track, idx) => {
    const li = document.createElement('li');
    li.className = `track-row ${idx === currentIndex ? 'is-current' : ''}`;
    li.dataset.index = String(idx);

    const handle = document.createElement('button');
    handle.type = 'button';
    handle.className = 'drag-handle';
    handle.textContent = '⠿';
    handle.setAttribute('aria-label', `Drag to reorder ${track.title || 'track'}`);
    handle.disabled = !interactive || queue.length < 2;

    const meta = document.createElement('div');
    meta.className = 'track-meta';
    const title = document.createElement('strong');
    title.textContent = idx === currentIndex ? `▶ ${track.title || track.videoId}` : (track.title || track.videoId);
    const sub = document.createElement('span');
    const artistLabel = track.artist || 'YouTube';
    sub.textContent = track.addedBy ? `${artistLabel} · added by ${track.addedBy}` : artistLabel;
    meta.append(title, sub);

    const actions = document.createElement('div');
    actions.className = 'track-actions';

    if (idx !== currentIndex) {
      const playBtn = document.createElement('button');
      playBtn.type = 'button';
      playBtn.className = 'btn btn-secondary btn-sm';
      playBtn.textContent = 'Play';
      playBtn.disabled = !interactive;
      playBtn.addEventListener('click', () => onPlayIndex(idx));
      actions.appendChild(playBtn);
    }

    const rmBtn = document.createElement('button');
    rmBtn.type = 'button';
    rmBtn.className = 'btn btn-danger btn-sm';
    rmBtn.textContent = '×';
    rmBtn.setAttribute('aria-label', `Remove ${track.title || 'track'}`);
    rmBtn.disabled = !interactive;
    rmBtn.addEventListener('click', () => onRemove(idx));
    actions.appendChild(rmBtn);

    li.append(handle, meta, actions);
    listEl.appendChild(li);
  });
}

async function fetchSuggestions(videoId, excludeIds = [], force = false) {
  const cacheKey = videoId || '__starter__';
  if (!force && suggestionCache.has(cacheKey)) {
    return suggestionCache.get(cacheKey);
  }
  const params = new URLSearchParams();
  if (videoId) params.set('videoId', videoId);
  if (excludeIds.length > 0) params.set('exclude', excludeIds.join(','));
  const res = await fetch(`/api/suggestions?${params.toString()}`);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Suggestions failed');
  const list = Array.isArray(data.suggestions) ? data.suggestions : [];
  suggestionCache.set(cacheKey, list);
  return list;
}

function syncSuggestionsPanel({ panel, queue, queueIndex, interactive, onPlayNow, onQueueAdd, force = false }) {
  const listEl = $(panel === 'host' ? 'host-suggestions-list' : 'remote-suggestions-list');
  const statusEl = $(panel === 'host' ? 'host-suggestions-status' : 'remote-suggestions-status');
  const currentVideoId = queueIndex >= 0 && queue[queueIndex] ? queue[queueIndex].videoId : '';
  const seedKey = currentVideoId || '__starter__';
  const queuedIds = new Set(queue.map((t) => t.videoId));

  const renderCached = (items) => {
    const filtered = items.filter((t) => !queuedIds.has(t.videoId)).slice(0, 6);
    if (filtered.length === 0) {
      statusEl.textContent = 'Click Refresh for more suggestions.';
      statusEl.hidden = false;
      listEl.hidden = true;
      return;
    }
    statusEl.hidden = true;
    renderSearchResults(listEl, filtered, {
      onPlayNow,
      onQueueAdd,
      disabled: !interactive,
    });
  };

  const prevKey = panel === 'host' ? lastHostSuggestionKey : lastRemoteSuggestionKey;
  if (!force && prevKey === seedKey) {
    renderCached(panel === 'host' ? latestHostSuggestions : latestRemoteSuggestions);
    return;
  }

  if (panel === 'host') lastHostSuggestionKey = seedKey;
  else lastRemoteSuggestionKey = seedKey;

  statusEl.textContent = currentVideoId ? 'Finding similar songs…' : 'Loading music suggestions…';
  statusEl.hidden = false;

  fetchSuggestions(currentVideoId, Array.from(queuedIds), force)
    .then((items) => {
      if (panel === 'host') {
        if (lastHostSuggestionKey !== seedKey) return;
        latestHostSuggestions = items;
      } else {
        if (lastRemoteSuggestionKey !== seedKey) return;
        latestRemoteSuggestions = items;
      }
      renderCached(items);
    })
    .catch(() => {
      statusEl.textContent = 'Suggestions unavailable right now.';
      statusEl.hidden = false;
    });
}

async function runSearch(query) {
  const res = await fetch(`/api/search?q=${encodeURIComponent(query)}`);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Search failed');
  return Array.isArray(data.results) ? data.results : [];
}

function enterRemoteMode(prefillRoom = '') {
  teardownActiveMode();
  showView('remote');

  const transport = new HybridTransport({
    wsUrl: buildWsUrl(),
    role: 'remote',
    onMessage: (msg) => remoteController?.handleIncomingMessage(msg),
    onTransportMode: (peerId, mode) => remoteController?.handleTransportMode(peerId, mode),
    onConnectionChange: (connected) => remoteController?.handleConnectionChange(connected),
  });

  const storedName = getStoredUserName();
  const nameInput = $('remote-name-input');
  if (nameInput && !nameInput.value && storedName) {
    nameInput.value = storedName;
  }

  remoteController = new RemoteController({
    transport,
    deviceName: storedName || detectDeviceName(),
    onStateChange: renderRemoteState,
  });

  const codeInput = $('remote-code-input');
  const normalized = normalizeRoomCode(prefillRoom);
  if (normalized) {
    codeInput.value = normalized;
    remoteController.joinRoom(normalized);
  } else {
    renderRemoteState(remoteController.state);
  }
}

function teardownActiveMode() {
  sessionToken += 1;
  isSeekDragging = false;
  isVolDragging = false;
  isHostQueueDragging = false;
  isRemoteQueueDragging = false;
  lastHostSuggestionKey = null;
  lastRemoteSuggestionKey = null;
  if (hostController) {
    hostController.stop();
    hostController = null;
  }
  if (remoteController) {
    remoteController.leaveRoom();
    remoteController = null;
  }
}

function bindEvents() {
  $('btn-choose-host').addEventListener('click', () => enterHostMode());
  $('btn-choose-remote').addEventListener('click', () => enterRemoteMode());

  $('btn-host-back').addEventListener('click', () => {
    teardownActiveMode();
    showView('landing');
  });

  $('btn-remote-back').addEventListener('click', () => {
    teardownActiveMode();
    if (window.location.search) {
      window.history.replaceState({}, '', window.location.pathname);
    }
    showView('landing');
  });

  $('host-enable-toggle').addEventListener('change', (ev) => {
    hostController?.setEnabled(ev.target.checked);
  });

  $('btn-source-extension').addEventListener('click', () => {
    hostController?.setPlayerMode('extension');
  });

  $('btn-source-guest').addEventListener('click', () => {
    hostController?.setPlayerMode('guest');
  });

  $('host-guest-search-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const q = $('host-guest-search-input').value.trim();
    if (!q) return;
    const listEl = $('host-guest-results');
    try {
      const results = await runSearch(q);
      renderSearchResults(listEl, results.slice(0, 5), {
        onPlayNow: (track) => {
          hostController?.runLocalGuestCommand({ action: 'queuePlayNow', track });
          listEl.hidden = true;
        },
        onQueueAdd: (track) => {
          hostController?.runLocalGuestCommand({ action: 'queueAdd', track });
        },
      });
    } catch (err) {
      hostController?.handleGuestError(err instanceof Error ? err.message : 'Search failed');
    }
  });

  $('remote-search-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const q = $('remote-search-input').value.trim();
    if (!q) return;
    const statusEl = $('remote-search-status');
    const listEl = $('remote-search-results');
    statusEl.textContent = 'Searching…';
    statusEl.hidden = false;
    listEl.hidden = true;
    try {
      const results = await runSearch(q);
      if (results.length === 0) {
        statusEl.textContent = 'No results found. Try another query or paste a YouTube link.';
        return;
      }
      statusEl.hidden = true;
      renderSearchResults(listEl, results.slice(0, 6), {
        onPlayNow: (track) => {
          remoteController?.sendQueueCommand('queuePlayNow', { track });
          listEl.hidden = true;
          $('remote-search-input').value = '';
        },
        onQueueAdd: (track) => {
          remoteController?.sendQueueCommand('queueAdd', { track });
        },
      });
    } catch (err) {
      statusEl.textContent = err instanceof Error ? err.message : 'Search failed.';
    }
  });

  $('btn-queue-clear').addEventListener('click', () => {
    remoteController?.sendQueueCommand('queueClear');
  });

  $('btn-host-queue-clear').addEventListener('click', () => {
    hostController?.runLocalGuestCommand({ action: 'queueClear' });
  });

  $('btn-host-refresh-suggestions').addEventListener('click', () => {
    const ms = hostController?.state?.mediaState;
    if (!ms) return;
    syncSuggestionsPanel({
      panel: 'host',
      queue: ms.queue,
      queueIndex: ms.queueIndex,
      interactive: true,
      onPlayNow: (track) => hostController?.runLocalGuestCommand({ action: 'queuePlayNow', track }),
      onQueueAdd: (track) => hostController?.runLocalGuestCommand({ action: 'queueAdd', track }),
      force: true,
    });
  });

  $('btn-remote-refresh-suggestions').addEventListener('click', () => {
    const s = remoteController?.state;
    if (!s) return;
    const interactive = s.joined && s.hostEnabled && !s.hostDisconnected && !s.kicked;
    syncSuggestionsPanel({
      panel: 'remote',
      queue: s.mediaState.queue,
      queueIndex: s.mediaState.queueIndex,
      interactive,
      onPlayNow: (track) => remoteController?.sendQueueCommand('queuePlayNow', { track }),
      onQueueAdd: (track) => remoteController?.sendQueueCommand('queueAdd', { track }),
      force: true,
    });
  });

  enableQueueDragReorder($('remote-queue-list'), {
    onDragStateChange: (active) => {
      isRemoteQueueDragging = active;
      if (!active && remoteController?.state) {
        renderRemoteState(remoteController.state);
      }
    },
    onReorder: (from, to) => {
      remoteController?.sendQueueCommand('queueMove', { from, to });
    },
  });

  enableQueueDragReorder($('host-queue-list'), {
    onDragStateChange: (active) => {
      isHostQueueDragging = active;
      if (!active && hostController?.state) {
        renderHostState(hostController.state);
      }
    },
    onReorder: (from, to) => {
      hostController?.runLocalGuestCommand({ action: 'queueMove', from, to });
    },
  });

  const setupDrawer = $('host-setup-drawer');
  setupDrawer?.querySelector('summary')?.addEventListener('click', () => {
    setupDrawer.dataset.userToggled = 'true';
  });

  $('btn-copy-url').addEventListener('click', async () => {
    const val = $('host-share-url').value;
    if (!val) return;
    try {
      await navigator.clipboard.writeText(val);
      $('btn-copy-url').textContent = 'Copied!';
      setTimeout(() => { $('btn-copy-url').textContent = 'Copy'; }, 1500);
    } catch {
      $('host-share-url').select();
    }
  });

  $('remote-join-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const displayName = $('remote-name-input').value.trim();
    if (displayName) {
      saveUserName(displayName);
      remoteController?.setDeviceName(displayName);
    }
    const code = $('remote-code-input').value;
    remoteController?.joinRoom(code);
  });

  $('btn-prev').addEventListener('click', () => remoteController?.sendCommand('previous'));
  $('btn-play-pause').addEventListener('click', () => remoteController?.sendCommand('togglePlay'));
  $('btn-next').addEventListener('click', () => remoteController?.sendCommand('next'));
  $('btn-mute').addEventListener('click', () => remoteController?.sendCommand('toggleMute'));

  const seekSlider = $('remote-seek');
  const endSeekDrag = () => {
    isSeekDragging = false;
    remoteController?.setScrubbing(false);
  };
  seekSlider.addEventListener('pointerdown', () => {
    isSeekDragging = true;
    remoteController?.setScrubbing(true);
  });
  seekSlider.addEventListener('pointerup', endSeekDrag);
  seekSlider.addEventListener('pointercancel', endSeekDrag);
  seekSlider.addEventListener('blur', endSeekDrag);
  seekSlider.addEventListener('input', () => {
    $('remote-time-current').textContent = formatTime(Number(seekSlider.value));
  });
  seekSlider.addEventListener('change', () => {
    endSeekDrag();
    remoteController?.sendCommand('seek', Number(seekSlider.value));
  });

  const volSlider = $('remote-volume');
  const endVolDrag = () => { isVolDragging = false; };
  volSlider.addEventListener('pointerdown', () => { isVolDragging = true; });
  volSlider.addEventListener('pointerup', endVolDrag);
  volSlider.addEventListener('pointercancel', endVolDrag);
  volSlider.addEventListener('blur', endVolDrag);
  volSlider.addEventListener('input', () => {
    const pct = Number(volSlider.value);
    $('btn-mute').textContent = `${pct}%`;
    remoteController?.sendCommand('setVolume', pct / 100);
  });

  // Expose lightweight debug hooks for E2E verification without polluting app behavior
  window.__mediaRemote = {
    getMode: () => activeMode,
    getHostState: () => hostController?.state || null,
    getRemoteState: () => remoteController?.state || null,
  };
}

bindEvents();

const params = new URLSearchParams(window.location.search);
const roomParam = params.get('room');
if (roomParam) {
  enterRemoteMode(roomParam);
} else {
  showView('landing');
}
