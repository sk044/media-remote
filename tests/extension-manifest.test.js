import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBackgroundRouter } from '../extension/background.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('Chromium and Firefox MV3 manifests are valid, CWS-friendly, and reference existing scripts & icons', () => {
  const validMatchPattern = /^(\*|https?|file|ftp):\/\/(\*|\*\.[^/*]+|[^/*]+)\/.*$/;
  for (const file of ['extension/manifest.json', 'extension/manifest.firefox.json']) {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
    assert.equal(manifest.manifest_version, 3);
    assert.ok(manifest.icons?.['16'] && manifest.icons?.['48'] && manifest.icons?.['128'], `${file} missing required PNG icons`);
    for (const iconPath of Object.values(manifest.icons)) {
      assert.ok(iconPath.endsWith('.png'), `${file} icon must be PNG for Chrome Web Store`);
      assert.ok(fs.existsSync(path.join(root, 'extension', iconPath)), `${file} missing ${iconPath}`);
    }
    assert.ok(fs.existsSync(path.join(root, 'extension', manifest.action.default_popup)), `${file} missing popup`);
    assert.ok(!manifest.host_permissions.includes('http://*/*'), `${file} must not request broad upfront http://*/*`);
    assert.ok(!manifest.host_permissions.includes('https://*/*'), `${file} must not request broad upfront https://*/*`);
    assert.ok(Array.isArray(manifest.content_scripts) && manifest.content_scripts.length >= 2);
    for (const cs of manifest.content_scripts) {
      for (const pattern of cs.matches) {
        assert.match(pattern, validMatchPattern, `invalid match pattern ${pattern} in ${file}`);
        assert.ok(!pattern.includes('192.168.*'), `illegal partial IP wildcard ${pattern}`);
        assert.ok(pattern !== 'http://*/*' && pattern !== 'https://*/*', `${file} content_scripts must avoid broad wildcards`);
      }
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
