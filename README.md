# Media Remote

Control media playing in any desktop browser (**Chromebook, Windows, macOS, Linux — Chrome, Edge, Brave, Firefox**) from your phone (**Android / iOS**) on the same Wi-Fi, with zero phone app install.

Starts with **YouTube Music** (`https://music.youtube.com`) via a pluggable Site Adapter design so other sites can be added cleanly later.

## Features

- **Pure Webapp Remote (Phone):** Responsive dark-glass PWA UI — scan the QR code or enter the 6-character pairing code to control Play/Pause, Next/Previous, Scrubbable Seek, Volume, and Mute.
- **Opt-In Desktop Host Mode:** Remote control starts **OFF** by default and stops immediately when you toggle it OFF or close the Host tab.
- **Cross-Browser Manifest V3 Extension:** Works unpacked (free, no Chrome Developer account needed) across Chrome, Chromebook, Edge, Brave, Opera, Vivaldi, and Firefox.
- **Hybrid Same-Wi-Fi Transport:** Pairs via local WebSockets and automatically upgrades to a direct LAN WebRTC DataChannel (`Wi-Fi P2P`) with seamless WebSocket fallback (`Wi-Fi Relay`).

## Quick Start (Same Wi-Fi)

```bash
npm install
npm run start:lan
```

`npm run start:lan` binds to `HOST=0.0.0.0` (port `3000` by default) and prints both your loopback URL (`http://127.0.0.1:3000`) and your LAN Wi-Fi URL (`http://<LAN_IP>:3000`).

> **Note:** LAN mode has no account login beyond the 6-character pairing code and the desktop Host **Enable Remote Control** switch. Use `npm start` if you want to bind strictly to `127.0.0.1`.

## Installing the Companion Extension

### Chrome / Chromebook / Edge / Brave / Vivaldi (Unpacked — Instant Testing)
1. Open `chrome://extensions` (or `edge://extensions` / `brave://extensions`).
2. Toggle **Developer mode** ON in the top-right corner.
3. Click **Load unpacked** and select the `extension/` folder in this repository.
4. Open `https://music.youtube.com` in one tab (refresh if it was already open before loading the extension) and open your Media Remote webapp in another tab, then choose **Host This Browser**.
   - On `localhost` / `127.0.0.1`, the extension connects automatically.
   - If you open Host Mode via a LAN IP (like `http://192.168.x.x:3000` on your Chromebook), click the **Media Remote Bridge** icon in Chrome's toolbar once and choose **Enable on this LAN site**.

### Chrome Web Store Publishing (Optional)
Run `npm run pack:chrome` to build `dist/media-remote-chrome-v1.0.0.zip`, then follow [docs/chrome-web-store/LISTING.md](docs/chrome-web-store/LISTING.md) for icons, `1280x800` screenshots, and copy-paste permission justifications.

### Firefox (Desktop)
1. Open `about:debugging#/runtime/this-firefox`.
2. Copy `extension/manifest.firefox.json` over `extension/manifest.json` (or into a temp copy of `extension/`).
3. Click **Load Temporary Add-on…** and select `manifest.json`.

### Chromebook Tip (If Hosting the Server on the Chromebook Itself)
- If you run `npm run start:lan` inside Chromebook **Linux (Crostini)**, open **ChromeOS Settings → Developers → Linux development environment → Port forwarding** and forward TCP port `3000` so your Android phone on the same Wi-Fi can reach `http://<Chromebook-IP>:3000`.
- If you run `npm run start:lan` on another computer on the same Wi-Fi, both your Chromebook and Android phone can open `http://<Server-LAN-IP>:3000` directly with no Crostini setup needed.

## Running Tests

```bash
npm test
```

## Extending to More Media Sites

Add a new adapter in `extension/adapters/` implementing `{ id, matches(url), getState(), execute(command), subscribe(onChange) }`, register it in the manifest `content_scripts`, and the webapp & transport work with zero changes.
