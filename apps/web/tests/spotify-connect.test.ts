import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPlaylistImport } from '../src/lib/library/playlist-import-client.ts';
import {
  SpotifyAccount,
  SpotifyExpired,
  songOf,
  spotifyRequest,
} from '../src/lib/library/spotify-connect.ts';

const id = 'a'.repeat(32);
const entry = (name: string, extra: object = {}) => ({
  name,
  type: 'track',
  id: 'B'.repeat(22),
  artists: [{ name: 'Aster' }, { name: 'Birch' }],
  duration_ms: 201_000,
  external_ids: { isrc: 'NOABC2000001' },
  ...extra,
});

test('the sign-in address carries a challenge and never the secret behind it', async () => {
  const asked = await spotifyRequest(id, 'https://site.example');
  const url = new URL(asked.url);
  assert.equal(url.origin, 'https://accounts.spotify.com');
  assert.equal(url.searchParams.get('redirect_uri'), 'https://site.example/spotify');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert(!asked.url.includes(asked.verifier));
  assert(asked.verifier.length >= 43 && asked.verifier.length <= 128);
  assert.notEqual(asked.state, (await spotifyRequest(id, 'https://site.example')).state);
});

type Answer = (url: URL, init: RequestInit | undefined, times: number) => unknown;
/** A Spotify that answers by path. A number is a status, and a function sees the request. */
async function connect(paths: Record<string, unknown>, tokens: unknown[] = []) {
  const asked: string[] = [];
  const request = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input)),
      name = `${init?.method ?? 'GET'} ${url.pathname.replace('/v1/', '')}`;
    asked.push(name);
    if (url.pathname === '/api/token') {
      const sent = init?.body as URLSearchParams;
      assert.equal(sent.get('client_secret'), null);
      const next = tokens.length ? tokens.shift() : { access_token: 'synthetic', expires_in: 3600 };
      return typeof next === 'number'
        ? new Response('{}', { status: next })
        : Response.json({ ...(next as object), sent: sent.get('grant_type') });
    }
    assert.equal(url.origin, 'https://api.spotify.com');
    const known = paths[name];
    const answer =
      typeof known === 'function'
        ? (known as Answer)(url, init, asked.filter((one) => one === name).length)
        : known;
    assert.notEqual(answer, undefined, name);
    const status = (answer as { status?: number }).status;
    if (status) return new Response(JSON.stringify(answer), { status });
    return typeof answer === 'number'
      ? new Response(answer === 204 ? null : '{}', { status: answer })
      : Response.json(answer);
  }) as typeof fetch;
  const account = await SpotifyAccount.open(
    id,
    await spotifyRequest(id, 'https://s.example'),
    'once',
    request,
    1,
  );
  return { account, asked };
}

test('own and followed lists are read, and the closed ones Spotify makes are left out', async () => {
  const { account } = await connect({
    'GET me': { id: 'me' },
    'GET me/playlists': {
      items: [
        {
          id: 'mine',
          name: 'Mine',
          owner: { id: 'me' },
          items: { total: 3 },
          images: [
            { url: 'https://i.scdn.co/image/large', width: 640 },
            { url: 'https://i.scdn.co/image/middle', width: 300 },
            { url: 'https://i.scdn.co/image/small', width: 60 },
          ],
        },
        null,
        { id: 'theirs', name: 'Theirs', owner: { id: 'you' }, images: null },
        { id: 'closed', name: 'Discover', owner: { id: 'spotify' } },
        {
          id: 'odd',
          name: 'Odd',
          owner: { id: 'you' },
          images: [{ url: 'https://evil.example/x' }],
        },
      ],
    },
    'GET me/albums': {
      items: [{ album: { id: 'record', name: 'Record', artists: [{ name: 'Aster' }] } }],
    },
  });
  assert.deepEqual(await account.lists(), [
    {
      kind: 'playlist',
      id: 'mine',
      name: 'Mine',
      note: '3 songs',
      mine: true,
      image: 'https://i.scdn.co/image/middle',
    },
    { kind: 'playlist', id: 'theirs', name: 'Theirs', note: 'Playlist', mine: false },
    { kind: 'playlist', id: 'odd', name: 'Odd', note: 'Playlist', mine: false },
  ]);
  assert.deepEqual(await account.albums(), [
    { kind: 'album', id: 'record', name: 'Record', note: 'Aster', mine: true },
  ]);
});

test('songs come from lists, albums, favorites and what was played', async () => {
  const same = 'C'.repeat(22);
  let range = '';
  const { account } = await connect({
    'GET playlists/mine/items': (url: URL) =>
      url.searchParams.get('offset')
        ? { items: [{ item: entry('Second page') }] }
        : {
            items: [{ item: entry('First') }, null, { item: entry('Local', { is_local: true }) }],
            next: 'https://api.spotify.com/v1/playlists/mine/items?offset=50',
          },
    'GET albums/record/tracks': { items: [entry('Opening', { external_ids: undefined })] },
    'GET me/top/tracks': (url: URL) => {
      range = url.searchParams.get('time_range') ?? '';
      return { items: [entry('Favorite')] };
    },
    'GET me/player/recently-played': {
      items: [
        { track: entry('Again') },
        { track: entry('Other', { id: same }) },
        { track: entry('Again') },
      ],
    },
    'GET me/player/currently-playing': (_: URL, __: RequestInit, times: number) =>
      times === 1 ? 204 : { item: entry('Right now') },
  });
  const titles = async (source: Parameters<typeof account.songs>[0]) =>
    (await account.songs(source)).songs.map((song) => song.title);
  assert.deepEqual(await titles({ kind: 'playlist', id: 'mine' }), ['First', 'Second page']);
  assert.deepEqual(await titles({ kind: 'album', id: 'record' }), ['Opening']);
  assert.deepEqual(await titles({ kind: 'month' }), ['Favorite']);
  assert.equal(range, 'short_term');
  await titles({ kind: 'year' });
  assert.equal(range, 'long_term');
  assert.deepEqual(await titles({ kind: 'recent' }), ['Again', 'Other']);
  assert.deepEqual(await titles({ kind: 'now' }), []);
  assert.deepEqual(await titles({ kind: 'now' }), ['Right now']);
});

