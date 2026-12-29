import {
  catalogTitle,
  channelName,
  normalized,
  preferMatch,
  scoreMatch,
  scoreRadioEdit,
} from '../../../../../services/core/src/matching.ts';
import type { Video } from '../../../../../lib/types.ts';
import type { SpotifySong } from './spotify-connect.ts';

/** The same bar as when a Spotify song is looked up on YouTube. */
const SURE = 0.85;
/** A music video may have this many seconds of film around the song. */
const FILM = 90;
/** Longer uploads are sets and concerts, which are not one song on Spotify. */
const LONGEST = 15 * 60;

/** What to search for: the title without notes about the upload, and the artist. */
export function songWords(video: Pick<Video, 'title' | 'artist'>) {
  const title = catalogTitle(video.title)
    .replace(
      /[([][^()[\]]*\b(?:official|lyrics?|video|audio|visuali[sz]er|hd|hq|4k|uhd|premiere)\b[^()[\]]*[)\]]/gi,
      ' ',
    )
    .replace(/\s\|.*$/, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const artist = video.artist.replace(/\s+-\s+Topic$|VEVO$/i, '').trim();
  const named = normalized(title).replace(/ /g, '').includes(channelName(artist));
  // A title such as "Artist - Song" names the artist, and the channel may be a label.
  return named || /\s[-\u2013\u2014]\s/.test(title) ? title : `${artist} ${title}`;
}

/**
 * The same recording on Spotify, or null when none is sure enough. This one ends up in somebody's
 * account, so an edit that only one of the two names is refused even when the length is right.
 */
export function sameSong(video: Video, songs: readonly SpotifySong[]) {
  if (video.live || video.duration > LONGEST) return null;
  const upload = { ...video, entryId: '' };
  const fits = songs.flatMap((song) => {
    if (!song.id) return [];
    const { other, extra } = preferMatch(song, upload);
    if (other) return [];
    const score = Math.max(scoreMatch(song, upload), scoreRadioEdit(song, upload));
    if (score >= SURE) return [{ song, film: 0, extra, score }];
    // Without the length to go by, the upload may not say anything that the song does not.
    const longer = video.duration - song.duration;
    if (extra || !(song.duration > 0 && longer > 0 && longer <= FILM)) return [];
    const named = scoreMatch({ ...song, duration: 0 }, upload);
    return named >= SURE ? [{ song, film: longer, extra, score: named }] : [];
  });
  fits.sort((a, b) => a.film - b.film || a.extra - b.extra || b.score - a.score);
  return fits[0]?.song ?? null;
}

type Search = { search(words: string): Promise<SpotifySong[]> };
/** What is found once is remembered, so trying again after an error asks only for the rest. */
export type FoundSongs = Map<string, SpotifySong | null>;
export async function findSong(account: Search, video: Video, known: FoundSongs) {
  const before = known.get(video.id);
  if (before !== undefined) return before;
  const song =
    video.live || video.duration > LONGEST
      ? null
      : sameSong(video, await account.search(songWords(video)));
  known.set(video.id, song);
  return song;
}
/** Finds every video on Spotify, a few at a time. The answer has one place for each video. */
export async function findSongs(
  account: Search,
  videos: readonly Video[],
  known: FoundSongs,
  progress: (done: number) => void,
) {
  const songs: (SpotifySong | null)[] = videos.map(() => null);
  let next = 0,
    done = 0,
    stopped = false;
  await Promise.all(
    Array.from({ length: 3 }, async () => {
      while (!stopped && next < videos.length) {
        const at = next++;
        try {
          songs[at] = await findSong(account, videos[at], known);
        } catch (error) {
          stopped = true;
          throw error;
        }
        progress(++done);
      }
    }),
  );
  return songs;
}
