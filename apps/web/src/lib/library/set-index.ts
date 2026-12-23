import index from '../../../../../lib/set-index.json' with { type: 'json' };
import { normalized } from '../../../../../services/core/src/matching.ts';
import { performersOf, setWords } from '../../../../../services/core/src/set-words.ts';
import { setLibrary, wordsOf, type FestivalSet } from './set-search.ts';

type Row = [
  videoId: string,
  event: number,
  year: number,
  artist: string,
  stage?: string,
  title?: string,
  words?: string,
];
const rows = new Map(
  (index.sets as Row[]).map(([videoId, event, year, artist, stage, title = '', words = '']) => {
    const [eventId, eventName] = index.events[event]!;
    return [
      { videoId, artist, title, eventId, eventName, year, stage } as FestivalSet,
      words,
    ] as const;
  }),
);
/** Every festival set as the catalog lists it, without its sources. `npm run festival:sync` writes it. */
export const SET_INDEX: readonly FestivalSet[] = [...rows.keys()];

export const { concertSets, findSets, searchSets, featuredSets } = setLibrary(SET_INDEX, (set) => [
  ...wordsOf(set),
  ...setWords(rows.get(set) ?? ''),
]);

export const setById = (videoId: string) => SET_INDEX.find((set) => set.videoId === videoId);
export const yearsOf = (sets: readonly FestivalSet[]) => [...new Set(sets.map(({ year }) => year))];

/** The festivals, the one with the most sets first. */
export const FESTIVALS = [...new Map(SET_INDEX.map((set) => [set.eventId, set.eventName]))]
  .map(([id, name]) => {
    const sets = concertSets(id);
    return { id, name, count: sets.length, years: yearsOf(sets) };
  })
  .sort((a, b) => b.count - a.count);

export type SetArtist = { key: string; name: string; count: number };
/** A shared set belongs to each of its artists, and is no artist itself. The whole credit comes first. */
const membersOf = (artist: string) => {
  const all = performersOf(artist);
  return all.length > 1 ? all.slice(1) : all;
};
const members = new Map(
  SET_INDEX.map((set) => [set, membersOf(set.artist).map((name) => normalized(name))]),
);
const credits = new Map(SET_INDEX.map((set) => [normalized(set.artist), set]));
const names = new Map(
  SET_INDEX.flatMap((set) => membersOf(set.artist).map((name) => [normalized(name), name])),
);
export const artistName = (key: string) => names.get(key) ?? credits.get(key)?.artist;

/** Everybody who plays in these sets, by name. */
export function artistsIn(sets: readonly FestivalSet[]): SetArtist[] {
  const counts = new Map<string, number>();
  for (const key of sets.flatMap((set) => members.get(set) ?? []))
    if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  return [...counts]
    .map(([key, count]) => ({ key, name: names.get(key)!, count }))
    .sort((a, b) => (a.key < b.key ? -1 : 1));
}
/** The sets of an artist, or of everybody on a shared set. */
export function setsBy(sets: readonly FestivalSet[], key: string) {
  const credit = names.has(key) ? undefined : credits.get(key),
    wanted = (credit && members.get(credit)) ?? [key];
  return sets.filter((set) => members.get(set)?.some((name) => wanted.includes(name)));
}

const fame = new Map(artistsIn(concertSets()).map(({ key, count }) => [key, count]));
/** The best known artists of the newest year, each once. */
export function highlights(sets: readonly FestivalSet[], count: number) {
  const known = (set: FestivalSet) => fame.get(normalized(set.artist)) ?? 0,
    newest = sets.filter(({ year }) => year === sets[0]?.year),
    seen = new Set<string>();
  return [...newest]
    .sort((a, b) => known(b) - known(a))
    .concat(sets.filter((set) => !newest.includes(set)))
    .filter(({ artist }) => !seen.has(normalized(artist)) && seen.add(normalized(artist)))
    .slice(0, count);
}
