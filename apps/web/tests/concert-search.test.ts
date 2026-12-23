import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CONCERT_CATALOG } from '../../../lib/concert-catalog.ts';
import { normalized } from '../../../services/core/src/matching.ts';
import {
  concertSets,
  FEATURED_SETS,
  featuredSets,
  findSets,
  searchSets,
  titleDetail,
} from '../src/lib/library/concert-search.ts';

test('all festivals together list every recording once, newest first', () => {
  const sets = concertSets();
  assert.equal(sets.length, new Set(CONCERT_CATALOG.map((entry) => entry.videoId)).size);
  assert.equal(new Set(sets.map((entry) => entry.videoId)).size, sets.length);
  for (let i = 1; i < sets.length; i++) assert(sets[i].year <= sets[i - 1].year);
  assert(new Set(sets.map((entry) => entry.eventId)).size > 5);
});

test('one festival year keeps the order of its source', () => {
  const expected = CONCERT_CATALOG.filter(
    (entry) => entry.eventId === 'edc-las-vegas' && entry.year === 2023,
  );
  assert.deepEqual(concertSets('edc-las-vegas', 2023), expected);
  assert(concertSets('edc-las-vegas').length > expected.length);
});

test('an artist is found across festivals and years, before sets that only mention them', () => {
  const found = searchSets(concertSets(), 'hardwell');
  assert.equal(found[0].artist.toLowerCase(), 'hardwell');
  assert(new Set(found.map((entry) => entry.eventId)).size > 1);
  assert(new Set(found.map((entry) => entry.year)).size > 1);
  const byArtist = found.map((entry) => entry.artist.toLowerCase().includes('hardwell'));
  assert.equal(
    byArtist.lastIndexOf(true) < byArtist.indexOf(false) || !byArtist.includes(false),
    true,
  );
});

test('words may come in any order, with or without accents, and must all match', () => {
  const all = concertSets(),
    one = searchSets(all, 'Hardwell Ultra 2024');
  assert(one.length > 0);
  assert(one.every((entry) => entry.eventId === 'ultra-miami' && entry.year === 2024));
  assert.deepEqual(searchSets(all, '2024 ultra  HARDWELL'), one);
  assert.deepEqual(searchSets(all, 'Casa Bacardí'), searchSets(all, 'casa bacardi'));
  assert.deepEqual(searchSets(all, 'hardwell nosuchword'), []);
  assert.equal(searchSets(all, '  ').length, all.length);
});

test('people may ask in their own words, and find a weekend by its label', () => {
  const all = concertSets(),
    garrix = searchSets(all, 'martin garrix');
  assert(garrix.length > 0);
  for (const query of ['martin garrix set', 'martin garrix full live set', 'the martin garrix'])
    assert.deepEqual(searchSets(all, query), garrix, query);
  assert.deepEqual(searchSets(all, 'above and beyond'), searchSets(all, 'above & beyond'));
  assert(searchSets(all, 'above and beyond').length > 0);
  const labelled = all.filter(
    (entry) => entry.eventId === 'tomorrowland-belgium' && titleDetail(entry) === 'Weekend 2',
  );
  const found = new Set(searchSets(all, 'tomorrowland weekend 2'));
  assert(labelled.length > 10 && labelled.every((entry) => found.has(entry)));
  assert([...found].every((entry) => /\b(?:WE|Weekend|W) ?2\b/i.test(entry.title)));
});

