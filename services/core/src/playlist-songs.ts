import type { CatalogSong } from './matching.ts';

/** Enough for 200 songs with long names. */
export const PLAYLIST_REQUEST_BYTES = 160 * 1024;
const LISTED_SONGS = 200;
export type ListedSong = CatalogSong & { artists: string[] };
const text = (value: unknown, maximum: number): value is string =>
  typeof value === 'string' &&
  value.length <= maximum &&
  Boolean(value.trim()) &&
  !/[\p{Cc}\p{Cf}]/u.test(value);

/** Names that a browser read from its own Spotify account. One bad entry is left out, not all. */
export function listedSongs(input: unknown): ListedSong[] | null {
  if (!Array.isArray(input) || input.length > LISTED_SONGS) return null;
  const songs = input.flatMap((value: unknown) => {
    const song = (value ?? {}) as Partial<ListedSong>;
    if (
      !text(song.title, 300) ||
      !text(song.artist, 200) ||
      !Array.isArray(song.artists) ||
      !song.artists.length ||
      song.artists.length > 10 ||
      !song.artists.every((name) => text(name, 200)) ||
      typeof song.duration !== 'number' ||
      !(song.duration >= 0 && song.duration <= 86400)
    )
      return [];
    return [
      {
        title: song.title,
        artist: song.artist,
        artists: [...song.artists],
        duration: song.duration,
        ...(typeof song.id === 'string' && /^[A-Za-z0-9]{22}$/.test(song.id)
          ? { id: song.id }
          : {}),
        ...(typeof song.isrc === 'string' && /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/i.test(song.isrc)
          ? { isrc: song.isrc }
          : {}),
      },
    ];
  });
  return songs.length ? songs : null;
}
