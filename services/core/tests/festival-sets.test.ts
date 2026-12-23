import assert from 'node:assert/strict';
import { test } from 'node:test';
import songs from '../src/voice-quiz-songs.json' with { type: 'json' };
import { suggestSets } from '../src/festival-sets.ts';
import { closestWords, setWords } from '../src/set-words.ts';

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
    // Corrected words made these find sets: a near name is not a typing mistake in a song.
    'Levels',
    'Alone',
    'Closer',
    'Roses',
    'Numb',
    'Toxic',
    'Resistansen',
    'Gabrielle',
    'Madcon',
    'Strangers',
    'Mods',
    'Better Off Alone',
  ])
    assert.deepEqual(names(query), [], query);
});

test('a mistyped artist or festival is understood', () => {
  for (const [query, first] of [
    ['martin garix', 'Martin Garrix'],
    ['charlote de witte', 'Charlotte de Witte'],
    ['armin van buren', 'Armin van Buuren'],
    ['marshmelow', 'Marshmello'],
    ['afrojak', 'Afrojack'],
    ['boris brecha', 'Boris Brejcha'],
    ['lost frequences', 'Lost Frequencies'],
  ]) {
    assert.deepEqual(names(query), names(first), query);
    assert(names(query).length > 0, query);
    assert.equal(suggestSets(query).wanted, false, 'a corrected name never pushes songs away');
  }
  // Whoever asks for a set or a festival gets shorter names corrected as well.
  assert.deepEqual(names('erik prydz live set'), names('eric prydz'));
  assert.deepEqual(names('tomorowland 2026'), names('tomorrowland 2026'));
  assert.equal(suggestSets('tomorowland 2026').wanted, true);
  assert.equal(suggestSets('erik prydz live set').wanted, true);
  assert.deepEqual(names('toxic live'), [], '"live" is also a version of a song');
  assert(names('alesso tommorowland')[0].startsWith('Alesso · Tomorrowland'));
});

test('no song or artist from the quiz list turns into a set by correction', () => {
  const pairs: [string, string][] = [];
  const walk = (value: unknown) => {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value) && typeof value[0] === 'string') pairs.push([value[0], value[1]]);
    else Object.values(value).forEach(walk);
  };
  walk(songs);
  assert(pairs.length > 200);
  for (const [title, artist] of pairs)
    for (const query of [title, artist, `${artist} ${title}`, `${title} live`])
      for (const name of names(query)) {
        const words = setWords(name);
        assert(
          setWords(query).every((term) => words.some((word) => word.startsWith(term))),
          `${query} gave ${name}`,
        );
      }
});

test('only words that are close, long enough and unknown are corrected', () => {
  const known = ['martin', 'garrix', 'level', 'zedd', '2024', 'kygo', 'tomorrowland'];
  const corrected = (query: string) => closestWords(query.split(' '), known)?.join(' ') ?? null;
  assert.equal(corrected('marti garix'), 'marti garrix', 'the start of a word is no mistake');
  assert.equal(corrected('matrin'), 'martin', 'swapped letters are one mistake');
  assert.equal(corrected('tommorowland'), 'tomorrowland');
  for (const query of ['garrix', 'levels', 'zed', 'kyg', '2025', 'hardwell'])
    assert.equal(corrected(query), null, query);
  assert.equal(corrected('karrix'), null, 'the first letter of a short word is right');
});
