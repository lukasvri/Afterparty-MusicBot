// A synthetic Spotify account in a synthetic room. Nothing here reaches Spotify.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Page } from 'playwright';
import { openRoom, origin, songs } from './room-fixture.ts';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization,content-type',
  'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE',
};
const track = (title: string, artist: string, duration: number, letter: string) => ({
  id: letter.repeat(22),
  type: 'track',
  name: title,
  artists: [{ name: artist }],
  duration_ms: duration * 1000,
});
const catalog = [
  track('Opening the night', 'Synthetic Signals', 540, 'A'),
  track('Afterglow', 'Neon Coast', 634, 'B'),
  track('Undertow', 'Glass Harbour', 224, 'C'),
];
const lists = Array.from({ length: 14 }, (_, at) => ({
  id: `list${at}`,
  name: ['Friday kitchen', 'Late drive home with everyone in the car', 'Winter'][at] ?? `Mix ${at}`,
  owner: { id: at === 13 ? 'friend' : 'me' },
  items: { total: 20 + at },
  images: [{ url: `https://i.scdn.co/image/${at}`, width: 300 }],
}));

/** Turns the connection on in the page, as the owner's setting does, and answers as Spotify. */
async function withSpotify(page: Page) {
  const calls: { call: string; body: Record<string, unknown> | null }[] = [];
  const state = { ended: false, liked: false };
  await page.addInitScript(() => {
    window.open = ((address: string) => {
      const channel = new BroadcastChannel('afterparty-spotify');
      channel.postMessage({ state: new URL(address).searchParams.get('state'), code: 'once' });
      return window;
    }) as typeof window.open;
  });
  await page.route(`${origin}/?room=*`, async (route) => {
    const response = await route.fetch();
    const html = await response.text();
    assert(html.includes('spotifyClientId:'), 'the page no longer carries the setting');
    const policy = response.headers()['content-security-policy'];
    await route.fulfill({
      response,
      headers: {
        ...response.headers(),
        'content-security-policy': policy.replace(
          'connect-src ',
          'connect-src https://accounts.spotify.com https://api.spotify.com ',
        ),
      },
      body: html.replace(/spotifyClientId:(?:null|"\w+")/, `spotifyClientId:"${'a'.repeat(32)}"`),
    });
  });
  await page.route('https://i.scdn.co/**', (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><rect width="300" height="300" fill="#7a4cc2"/></svg>',
    }),
  );
  await page.route('https://accounts.spotify.com/api/token', (route) =>
    state.ended
      ? route.fulfill({ status: 400, headers: cors, json: {} })
      : route.fulfill({
          headers: cors,
          json: { access_token: 'synthetic', expires_in: 3600, refresh_token: 'next' },
        }),
  );
  await page.route('https://api.spotify.com/v1/**', (route) => {
    const request = route.request(),
      url = new URL(request.url()),
      path = url.pathname.replace('/v1/', '');
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const call = `${request.method()} ${path}`;
    calls.push({ call, body: request.postDataJSON() as Record<string, unknown> | null });
    if (state.ended) return route.fulfill({ status: 401, headers: cors, json: {} });
    const words = (url.searchParams.get('q') ?? '').toLowerCase();
    const answers: Record<string, unknown> = {
      'GET me': { id: 'me' },
      'GET me/playlists': { items: lists },
      'GET me/albums': {
        items: [{ album: { id: 'record', name: 'Glass', artists: [{ name: 'Glass Harbour' }] } }],
      },
      'GET me/top/tracks': { items: catalog },
      'GET search': {
        tracks: { items: catalog.filter((song) => words.includes(song.name.toLowerCase())) },
      },
      'GET me/library/contains': [state.liked],
      'PUT me/library': '',
      'DELETE me/library': '',
      'POST me/playlists': { id: 'fresh' },
      'POST playlists/fresh/items': { snapshot_id: 'one' },
    };
    const known = call in answers;
    return route.fulfill({
      status: known ? 200 : 404,
      headers: cors,
      json: known ? answers[call] : {},
    });
  });
  await page.route('**/api/playlists', (route) => {
    calls.push({ call: 'import', body: route.request().postDataJSON() });
    return route.fulfill({
      json: {
        id: '12345678-1234-1234-1234-123456789abc',
        status: 'done',
        source: 'spotify',
        videos: [songs[5]],
        skipped: 0,
        limited: false,
        total: 3,
      },
    });
  });
  return { calls, state };
}

