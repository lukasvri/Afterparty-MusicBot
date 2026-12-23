import { normalized } from './matching.ts';
import { metadataAiGenerated } from './music-content.ts';
import type { RadioContentVerifier } from './youtube-content.ts';
import type { PublicTrack, Track } from './types.ts';

/** A whole performance: a DJ set, festival show or club stream recording. */
export function isRadioSet(track: Pick<Track, 'live' | 'duration'>) {
  return (
    !track.live &&
    Number.isFinite(track.duration) &&
    track.duration >= 1200 &&
    track.duration <= 6 * 3600
  );
}

/** Our own list of festival sets. It knows who plays, but not whether a video still works. */
export type ConcertLibrary = {
  /** The billing and everybody in it. Empty for a set that is not in the library. */
  performers: (id: string) => string[];
  /** Sets by exactly this performer, newest first. Shared sets come last. */
  by: (name: string) => string[];
  /** Other sets from the same festival and year. */
  beside: (id: string) => string[];
  /** Video details. Sets that are gone are left out. */
  load: (ids: string[]) => Promise<Track[]>;
};

export type ConcertRadioInput = {
  seed: Track;
  recent: PublicTrack[];
  excluded: string[];
  /** Full YouTube search, not limited to the Music category. */
  search: (query: string) => Promise<Track[]>;
  relatedPerformers: (names: string[]) => Promise<{ artist: string; related: string[] } | null>;
  verifyContent: RadioContentVerifier;
  library?: ConcertLibrary;
  /** Performers without a fitting set and library sets that are gone or refused, tried after all others. */
  barren?: Set<string>;
};

// Song loops and albums are long but are not performances.
const notPerformance =
  /\b(?:(?:\d+|one|two|ten)\s*hours?\s+(?:loop|version)|loop(?:ed)?|full album|reactions?|reacts|tutorials?|interviews?|podcasts?|documentar(?:y|ies)|vlogs?|trailer|teaser|aftermovie|how to|lesson|breakdown|compilation|best of|top \d+|mashup|megamix)\b/i;
// Words around a performer's name in set titles: venues, broadcasts and weekends.
const noise =
  /\b(?:live|full|dj[\s-]sets?|set|sets|official|video|audio|hd|4k|uhd|mainstage|main stage|stage|we\d|w\d|weekend \d|day \d|19\d\d|20\d\d)\b/gi;

/** Plausible performer names in a set title and its channel, best first. */
export function setPerformers(track: Pick<Track, 'title' | 'artist'>): string[] {
  const parts = track.title
    .replace(/[[(][^\])]*[\])]/g, ' ')
    .split(/\s*(?:\||@|[-–—:]\s|\s(?:live|at|for|from|presents|in)\s)\s*/i)
    .map((part) => part.replace(noise, ' ').replace(/\s+/g, ' ').trim())
    .filter((part) => part.length >= 2 && part.length <= 60);
  const channel = track.artist.replace(/\s*(?:-\s*topic|vevo|official|music|tv)\s*$/i, '').trim();
  return [...new Set([...parts, channel].filter(Boolean))].slice(0, 4);
}

/** Details for one set can take seconds, so only the best few are looked up for each pick. */
const LIBRARY_SETS = 4;
/** The same small check budget as song radio keeps room controls responsive. */
const CONTENT_CHECKS = 4;

/**
 * Follow a set with a full set by a related performer. The catalogs name related artists. Our
 * own library supplies their sets when it can, and YouTube the rest. All must pass the AI check.
 */
export async function selectConcertRadio(input: ConcertRadioInput): Promise<Track | null> {
  const { library } = input;
  const billed = library?.performers(input.seed.id) ?? [];
  const own = billed.length ? billed : setPerformers(input.seed);
  // The catalog knows few smaller performers. Their own other sets are the next best thing.
  const performers =
    (await input.relatedPerformers(own).catch(() => null)) ??
    (own[0] ? { artist: own[0], related: own.slice(1, 3) } : null);
  if (!performers) return null;
  const played = new Set([
    input.seed.id,
    ...input.excluded,
    ...input.recent.map((track) => track.id),
  ]);
  const heard = [input.seed, ...input.recent].map((track) =>
    normalized(`${track.title} ${track.artist}`),
  );
  const fresh = (name: string) =>
    !heard.some((title) => ` ${title} `.includes(` ${normalized(name)} `));
  const last = (name: string) =>
    heard.findLastIndex((title) => ` ${title} `.includes(` ${normalized(name)} `));
  const empty = (name: string) => Number(input.barren?.has(normalized(name)) ?? false);
  // Related performers not heard recently first, then the one heard longest ago.
  const names = [
    ...performers.related.filter(fresh),
    ...[...performers.related.filter((name) => !fresh(name)), performers.artist].sort(
      (a, b) => last(a) - last(b),
    ),
  ].sort((a, b) => empty(a) - empty(b));
  let checks = 0;
  const playable = (track: Track) =>
    isRadioSet(track) &&
    !played.has(track.id) &&
    track.embeddable &&
    (track.source ?? 'youtube') === 'youtube' &&
    track.music !== false &&
    track.aiGenerated !== true &&
    metadataAiGenerated(track.title, track.artist) !== true &&
    !notPerformance.test(track.title);
  const checked = async (track: Track) => {
    checks++;
    return (await input.verifyContent(track).catch(() => 'unknown')) === 'not-observed'
      ? { ...track, radioRelatedTo: input.seed.id }
      : null;
  };

  if (library) {
    // Without related artists the performer's own sets are close, but not two of them in a row.
    const lately = [...new Map(input.recent.map((track) => [track.id, track])).values()].slice(-2);
    const same = (a: string, b: string) => normalized(a) === normalized(b);
    const enough = (name: string) =>
      lately.length === 2 &&
      lately.every((track) => library.performers(track.id).some((item) => same(item, name)));
    const unplayed = (ids: string[]) => ids.filter((id) => !played.has(id));
    const sets = names.filter((name) => !enough(name)).map((name) => unplayed(library.by(name)));
    const gone = (id: string) => Number(input.barren?.has('set:' + id) ?? false);
    const ids = [
      ...new Set([
        // One set by everybody before the second by anybody.
        ...[0, 1].flatMap((turn) => sets.flatMap((mine) => mine[turn] ?? [])),
        ...unplayed(library.beside(input.seed.id)).filter((id) =>
          library.performers(id).every(fresh),
        ),
      ]),
    ]
      .sort((a, b) => gone(a) - gone(b))
      .slice(0, LIBRARY_SETS);
    const found = ids.length ? await library.load(ids).catch(() => null) : null;
    for (const id of found ? ids : []) {
      const track = found!.find((item) => item.id === id);
      if (!track || !playable(track)) {
        // No answer at all is more likely a slow source than four lost sets.
        if (found!.length || id === ids[0]) input.barren?.add('set:' + id);
        continue;
      }
      const next = await checked(track);
      if (next) return next;
      input.barren?.add('set:' + id);
    }
  }

  let searches = 0;
  for (const name of names) {
    if (searches >= 3 || checks >= CONTENT_CHECKS) break;
    searches++;
    let found: Track[];
    try {
      found = await input.search(`${name} live set`);
    } catch {
      continue;
    }
    const wanted = normalized(name);
    for (const track of found.slice(0, 10)) {
      const label = ` ${normalized(`${track.title} ${track.artist}`)} `;
      if (!playable(track) || !label.includes(` ${wanted} `)) continue;
      if (checks >= CONTENT_CHECKS) return null;
      const next = await checked(track);
      if (next) return next;
    }
    input.barren?.add(wanted);
  }
  return null;
}
