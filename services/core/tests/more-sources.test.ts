import assert from 'node:assert/strict';
import test from 'node:test';
import { appleRef, loadApple } from '../src/apple-music.ts';
import { Audius, audiusStream, audiusTrack, audiusUrl } from '../src/audius.ts';
import { OpenCatalog } from '../src/open-catalog.ts';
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

test('the open catalog follows style, not only fame, and mixes the artists', async () => {
  const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
  const tags = (...names: string[]) => ({
    artist: names.map((tag) => ({ tag, count: 4, genre_mbid: id(9) })),
  });
  let known = 'Aster';
  let busy = 0;
  let calls = 0;
  const catalog = new OpenCatalog((async (input: URL) => {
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
  }) as typeof fetch);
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
    const seed = { ...audiusTrack(song)!, source: 'youtube' as const };
    assert.deepEqual(await catalog.similar(seed), []);
    assert.deepEqual(await catalog.similar(seed), []);
    assert.equal(asked.length, 1);
  } finally {
    store.close();
  }
});
