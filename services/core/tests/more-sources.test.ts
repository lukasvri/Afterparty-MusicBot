import assert from 'node:assert/strict';
import test from 'node:test';
import { appleRef, loadApple } from '../src/apple-music.ts';
import { Audius, audiusStream, audiusTrack, audiusUrl } from '../src/audius.ts';
import { CatalogPace, contactAgent, OpenCatalog } from '../src/open-catalog.ts';
import { listedSongs } from '../src/playlist-songs.ts';
import { Providers } from '../src/providers.ts';
import { favoriteRecording } from '../src/recommendation-ranking.ts';
import { Recommendations } from '../src/recommendations.ts';
import { SpotifyCatalog, spotifyRef } from '../src/spotify.ts';
import { Store } from '../src/store.ts';
import { publicTrack, type Track } from '../src/types.ts';

const song = (extra: object = {}) => ({
  id: 'aB1',
  title: 'Night Drive',
  user: { name: 'Aster' },
  permalink: '/aster/night-drive',
  duration: 200,
  genre: 'House',
  is_streamable: true,
  access: { stream: true },
  artwork: { '480x480': 'https://img.example/a.jpg' },
  ...extra,
});
const upload = (title: string, artist = 'Aster', duration = 200): Track => ({
  id: 'abcdefghijk',
  entryId: 'e',
  title,
  artist,
  image: '',
  duration,
  live: false,
  embeddable: true,
});

test('Audius songs, lists and searches become playable tracks with a public address', async () => {
  const asked: string[] = [];
  const audius = new Audius((async (input: URL) => {
    asked.push(input.pathname);
    assert.equal(input.origin, 'https://api.audius.co');
    if (input.pathname.endsWith('/resolve'))
      return Response.json({
        data: input.searchParams.get('url')!.includes('/playlist/')
          ? [{ id: 'Li5t', playlist_name: 'Hot', track_count: 2 }]
          : song(),
      });
    return Response.json({ data: [song({ id: 'gone', is_delete: true }), song()] });
  }) as typeof fetch);
  const [track] = await audius.resolve('https://audius.co/aster/night-drive?ref=x', 10);
  assert.equal(track.source, 'audius');
  assert.equal(track.url, 'https://audius.co/aster/night-drive');
  assert.equal(track.embeddable, false);
  assert.equal(publicTrack(track)?.url, track.url);
  const list = await audius.resolve('https://audius.co/aster/playlist/hot', 10);
  assert.deepEqual(
    list.map((item) => item.id),
    ['aB1'],
    'a deleted song is left out',
  );
  assert(asked.includes('/v1/playlists/Li5t/tracks'));
  assert.equal((await audius.search('night drive', 5)).length, 1);
  assert.equal(
    audiusStream('aB1'),
    'https://api.audius.co/v1/tracks/aB1/stream?app_name=Afterparty',
  );
  assert.throws(() => audiusStream('../x'));
});

test('Audius refuses paid, hidden and unsafe entries and marks generated music', () => {
  assert.equal(audiusTrack(song({ access: { stream: false } })), null);
  assert.equal(audiusTrack(song({ is_unlisted: true })), null);
  assert.equal(audiusTrack(song({ id: 'a/b' })), null);
  assert.equal(new URL(audiusTrack(song({ permalink: '//evil.test/x' }))!.url!).host, 'audius.co');
  assert.equal(audiusTrack(song({ is_ai_generated: true }))?.aiGenerated, true);
  assert.equal(audiusUrl('https://audius.co.evil.test/a/b'), null);
  assert.equal(audiusUrl('https://user@audius.co/a/b'), null);
  assert.deepEqual(favoriteRecording('https://audius.co/aster/night-drive'), {
    source: 'audius',
    url: 'https://audius.co/aster/night-drive',
  });
});

