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

  const refuse = () =>
    new Response(null, { status: 302, headers: { Location: 'https://example.com/' } });
  answer = refuse;
  await assert.rejects(search.find('another'));
  assert.equal(search.refused, true);
  now += 29 * 60_000;
  await assert.rejects(search.find('another'), 'no new question during the pause');
  assert.equal(asked.length, 2);
  now += 2 * 60_000;
  assert.equal(search.refused, false);
  await assert.rejects(search.find('another'));
  now += 50 * 60_000;
  await assert.rejects(search.find('another'), 'the second pause is twice as long');
  assert.equal(asked.length, 3);
  answer = () => new Response(page([video(2, 'Other', 'Artist')]));
  now += 11 * 60_000;
  assert.equal((await search.find('another'))[0].id, id(2));
});

test('an ordinary failure cannot shorten the pause after a refusal', async () => {
  let now = 1_000_000,
    asked = 0;
  const answers: ((response: Response) => void)[] = [];
  const search = new YouTubeSearch(
    () => {
      asked++;
      return new Promise((resolve) => answers.push(resolve));
    },
    () => now,
  );
  const results = Promise.allSettled([
    search.find('one'),
    search.find('two'),
    search.find('three'),
  ]);
  answers[0](new Response(null, { status: 429 }));
  answers[1](new Response(null, { status: 429 }));
  await new Promise((resolve) => setImmediate(resolve));
  answers[2](new Response(null, { status: 503 }));
  assert((await results).every((result) => result.status === 'rejected'));
  now += 29 * 60_000;
  await assert.rejects(search.find('four'));
  assert.equal(asked, 3);
  now += 2 * 60_000;
  const later = search.find('four');
  answers[3](new Response(page([video(1, 'Song', 'Artist')])));
  assert.equal((await later).length, 1, 'refusals together count once');
});

test('the whole process shares a small allowance, kept for what people ask for', async () => {
  let now = 1_900_000_000_000,
    asked = 0;
  const search = new YouTubeSearch(
    async () => {
      asked++;
      return new Response(page([video(1, 'Song', 'Artist')]));
    },
    () => now,
  );
  const ask = async (use: 'search' | 'radio' | 'typing', times: number) => {
    const before = asked;
    for (let i = 0; i < times; i++) await search.find(use + now + i, use).catch(() => {});
    return asked - before;
  };
  assert.equal(await ask('typing', 20), 4);
  assert.equal(await ask('radio', 20), 1);
  assert.equal(await ask('search', 20), 3);
  now += 60_000;
  assert.equal(await ask('typing', 20), 0);
  assert.equal(await ask('search', 20), 2);
  now += 24 * 3600_000;
  assert.equal(await ask('search', 20), 8, 'a quiet day saves up no more than one burst');
  await assert.rejects(search.find('x'.repeat(201)));
  now -= 48 * 3600_000;
  assert.equal(await ask('search', 1), 0);
  now += 30_000;
  assert.equal(await ask('search', 1), 1, 'a clock set back does not stop the refill');
});

test('a changed page is noticed instead of being downloaded for every search', async () => {
  let asked = 0;
  const search = new YouTubeSearch(async () => {
    asked++;
    return new Response('<html></html>');
  });
  for (const query of ['a', 'b', 'c']) assert.deepEqual(await search.find(query), []);
  await assert.rejects(search.find('d'));
  assert.equal(asked, 3);
  assert.equal(search.refused, false);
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

test('a video that cannot be shown gives way to the next result, and radio gets music', async () => {
  const items = Array.from({ length: 5 }, (_, i) => video(i + 1, 'Song', 'Artist'));
  for (const musicOnly of [false, true]) {
    const t = providers(items);
    const details = t.p.youtube as unknown as (path: string, params: object) => Promise<never>;
    t.p.youtube = (async (path: string, params: Record<string, string>) => {
      const data = (await details(path, params)) as {
        items: {
          status: { embeddable: boolean };
          snippet: { categoryId: string };
          contentDetails: { contentRating?: object };
        }[];
      };
      data.items[0].status.embeddable = false;
      data.items[1].contentDetails.contentRating = { ytRating: 'ytAgeRestricted' };
      data.items[2].snippet.categoryId = '20';
      return data;
    }) as never;
    const found = await t.p.search('song', 3, musicOnly);
    assert.deepEqual(
      found.map((track) => track.id),
      musicOnly ? [id(4), id(5)] : [id(4), id(5), id(3)],
    );
    t.store.close();
  }
});

test('a long import leaves the result page alone, and a refusal keeps the extractor out', async () => {
  const t = providers([video(1, 'One', 'Artist')]);
  let pages = 0;
  const find = t.p.searchPage.find.bind(t.p.searchPage);
  t.p.searchPage.find = (...args) => (pages++, find(...args));
  await assert.rejects(t.p.matchSong({ title: 'Unknown', artist: 'Nobody', duration: 100 }));
  assert.equal(pages, 0);
  t.store.close();

  const refused = providers(null);
  let extracted = 0;
  refused.p.extract = async () => {
    extracted++;
    return {};
  };
  refused.p.youtube = async () => {
    throw Error('quota');
  };
  await assert.rejects(refused.p.search('song', 2), /needs a break/);
  assert.deepEqual(await refused.p.suggest('song'), []);
  assert.equal(extracted, 0);
  refused.store.close();
});

test('suggestions come straight from the result page, ranked, and never use up the reserves', async () => {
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
  assert.deepEqual(await reserve.p.suggest('avicii levels', 2), []);
  assert.deepEqual(reserve.calls, []);
  reserve.store.close();
});
