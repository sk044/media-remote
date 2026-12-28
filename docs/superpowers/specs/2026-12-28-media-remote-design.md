# Media Remote — Design Spec

**Date:** 2026-12-28
**Status:** Approved

## Intent & Why

Build a personal-first, same-Wi-Fi media remote so a user can control media playing in any desktop browser (Windows, macOS, Linux, Chromebook — Chrome, Edge, Brave, Firefox) from any phone or browser webapp (starting with Android Chrome), without installing a phone app.

Remote control is strictly opt-in: it is active only while the webapp is open in **Host Mode** on the playback desktop and explicitly toggled **ON**.

## Goals, Non-Goals & Anti-Goals

### Goals
- **Zero-install controller:** Pure responsive webapp (PWA-ready) on Android / iOS / desktop browsers.
- **Cross-desktop playback support:** One Manifest V3 WebExtension targeting all Chromium desktop browsers (Chrome, Edge, Brave, Vivaldi, Opera, Arc) and Firefox.
- **YouTube Music first, extensible later:** Pluggable Site Adapter interface starting with `https://music.youtube.com/*`.
- **Full v1 media controls:** Play/Pause, Previous, Next, Seek (scrubbable progress bar), Volume, Mute, plus live track title, artist, album art, current time, and duration.
- **Same-Wi-Fi hybrid transport:** Local Node.js server serves the webapp and WebSocket rooms, with automatic WebRTC DataChannel P2P upgrade on LAN and seamless WebSocket fallback.
- **Explicit host control:** Host Mode shows extension status, media tab status, an Enable/Disable toggle, QR code + 6-character pairing code, and connected remotes with per-remote Disconnect.

### Non-Goals (v1)
- Controlling media playing natively on iOS or Android devices.
- Safari macOS extension packaging (requires Xcode wrapper).
- Publishing to Chrome Web Store (local `Load unpacked` in Developer Mode works free without a developer account).
- Cloud hosting / user accounts / authentication across the public internet.

### Anti-Goals
- Commands must **never** control media when the Host toggle is OFF or the Host webapp tab is closed.
- Never require external CDNs for the webapp UI or QR code rendering (must work cleanly on a local Wi-Fi network).
- Never hardcode `127.0.0.1` without an env override (must support `HOST` env var, defaulting to `127.0.0.1`, supporting `HOST=0.0.0.0` for LAN access).

## Constraints

- **Runtime:** Node.js >= 20 (ESM), minimal production dependencies (`ws`, `qrcode`).
- **Network binding:** Server reads `HOST` (default `127.0.0.1`) and `PORT` (default `3000`); `/api/network-info` reports detected LAN IPv4 addresses so Host Mode generates a scannable `http://<LAN_IP>:<PORT>/?room=<CODE>` QR code even when opened at `localhost`.
- **Room code format:** 6 uppercase unambiguous characters from alphabet `ABCDEFGHJKLMNPQRSTUVWXYZ23456789` (excludes `0, O, 1, I, L`).
- **Protocol versioning:** Shared ESM protocol module (`shared/protocol.js`) used by both server and webapp.
- **Security:** WebSocket & extension bridge reject malformed payloads, unknown commands, out-of-range values, and commands when `enabled === false`.
- **Note when binding to `0.0.0.0`:** Server startup log prints loopback URL, LAN URL(s), and a brief notice that LAN access has no account login beyond the room pairing code.

## Approaches Considered

1. **Pure Webapp Player (YouTube IFrame API):** Zero installs on both devices, but cannot control the user's real `music.youtube.com` tab/account and hits embed restrictions. *Rejected.*
2. **Local OS Media Bridge (`playerctl` / SMTC / MediaRemote):** Controls system-wide media, but breaks on Chromebook (Crostini VM cannot access ChromeOS host browser media sessions) and requires OS-specific binaries. *Rejected.*
3. **Webapp + Manifest V3 Browser Extension + Hybrid LAN Server (Selected):** One extension works across Windows, macOS, Linux, and Chromebook browsers; phone stays a 100% pure webapp; local Node server enables immediate same-Wi-Fi testing with zero cloud setup and WebRTC P2P LAN upgrade + WebSocket fallback.

## Architecture & Decisions

### 1. Shared Protocol (`shared/protocol.js`)
Defines canonical constants, validators, and sanitizers shared between server and webapp:
- Allowed commands: `play`, `pause`, `togglePlay`, `next`, `previous`, `seek` (requires finite `value >= 0`), `setVolume` (requires finite `value` clamped `0..1`), `toggleMute`.
- Canonical media state shape:
  ```js
  {
    available: boolean,        // true when a supported media tab is active
    adapter: string | null,    // e.g. "youtube-music"
    reason: string | null,     // e.g. "NO_MEDIA_TAB" | "NO_EXTENSION"
    title: string,
    artist: string,
    artwork: string,
    isPlaying: boolean,
    currentTime: number,       // seconds >= 0
    duration: number,          // seconds >= 0
    volume: number,            // 0..1
    muted: boolean,
    updatedAt: number          // epoch ms
  }
  ```
- Room & signaling message types:
  - Client -> Server: `host:create`, `host:set-enabled`, `host:disconnect-remote`, `host:media-state`, `remote:join`, `remote:command`, `signal:offer`, `signal:answer`, `signal:ice`.
  - Server -> Client: `room:created`, `room:joined`, `room:state`, `host:remote-joined`, `host:remote-left`, `host:command`, `remote:media-state`, `remote:enabled-changed`, `remote:disconnected`, `host:disconnected`, `signal:offer`, `signal:answer`, `signal:ice`, `error`.
