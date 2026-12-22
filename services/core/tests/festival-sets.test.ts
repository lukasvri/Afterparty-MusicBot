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
  assert.equal(suggestSets('hardwell ultra').wanted, true);
  assert.equal(suggestSets('Tiësto live set').wanted, true);
  assert.deepEqual(names('tiesto live set'), names('Tiësto'));
  assert.equal(suggestSets('tomorrowland 2026').sets.length, 5);
});

test('ordinary song searches are left alone', () => {
  for (const query of [
    'avicii levels',
    'one more time',
    'love',
    'core',
    'weekend',
    'live set',
    'ti',
    '',
  ])
    assert.deepEqual(names(query), [], query);
});
