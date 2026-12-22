import { body, fail, limit } from '@/lib/server';
import { coreUrl } from '@/lib/core-server';
import { normalizePlaylistUrl } from '../services/core/src/playlist-url';
import { PLAYLIST_REQUEST_BYTES, listedSongs } from '../services/core/src/playlist-songs';

/** Public metadata jobs only. Queue authorization remains at the existing room/guild boundary. */
export async function playlistInput(request: Request) {
  const input = await body(request, PLAYLIST_REQUEST_BYTES);
  // Only a list that was read in the browser needs the room.
  if (input.songs === undefined && JSON.stringify(input).length > 4096) fail(413, 'The request is too large.');
  if (!coreUrl()) fail(503, 'Playlist imports need a connected, updated Core.');
  if (input.action === 'start') {
    await limit(request, 'playlist-start', 6, 600000);
    if (input.songs !== undefined) {
      const songs = listedSongs(input.songs);
      if (!songs) fail(400, 'This list could not be read.');
      return { action: 'start', songs };
    }
    const wanted = 'Paste a YouTube or Spotify playlist link, or an Apple Music album.';
    if (typeof input.url !== 'string') fail(400, wanted);
    let normalized;
    try { normalized = normalizePlaylistUrl(input.url); }
    catch { fail(400, wanted); }
    return { action: 'start', url: normalized!.url };
  }
  if (!['read', 'cancel'].includes(String(input.action)) || typeof input.id !== 'string' ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(input.id) ||
    typeof input.token !== 'string' || !/^[A-Za-z0-9_-]{32,128}$/.test(input.token))
    fail(400, 'Invalid playlist import request.');
  await limit(request, 'playlist-poll', 240, 600000);
  return { action: input.action, id: input.id, token: input.token };
}
