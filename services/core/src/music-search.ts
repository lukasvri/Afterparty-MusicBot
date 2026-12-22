import { channelName, normalized } from './matching.ts';

export const MUSIC_SEARCH_CACHE_MS = 3600000;
export const EMPTY_MUSIC_SEARCH_CACHE_MS = 60000;
export const MANUAL_MUSIC_SEARCH_CACHE_PREFIX = 'search:v9:';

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
// Versions that a person names when they want them. Kept apart so the last format stays the set.
const variants = [
  /\bextended\b/,
  /\b(?:bootleg|hardstyle|phonk)\b/,
  /\b(?:acoustic|akustisk|unplugged)\b/,
  /\b(?:parody|parodi|choreography|teaser|trailer)\b/,
  /\bgreatest hits\b|\bbest (?:of|songs)\b|\bmix 20\d\d\b/,
];
/** One wrong, missing, extra or swapped letter in a longer word is a typing mistake. */
function nearWord(word: string, others: Set<string>) {
  if (word.length < 5) return false;
  for (const other of others) {
    if (other[0] !== word[0] || other.length < 5 || Math.abs(other.length - word.length) > 1)
      continue;
    let start = 0;
    while (start < word.length && word[start] === other[start]) start++;
    let end = 0;
    while (
      end < Math.min(word.length, other.length) - start &&
      word.at(-1 - end) === other.at(-1 - end)
    )
      end++;
    const a = word.slice(start, word.length - end),
      b = other.slice(start, other.length - end);
    if (a.length <= 1 && b.length <= 1) return true;
    if (a.length === 2 && b.length === 2 && a[0] === b[1] && a[1] === b[0]) return true;
  }
  return false;
}
const connectors = new Set(['ft', 'feat', 'featuring', 'and', 'x', 'by', 'og']);
const trailingNote = /(?:\s+(?:official|audio|video|music video|lyrics?))+$/;
const bracket = /\s*[[(][^\])]*[\])]/g;
const uploadNote =
  /\b(?:official|offisiell|audio|video|musikkvideo|lyrics?|hd|hq|4k|remaster(?:ed)?|visuali[sz]er)\b/;
const compact = (value: string) => normalized(value).replace(/ /g, '');
const spokenIntent = /\b(?:tutorial|reaction|interview|podcast)\b/;
const syntheticIntent = /\b(?:ai|suno|udio|synthetic)\b/;
// Festival, club-stream and live-set words: the person wants a whole performance.
const concertIntent =
  /\b(?:tomorrowland|ultra|edc|creamfields|rai|festival|concert|(?:live|dj|full) set|set (?:at|from|live)|set$|mainstage|main stage|b2b|boiler room|cercle|coachella|lollapalooza|awakenings|defqon|untold|parookaville|sphere|burning man|ushuaia|essential mix|mixmag|afterlife|konsert)\b/;
const SET_SECONDS = 20 * 60;

