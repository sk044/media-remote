# Media Remote Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a same-Wi-Fi media remote consisting of a local Node.js HTTP/WebSocket server, a responsive PWA-ready webapp (Host Mode + Remote Mode with WebRTC LAN P2P upgrade and WebSocket fallback), and a cross-browser Manifest V3 extension controlling YouTube Music (`music.youtube.com`) via a pluggable site-adapter architecture.

**Architecture:** A single Node.js server serves the zero-build ES-module webapp, generates offline SVG QR codes, and hosts WebSocket pairing rooms with WebRTC signaling relay. On the playback desktop, a tiny Manifest V3 extension bridges the `music.youtube.com` tab to the open Host webapp tab over `window.postMessage`, enforcing opt-in control only while the Host toggle is ON. On the phone, the pure webapp joins via QR URL (`?room=XXXXXX`), upgrades to a direct LAN WebRTC DataChannel when available, and falls back transparently to WebSocket relay.

**Tech Stack:** Node.js >= 20 (ESM, `node:test`, `node:assert/strict`), `ws`, `qrcode`, vanilla ES Modules + CSS, WebRTC `RTCPeerConnection` / `RTCDataChannel`, Manifest V3 WebExtensions (Chromium + Firefox).

**Spec:** [2026-12-28-media-remote-design.md](../specs/2026-12-28-media-remote-design.md)

## Global Constraints

- Runtime is Node.js >= 20 using ES modules (`"type": "module"`).
- Production dependencies limited to `ws` and `qrcode`; zero external CDN URLs anywhere in `webapp/` or `extension/`.
- Server binds to `process.env.HOST || "127.0.0.1"` and `Number(process.env.PORT || 3000)` — never hardcode `127.0.0.1` without env override.
- When bound to `0.0.0.0`, startup logs print loopback URL, detected LAN IPv4 URL(s), and a brief notice that LAN access has no account authentication beyond the room code.
- Room codes are 6 uppercase characters drawn exclusively from `ABCDEFGHJKLMNPQRSTUVWXYZ23456789` (excluding `0, O, 1, I, L`).
- Host remote-control state defaults to `enabled: false`; commands must be rejected at both server and host controller when `enabled === false`.
- Use Node's built-in test runner (`node --test`) for all unit and integration tests; final verification must include headless Chrome UI verification on desktop and mobile viewports.

## Review Focus

1. **Commands sent while Host toggle is OFF:** Server and HostController reject with `REMOTE_DISABLED` and never invoke the extension bridge (pinned in Task 2 & Task 7).
2. **Out-of-bounds, NaN, or malformed seek/volume/command payloads:** Protocol validator rejects invalid commands with `INVALID_COMMAND` and clamps/validates bounds; adapter also clamps `seek` to `0..duration` and `setVolume` to `0..1` without throwing (pinned in Task 1 & Task 4).
3. **Host closes tab or disconnects mid-session:** `RoomManager` removes the room and sends `host:disconnected` to all connected remotes so the Remote UI disables controls cleanly (pinned in Task 2 & Task 7).
4. **Multiple YouTube Music tabs open (one playing, one paused) or zero media tabs open:** Extension tab selector prefers the actively playing tab over paused tabs, and returns `{ available: false, reason: "NO_MEDIA_TAB" }` when none are open (pinned in Task 4).
5. **WebRTC P2P unavailable or ICE fails (e.g., firewall blocking UDP):** `HybridTransport` stays connected in `mode: "relay"` over WebSocket without dropping queued/sent commands or throwing uncaught errors (pinned in Task 6).

---

## File Structure

- `package.json`, `.gitignore` — ESM project manifest, scripts (`start`, `start:lan`, `test`), dependencies (`ws`, `qrcode`).
- `shared/protocol.js` — Shared constants, room code generator/validator, command validator, media state normalizer, and message constructors.
- `server/room-manager.js` — In-memory room lifecycle, host/remote state, opt-in gating, command routing, and WebRTC signaling relay.
- `server/network.js` — LAN IPv4 discovery and suggested pairing origin builder.
- `server/app.js` — HTTP routes (`/api/health`, `/api/network-info`, `/api/qr`, static `webapp/` & `/shared/protocol.js`) + `ws` server attachment at `/ws`.
- `server/index.js` — CLI entrypoint reading `HOST` / `PORT` and printing loopback + LAN URLs.
- `extension/manifest.json`, `extension/manifest.firefox.json` — Manifest V3 manifests for Chromium browsers and Firefox.
- `extension/adapters/base.js` — Pluggable site adapter base contract and registry helper.
- `extension/adapters/youtube-music.js` — YouTube Music DOM/`<video>` state reader, command executor, and event subscriber.
- `extension/tab-selector.js` — Pure tab-ranking helper selecting the best active media tab.
- `extension/background.js` — Extension service worker routing between Host webapp ports and media content scripts.
- `extension/content-ytm.js` — Content script loaded on `https://music.youtube.com/*` wiring `YouTubeMusicAdapter` to runtime messaging.
- `extension/content-webapp.js` — Content script loaded on localhost/LAN webapp origins bridging `window.postMessage` (`media-remote:ext`) to the background port.
- `extension/icons/icon.svg` — Extension icon asset.
- `webapp/index.html`, `webapp/styles.css`, `webapp/manifest.webmanifest`, `webapp/icons/icon.svg` — Responsive dark-glass PWA shell for Desktop Host Mode and Phone Remote Mode.
- `webapp/js/extension-bridge.js` — Webapp-side `window.postMessage` client for talking to the extension.
- `webapp/js/transport.js` — `HybridTransport` combining WebSocket signaling/relay with automatic WebRTC DataChannel LAN P2P upgrade and fallback.
- `webapp/js/host-controller.js` — Host Mode state machine, opt-in gate, QR/pairing controller, and remote roster logic.
- `webapp/js/remote-controller.js` — Remote Mode state machine, optimistic playback timer, seek/volume controls, and reconnect state.
- `webapp/js/app.js` — DOM wiring connecting `index.html` views to `HostController` and `RemoteController`.
- `README.md` — Setup, LAN startup, Chromebook/Chrome/Edge/Firefox unpacked extension install guide, and troubleshooting.
- `tests/*.test.js` — Unit, integration, and headless browser E2E verification tests.

---

### Task 1: Project Scaffolding & Shared Protocol

**Files:**
- Create: `package.json`
- Create: `.gitignore`
- Create: `shared/protocol.js`
- Test: `tests/protocol.test.js`

