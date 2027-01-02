import { sanitizeTrack } from '../shared/protocol.js';

const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

export function extractYouTubeVideoId(input) {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (VIDEO_ID_RE.test(trimmed)) return trimmed;

  let url;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }

  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  if (host === 'youtu.be') {
    const id = url.pathname.split('/').filter(Boolean)[0] || '';
    return VIDEO_ID_RE.test(id) ? id : null;
  }

  if (host === 'youtube.com' || host === 'music.youtube.com' || host === 'm.youtube.com') {
    const v = url.searchParams.get('v') || '';
    if (VIDEO_ID_RE.test(v)) return v;

    const parts = url.pathname.split('/').filter(Boolean);
    if ((parts[0] === 'shorts' || parts[0] === 'embed' || parts[0] === 'live') && VIDEO_ID_RE.test(parts[1] || '')) {
      return parts[1];
    }
  }

  return null;
}

export function parseDurationText(text) {
  if (typeof text !== 'string') return 0;
  const parts = text.trim().split(':').map((p) => Number(p));
  if (parts.length < 2 || parts.length > 3 || parts.some((n) => !Number.isInteger(n) || n < 0)) {
    return 0;
  }
  return parts.reduce((acc, n) => acc * 60 + n, 0);
}

async function fetchWithTimeout(fetchImpl, url, options = {}, timeoutMs = 6000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function resolveVideoById(videoId, fetchImpl) {
  const fallback = sanitizeTrack({
    videoId,
    title: `YouTube Track (${videoId})`,
    artist: 'YouTube',
    artwork: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    duration: 0,
  });

  try {
    const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}&format=json`;
    const res = await fetchWithTimeout(fetchImpl, oembedUrl);
    if (!res.ok) return [fallback];
    const data = await res.json();
    const resolved = sanitizeTrack({
      videoId,
      title: data.title || fallback.title,
      artist: data.author_name || 'YouTube',
      artwork: data.thumbnail_url || fallback.artwork,
      duration: 0,
    });
    return [resolved || fallback];
  } catch {
    return [fallback];
  }
}

export async function searchYouTube(query, { fetchImpl = globalThis.fetch, limit = 10 } = {}) {
  const trimmed = typeof query === 'string' ? query.trim() : '';
  if (!trimmed) return [];

  const directId = extractYouTubeVideoId(trimmed);
  if (directId) {
    return resolveVideoById(directId, fetchImpl);
  }

  const res = await fetchWithTimeout(fetchImpl, 'https://www.youtube.com/youtubei/v1/search', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
    },
    body: JSON.stringify({
      context: {
        client: {
          clientName: 'WEB',
          clientVersion: '2.20241126.01.00',
          hl: 'en',
          gl: 'US',
        },
      },
      query: trimmed,
    }),
  });

  if (!res.ok) {
    throw new Error(`YouTube search upstream returned HTTP ${res.status}`);
  }

  const data = await res.json();
  const sections = data?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents || [];
  const results = [];
  const seen = new Set();

  for (const section of sections) {
    const items = section?.itemSectionRenderer?.contents || [];
    for (const item of items) {
      const v = item?.videoRenderer;
      if (!v?.videoId || seen.has(v.videoId)) continue;
      seen.add(v.videoId);

      const title = Array.isArray(v.title?.runs)
        ? v.title.runs.map((r) => r.text).join('')
        : v.title?.simpleText || '';
      const artist = Array.isArray(v.ownerText?.runs)
        ? v.ownerText.runs.map((r) => r.text).join('')
        : v.longBylineText?.runs?.map((r) => r.text).join('') || 'YouTube';
      const thumbs = v.thumbnail?.thumbnails;
      const artwork =
        Array.isArray(thumbs) && thumbs.length > 0
          ? thumbs[thumbs.length - 1].url
          : `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`;
      const duration = parseDurationText(v.lengthText?.simpleText || '');

      const track = sanitizeTrack({ videoId: v.videoId, title, artist, artwork, duration });
      if (track) results.push(track);
      if (results.length >= limit) return results;
    }
  }

  return results;
}

export async function getYouTubeSuggestions(
  { videoId = '', excludeIds = [], limit = 8 } = {},
  { fetchImpl = globalThis.fetch } = {}
) {
  const excluded = new Set(
    (Array.isArray(excludeIds) ? excludeIds : []).filter((id) => typeof id === 'string' && VIDEO_ID_RE.test(id))
  );
  const seedId = typeof videoId === 'string' && VIDEO_ID_RE.test(videoId.trim()) ? videoId.trim() : '';

  if (seedId) {
    excluded.add(seedId);
    try {
      const res = await fetchWithTimeout(fetchImpl, 'https://music.youtube.com/youtubei/v1/next', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
        },
        body: JSON.stringify({
          context: {
            client: {
              clientName: 'WEB_REMIX',
              clientVersion: '1.20241126.01.00',
              hl: 'en',
              gl: 'US',
            },
          },
          videoId: seedId,
          playlistId: `RDAMVM${seedId}`,
          enablePersistentPlaylistPanel: true,
        }),
      });

      if (res.ok) {
        const data = await res.json();
        const tabs = data?.contents?.singleColumnMusicWatchNextResultsRenderer?.tabbedRenderer?.watchNextTabbedResultsRenderer?.tabs || [];
        const panel = tabs[0]?.tabRenderer?.content?.musicQueueRenderer?.content?.playlistPanelRenderer?.contents || [];
        const results = [];
        for (const entry of panel) {
          const r = entry?.playlistPanelVideoRenderer;
          if (!r?.videoId || excluded.has(r.videoId)) continue;
          excluded.add(r.videoId);

          const title = Array.isArray(r.title?.runs)
            ? r.title.runs.map((x) => x.text).join('')
            : r.title?.simpleText || '';
          const artist = Array.isArray(r.shortBylineText?.runs)
            ? r.shortBylineText.runs.map((x) => x.text).join('')
            : 'YouTube Music';
          const thumbs = r.thumbnail?.thumbnails;
          const artwork =
            Array.isArray(thumbs) && thumbs.length > 0
              ? thumbs[thumbs.length - 1].url
              : `https://i.ytimg.com/vi/${r.videoId}/hqdefault.jpg`;
          const duration = parseDurationText(r.lengthText?.simpleText || '');

          const track = sanitizeTrack({ videoId: r.videoId, title, artist, artwork, duration });
          if (track) results.push(track);
          if (results.length >= limit) return results;
        }
        if (results.length > 0) return results;
      }
    } catch {
      // Fall through to starter music search fallback
    }
  }

  const starter = await searchYouTube('top hits music official audio', { fetchImpl, limit: limit + excluded.size });
  return starter.filter((t) => !excluded.has(t.videoId)).slice(0, limit);
}
