import type { CatalogSong } from './matching.ts';
import { UserError } from './types.ts';

export type AppleRef = { country: string; id: string; kind: 'track' | 'album' };
type Json = Record<string, unknown>;
const object = (value: unknown): Json =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {};

export const isAppleMusic = (query: string) =>
  /^https:\/\/(?:music|itunes|geo\.music)\.apple\.com\//i.test(query);

/** Song and album links from Apple Music. An album link with `?i=` points at one of its songs. */
export function appleRef(query: string): AppleRef | null {
  try {
    const url = new URL(query);
    if (
      query.length > 2000 ||
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.port ||
      !['music.apple.com', 'geo.music.apple.com', 'itunes.apple.com'].includes(url.hostname)
    )
      return null;
    const match = /^\/(?:([a-z]{2})\/)?(album|song)\/(?:[^/]+\/)?(?:id)?(\d{1,15})\/?$/.exec(
      url.pathname,
    );
    if (!match) return null;
    const country = match[1] ?? 'us',
      song = url.searchParams.get('i');
    if (match[2] === 'song') return { country, id: match[3], kind: 'track' };
    if (song !== null) return /^\d{1,15}$/.test(song) ? { country, id: song, kind: 'track' } : null;
    return { country, id: match[3], kind: 'album' };
  } catch {
    return null;
  }
}

/** Names and lengths from Apple's public lookup, which needs no account. Never audio. */
export async function loadApple(
  ref: AppleRef,
  limit: number,
  request: typeof fetch = fetch,
): Promise<CatalogSong[]> {
  const songs = await read(
    'lookup',
    {
      id: ref.id,
      country: ref.country,
      ...(ref.kind === 'album' ? { entity: 'song', limit: String(Math.min(200, limit)) } : {}),
    },
    request,
  );
  if (!songs.length) throw new UserError('This Apple Music link has no available songs.');
  return songs.slice(0, limit);
}
/** An artist's songs, the ones people look for most first. */
export const appleArtistSongs = (artist: string, request: typeof fetch = fetch) =>
  read(
    'search',
    { term: artist, entity: 'song', attribute: 'artistTerm', country: 'no', limit: '50' },
    request,
  );
async function read(path: string, query: Record<string, string>, request: typeof fetch) {
  const url = new URL(path, 'https://itunes.apple.com/');
  url.search = new URLSearchParams(query).toString();
  let response: Response;
  try {
    response = await request(url, { signal: AbortSignal.timeout(10000) });
  } catch {
    throw new UserError('Apple Music is unavailable. Try again later.', 502);
  }
  if (!response.ok)
    throw new UserError(
      response.status === 403 || response.status === 429
        ? 'Apple Music is busy. Try again shortly.'
        : 'Apple Music is unavailable. Try again later.',
      response.status === 403 || response.status === 429 ? 429 : 502,
    );
  const results = object(await response.json().catch(() => null)).results;
  return (Array.isArray(results) ? results : []).flatMap((value) => {
    const song = object(value);
    return song.kind === 'song' &&
      typeof song.trackName === 'string' &&
      typeof song.artistName === 'string' &&
      song.trackName.trim() &&
      song.artistName.trim()
      ? [
          {
            title: song.trackName.trim(),
            artist: song.artistName.trim(),
            duration: Number(song.trackTimeMillis) / 1000 || 0,
          },
        ]
      : [];
  });
}
