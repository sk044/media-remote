import test from 'node:test';
import assert from 'node:assert/strict';
import { extractYouTubeVideoId, parseDurationText, searchYouTube } from '../server/youtube-search.js';
import { createMediaRemoteServer } from '../server/app.js';

test('extractYouTubeVideoId handles watch, music.youtube.com, youtu.be, shorts, and bare IDs', () => {
  assert.equal(extractYouTubeVideoId('https://www.youtube.com/watch?v=dX3k_QDnzHE&list=RD1'), 'dX3k_QDnzHE');
  assert.equal(extractYouTubeVideoId('https://music.youtube.com/watch?v=dX3k_QDnzHE'), 'dX3k_QDnzHE');
  assert.equal(extractYouTubeVideoId('https://youtu.be/dX3k_QDnzHE?si=abc'), 'dX3k_QDnzHE');
  assert.equal(extractYouTubeVideoId('https://youtube.com/shorts/dX3k_QDnzHE'), 'dX3k_QDnzHE');
  assert.equal(extractYouTubeVideoId('dX3k_QDnzHE'), 'dX3k_QDnzHE');
  assert.equal(extractYouTubeVideoId('Midnight City M83'), null);
});

test('parseDurationText converts mm:ss and hh:mm:ss cleanly', () => {
  assert.equal(parseDurationText('4:04'), 244);
  assert.equal(parseDurationText('1:02:03'), 3723);
  assert.equal(parseDurationText('LIVE'), 0);
  assert.equal(parseDurationText(''), 0);
});

test('searchYouTube resolves pasted URL via oEmbed and text queries via Innertube', async () => {
  const calls = [];
  const fakeFetch = async (url) => {
    calls.push(url);
    if (url.includes('/oembed')) {
      return {
        ok: true,
        async json() {
          return {
            title: 'Midnight City',
            author_name: 'M83',
            thumbnail_url: 'https://i.ytimg.com/vi/dX3k_QDnzHE/hqdefault.jpg',
          };
        },
      };
    }
    return {
      ok: true,
      async json() {
        return {
          contents: {
            twoColumnSearchResultsRenderer: {
              primaryContents: {
                sectionListRenderer: {
                  contents: [
                    {
                      itemSectionRenderer: {
                        contents: [
                          {
                            videoRenderer: {
                              videoId: 'dX3k_QDnzHE',
                              title: { runs: [{ text: 'Midnight City' }] },
                              ownerText: { runs: [{ text: 'M83' }] },
                              lengthText: { simpleText: '4:04' },
                              thumbnail: { thumbnails: [{ url: 'https://i.ytimg.com/vi/dX3k_QDnzHE/hqdefault.jpg' }] },
                            },
                          },
                        ],
                      },
                    },
                  ],
                },
              },
            },
          },
        };
      },
    };
  };

  const urlResults = await searchYouTube('https://music.youtube.com/watch?v=dX3k_QDnzHE', { fetchImpl: fakeFetch });
  assert.equal(urlResults.length, 1);
  assert.equal(urlResults[0].videoId, 'dX3k_QDnzHE');
  assert.equal(urlResults[0].title, 'Midnight City');
  assert.equal(urlResults[0].artist, 'M83');

  const textResults = await searchYouTube('Midnight City', { fetchImpl: fakeFetch });
  assert.equal(textResults.length, 1);
  assert.equal(textResults[0].duration, 244);
  assert.ok(calls.some((u) => u.includes('/youtubei/v1/search')));
});

test('GET /api/search validates query and returns results JSON', async () => {
  const app = createMediaRemoteServer({
    host: '127.0.0.1',
    port: 0,
    searchFn: async (q) => [{ videoId: 'dX3k_QDnzHE', title: `Hit for ${q}`, artist: 'M83', artwork: '', duration: 244 }],
  });
  const info = await app.start();
  try {
    const empty = await fetch(`http://127.0.0.1:${info.port}/api/search`);
    assert.equal(empty.status, 400);

    const okRes = await fetch(`http://127.0.0.1:${info.port}/api/search?q=midnight`);
    assert.equal(okRes.status, 200);
    const body = await okRes.json();
    assert.equal(body.results.length, 1);
    assert.equal(body.results[0].title, 'Hit for midnight');
  } finally {
    await app.stop();
  }
});