test('Apple Music links to songs and albums give names to match', async () => {
  assert.deepEqual(appleRef('https://music.apple.com/no/album/levels/1440787344?i=1440787349'), {
    country: 'no',
    id: '1440787349',
    kind: 'track',
  });
  assert.equal(appleRef('https://music.apple.com/no/album/true/1440787344')?.kind, 'album');
  assert.equal(appleRef('https://music.apple.com/no/song/levels/1440787349')?.kind, 'track');
  assert.equal(appleRef('https://music.apple.com/no/playlist/x/pl.abc'), null);
  assert.equal(appleRef('https://music.apple.com.evil.test/no/album/x/1'), null);
  const songs = await loadApple({ country: 'no', id: '1', kind: 'album' }, 2, (async () =>
    Response.json({
      results: [
        { wrapperType: 'collection', artistName: 'Aster' },
        ...['One', 'Two', 'Three'].map((trackName) => ({
          kind: 'song',
          trackName,
          artistName: 'Aster',
          trackTimeMillis: 200_400,
        })),
      ],
    })) as typeof fetch);
  assert.deepEqual(songs, [
    { title: 'One', artist: 'Aster', duration: 200.4 },
    { title: 'Two', artist: 'Aster', duration: 200.4 },
  ]);
});

/** A clock that jumps to the next one waiting as soon as nothing else happens. */
const fakePace = () => {
  let time = 0;
  const waiting: { until: number; resolve: () => void }[] = [];
  const next = () => {
    waiting.sort((a, b) => a.until - b.until);
    const first = waiting.shift();
    if (!first) return;
    time = Math.max(time, first.until);
    first.resolve();
    setImmediate(next);
  };
  const wait = (ms: number) =>
    new Promise<void>((resolve) => {
      waiting.push({ until: time + ms, resolve });
      if (waiting.length === 1) setImmediate(next);
    });
  const pace = new CatalogPace(() => time, wait);
  return { pace, wait, now: () => time, pass: (ms: number) => (time += ms) };
};

test('the open catalog follows style, not only fame, and mixes the artists', async () => {
  const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
  const tags = (...names: string[]) => ({
    artist: names.map((tag) => ({ tag, count: 4, genre_mbid: id(9) })),
  });
  let known = 'Aster';
  let busy = 0;
  let calls = 0;
  const catalog = new OpenCatalog(
    (async (input: URL) => {
      calls++;
      if (busy) return new Response(null, { status: busy });
      switch (input.pathname) {
        case '/acr-lookup/json':
          return Response.json([]);
        case '/recording-search/json':
          return Response.json([
            { artist_credit_name: known, recording_name: 'Opening', recording_mbid: id(8) },
          ]);
        case '/1/metadata/recording/':
          return Response.json({
            [id(8)]: { artist: { artists: [{ artist_mbid: id(1) }] } },
            [id(5)]: { recording: { name: 'Less' }, artist: { name: 'Beryl' } },
            [id(6)]: { recording: { name: 'Most', length: 201_000 }, artist: { name: 'Beryl' } },
            [id(7)]: { recording: { name: 'Other' }, artist: { name: 'Cedar' } },
          });
        case '/similar-artists/json':
          return Response.json([
            { artist_mbid: id(2), name: 'Pop Star', score: 900 },
            { artist_mbid: id(3), name: 'Beryl', score: 400 },
            { artist_mbid: id(4), name: 'Cedar', score: 300 },
          ]);
        case '/1/metadata/artist/':
          return Response.json([
            { artist_mbid: id(1), tag: tags('house', 'edm') },
            { artist_mbid: id(2), tag: tags('pop', 'ballad') },
            { artist_mbid: id(3), tag: tags('house', 'edm') },
            { artist_mbid: id(4), tag: tags('house') },
          ]);
      }
      assert.equal(input.pathname, `/1/lb-radio/artist/${id(1)}`);
      const heard = (recording: number, total_listen_count: number) => ({
        recording_mbid: id(recording),
        total_listen_count,
      });
      return Response.json({
        [id(2)]: [heard(9, 99)],
        [id(3)]: [heard(5, 1), heard(6, 9)],
        [id(4)]: [heard(7, 5)],
      });
    }) as typeof fetch,
    { pace: fakePace().pace },
  );
  known = 'Aster feat. Birch';
  assert.deepEqual(
    (await catalog.similar('Aster', 'Opening')).map((item) => `${item.artist} - ${item.title}`),
    ['Beryl - Most', 'Cedar - Other', 'Beryl - Less'],
  );
  known = 'Somebody Else';
  assert.deepEqual(await catalog.similar('Aster', 'Opening'), []);
  busy = 401;
  await assert.rejects(catalog.similar('Aster', 'Opening'));
  const before = calls;
  await assert.rejects(catalog.similar('Aster', 'Opening'), /resting/);
  assert.equal(calls, before, 'a service that refuses is not asked again');
});

