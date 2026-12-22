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

export type ConcertRadioInput = {
  seed: Track;
  recent: PublicTrack[];
  excluded: string[];
  /** Full YouTube search, not limited to the Music category. */
  search: (query: string) => Promise<Track[]>;
  relatedPerformers: (names: string[]) => Promise<{ artist: string; related: string[] } | null>;
  verifyContent: RadioContentVerifier;
  /** Performers without a fitting set, tried again after everybody else. */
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

/**
 * Follow a set with a full set by a related performer. Deezer names related
 * artists; YouTube supplies their sets, which must still pass the AI check.
 */
export async function selectConcertRadio(input: ConcertRadioInput): Promise<Track | null> {
  const own = setPerformers(input.seed);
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
  let searches = 0,
    checks = 0;
  for (const name of names) {
    if (searches >= 3) break;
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
      if (
        !isRadioSet(track) ||
        played.has(track.id) ||
        !track.embeddable ||
        (track.source ?? 'youtube') !== 'youtube' ||
        track.music === false ||
        track.aiGenerated === true ||
        metadataAiGenerated(track.title, track.artist) === true ||
        notPerformance.test(track.title) ||
        !label.includes(` ${wanted} `)
      )
        continue;
      // The same small check budget as song radio keeps room controls responsive.
      if (checks >= 4) return null;
      checks++;
      if ((await input.verifyContent(track).catch(() => 'unknown')) !== 'not-observed') continue;
      return { ...track, radioRelatedTo: input.seed.id };
    }
    input.barren?.add(wanted);
  }
  return null;
}
