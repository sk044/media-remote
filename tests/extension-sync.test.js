import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBackgroundRouter } from '../extension/background.js';
import { createYouTubeMusicAdapter } from '../extension/adapters/youtube-music.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('content-ytm.js uses classic static content scripts with zero fragile dynamic import()', () => {
  const contentYtm = fs.readFileSync(path.join(root, 'extension/content-ytm.js'), 'utf8');
  assert.equal(/\bimport\s*\(/.test(contentYtm), false, 'content-ytm.js must not use fragile dynamic import()');

  for (const file of ['extension/manifest.json', 'extension/manifest.firefox.json']) {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
    const ytmCs = manifest.content_scripts.find((c) => c.matches.includes('https://music.youtube.com/*'));
    assert.ok(ytmCs.js.includes('content-ytm.js'));
    assert.ok(ytmCs.js.length >= 2, `${file} should load adapter classic script before content-ytm.js`);
  }
});

test('YouTubeMusicAdapter reports available tab (IDLE_NO_SONG) when on music.youtube.com before video mounts', () => {
  const doc = { querySelector: () => null };
  const adapter = createYouTubeMusicAdapter({ doc, nav: {} });
  const state = adapter.getState();
  assert.equal(state.available, true);
  assert.equal(state.adapter, 'youtube-music');
  assert.equal(state.reason, 'IDLE_NO_SONG');
});

test('background router auto-injects into already-open music.youtube.com tab when sendMessage fails', async () => {
  const injectedTabs = [];
  let injected = false;
  const hostMessages = [];

  const router = createBackgroundRouter({
    queryMediaTabs: async () => [{ id: 77, url: 'https://music.youtube.com/' }],
    injectIntoTab: async (tabId) => {
      injectedTabs.push(tabId);
      injected = true;
    },
    sendMessageToTab: async (_tabId, msg) => {
      if (!injected) {
        throw new Error('Could not establish connection. Receiving end does not exist.');
      }
      if (msg.type === 'get-state') {
        return {
          ok: true,
          state: { available: true, adapter: 'youtube-music', title: 'Midnight City', isPlaying: true },
        };
      }
      return { ok: true };
    },
  });

  router.registerHostPort({ postMessage: (m) => hostMessages.push(m) });
  await router.refreshMediaTabs();

  assert.deepEqual(injectedTabs, [77]);
  assert.equal(hostMessages.at(-1).state.available, true);
  assert.equal(hostMessages.at(-1).state.title, 'Midnight City');
});

test('background router reports TAB_NEEDS_REFRESH with exact errorDetail when YTM tab exists but cannot be reached', async () => {
  const hostMessages = [];
  const router = createBackgroundRouter({
    queryMediaTabs: async () => [{ id: 88, url: 'https://music.youtube.com/' }],
    injectIntoTab: async () => { throw new Error('Cannot access contents of url https://music.youtube.com/'); },
    sendMessageToTab: async () => { throw new Error('Receiving end does not exist'); },
  });

  router.registerHostPort({ postMessage: (m) => hostMessages.push(m) });
  await router.refreshMediaTabs();

  assert.equal(hostMessages.at(-1).state.available, false);
  assert.equal(hostMessages.at(-1).state.reason, 'TAB_NEEDS_REFRESH');
  assert.match(hostMessages.at(-1).state.errorDetail || '', /Cannot access contents of url/);
});

test('background router keeps Host webapp port and Extension Popup port in live sync across commands', async () => {
  let playing = false;
  const hostMessages = [];
  const popupMessages = [];

  const router = createBackgroundRouter({
    queryMediaTabs: async () => [{ id: 55, url: 'https://music.youtube.com/watch?v=dX3k_QDnzHE' }],
    sendMessageToTab: async (_tabId, msg) => {
      if (msg.type === 'execute-command' && msg.command.action === 'togglePlay') {
        playing = !playing;
      }
      return {
        ok: true,
        state: {
          available: true,
          adapter: 'youtube-music',
          title: 'Midnight City',
          artist: 'M83',
          isPlaying: playing,
          currentTime: 25,
          duration: 244,
          volume: 0.8,
          muted: false,
        },
      };
    },
  });

  const hostPort = { postMessage: (m) => hostMessages.push(m) };
  const popupPort = { postMessage: (m) => popupMessages.push(m) };
  router.registerHostPort(hostPort);
  router.registerHostPort(popupPort);
  await router.refreshMediaTabs();

  assert.equal(hostMessages.at(-1).state.isPlaying, false);
  assert.equal(popupMessages.at(-1).state.isPlaying, false);

  // Command triggered from popup -> updates BOTH popup and host port!
  await router.handleHostCommand({ action: 'togglePlay' });
  assert.equal(hostMessages.at(-1).state.isPlaying, true);
  assert.equal(popupMessages.at(-1).state.isPlaying, true);

  // Direct update from YTM tab -> updates BOTH popup and host port!
  router.updateMediaTab(55, {
    available: true,
    adapter: 'youtube-music',
    title: 'Steve McQueen',
    artist: 'M83',
    isPlaying: true,
  });
  assert.equal(hostMessages.at(-1).state.title, 'Steve McQueen');
  assert.equal(popupMessages.at(-1).state.title, 'Steve McQueen');
});

test('extension popup.html includes synced media controls and permission grant UI', () => {
  const html = fs.readFileSync(path.join(root, 'extension/popup.html'), 'utf8');
  for (const id of ['btn-prev', 'btn-play-pause', 'btn-next', 'popup-seek', 'popup-volume', 'btn-mute', 'btn-grant-ytm', 'btn-refresh-sync']) {
    assert.ok(html.includes(`id="${id}"`), `popup.html missing #${id}`);
  }
});
