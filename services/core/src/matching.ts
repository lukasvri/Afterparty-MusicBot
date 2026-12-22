import type { Track } from './types.ts';
export type CatalogSong = {
  id?: string;
  isrc?: string;
  title: string;
  artist: string;
  artistCredit?: string;
  /** Separate credited artists, lead first, when the catalog provides them. */
  artists?: string[];
  duration: number;
};
export const normalized = (value: string) =>
  value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/ø/g, 'o')
    .replace(/æ/g, 'ae')
    .replace(/(?<=\p{L})['’‘`´](?=\p{L})/gu, '')
    .replace(/(?<=\p{L})\$(?=\p{L})/gu, 's')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
const versions = [
  'remix',
  'live',
  'acoustic',
  'instrumental',
  'karaoke',
  'cover',
  'sped up',
  'slowed',
  'radio edit',
  'extended',
  'nightcore',
  '8d',
  'bass boosted',
  'reverb',
  'bootleg',
  'mashup',
  'vip',
  'festival mix',
  'club mix',
  'tutorial',
  'covered',
  'akustisk',
];
const channelSuffix = /(?:topic|vevo|official|music)$/;
export function channelName(value: string) {
  let name = normalized(value).replace(/ /g, '');
  for (let previous = ''; name !== previous;) {
    previous = name;
    name = name.replace(channelSuffix, '');
  }
  return name;
}
// Catalog edition notes and credits name the same recording, so they must not
// be required in an upload title. Version markers such as Live or Radio Edit stay.
const remaster = String.raw`(?:\d{4}\s+)?remaster(?:ed)?(?:\s+\d{4})?(?:\s+version)?`;
// A note ends at the next " - " segment, so a later "- Live" is still checked.
const noteText = String.raw`(?:(?!\s+-\s+).)+`;
const editionNote = new RegExp(
  String.raw`\s+-\s+(?:${remaster}|(?:single|album|original|mono|stereo)\s+version|original\s+mix|mono|stereo|from\s+(?:["“]|the\s)${noteText}|(?:feat\.?|ft\.?|featuring|with)\s+${noteText})(?=\s+-\s+|$)`,
  'gi',
);
const bracketNote = new RegExp(
  String.raw`\s*[([]\s*(?:${remaster}|(?:feat\.?|ft\.?|featuring|with)\s+[^)\]]+)\s*[)\]]`,
  'gi',
);
export function catalogTitle(title: string) {
  const base = title.replace(bracketNote, '').replace(editionNote, '').trim();
  return base || title;
}
const ignoredTitleWords = new Set(['feat', 'ft', 'official', 'audio', 'video']);
const words = (value: string) => {
  const all = normalized(value).split(' ').filter(Boolean),
    long = all.filter((w) => w.length > 1 || /\d/.test(w));
  return long.length ? long : all;
};
export function scoreMatch(source: CatalogSong, track: Track) {
  if (track.live || !Number.isFinite(track.duration) || track.duration <= 0) return 0;
  if (
    source.duration > 0 &&
    Math.abs(track.duration - source.duration) > Math.max(12, Math.min(30, source.duration * 0.08))
  )
    return 0;
  const title = normalized(track.title),
    wanted = normalized(catalogTitle(source.title)),
    artist = normalized(track.artist);
  // A version word in the song title or verified artist credit cannot stand in
  // for a second, explicit version marker supplied by the catalog.
  const separator = /\s+[-:\u2013\u2014]\s+/.exec(track.title);
  const recordingTitle =
    separator && normalized(track.title.slice(0, separator.index)) === normalized(source.artist)
      ? normalized(track.title.slice(separator.index + separator[0].length))
      : title;
  for (const version of versions) {
    const pattern = new RegExp('\\b' + version + '\\b', 'g');
    if ((recordingTitle.match(pattern)?.length ?? 0) !== (wanted.match(pattern)?.length ?? 0))
      return 0;
  }
  const plainWords = words(wanted).filter((w) => !ignoredTitleWords.has(w));
  const wantedWords = plainWords.length ? plainWords : words(wanted);
  const artists = words(source.artist);
  const actual = new Set((title + ' ' + artist).split(' ')),
    titleWords = new Set(title.split(' '));
  // "&" normalizes away, so it stands in for a wanted "and".
  if (track.title.includes('&')) titleWords.add('and');
  if (wantedWords.some((w) => /^\d+$/.test(w) && !titleWords.has(w))) return 0;
  // The remixer names the recording, so no word of that name may be missing.
  const remixer = /(?:\s-\s|[([])([^()[\]]*)\bremix\b/i.exec(catalogTitle(source.title))?.[1];
  if (remixer && words(remixer).some((w) => !titleWords.has(w))) return 0;
  const titleScore =
    wantedWords.filter((w) => titleWords.has(w)).length / Math.max(1, wantedWords.length);
  // With several credited artists the lead must appear; featured artists often
  // do not in an upload of the same recording. Only structured catalog credits
  // count, because a single artist name can contain a comma.
  const credits = source.artists?.filter((name) => words(name).length) ?? [];
  const lead = credits.length > 1 ? words(credits[0]) : [];
  const ownChannel =
    channelName(track.artist) === normalized(credits[0] ?? source.artist).replace(/ /g, '');
  const leadFound = ownChannel || (lead.length > 0 && lead.every((w) => actual.has(w)));
  if (lead.length && !leadFound) return 0;
  const artistScore = Math.max(
    artists.filter((w) => actual.has(w)).length / Math.max(1, artists.length),
    leadFound ? 0.8 : 0,
  );
  if (titleScore < 0.8 || artistScore < 0.6) return 0;
  return (
    titleScore * 0.55 +
    artistScore * 0.35 +
    (source.duration > 0 ? 1 - Math.min(1, Math.abs(track.duration - source.duration) / 30) : 0.5) *
      0.1
  );
}
const radioEdit = /\s*(?:-\s*radio edit(?=\s*$)|[([]\s*radio edit\s*[)\]])/i;
/**
 * Catalogs and uploads often disagree about writing "Radio Edit" on the same recording. Only a
 * nearly equal length shows that it is the same one.
 */
export function scoreRadioEdit(source: CatalogSong, track: Track) {
  if (
    !source.duration ||
    Math.abs(track.duration - source.duration) > 3 ||
    radioEdit.test(source.title) === radioEdit.test(track.title)
  )
    return 0;
  return scoreMatch(
    { ...source, title: source.title.replace(radioEdit, '') },
    { ...track, title: track.title.replace(radioEdit, '') },
  );
}
/** Order for uploads that all passed: the artist's own channel, then the closest title. */
export function preferMatch(source: CatalogSong, track: Track) {
  const lead = normalized(source.artists?.[0] ?? source.artist).replace(/ /g, '');
  const known = new Set([
    ...normalized(source.title + ' ' + source.artist).split(' '),
    ...normalized(track.artist).split(' '),
    ...['official', 'audio', 'video', 'music', 'feat', 'ft', 'hd', 'hq', '4k', 'original', 'mix'],
  ]);
  return {
    ai: Number(track.aiGenerated === true),
    own: Number(
      channelName(track.artist) === lead && Math.abs(track.duration - source.duration) <= 5,
    ),
    extra: new Set(
      normalized(track.title)
        .split(' ')
        .filter((w) => !known.has(w)),
    ).size,
  };
}
export async function mapLimited<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const result: R[] = new Array(items.length);
  let index = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (index < items.length) {
        const i = index++;
        result[i] = await fn(items[i]);
      }
    }),
  );
  return result;
}