**Interfaces:**
- Consumes: none
- Produces (`shared/protocol.js`):
  - `ROOM_CODE_ALPHABET: string` (`"ABCDEFGHJKLMNPQRSTUVWXYZ23456789"`)
  - `ROOM_CODE_LENGTH: number` (`6`)
  - `COMMANDS: readonly string[]` (`["play","pause","togglePlay","next","previous","seek","setVolume","toggleMute"]`)
  - `ERROR_CODES: Readonly<Record<string, string>>` (`INVALID_MESSAGE`, `ROOM_NOT_FOUND`, `REMOTE_DISABLED`, `INVALID_COMMAND`, `NOT_AUTHORIZED`, `HOST_DISCONNECTED`)
  - `MSG_TYPES: Readonly<Record<string, string>>` (all message type string constants from spec)
  - `generateRoomCode(randomBytesFn?: (n: number) => Uint8Array): string`
  - `normalizeRoomCode(input: unknown): string | null`
  - `validateCommand(payload: unknown): { ok: true, command: { action: string, value?: number } } | { ok: false, code: string, message: string }`
  - `createEmptyMediaState(reason?: string | null): MediaState`
  - `normalizeMediaState(raw: unknown): MediaState`
  - `parseMessage(raw: string): { ok: true, data: Record<string, unknown> } | { ok: false, code: string, message: string }`

- [ ] **Step 1: Scaffold `package.json`, `.gitignore`, and install `ws` + `qrcode`**

Create `package.json` with `"type": "module"`, `"engines": { "node": ">=20" }`, scripts `"start": "node server/index.js"`, `"start:lan": "HOST=0.0.0.0 node server/index.js"`, `"test": "node --test tests/*.test.js"`, and install `ws` and `qrcode`. Create `.gitignore` ignoring `node_modules/`, `.DS_Store`, `*.log`.

Run: `npm install ws qrcode`
Expected: `ws` and `qrcode` installed into `node_modules/` and recorded in `package.json`.

- [ ] **Step 2: Write the failing test in `tests/protocol.test.js`**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ROOM_CODE_ALPHABET,
  ERROR_CODES,
  generateRoomCode,
  normalizeRoomCode,
  validateCommand,
  normalizeMediaState,
  createEmptyMediaState,
  parseMessage,
} from '../shared/protocol.js';

test('generateRoomCode returns 6 unambiguous characters', () => {
  const code = generateRoomCode();
  assert.equal(code.length, 6);
  for (const ch of code) {
    assert.ok(ROOM_CODE_ALPHABET.includes(ch), `unexpected char ${ch}`);
  }
});

test('normalizeRoomCode trims, uppercases, and rejects invalid characters', () => {
  assert.equal(normalizeRoomCode(' ab23cd '), 'AB23CD');
  assert.equal(normalizeRoomCode('AB01OL'), null);
  assert.equal(normalizeRoomCode('SHORT'), null);
  assert.equal(normalizeRoomCode(123456), null);
});

test('validateCommand accepts valid actions and clamps/rejects invalid payloads', () => {
  assert.deepEqual(validateCommand({ action: 'play' }), { ok: true, command: { action: 'play' } });
  assert.deepEqual(validateCommand({ action: 'seek', value: 42.5 }), { ok: true, command: { action: 'seek', value: 42.5 } });
  assert.deepEqual(validateCommand({ action: 'setVolume', value: 1.5 }), { ok: true, command: { action: 'setVolume', value: 1 } });
  assert.deepEqual(validateCommand({ action: 'setVolume', value: -0.4 }), { ok: true, command: { action: 'setVolume', value: 0 } });

  const badSeekNeg = validateCommand({ action: 'seek', value: -5 });
  assert.equal(badSeekNeg.ok, false);
  assert.equal(badSeekNeg.code, ERROR_CODES.INVALID_COMMAND);

  const badSeekNaN = validateCommand({ action: 'seek', value: Number.NaN });
  assert.equal(badSeekNaN.ok, false);
  assert.equal(badSeekNaN.code, ERROR_CODES.INVALID_COMMAND);

  const badVol = validateCommand({ action: 'setVolume', value: 'loud' });
  assert.equal(badVol.ok, false);
  assert.equal(badVol.code, ERROR_CODES.INVALID_COMMAND);

  const badAction = validateCommand({ action: 'deleteEverything' });
  assert.equal(badAction.ok, false);
  assert.equal(badAction.code, ERROR_CODES.INVALID_COMMAND);
});

test('normalizeMediaState sanitizes missing and out-of-range fields', () => {
  const state = normalizeMediaState({
    available: true,
    adapter: 'youtube-music',
    title: 'Song',
    artist: 'Artist',
    currentTime: -10,
    duration: Number.NaN,
    volume: 3,
    isPlaying: 1,
    muted: 0,
  });
  assert.equal(state.available, true);
  assert.equal(state.currentTime, 0);
  assert.equal(state.duration, 0);
  assert.equal(state.volume, 1);
  assert.equal(state.isPlaying, true);
  assert.equal(state.muted, false);
  assert.equal(createEmptyMediaState('NO_MEDIA_TAB').reason, 'NO_MEDIA_TAB');
});

