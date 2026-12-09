import { normalized } from './matching.ts';

export const MUSIC_SEARCH_CACHE_MS = 3600000;
export const EMPTY_MUSIC_SEARCH_CACHE_MS = 60000;
export const MANUAL_MUSIC_SEARCH_CACHE_PREFIX = 'search:v8:';

type SearchRecording = {
  id: string;
  title: string;
  artist: string;
  embeddable: boolean;
  live: boolean;
  duration?: number;
  music?: boolean;
  aiGenerated?: boolean;
};
const formats = [
  /\blive\b/,
  /\bremix\b/,
  /\bcovers?\b/,
  /\bkaraoke\b/,
  /\binstrumental\b/,
  /\bslowed\b/,
  /\bsped up\b/,
  /\bnightcore\b/,
  // Fan edits that change the sound, and long loops of a single song.
  /\b(?:8d|bass boosted|reverb|mashup|tiktok version)\b/,
  /\b(?:\d+|one|ten) hours?\b|\bloop(?:ed)?\b/,
  /\btutorial\b/,
  /\breactions?\b/,
  /\binterviews?\b/,
  /\bpodcasts?\b/,
  /\bcompilation\b/,
  /\bfull album\b/,
  /\b(?:full|dj) set\b/,
];
const bracket = /\s*[[(][^\])]*[\])]/g;
const uploadNote = /\b(?:official|lyrics?|hd|hq|4k|remaster(?:ed)?|visuali[sz]er)\b/;
const channelSuffix = /(?:topic|vevo|official|music)$/;
/** A channel name without Topic, VEVO, Official or Music suffixes, spaces removed. */
function channelName(value: string) {
  let name = compact(value);
  for (let previous = ''; name !== previous;) {
    previous = name;
    name = name.replace(channelSuffix, '');
  }
  return name;
}
const compact = (value: string) => normalized(value).replace(/ /g, '');
const spokenIntent = /\b(?:tutorial|reaction|interview|podcast)\b/;
const syntheticIntent = /\b(?:ai|suno|udio|synthetic)\b/;
// Festival, club-stream and live-set words: the person wants a whole performance.
const concertIntent =
  /\b(?:tomorrowland|ultra|edc|creamfields|rai|festival|concert|set|mainstage|main stage|b2b|boiler room|cercle|coachella|lollapalooza|awakenings|defqon|untold|parookaville|sphere|burning man|ushuaia|essential mix|mixmag|afterlife|konsert)\b/;
const SET_SECONDS = 20 * 60;

/** Rank the existing bounded result pool, without changing the provider query or making lookups. */
export function rankMusicSearch<T extends SearchRecording>(
  query: string,
  tracks: readonly T[],
): T[] {
  // Negative provider terms are exclusions, never desired recording words.
  const wanted = normalized(query.slice(0, 2000).replace(/(?:^|\s)-(?:(?:"[^"]*")|\S+)/g, ' '));
  const words = [...new Set(wanted.split(' ').filter(Boolean))];
  // A title word such as "Live Forever" is not a performance request. A
  // trailing qualifier or an explicit venue/version context expresses intent.
  const requestedFormats = formats.map((format, i) =>
    i === 0
      ? /\blive(?:$|\s+(?:at|from|in|on|version|performance|session|set|lounge)\b)/.test(wanted)
      : format.test(wanted),
  );
  const concert = concertIntent.test(wanted);
  if (concert) {
    requestedFormats[0] = true;
    requestedFormats[formats.length - 1] = true;
  }
  const seen = new Set<string>();
  return tracks
    .slice(0, 50)
    .flatMap((track, index) => {
      if (seen.has(track.id)) return [];
      seen.add(track.id);
      const rawTitle = track.title.slice(0, 2000),
        rawArtist = track.artist.slice(0, 500);
      const title = normalized(rawTitle);
      const artist = normalized(rawArtist.replace(/(?:\s*-\s*Topic|VEVO)$/i, ''));
      const label = `${title} ${artist}`;
      const availableWords = new Set(label.split(' '));
      const coverage = words.filter((word) => availableWords.has(word)).length;
      // Upload notes such as (Official Video Remastered) or [HD] are not title words,
      // but a note that names a version, such as (Official Remix), still counts.
      const cleanRaw = rawTitle.replace(bracket, (note) => {
        const text = normalized(note);
        return uploadNote.test(text) && !formats.some((format) => format.test(text)) ? '' : note;
      });
      const cleanTitle = normalized(cleanRaw);
      // "Artist - Song" names the song after the credit.
      const credit = /\s+[-–—]\s+/.exec(cleanRaw);
      const credited = credit ? normalized(cleanRaw.slice(0, credit.index)) : '';
      // A format word in the credit, as in "Nightcore - Song", keeps it inexact.
      const songTitle =
        credit && !formats.some((format) => format.test(credited))
          ? normalized(cleanRaw.slice(credit.index + credit[0].length))
          : '';
      const exact = Number(
        Boolean(wanted) &&
          (cleanTitle === wanted ||
            songTitle === wanted ||
            cleanTitle === `${artist} ${wanted}` ||
            wanted === `${artist} ${cleanTitle}`),
      );
      // The credited lead artist's own channel, such as EminemMusic or Queen Official.
      const lead = credit
        ? compact(cleanRaw.slice(0, credit.index).split(/,|&|\bx\b|\bfeat/i)[0])
        : '';
      const ownChannel = Boolean(lead) && channelName(rawArtist) === lead;
      const observedFormats = formats.map((format, i) =>
        i === 0
          ? track.live ||
            /\blive\s*(?:$|at\b|from\b|in\b|on\b|set\b|performance\b)/.test(title) ||
            /[[(][^\])]*\blive\b/i.test(rawTitle)
          : format.test(title),
      );
      const unwantedFormats = observedFormats.reduce(
        (count, observed, i) => count + Number(!requestedFormats[i] && observed),
        0,
      );
      const requested = observedFormats.reduce(
        (count, observed, i) => count + Number(requestedFormats[i] && observed),
        0,
      );
      const unsuitable =
        Number(!track.embeddable) +
        Number(track.live && !requestedFormats[0]) +
        Number(track.music === false && !spokenIntent.test(wanted)) +
        Number(track.aiGenerated === true && !syntheticIntent.test(wanted));
      const official = Number(
        ownChannel ||
          /(?:\s*-\s*Topic|VEVO)$/i.test(rawArtist) ||
          /\bofficial (?:audio|music video|video)\b/.test(title),
      );
      // A matching title/artist matters before format preferences. Keep explicit
      // remix/live/cover searches available and provider order for equal evidence.
      // A performance search wants the full set, not a short clip from it.
      const fullSet = Number(concert && (track.duration ?? 0) >= SET_SECONDS);
      return [
        {
          track,
          index,
          coverage,
          exact,
          unwantedFormats,
          requested,
          unsuitable,
          fullSet,
          official,
        },
      ];
    })
    .sort(
      (a, b) =>
        b.coverage - a.coverage ||
        b.exact - a.exact ||
        a.unsuitable - b.unsuitable ||
        b.fullSet - a.fullSet ||
        b.requested - a.requested ||
        a.unwantedFormats - b.unwantedFormats ||
        b.official - a.official ||
        a.index - b.index,
    )
    .map((item) => item.track);
}
