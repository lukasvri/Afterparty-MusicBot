import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixtureRadioContent } from './radio-content-fixture.ts';
import { Providers } from '../src/providers.ts';
import { selectRadio, type RadioInput } from '../src/radio-pipeline.ts';
import { Store } from '../src/store.ts';
import type { Track } from '../src/types.ts';

const upload = (
  number: number,
  artist: string,
  title: string,
  extra: Partial<Track> = {},
): Track => ({
  id: 'mixx' + String(number).padStart(7, '0'),
  entryId: 'mix-' + number,
  title,
  artist,
  duration: 200,
  image: '',
  live: false,
  embeddable: true,
  source: 'youtube',
  music: true,
  genres: [],
  ...extra,
});
const seed = upload(0, 'Aster - Topic', 'Opening', {
  catalog: { artist: 'Aster', title: 'Opening', duration: 200 },
});
const artists = ['Birch', 'Cedar', 'Dahlia', 'Elm', 'Fern', 'Gorse', 'Hazel', 'Iris'];
const songs = artists.map((artist, index) =>
  upload(index + 1, `${artist} - Topic`, `${artist} Song`),
);
const input = (extra: Partial<RadioInput>): RadioInput => ({
  seed,
  recent: [],
  excluded: [],
  requireEmbeddable: true,
  search: async () => [],
  unplayableSongs: new Set(),
  verifyContent: fixtureRadioContent,
  ...extra,
});

test('a good mix is enough: no catalog lookups and no discovery searches', async () => {
  const searches: string[] = [];
  const recent: Track[] = [];
  const shared = input({
    recent,
    mix: async (_seed, eligible) => songs.filter(eligible),
    similar: async () => assert.fail('the catalog was asked although the mix was enough'),
    match: async () => assert.fail('a catalog song was searched for'),
    search: async (query) => {
      searches.push(query);
      return [];
    },
  });
  for (let pick = 0; pick < 4; pick++) {
    searches.length = 0;
    const result = await selectRadio(shared);
    assert.equal(result.source, 'mix');
    assert.equal(result.track?.radioRelatedTo, seed.id);
    assert(
      // Only the seed's genre and the pick's music video may still be looked up.
      searches.every(
        (query) => query === 'Aster "Opening"' || / official music video$/.test(query),
      ) && searches.length <= 2,
      searches.join(', '),
    );
    recent.push(result.track!);
  }
  assert.equal(new Set(recent.map((track) => track.artist)).size, 4);
});

test('a missing, thin or used-up mix falls back to the existing sources', async () => {
  const catalog = [{ artist: 'Maple', title: 'Maple Song', duration: 200 }];
  for (const mix of [
    async () => [],
    async () => Promise.reject(new Error('mix unavailable')),
    async (_seed: Track, eligible: (entry: Track) => boolean) =>
      [upload(50, 'Aster - Topic', 'Opening')].filter(eligible),
  ]) {
    const result = await selectRadio(
      input({
        mix,
        similar: async () => catalog,
        match: async (song) => upload(60, 'Maple - Topic', song.title, { catalog: song }),
      }),
    );
    assert.equal(result.source, 'catalog');
    assert.equal(result.track?.artist, 'Maple - Topic');
  }
});

test('mix songs pass the same rules, and a lasting rejection is not loaded again', async () => {
  const offered: string[][] = [];
  const bad = [
    upload(20, 'Birch - Topic', 'Robot Song', { aiGenerated: true }),
    upload(21, 'Cedar - Topic', 'Cooking Show', { music: false }),
    upload(22, 'Dahlia - Topic', 'Blocked Song', { embeddable: false }),
  ];
  const shared = input({
    mix: async (_seed, eligible) => {
      // The flat list has no details yet, exactly like the real provider.
      const passed = [...bad, ...songs].filter((track) =>
        eligible({ ...track, aiGenerated: undefined, music: undefined, embeddable: true }),
      );
      offered.push(passed.map((track) => track.id));
      return passed;
    },
  });
  const first = await selectRadio(shared);
  assert(songs.some((track) => track.id === first.track?.id));
  await selectRadio(shared);
  assert(bad.every((track) => offered[0].includes(track.id)));
  assert(bad.every((track) => !offered[1].includes(track.id)));
});

test('the provider loads a mix once, then details for a few unheard songs only', async () => {
  const store = new Store(':memory:');
  try {
    const providers = new Providers(store, {});
    let lookups = 0;
    const loaded: string[][] = [];
    providers.extract = async (args) => {
      lookups++;
      assert.match(
        args.at(-1)!,
        /^https:\/\/music\.youtube\.com\/watch\?v=mixx0000000&list=RDAMVM/,
      );
      return {
        entries: [
          { id: seed.id, title: 'Opening', channel: 'Aster' },
          null,
          { id: 'bad id', title: 'Broken' },
          ...Array.from({ length: 30 }, (_, index) => ({
            id: 'song' + String(index).padStart(7, '0'),
            title: `Artist ${index} - Song ${index}`,
            channel: `Artist ${index}`,
            duration: 200,
            // yt-dlp reports null here for every song in a flat list.
            availability: null,
          })),
        ],
      } as never;
    };
    providers.video = async (ids) => {
      loaded.push(ids);
      return ids.map((id) => ({ ...upload(1, 'Any', 'Any'), id }));
    };
    const mix = providers.radioCatalog().mix!;
    assert.equal((await mix(seed, () => true)).length, 15);
    const heard = new Set(loaded[0]);
    await mix(seed, (entry) => !heard.has(entry.id));
    assert.equal(lookups, 1);
    assert.equal(loaded[1].length, 15);
    assert(loaded[1].every((id) => !heard.has(id)));
    assert.deepEqual(await mix({ ...seed, source: 'soundcloud' }, () => true), []);
    assert.deepEqual(await mix(seed, () => false), []);
    assert.equal(lookups, 1);
  } finally {
    store.close();
  }
});

test('a room and a Discord radio remember rejected mix songs separately', async () => {
  const unplayableSongs = new Set<string>();
  const hidden = songs.map((track) => ({ ...track, embeddable: false }));
  const offered: number[] = [];
  const shared = (requireEmbeddable: boolean) =>
    input({
      requireEmbeddable,
      unplayableSongs,
      mix: async (_seed, eligible) => {
        const passed = hidden.filter(eligible);
        offered.push(passed.length);
        return passed;
      },
    });
  assert.equal((await selectRadio(shared(true))).track, null);
  assert.equal((await selectRadio(shared(false))).source, 'mix');
  assert.deepEqual(offered, [songs.length, songs.length]);
});

test('an empty mix does not hide that every other source failed', async () => {
  const failing = async () => {
    throw new Error('Synthetic outage');
  };
  const result = await selectRadio(input({ mix: async () => [], search: failing }));
  assert.equal(result.diagnostic.outcome, 'provider-error');
  assert.match(String(result.error), /outage/);
});

test('mix details have a deadline and keep the songs that arrived in time', async () => {
  const store = new Store(':memory:');
  try {
    const providers = new Providers(store, {});
    providers.extract = async () =>
      ({ entries: [{ id: 'song0000001', title: 'Birch Song', channel: 'Birch' }] }) as never;
    let limited = false;
    providers.video = async (_ids, _skip, signal, partial) => {
      limited = signal instanceof AbortSignal && partial === true;
      return [];
    };
    await providers.radioCatalog().mix!(seed, () => true);
    assert(limited);
  } finally {
    store.close();
  }
});
