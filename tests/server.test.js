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
    assert.ok(app.server.keepAliveTimeout >= 120_000);
    assert.ok(app.server.headersTimeout > app.server.keepAliveTimeout);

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

    const zipRes = await fetch(`${baseUrl}/downloads/media-remote-chrome-v1.0.1.zip`);
    assert.equal(zipRes.status, 200);
    assert.match(zipRes.headers.get('content-type') || '', /application\/zip/);
    const zipBytes = new Uint8Array(await zipRes.arrayBuffer());
    assert.equal(zipBytes[0], 0x50); // 'P'
    assert.equal(zipBytes[1], 0x4b); // 'K'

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

test('/api/network-info prefers Render/public HTTPS origin and x-forwarded-proto over internal LAN IPs', async () => {
  const app = createMediaRemoteServer({
    host: '127.0.0.1',
    port: 0,
    publicOrigin: 'https://media-remote-sk044.onrender.com/',
    sharedDir: path.join(rootDir, 'shared'),
  });
  const info = await app.start();
  try {
    const net = await fetch(`http://127.0.0.1:${info.port}/api/network-info`).then((r) => r.json());
    assert.equal(net.suggestedOrigin, 'https://media-remote-sk044.onrender.com');
    assert.equal(net.lanReachable, true);
  } finally {
    await app.stop();
  }

  const proxyApp = createMediaRemoteServer({
    host: '127.0.0.1',
    port: 0,
    publicOrigin: '',
    sharedDir: path.join(rootDir, 'shared'),
  });
  const proxyInfo = await proxyApp.start();
  try {
    const net = await fetch(`http://127.0.0.1:${proxyInfo.port}/api/network-info`, {
      headers: { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'media-remote-sk044.onrender.com' },
    }).then((r) => r.json());
    assert.equal(net.suggestedOrigin, 'https://media-remote-sk044.onrender.com');
    assert.equal(net.lanReachable, true);
  } finally {
    await proxyApp.stop();
  }
});
