import data from './festival-sets.json' with { type: 'json' };
import type { ConcertLibrary } from './concert-radio.ts';
import { normalized } from './matching.ts';
import { closestWords, hasWord, setRequest, setWords } from './set-words.ts';

/** Everybody on a shared set can be followed or found on their own as well. */
function performersOf(artist: string) {
  const members = artist
    .replace(/\s*\([^)]*\)/g, '')
    .split(/\s+(?:b[2-9]b|x|presents|feat\.?)\s+/i)
    .map((name) => name.trim())
    .filter(Boolean);
  return [...new Set([artist, ...members])];
}

const SETS = Object.entries(data as Record<string, Record<string, Record<string, string>>>)
  .flatMap(([event, years]) =>
    Object.entries(years).flatMap(([year, sets]) =>
      Object.entries(sets).map(([id, value]) => {
        const [artist, detail] = value.split(' | ');
        return {
          id,
          name: [artist, `${event} ${year}`, detail, 'full set'].filter(Boolean).join(' · '),
          year: Number(year),
          festival: `${event} ${year}`,
          performers: performersOf(artist),
          artist: setWords(artist),
          words: setWords(`${value} ${event} ${year}`),
        };
      }),
    ),
  )
  .sort((a, b) => b.year - a.year);

const vocabulary = (words: (set: (typeof SETS)[number]) => string[]) => [
  ...new Set(SETS.flatMap(words)),
];
const ARTIST_WORDS = vocabulary((set) => set.artist);
const ALL_WORDS = vocabulary((set) => set.words);

function findSets(terms: string[], festival: boolean) {
  const name = terms.join(' '),
    last = terms.length - 1,
    matches = (words: string[]) => (term: string, index: number) =>
      hasWord(words, term, index === last),
    byArtist = (set: (typeof SETS)[number]) => ` ${set.artist.join(' ')}`.includes(` ${name}`),
    isArtist = (set: (typeof SETS)[number]) => set.artist.join(' ') === name;
  return SETS.filter(
    (set) =>
      // A stage or half a festival name alone is more often a word from a song.
      (festival || terms.some(matches(set.artist))) && terms.every(matches(set.words)),
  ).sort(
    (a, b) =>
      Number(isArtist(b)) - Number(isArtist(a)) || Number(byArtist(b)) - Number(byArtist(a)),
  );
}

/**
 * The words somebody most likely meant. Most searches are for songs, and many song words are close
 * to some artist. Without a festival or a word for a set, only a whole and longer artist name counts.
 */
function correctedSets(terms: string[], query: string) {
  // "Live" is not enough here, because it is also a version of a song.
  const asks = /\b(?:(?:live)?sets?|concert|festival)\b/i.test(query) || setRequest(query).festival;
  const all = closestWords(terms, ALL_WORDS),
    request = all && setRequest(all.join(' '));
  if (all && (asks || request?.festival)) return { wanted: true, sets: findSets(all, true) };
  const words = closestWords(terms, ARTIST_WORDS);
  if (
    !words?.every(
      (word, index) =>
        word === terms[index] ||
        (word[0] === terms[index][0] && Math.min(word.length, terms[index].length + 1) >= 6),
    ) ||
    (words.length === 1 && terms[0].length < 7)
  )
    return null;
  const name = ` ${words.join(' ')} `;
  return {
    wanted: false,
    sets: findSets(words, false).filter((set) => ` ${set.artist.join(' ')} `.includes(name)),
  };
}

/**
 * Full festival sets that fit what somebody is typing. They cost no search. `wanted` tells
 * whether the words ask for a set and not only name an artist.
 */
export function suggestSets(query: string, count = 5) {
  const terms = setWords(query.slice(0, 100));
  if (terms.join(' ').length < 3) return { wanted: false, sets: [] };
  const { festival, asks } = setRequest(query),
    exact = { wanted: asks, sets: findSets(terms, festival) },
    found = exact.sets.length ? exact : (correctedSets(terms, query) ?? exact);
  return {
    wanted: found.wanted,
    sets: found.sets.slice(0, count).map(({ id, name }) => ({ id, name })),
  };
}

/** What concert radio can choose from before it searches YouTube. */
export const festivalLibrary: Omit<ConcertLibrary, 'load'> = {
  performers: (id) => SETS.find((set) => set.id === id)?.performers ?? [],
  by(name) {
    const wanted = normalized(name),
      alone = (set: (typeof SETS)[number]) => Number(normalized(set.performers[0]) === wanted);
    return SETS.filter((set) => set.performers.some((item) => normalized(item) === wanted))
      .sort((a, b) => alone(b) - alone(a))
      .map((set) => set.id);
  },
  beside(id) {
    const festival = SETS.find((set) => set.id === id)?.festival;
    return SETS.filter((set) => set.festival === festival && set.id !== id).map((set) => set.id);
  },
};
