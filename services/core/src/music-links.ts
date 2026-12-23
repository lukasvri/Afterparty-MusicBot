import { isAppleMusic } from './apple-music.ts';
import { audiusUrl } from './audius.ts';
import { deezerRef, deezerShareUrl } from './deezer.ts';
import { youtubeId } from './providers.ts';
import { soundcloudUrl } from './soundcloud.ts';
import { spotifyRef } from './spotify.ts';
import { UserError } from './types.ts';

/** Songs in one message, form or `/play`. A name costs a search, so there is an end to it. */
export const MUSIC_LINES = 10;
const YOUTUBE_LIST = /^https:\/\/(?:www\.|music\.)?youtube\.com\/.*[?&]list=([\w-]{10,100})/i;

/** Links the way people write them: in brackets, behind a colon or at the end of a sentence. */
const linksIn = (text: string) =>
  (text.match(/https?:\/\/[^\s<>"]+/gi) ?? []).map((link) => link.replace(/[).,;:!?\]'*|]+$/, ''));
/** The hosts that `Providers.resolve` accepts. */
const isMusic = (link: string) =>
  Boolean(
    youtubeId(link) ||
    YOUTUBE_LIST.test(link) ||
    spotifyRef(link) ||
    /^https:\/\/spotify\.link\//i.test(link) ||
    isAppleMusic(link) ||
    deezerRef(link) ||
    deezerShareUrl(link) ||
    soundcloudUrl(link) ||
    audiusUrl(link),
  );
/** The same for two links to one song, such as a short link and its preview. */
function sameSong(line: string) {
  const video = youtubeId(line);
  if (video) return video;
  const list = YOUTUBE_LIST.exec(line)?.[1];
  if (list) return list;
  if (!isMusic(line) || isAppleMusic(line)) return line.toLowerCase();
  const { origin, pathname } = new URL(line);
  return origin + pathname;
}
function withoutRepeats(lines: string[]) {
  const seen = new Set<string>();
  return lines.filter((line) => {
    const key = sameSong(line);
    return !seen.has(key) && seen.add(key);
  });
}

/** One entry for each search or link, in the order they were written. Never empty. */
export function musicLines(text: string) {
  const lines = text
    .split(/[\r\n]+/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length < 1) return [text];
  return withoutRepeats(
    lines.flatMap((line) => {
      const links = linksIn(line);
      // A single line is searched for as it stands. In a list, the words around a link are a title.
      return links.length > 1 || (links.length && lines.length > 1) ? links : [line];
    }),
  );
}

/** What somebody means by "play this" on a message: its music links, or else its words. */
export function messageMusic(content: string, previews: (string | null)[]) {
  const links = withoutRepeats(
    [...linksIn(content), ...previews.filter((url) => url !== null)].filter(isMusic),
  );
  if (links.length) return links;
  const text = content.trim();
  if (!text || text.length > 100 || /[\r\n]|https?:\/\//i.test(text))
    throw new UserError('That message has no music link.');
  return [text];
}
