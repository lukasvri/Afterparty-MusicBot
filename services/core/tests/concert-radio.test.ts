import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isRadioSet, selectConcertRadio, setPerformers } from '../src/concert-radio.ts';
import { festivalLibrary, suggestSets } from '../src/festival-sets.ts';
import { Providers } from '../src/providers.ts';
import { selectRadio } from '../src/radio-pipeline.ts';
import { canPlayRadioTrack, createRadioRanker } from '../src/radio.ts';
import { Store } from '../src/store.ts';
import type { Track } from '../src/types.ts';

let identifier = 0;
const video = (
  title: string,
  artist: string,
  minutes: number,
  extra: Partial<Track> = {},
): Track => ({
  id: 'set' + String(++identifier).padStart(8, '0'),
  entryId: 'set-' + identifier,
  title,
  artist,
  duration: minutes * 60,
  image: '',
  live: false,
  embeddable: true,
  source: 'youtube',
  ...extra,
});
const allowed = async () => 'not-observed' as const;

test('set titles name their performer before venues, weekends and years', () => {
  assert.equal(
    setPerformers(
      video('MARTIN GARRIX LIVE @ ULTRA MUSIC FESTIVAL MIAMI 2025', 'Martin Garrix', 70),
    )[0],
    'MARTIN GARRIX',
  );
  assert.equal(setPerformers(video('Alok WE2 | Tomorrowland 2026', 'Tomorrowland', 60))[0], 'Alok');
  assert.equal(
    setPerformers(video('Disclosure for Cercle at Plitvice Lakes, Croatia', 'Cercle', 100))[0],
    'Disclosure',
  );
  assert.equal(
    setPerformers(video('Fred again.. | Boiler Room: London', 'Boiler Room', 72))[0],
    'Fred again..',
  );
  assert(isRadioSet(video('x', 'y', 60)) && !isRadioSet(video('x', 'y', 4)));
});

test("a set is followed by a related performer's full set that passes the AI check", async () => {
  const seed = video('MARTIN GARRIX LIVE @ ULTRA 2025', 'Martin Garrix', 70);
  const searches: string[] = [];
  const next = await selectConcertRadio({
    seed,
    recent: [video('ALESSO LIVE @ EDC 2025', 'Alesso', 60)],
    excluded: [],
    relatedPerformers: async (names) => {
      assert.equal(names[0], 'MARTIN GARRIX');
      return { artist: 'Martin Garrix', related: ['Alesso', 'Afrojack', 'Hardwell'] };
    },
    search: async (query) => {
      searches.push(query);
      if (query === 'Afrojack live set')
        return [
          video('Afrojack - Take Over Control (Official Video)', 'Afrojack', 4),
          video('Afrojack reacts to his Ultra set', 'Afrojack', 30),
          video('AFROJACK LIVE @ ULTRA 2025', 'Afrojack', 60, { embeddable: false }),
          video('Someone Else LIVE @ ULTRA 2025', 'Ultra', 60),
          video('AFROJACK LIVE @ ULTRA EUROPE 2025', 'Afrojack', 90),
        ];
      return [];
    },
    verifyContent: allowed,
  });
  // Alesso was just played, so a fresh related performer comes first.
  assert.deepEqual(searches, ['Afrojack live set']);
  assert.equal(next?.title, 'AFROJACK LIVE @ ULTRA EUROPE 2025');
  assert.equal(next?.radioRelatedTo, seed.id);
});

test('an AI-labelled or unchecked set is never chosen', async () => {
  const seed = video('FISHER LIVE FROM CREAMFIELDS 2026', 'FISHER', 115);
  const next = await selectConcertRadio({
    seed,
    recent: [],
    excluded: [],
    relatedPerformers: async () => ({ artist: 'FISHER', related: ['Chris Lake'] }),
    search: async () => [video('CHRIS LAKE LIVE @ EDC 2026', 'Chris Lake', 80)],
    verifyContent: async () => 'unknown',
  });
  assert.equal(next, null);
});

test('song radio never follows a set, and sets only pass with the server relation', async () => {
  const seed = video('MARTIN GARRIX LIVE @ ULTRA 2025', 'Martin Garrix', 70);
  const next = video('AFROJACK LIVE @ ULTRA EUROPE 2025', 'Afrojack', 90);
  const selection = await selectRadio({
    seed,
    recent: [],
    excluded: [],
    requireEmbeddable: true,
    search: async () => assert.fail('a set does not use song discovery'),
    concert: async () => ({ ...next, radioRelatedTo: seed.id }),
  });
  assert.equal(selection.source, 'concert');
  assert.equal(selection.track?.id, next.id);
  assert(canPlayRadioTrack(seed, next));
  assert(!canPlayRadioTrack(seed, video('Afrojack - Song', 'Afrojack', 4)));
  const ranker = createRadioRanker(seed, [], []);
  assert.equal(ranker.rank([next], true).length, 1);
  assert.equal(ranker.rank([next], false).length, 0);
  const none = await selectRadio({
    seed,
    recent: [],
    excluded: [],
    requireEmbeddable: true,
    search: async () => [],
  });
  assert.equal(none.track, null);
});

