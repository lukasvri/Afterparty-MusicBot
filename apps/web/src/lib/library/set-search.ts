import { normalized } from '../../../../../services/core/src/matching.ts';
import { closestWords, hasWord, setWords } from '../../../../../services/core/src/set-words.ts';

/** What a festival set needs to be found, shown and played. */
export type FestivalSet = Readonly<{
  videoId: string;
  artist: string;
  title: string;
  eventId: string;
  eventName: string;
  year: number;
  stage?: string;
}>;
export type FoundSets<Entry extends FestivalSet = FestivalSet> = {
  sets: Entry[];
  /** What was searched for instead, when nothing fits the words as they were typed. */
  corrected?: string;
  /** The artist, when these are other sets than the festival or year that was asked for. */
  others?: string;
};
export const FEATURED_SETS = 8;

export const wordsOf = (entry: FestivalSet) =>
  setWords(`${entry.artist} ${entry.title} ${entry.stage ?? ''} ${entry.eventName} ${entry.year}`);

/** Finds sets in the whole catalog, or in the compact index of it. */
export function setLibrary<Entry extends FestivalSet>(
  catalog: readonly Entry[],
  wordsIn: (entry: Entry) => string[] = wordsOf,
) {
  let read: Map<Entry, string[]> | undefined;
  /** Read at the first search, because most pages with sets on them never see one. */
  const words = () => (read ??= new Map(catalog.map((entry) => [entry, wordsIn(entry)])));
  /** Sets from one festival or all of them, newest year first. Zero means every year. */
  function concertSets(eventId = '', year = 0): Entry[] {
    const seen = new Set<string>();
    return catalog
      .filter(
        (entry) =>
          (!eventId || entry.eventId === eventId) &&
          (!year || entry.year === year) &&
          !seen.has(entry.videoId) &&
          seen.add(entry.videoId),
      )
      .sort((a, b) => b.year - a.year);
  }

  /** Every telling word must occur, in any order. Sets by the artist come before sets that mention them. */
  function searchSets(sets: readonly Entry[], query: string): Entry[] {
    const terms = setWords(query),
      wanted = terms.join(' '),
      last = terms.length - 1;
    if (!wanted) return [...sets];
    const rank = (entry: Entry) => {
      const artist = setWords(entry.artist).join(' ');
      if (artist === wanted) return 0;
      if (artist.startsWith(wanted)) return 1;
      return terms.some((term) => artist.includes(term)) ? 2 : 3;
    };
    return sets
      .filter((entry) =>
        terms.every((term, index) => hasWord(words().get(entry) ?? [], term, index === last)),
      )
      .map((entry) => ({ entry, rank: rank(entry) }))
      .sort((a, b) => a.rank - b.rank)
      .map(({ entry }) => entry);
  }

  let vocabulary: string[] | undefined, festivalWords: Set<string> | undefined;

  /** Like searchSets, and when that finds nothing, what somebody most likely meant. */
  function findSets(sets: readonly Entry[], query: string): FoundSets<Entry> {
    const exact = searchSets(sets, query);
    if (exact.length) return { sets: exact };
    vocabulary ??= [...new Set([...words().values()].flat())];
    const typed = setWords(query),
      meant = closestWords(typed, vocabulary),
      corrected = meant?.join(' ');
    const near = corrected ? searchSets(sets, corrected) : [];
    if (near.length) return { sets: near, corrected };
    const festivals = (festivalWords ??= new Set(
      catalog.flatMap((entry) => setWords(entry.eventName)),
    ));
    const others = (meant ?? typed)
      .filter((word) => !festivals.has(word) && !/\d/.test(word))
      .join(' ');
    const elsewhere =
      others && others !== (corrected ?? typed.join(' '))
        ? searchSets(sets, others).filter((entry) =>
            setWords(entry.artist).join(' ').includes(others),
          )
        : [];
    return elsewhere.length ? { sets: elsewhere, others } : { sets: [] };
  }

  let headliners: Entry[] | undefined;
  /** The newest set of well-known artists. Every turn shows others; how often festivals publish an artist tells how known they are. */
  function featuredSets(turn: number, count = FEATURED_SETS): Entry[] {
    if (!headliners) {
      const byArtist = new Map<string, Entry[]>();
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

  return { concertSets, searchSets, findSets, featuredSets };
}

const USUAL =
  'live at the a in full set dj music festival official video hd 4k from by and x b2b'.split(' ');
/** The title, when it says more than the artist, festival, year and stage beside it. */
export function titleDetail(entry: FestivalSet): string {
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