/** Rank the existing bounded result pool, without changing the provider query or making lookups. */
export function rankMusicSearch<T extends SearchRecording>(
  query: string,
  tracks: readonly T[],
): T[] {
  // Negative provider terms are exclusions, never desired recording words.
  const asked = normalized(query.slice(0, 2000).replace(/(?:^|\s)-(?:(?:"[^"]*")|\S+)/g, ' '));
  const wanted = asked.replace(trailingNote, '') || asked;
  const allWords = [...new Set(wanted.split(' ').filter(Boolean))];
  const named = allWords.filter((word) => !connectors.has(word));
  const words = named.length ? named : allWords;
  const wordSet = new Set(words),
    pairs = new Set(words.slice(1).map((word, i) => words[i] + word));
  const requestedVariants = variants.map((variant) => variant.test(wanted));
  // Two or more songs credited to exactly these words: an artist was asked for, not a title.
  const artistOnly =
    tracks.slice(0, 50).filter((track) => {
      const credit = /\s+[-–—]\s+/.exec(track.title);
      return (
        (credit && normalized(track.title.slice(0, credit.index)) === wanted) ||
        normalized(track.artist.replace(/\s*-\s*Topic$/i, '')) === wanted
      );
    }).length > 1;
  // A title word such as "Live Forever" is not a performance request. A
  // trailing qualifier or an explicit venue/version context expresses intent.
  const requestedFormats = formats.map((format, i) =>
    i === 0
      ? /\blive(?:$|\s+(?:at|from|in|on|version|performance|session|set|lounge)\b)/.test(wanted)
      : format.test(wanted),
  );
  const namedFormats = [...requestedFormats];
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
      const covers = (word: string) => availableWords.has(word) || nearWord(word, availableWords);
      const typos = words.filter((word) => !availableWords.has(word) && covers(word)).length;
      const coverage = words.filter(
        (word, i) =>
          covers(word) ||
          (i > 0 && availableWords.has(words[i - 1] + word)) ||
          (i + 1 < words.length && availableWords.has(word + words[i + 1])),
      ).length;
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
      const observedFormats = formats.map((format, i) =>
        i === 0
          ? track.live ||
            /\blive\s*(?:$|at\b|from\b|in\b|on\b|set\b|performance\b)/.test(title) ||
            /[[(][^\])]*\blive\b/i.test(rawTitle)
          : format.test(title),
      );
      // Guest credits and label text after "|" do not change which song it is.
      const featured = /[[(]?\b(?:feat(?:uring)?|ft)\b\.?[^\])|]*[\])]?/gi;
      const guests = normalized((cleanRaw.match(featured) ?? []).join(' '));
      const songOnly =
        songTitle || !credit
          ? normalized(
              cleanRaw
                .slice(songTitle ? credit!.index + credit![0].length : 0)
                .split('|')[0]
                .replace(featured, ' '),
            )
          : '';
      const songWords = songOnly.split(' ').filter((word) => word && !connectors.has(word));
      const nameWords = new Set(
        `${songOnly} ${songTitle ? credited : ''} ${artist} ${guests}`.split(' '),
      );
      const compactArtist = channelName(rawArtist);
      // The same words in another order, "levels avicii", name the same recording.
      const sameSong =
        songWords.length > 0 &&
        namedFormats.every((named, i) => !named || observedFormats[i]) &&
        songWords.every(
          (word) => nearWord(word, wordSet) || wordSet.has(word) || pairs.has(word),
        ) &&
        words.every(
          (word, i) =>
            nameWords.has(word) ||
            nearWord(word, nameWords) ||
            compactArtist.includes(word) ||
            nameWords.has(words[i - 1] + word) ||
            nameWords.has(word + words[i + 1]),
        );
      const exact = Number(
        Boolean(wanted) &&
          !artistOnly &&
          (cleanTitle === wanted ||
            songTitle === wanted ||
            cleanTitle === `${artist} ${wanted}` ||
            wanted === `${artist} ${cleanTitle}` ||
            sameSong),
      );
      // The credited lead artist's own channel, such as EminemMusic or Queen Official.
      const lead = credit
        ? compact(cleanRaw.slice(0, credit.index).split(/,|&|\bx\b|\bfeat/i)[0])
        : '';
      const ownChannel = Boolean(lead) && channelName(rawArtist) === lead;
      const unwantedFormats = observedFormats.reduce(
        (count, observed, i) => count + Number(!requestedFormats[i] && observed),
        variants.filter((variant, i) => !requestedVariants[i] && variant.test(title)).length,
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
          typos,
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
        a.unsuitable - b.unsuitable ||
        b.exact - a.exact ||
        b.fullSet - a.fullSet ||
        b.requested - a.requested ||
        a.unwantedFormats - b.unwantedFormats ||
        b.official - a.official ||
        // "Fated" is a song of its own, not only "Faded" with a typing mistake.
        a.typos - b.typos ||
        a.index - b.index,
    )
    .map((item) => item.track);
}