test('ListenBrainz gets one request a second from the whole process, and is told who asks', async () => {
  const starts: { host: string; at: number; agent: string | null }[] = [];
  const clock = fakePace();
  const id = '00000000-0000-4000-8000-000000000001';
  const answer = (at: () => number) =>
    (async (input: URL, init: RequestInit) => {
      starts.push({
        host: input.hostname,
        at: at(),
        agent: new Headers(init.headers).get('user-agent'),
      });
      if (input.pathname === '/recording-search/json')
        return Response.json([
          { artist_credit_name: 'Aster', recording_name: 'Opening', recording_mbid: id },
        ]);
      return Response.json(
        input.pathname === '/1/metadata/recording/'
          ? { [id]: { artist: { artists: [{ artist_mbid: id }] } } }
          : [],
      );
    }) as typeof fetch;
  const agent = contactAgent('https://party.example', '9.9.9');
  // Every server has its own catalog, and they share the pace.
  const servers = [1, 2].map(() => new OpenCatalog(answer(clock.now), { agent, pace: clock.pace }));
  await Promise.all(servers.map((catalog) => catalog.similar('Aster', 'Opening')));
  assert.equal(starts.length, 8);
  assert.equal(new Set(starts.map((start) => start.host)).size, 2, 'both hosts count as one');
  for (let i = 1; i < starts.length; i++) assert(starts[i].at - starts[i - 1].at >= 1000);
  assert(starts.every((start) => start.agent === agent));

  // Without a given pace every catalog uses the one of this process.
  starts.length = 0;
  await Promise.all(
    [1, 2].map(() =>
      new OpenCatalog((async (input: URL, init: RequestInit) => {
        await answer(() => performance.now())(input, init);
        return Response.json([]);
      }) as typeof fetch).similar('Aster', 'Opening'),
    ),
  );
  starts.sort((a, b) => a.at - b.at);
  assert.equal(starts.length, 4);
  for (let i = 1; i < starts.length; i++) assert(starts[i].at - starts[i - 1].at >= 1000);
});