- Error codes: `INVALID_MESSAGE`, `ROOM_NOT_FOUND`, `REMOTE_DISABLED`, `INVALID_COMMAND`, `NOT_AUTHORIZED`, `HOST_DISCONNECTED`.

### 2. Local LAN Server (`server/`)
- HTTP server serving:
  - `GET /api/health` -> `{ ok: true }`
  - `GET /api/network-info` -> `{ host, port, lanIps: string[], suggestedOrigin: string }`
  - `GET /api/qr?text=<encoded>` -> `image/svg+xml` QR code generated via `qrcode` (rejects empty or > 512 char text with `400`).
  - Static files from `webapp/` and `/shared/protocol.js` with path-traversal protection and proper MIME types.
- WebSocket server (`ws` attached to same HTTP server at path `/ws`):
  - `RoomManager` manages room lifecycle, host ownership, remote roster (each remote gets a `remoteId` and optional `deviceName`), `enabled` flag (starts `false` until Host toggles ON), command gating, targeted remote kicking, and WebRTC signaling relay.
  - When a Host disconnects, all connected remotes receive `host:disconnected` and the room is cleaned up.

### 3. Desktop Browser Extension (`extension/`)
- Manifest V3 (`extension/manifest.json`) with Chromium service worker + Firefox-compatible `browser_specific_settings` and a Firefox manifest (`extension/manifest.firefox.json`).
- **Site Adapter interface (`extension/adapters/base.js`):**
  - `id`, `matches(url)`, `getState()`, `execute(command)`, `subscribe(callback)`.
- **YouTube Music Adapter (`extension/adapters/youtube-music.js`):**
  - Matches `https://music.youtube.com/*`.
  - Reads `<video>` element for `paused`, `currentTime`, `duration`, `volume`, `muted`.
  - Reads track metadata from YouTube Music player bar DOM (`.title.ytmusic-player-bar`, `.byline.ytmusic-player-bar`, `.image.ytmusic-player-bar`) with fallback to `navigator.mediaSession.metadata`.
  - Executes `play`, `pause`, `togglePlay`, `next` (clicks `.next-button`), `previous` (clicks `.previous-button`), `seek` (clamped `0..duration`), `setVolume` (clamped `0..1`, unmutes if > 0), `toggleMute`.
  - Subscribes via `<video>` events (`play`, `pause`, `timeupdate` throttled to 500ms, `volumechange`, `loadedmetadata`, `durationchange`) and a `MutationObserver` on the player bar.
- **Background router (`extension/background.js`):**
  - Selects the best media tab: prefers an actively playing YouTube Music tab, else the most recently active YouTube Music tab, else reports `{ available: false, reason: "NO_MEDIA_TAB" }`.
  - Routes state/commands between Host webapp port(s) and media content script(s).
- **Webapp bridge (`extension/content-webapp.js`):**
  - Injected on localhost and RFC1918 LAN origins (`localhost`, `127.0.0.1`, `192.168.*.*`, `10.*.*.*`, `172.16-31.*.*`).
  - Uses `window.postMessage` with namespace `media-remote:ext` (`ping`/`pong`, `get-state`, `command`, `media-state`).

### 4. Webapp (`webapp/`)
- Single responsive dark-mode UI (`index.html`, `styles.css`, modular JS in `webapp/js/`), PWA manifest (`manifest.webmanifest`) + inline SVG icon.
- **Hybrid Transport (`webapp/js/transport.js`):**
  - Maintains WebSocket connection to `/ws` with automatic exponential-backoff reconnect for remotes.
  - Attempts automatic WebRTC `RTCPeerConnection` + `RTCDataChannel("media-remote")` upgrade between Host and each Remote once joined (empty/local ICE config for LAN P2P).
  - Transparently sends media commands and state over the open DataChannel when ready (`mode: "p2p"`), falling back immediately to WebSocket relay (`mode: "relay"`) if WebRTC is unavailable, fails, or closes.
- **Host Mode (`webapp/js/host-controller.js`):**
  - Bridges `window.postMessage` extension client ↔ Hybrid Transport.
  - Double-enforces opt-in gating: never forwards commands to the extension when `enabled === false`.
  - Displays Extension status (with "How to load unpacked extension" collapsible guide), YouTube Music tab status, **Enable Remote Control** switch, QR code (using `suggestedOrigin` from `/api/network-info`), copyable LAN URL, 6-char room code, mini Now Playing preview, and Connected Remotes list with per-remote Disconnect.
- **Remote Mode (`webapp/js/remote-controller.js`):**
  - Auto-joins when opened with `?room=XXXXXX`, or shows a 6-character code input form.
  - Shows transport badge (`Wi-Fi P2P` / `Wi-Fi Relay`), album art, title, artist, disabled banner when Host has remote control OFF or disconnects, scrubbable timeline with smooth local tick while playing, Previous / Play-Pause / Next buttons, Volume slider, and Mute button.

## Left to the Builder
- Visual polish (color tokens, typography, animations, responsive breakpoints for 360px mobile through 1440px desktop).
- Exact DOM selectors resilience helpers for YouTube Music player bar (multiple fallback selectors for title/artist/artwork/buttons).
- README with step-by-step instructions for loading the unpacked extension on Chromebook/Chrome/Edge/Firefox and starting the LAN server.
