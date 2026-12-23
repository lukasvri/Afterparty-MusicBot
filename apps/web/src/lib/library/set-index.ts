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
let known: ReturnType<typeof readPeople> | undefined;
/** Read when a page first needs the artists. */
const people = () => (known ??= readPeople());
function readPeople() {
  const members = new Map<FestivalSet, string[]>(),
    credits = new Map<string, FestivalSet>(),
    names = new Map<string, string>(),
    counts = new Map<string, number>();
  for (const set of SET_INDEX) {
    const own = membersOf(set.artist).map((name) => {
      const key = normalized(name);
      names.set(key, name);
      return key;
    });
    members.set(set, own);
    credits.set(normalized(set.artist), set);
  }
  for (const set of concertSets())
    for (const key of members.get(set) ?? []) counts.set(key, (counts.get(key) ?? 0) + 1);
  return { members, credits, names, counts };
}
export const artistName = (key: string) =>
  key ? (people().names.get(key) ?? people().credits.get(key)?.artist) : undefined;

/** Everybody who plays in these sets, by name. */
export function artistsIn(sets: readonly FestivalSet[]): SetArtist[] {
  const { members, names } = people(),
    counts = new Map<string, number>();
  for (const key of sets.flatMap((set) => members.get(set) ?? []))
    if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  return [...counts]
    .map(([key, count]) => ({ key, name: names.get(key)!, count }))
    .sort((a, b) => (a.key < b.key ? -1 : 1));
}
/** The sets of an artist, or of everybody on a shared set. */
export function setsBy(sets: readonly FestivalSet[], key: string) {
  const { members, credits, names } = people();
  const credit = names.has(key) ? undefined : credits.get(key),
    wanted = (credit && members.get(credit)) ?? [key];
  return sets.filter((set) => members.get(set)?.some((name) => wanted.includes(name)));
}

/** The best known artists of the newest year, each once. */
export function highlights(sets: readonly FestivalSet[], count: number) {
  const { counts } = people(),
    seen = new Set<string>();
  return sets
    .map((set) => ({ set, key: normalized(set.artist) }))
    .sort(
      (a, b) =>
        b.set.year - a.set.year ||
        (a.set.year === sets[0]?.year ? (counts.get(b.key) ?? 0) - (counts.get(a.key) ?? 0) : 0),
    )
    .filter(({ key }) => !seen.has(key) && seen.add(key))
    .slice(0, count)
    .map(({ set }) => set);
}
