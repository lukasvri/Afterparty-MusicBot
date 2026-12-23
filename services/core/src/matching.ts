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
    // No lookbehind: the website runs this too, and Safari before 16.4 cannot read one.
    .replace(/(\p{L})['’‘`´](?=\p{L})/gu, '$1')
    .replace(/(\p{L})\$(?=\p{L})/gu, '$1s')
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
/**
 * An upload that says this about itself is another arrangement or no song at all. Dub Police is a
 * label that writes its name in the titles.
 */
const altered = new RegExp(
  String.raw`\b(?:a ?cap+el+a|demo|orchestral|piano|restrung|unplugged|stripped|8 ?bit|launchpad|rework(?:ed)?|remake|flip|dub(?! police)|megamix|minimix|type beat|backing track|lo ?fi version|ai (?:version|cover)|reactions?|reacts)\b`,
  'g',
);
const count = (value: string, pattern: RegExp) => value.match(pattern)?.length ?? 0;
/** "Pt. II" and "Part 2" are the same part. Applied before normalizing. */
const parts = new Map(Object.entries({ i: 1, ii: 2, iii: 3, iv: 4, one: 1, two: 2, three: 3 }));
const samePart = (title: string) =>
  title.replace(
    /\b(?:pt|part)\b\.?\s*(iv|i{1,3}|one|two|three|\d+)\b/gi,
    (_, part: string) => `part ${parts.get(part.toLowerCase()) ?? part}`,
  );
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
// These words say how a recording was published, not that it is another one.
const publishing = new Set(
  (
    'original album single main full official video audio music lyric lyrics visual radio extended ' +
    'festival club explicit clean uncensored hd hq 4k uhd stereo mono remaster remastered the new'
  ).split(' '),
);
/** Who or what an "(X Edit)", "(X Mix)" or "(X Version)" in a title is named after. */
function namedEditions(title: string) {
  const plain = title.replace(/\b(?:feat|ft|featuring)\b\.?\s[^()[\]]*/gi, '');
  return [
    ...[...plain.matchAll(/[([]([^()[\]]*)[)\]]/g)].map((note) => note[1]),
    ...plain
      .replace(/[([][^()[\]]*[)\]]/g, '')
      .split(/\s[-\u2013\u2014]\s/)
      .slice(1),
  ].flatMap((note) => {
    const name = /^(.*)\b(?:edit|mix|version)\b/.exec(normalized(note))?.[1] ?? '';
    return name.split(' ').filter((w) => w && !publishing.has(w) && !/^\d{4}$/.test(w));
  });
}
/** Whether only one of the two titles names an edit or version, or names another one. */
function otherEdition(source: CatalogSong, track: Track) {
  const has = (value: string) => {
    const known = new Set(normalized(value).split(' '));
    return (word: string) => known.has(word);
  };
  return (
    !namedEditions(track.title).every(
      has([source.title, source.artist, ...(source.artists ?? [])].join(' ')),
    ) || !namedEditions(catalogTitle(source.title)).every(has(`${track.title} ${track.artist}`))
  );
}
/** Songs of these styles name them in every title, so for another song it is only a hint. */
const foreignStyle = (source: CatalogSong, track: Track) =>
  (normalized(track.title).match(/\b(?:hardstyle|phonk)\b/g) ?? []).some(
    (style) => !normalized(`${source.title} ${source.artist}`).includes(style),
  );
/** Largest difference in seconds between two uploads of one recording. */
const SAME_LENGTH = 5;
export function scoreMatch(song: CatalogSong, upload: Track): number {
  const source = { ...song, title: samePart(song.title) },
    track = { ...upload, title: samePart(upload.title) };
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
  const credited = normalized([source.artist, ...(source.artists ?? [])].join(' '));
  // A catalog often only says Live or Acoustic about a song from an unplugged concert.
  const concert = /\b(?:live|acoustic)\b/.test(wanted),
    arrangement = concert ? title.replace(/\bunplugged\b/g, '') : title;
  const missing = count(wanted, altered) - count(`${title} ${artist}`, altered),
    added = count(arrangement, altered) - count(normalized(source.title), altered);
  if (missing > 0 || (added > 0 && added > count(credited, altered))) return 0;
  if (
    source.duration > 0 &&
    Math.abs(track.duration - source.duration) > SAME_LENGTH &&
    otherEdition(source, track)
  )
    return 0;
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
const editNote = 'radio (?:edit|mix)|extended(?: (?:mix|version|edit))?|original mix';
const editNotes = [
  // A note of its own, where a bare "Edit" is clear enough.
  new RegExp(
    String.raw`\s*(?:-\s+(?:${editNote}|edit)(?=\s*(?:$|[([]))|[([]\s*(?:${editNote}|edit)\s*[)\]])`,
    'gi',
  ),
  // The end of a longer note, such as "X Remix Radio Edit".
  new RegExp(String.raw`\s+(?:${editNote})(?=\s*(?:[)\]]|$))`, 'gi'),
];
const withoutEditNotes = (title: string) =>
  editNotes.reduce((value, note) => value.replace(note, ''), title);
/**
 * Catalogs and uploads often disagree about writing "Radio Edit", "Extended Mix" or "Edit" on
 * the same recording. Only a nearly equal length shows that it is the same one.
 */
export function scoreRadioEdit(source: CatalogSong, track: Track) {
  if (!source.duration || Math.abs(track.duration - source.duration) > 3) return 0;
  const wanted = withoutEditNotes(source.title),
    title = withoutEditNotes(track.title);
  if (wanted === source.title && title === track.title) return 0;
  return scoreMatch({ ...source, title: wanted }, { ...track, title });
}
/**
 * Order for uploads that all passed: no unknown edit, the artist's own channel, then the closest
 * title.
 */
export function preferMatch(source: CatalogSong, track: Track) {
  const lead = normalized(source.artists?.[0] ?? source.artist).replace(/ /g, '');
  const known = new Set([
    ...normalized(samePart(source.title) + ' ' + source.artist).split(' '),
    ...normalized(track.artist).split(' '),
    ...['official', 'audio', 'video', 'music', 'feat', 'ft', 'hd', 'hq', '4k', 'original', 'mix'],
  ]);
  return {
    ai: Number(track.aiGenerated === true),
    // Labels write such notes on the original as well, so they only count against an upload.
    other: Number(otherEdition(source, track) || foreignStyle(source, track)),
    own: Number(
      channelName(track.artist) === lead &&
        Math.abs(track.duration - source.duration) <= SAME_LENGTH,
    ),
    extra: new Set(
      normalized(samePart(track.title))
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