test('loops and albums are not sets, DJ names survive, and checks stay within budget', async () => {
  assert.equal(
    setPerformers(video('DJ SNAKE LIVE @ TOMORROWLAND 2026', 'Tomorrowland', 60))[0],
    'DJ SNAKE',
  );
  assert.equal(setPerformers(video('Alesso DJ Set | EDC 2025', 'EDC', 60))[0], 'Alesso');
  const seed = video('TIËSTO LIVE @ ULTRA 2025', 'Tiësto', 70);
  let checks = 0;
  const next = await selectConcertRadio({
    seed,
    recent: [],
    excluded: [],
    relatedPerformers: async () => ({ artist: 'Tiësto', related: ['A', 'B', 'C'] }),
    search: async (query) => {
      const name = query.replace(' live set', '');
      return [
        video(`${name} - The Business (1 hour loop)`, name, 60),
        video(`${name} - Full Album (Official Audio)`, name, 50),
        ...Array.from({ length: 5 }, (_, i) => video(`${name} LIVE @ EDC ${2020 + i}`, name, 60)),
      ];
    },
    verifyContent: async () => {
      checks++;
      return 'unknown';
    },
  });
  assert.equal(next, null);
  assert.equal(checks, 4, 'an unavailable AI check cannot stall room controls');
});

test('a loop or album found first is skipped for the real set', async () => {
  const next = await selectConcertRadio({
    seed: video('TIËSTO LIVE @ ULTRA 2025', 'Tiësto', 70),
    recent: [],
    excluded: [],
    relatedPerformers: async () => ({ artist: 'Tiësto', related: ['Afrojack'] }),
    search: async () => [
      video('Afrojack - Take Over Control (1 hour loop)', 'Afrojack', 60),
      video('Afrojack - Full Album (Official Audio)', 'Afrojack', 50),
      video('AFROJACK LIVE @ EDC 2025', 'Afrojack', 60),
    ],
    verifyContent: allowed,
  });
  assert.equal(next?.title, 'AFROJACK LIVE @ EDC 2025');
});

test('a seed-dependent style rejection is not remembered as unplayable', async () => {
  const unplayableSongs = new Set<string>();
  const seed = video('Kygo - Firestone', 'Kygo - Topic', 4, {
    catalog: { artist: 'Kygo', title: 'Firestone', duration: 240 },
    genres: ['tropical house'],
    music: true,
  });
  await selectRadio({
    seed,
    recent: [],
    excluded: [],
    requireEmbeddable: true,
    search: async () => [],
    similar: async () => [{ artist: 'Metal Band', title: 'Heavy', duration: 240 }],
    match: async (song) =>
      video('Heavy', 'Metal Band - Topic', 4, { catalog: song, genres: ['metal'], music: true }),
    unplayableSongs,
    verifyContent: allowed,
  });
  assert.equal(unplayableSongs.size, 0);
});

const { performers, by, beside } = festivalLibrary;
/** A set from our own library as YouTube would describe it. */
const listed = (id: string, extra: Partial<Track> = {}) => ({
  ...video(`${performers(id)[0]} live`, 'A festival', 60, extra),
  id,
});
const alesso = by('Alesso')[0];
const followAlesso = (
  related: string[] | null,
  extra: Partial<Parameters<typeof selectConcertRadio>[0]> = {},
  load = async (ids: string[]) => ids.map((id) => listed(id)),
) =>
  selectConcertRadio({
    seed: listed(alesso),
    recent: [],
    excluded: [],
    search: async (query) => assert.fail(`searched for ${query}`),
    relatedPerformers: async (names) => {
      assert.equal(names[0], 'Alesso');
      return related && { artist: 'Alesso', related };
    },
    library: { ...festivalLibrary, load },
    verifyContent: allowed,
    ...extra,
  });

test('the library knows its performers, their shared sets and the same festival', () => {
  assert.deepEqual(performers('no-such-set'), []);
  assert.deepEqual(performers(alesso), ['Alesso']);
  const shared = by('Nico Moreno').find((id) => performers(id)[0].includes('Dimitri Vegas'))!;
  assert.deepEqual(performers(shared), [
    'Dimitri Vegas B2B Nico Moreno',
    'Dimitri Vegas',
    'Nico Moreno',
  ]);
  assert(by('dimitri vegas').includes(shared));
  assert.deepEqual(by('Mark'), [], 'a part of a name is not the artist');
  assert.deepEqual(by('ALESSO'), by('Alesso'));
  assert(beside(alesso).length > 5 && !beside(alesso).includes(alesso));
  assert.equal(beside('no-such-set').length, 0);
});