test('many lookups at once end in time, and the first ones are finished first', async (t) => {
  const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`,
    tag = { artist: [{ tag: 'house', count: 4, genre_mbid: id(9) }] };
  const run = async (lookups: number) => {
    const clock = fakePace();
    let requests = 0;
    const catalog = new OpenCatalog(
      (async (input: URL) => {
        requests++;
        await clock.wait(400);
        if (input.pathname === '/acr-lookup/json')
          return Response.json([
            { artist_credit_name: 'Aster', recording_name: 'Opening', artist_mbids: [id(1)] },
          ]);
        if (input.pathname === '/similar-artists/json')
          return Response.json([{ artist_mbid: id(2), name: 'Beryl', score: 400 }]);
        if (input.pathname === '/1/metadata/artist/')
          return Response.json([1, 2].map((n) => ({ artist_mbid: id(n), tag })));
        if (input.pathname === '/1/metadata/recording/')
          return Response.json({
            [id(5)]: { recording: { name: 'Most' }, artist: { name: 'Beryl' } },
          });
        return Response.json({ [id(2)]: [{ recording_mbid: id(5), total_listen_count: 1 }] });
      }) as typeof fetch,
      { pace: clock.pace },
    );
    const ends = await Promise.all(
      Array.from({ length: lookups }, () =>
        catalog.similar('Aster', 'Opening').then(
          (songs) => (assert.equal(songs.length, 1), { ok: true, at: clock.now() }),
          (error: Error) => (assert.match(error.message, /busy/), { ok: false, at: clock.now() }),
        ),
      ),
    );
    const found = ends.filter((end) => end.ok).length,
      last = Math.max(...ends.map((end) => end.at));
    t.diagnostic(`${lookups} at once: ${found} found, the last ended after ${last} ms`);
    assert(last <= 12_000, `${lookups} lookups took ${last} ms`);
    return { found, requests };
  };
  assert.deepEqual(await run(1), { found: 1, requests: 5 });
  assert.equal((await run(2)).found, 2);
  const crowd = await run(8);
  assert.equal(crowd.found, 2, 'the others leave the turns to those that can still be finished');
  assert(crowd.requests <= 12, `${crowd.requests} requests`);
});

test('the contact page is the own website, or the page of the project without one', () => {
  assert.equal(
    contactAgent('https://party.example/some/path?x=1', '3.0.0-alpha.9'),
    'Afterparty/3.0.0-alpha.9 ( https://party.example/support )',
  );
  for (const site of ['', 'nonsense', 'http://party.example', 'https://localhost:5173'])
    assert.match(
      contactAgent(site, '3.0.0'),
      /^Afterparty\/3\.0\.0 \( https:\/\/ap\.openworks\.no\/support \)$/,
    );
  assert(!/https:\/\/user/.test(contactAgent('https://user:pass@party.example', '3.0.0')));
});

test('an open catalog that is busy or answers with a page is left alone as long as it asks', async () => {
  const clock = fakePace();
  let answer = () => Response.json([]),
    calls = 0;
  const catalog = new OpenCatalog(
    (async () => {
      calls++;
      return answer();
    }) as typeof fetch,
    { pace: clock.pace },
  );
  const refused = async (reply: () => Response, rest: number) => {
    answer = reply;
    await assert.rejects(catalog.similar('Aster', 'Opening'), /unavailable/);
    const before = calls;
    clock.pass(rest - 2000);
    await assert.rejects(catalog.similar('Aster', 'Opening'), /resting/);
    assert.equal(calls, before, 'nothing is sent while it rests');
    clock.pass(2000);
    answer = () => Response.json([]);
    assert.deepEqual(await catalog.similar('Aster', 'Opening'), []);
    assert(calls > before);
    clock.pass(10_000);
  };
  const page = '<!doctype html><title>Just a moment</title>';
  await refused(() => new Response(page, { headers: { 'content-type': 'text/html' } }), 60_000);
  await refused(() => new Response(null, { status: 429 }), 60_000);
  await refused(
    () => new Response(null, { status: 429, headers: { 'retry-after': '300' } }),
    300_000,
  );
  await refused(
    () => new Response(null, { status: 503, headers: { 'x-ratelimit-reset-in': '9' } }),
    9_000,
  );
  await refused(
    () =>
      new Response(null, {
        status: 503,
        headers: { 'retry-after': new Date(Date.now() + 120_000).toUTCString() },
      }),
    120_000,
  );
  // The last answer of a window is used, and the next request waits for a new one.
  answer = () =>
    Response.json([], { headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset-in': '20' } });
  await assert.rejects(catalog.similar('Aster', 'Opening'), /resting/);
});

test('without the genres of the artists there is no answer to keep, instead of pop stars', async (t) => {
  const store = new Store(':memory:'),
    clock = fakePace(),
    id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`,
    tags = (tag: string) => ({ artist: [{ tag, count: 4, genre_mbid: id(9) }] });
  t.after(() => store.close());
  let guarded = true;
  const open = new OpenCatalog(
    (async (input: URL) => {
      if (input.pathname === '/ws/2/artist')
        return Response.json({ artists: [{ id: id(1), name: 'Festival DJ' }] });
      if (input.pathname === '/similar-artists/json')
        return Response.json([
          { artist_mbid: id(2), name: 'Pop Star', score: 900 },
          { artist_mbid: id(3), name: 'Beryl', score: 400 },
        ]);
      assert.equal(input.pathname, '/1/metadata/artist/');
      if (guarded) return new Response('<!doctype html><title>Just a moment</title>');
      return Response.json([
        { artist_mbid: id(1), tag: tags('house') },
        { artist_mbid: id(2), tag: tags('pop') },
        { artist_mbid: id(3), tag: tags('house') },
      ]);
    }) as typeof fetch,
    { pace: clock.pace },
  );
  const gone = (async () => new Response(null, { status: 403 })) as typeof fetch,
    catalog = new Recommendations(store, gone, open),
    find = () => catalog.relatedPerformers(['Festival DJ']);
  await assert.rejects(find());
  guarded = false;
  await assert.rejects(find(), 'the service still rests');
  clock.pass(60_000);
  assert.deepEqual(await find(), { artist: 'Festival DJ', related: ['Beryl'] });
});

