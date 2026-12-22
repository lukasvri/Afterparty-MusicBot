import { UserError } from './types.ts';
import { catalogTitle, normalized, type CatalogSong } from './matching.ts';
const DEFAULT_PAUSE_SECONDS = 30;
const MAX_PAUSE_SECONDS = 24 * 3600;
const LIST_CACHE_MS = 5 * 60_000;
const LIST_CACHE_SIZE = 20;
type SpotifySong = {
  id?: string;
  name?: string;
  is_local?: boolean;
  type?: string;
  artists?: { id?: string; name: string }[];
  external_ids?: { isrc?: string };
  duration_ms?: number;
};
type SpotifyPage = {
  items?: (SpotifySong & { item?: SpotifySong | null; track?: SpotifySong | null })[];
  next?: string | null;
  total?: number;
};
export type SpotifyLoadSummary = {
  items: CatalogSong[];
  total?: number;
  skipped: number;
  limited: boolean;
};
type EmbeddedSong = {
  uri?: string;
  title?: string;
  name?: string;
  subtitle?: string;
  artists?: { name: string }[];
  duration?: number;
  duration_ms?: number;
};
type EmbedData = {
  props?: {
    pageProps?: { state?: { data?: { entity?: EmbeddedSong & { trackList?: EmbeddedSong[] } } } };
  };
};
export function spotifyRef(query: string): { kind: string; id: string } | null {
  const uri = query.match(/^spotify:(track|album|playlist|artist):([A-Za-z0-9]{22})$/);
  if (uri) return { kind: uri[1], id: uri[2] };
  try {
    const u = new URL(query);
    if (u.protocol !== 'https:' || u.hostname !== 'open.spotify.com') return null;
    const m = u.pathname.match(
      /^\/(?:intl-[a-z-]+\/)?(track|album|playlist|artist)\/([A-Za-z0-9]{22})\/?$/,
    );
    return m ? { kind: m[1], id: m[2] } : null;
  } catch {
    return null;
  }
}
function catalog(t: SpotifySong | null | undefined): CatalogSong | null {
  if (
    !t ||
    t.is_local ||
    t.type === 'episode' ||
    !t.name ||
    !Array.isArray(t.artists) ||
    !t.artists.length
  )
    return null;
  return {
    id: t.id,
    isrc: t.external_ids?.isrc,
    title: t.name,
    artist: t.artists.map((a) => a.name).join(', '),
    artists: t.artists.map((a) => a.name),
    duration: Number(t.duration_ms) / 1000,
  };
}
export class SpotifyCatalog {
  token = { value: '', until: 0 };
  private pausedUntil = 0;
  private readonly lists = new Map<string, { at: number; list: SpotifyLoadSummary }>();
  private refreshing: Promise<string> | null = null;
  private id: string;
  private secret: string;
  private request: typeof fetch;
  constructor(id: string, secret: string, request: typeof fetch = fetch) {
    this.id = id;
    this.secret = secret;
    this.request = request;
  }
  async access() {
    if (Date.now() < this.token.until) return this.token.value;
    if (this.refreshing) return this.refreshing;
    this.refreshing = (async () => {
      const r = await this.request('https://accounts.spotify.com/api/token', {
        method: 'POST',
        headers: {
          Authorization: 'Basic ' + Buffer.from(this.id + ':' + this.secret).toString('base64'),
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: 'grant_type=client_credentials',
        signal: AbortSignal.timeout(10000),
      });
      if (!r.ok) throw new UserError('Could not verify Spotify access.', 502);
      const t = (await r.json()) as { access_token: string; expires_in: number };
      this.token = { value: t.access_token, until: Date.now() + t.expires_in * 1000 - 60000 };
      return this.token.value;
    })().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }
  async api<T = SpotifySong>(path: string, signal?: AbortSignal) {
    const url = new URL(path, 'https://api.spotify.com/v1/');
    if (url.origin !== 'https://api.spotify.com' || !url.pathname.startsWith('/v1/'))
      throw new UserError('Invalid Spotify page.');
    for (let attempt = 0; attempt < 2; attempt++) {
      signal?.throwIfAborted();
      if (Date.now() < this.pausedUntil) throw this.paused();
      const token = await this.access();
      signal?.throwIfAborted();
      const r = await this.request(url, {
        headers: { Authorization: 'Bearer ' + token },
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(12000)])
          : AbortSignal.timeout(12000),
      });
      signal?.throwIfAborted();
      if (r.status === 401 && !attempt) {
        this.token.until = 0;
        continue;
      }
      if (r.status === 429) {
        // Spotify says how long. Asking again before that only makes the wait longer.
        const wait = Number(r.headers.get('retry-after'));
        this.pausedUntil =
          Date.now() + 1000 * Math.min(MAX_PAUSE_SECONDS, wait > 0 ? wait : DEFAULT_PAUSE_SECONDS);
        await r.body?.cancel().catch(() => {});
        throw this.paused();
      }
      if (!r.ok)
        throw new UserError(
          r.status === 404 || r.status === 403
            ? `This Spotify ${path.startsWith('playlists') ? 'playlist' : 'link'} is private or unavailable.`
            : 'Spotify is unavailable. Try again later.',
          502,
        );
      const value = (await r.json()) as T;
      signal?.throwIfAborted();
      return value;
    }
    throw new UserError('Spotify access has expired.', 502);
  }
  /** Everybody shares one allowance, so a long wait gets a time instead of "shortly". */
  private paused() {
    const minutes = Math.ceil((this.pausedUntil - Date.now()) / 60_000);
    return new UserError(
      minutes <= 1
        ? 'Spotify is busy. Try again shortly.'
        : minutes < 90
          ? `Spotify takes no more requests from Afterparty right now. Try again in ${minutes} minutes.`
          : `Spotify takes no more requests from Afterparty right now. Try again in ${Math.ceil(minutes / 60)} hours.`,
      429,
    );
  }
  /** What Spotify finds first for this artist. Its own top list is closed to new apps. */
  private async artistSongs(id: string, limit: number, signal?: AbortSignal) {
    const artist = await this.api<{ name?: string }>(`artists/${id}`, signal);
    if (!artist.name) throw new UserError('This Spotify artist is unavailable.', 502);
    const query = new URLSearchParams({
      q: `artist:"${artist.name.replaceAll('"', ' ')}"`,
      type: 'track',
      limit: '10',
    });
    const found = await this.api<{ tracks?: { items?: SpotifySong[] } }>(
      `search?${query}`,
      signal,
    );
    const seen = new Set<string>();
    const items = (found.tracks?.items ?? [])
      .filter((song) => song?.artists?.some((credit) => credit.id === id))
      .flatMap((song) => catalog(song) ?? [])
      .filter((song) => {
        const name = normalized(catalogTitle(song.title));
        return !seen.has(name) && seen.add(name);
      })
      .slice(0, limit);
    if (!items.length) throw new UserError('No songs found for this Spotify artist.');
    return { items, skipped: 0, limited: false };
  }
  async apiLoad(kind: string, id: string, limit: number): Promise<CatalogSong[]> {
    return (await this.apiLoadWithSummary(kind, id, limit)).items;
  }
  private async apiLoadWithSummary(
    kind: string,
    id: string,
    limit: number,
    signal?: AbortSignal,
  ): Promise<SpotifyLoadSummary> {
    signal?.throwIfAborted();
    if (!this.id || !this.secret) throw new UserError('Spotify API access is not configured.');
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000)
      throw new UserError('Invalid Spotify playlist limit.');
    if (kind === 'track') {
      const t = catalog(await this.api(`tracks/${id}`, signal));
      if (!t) throw new UserError('This Spotify track cannot be played.');
      return { items: [t], total: 1, skipped: 0, limited: false };
    }
    if (kind === 'artist') return this.artistSongs(id, limit, signal);
    let path: string | null =
      kind === 'playlist' ? `playlists/${id}/items?limit=50` : `albums/${id}/tracks?limit=50`;
    const tracks: CatalogSong[] = [];
    const visited = new Set<string>();
    let skipped = 0,
      observed = 0,
      total: number | undefined,
      overflow = false;
    while (
      path &&
      tracks.length < limit &&
      !visited.has(path) &&
      visited.size < Math.ceil(limit / 50) + 1
    ) {
      signal?.throwIfAborted();
      visited.add(path);
      const data: SpotifyPage = await this.api<SpotifyPage>(path, signal);
      signal?.throwIfAborted();
      if (!Array.isArray(data.items) || data.items.length > 50)
        throw new UserError('Invalid Spotify page.');
      observed += data.items.length;
      if (
        total === undefined &&
        typeof data.total === 'number' &&
        Number.isSafeInteger(data.total) &&
        data.total >= 0
      )
        total = data.total;
      for (const item of data.items) {
        const t = catalog(item?.item ?? item?.track ?? item);
        if (t) {
          if (tracks.length < limit) tracks.push(t);
          else overflow = true;
        } else skipped++;
      }
      path = data.next ?? null;
    }
    if (!tracks.length) throw new UserError('This Spotify playlist has no available songs.');
    return {
      items: tracks,
      ...(total !== undefined ? { total } : {}),
      skipped,
      limited: overflow || Boolean(path) || (total !== undefined && total > observed),
    };
  }
  async load(kind: string, id: string, limit: number): Promise<CatalogSong[]> {
    return (await this.loadWithSummary(kind, id, limit)).items;
  }
  async loadWithSummary(
    kind: string,
    id: string,
    limit: number,
    signal?: AbortSignal,
  ): Promise<SpotifyLoadSummary> {
    signal?.throwIfAborted();
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000)
      throw new UserError('Invalid Spotify playlist limit.');
    const key = `${kind}:${id}:${limit}`,
      known = this.lists.get(key);
    if (known && Date.now() - known.at < LIST_CACHE_MS) return structuredClone(known.list);
    const list = await this.readList(kind, id, limit, signal);
    this.lists.delete(key);
    this.lists.set(key, { at: Date.now(), list: structuredClone(list) });
    if (this.lists.size > LIST_CACHE_SIZE) this.lists.delete(this.lists.keys().next().value!);
    return list;
  }
  private async readList(
    kind: string,
    id: string,
    limit: number,
    signal?: AbortSignal,
  ): Promise<SpotifyLoadSummary> {
    try {
      return await this.apiLoadWithSummary(kind, id, limit, signal);
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof UserError && error.status === 429) throw error;
      if (kind === 'artist') throw error;
      // Preserve the former public-embed fallback for public playlists unavailable to the app.
      const r = await this.request(`https://open.spotify.com/embed/${kind}/${id}`, {
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(12000)])
          : AbortSignal.timeout(12000),
      });
      signal?.throwIfAborted();
      if (!r.ok) throw error;
      const html = await r.text();
      signal?.throwIfAborted();
      const match = html.match(/<script[^>]+id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
      if (!match) throw error;
      const entity = (JSON.parse(match[1]) as EmbedData).props?.pageProps?.state?.data?.entity;
      const songs: CatalogSong[] = (entity?.trackList ?? (entity ? [entity] : []))
        .map((t) => ({
          id: t.uri?.split(':').at(-1),
          title: t.title ?? t.name ?? '',
          artist: t.subtitle ?? t.artists?.map((a) => a.name).join(', ') ?? '',
          ...(t.artists?.length ? { artists: t.artists.map((a) => a.name) } : {}),
          duration: Number(t.duration ?? t.duration_ms ?? 0) / 1000,
        }))
        .filter((t: CatalogSong) => t.title && t.artist);
      if (!songs.length) throw error;
      return { items: songs.slice(0, limit), skipped: 0, limited: true };
    }
  }
  async enrich(song: CatalogSong) {
    if (song.isrc || !song.id) return song;
    return catalog(await this.api(`tracks/${song.id}`)) ?? song;
  }
}

