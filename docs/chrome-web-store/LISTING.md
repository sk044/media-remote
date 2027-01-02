# Chrome Web Store Submission Kit — Media Remote Bridge

## 1. Upload Package
Run `npm run pack:chrome` to build the store-ready zip at:
- `dist/media-remote-chrome-v1.0.2.zip`

## 2. Store Listing Copy

- **Name:** `Media Remote Bridge`
- **Summary (<= 132 chars):**
  `Control desktop browser YouTube Music playback from your phone over Wi-Fi via the Media Remote webapp.`
- **Category:** `Tools` (or `Productivity`)
- **Language:** `English`
- **Detailed Description:**
  > Media Remote Bridge lets you control YouTube Music playing in your desktop or Chromebook browser from your phone on the same Wi-Fi — with zero phone app install.
  >
  > **How it works:**
  > 1. Click the Media Remote Bridge icon (or open `https://media-remote-sk044.onrender.com`) in your desktop browser and enter **Host Mode**.
  > 2. Scan the QR code from your phone.
  > 3. Toggle **Enable Remote Control** ON whenever you want remote playback controls (Play/Pause, Previous, Next, Seek, Volume, Mute, and live Now Playing info).
  >
  > **Privacy & Opt-In Control:**
  > - Remote control is **OFF by default** and stops immediately when you flip the toggle OFF or close the Host tab.
  > - Only accesses `music.youtube.com` and the Media Remote webapp (`media-remote-sk044.onrender.com`).
  > - Collects zero analytics, zero telemetry, and stores zero user data.

## 3. Store Assets Included
- **Store Icon (`128×128` PNG):** `extension/icons/icon-128.png`
- **Screenshots (`1280×800` PNG):**
  - `docs/chrome-web-store/screenshot-host-1280x800.png`
  - `docs/chrome-web-store/screenshot-remote-1280x800.png`

## 4. Privacy Practices & Permission Justifications (Copy-Paste into CWS Dashboard)

- **Single Purpose Description:**
  `Bridges playback status and user-authorized media controls (play, pause, skip, seek, volume) between open YouTube Music browser tabs and the Media Remote webapp.`

- **`tabs` justification:**
  `Used to locate open music.youtube.com tabs, prefer an actively playing tab when multiple tabs are open, detect closed/navigated tabs, and open or focus the Media Remote Host tab from the popup.`

- **`scripting` justification:**
  `Used strictly on music.youtube.com tabs (already covered by host_permissions) to inject the YouTube Music adapter into tabs that were already open before the extension was installed or reloaded, so playback controls connect immediately without forcing a manual page reload.`

- **`host_permissions` (`https://music.youtube.com/*`, `https://media-remote-sk044.onrender.com/*`) justification:**
  `music.youtube.com access is required to read current playback state (title, artist, progress, volume) and execute user-triggered controls. media-remote-sk044.onrender.com access allows the Media Remote Host webapp to communicate with the extension bridge.`

- **Remote code:** Select **"No, I am not using Remote code"** (all JS is bundled locally in the zip).
- **Data usage:** Select **"No user data is collected or transmitted to third parties."** (Only transient session messages needed to control playback between the user's own paired devices, upgrading to direct LAN WebRTC peer-to-peer on the same Wi-Fi).

## 5. Publishing Steps
1. First deploy the Render Blueprint (`render.yaml`) and confirm your live URL is `https://media-remote-sk044.onrender.com`.
2. Open [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole).
3. Click **Add new item** → upload `dist/media-remote-chrome-v1.0.0.zip`.
4. Fill in the **Store listing** tab using the copy, icon (`extension/icons/icon-128.png`), and screenshots above.
5. Fill in the **Privacy** tab using the justifications above.
6. Under **Distribution**, choose **Unlisted** (private install link for your devices) or **Public**, then click **Submit for review**.
