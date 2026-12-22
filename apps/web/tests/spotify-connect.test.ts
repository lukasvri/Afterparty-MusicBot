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

test('own lists and their songs are read, and lists of others are left out', async () => {
  let status = 200;
  const request = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname === '/api/token') {
      const sent = init?.body as URLSearchParams;
      assert.equal(sent.get('code'), 'once');
      assert.equal(sent.get('client_secret'), null);
      return Response.json({ access_token: 'synthetic', expires_in: 3600 });
    }
    assert.equal(url.origin, 'https://api.spotify.com');
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer synthetic');
    if (status !== 200) return new Response('{}', { status });
    if (url.pathname === '/v1/me') return Response.json({ id: 'me' });
    if (url.pathname === '/v1/me/playlists')
      return Response.json({
        items: [
          { id: 'mine', name: 'Mine', owner: { id: 'me' }, items: { total: 3 } },
          { id: 'theirs', name: 'Theirs', owner: { id: 'you' } },
          { id: 'ours', name: 'Ours', owner: { id: 'you' }, collaborative: true },
        ],
      });
    if (url.searchParams.get('offset'))
      return Response.json({ items: [{ item: entry('Second page') }] });
    return Response.json({
      items: [{ item: entry('First') }, null, { item: entry('Local', { is_local: true }) }],
      next: 'https://api.spotify.com/v1/playlists/mine/items?offset=50',
    });
  }) as typeof fetch;
  const account = await SpotifyAccount.open(
    id,
    await spotifyRequest(id, 'https://s.example'),
    'once',
    request,
  );
  assert.deepEqual(
    (await account.lists()).map((list) => [list.id, list.count]),
    [
      ['mine', 3],
      ['ours', 0],
    ],
  );
  assert.deepEqual(
    (await account.songs('mine')).map((song) => song.title),
    ['First', 'Second page'],
  );
  status = 401;
  await assert.rejects(account.lists(), SpotifyExpired);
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
