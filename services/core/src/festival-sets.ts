import data from './festival-sets.json' with { type: 'json' };
import { hasWord, setRequest, setWords } from './set-words.ts';

const SETS = Object.entries(data as Record<string, Record<string, Record<string, string>>>)
  .flatMap(([event, years]) =>
    Object.entries(years).flatMap(([year, sets]) =>
      Object.entries(sets).map(([id, value]) => {
        const [artist, detail] = value.split(' | ');
        return {
          id,
          name: [artist, `${event} ${year}`, detail, 'full set'].filter(Boolean).join(' · '),
          year: Number(year),
          artist: setWords(artist),
          words: setWords(`${value} ${event} ${year}`),
        };
      }),
    ),
  )
  .sort((a, b) => b.year - a.year);

/**
 * Full festival sets that fit what somebody is typing. They cost no search. `wanted` tells
 * whether the words ask for a set and not only name an artist.
 */
export function suggestSets(query: string, count = 5) {
  const terms = setWords(query.slice(0, 100)),
    name = terms.join(' ');
  if (name.length < 3) return { wanted: false, sets: [] };
  const { festival, asks } = setRequest(query),
    last = terms.length - 1,
    matches = (words: string[]) => (term: string, index: number) =>
      hasWord(words, term, index === last),
    byArtist = (set: (typeof SETS)[number]) => ` ${set.artist.join(' ')}`.includes(` ${name}`),
    isArtist = (set: (typeof SETS)[number]) => set.artist.join(' ') === name,
    found = SETS.filter(
      (set) =>
        // A stage or half a festival name alone is more often a word from a song.
        (festival || terms.some(matches(set.artist))) && terms.every(matches(set.words)),
    ).sort(
      (a, b) =>
        Number(isArtist(b)) - Number(isArtist(a)) || Number(byArtist(b)) - Number(byArtist(a)),
    );
  return { wanted: asks, sets: found.slice(0, count).map(({ id, name }) => ({ id, name })) };
}
