import data from './festival-sets.json' with { type: 'json' };
import { normalized } from './matching.ts';

type FestivalSet = {
  id: string;
  name: string;
  year: number;
  artist: string;
  words: string[];
  stage: string[];
};
/** Words that ask for a whole set without naming one. */
const ASKS = new Set('live set sets liveset full dj concert festival weekend'.split(' '));
const SETS: FestivalSet[] = Object.entries(
  data as Record<string, Record<string, Record<string, string>>>,
)
  .flatMap(([event, years]) =>
    Object.entries(years).flatMap(([year, sets]) =>
      Object.entries(sets).map(([id, value]) => {
        const [artist, detail] = value.split(' | ');
        return {
          id,
          name: [artist, `${event} ${year}`, detail, 'full set'].filter(Boolean).join(' · '),
          year: Number(year),
          artist: normalized(artist),
          words: normalized(`${artist} ${event} ${year}`).split(' '),
          stage: normalized(detail ?? '').split(' '),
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
  const typed = normalized(query).split(' '),
    terms = typed.filter((term) => !ASKS.has(term)),
    name = terms.join(' ');
  if (name.length < 3) return { wanted: false, sets: [] };
  const begins = (words: string[], term: string) => words.some((word) => word.startsWith(term)),
    byArtist = (set: FestivalSet) => ` ${set.artist}`.includes(` ${name}`),
    // A stage alone is more often a word from a song.
    found = SETS.filter(
      (set) =>
        terms.some((term) => begins(set.words, term)) &&
        terms.every((term) => begins(set.words, term) || begins(set.stage, term)),
    ).sort(
      (a, b) =>
        Number(b.artist === name) - Number(a.artist === name) ||
        Number(byArtist(b)) - Number(byArtist(a)),
    );
  return {
    wanted: terms.length < typed.length || (found.length > 0 && !byArtist(found[0])),
    sets: found.slice(0, count).map(({ id, name }) => ({ id, name })),
  };
}
