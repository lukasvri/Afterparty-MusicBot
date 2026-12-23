import type { Track } from './types.ts';
import type { CatalogSong } from './matching.ts';
import { catalogTitle, normalized } from './matching.ts';
import { radioArtist, radioTitle } from './radio.ts';
import { copyRadioDescriptor } from './recommendation-ranking.ts';
import { deezerSong } from './deezer.ts';
import { appleArtistSongs } from './apple-music.ts';
import type { OpenCatalog } from './open-catalog.ts';
import type { Store } from './store.ts';

const POSITIVE_CACHE_MS = 86400000;
/** Who belongs together hardly changes, so an old answer beats silence while the catalogs are away. */
const OUTAGE_CACHE_MS = 14 * POSITIVE_CACHE_MS;
const NEGATIVE_RADIO_CACHE_MS = 60000;
const EXHAUSTED_REFRESH_INTERVAL_MS = 300_000;
// Deezer's artist radio holds up to 100 songs; 50 keeps a long session varied.
const CATALOG_LIMIT = 50;
type Method = 'similar' | 'top';
type Performers = { artist: string; related: string[] };
type CatalogCache = { at: number; songs: CatalogSong[]; refreshAt?: number };
type DeezerTrack = {
  id?: unknown;
  name?: unknown;
  title?: unknown;
  duration?: unknown;
  artist?: { id?: unknown; name?: unknown };
};
const DEEZER = 'https://api.deezer.com/';

/**
 * Which songs and artists belong together. The open catalog answers first. Deezer's public
 * catalog fills in while it exists: it closes for programs without a login in January 2027.
 * Both supply names only. Playback still requires a safe matched recording.
 */
