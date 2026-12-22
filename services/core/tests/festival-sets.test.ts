import assert from 'node:assert/strict';
import { test } from 'node:test';
import { suggestSets } from '../src/festival-sets.ts';

const names = (query: string, count?: number) =>
  suggestSets(query, count).sets.map((set) => set.name);

test('an artist gives their newest sets, and a festival or year narrows them', () => {
  const all = names('hardwell', 50);
  assert(all.length > 5 && all.every((name) => name.startsWith('Hardwell')));
  const alone = all.filter((name) => name.startsWith('Hardwell · ')),
    years = alone.map((name) => Number(/ (20\d\d)/.exec(name)![1]));
  assert.deepEqual(all.slice(0, alone.length), alone, 'shared sets come last');
  assert.deepEqual(
    years,
    [...years].sort((x, y) => y - x),
  );
  assert.equal(suggestSets('hardwell').wanted, false);
  assert.equal(suggestSets('hardwell').sets.length, 5);
  assert.deepEqual(names('2024 ultra hardwell'), ['Hardwell · Ultra Miami 2024 · full set']);
  assert.deepEqual(names('hardwell at ultra 2024'), names('2024 ultra hardwell'));
  assert.equal(suggestSets('hardwell ultra').wanted, true);
  assert.equal(suggestSets('Tiësto live set').wanted, true);
  assert.deepEqual(names('tiesto live set'), names('Tiësto'));
  assert.equal(suggestSets('tomorrowland 2026').sets.length, 5);
});

test('a weekend is one word, never a year that contains its number', () => {
  for (const query of ['tomorrowland weekend 2', 'david guetta we2', 'hardwell W2']) {
    const found = names(query, 1000);
    assert(found.length > 0, query);
    assert(
      found.every((name) => name.includes('Weekend 2')),
      query,
    );
    assert.equal(suggestSets(query).wanted, true);
  }
});

test('"and" finds "&", and an artist alone never pushes songs away', () => {
  assert.deepEqual(names('above and beyond'), names('Above & Beyond'));
  assert(names('above and beyond').length > 0);
  assert(names('oscar and the wolf')[0].startsWith('Oscar and the Wolf'));
  for (const query of ['DJ Snake', 'dj sammy', 'The Chainsmokers', 'party 2025', 'jul 2026'])
    assert.equal(suggestSets(query).wanted, false, query);
  assert(names('DJ Snake')[0].startsWith('DJ Snake'));
});

test('ordinary song searches are left alone', () => {
  for (const query of [
    'avicii levels',
    'one more time',
    'love',
    'core',
    'weekend',
    'The Weekend',
    'mia',
    'miami',
    'winter',
    'tomorrow',
    'la la land',
    'the',
    'live set',
    'ti',
    '',
  ])
    assert.deepEqual(names(query), [], query);
});
