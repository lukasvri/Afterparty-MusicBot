import { CONCERT_CATALOG, type ConcertRecording } from '../../../../../lib/concert-catalog.ts';
import { normalized } from '../../../../../services/core/src/matching.ts';
import { closestWords, hasWord, setWords } from '../../../../../services/core/src/set-words.ts';

const words = new Map(
  CONCERT_CATALOG.map((entry) => [
    entry,
    setWords(
      `${entry.artist} ${entry.title} ${entry.stage ?? ''} ${entry.eventName} ${entry.year}`,
    ),
  ]),
);

/** Sets from one festival or all of them, newest year first. Zero means every year. */
export function concertSets(eventId = '', year = 0): ConcertRecording[] {
  const seen = new Set<string>();
  return CONCERT_CATALOG.filter(
    (entry) =>
      (!eventId || entry.eventId === eventId) &&
      (!year || entry.year === year) &&
      !seen.has(entry.videoId) &&
      seen.add(entry.videoId),
  ).sort((a, b) => b.year - a.year);
}

/** Every telling word must occur, in any order. Sets by the artist come before sets that mention them. */
export function searchSets(sets: readonly ConcertRecording[], query: string): ConcertRecording[] {
  const terms = setWords(query),
    wanted = terms.join(' '),
    last = terms.length - 1;
  if (!wanted) return [...sets];
  const rank = (entry: ConcertRecording) => {
    const artist = setWords(entry.artist).join(' ');
    if (artist === wanted) return 0;
    if (artist.startsWith(wanted)) return 1;
    return terms.some((term) => artist.includes(term)) ? 2 : 3;
  };
  return sets
    .filter((entry) =>
      terms.every((term, index) => hasWord(words.get(entry) ?? [], term, index === last)),
    )
    .map((entry) => ({ entry, rank: rank(entry) }))
    .sort((a, b) => a.rank - b.rank)
    .map(({ entry }) => entry);
}

const vocabulary = [...new Set([...words.values()].flat())];
const festivalWords = new Set(CONCERT_CATALOG.flatMap((entry) => setWords(entry.eventName)));

export type FoundSets = {
  sets: ConcertRecording[];
  /** What was searched for instead, when nothing fits the words as they were typed. */
  corrected?: string;
  /** The artist, when these are other sets than the festival or year that was asked for. */
  others?: string;
};
/** Like searchSets, and when that finds nothing, what somebody most likely meant. */
export function findSets(sets: readonly ConcertRecording[], query: string): FoundSets {
  const exact = searchSets(sets, query);
  if (exact.length) return { sets: exact };
  const typed = setWords(query),
    meant = closestWords(typed, vocabulary),
    corrected = meant?.join(' ');
  const near = corrected ? searchSets(sets, corrected) : [];
  if (near.length) return { sets: near, corrected };
  const others = (meant ?? typed)
    .filter((word) => !festivalWords.has(word) && !/\d/.test(word))
    .join(' ');
  const elsewhere =
    others && others !== (corrected ?? typed.join(' '))
      ? searchSets(sets, others).filter((entry) =>
          setWords(entry.artist).join(' ').includes(others),
        )
      : [];
  return elsewhere.length ? { sets: elsewhere, others } : { sets: [] };
}

const USUAL =
  'live at the a in full set dj music festival official video hd 4k from by and x b2b'.split(' ');
/** The title, when it says more than the artist, festival, year and stage beside it. */
export function titleDetail(entry: ConcertRecording): string {
  const known = new Set([
    ...USUAL,
    ...normalized(`${entry.artist} ${entry.eventName} ${entry.year} ${entry.stage ?? ''}`).split(
      ' ',
    ),
  ]);
  const extra = normalized(entry.title)
    .split(' ')
    .filter((word) => !known.has(word))
    .join(' ');
  const weekend = /^(?:we|weekend) ?(\d)$/.exec(extra);
  return weekend ? `Weekend ${weekend[1]}` : extra && entry.title;
}

export const FEATURED_SETS = 8;
let headliners: ConcertRecording[] | undefined;
/** The newest set of well-known artists. Every turn shows others; how often festivals publish an artist tells how known they are. */
export function featuredSets(turn: number, count = FEATURED_SETS): ConcertRecording[] {
  if (!headliners) {
    const byArtist = new Map<string, ConcertRecording[]>();
    for (const entry of concertSets()) {
      const artist = normalized(entry.artist);
      byArtist.set(artist, [...(byArtist.get(artist) ?? []), entry]);
    }
    headliners = [...byArtist.values()]
      .sort((a, b) => b.length - a.length)
      .slice(0, 40)
      .map(([newest]) => newest!);
  }
  const step = Math.floor(headliners.length / count);
  // Every selection mixes the biggest names with others.
  return Array.from({ length: count }, (_, index) => headliners![(turn % step) + index * step]!);
}
