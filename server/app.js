import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import QRCode from 'qrcode';
import { RoomManager } from './room-manager.js';
import { getLanIps, buildSuggestedOrigin, isLanReachable } from './network.js';
import { searchYouTube, getYouTubeSuggestions } from './youtube-search.js';
import { ERROR_CODES, MSG_TYPES, parseMessage } from '../shared/protocol.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(__dirname, '..');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.zip': 'application/zip',
};

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function serveFileSafe(res, baseDir, relPath) {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, `.${relPath}`);
  if (resolvedTarget !== resolvedBase && !resolvedTarget.startsWith(`${resolvedBase}${path.sep}`)) {
    res.writeHead(404);
    res.end('Not Found');
    return;
  }

  let stat;
  try {
    stat = fs.statSync(resolvedTarget);
  } catch {
    res.writeHead(404);
    res.end('Not Found');
    return;
  }

  const finalPath = stat.isDirectory() ? path.join(resolvedTarget, 'index.html') : resolvedTarget;
  try {
    const content = fs.readFileSync(finalPath);
    const ext = path.extname(finalPath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(content);
  } catch {
    res.writeHead(404);
    res.end('Not Found');
  }
}

export function createMediaRemoteServer({
  host = process.env.HOST || '127.0.0.1',
  port = Number(process.env.PORT || 3000),
  publicOrigin = process.env.PUBLIC_ORIGIN || process.env.RENDER_EXTERNAL_URL || '',
  webappDir = path.join(DEFAULT_ROOT, 'webapp'),
  sharedDir = path.join(DEFAULT_ROOT, 'shared'),
  networkInterfacesFn,
  searchFn = searchYouTube,
  suggestionsFn = getYouTubeSuggestions,
} = {}) {
  const roomManager = new RoomManager();
  let actualPort = port;

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
      const pathname = decodeURIComponent(url.pathname);

      if (pathname === '/api/health') {
        sendJson(res, 200, { ok: true });
        return;
      }

      if (pathname === '/api/network-info') {
        const lanIps = getLanIps(networkInterfacesFn ? networkInterfacesFn() : undefined);
        const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
        const forwardedHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
        const normalizedPublic = typeof publicOrigin === 'string' ? publicOrigin.trim().replace(/\/+$/, '') : '';

        let suggestedOrigin;
        let lanReachable;
        if (normalizedPublic) {
          suggestedOrigin = normalizedPublic;
          lanReachable = true;
        } else if (forwardedProto === 'https' && forwardedHost) {
          suggestedOrigin = `https://${forwardedHost}`;
          lanReachable = true;
        } else {
          suggestedOrigin = buildSuggestedOrigin({ host, port: actualPort, lanIps });
          lanReachable = isLanReachable(host, lanIps);
        }
        sendJson(res, 200, { host, port: actualPort, lanIps, suggestedOrigin, lanReachable });
        return;
      }

      if (pathname === '/api/qr') {
        const text = (url.searchParams.get('text') || '').trim();
        if (!text || text.length > 512) {
          sendJson(res, 400, { error: 'Query parameter "text" must be 1..512 characters' });
          return;
        }
        const svg = await QRCode.toString(text, {
          type: 'svg',
          margin: 1,
          color: { dark: '#0f172a', light: '#ffffff' },
        });
        res.writeHead(200, {
          'Content-Type': 'image/svg+xml; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(svg);
        return;
      }

      if (pathname === '/api/search') {
        const q = (url.searchParams.get('q') || '').trim();
        if (!q || q.length > 200) {
          sendJson(res, 400, { error: 'Query parameter "q" must be 1..200 characters' });
          return;
        }
        try {
          const results = await searchFn(q);
          sendJson(res, 200, { results });
        } catch {
          sendJson(res, 502, { error: 'Search temporarily unavailable. Try pasting a direct YouTube link.' });
        }
        return;
      }

      if (pathname === '/api/suggestions') {
        const videoId = (url.searchParams.get('videoId') || '').trim();
        if (videoId && !/^[A-Za-z0-9_-]{11}$/.test(videoId)) {
          sendJson(res, 400, { error: 'Invalid videoId parameter' });
          return;
        }
        const rawExclude = (url.searchParams.get('exclude') || '').trim();
        const excludeIds = rawExclude
          ? rawExclude.split(',').map((s) => s.trim()).filter((s) => /^[A-Za-z0-9_-]{11}$/.test(s)).slice(0, 60)
          : [];
        try {
          const suggestions = await suggestionsFn({ videoId, excludeIds, limit: 8 });
          sendJson(res, 200, { suggestions });
        } catch {
          sendJson(res, 502, { error: 'Suggestions temporarily unavailable.' });
        }
        return;
      }

      if (pathname === '/shared/protocol.js') {
        serveFileSafe(res, sharedDir, '/protocol.js');
        return;
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405);
        res.end('Method Not Allowed');
        return;
      }

      const filePath = pathname === '/' ? '/index.html' : pathname;
      serveFileSafe(res, webappDir, filePath);
    } catch {
      res.writeHead(400);
      res.end('Bad Request');
    }
  });

  // Render's load balancer keeps idle upstream connections open longer than Node's
  // 5s default; raising keepAliveTimeout prevents intermittent 502 Bad Gateway responses.
  server.keepAliveTimeout = 120_000;
  server.headersTimeout = 125_000;

  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 64 * 1024 });

  wss.on('connection', (ws) => {
    const peer = {
      send(obj) {
        if (ws.readyState === ws.OPEN) {
          ws.send(JSON.stringify(obj));
        }
      },
      close(code, reason) {
        ws.close(code, reason);
      },
    };

    ws.on('message', (data) => {
      const parsed = parseMessage(data.toString('utf8'));
      if (!parsed.ok) {
        peer.send({ type: MSG_TYPES.ERROR, code: ERROR_CODES.INVALID_MESSAGE, message: parsed.message });
        return;
      }
      roomManager.handleMessage(peer, parsed.data);
    });

    ws.on('error', () => {
      roomManager.handleDisconnect(peer);
    });

    ws.on('close', () => {
      roomManager.handleDisconnect(peer);
    });
  });

  function start() {
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.off('error', reject);
        const addr = server.address();
        actualPort = typeof addr === 'object' && addr ? addr.port : port;
        const lanIps = getLanIps(networkInterfacesFn ? networkInterfacesFn() : undefined);
        const suggestedOrigin = buildSuggestedOrigin({ host, port: actualPort, lanIps });
        resolve({ host, port: actualPort, lanIps, suggestedOrigin });
      });
    });
  }

  function stop() {
    return new Promise((resolve) => {
      for (const client of wss.clients) {
        client.terminate();
      }
      wss.close(() => {
        server.close(() => resolve());
      });
    });
  }

  return { server, wss, roomManager, start, stop };
}