test('misspelled searches find the sets that were meant, and say so', () => {
  const all = concertSets();
  for (const [query, meant] of [
    ['martin garix', 'martin garrix'],
    ['charlote de witte', 'charlotte de witte'],
    ['armin van buren', 'armin van buuren'],
    ['tomorowland 2026', 'tomorrowland 2026'],
    ['erik prydz', 'eric prydz'],
    ['marshmelow', 'marshmello'],
    ['david getta', 'david guetta'],
    ['afrojak', 'afrojack'],
    ['john sumit', 'john summit'],
    ['boris brecha', 'boris brejcha'],
    ['timy trumpet', 'timmy trumpet'],
    ['lost frequences', 'lost frequencies'],
    ['amelie lense', 'amelie lens'],
    ['alesso tommorowland', 'alesso tomorrowland'],
  ]) {
    assert.deepEqual(searchSets(all, query), [], `${query} is not in the library as written`);
    const found = findSets(all, query);
    assert.equal(found.corrected, meant);
    assert(!found.others && found.sets.length > 0);
    assert.deepEqual(found.sets, searchSets(all, meant));
  }
  const right = findSets(all, 'martin garrix');
  assert.deepEqual(right, { sets: searchSets(all, 'martin garrix') });
  assert.deepEqual(findSets(all, 'nosuchword'), { sets: [] });
});

test('one typing mistake in an artist name still finds the artist in two of three cases', () => {
  const all = concertSets();
  let seed = 7;
  const random = (limit: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % limit;
  const mistype = (name: string) => {
    const at = 1 + random(name.length - 2),
      [before, letter, after] = [name.slice(0, at), name[at]!, name.slice(at + 1)];
    return [
      () => before + after,
      () => before + after[0] + letter + after.slice(1),
      () => before + letter + letter + after,
      () => before + 'aeiou'[random(5)] + after,
    ][random(4)]!();
  };
  const artists = [...new Set(all.map((entry) => normalized(entry.artist)))].filter(
    (name) => name.length >= 5 && !/ b2b | feat /.test(name),
  );
  const right = artists.filter((name) =>
    normalized(findSets(all, mistype(name)).sets[0]?.artist ?? '').includes(name),
  );
  assert(artists.length > 400);
  assert(right.length / artists.length >= 0.65, `${right.length} of ${artists.length}`);
});

test("an artist without a set at that festival or year is answered with the artist's other sets", () => {
  const all = concertSets(),
    query = 'david guetta ultra 2025';
  assert.deepEqual(searchSets(all, query), []);
  const found = findSets(all, query);
  assert.equal(found.others, 'david guetta');
  assert.deepEqual(found.sets, searchSets(all, 'david guetta'));
  assert.equal(findSets(all, 'david getta ultra 2025').others, 'david guetta');
  assert.deepEqual(findSets(all, 'ultra 1999'), { sets: [] }, 'a festival alone has no artist');
});

test('a title is shown only when it adds something', () => {
  const set = { ...CONCERT_CATALOG[0], artist: 'Hardwell', eventName: 'Ultra Miami', year: 2026 };
  assert.equal(
    titleDetail({ ...set, title: 'HARDWELL - LIVE @ ULTRA MUSIC FESTIVAL MIAMI 2026' }),
    '',
  );
  const special = 'Hardwell | Ultra Miami 2026 | Live Orchestral Experience';
  assert.equal(titleDetail({ ...set, title: special }), special);
  // The weekend tells two sets by the same artist apart.
  assert.equal(titleDetail({ ...set, title: 'Hardwell WE2 | Ultra Miami 2026' }), 'Weekend 2');
  assert.equal(titleDetail({ ...set, title: 'Hardwell | Ultra Miami 2026 - WE 3' }), 'Weekend 3');
});

test('the front page shows new sets of well-known artists, and others every turn', () => {
  const turns = Array.from({ length: 5 }, (_, turn) => featuredSets(20_000 + turn));
  for (const sets of turns) {
    assert.equal(sets.length, FEATURED_SETS);
    assert.equal(new Set(sets.map((set) => set.artist.toLowerCase())).size, sets.length);
    for (const set of sets)
      assert.equal(
        set.year,
        Math.max(
          ...CONCERT_CATALOG.filter((entry) => entry.artist === set.artist).map(({ year }) => year),
        ),
        `${set.artist} is shown with the newest set`,
      );
  }
  assert.equal(new Set(turns.flat()).size, 5 * FEATURED_SETS, 'no set returns for five turns');
  assert.deepEqual(featuredSets(20_000), featuredSets(20_005));
});
