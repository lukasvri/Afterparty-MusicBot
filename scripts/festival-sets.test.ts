import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { CONCERT_CATALOG } from '../lib/concert-catalog.ts';
import { FESTIVAL_SETS_FILE, festivalSets, SET_INDEX_FILE, setIndexText } from './festival-sets.ts';

test("the bot's festival sets match the website's library", () => {
  assert.deepEqual(
    JSON.parse(readFileSync(FESTIVAL_SETS_FILE, 'utf8')),
    festivalSets(),
    'Run npm run festival:sync after changing lib/concert-catalog.ts.',
  );
  const ids = Object.values(festivalSets()).flatMap((years) =>
    Object.values(years).flatMap((sets) => Object.keys(sets)),
  );
  assert.equal(ids.length, new Set(CONCERT_CATALOG.map((set) => set.videoId)).size);
  assert(CONCERT_CATALOG.every((set) => !set.artist.includes(' | ')));
});

test("the website's index of festival sets matches the catalog", () => {
  assert.equal(
    readFileSync(SET_INDEX_FILE, 'utf8').replaceAll('\r\n', '\n'),
    setIndexText(),
    'Run npm run festival:sync after changing lib/concert-catalog.ts.',
  );
});
