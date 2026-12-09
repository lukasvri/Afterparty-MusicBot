import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isRadioSet, selectConcertRadio, setPerformers } from '../src/concert-radio.ts';
import { selectRadio } from '../src/radio-pipeline.ts';
import { canPlayRadioTrack, createRadioRanker } from '../src/radio.ts';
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