test('an ended access is renewed once for all, and a refused renewal ends the sign-in', async () => {
  let valid = 'second';
  const { account, asked } = await connect(
    {
      'GET me/tracks': (_: URL, init: RequestInit) =>
        new Headers(init.headers).get('authorization') === `Bearer ${valid}`
          ? { items: [{ track: entry('Liked') }] }
          : 401,
    },
    [
      { access_token: 'first', expires_in: 3600, refresh_token: 'one' },
      { access_token: 'second', expires_in: 3600 },
      503,
      400,
    ],
  );
  const both = await Promise.all([
    account.songs({ kind: 'liked' }),
    account.songs({ kind: 'liked' }),
  ]);
  assert.deepEqual(
    both.map(({ songs }) => songs.length),
    [1, 1],
  );
  assert.equal(asked.filter((name) => name.endsWith('/api/token')).length, 2);
  valid = 'none';
  await assert.rejects(account.songs({ kind: 'liked' }), /could not be reached/);
  await assert.rejects(account.songs({ kind: 'liked' }), SpotifyExpired);
});

test('too many at once waits a little, and a used-up allowance is not asked again', async () => {
  const { account, asked } = await connect({
    'GET me/tracks': (_: URL, __: RequestInit, times: number) =>
      times < 3 ? 429 : { items: [{ track: entry('Liked') }] },
    'GET me/albums': 429,
    'GET search': { error: { status: 429, reason: 'QUOTA_EXCEEDED' }, status: 429 },
    'GET me/top/tracks': 403,
  });
  const count = (name: string) => asked.filter((one) => one === name).length;
  assert.equal((await account.songs({ kind: 'liked' })).songs.length, 1);
  await assert.rejects(account.albums(), /takes no more requests/);
  assert.equal(count('GET me/albums'), 4);
  await assert.rejects(account.search('x'), /takes no more requests/);
  assert.equal(count('GET search'), 1);
  await assert.rejects(account.songs({ kind: 'month' }), /Ask the owner/);
});

test('a list that is longer than can be sent on says so', async () => {
  const { account } = await connect({
    'GET playlists/long/items': {
      items: Array.from({ length: 50 }, () => ({ item: entry('One of many') })),
      next: 'https://api.spotify.com/v1/playlists/long/items?offset=50',
    },
  });
  const { songs, more } = await account.songs({ kind: 'playlist', id: 'long' });
  assert.deepEqual([songs.length, more], [200, true]);
});

test('nothing more is asked or written after the account is closed', async () => {
  const { account, asked } = await connect({ 'POST me/playlists': { id: 'fresh' } });
  account.close();
  await assert.rejects(account.makeList('Friday', ['F'.repeat(22)]), SpotifyExpired);
  assert.equal(asked.length, 1);
});

test('an evening is saved as a private list, a hundred songs at a time', async () => {
  const sent: { [key: string]: unknown }[] = [];
  const keep = (answer: unknown) => (_: URL, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    return answer;
  };
  const { account } = await connect({
    'POST me/playlists': keep({ id: 'fresh' }),
    'POST playlists/fresh/items': keep({ snapshot_id: 'x' }),
  });
  const ids = Array.from({ length: 101 }, (_, at) => String(at).padStart(22, 'D'));
  assert.equal(await account.makeList('Friday', ids), 'https://open.spotify.com/playlist/fresh');
  assert.equal(sent[0].name, 'Friday');
  assert.equal(sent[0].public, false);
  assert.deepEqual(
    sent.slice(1).map((body) => (body.uris as string[]).length),
    [100, 1],
  );
  assert.equal((sent[1].uris as string[])[0], `spotify:track:${ids[0]}`);
});

test('a song is liked and taken out again by its own address', async () => {
  const seen: string[] = [];
  const note = (answer: unknown) => (url: URL, init: RequestInit) => {
    seen.push(`${init.method} ${url.searchParams.get('uris')}`);
    return answer;
  };
  const { account } = await connect({
    'PUT me/library': note(200),
    'DELETE me/library': note(200),
    'GET me/library/contains': note([true]),
  });
  const song = 'E'.repeat(22);
  await account.like(song, true);
  await account.like(song, false);
  assert.equal(await account.isLiked(song), true);
  assert.deepEqual(
    seen,
    ['PUT', 'DELETE', 'GET'].map((method) => `${method} spotify:track:${song}`),
  );
});

test('a chosen list goes to the importer as names only', async () => {
  const sent: Record<string, unknown>[] = [];
  const client = createPlaylistImport({
    fetch: (async (_input: unknown, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return Response.json({
        id: '00000000-0000-4000-8000-000000000001',
        status: 'done',
        source: 'spotify',
        videos: [],
        skipped: 0,
        limited: false,
      });
    }) as typeof fetch,
  });
  let source = '';
  client.subscribe((state) => (source = state.sourceUrl));
  const song = songOf(entry('First'))!;
  await client.loadSongs([song], 'https://open.spotify.com/playlist/mine');
  assert.deepEqual(sent, [{ action: 'start', songs: [song] }]);
  assert.equal(song.artist, 'Aster, Birch');
  assert.equal(source, 'https://open.spotify.com/playlist/mine');
  client.destroy();
});