for (const [width, height] of [
  [1440, 900],
  [390, 844],
  [844, 390],
] as const)
  test(`a Spotify account gives songs, takes an evening and likes a song at ${width}px`, async (t) => {
    let spotify!: Awaited<ReturnType<typeof withSpotify>>;
    const { page, errors } = await openRoom(t, {
      width,
      height,
      host: true,
      touch: width < 900,
      before: async (opened) => {
        spotify = await withSpotify(opened);
      },
    });
    const made = (call: string) => spotify.calls.filter((one) => one.call === call);
    const like = page.getByRole('button', { name: 'Add to Liked Songs on Spotify', exact: true });
    await page.getByRole('button', { name: 'Library & playlists', exact: true }).click();
    const area = page.getByRole('region', { name: 'Spotify', exact: true });
    await area.getByRole('button', { name: 'Connect Spotify', exact: true }).waitFor();
    assert.equal(await like.count(), 0, 'nothing about Spotify in the player before it is wanted');
    await area.getByRole('button', { name: 'Connect Spotify', exact: true }).click();

    await area.getByRole('button', { name: /^Friday kitchen/ }).waitFor();
    assert.equal(await area.getByRole('button', { name: /^Mix 13/ }).count(), 0);
    await area.getByRole('button', { name: /^Followed/ }).click();
    await area.getByRole('button', { name: /^Mix 13/ }).waitFor();
    await area.getByRole('button', { name: /^Albums/ }).click();
    await area.getByRole('button', { name: /^Glass/ }).waitFor();
    await area.getByRole('button', { name: /^Your playlists/ }).click();
    await area.getByRole('searchbox').fill('late drive');
    assert.equal(await area.getByRole('listitem').count(), 1);
    await area.getByRole('searchbox').fill('');
    if (process.env.SHOTS) {
      await area.evaluate((element) => element.scrollIntoView({ block: 'start' }));
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${process.env.SHOTS}/spotify-${width}.png` });
    }
    assert(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      'no sideways scrolling',
    );

    await area.getByRole('button', { name: 'Top this month', exact: true }).click();
    await page.getByRole('checkbox', { name: /^Undertow/ }).waitFor();
    assert.equal((made('import')[0].body?.songs as unknown[]).length, 3);
    await page.getByRole('link', { name: 'Open Spotify ↗', exact: true }).waitFor();

    const save = page.getByRole('button', {
      name: 'Save played and queued songs to Spotify',
      exact: true,
    });
    await save.click();
    await page.getByText('3 songs saved in a private playlist.').waitFor();
    assert.deepEqual(made('POST me/playlists')[0].body?.public, false);
    assert.deepEqual(
      made('POST playlists/fresh/items')[0].body?.uris,
      ['A', 'B', 'C'].map((letter) => `spotify:track:${letter.repeat(22)}`),
    );
    await page.getByText('4 not found on Spotify', { exact: true }).waitFor();

    const searches = made('GET search').length;
    await like.click();
    await page
      .getByText('Added to Liked Songs: Opening the night, Synthetic Signals', { exact: true })
      .waitFor();
    const said = await page.getByText('Added to Liked Songs: Opening').evaluate((node) => {
      const own = node.getBoundingClientRect(),
        video = document.querySelector('.audio-stage')!.getBoundingClientRect();
      const x = own.x + own.width / 2;
      node.style.pointerEvents = 'auto';
      const seen = [own.top + 6, own.bottom - 6].every((y) =>
        node.contains(document.elementFromPoint(x, y)),
      );
      node.style.pointerEvents = '';
      return { seen, underVideo: own.top >= video.bottom - 1 };
    });
    assert.deepEqual(said, { seen: true, underVideo: true });
    if (process.env.SHOTS)
      await page.screenshot({ path: `${process.env.SHOTS}/spotify-like-${width}.png` });
    await page
      .getByRole('button', { name: 'Remove from Liked Songs on Spotify', exact: true })
      .click();
    await page.getByText('Removed from Liked Songs: Opening the night').waitFor();
    assert.deepEqual([made('PUT me/library').length, made('DELETE me/library').length], [1, 1]);
    assert.equal(made('GET search').length, searches, 'a song that was found is not asked again');

    // Another account on the same page: what was true of the first one is not used, and a song
    // that was liked long ago is left alone.
    await area.getByRole('button', { name: 'Disconnect', exact: true }).click();
    spotify.state.liked = true;
    await area.getByRole('button', { name: 'Connect Spotify', exact: true }).click();
    await like.click();
    await page.getByText('Already in Liked Songs: Opening the night').waitFor();
    assert.deepEqual([made('PUT me/library').length, made('DELETE me/library').length], [1, 1]);

    spotify.state.ended = true;
    await area.getByRole('button', { name: 'Liked songs', exact: true }).click();
    await area
      .getByText('The Spotify sign-in has ended. Connect again.', { exact: true })
      .waitFor();
    await area.getByRole('button', { name: 'Connect Spotify', exact: true }).waitFor();
    assert.equal(await like.count(), 0);
    assert.deepEqual(errors, []);
  });
