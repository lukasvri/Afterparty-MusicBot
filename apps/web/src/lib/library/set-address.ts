/** What the page for festival sets shows. All of it is in the address, so that it can be shared. */
export type SetChoice = {
  /** Empty for all of them. */
  festival: string;
  /** Zero for every year. */
  year: number;
  /** An artist's name as `normalized` writes it. */
  artist: string;
  query: string;
  /** The list of artists in place of the sets. */
  artists: boolean;
  /** One set that somebody shared. */
  set: string;
};
export const EVERY_SET: Readonly<SetChoice> = {
  festival: '',
  year: 0,
  artist: '',
  query: '',
  artists: false,
  set: '',
};
const NAMES = ['festival', 'year', 'artist', 'q', 'by', 'set'];

/** Anything that no link of ours contains is left out. */
export function readSetChoice(search: Pick<URLSearchParams, 'get'>): SetChoice {
  const text = (name: string, pattern: RegExp) => pattern.exec(search.get(name) ?? '')?.[0] ?? '';
  return {
    festival: text('festival', /^[a-z\d-]{1,60}$/),
    year: Number(text('year', /^20\d\d$/)),
    artist: text('artist', /^[\p{L}\p{N}-]{1,100}$/u).replaceAll('-', ' '),
    query: (search.get('q') ?? '').slice(0, 120),
    artists: search.get('by') === 'artist',
    set: text('set', /^[\w-]{11}$/),
  };
}

export function writeSetChoice(search: URLSearchParams, choice: SetChoice | null) {
  for (const name of NAMES) search.delete(name);
  if (!choice) return;
  const { festival, year, artist, query, artists, set } = choice;
  if (festival) search.set('festival', festival);
  if (year) search.set('year', String(year));
  if (artist) search.set('artist', artist.replaceAll(' ', '-'));
  if (query.trim()) search.set('q', query.trim());
  if (artists) search.set('by', 'artist');
  if (set) search.set('set', set);
}

export const sameChoice = (a: SetChoice, b: SetChoice) =>
  (Object.keys(EVERY_SET) as (keyof SetChoice)[]).every((name) => a[name] === b[name]);

/** For somebody else, so it never contains the room it was copied in. */
export function setsLink(origin: string, choice: SetChoice) {
  const url = new URL('/sets', origin);
  writeSetChoice(url.searchParams, choice);
  return url.href;
}