test('parseMessage rejects malformed JSON and non-object payloads', () => {
  assert.equal(parseMessage('{bad').ok, false);
  assert.equal(parseMessage('[]').ok, false);
  assert.equal(parseMessage('{"type":"ping"}').ok, true);
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `node --test tests/protocol.test.js`
Expected: FAIL with module not found for `../shared/protocol.js`.

- [ ] **Step 4: Implement `shared/protocol.js`**

Export all constants and functions listed in the Interfaces block. Use `globalThis.crypto.getRandomValues` as the default byte source so `shared/protocol.js` runs cleanly in both Node.js >= 20 and browsers with zero Node-only imports. Clamp `setVolume` into `[0, 1]`, reject non-finite or `< 0` `seek` values, and reject unknown actions with `ERROR_CODES.INVALID_COMMAND`.

- [ ] **Step 5: Run test to verify it passes**

Run: `node --test tests/protocol.test.js`
Expected: PASS (5 tests passing).

- [ ] **Step 6: Commit**

```bash
git add package.json package-lock.json .gitignore shared/protocol.js tests/protocol.test.js
git commit -m "feat: scaffold project and add shared media-remote protocol"
```

---

### Task 2: Server Room Manager & Opt-In Command Gating

**Files:**
- Create: `server/room-manager.js`
- Test: `tests/room-manager.test.js`

**Interfaces:**
- Consumes (`shared/protocol.js`): `MSG_TYPES`, `ERROR_CODES`, `generateRoomCode`, `normalizeRoomCode`, `validateCommand`, `normalizeMediaState`, `createEmptyMediaState`
- Produces (`server/room-manager.js`):
  - `class RoomManager`:
    - `constructor({ codeGenerator?: () => string, idGenerator?: () => string } = {})`
    - `handleMessage(client: PeerHandle, msg: Record<string, unknown>): void` where `PeerHandle = { send(obj: unknown): void, close?(code?: number, reason?: string): void }`
    - `handleDisconnect(client: PeerHandle): void`
    - `getRoom(code: string): RoomSummary | null`
    - `getRoomCount(): number`

- [ ] **Step 1: Write the failing test in `tests/room-manager.test.js`**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { RoomManager } from '../server/room-manager.js';
import { MSG_TYPES, ERROR_CODES } from '../shared/protocol.js';

function createMockClient() {
  const messages = [];
  return {
    messages,
    closed: false,
    send(payload) { messages.push(payload); },
    close() { this.closed = true; },
  };
}

test('host creates room disabled by default; remote joins and commands are blocked until enabled', () => {
  const rm = new RoomManager({ codeGenerator: () => 'ABC234', idGenerator: () => 'rem-1' });
  const host = createMockClient();
  const remote = createMockClient();

  rm.handleMessage(host, { type: MSG_TYPES.HOST_CREATE });
  assert.equal(host.messages.at(-1).type, MSG_TYPES.ROOM_CREATED);
  assert.equal(host.messages.at(-1).roomCode, 'ABC234');
  assert.equal(host.messages.at(-1).enabled, false);

  rm.handleMessage(remote, { type: MSG_TYPES.REMOTE_JOIN, roomCode: 'abc234', deviceName: 'Pixel' });
  assert.equal(remote.messages.at(-1).type, MSG_TYPES.ROOM_JOINED);
  assert.equal(remote.messages.at(-1).enabled, false);
  assert.equal(host.messages.at(-1).type, MSG_TYPES.HOST_REMOTE_JOINED);
  assert.equal(host.messages.at(-1).remote.id, 'rem-1');

  // Review Focus #1: commands rejected when host toggle is OFF
  rm.handleMessage(remote, { type: MSG_TYPES.REMOTE_COMMAND, command: { action: 'play' } });
  assert.equal(remote.messages.at(-1).type, MSG_TYPES.ERROR);
  assert.equal(remote.messages.at(-1).code, ERROR_CODES.REMOTE_DISABLED);
  assert.equal(host.messages.filter((m) => m.type === MSG_TYPES.HOST_COMMAND).length, 0);

  // Enable remote control -> command forwarded
  rm.handleMessage(host, { type: MSG_TYPES.HOST_SET_ENABLED, enabled: true });
  assert.equal(remote.messages.at(-1).type, MSG_TYPES.REMOTE_ENABLED_CHANGED);
  assert.equal(remote.messages.at(-1).enabled, true);

  rm.handleMessage(remote, { type: MSG_TYPES.REMOTE_COMMAND, command: { action: 'seek', value: 30 } });
  const forwarded = host.messages.at(-1);
  assert.equal(forwarded.type, MSG_TYPES.HOST_COMMAND);
  assert.equal(forwarded.remoteId, 'rem-1');
  assert.deepEqual(forwarded.command, { action: 'seek', value: 30 });
});

test('host can broadcast media state, relay WebRTC signals, and disconnect a remote', () => {
  const rm = new RoomManager({ codeGenerator: () => 'XYZ789', idGenerator: () => 'rem-2' });
  const host = createMockClient();
  const remote = createMockClient();

  rm.handleMessage(host, { type: MSG_TYPES.HOST_CREATE });
  rm.handleMessage(remote, { type: MSG_TYPES.REMOTE_JOIN, roomCode: 'XYZ789', deviceName: 'Phone' });

  rm.handleMessage(host, { type: MSG_TYPES.HOST_MEDIA_STATE, state: { available: true, title: 'Track 1', isPlaying: true } });
  assert.equal(remote.messages.at(-1).type, MSG_TYPES.REMOTE_MEDIA_STATE);
  assert.equal(remote.messages.at(-1).state.title, 'Track 1');

  rm.handleMessage(host, { type: MSG_TYPES.SIGNAL_OFFER, targetId: 'rem-2', sdp: { type: 'offer', sdp: 'v=0' } });
  assert.equal(remote.messages.at(-1).type, MSG_TYPES.SIGNAL_OFFER);
  assert.equal(remote.messages.at(-1).fromId, 'host');

  rm.handleMessage(remote, { type: MSG_TYPES.SIGNAL_ANSWER, sdp: { type: 'answer', sdp: 'v=0' } });
  assert.equal(host.messages.at(-1).type, MSG_TYPES.SIGNAL_ANSWER);
  assert.equal(host.messages.at(-1).fromId, 'rem-2');

  rm.handleMessage(host, { type: MSG_TYPES.HOST_DISCONNECT_REMOTE, remoteId: 'rem-2' });
  assert.equal(remote.messages.at(-1).type, MSG_TYPES.REMOTE_DISCONNECTED);
  assert.equal(rm.getRoom('XYZ789').remotes.length, 0);
});

test('host disconnect notifies all remotes and cleans up room (Review Focus #3)', () => {
  const rm = new RoomManager({ codeGenerator: () => 'DEF456', idGenerator: () => 'rem-3' });
  const host = createMockClient();
  const remote = createMockClient();

  rm.handleMessage(host, { type: MSG_TYPES.HOST_CREATE });
  rm.handleMessage(remote, { type: MSG_TYPES.REMOTE_JOIN, roomCode: 'DEF456' });

  rm.handleDisconnect(host);
  assert.equal(remote.messages.at(-1).type, MSG_TYPES.HOST_DISCONNECTED);
  assert.equal(rm.getRoom('DEF456'), null);
  assert.equal(rm.getRoomCount(), 0);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/room-manager.test.js`
Expected: FAIL with module not found for `../server/room-manager.js`.

- [ ] **Step 3: Implement `server/room-manager.js`**

Implement `RoomManager` using two `Map`s (`rooms` keyed by room code, `clientMeta` keyed by `client` reference storing `{ role, roomCode, remoteId }`). Enforce:
- Unique room code generation retrying on collision.
- `host:set-enabled`, `host:media-state`, `host:disconnect-remote` require `role === "host"`.
- `remote:command` requires `role === "remote"`, checks `room.enabled === true` (else returns `REMOTE_DISABLED`), validates via `validateCommand` (else returns `INVALID_COMMAND`), then forwards `{ type: MSG_TYPES.HOST_COMMAND, remoteId, command }` to `room.host`.
- `signal:offer`, `signal:answer`, `signal:ice` route between `host` (specifying `targetId`) and `remote` (implicitly targeting `host` with `fromId: meta.remoteId`).
- `handleDisconnect` cleans up either a remote (notifying host with `HOST_REMOTE_LEFT`) or the host (notifying every remote with `HOST_DISCONNECTED` and deleting the room).

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/room-manager.test.js`
Expected: PASS (3 tests passing).

- [ ] **Step 5: Commit**

```bash
git add server/room-manager.js tests/room-manager.test.js
git commit -m "feat: add RoomManager with opt-in command gating and WebRTC signaling"
```

---

### Task 3: HTTP + WebSocket Server, LAN Discovery & QR Endpoint

**Files:**
- Create: `server/network.js`
- Create: `server/app.js`
- Create: `server/index.js`
- Test: `tests/server.test.js`

**Interfaces:**
- Consumes: `server/room-manager.js` (`RoomManager`), `shared/protocol.js` (`MSG_TYPES`, `ERROR_CODES`, `parseMessage`)
- Produces:
  - `server/network.js`:
    - `getLanIps(interfaces?: ReturnType<typeof os.networkInterfaces>): string[]` (returns sorted non-internal IPv4 addresses, preferring `192.168.*`, `10.*`, `172.16-31.*` over virtual bridge interfaces like `172.17.*`)
    - `buildSuggestedOrigin({ host, port, lanIps }): string`
  - `server/app.js`:
    - `createMediaRemoteServer({ host?: string, port?: number, webappDir?: string, sharedDir?: string, networkInterfacesFn?: Function } = {}): { server: http.Server, wss: WebSocketServer, roomManager: RoomManager, start(): Promise<{ port: number, host: string, lanIps: string[], suggestedOrigin: string }>, stop(): Promise<void> }`
  - `server/index.js`: Executable entry reading `process.env.HOST || "127.0.0.1"` and `Number(process.env.PORT || 3000)`.

- [ ] **Step 1: Write the failing test in `tests/server.test.js`**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getLanIps, buildSuggestedOrigin } from '../server/network.js';
import { createMediaRemoteServer } from '../server/app.js';
import { MSG_TYPES } from '../shared/protocol.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

test('getLanIps filters loopback and ranks standard home LAN subnets before docker bridge', () => {
  const ips = getLanIps({
    lo: [{ family: 'IPv4', internal: true, address: '127.0.0.1' }],
    docker0: [{ family: 'IPv4', internal: false, address: '172.17.0.1' }],
    wlan0: [{ family: 'IPv4', internal: false, address: '192.168.1.42' }],
  });
  assert.deepEqual(ips, ['192.168.1.42', '172.17.0.1']);
  assert.equal(buildSuggestedOrigin({ host: '0.0.0.0', port: 3000, lanIps: ips }), 'http://192.168.1.42:3000');
});

test('HTTP endpoints (/api/health, /api/network-info, /api/qr, /shared/protocol.js) and WS pairing work end-to-end', async () => {
  const app = createMediaRemoteServer({ host: '127.0.0.1', port: 0, sharedDir: path.join(rootDir, 'shared') });
  const info = await app.start();
  const baseUrl = `http://127.0.0.1:${info.port}`;

  try {
    const health = await fetch(`${baseUrl}/api/health`).then((r) => r.json());
    assert.deepEqual(health, { ok: true });

    const net = await fetch(`${baseUrl}/api/network-info`).then((r) => r.json());
    assert.equal(net.port, info.port);
    assert.equal(typeof net.suggestedOrigin, 'string');

    const qrRes = await fetch(`${baseUrl}/api/qr?text=${encodeURIComponent(`${baseUrl}/?room=ABC234`)}`);
    assert.equal(qrRes.status, 200);
    assert.match(qrRes.headers.get('content-type') || '', /image\/svg\+xml/);
    const svg = await qrRes.text();
    assert.ok(svg.includes('<svg'));

    const badQr = await fetch(`${baseUrl}/api/qr`);
    assert.equal(badQr.status, 400);

    const traversal = await fetch(`${baseUrl}/../package.json`);
    assert.equal(traversal.status, 404);

    const protoRes = await fetch(`${baseUrl}/shared/protocol.js`);
    assert.equal(protoRes.status, 200);
    assert.match(protoRes.headers.get('content-type') || '', /javascript/);

    // Live WebSocket host <-> remote pairing
    const wsUrl = `ws://127.0.0.1:${info.port}/ws`;
    const hostWs = new WebSocket(wsUrl);
    const remoteWs = new WebSocket(wsUrl);
    const nextMsg = (ws) => new Promise((resolve) => ws.addEventListener('message', (e) => resolve(JSON.parse(e.data)), { once: true }));
    await Promise.all([
      new Promise((r) => hostWs.addEventListener('open', r, { once: true })),
      new Promise((r) => remoteWs.addEventListener('open', r, { once: true })),
    ]);

    const createdP = nextMsg(hostWs);
    hostWs.send(JSON.stringify({ type: MSG_TYPES.HOST_CREATE }));
    const created = await createdP;
    assert.equal(created.type, MSG_TYPES.ROOM_CREATED);

    const joinedP = nextMsg(remoteWs);
    remoteWs.send(JSON.stringify({ type: MSG_TYPES.REMOTE_JOIN, roomCode: created.roomCode, deviceName: 'Test Phone' }));
    const joined = await joinedP;
    assert.equal(joined.type, MSG_TYPES.ROOM_JOINED);

    hostWs.close();
    remoteWs.close();
  } finally {
    await app.stop();
  }
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/server.test.js`
Expected: FAIL with module not found for `../server/network.js`.

- [ ] **Step 3: Implement `server/network.js`, `server/app.js`, and `server/index.js`**

- `server/network.js`: inspect `os.networkInterfaces()`, extract non-internal `IPv4` addresses, deprioritize `docker*`/`veth*`/`br-*`/`172.17.*`, and compute `suggestedOrigin`.
- `server/app.js`: HTTP router handling `/api/health`, `/api/network-info`, `/api/qr` (via `QRCode.toString(text, { type: 'svg', margin: 1 })`, returning `400` if missing or length > 512), `/shared/protocol.js`, and static files under `webappDir` using `path.resolve` containment checks to prevent traversal. Attach `WebSocketServer({ server, path: '/ws' })` wiring incoming parsed messages to `roomManager.handleMessage` and `close` to `roomManager.handleDisconnect`. Send `INVALID_MESSAGE` on bad JSON.
- `server/index.js`: Start server using `HOST = process.env.HOST || '127.0.0.1'` and `PORT = Number(process.env.PORT || 3000)`. Print loopback URL, LAN URLs when bound to `0.0.0.0`, and the no-auth LAN notice. Handle `SIGINT`/`SIGTERM` cleanly.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/server.test.js`
Expected: PASS (2 tests passing).

- [ ] **Step 5: Commit**

```bash
git add server/network.js server/app.js server/index.js tests/server.test.js
git commit -m "feat: add HTTP/WS LAN server, network discovery, and SVG QR endpoint"
```

---

### Task 4: Extension Pluggable Site Adapter, YouTube Music Adapter & Tab Selector

**Files:**
- Create: `extension/adapters/base.js`
- Create: `extension/adapters/youtube-music.js`
- Create: `extension/tab-selector.js`
- Test: `tests/extension-adapters.test.js`

**Interfaces:**
- Consumes: none (extension scripts are self-contained without requiring Node/server imports so they load directly in any browser)
- Produces:
  - `extension/adapters/base.js`:
    - `createAdapterRegistry(adapters: SiteAdapter[]): { findForUrl(url: string): SiteAdapter | null }`
    - `createUnavailableState(reason?: string): MediaState`
  - `extension/adapters/youtube-music.js`:
    - `createYouTubeMusicAdapter({ doc?: Document, nav?: Navigator } = {}): SiteAdapter` where `SiteAdapter` has `{ id: "youtube-music", matches(url: string): boolean, getState(): MediaState, execute(command: { action: string, value?: number }): Promise<{ ok: boolean, state: MediaState, error?: string }>, subscribe(onChange: (state: MediaState) => void): () => void }`
  - `extension/tab-selector.js`:
    - `selectBestMediaTab(tabs: Array<{ tabId: number, state: MediaState, lastSeenAt: number }>): { tabId: number, state: MediaState } | null`

- [ ] **Step 1: Write the failing test in `tests/extension-adapters.test.js`**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAdapterRegistry } from '../extension/adapters/base.js';
import { createYouTubeMusicAdapter } from '../extension/adapters/youtube-music.js';
import { selectBestMediaTab } from '../extension/tab-selector.js';

function createMockYtmDom() {
  const listeners = new Map();
  let nextClicks = 0;
  let prevClicks = 0;
  const video = {
    paused: true,
    currentTime: 15,
    duration: 200,
    volume: 0.7,
    muted: false,
    play() { this.paused = false; return Promise.resolve(); },
    pause() { this.paused = true; },
    addEventListener(evt, fn) { listeners.set(evt, fn); },
    removeEventListener(evt) { listeners.delete(evt); },
  };
  const nextBtn = { click() { nextClicks += 1; } };
  const prevBtn = { click() { prevClicks += 1; } };
  const doc = {
    querySelector(sel) {
      if (sel === 'video') return video;
      if (sel.includes('next-button')) return nextBtn;
      if (sel.includes('previous-button')) return prevBtn;
      if (sel.includes('title.ytmusic-player-bar')) return { textContent: ' Midnight City ' };
      if (sel.includes('byline.ytmusic-player-bar')) return { textContent: ' M83 • Hurry Up ' };
      if (sel.includes('image.ytmusic-player-bar')) return { src: 'https://lh3.googleusercontent.com/art' };
      return null;
    },
  };
  return { doc, video, getClicks: () => ({ nextClicks, prevClicks }), trigger: (evt) => listeners.get(evt)?.() };
}

test('YouTubeMusicAdapter matches music.youtube.com, reads state, and clamps seek/volume (Review Focus #2)', async () => {
  const { doc, video, getClicks } = createMockYtmDom();
  const adapter = createYouTubeMusicAdapter({ doc, nav: {} });
  const registry = createAdapterRegistry([adapter]);

  assert.equal(registry.findForUrl('https://music.youtube.com/watch?v=abc')?.id, 'youtube-music');
  assert.equal(registry.findForUrl('https://example.com'), null);

  const initial = adapter.getState();
  assert.equal(initial.available, true);
  assert.equal(initial.title, 'Midnight City');
  assert.equal(initial.artist, 'M83 • Hurry Up');
  assert.equal(initial.isPlaying, false);

  await adapter.execute({ action: 'play' });
  assert.equal(video.paused, false);

  await adapter.execute({ action: 'seek', value: 9999 });
  assert.equal(video.currentTime, 200);

  await adapter.execute({ action: 'seek', value: -50 });
  assert.equal(video.currentTime, 0);

  await adapter.execute({ action: 'setVolume', value: 2.5 });
  assert.equal(video.volume, 1);

  await adapter.execute({ action: 'toggleMute' });
  assert.equal(video.muted, true);

  await adapter.execute({ action: 'next' });
  await adapter.execute({ action: 'previous' });
  assert.deepEqual(getClicks(), { nextClicks: 1, prevClicks: 1 });
});

test('selectBestMediaTab prefers actively playing tab over newer paused tab (Review Focus #4)', () => {
  assert.equal(selectBestMediaTab([]), null);

  const chosen = selectBestMediaTab([
    { tabId: 10, state: { available: true, isPlaying: false, title: 'Paused' }, lastSeenAt: 5000 },
    { tabId: 20, state: { available: true, isPlaying: true, title: 'Playing' }, lastSeenAt: 1000 },
  ]);
  assert.equal(chosen.tabId, 20);
  assert.equal(chosen.state.title, 'Playing');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/extension-adapters.test.js`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `extension/adapters/base.js`, `extension/adapters/youtube-music.js`, and `extension/tab-selector.js`**

- `extension/adapters/base.js`: export `createAdapterRegistry` and `createUnavailableState`.
- `extension/adapters/youtube-music.js`: read `<video>` element + YouTube Music player bar selectors (with fallback to `nav.mediaSession?.metadata`), clamp `seek` to `[0, video.duration || 0]` and `setVolume` to `[0, 1]` (unmuting when volume > 0), and subscribe via `<video>` events + `MutationObserver` (if available in environment) with ~500ms `timeupdate` throttling.
- `extension/tab-selector.js`: filter to `state?.available === true`, sort by `state.isPlaying` descending then `lastSeenAt` descending, return first or `null`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/extension-adapters.test.js`
Expected: PASS (2 tests passing).

- [ ] **Step 5: Commit**

```bash
git add extension/adapters/base.js extension/adapters/youtube-music.js extension/tab-selector.js tests/extension-adapters.test.js
git commit -m "feat: add pluggable extension site adapter, YouTube Music adapter, and tab selector"
```

---

### Task 5: Manifest V3 Extension Wiring (Chromium + Firefox)

**Files:**
- Create: `extension/manifest.json`
- Create: `extension/manifest.firefox.json`
- Create: `extension/background.js`
- Create: `extension/content-ytm.js`
- Create: `extension/content-webapp.js`
- Create: `extension/icons/icon.svg`
- Test: `tests/extension-manifest.test.js`

**Interfaces:**
- Consumes: `extension/adapters/youtube-music.js`, `extension/tab-selector.js`
- Produces:
  - Extension bridge protocol over `window.postMessage` (namespace `"media-remote:ext"`):
    - Webapp -> Extension: `{ ns: "media-remote:ext", direction: "to-ext", type: "ping" | "get-state" | "command", requestId?: string, command?: Command }`
    - Extension -> Webapp: `{ ns: "media-remote:ext", direction: "from-ext", type: "pong" | "media-state" | "command-result", requestId?: string, state?: MediaState, ok?: boolean, error?: string, version: "1.0.0" }`
  - `extension/background.js`: exports `createBackgroundRouter(api)` (pure testable factory) and auto-attaches when `globalThis.chrome?.runtime` is present.

- [ ] **Step 1: Write the failing test in `tests/extension-manifest.test.js`**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBackgroundRouter } from '../extension/background.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('Chromium and Firefox MV3 manifests are valid and reference existing scripts', () => {
  for (const file of ['extension/manifest.json', 'extension/manifest.firefox.json']) {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
    assert.equal(manifest.manifest_version, 3);
    assert.ok(Array.isArray(manifest.content_scripts) && manifest.content_scripts.length >= 2);
    for (const cs of manifest.content_scripts) {
      for (const jsPath of cs.js) {
        assert.ok(fs.existsSync(path.join(root, 'extension', jsPath)), `${file} missing ${jsPath}`);
      }
    }
  }
});

test('background router forwards media state to host ports and routes commands to best tab', async () => {
  const sentToTabs = [];
  const hostMessages = [];
  const router = createBackgroundRouter({
    sendMessageToTab: async (tabId, msg) => {
      sentToTabs.push({ tabId, msg });
      return { ok: true, state: { available: true, isPlaying: true, title: 'Playing Song' } };
    },
  });

  const hostPort = { postMessage: (m) => hostMessages.push(m) };
  router.registerHostPort(hostPort);
  assert.equal(hostMessages.at(-1).state.available, false);
  assert.equal(hostMessages.at(-1).state.reason, 'NO_MEDIA_TAB');

  router.updateMediaTab(42, { available: true, isPlaying: true, title: 'Playing Song' });
  assert.equal(hostMessages.at(-1).state.title, 'Playing Song');

  const result = await router.handleHostCommand({ action: 'pause' });
  assert.equal(result.ok, true);
  assert.equal(sentToTabs[0].tabId, 42);
  assert.deepEqual(sentToTabs[0].msg.command, { action: 'pause' });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/extension-manifest.test.js`
Expected: FAIL with missing manifest/background files.

- [ ] **Step 3: Implement extension manifests, `background.js`, `content-ytm.js`, `content-webapp.js`, and `icons/icon.svg`**

- `extension/manifest.json` (MV3 with `background: { service_worker: "background.js", type: "module" }`, content scripts for `https://music.youtube.com/*` and localhost/LAN webapp URLs, `permissions: ["tabs"]`, `host_permissions: ["https://music.youtube.com/*"]`). Note: content scripts in MV3 run classic scripts unless dynamically importing via `chrome.runtime.getURL(...)`; expose `web_accessible_resources` for `adapters/*.js` so `content-ytm.js` cleanly imports `adapters/youtube-music.js`, OR keep `content-ytm.js` importing via `chrome.runtime.getURL('adapters/youtube-music.js')`.
- `extension/manifest.firefox.json`: same MV3 structure using `background: { scripts: ["background.js"], type: "module" }` + `browser_specific_settings.gecko`.
- `extension/background.js`: export `createBackgroundRouter` using `selectBestMediaTab`, track connected host ports and open media tabs (clean up on `tabs.onRemoved`), query existing `https://music.youtube.com/*` tabs on host connect so already-open tabs work immediately.
- `extension/content-ytm.js`: instantiate `YouTubeMusicAdapter`, push state updates to background, and handle incoming `{ type: "execute-command", command }` runtime messages.
- `extension/content-webapp.js`: connect a `chrome.runtime.connect({ name: "media-remote-host" })` port, forward `window.postMessage` (`ns: "media-remote:ext"`, `direction: "to-ext"`) requests (`ping`, `get-state`, `command`) to background and relay `media-state` / `command-result` back with `direction: "from-ext"`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/extension-manifest.test.js`
Expected: PASS (2 tests passing).

- [ ] **Step 5: Commit**

```bash
git add extension/ tests/extension-manifest.test.js
git commit -m "feat: add Manifest V3 extension bridge for Chromium and Firefox"
```

---

### Task 6: Webapp Hybrid Transport (WebRTC P2P + WebSocket Fallback) & Extension Bridge Client

**Files:**
- Create: `webapp/js/transport.js`
- Create: `webapp/js/extension-bridge.js`
- Test: `tests/transport.test.js`

**Interfaces:**
- Consumes: `shared/protocol.js` (`MSG_TYPES`)
- Produces:
  - `webapp/js/transport.js`:
    - `class HybridTransport`:
      - `constructor({ wsUrl, role, WebSocketImpl?, RTCPeerConnectionImpl?, onMessage?, onTransportMode?, onConnectionChange? })`
      - `connect(): void`
      - `disconnect(): void`
      - `sendControl(msg: Record<string, unknown>, targetPeerId?: string): "p2p" | "relay" | "dropped"` (uses open DataChannel for that peer when ready, else WebSocket relay)
      - `sendSignal(msg: Record<string, unknown>): void`
      - `initiatePeer(peerId: string): Promise<void>` (called by Host when a Remote joins)
      - `handleSignalMessage(msg: Record<string, unknown>): Promise<void>`
      - `closePeer(peerId: string): void`
      - `getPeerMode(peerId?: string): "p2p" | "relay"`
  - `webapp/js/extension-bridge.js`:
    - `class ExtensionBridge`:
      - `constructor({ win?: Window, onStatusChange?, onMediaState? })`
      - `start(): void`
      - `stop(): void`
      - `sendCommand(command: { action: string, value?: number }): Promise<{ ok: boolean, error?: string }>`
      - `isConnected(): boolean`

- [ ] **Step 1: Write the failing test in `tests/transport.test.js`**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { HybridTransport } from '../webapp/js/transport.js';
import { ExtensionBridge } from '../webapp/js/extension-bridge.js';
import { MSG_TYPES } from '../shared/protocol.js';

function createFakeWsFactory() {
  const instances = [];
  class FakeWS {
    constructor(url) {
      this.url = url;
      this.readyState = 1;
      this.sent = [];
      this._listeners = new Map();
      instances.push(this);
      queueMicrotask(() => this._emit('open', {}));
    }
    addEventListener(type, fn) {
      const arr = this._listeners.get(type) || [];
      arr.push(fn);
      this._listeners.set(type, arr);
    }
    send(data) { this.sent.push(JSON.parse(data)); }
    close() { this.readyState = 3; this._emit('close', {}); }
    _emit(type, ev) { (this._listeners.get(type) || []).forEach((fn) => fn(ev)); }
  }
  FakeWS.OPEN = 1;
  return { FakeWS, instances };
}

test('HybridTransport falls back to WebSocket relay when RTCPeerConnection is unavailable or throws (Review Focus #5)', async () => {
  const { FakeWS, instances } = createFakeWsFactory();
  const modes = [];
  const transport = new HybridTransport({
    wsUrl: 'ws://127.0.0.1:3000/ws',
    role: 'host',
    WebSocketImpl: FakeWS,
    RTCPeerConnectionImpl: class BrokenRTC {
      constructor() { throw new Error('UDP blocked'); }
    },
    onTransportMode: (peerId, mode) => modes.push({ peerId, mode }),
  });

  transport.connect();
  await new Promise((r) => setTimeout(r, 10));
  await transport.initiatePeer('rem-1');

  assert.equal(transport.getPeerMode('rem-1'), 'relay');
  const used = transport.sendControl({ type: MSG_TYPES.HOST_MEDIA_STATE, state: { title: 'Test' } }, 'rem-1');
  assert.equal(used, 'relay');
  assert.equal(instances[0].sent.at(-1).type, MSG_TYPES.HOST_MEDIA_STATE);
});

test('HybridTransport prefers open WebRTC DataChannel when P2P succeeds', async () => {
  const { FakeWS } = createFakeWsFactory();
  const p2pSent = [];
  class MockRTC {
    createDataChannel() {
      return {
        readyState: 'open',
        send: (d) => p2pSent.push(JSON.parse(d)),
        addEventListener() {},
        close() {},
      };
    }
    async createOffer() { return { type: 'offer', sdp: 'v=0' }; }
    async setLocalDescription() {}
    addEventListener() {}
    close() {}
  }
  const transport = new HybridTransport({
    wsUrl: 'ws://127.0.0.1:3000/ws',
    role: 'host',
    WebSocketImpl: FakeWS,
    RTCPeerConnectionImpl: MockRTC,
  });

  transport.connect();
  await new Promise((r) => setTimeout(r, 10));
  await transport.initiatePeer('rem-1');

  const used = transport.sendControl({ type: MSG_TYPES.REMOTE_MEDIA_STATE, state: { title: 'P2P' } }, 'rem-1');
  assert.equal(used, 'p2p');
  assert.equal(p2pSent[0].state.title, 'P2P');
});

test('ExtensionBridge detects pong, receives media-state, and sends commands over postMessage', async () => {
  const listeners = [];
  const posted = [];
  const fakeWin = {
    location: { origin: 'http://127.0.0.1:3000' },
    addEventListener(type, fn) { if (type === 'message') listeners.push(fn); },
    removeEventListener() {},
    postMessage(msg) {
      posted.push(msg);
      if (msg.type === 'ping') {
        listeners.forEach((fn) => fn({ source: fakeWin, data: { ns: 'media-remote:ext', direction: 'from-ext', type: 'pong', version: '1.0.0' } }));
      }
      if (msg.type === 'command') {
        listeners.forEach((fn) => fn({ source: fakeWin, data: { ns: 'media-remote:ext', direction: 'from-ext', type: 'command-result', requestId: msg.requestId, ok: true } }));
      }
    },
  };

  let connected = false;
  const bridge = new ExtensionBridge({ win: fakeWin, onStatusChange: (c) => { connected = c; } });
  bridge.start();
  assert.equal(connected, true);

  const res = await bridge.sendCommand({ action: 'play' });
  assert.equal(res.ok, true);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/transport.test.js`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `webapp/js/transport.js` and `webapp/js/extension-bridge.js`**

- `webapp/js/transport.js`: implement `HybridTransport` with WebSocket connection, exponential backoff reconnect (for remotes when not manually disconnected), per-peer `RTCPeerConnection` (using `{ iceServers: [] }` for pure local LAN P2P!), DataChannel `"media-remote"`, graceful `try/catch` fallback to `"relay"` on any WebRTC failure/ICE disconnect/close, and signaling dispatch for `SIGNAL_OFFER`, `SIGNAL_ANSWER`, `SIGNAL_ICE`.
- `webapp/js/extension-bridge.js`: implement `ExtensionBridge` filtering messages strictly by `event.source === win` and `data?.ns === 'media-remote:ext' && data.direction === 'from-ext'`, periodic ping until connected, and requestId-matched `sendCommand` with timeout.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/transport.test.js`
Expected: PASS (3 tests passing).

- [ ] **Step 5: Commit**

```bash
git add webapp/js/transport.js webapp/js/extension-bridge.js tests/transport.test.js
git commit -m "feat: add HybridTransport (WebRTC LAN P2P + WS fallback) and ExtensionBridge"
```

---

### Task 7: Webapp UI, Host & Remote Controllers, README, and Headless Chrome Verification

**Files:**
- Create: `webapp/index.html`
- Create: `webapp/styles.css`
- Create: `webapp/manifest.webmanifest`
- Create: `webapp/icons/icon.svg`
- Create: `webapp/js/host-controller.js`
- Create: `webapp/js/remote-controller.js`
- Create: `webapp/js/app.js`
- Create: `README.md`
- Test: `tests/controllers.test.js`

**Interfaces:**
- Consumes: `shared/protocol.js`, `webapp/js/transport.js` (`HybridTransport`), `webapp/js/extension-bridge.js` (`ExtensionBridge`)
- Produces:
  - `webapp/js/host-controller.js`: `class HostController` (manages `enabled`, `roomCode`, `remotes`, `mediaState`, `extensionConnected`; double-enforces `if (!this.enabled) return` before forwarding any command to `ExtensionBridge`).
  - `webapp/js/remote-controller.js`: `class RemoteController` (manages `roomCode`, `connected`, `hostEnabled`, `hostDisconnected`, `transportMode`, `mediaState`, local optimistic time progression, `sendCommand(action, value)`).
  - `webapp/index.html` + `webapp/styles.css` + `webapp/js/app.js`: Complete responsive UI (Landing Mode Picker, Host Mode dashboard with QR + pairing code + toggle + extension setup drawer + connected remotes list, Remote Mode player with album art + scrubbable seek bar + Previous/Play-Pause/Next + volume slider + Mute).

- [ ] **Step 1: Write the failing test in `tests/controllers.test.js`**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { HostController } from '../webapp/js/host-controller.js';
import { RemoteController } from '../webapp/js/remote-controller.js';
import { MSG_TYPES } from '../shared/protocol.js';

test('HostController double-enforces opt-in gating even on direct P2P commands (Review Focus #1)', async () => {
  const extCommands = [];
  const transportSent = [];
  const host = new HostController({
    bridge: {
      start() {},
      stop() {},
      isConnected: () => true,
      sendCommand: async (cmd) => { extCommands.push(cmd); return { ok: true }; },
    },
    transport: {
      connect() {},
      disconnect() {},
      sendSignal(m) { transportSent.push(m); },
      sendControl(m) { transportSent.push(m); return 'relay'; },
      initiatePeer: async () => {},
      closePeer() {},
      getPeerMode: () => 'relay',
    },
  });

  // Disabled by default -> incoming command MUST NOT reach extension
  await host.handleIncomingMessage({ type: MSG_TYPES.HOST_COMMAND, remoteId: 'r1', command: { action: 'play' } });
  assert.equal(extCommands.length, 0);

  // Enable -> command reaches extension
  host.setEnabled(true);
  await host.handleIncomingMessage({ type: MSG_TYPES.HOST_COMMAND, remoteId: 'r1', command: { action: 'play' } });
  assert.deepEqual(extCommands, [{ action: 'play' }]);
});

test('RemoteController reflects host disabled and host disconnected states cleanly (Review Focus #3)', () => {
  const sent = [];
  const snapshots = [];
  const remote = new RemoteController({
    transport: {
      connect() {},
      disconnect() {},
      sendSignal(m) { sent.push(m); },
      sendControl(m) { sent.push(m); return 'relay'; },
      getPeerMode: () => 'relay',
    },
    onStateChange: (s) => snapshots.push(structuredClone(s)),
  });

  remote.handleIncomingMessage({
    type: MSG_TYPES.ROOM_JOINED,
    roomCode: 'ABC234',
    enabled: false,
    mediaState: { available: true, title: 'Song A', artist: 'Artist A', currentTime: 10, duration: 120, volume: 0.8, isPlaying: true },
  });
  assert.equal(snapshots.at(-1).hostEnabled, false);
  assert.equal(remote.sendCommand('play'), false);

  remote.handleIncomingMessage({ type: MSG_TYPES.REMOTE_ENABLED_CHANGED, enabled: true });
  assert.equal(remote.sendCommand('play'), true);
  assert.equal(sent.at(-1).type, MSG_TYPES.REMOTE_COMMAND);

  remote.handleIncomingMessage({ type: MSG_TYPES.HOST_DISCONNECTED });
  assert.equal(snapshots.at(-1).hostDisconnected, true);
  assert.equal(remote.sendCommand('pause'), false);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/controllers.test.js`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `HostController`, `RemoteController`, Webapp UI (`index.html`, `styles.css`, `app.js`, `manifest.webmanifest`, `icons/icon.svg`), and `README.md`**

- Implement `webapp/js/host-controller.js` and `webapp/js/remote-controller.js` per the Interfaces block.
- Build `webapp/index.html` and `webapp/styles.css` with a sleek dark-glass aesthetic, high-contrast touch targets (minimum 48px on mobile controls), responsive layout (`360px` phone through `1440px` desktop), smooth album art fallback gradient, scrubbable range sliders for seek and volume, and an inline collapsible "How to install the Desktop Extension (Chrome / Edge / Brave / Firefox)" guide in Host Mode.
- Wire `webapp/js/app.js`: parse `?room=XXXXXX` to jump straight into Remote Mode, fetch `/api/network-info` in Host Mode to render the LAN QR code (`/api/qr?text=...`) and copyable link, wire all DOM controls.
- Write `README.md` covering quick start (`npm install`, `npm run start:lan`), loading unpacked extension on Chromebook/Chrome/Edge/Brave and Firefox, Chromebook Crostini port-forwarding note, and how to add new site adapters.

- [ ] **Step 4: Run full unit & integration test suite**

Run: `npm test`
Expected: ALL tests across `tests/protocol.test.js`, `tests/room-manager.test.js`, `tests/server.test.js`, `tests/extension-adapters.test.js`, `tests/extension-manifest.test.js`, `tests/transport.test.js`, `tests/controllers.test.js` PASS with 0 failures.

- [ ] **Step 5: Real headless Chrome verification on desktop & mobile viewports**

Start the live server (`HOST=0.0.0.0 PORT=3000`), connect headless Google Chrome via CDP (or script) against both Desktop Host Mode (`1280x800`) and Mobile Remote Mode (`390x844`) — verify zero console errors, zero uncaught page errors, zero 404/500 asset responses, QR SVG loads, Host creates room, Remote joins via `?room=<CODE>`, enabling Host allows live command dispatch and media state sync.

- [ ] **Step 6: Commit**

```bash
git add webapp/ README.md tests/controllers.test.js
git commit -m "feat: add responsive Host/Remote webapp UI, controllers, PWA manifest, and README"
```