export class Recommendations {
  private store: Store;
  private request: typeof fetch;
  private open: OpenCatalog | null;
  private refreshing = false;
  constructor(store: Store, request: typeof fetch = fetch, open: OpenCatalog | null = null) {
    this.store = store;
    this.request = request;
    this.open = open;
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
  /**
   * The first of the given names that a catalog knows as an artist, with up to 20
   * related artists. Used to follow a DJ set with sets by similar performers.
   */
  async relatedPerformers(names: string[]): Promise<Performers | null> {
    const cacheKey = 'radio-performers:v2:' + JSON.stringify(names);
    const cached = this.store.get<{
      at: number;
      value: Performers | null;
      refreshAt?: number;
    } | null>(cacheKey, null);
    const now = Date.now(),
      age = cached ? now - cached.at : Infinity;
    if (cached && age < POSITIVE_CACHE_MS) return cached.value;
    const kept = cached?.value?.related.length && age < OUTAGE_CACHE_MS ? cached.value : null;
    if (kept && now - (cached?.refreshAt ?? 0) < EXHAUSTED_REFRESH_INTERVAL_MS) return kept;
    let value: Performers | null = null,
      outage: unknown,
      openAway = false;
    for (const name of names.slice(0, 4)) {
      const wanted = normalized(name);
      if (!wanted) continue;
      value =
        (await this.open?.related(name).catch(() => {
          openAway = true;
          return null;
        })) ?? null;
      if (value?.related.length) break;
      try {
        const found = (await this.deezer('search/artist', { q: name, limit: '5' })).find(
          (item) => typeof item.name === 'string' && normalized(item.name) === wanted,
        );
        if (typeof found?.id !== 'number' || !Number.isSafeInteger(found.id)) continue;
        const related = (await this.deezer(`artist/${found.id}/related`, { limit: '20' }))
          .map((item) => (typeof item.name === 'string' ? item.name.trim() : ''))
          .filter((item) => item && item.length <= 100);
        value = { artist: found.name as string, related };
        break;
      } catch (error) {
        // The open catalog can still know the next name.
        outage ??= error;
      }
    }
    if (!value?.related.length && kept) {
      this.store.cache(cacheKey, { at: cached!.at, value: kept, refreshAt: now });
      return kept;
    }
    if (!value && outage) throw outage;
    // Nothing found while a catalog was away says nothing about tomorrow.
    if (value || !openAway) this.store.cache(cacheKey, { at: now, value });
    return value;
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
      'radio-catalog:v5:' + JSON.stringify([method, artist, method === 'similar' ? title : '']);
    const cached = this.store.get<CatalogCache | null>(cacheKey, null);
    const now = Date.now();
    const usable =
      cached &&
      Number.isFinite(cached.at) &&
      cached.at <= now &&
      Array.isArray(cached.songs) &&
      cached.songs.length <= CATALOG_LIMIT &&
      cached.songs.every((song) => copyRadioDescriptor(song) !== null);
    if (
      usable &&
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
        this.store.cache(cacheKey, { at: cached.at, songs, refreshAt: now });
        this.refreshing = true;
        // The existing search stages can still choose a track while the next pool loads.
        void this.fetchCatalog(method, artist, title)
          .then((fresh) => {
            const current = this.store.get<CatalogCache | null>(cacheKey, null);
            if (fresh.length && current?.at === cached.at && current.refreshAt === now)
              this.store.cache(cacheKey, { at: Date.now(), songs: fresh });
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
    const kept =
      usable && cached.songs.length && now - cached.at < OUTAGE_CACHE_MS
        ? cached.songs.map((song) => copyRadioDescriptor(song)!)
        : null;
    if (kept && now - (cached?.refreshAt ?? 0) < EXHAUSTED_REFRESH_INTERVAL_MS) return kept;
    let songs: CatalogSong[];
    try {
      songs = await this.fetchCatalog(method, artist, title);
    } catch (error) {
      if (!kept) throw error;
      songs = [];
    }
    if (!songs.length && kept) {
      this.store.cache(cacheKey, { at: cached!.at, songs: kept, refreshAt: now });
      return kept;
    }
    this.store.cache(cacheKey, { at: Date.now(), songs });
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
    let answered = false;
    const open = this.open
      ? await (
          method === 'similar'
            ? this.open.similar(artist, title)
            : appleArtistSongs(artist, this.request)
        ).then(
          (songs) => {
            answered = true;
            return songs;
          },
          () => [],
        )
      : [];
    const songsAround = this.usable(method, open, wanted);
    if (songsAround.length) return songsAround;
    return this.deezerCatalog(method, artist, title).catch((error: unknown) => {
      // Deezer going away must not make every pick ask the open catalog again.
      if (answered) return [];
      throw error;
    });
  }
  private async deezerCatalog(
    method: Method,
    artist: string,
    title: string,
  ): Promise<CatalogSong[]> {
    const wanted = normalized(artist);
    // A confirmed song may credit more artists or an older name ("Karpe Diem"
    // is "Karpe" on Deezer); without a title to confirm, the artist must be exact.
    const sameArtist = (name: string) => {
      const found = normalized(name);
      return (
        found === wanted ||
        (method === 'similar' &&
          Boolean(found) &&
          (wanted.startsWith(found + ' ') || found.startsWith(wanted + ' ')))
      );
    };
    const confirmed = (hits: DeezerTrack[]) =>
      hits.find(
        (track) =>
          typeof track.artist?.name === 'string' &&
          sameArtist(track.artist.name) &&
          (method === 'top' ||
            (typeof track.title === 'string' &&
              normalized(catalogTitle(track.title)) === normalized(catalogTitle(title)))),
      );
    const search = (q: string) => this.deezer('search', { q, limit: '10' });
    let hit = confirmed(await search(method === 'similar' ? `${artist} ${title}` : artist));
    // Deezer matches every query word, so an old or longer artist name finds
    // nothing; the title alone still has to confirm the artist.
    if (!hit && method === 'similar') hit = confirmed(await search(title));
    const id = hit?.artist?.id;
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) return [];
    const raw = await this.deezer(`artist/${id}/${method === 'similar' ? 'radio' : 'top'}`, {
      limit: method === 'similar' ? '100' : '25',
    });
    // Deezer can keep a version such as (Live) in a separate field.
    return this.usable(method, raw.map(deezerSong), wanted);
  }
  private usable(method: Method, found: (CatalogSong | null)[], wanted: string) {
    const songs: CatalogSong[] = [],
      identities = new Set<string>();
    for (const parsed of found) {
      if (songs.length >= CATALOG_LIMIT) break;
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
