import { isRadioSet } from './concert-radio.ts';
import type { CatalogSong } from './matching.ts';
import { onYouTube, type PublicTrack, type Track } from './types.ts';
import { metadataAiGenerated } from './music-content.ts';

const normalize = (s: string) =>
  s
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
export type RadioTrack = PublicTrack & Pick<Partial<Track>, 'catalog'>;
const artistSeparator = /\s+[-\u2013\u2014]\s*|\s*[-\u2013\u2014]\s+|[\u2013\u2014]/;
const officialArtist = /(?:\s*-\s*Topic|VEVO)$/i;
const publisherArtist =
  /^(?:NCS|NoCopyrightSounds|YouTube|Various Artists|Trap Nation|MrSuicideSheep|Monstercat)$/i;
export const RADIO_HISTORY_LIMIT = 100;
const playableSet = (track: Track) =>
  track.music !== false &&
  track.aiGenerated !== true &&
  (track.source ?? 'youtube') === 'youtube' &&
  track.embeddable;
export function canPlayRadioTrack(seed: Track, track: Track) {
  if (isRadioSet(seed)) return isRadioSet(track) && playableSet(track);
  return (
    isRadioMusic(track) &&
    radioStyleCompatible(seed, track) &&
    (!seed.concert || ((track.source ?? 'youtube') === 'youtube' && track.embeddable))
  );
}
export function radioStyleCompatible(seed: RadioTrack, track: RadioTrack) {
  const genre = radioGenre(seed),
    candidate = radioGenre(track);
  // A song with several labels fits when one of them is shared.
  const labels = (value: RadioTrack) =>
    (value.genres ?? []).map((label) => radioGenre({ ...value, title: '', genres: [label] }));
  const own = new Set([genre, ...labels(seed)]);
  if ([candidate, ...labels(track)].some((label) => label && own.has(label))) return true;
  // A broad House label is incomplete, not evidence against a named House
  // subgenre. This only removes a contradiction; radioRelated still requires
  // the same artist, a matching discovery genre or a vetted recording relation.
  // Two different specific subgenres remain incompatible.
  return (
    !genre ||
    !candidate ||
    genre === candidate ||
    (genre === 'house' && candidate.endsWith(' house')) ||
    (candidate === 'house' && genre.endsWith(' house')) ||
    (genre === 'pop' && candidate.endsWith(' pop')) ||
    (candidate === 'pop' && genre.endsWith(' pop')) ||
    // "Electronic" and "Dance" cover most of what follows here, but not these.
    (genre === 'electronic' && !acoustic.has(candidate)) ||
    (candidate === 'electronic' && !acoustic.has(genre))
  );
}
/** Missing category data is unknown; an explicit non-music category is negative evidence. */
export function metadataMusic(category: unknown, categories?: unknown): boolean | undefined {
  if (typeof category === 'string' && category.trim()) return category === '10';
  if (Array.isArray(categories)) {
    const labels = categories.filter(
      (value): value is string => typeof value === 'string' && Boolean(value.trim()),
    );
    if (labels.length) return labels.some((label) => normalize(label) === 'music');
  }
  return undefined;
}
/** Shared by searches, catalog matches and metadata enrichment. Manual playback is unaffected. */
export function isRadioTitle(title: string) {
  const text = normalize(title);
  return (
    metadataAiGenerated(title, undefined) !== true &&
    !/\b(reactions?|reacts|interviews?|tutorials?|howto|podcasts?|compilations?|playlist|full album|full set|dj set|live set|concert|hours?|best of|top \d+|karaoke|remake|re\s?creat(?:ion|ed)|bootleg|fanmade|sped up|slowed|lessons?|masterclass|walkthrough|walk through|step by step|sound design|production tips|production lesson|fl studio|ableton|logic pro|garageband|behind the scenes|making of|breakdown|explained|vlogs?|vlogg(?:en|er)?|gameplay|unboxing|documentary|documentaries|studio tour|room tour|music news|album review|song review|track review|pranks?|challenge video|funny moments|memes?|trailer|teaser|shorts|nightcore|8d audio|bass boosted|mashup|type beat)\b/i.test(
      text,
    ) &&
    // Explicit reconstruction labels describe another recording. Do not
    // classify an ordinary title such as "Recreate Me" by its verb alone.
    !/[[(][^\])]*\bre[\s-]?creat(?:e|ing)\b/i.test(title) &&
    // These words also occur inside ordinary studio song names. Reject
    // explicit upload-format positions and qualifiers, not every occurrence.
    !/[[(][^\])]*\b(?:live|covers?|demo)\b/i.test(title) &&
    !/(?:\s[-|\u2013\u2014]\s*|\|)\s*(?:(?:hd|hq|4k|official|piano|guitar|drum|vocal|acoustic|instrumental)\s+)*(?:live|covers?|demo)\b/i.test(
      title,
    ) &&
    !/\S+\s+demo(?:\s+version)?\s*(?:[|[(]|$)/i.test(title) &&
    !/(?:^|\s[-|\u2013\u2014]\s*)\s*(?:live|covers?)\s*[:|-]/i.test(title) &&
    !/\b(?:live|covers?)\s*(?:[|[(]|$)/i.test(title) &&
    !/\b(?:live|covers?)\s+(?:official|music|audio|video|hd|hq|4k)(?:\s+(?:official|music|audio|video|hd|hq|4k))*\s*(?:[|[(]|$)/i.test(
      title,
    ) &&
    !/\b(?:live|covers?)\s+(?:at|from|in|on|by|session|performance|version|recording)\b/i.test(
      text,
    ) &&
    // Recognized venue/broadcast labels, not arbitrary words after "Live".
    !/\blive\s+(?:wembley(?:\s+stadium)?|glastonbury(?:\s+festival)?|bbc\s+radio\s*1)\b(?:\s+(?:official|music|audio|video|hd|hq|4k))*\s*(?:[|[(]|$)/i.test(
      title,
    ) &&
    !/\blive(?:\s+[\p{L}\p{N}]+){0,4}\s+(?:19|20)\d{2}\b/iu.test(title) &&
    !/^how to\s*:/i.test(title) &&
    !/\bhow to$|\bhow (?:i|we) (?:made|make|produced|produce|remade|re\s?creat(?:e|ed|ing)|built)\b/i.test(
      text,
    ) &&
    !/\bhow (?:to|do (?:i|you)) (?:make|play|create|produce|mix|master|remake|re\s?create|learn|write|use|get|sound|build|reproduce|sing|compose)\b/i.test(
      text,
    )
  );
}
export function isRadioMusic(track: RadioTrack) {
  return (
    track.music !== false &&
    track.aiGenerated !== true &&
    metadataAiGenerated(track.title, track.artist) !== true &&
    !track.live &&
    Number.isFinite(track.duration) &&
    track.duration >= 90 &&
    track.duration <= 600 &&
    isRadioTitle(contentTitle(track)) &&
    Boolean(songIdentity(track))
  );
}
const acoustic = new Set(['metal', 'country', 'jazz', 'punk', 'rock', 'reggae']);
const broadGenres = new Set([
  'electronic',
  'pop',
  'rock',
  'house',
  'metal',
  'jazz',
  'soul',
  'funk',
  'country',
  'reggae',
  'disco',
  'punk',
  'rnb',
  'ambient',
]);
export function specificRadioGenre(track: RadioTrack) {
  const genre = radioGenre(track);
  return genre && !broadGenres.has(genre) ? genre : null;
}
/** Named House recordings can discover other explicitly House-tagged songs.
 * Keep refinement separate: an exact recording may still reveal a subgenre.
 * Other broad genres and unknown publisher uploads retain conservative fallback.
 */
export function radioDiscoveryGenre(track: RadioTrack) {
  return (
    specificRadioGenre(track) ??
    (radioGenre(track) === 'house' && radioArtist(track) ? 'house' : null)
  );
}
function artistTitleParts(track: RadioTrack) {
  const colon = track.title.match(/^([^:]+):\s+(.+)$/);
  const named = track.catalog?.artist || track.artist.replace(officialArtist, '').trim();
  // A colon may belong to a song name. Only split an independently matching
  // named uploader/catalog artist; a publisher alone cannot supply identity.
  if (colon && named && !publisherArtist.test(named) && normalize(colon[1]) === normalize(named))
    return [colon[1], colon[2]];
  return track.title.split(artistSeparator);
}
export function radioArtist(track: RadioTrack) {
  const parts = artistTitleParts(track);
  const prefix = parts[0];
  const channel = track.artist.replace(officialArtist, '').trim();
  const suffix = parts.slice(1).join(' - ').trim();
  // Topic titles often append a recording label without naming the artist.
  // A normal Artist - Song title wins over a conflicting uploader, including
  // channels that happen to end in Topic or VEVO.
  const versionSuffix =
    /^(?:(?:19|20)\d{2}\s+)?(?:re[ -]?master(?:ed)?|(?:radio|single) edit|(?:original|club|vip|festival|dub|radio) (?:mix|edit|version)|extended(?: mix| version)?|official(?: music)? (?:audio|video)|instrumental(?: version)?|acoustic(?: version)?)(?:\s+(?:version|audio|(?:19|20)\d{2}))?\s*(?:[|[(].*)?$/i.test(
      suffix,
    );
  const artist =
    track.catalog?.artist ||
    (parts.length > 1 && !versionSuffix
      ? prefix
      : officialArtist.test(track.artist) && !publisherArtist.test(channel)
        ? channel
        : !onYouTube(track)
          ? track.artist
          : '');
  if (!track.catalog?.artist && publisherArtist.test(artist.trim())) return '';
  return artist.replace(officialArtist, '').trim();
}
function contentTitle(track: RadioTrack) {
  const parts = artistTitleParts(track);
  const artist = normalize(radioArtist(track)),
    prefix = normalize(parts[0]);
  const hasArtistPrefix = Boolean(artist) && (prefix === artist || prefix.startsWith(artist + ' '));
  return parts.length > 1 && hasArtistPrefix ? parts.slice(1).join(' - ') : track.title;
}
export function radioTitle(track: RadioTrack) {
  if (track.catalog?.title) return track.catalog.title;
  return contentTitle(track)
    .split('|')[0]
    .replace(/\([^)]*\)|\[[^\]]*\]/g, '')
    .replace(/\b(?:feat(?:uring)?\.?|ft\.?)\s+.*/i, '')
    .trim();
}
/** Use explicit genre labels, not the uploader's identity, as similarity evidence. */
export function radioGenre(track: RadioTrack) {
  const labels = [
    ...(track.genres ?? []),
    ...track.title.split('|').slice(1),
    ...(track.title.match(/\[[^\]]+\]|\([^)]*\)/g) ?? []),
  ];
  const genres = [
    'progressive house',
    'melodic house',
    'deep house',
    'future house',
    'bass house',
    'electro house',
    'tropical house',
    'tech house',
    'drum and bass',
    'drum bass',
    'liquid dnb',
    'dnb',
    'electronic pop',
    'dance pop',
    'synth pop',
    'indie pop',
    'future bass',
    'melodic dubstep',
    'dubstep',
    'hardstyle',
    'phonk',
    'hip hop',
    'lo fi',
    'lofi',
    'techno',
    'trance',
    'reggaeton',
    'reggae',
    'metal',
    'country',
    'jazz',
    'soul',
    'funk',
    'house',
    'pop',
    'rock',
    'ambient',
    'disco',
    'punk',
    'rnb',
    'electronic',
  ];
  const labelText = (value: string) =>
    normalize(value.replace(/\br\s*&\s*b\b/gi, 'rnb'))
      .replace(/\bdrum bass\b|\bdnb\b/g, 'drum and bass')
      .replace(/\blofi\b/g, 'lo fi')
      .replace(/^(?:(?:norsk|norwegian|nordic) )?(?:rap|hip ?hop)(?: hip hop)?$/, 'hip hop')
      .replace(/^(?:edm|dance|electronica|electronic dance)(?: music)?$/, 'electronic');
  const detected = labels.flatMap((label) => {
    const content = label
      .trim()
      .replace(/^[([]|[\])]$/g, '')
      .trim();
    if (/^(?:feat(?:uring)?\.?|ft\.?)\s+/i.test(content)) return [];
    const explicit = /^(?:genre|style)\s*:/i.test(content);
    // Credits and song annotations are free-form text, not genre evidence.
    // Taxonomy separators delimit complete labels, not words within names.
    // Keep ampersands inside R&B and Drum&Bass; preserve existing priority.
    return content
      .replace(/^(?:genre|style)\s*:\s*/i, '')
      .split(/[/;,]/)
      .map((component) => {
        const text = labelText(component);
        return (
          genres.find(
            (genre) => text === labelText(genre) || text === `${labelText(genre)} music`,
          ) ??
          (explicit
            ? genres.find((genre) => ` ${text} `.includes(` ${labelText(genre)} `))
            : undefined)
        );
      });
  });
  const found = genres.find((genre) => detected.includes(genre));
  return found === 'drum bass' || found === 'dnb'
    ? 'drum and bass'
    : found === 'lofi'
      ? 'lo fi'
      : (found ?? null);
}
export function metadataGenres(description: unknown, tags: unknown): string[] {
  const labels = [
    ...(Array.isArray(tags) ? tags.filter((t): t is string => typeof t === 'string') : []),
    ...(typeof description === 'string'
      ? (description.match(/(?:genre|style)\s*:\s*[^\n]+/gi) ?? [])
      : []),
  ];
  return [
    ...new Set(
      labels
        .map((label) =>
          radioGenre({
            title: `| ${label}`,
            artist: '',
            id: '',
            duration: 0,
            image: '',
            live: false,
            embeddable: true,
          }),
        )
        .filter((genre): genre is string => Boolean(genre)),
    ),
  ].slice(0, 8);
}
export function radioQuery(track: RadioTrack) {
  const artist = radioArtist(track),
    song = radioTitle(track).replace(/"/g, '');
  const genre = radioDiscoveryGenre(track);
  return `${genre ?? artist} audio${song ? ` -"${song}"` : ''}`;
}
export function songIdentity(track: RadioTrack) {
  return songTitleIdentity(radioTitle(track));
}
function songTitleIdentity(rawTitle: string) {
  const title = rawTitle
    .replace(/\([^)]*\)|\[[^\]]*\]/g, '')
    .replace(/\b(?:feat(?:uring)?\.?|ft\.?)\s+.*/i, '');
  const identity = normalize(
    title
      // Explicit promotional upload notes do not create a new composition.
      .replace(
        /\s+(?:\*\s*|[-\u2013\u2014]\s+)(?:(?:rare|official)\s+)?promo(?:tional)?(?:\s+(?:cd|audio|video|copy|only|version)){1,5}\s*\*?\s*$/i,
        '',
      )
      .replace(/\s+(?:-\s*)?demo(?:\s+version)?\s*$/i, '')
      // Different uploads and remasters are still the same radio song. Keep
      // radioTitle intact for catalog searches and recording-version checks.
      .replace(
        /\s+[-\u2013\u2014]\s+[^|]*\b(?:remix|remaster(?:ed)?|radio edit|extended|instrumental|acoustic|(?:club|vip|festival|dub|radio|original) (?:mix|edit|version))\b.*$/i,
        '',
      )
      .replace(/\s+DJ\s+[^|]+?\s+Remix\b.*$/i, '')
      .replace(
        /\s+(?:club|vip|festival) (?:mix|edit)\s*$|\b(?:(?:19|20)\d{2}\s+)?(?:re[ -]?master(?:ed)?|radio edit|single edit|album version|original mix|extended(?: mix| version)?|remix|instrumental|acoustic)(?:\s+(?:version|audio))?(?:\s+(?:19|20)\d{2})?\b/gi,
        '',
      )
      .replace(
        /\b(?:official(?: music)? (?:video|audio)|official lyric(?:s)? video|lyric(?:s)? video|official visualizer|offisiell (?:musikk)?video|musikkvideo)\b|\s+(?:official|audio|lyrics?|visualizer|hd|hq|4k)\s*$/gi,
        '',
      ),
  );
  // "Music", "Audio" and even "Remix" can be real song names. An empty
  // cleaned value must not turn them into invalid radio entries.
  return (
    identity ||
    (/^(?:music|audio|video|remix|instrumental|acoustic)$/i.test(title.trim())
      ? normalize(title)
      : '')
  );
}
// Catalogs name the lead artist; uploads often credit every artist ("Kygo & Imagine Dragons").
const artistCredit = /\s*(?:,|&|\+|\bx\b|\band\b|\bwith\b|\bvs\.?|\bfeat\.?|\bft\.?)\s+/i;
export const leadArtist = (artist: string) => normalize(artist.split(artistCredit)[0]);
function artistIdentity(track: RadioTrack) {
  const artist = radioArtist(track);
  return {
    lead: leadArtist(artist),
    artist: normalize(artist),
    credit:
      typeof track.catalog?.artistCredit === 'string' ? normalize(track.catalog.artistCredit) : '',
  };
}
function sameArtistIdentity(
  a: ReturnType<typeof artistIdentity>,
  b: ReturnType<typeof artistIdentity>,
) {
  return (
    a.artist === b.artist ||
    Boolean(a.lead && a.lead === b.lead) ||
    Boolean(
      a.artist &&
      b.artist &&
      ((a.credit && a.credit === b.artist) || (b.credit && b.credit === a.artist)),
    )
  );
}
function recordingIdentity(track: RadioTrack) {
  const title = radioTitle(track);
  return {
    song: songTitleIdentity(title),
    ...artistIdentity(track),
    // The same artists in another order are the same credit.
    credits: radioArtist(track).split(artistCredit).map(normalize).filter(Boolean).sort(),
    title: normalize(title),
    variant:
      /\b(?:remix|instrumental|acoustic|remaster(?:ed)?|radio edit|extended)(?:\s+(?:version|mix|\d{4}))*\s*$/i.test(
        title,
      ),
  };
}
function duplicateRecording(
  a: ReturnType<typeof recordingIdentity>,
  b: ReturnType<typeof recordingIdentity>,
) {
  // Curated spelling alias for repeat exclusion only. Do not strip "The"
  // from arbitrary names or broaden catalog/relationship proof.
  const repeatArtist = (artist: string) => (artist === 'beatles' ? 'the beatles' : artist);
  if (
    a.artist &&
    b.artist &&
    !sameArtistIdentity(a, b) &&
    !(a.credits.length > 1 && a.credits.join('|') === b.credits.join('|')) &&
    repeatArtist(a.artist) !== repeatArtist(b.artist)
  )
    return false;
  if (a.song === b.song) return true;
  // A named remix without delimiters cannot be split reliably in isolation.
  // Compare it with the known original instead of treating the remixer as a
  // new song. This conservative rule is limited to an explicit version suffix.
  return Boolean(
    (b.variant && b.title.startsWith(a.song + ' ')) ||
    (a.variant && a.title.startsWith(b.song + ' ')),
  );
}
export function sameRadioSong(a: RadioTrack, b: RadioTrack) {
  return duplicateRecording(recordingIdentity(a), recordingIdentity(b));
}
/**
 * sameRadioSong against a list that is read once. Parsing a long history again
 * for every candidate blocks the event loop that also sends voice packets.
 */
export function radioSongMatcher(known: readonly RadioTrack[]) {
  const identities = known.map(recordingIdentity);
  return (track: RadioTrack) => {
    const identity = recordingIdentity(track);
    return identities.some((item) => duplicateRecording(item, identity));
  };
}
/** A vetted catalog relationship may fill missing metadata, never a conflicting style. */
export function radioRelated(seed: RadioTrack, track: RadioTrack, relatedRecording = false) {
  const artist = artistIdentity(seed);
  const genre = radioDiscoveryGenre(seed);
  return (
    radioStyleCompatible(seed, track) &&
    (Boolean(artist.artist && sameArtistIdentity(artist, artistIdentity(track))) ||
      Boolean(genre && radioGenre(track) === genre && (genre !== 'house' || radioArtist(track))) ||
      relatedRecording)
  );
}
/**
 * "Artist feat. Guest - Song" ends the credit at the separator. After the song
 * title a separator starts a version ("Song feat. Guest - Club Mix"), which must
 * stay so different versions never count as one recording.
 */
function featureCredits(title: string) {
  const separator = /\s[-\u2013\u2014]\s/;
  return [...title.matchAll(/\b(?:feat(?:uring)?\.?|ft\.?)\s+([^()[\]|]+)/gi)].map((match) =>
    separator.test(title.slice(0, match.index)) ? match[1] : match[1].split(separator)[0],
  );
}
export function sameRadioRecording(seed: RadioTrack, candidate: RadioTrack) {
  if (
    !sameArtistIdentity(artistIdentity(seed), artistIdentity(candidate)) ||
    songIdentity(seed) !== songIdentity(candidate)
  )
    return false;
  const versions =
    /\b(?:remix|live|acoustic|instrumental|karaoke|cover|demo|sped up|slowed|remaster(?:ed)?|radio edit|extended)\b/g;
  const labels = (track: RadioTrack) =>
    [...new Set(normalize(track.title).match(versions) ?? [])].sort().join(',');
  const features = (track: RadioTrack) =>
    [
      ...new Set(
        [...featureCredits(track.title), ...featureCredits(track.catalog?.title ?? '')]
          .map((credit) =>
            normalize(
              credit.replace(
                /\b(?:official(?: music)? (?:video|audio)|lyrics?|visualizer|hd|hq|4k)\b.*$/i,
                '',
              ),
            ),
          )
          .filter(Boolean),
      ),
    ]
      .sort()
      .join(',');
  return (
    labels(seed) === labels(candidate) &&
    features(seed) === features(candidate) &&
    Math.abs(seed.duration - candidate.duration) <= Math.max(12, Math.min(30, seed.duration * 0.08))
  );
}
/** Whether an upload is the named catalog song, judged by its own labels only. */
export function uploadMatchesCatalog(song: CatalogSong, upload: Track) {
  const raw = { ...upload };
  delete raw.catalog;
  return sameRadioRecording(
    { ...raw, title: song.title, artist: `${song.artist} - Topic`, catalog: song },
    raw,
  );
}
/** Prefer a different artist with the same explicit genre; artist matching is a fallback when genre is unknown. */
export function rankRadio(
  seed: Track,
  candidates: Track[],
  recent: PublicTrack[],
  excluded: string[],
  relatedRecording = false,
) {
  return createRadioRanker(seed, recent, excluded).rank(candidates, relatedRecording);
}
/** One synchronous selection pass. Rebuild after a room or its history changes. */
export function createRadioRanker(seed: Track, recent: PublicTrack[], excluded: string[]) {
  const artist = normalize(radioArtist(seed));
  const genre = radioGenre(seed);
  const ids = new Set([seed.id, ...excluded, ...recent.map((t) => t.id)]);
  const songs = [seed, ...recent].map(recordingIdentity);
  let recentTail = recent.slice(-5);
  return {
    remember(track: PublicTrack) {
      ids.add(track.id);
      songs.push(recordingIdentity(track));
      recentTail = [...recentTail.slice(-4), track];
    },
    rank(candidates: Track[], relatedRecording = false) {
      // Sets follow sets; only the server's concert radio grants that relation.
      if (isRadioSet(seed))
        return candidates.filter(
          (track) =>
            relatedRecording && isRadioSet(track) && playableSet(track) && !ids.has(track.id),
        );
      // A server-granted related token can stand in for a seed with no named
      // artist or genre, such as a plain upload the catalog identified.
      if (!artist && !genre && !relatedRecording) return [];
      const recentArtists = new Map<string, number>();
      for (const track of recentTail) {
        const key = normalize(radioArtist(track));
        recentArtists.set(key, (recentArtists.get(key) ?? 0) + 1);
      }
      const ranked = candidates
        .map((track, index) => {
          const identity = recordingIdentity(track);
          const matches = Boolean(artist) && normalize(radioArtist(track)) === artist;
          const candidateGenre = radioGenre(track);
          const genreMatch = Boolean(genre && candidateGenre === genre);
          const related = radioRelated(seed, track, relatedRecording);
          const recentArtistCount = recentArtists.get(normalize(radioArtist(track))) ?? 0;
          const valid =
            related &&
            isRadioMusic(track) &&
            !track.concert &&
            !ids.has(track.id) &&
            !songs.some((song) => duplicateRecording(song, identity));
          const official =
            /\b(official audio|official music video|provided to youtube)\b/i.test(track.title) ||
            /Topic$|VEVO$/i.test(track.artist);
          return {
            track,
            score: valid
              ? 100 +
                (genreMatch ? 60 : 0) +
                (official ? 10 : 0) -
                (genreMatch && matches ? 30 : 0) -
                recentArtistCount * 15 -
                index
              : -1,
          };
        })
        .filter((t) => t.score >= 0)
        .sort((a, b) => b.score - a.score)
        .map((t) => t.track);
      const seen: ReturnType<typeof recordingIdentity>[] = [];
      return ranked.filter((track) => {
        const identity = recordingIdentity(track);
        if (seen.some((song) => duplicateRecording(song, identity))) return false;
        seen.push(identity);
        return true;
      });
    },
  };
}
