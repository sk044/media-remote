# Guest Player Mode — Design Spec

**Date:** 2026-12-29
**Status:** Approved

## Intent & Why
Chromebook Guest Mode (and borrowed/managed desktop browsers) disable browser extensions. Add a **Built-In Guest Player Mode** directly inside the existing Host webapp so any desktop browser can play YouTube tracks and be controlled from a phone over the exact same QR code, opt-in toggle, and WebRTC P2P / WebSocket transport — with zero extension install.

## Architecture
- **Dual-Mode Host:** Host Mode lets the user switch between `extension` (controls real `music.youtube.com` tab via Media Remote Bridge) and `guest` (plays YouTube tracks inside the Host tab via YouTube IFrame Player API).
- **Opt-In Security Preserved:** Both playback commands and queue commands (`queueAdd`, `queuePlayNow`, `queuePlayIndex`, `queueRemove`, `queueClear`) are gated by the same Host **Enable Remote Control** toggle (`REMOTE_DISABLED` when OFF).
- **Zero-API-Key Song Search & Link Resolver (`GET /api/search?q=...`):**
  - Pasted YouTube / YouTube Music URLs extract the 11-character video ID and resolve metadata via YouTube's official oEmbed endpoint.
  - Text queries search via YouTube's Innertube `youtubei/v1/search` endpoint (zero extra npm dependencies, 6s timeout, max 10 results).
- **Resilient Embed Playback:** If a track fails to embed (YouTube IFrame error codes `100`, `101`, `150`), Guest Player marks it unplayable and automatically advances to the next track in the queue.
- **Phone Remote Search & Queue UI:** Shown automatically when `mediaState.playerMode === "guest"` so Extension Mode stays uncluttered.
