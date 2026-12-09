import type { Track } from './types.ts';
import type { CatalogSong } from './matching.ts';
import { catalogTitle, normalized } from './matching.ts';
import { radioArtist, radioTitle } from './radio.ts';
import { copyRadioDescriptor } from './recommendation-ranking.ts';
import { deezerSong } from './deezer.ts';
import type { Store } from './store.ts';

const POSITIVE_CACHE_MS = 86400000;
export const NEGATIVE_RADIO_CACHE_MS = 60000;
const EXHAUSTED_REFRESH_INTERVAL_MS = 300_000;
const CATALOG_LIMIT = 15;
type Method = 'similar' | 'top';
type CatalogCache = { at: number; songs: CatalogSong[]; refreshAt?: number };
type DeezerTrack = {
  title?: unknown;
  duration?: unknown;
  artist?: { id?: unknown; name?: unknown };
};
const DEEZER = 'https://api.deezer.com/';

/**
 * Deezer's public catalog supplies discovery metadata only: the artist radio
 * mixes the artist with related artists. Playback still requires a safe matched
 * recording. No account or key is needed.
 */
export class Recommendations {
  private store: Store;
  private request: typeof fetch;
  private refreshing = false;
  constructor(store: Store, request: typeof fetch = fetch) {
    this.store = store;
    this.request = request;
  }
  async similar(
    seed: Track,
    alreadyKnown?: (song: CatalogSong) => boolean,
  ): Promise<CatalogSong[]> {
    return this.discover('similar', seed, alreadyKnown);
  }
  async topTracks(seed: Track): Promise<CatalogSong[]> {
    return this.discover('top', seed);
  }
  private async discover(
    method: Method,
    seed: Track,
    alreadyKnown?: (song: CatalogSong) => boolean,
  ): Promise<CatalogSong[]> {
    const artist = radioArtist(seed),
      title = radioTitle(seed);
    if (!artist || (method === 'similar' && !title)) return [];
    const cacheKey =
      'radio-catalog:v4:' + JSON.stringify([method, artist, method === 'similar' ? title : '']);
    const cached = this.store.get<CatalogCache | null>(cacheKey, null);
    const now = Date.now();
    if (
      cached &&
      Number.isFinite(cached.at) &&
      cached.at <= now &&
      Array.isArray(cached.songs) &&
      cached.songs.length <= CATALOG_LIMIT &&
      cached.songs.every((song) => copyRadioDescriptor(song) !== null) &&
      now - cached.at < (cached.songs.length ? POSITIVE_CACHE_MS : NEGATIVE_RADIO_CACHE_MS)
    ) {
      const songs = cached.songs.map((song) => copyRadioDescriptor(song)!);
      const { refreshAt } = cached;
      const lastAttempt =
        typeof refreshAt === 'number' && Number.isFinite(refreshAt)
          ? Math.max(cached.at, refreshAt)
          : cached.at;
      if (
        alreadyKnown &&
        songs.length &&
        songs.every(alreadyKnown) &&
        now - lastAttempt >= EXHAUSTED_REFRESH_INTERVAL_MS &&
        !this.refreshing
      ) {
        this.store.set(cacheKey, { at: cached.at, songs, refreshAt: now });
        this.refreshing = true;
        // The existing search stages can still choose a track while the next pool loads.
        void this.fetchCatalog(method, artist, title)
          .then((fresh) => {
            const current = this.store.get<CatalogCache | null>(cacheKey, null);
            if (fresh.length && current?.at === cached.at && current.refreshAt === now)
              this.store.set(cacheKey, { at: Date.now(), songs: fresh });
          })
          .catch(() => {
            /* Keep the valid cache and its retry interval on provider failure. */
          })
          .finally(() => {
            this.refreshing = false;
          });
      }
      return songs;
    }
    const songs = await this.fetchCatalog(method, artist, title);
    this.store.set(cacheKey, { at: Date.now(), songs });
    return songs;
  }
  private async deezer(path: string, query: Record<string, string> = {}) {
    const url = new URL(path, DEEZER);
    url.search = new URLSearchParams(query).toString();
    const response = await this.request(url, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error('Deezer unavailable');
    const data = (await response.json()) as { error?: unknown; data?: unknown };
    if (!data || data.error) throw new Error('Deezer unavailable');
    if (!Array.isArray(data.data)) throw new Error('Deezer invalid response');
    return data.data.filter(
      (item): item is DeezerTrack => Boolean(item) && typeof item === 'object',
    );
  }
  private async fetchCatalog(
    method: Method,
    artist: string,
    title: string,
  ): Promise<CatalogSong[]> {
    // The catalog must know this artist (and, for related songs, this song)
    // before its relationships can steer radio.
    const wanted = normalized(artist);
    const hits = await this.deezer('search', {
      q: method === 'similar' ? `${artist} ${title}` : artist,
      limit: '10',
    });
    const hit = hits.find(
      (track) =>
        typeof track.artist?.name === 'string' &&
        normalized(track.artist.name) === wanted &&
        (method === 'top' ||
          (typeof track.title === 'string' &&
            normalized(catalogTitle(track.title)) === normalized(catalogTitle(title)))),
    );
    const id = hit?.artist?.id;
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) return [];
    const raw = await this.deezer(`artist/${id}/${method === 'similar' ? 'radio' : 'top'}`, {
      limit: '25',
    });
    const songs: CatalogSong[] = [],
      identities = new Set<string>();
    for (const track of raw) {
      if (songs.length >= CATALOG_LIMIT) break;
      // Deezer can keep a version such as (Live) in a separate field.
      const parsed = deezerSong(track);
      const song = parsed && copyRadioDescriptor(parsed);
      if (!song || (method === 'top' && normalized(song.artist) !== wanted)) continue;
      const identity = JSON.stringify([normalized(song.artist), normalized(song.title)]);
      if (identities.has(identity)) continue;
      identities.add(identity);
      songs.push(song);
    }
    return songs;
  }
}