test('a set is followed by a related artist from our own library, without a search', async () => {
  const loads: string[][] = [];
  const next = await followAlesso(
    ['Avicii', 'Ellie Goulding', 'Zedd', 'Martin Garrix', 'Calvin Harris'],
    {},
    async (ids) => {
      loads.push(ids);
      return ids.map((id) => listed(id));
    },
  );
  assert.equal(performers(next!.id)[0], 'Zedd');
  assert.equal(next!.radioRelatedTo, alesso);
  assert.equal(loads.length, 1);
  assert(loads[0].length <= 4, 'only a few sets are looked up for each pick');
});

test('library sets that were played, cannot be shown or carry an AI label are passed over', async () => {
  const [first] = by('Zedd'),
    [garrix, second] = by('Martin Garrix');
  const related = ['Zedd', 'Martin Garrix'];
  // Zedd was heard, so the other artist comes first, and no set comes twice.
  assert.equal((await followAlesso(related, { recent: [listed(first)] }))?.id, garrix);
  assert.equal(
    (await followAlesso(['Martin Garrix'], { recent: [listed(first)], excluded: [garrix] }))?.id,
    second,
  );
  const only = (extra: (id: string) => Partial<Track>) =>
    followAlesso(related, {}, async (ids) => ids.map((id) => listed(id, extra(id))));
  assert.equal((await only((id) => (id === first ? { embeddable: false } : {})))?.id, garrix);
  assert.equal((await only((id) => (id === first ? { aiGenerated: true } : {})))?.id, garrix);
  assert.equal(
    (
      await followAlesso(related, {
        verifyContent: async (track) => (track.id === first ? 'disclosed' : 'not-observed'),
      })
    )?.id,
    garrix,
  );
});

test('the library also answers when related artists are unknown or have no set in it', async () => {
  // The artist's own other sets are the closest thing, but not for the whole evening.
  const own = await followAlesso(null);
  assert.equal(own?.id, by('Alesso')[1]);
  const after = await followAlesso(null, { recent: [listed(alesso), listed(own!.id)] });
  assert(beside(alesso).includes(after!.id));
  assert(!by('Alesso').includes(after!.id));
  // A set that YouTube does not give is not asked for first every time.
  const barren = new Set<string>();
  const give = (ids: string[]) => ids.filter((id) => id !== own!.id).map((id) => listed(id));
  await followAlesso(null, { barren }, async (ids) => give(ids));
  let asked: string[] = [];
  await followAlesso(null, { barren }, async (ids) => give((asked = ids)));
  assert(!asked.includes(own!.id));
});

test('library sets that fail the content check are tried last on the next pick', async () => {
  const barren = new Set<string>(),
    refused = new Set<string>();
  const pick = () =>
    followAlesso(null, {
      barren,
      verifyContent: async (track) => {
        if (refused.size < 4) refused.add(track.id);
        return refused.has(track.id) ? 'unknown' : 'not-observed';
      },
    });
  assert.equal(await pick(), null, 'four checks are all there are for one pick');
  const next = await pick();
  assert(next && !refused.has(next.id));
});

test('YouTube is searched only when the library gives nothing', async () => {
  for (const load of [async () => [], async () => Promise.reject(new Error('synthetic outage'))]) {
    const searches: string[] = [];
    const next = await followAlesso(
      ['Zedd'],
      {
        search: async (query) => {
          searches.push(query);
          return [video('ZEDD LIVE @ RED ROCKS', 'Zedd', 80)];
        },
      },
      load,
    );
    assert.equal(next?.title, 'ZEDD LIVE @ RED ROCKS');
    assert.deepEqual(searches, ['Zedd live set']);
  }
});

test('Discord and rooms follow a festival set from the library, 24 picks without a repeat', async () => {
  const store = new Store(':memory:'),
    providers = new Providers(store, {});
  const seed = listed(suggestSets('hardwell').sets[0].id);
  const heard: Track[] = [seed];
  providers.search = async () => assert.fail('the library needs no search');
  providers.video = async (ids) => ids.map((id) => listed(id));
  providers.verifyRadioContent = allowed;
  providers.recommendations.relatedPerformers = async () => ({
    artist: 'Hardwell',
    related: ['Afrojack', 'Tiësto', 'Nobody Known'],
  });
  try {
    for (let pick = 0; pick < 24; pick++) {
      const { track } = await selectRadio({
        ...providers.radioCatalog(),
        seed,
        recent: heard,
        excluded: [],
        requireEmbeddable: true,
        search: async () => [],
      });
      assert(track && !heard.some((item) => item.id === track.id), `pick ${pick}`);
      heard.push(track);
    }
  } finally {
    store.close();
  }
  const names = heard.slice(1, 4).map((track) => performers(track.id)[0].toLowerCase());
  assert.deepEqual(names.slice(0, 2), ['afrojack', 'tiësto']);
});
