import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CONCERT_CATALOG } from '../../../lib/concert-catalog.ts';
import { normalized } from '../../../services/core/src/matching.ts';
import * as catalog from '../src/lib/library/concert-search.ts';
import * as index from '../src/lib/library/set-index.ts';
import type { FestivalSet } from '../src/lib/library/set-search.ts';
import {
  EVERY_SET,
  readSetChoice,
  sameChoice,
  setsLink,
  writeSetChoice,
} from '../src/lib/library/set-address.ts';

const ids = (sets: readonly { videoId: string }[]) => sets.map((set) => set.videoId);

test('the index lists what the catalog lists, in the same order', () => {
  const shown = ({ videoId, artist, eventId, eventName, year, stage }: FestivalSet) => ({
    videoId,
    artist,
    eventId,
    eventName,
    year,
    stage: stage || undefined,
  });
  assert.deepEqual(index.SET_INDEX.map(shown), CONCERT_CATALOG.map(shown));
  assert.deepEqual(ids(index.concertSets()), ids(catalog.concertSets()));
  for (const { id, count, years } of index.FESTIVALS) {
    assert.equal(catalog.concertSets(id).length, count);
    for (const year of years)
      assert.deepEqual(ids(index.concertSets(id, year)), ids(catalog.concertSets(id, year)));
  }
  assert.equal(
    index.FESTIVALS.reduce((sum, { count }) => sum + count, 0),
    index.concertSets().length,
  );
});

test('a search in the index finds what the catalog finds', () => {
  const queries = [
    ...new Set(CONCERT_CATALOG.flatMap((set) => [set.artist, set.stage ?? '', set.title])),
    'ultra music festival 2026',
    'martin garix',
    'tomorowland weekend 2',
    'david getta ultra 2025',
    'official 4k',
    'nosuchword',
  ];
  assert(queries.length > 1000);
  for (const query of queries) {
    const [short, whole] = [
      index.findSets(index.concertSets(), query),
      catalog.findSets(catalog.concertSets(), query),
    ];
    assert.deepEqual(
      { ...short, sets: ids(short.sets) },
      { ...whole, sets: ids(whole.sets) },
      query,
    );
  }
  for (let turn = 0; turn < 5; turn++)
    assert.deepEqual(ids(index.featuredSets(turn)), ids(catalog.featuredSets(turn)));
});

test('an artist is listed once, with the shared sets too', () => {
  const all = index.concertSets(),
    artists = index.artistsIn(all),
    alesso = artists.find(({ key }) => key === 'alesso')!;
  assert.equal(new Set(artists.map(({ key }) => key)).size, artists.length);
  assert.deepEqual(
    artists.map(({ key }) => key),
    artists.map(({ key }) => key).sort(),
  );
  assert(!artists.some(({ name }) => / b2b /i.test(name)));
  const sets = index.setsBy(all, 'alesso');
  assert.equal(sets.length, alesso.count);
  assert(sets.some(({ artist }) => artist === 'Martin Garrix B2B Alesso'));
  for (const { key, count } of artists)
    assert.equal(index.setsBy(all, key).length, count, `${key} has as many sets as the list says`);
  assert(artists.every(({ key }) => key && key === normalized(key)));
  // Everybody on a shared set, and every name can be in an address.
  const both = index.setsBy(all, normalized('Martin Garrix B2B Alesso'));
  assert(both.length > alesso.count);
  for (const { artist } of all) {
    const search = new URLSearchParams();
    writeSetChoice(search, { ...EVERY_SET, artist: normalized(artist) });
    assert.equal(readSetChoice(search).artist, normalized(artist));
    assert(index.artistName(normalized(artist)), artist);
    assert(index.setsBy(all, normalized(artist)).length > 0, artist);
  }
});

test('a festival is introduced with its best known artists from the newest year', () => {
  for (const { id, years } of index.FESTIVALS) {
    const sets = index.concertSets(id),
      shown = index.highlights(sets, 6);
    assert.equal(new Set(shown.map(({ artist }) => normalized(artist))).size, shown.length);
    const newest = sets.filter(({ year }) => year === years[0]);
    if (newest.length > 20) assert(shown.every(({ year }) => year === years[0]));
  }
});

test('a choice survives its address, and strange addresses are ignored', () => {
  const choice = {
    festival: 'tomorrowland-belgium',
    year: 2026,
    artist: 'martin garrix',
    query: 'main stage & more',
    artists: true,
    set: 'i_BPdQ-FidY',
  };
  const url = new URL('https://example.test/?view=sets&room=ABCD1234&year=1');
  writeSetChoice(url.searchParams, choice);
  assert.deepEqual(readSetChoice(url.searchParams), choice);
  assert.equal(url.searchParams.get('room'), 'ABCD1234');
  writeSetChoice(url.searchParams, null);
  assert.equal(url.search, '?view=sets&room=ABCD1234');
  assert(sameChoice(readSetChoice(url.searchParams), EVERY_SET));
  const strange = new URLSearchParams(
    'festival=<b>&year=20266&artist=a%20b&set=../../etc/x&by=x&q=' + 'x'.repeat(500),
  );
  assert.deepEqual(readSetChoice(strange), { ...EVERY_SET, query: 'x'.repeat(120) });
  const link = setsLink('https://example.test', { ...EVERY_SET, festival: 'edc-las-vegas' });
  assert.equal(link, 'https://example.test/sets?festival=edc-las-vegas');
});
