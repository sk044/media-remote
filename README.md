# Media Remote

Control media playing in any desktop browser (**Chromebook, Windows, macOS, Linux — Chrome, Edge, Brave, Firefox**) from your phone (**Android / iOS**) on the same Wi-Fi, with zero phone app install.

Starts with **YouTube Music** (`https://music.youtube.com`) via a pluggable Site Adapter design so other sites can be added cleanly later.

## Features

- **Pure Webapp Remote (Phone):** Responsive dark-glass PWA UI — scan the QR code or enter the 6-character pairing code to control Play/Pause, Next/Previous, Scrubbable Seek, Volume, and Mute.
- **Dual-Mode Desktop Host:**
  - **Extension Mode:** Controls your real `music.youtube.com` tab on signed-in browsers (Chrome, Chromebook, Edge, Brave, Vivaldi, Firefox).
  - **Built-In Guest Player Mode (Zero Extension):** Plays YouTube tracks directly inside the Host tab with phone song search, YouTube link pasting, **drag-to-reorder Up Next queue** (touch + mouse), **multi-user collaborative control** (display names, `added by` tags, live activity feed), and **YouTube Music Radio suggestions** — works even in **Chromebook Guest Mode** or any borrowed browser with zero installs!
- **Opt-In Desktop Host Mode:** Remote control starts **OFF** by default and stops immediately when you toggle it OFF or close the Host tab.
- **Cross-Browser Manifest V3 Extension:** Works unpacked (free, no Chrome Developer account needed) across Chrome, Chromebook, Edge, Brave, Opera, Vivaldi, and Firefox.
- **Hybrid Same-Wi-Fi Transport:** Pairs via local WebSockets and automatically upgrades to a direct LAN WebRTC DataChannel (`Wi-Fi P2P`) with seamless WebSocket fallback (`Wi-Fi Relay`).

## Hosted Deployment (Render — Free Tier, No Local Server Needed)

This repo includes a ready-to-deploy [`render.yaml`](render.yaml) Blueprint:
1. Open [Render Dashboard → New Blueprint Instance](https://dashboard.render.com/blueprint/new).
2. Connect the `sk044/media-remote` GitHub repository and click **Apply**.
3. Render deploys the webapp + WebSocket signaling/relay at `https://media-remote-sk044.onrender.com`. Once paired, commands automatically upgrade to direct **Wi-Fi P2P (WebRTC)** over your local network.

## Optional Local LAN Development

```bash
npm install
npm run start:lan
```

`npm run start:lan` binds to `HOST=0.0.0.0` (port `3000` by default). Use `npm start` to bind to `127.0.0.1`.

## Installing the Companion Extension

### Chrome Web Store (Recommended)
Run `npm run pack:chrome` to build `dist/media-remote-chrome-v1.0.0.zip`, then follow [docs/chrome-web-store/LISTING.md](docs/chrome-web-store/LISTING.md) to publish as **Unlisted** or **Public**.

### Chrome / Chromebook / Edge / Brave / Vivaldi (Unpacked)
1. Open `chrome://extensions` (or `edge://extensions` / `brave://extensions`).
2. Toggle **Developer mode** ON in the top-right corner.
3. Click **Load unpacked** and select the `extension/` folder in this repository.
4. Open `https://music.youtube.com` in one tab (refresh if already open) and click the **Media Remote Bridge** toolbar icon to open Host Mode.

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
