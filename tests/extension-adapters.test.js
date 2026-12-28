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