function sharingUrl(value: string, base?: URL) {
  if (/[\p{Cc}\p{Cf}\\]/u.test(value)) throw new UserError('Invalid Spotify sharing link.');
  // Inspect raw authorities before URL removes an explicit default port.
  const authority = /^(?:https:)?\/\/([^/?#]+)/i.exec(value)?.[1];
  if (authority && /[:@%\s]/.test(authority)) throw new UserError('Invalid Spotify sharing link.');
  const url = new URL(value, base);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    !['spotify.link', 'open.spotify.com'].includes(url.hostname)
  )
    throw new UserError('Invalid Spotify sharing link.');
  return url;
}
export async function expandSpotifyLink(
  value: string,
  request: typeof fetch = fetch,
  signal?: AbortSignal,
) {
  let url = sharingUrl(value);
  for (let n = 0; n < 5; n++) {
    signal?.throwIfAborted();
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      !['spotify.link', 'open.spotify.com'].includes(url.hostname)
    )
      throw new UserError('Invalid Spotify sharing link.');
    if (spotifyRef(url.href)) return url.href;
    const r = await request(url, {
      redirect: 'manual',
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(10000)])
        : AbortSignal.timeout(10000),
    });
    signal?.throwIfAborted();
    const location = r.headers.get('location');
    if (!location || r.status < 300 || r.status >= 400)
      throw new UserError('Could not open the Spotify sharing link.');
    url = sharingUrl(location, url);
  }
  throw new UserError('The Spotify sharing link has too many redirects.');
}
