import { radioArtist, radioTitle } from '../src/radio.ts';
import type { Track } from '../src/types.ts';

type Song = {
  title?: unknown;
  title_version?: unknown;
  artist?: unknown;
  duration?: unknown;
} | null;
type List = Song[] | ((url: URL) => Response | Promise<Response>);

/** A Deezer track list as the public API returns it. */
export const deezerSongs = (songs: Song[]) =>
  Response.json({
    data: songs.map((song, index) =>
      song
        ? {
            id: index + 1,
            duration: 200,
            ...song,
            artist: typeof song.artist === 'string' ? { name: song.artist } : song.artist,
          }
        : song,
    ),
  });

/**
 * Synthetic Deezer catalog that recognizes the seed's artist and song, then
 * answers the artist radio and top-track lists. No live provider is contacted.
 */
export function deezerCatalog(
  seed: Track,
  lists: { radio?: List; top?: List } = {},
  onRequest: (url: URL) => void = () => {},
): typeof fetch {
  const answer = (list: List | undefined, url: URL) =>
    typeof list === 'function' ? list(url) : deezerSongs(list ?? []);
  return async (input) => {
    const url = new URL(String(input));
    onRequest(url);
    if (url.pathname === '/search')
      return Response.json({
        data: [{ id: 1, title: radioTitle(seed), artist: { id: 7, name: radioArtist(seed) } }],
      });
    if (url.pathname === '/artist/7/radio') return answer(lists.radio, url);
    if (url.pathname === '/artist/7/top') return answer(lists.top, url);
    return new Response(null, { status: 404 });
  };
}
