# Chrome Web Store Submission Kit — Media Remote Bridge

## 1. Upload Package
Run `npm run pack:chrome` to build the store-ready zip at:
- `dist/media-remote-chrome-v1.0.0.zip`

## 2. Store Listing Copy

- **Name:** `Media Remote Bridge`
- **Summary (<= 132 chars):**
  `Control desktop browser YouTube Music playback from your phone over local Wi-Fi via the Media Remote webapp.`
- **Category:** `Tools` (or `Productivity`)
- **Language:** `English`
- **Detailed Description:**
  > Media Remote Bridge lets you control YouTube Music playing in your desktop or Chromebook browser from your phone on the same Wi-Fi — with zero phone app install.
  >
  > **How it works:**
  > 1. Start the local Media Remote webapp on your Wi-Fi network.
  > 2. Open Host Mode in your desktop browser and scan the QR code from your phone.
  > 3. Toggle **Enable Remote Control** ON whenever you want remote playback controls (Play/Pause, Previous, Next, Seek, Volume, Mute, and live Now Playing info).
  >
  > **Privacy & Opt-In Control:**
  > - Remote control is **OFF by default** and stops immediately when you flip the toggle OFF or close the Host tab.
  > - Works automatically on `localhost` / `127.0.0.1`, and uses Chrome's optional per-site permission when you click the toolbar icon to allow a specific local LAN IP (`192.168.x.x`, `10.x.x.x`, etc.).
  > - Collects zero analytics, zero telemetry, and sends zero data to third-party servers.

## 3. Store Assets Included
- **Store Icon (`128×128` PNG):** `extension/icons/icon-128.png`
- **Screenshots (`1280×800` PNG):**
  - `docs/chrome-web-store/screenshot-host-1280x800.png`
  - `docs/chrome-web-store/screenshot-remote-1280x800.png`

## 4. Privacy Practices & Permission Justifications (Copy-Paste into CWS Dashboard)

- **Single Purpose Description:**
  `Bridges playback status and user-authorized media controls (play, pause, skip, seek, volume) between open YouTube Music browser tabs and the user's local Media Remote webapp on the same Wi-Fi network.`

- **`tabs` justification:**
  `Used to find open music.youtube.com tabs, choose the actively playing tab when multiple tabs are open, and detect when a media tab is closed or navigates away.`

- **`scripting` justification:**
  `Used only when the user explicitly clicks "Enable on this LAN site" in the extension popup to register and inject the bridge script on their chosen local Wi-Fi IP address.`

- **`host_permissions` (`https://music.youtube.com/*`, `http://localhost/*`, `http://127.0.0.1/*`) justification:**
  `music.youtube.com access is required to read current playback state (title, artist, progress, volume) and execute user-triggered controls. localhost and 127.0.0.1 access allows the local Media Remote Host webapp to communicate with the extension.`

- **`optional_host_permissions` justification:**
  `Requested only on explicit user click in the popup so users running the local Media Remote webapp on a private LAN IP (e.g., 192.168.x.x) can grant access to that single LAN origin without requesting broad upfront permissions.`

- **Remote code:** Select **"No, I am not using Remote code"** (all JS is bundled locally in the zip).
- **Data usage:** Select **"No user data is collected or transmitted to external servers."** (Only local LAN communication between the user's own devices).

## 5. Publishing Steps
1. Open [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole).
2. Click **Add new item** → upload `dist/media-remote-chrome-v1.0.0.zip`.
3. Fill in the **Store listing** tab using the copy, icon (`extension/icons/icon-128.png`), and screenshots above.
4. Fill in the **Privacy** tab using the justifications above.
5. Under **Distribution**, choose **Unlisted** (private link for your own devices & friends) or **Public**, then click **Submit for review**.
