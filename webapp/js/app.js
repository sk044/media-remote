import { normalizeRoomCode } from '../../shared/protocol.js';
import { HybridTransport } from './transport.js';
import { ExtensionBridge } from './extension-bridge.js';
import { HostController } from './host-controller.js';
import { RemoteController } from './remote-controller.js';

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
  const extPill = $('pill-extension');
  extPill.textContent = s.extensionConnected ? 'Extension: Connected' : 'Extension: Not detected';
  extPill.dataset.status = s.extensionConnected ? 'ok' : 'warn';

  const setupDrawer = $('host-setup-drawer');
  if (setupDrawer && s.extensionConnected && !setupDrawer.dataset.userToggled) {
    setupDrawer.open = false;
  }

  const mediaPill = $('pill-media');
  if (s.mediaState.available) {
    mediaPill.textContent = `Tab: ${s.mediaState.adapter === 'youtube-music' ? 'YouTube Music' : s.mediaState.adapter || 'Media'}`;
    mediaPill.dataset.status = 'ok';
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

  const npTitle = $('host-np-title');
  const npArtist = $('host-np-artist');
  const npArt = $('host-np-art');
  const npState = $('host-np-state');
  if (s.mediaState.available) {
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
    npTitle.textContent = 'No media tab detected';
    npArtist.textContent = s.extensionConnected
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
  $('remote-track-title').textContent = ms.available && ms.title ? ms.title : 'Nothing playing';
  $('remote-track-artist').textContent = ms.available && ms.artist ? ms.artist : 'Open YouTube Music on your desktop';

  const artImg = $('remote-artwork');
  const artFallback = $('remote-artwork-fallback');
  if (ms.available && ms.artwork) {
    artImg.src = ms.artwork;
    artImg.hidden = false;
    artFallback.hidden = true;
  } else {
    artImg.hidden = true;
    artFallback.hidden = false;
  }

  const controlsDisabled = !s.joined || !s.hostEnabled || s.hostDisconnected || s.kicked || !ms.available;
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
  volSlider.disabled = controlsDisabled;
  muteBtn.disabled = controlsDisabled;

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
  const transport = new HybridTransport({
    wsUrl: buildWsUrl(),
    role: 'host',
    onMessage: (msg, channel, peerId) => hostController?.handleIncomingMessage(msg, channel, peerId),
    onTransportMode: (peerId, mode) => hostController?.handleTransportMode(peerId, mode),
    onConnectionChange: (connected) => hostController?.handleConnectionChange(connected),
  });

  hostController = new HostController({
    bridge,
    transport,
    onStateChange: renderHostState,
  });
  hostController.start();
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

  remoteController = new RemoteController({
    transport,
    deviceName: detectDeviceName(),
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