test('related music found earlier is used while every catalog is away', async (t) => {
  const store = new Store(':memory:');
  const DAY = 86_400_000;
  let now = Date.UTC(2027, 0, 20),
    away = false,
    asked = 0;
  t.mock.method(Date, 'now', () => now);
  const answer = async <T>(value: T) => {
    asked++;
    if (away) throw new Error('synthetic outage');
    return value;
  };
  const open = {
    similar: () => answer([{ artist: 'Beryl', title: 'Most', duration: 200 }]),
    related: (name: string) => answer({ artist: name, related: ['Friend'] }),
  } as unknown as OpenCatalog;
  const deezer = [
    async () => new Response(null, { status: 403 }),
    // Deezer knows nothing about this song, which is no reason to forget it.
    async () => Response.json({ data: [] }),
  ];
  const seed = upload('Aster - Night Drive');
  try {
    for (const gone of deezer) {
      const catalog = new Recommendations(store, gone, open);
      away = false;
      const songs = await catalog.similar(seed);
      const performers = await catalog.relatedPerformers(['Known DJ']);
      assert.equal(songs[0].artist, 'Beryl');
      away = true;
      now += 5 * DAY;
      asked = 0;
      assert.deepEqual(await catalog.similar(seed), songs);
      assert.deepEqual(await catalog.relatedPerformers(['Known DJ']), performers);
      assert.equal(asked, 2);
      await catalog.similar(seed);
      await catalog.relatedPerformers(['Known DJ']);
      assert.equal(asked, 2, 'the outage does not make every pick ask again');
      now += 6 * 60_000;
      assert.deepEqual(await catalog.similar(seed), songs);
      assert.equal(asked, 3, 'it is tried again after a while');
      now += 10 * DAY;
      const late = await catalog.similar(seed).catch(() => []);
      assert.deepEqual(late, [], 'two weeks is old enough');
      const nobody = await catalog.relatedPerformers(['Known DJ']).catch(() => null);
      assert.equal(nobody, null);
      away = false;
      now += 61_000;
      assert.deepEqual(await catalog.relatedPerformers(['Known DJ']), performers);
    }
  } finally {
    store.close();
  }
});

test('Spotify artist links give their songs, and a used-up allowance is respected', async () => {
  const id = 'A'.repeat(22);
  assert.deepEqual(spotifyRef(`https://open.spotify.com/intl-no/artist/${id}?si=1`), {
    kind: 'artist',
    id,
  });
  let status = 200,
    calls = 0;
  const catalog = new SpotifyCatalog('id', 'secret', (async (input: URL | string) => {
    const url = new URL(String(input));
    if (url.hostname === 'accounts.spotify.com')
      return Response.json({ access_token: 't', expires_in: 3600 });
    calls++;
    if (status === 429) return new Response('{}', { status, headers: { 'retry-after': '7200' } });
    if (url.pathname === `/v1/artists/${id}`) return Response.json({ name: 'Aster' });
    assert.equal(url.pathname, '/v1/search');
    const credit = (name: string, artist: string) => ({
      name,
      artists: [{ id: artist, name: 'Aster' }],
      duration_ms: 200_000,
    });
    return Response.json({
      tracks: { items: [credit('One', id), credit('Fake', 'B'.repeat(22)), credit('ONE', id)] },
    });
  }) as typeof fetch);
  assert.deepEqual(
    (await catalog.load('artist', id, 50)).map((item) => item.title),
    ['One'],
  );
  assert.equal(calls, 2);
  await catalog.load('artist', id, 50);
  assert.equal(calls, 2, 'the same list again costs nothing');
  status = 429;
  await assert.rejects(catalog.load('playlist', id, 50), /Try again in 2 hours/);
  await assert.rejects(catalog.load('playlist', id, 50), /Try again in 2 hours/);
  assert.equal(calls, 3);
});

