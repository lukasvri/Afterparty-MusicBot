import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Providers } from '../src/providers.ts';
import { Store } from '../src/store.ts';
import { YouTubeSearch, youtubeSearchEntries } from '../src/youtube-search.ts';

const id = (n: number) => 'video' + String(n).padStart(6, '0');
const video = (n: number, title: string, artist: string, length = '3:20', extra = {}) => ({
  videoRenderer: {
    videoId: id(n),
    title: { runs: [{ text: title }] },
    ownerText: { runs: [{ text: artist }] },
    ...(length ? { lengthText: { simpleText: length } } : {}),
    ...extra,
  },
});
const page = (items: unknown[]) =>
  `<!DOCTYPE html><html lang="en"><script nonce="x">var ytInitialData = ${JSON.stringify({
    contents: {
      twoColumnSearchResultsRenderer: {
        primaryContents: {
          sectionListRenderer: { contents: [{ itemSectionRenderer: { contents: items } }] },
        },
      },
    },
  })};</script><script>other()</script></html>`;

test('a result page gives songs in order without adverts, shelves and premieres', () => {
  const live = {
    thumbnailOverlays: [{ thumbnailOverlayTimeStatusRenderer: { style: 'LIVE' } }],
  };
  const entries = youtubeSearchEntries(
    page([
      { adSlotRenderer: video(90, 'Advert', 'Seller') },
      video(1, 'Artist A & B; "Quoted"', 'Channel', '1:11:45'),
      { shelfRenderer: { content: { items: [video(91, 'Watched before', 'Other')] } } },
      video(2, 'Radio stream', 'Channel', '', live),
      video(3, 'Later', 'Channel', '', { upcomingEventData: { startTime: '1' } }),
      video(1, 'Again', 'Channel'),
      { videoRenderer: { videoId: 'bad' } },
    ]),
  );
  assert.deepEqual(entries, [
    { id: id(1), title: 'Artist A & B; "Quoted"', artist: 'Channel', duration: 4305, live: false },
    { id: id(2), title: 'Radio stream', artist: 'Channel', duration: 0, live: true },
  ]);
  for (const changed of ['', '<html></html>', page([]).replace('twoColumn', 'three')])
    assert.deepEqual(youtubeSearchEntries(changed), []);
});

test('searches are shared and remembered, and a refusal leaves YouTube alone for a while', async () => {
  let now = 1_000_000,
    answer = () => new Response(page([video(1, 'Song', 'Artist')]));
  const asked: URL[] = [];
  const search = new YouTubeSearch(
    async (input) => {
      asked.push(new URL(String(input)));
      return answer();
    },
    () => now,
  );
  const [first, second] = await Promise.all([
    search.find('Fred & again'),
    search.find('fred & AGAIN '),
  ]);
  assert.equal(first[0].id, id(1));
  assert.deepEqual(second, first);
  await search.find('fred & again');
  assert.equal(asked.length, 1);
  assert.equal(asked[0].origin + asked[0].pathname, 'https://www.youtube.com/results');
  assert.equal(asked[0].searchParams.get('search_query'), 'fred & again');

  answer = () => new Response(null, { status: 302, headers: { Location: 'https://example.com/' } });
  await assert.rejects(search.find('another'));
  answer = () => new Response(page([video(2, 'Other', 'Artist')]));
  now += 9 * 60_000;
  await assert.rejects(search.find('another'), 'no new question during the pause');
  assert.equal(asked.length, 2);
  now += 2 * 60_000;
  assert.equal((await search.find('another'))[0].id, id(2));
});

function providers(items: unknown[] | null) {
  const store = new Store(':memory:');
  const p = new Providers(store, { YOUTUBE_API_KEY: 'synthetic' });
  p.searchPage = new YouTubeSearch(async () =>
    items ? new Response(page(items)) : new Response(null, { status: 429 }),
  );
  const calls: string[] = [];
  p.youtube = (async (path: string, params: Record<string, string>) => {
    calls.push(path);
    if (path === 'search') return { items: [{ id: { videoId: id(7) } }] };
    return {
      items: params.id.split(',').map((videoId) => ({
        id: videoId,
        snippet: {
          title: 'Song ' + videoId,
          channelTitle: 'Artist',
          description: '',
          categoryId: '10',
          liveBroadcastContent: 'none',
        },
        contentDetails: { duration: 'PT3M20S' },
        status: { embeddable: true },
      })),
    };
  }) as never;
  return { p, store, calls };
}

test('an ordinary search saves the small daily search quota and uses it only as a reserve', async () => {
  for (const musicOnly of [false, true]) {
    const t = providers([
      video(1, 'One', 'Artist'),
      video(2, 'Two', 'Artist'),
      video(3, 'Three', 'Artist'),
    ]);
    const found = await t.p.search('artist', 2, musicOnly);
    assert.deepEqual(found.map((track) => track.id).sort(), [id(1), id(2)]);
    assert.deepEqual(t.calls, ['videos']);
    t.store.close();
  }
  for (const items of [null, []]) {
    const t = providers(items);
    assert.deepEqual(
      (await t.p.search('artist', 2)).map((track) => track.id),
      [id(7)],
    );
    assert.deepEqual(t.calls, ['search', 'videos']);
    t.store.close();
  }
});

test('a search cancelled while the page loads asks nobody else', async () => {
  const t = providers([]);
  let release = () => {};
  t.p.searchPage = new YouTubeSearch(
    () => new Promise((resolve) => (release = () => resolve(new Response(null, { status: 503 })))),
  );
  const controller = new AbortController(),
    search = t.p.search('artist', 2, false, controller.signal);
  await new Promise((resolve) => setImmediate(resolve));
  controller.abort();
  await assert.rejects(search);
  release();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(t.calls, []);
  t.store.close();
});

test('suggestions come straight from the result page, ranked, with search as a reserve', async () => {
  const t = providers([
    video(1, 'Levels (Slowed)', 'Someone'),
    video(2, 'Avicii - Levels', 'Avicii'),
    video(3, 'Levels', 'Avicii', '3:20', { badges: [] }),
  ]);
  const names = (await t.p.suggest('avicii levels', 2)).map((track) => track.id);
  assert.deepEqual([...names].sort(), [id(2), id(3)]);
  assert.deepEqual(t.calls, []);
  t.store.close();
  const reserve = providers(null);
  assert.deepEqual(
    (await reserve.p.suggest('avicii levels', 2)).map((track) => track.id),
    [id(7)],
  );
  reserve.store.close();
});