test('a song YouTube does not have is taken from the artist page on Audius only', async () => {
  const store = new Store(':memory:'),
    providers = new Providers(store, {});
  const enriched: string[] = [];
  providers.search = async (query) => (query.includes('Known') ? [upload('Aster - Known')] : []);
  providers.spotifyCatalog.enrich = async (input) => {
    enriched.push(input.title);
    return input;
  };
  providers.spotify = async () => [
    { id: '1', title: 'Known', artist: 'Aster', duration: 200 },
    { id: '2', title: 'Night Drive', artist: 'Aster', duration: 200 },
    { id: '3', title: 'Copied', artist: 'Aster', duration: 200 },
  ];
  providers.audius = {
    search: async (query: string) =>
      query.includes('Night Drive')
        ? [audiusTrack(song())!]
        : [audiusTrack(song({ title: 'Aster - Copied', user: { name: 'A Fan' } }))!],
  } as never;
  try {
    let left = [0, 0];
    const found = await providers.resolve(
      `https://open.spotify.com/album/${'A'.repeat(22)}`,
      undefined,
      undefined,
      { skipped: (without, unchecked) => (left = [without, unchecked]) },
    );
    assert.deepEqual(
      found.map((track) => [track.title, track.source ?? 'youtube']),
      [
        ['Aster - Known', 'youtube'],
        ['Night Drive', 'audius'],
      ],
    );
    assert.deepEqual(left, [1, 0]);
    assert(!enriched.includes('Known'), 'a song found by name costs no Spotify request');
    const source = await providers.stream(found[1], new AbortController().signal, 'startup');
    assert.equal(source.url, audiusStream('aB1'));
  } finally {
    store.close();
  }
});

test('songs from a listener’s own Spotify list are matched without asking Spotify', async () => {
  const store = new Store(':memory:'),
    providers = new Providers(store, {});
  providers.spotifyCatalog.enrich = async () => assert.fail('no Spotify request is needed');
  providers.search = async (query) =>
    query.includes('NOABC2000001') ? [upload('Aster - First')] : [];
  const good = {
    id: 'A'.repeat(22),
    isrc: 'NOABC2000001',
    title: 'First',
    artist: 'Aster',
    artists: ['Aster'],
    duration: 200,
  };
  try {
    const songs = listedSongs([good, { ...good, title: '' }, null, { ...good, artists: 'Aster' }])!;
    assert.deepEqual(songs, [good]);
    const result = await providers.importPlaylist(songs, new AbortController().signal);
    assert.deepEqual(
      result.videos.map((video) => video.title),
      ['Aster - First'],
    );
  } finally {
    store.close();
  }
  assert.equal(listedSongs(Array(201).fill(good)), null);
  assert.equal(listedSongs('x'), null);
});

test('radio still works when Deezer is gone, and does not ask again for every pick', async () => {
  const store = new Store(':memory:');
  const asked: string[] = [];
  const open = {
    similar: async () => {
      asked.push('similar');
      return [];
    },
    related: async (name: string) =>
      name === 'Known DJ' ? { artist: name, related: ['Friend'] } : null,
  } as unknown as OpenCatalog;
  const gone = async () => new Response(null, { status: 403 });
  const catalog = new Recommendations(store, gone, open);
  try {
    assert.deepEqual(await catalog.relatedPerformers(['Some Festival', 'Known DJ']), {
      artist: 'Known DJ',
      related: ['Friend'],
    });
    const seed = upload('Aster - Night Drive');
    assert.deepEqual(await catalog.similar(seed), []);
    assert.deepEqual(await catalog.similar(seed), []);
    assert.equal(asked.length, 1);
  } finally {
    store.close();
  }
});
