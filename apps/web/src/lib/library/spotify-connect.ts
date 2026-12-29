import { timeoutSignal } from '../../../../../lib/abort-signals.ts';
/**
 * Signs a listener in to their own Spotify account from this browser only (authorization code
 * with PKCE). The access is renewed while the page is open, stays in this page's memory and never
 * reaches a server of Afterparty. Only song names from a chosen list are sent on, to find playable
 * videos. Nothing is written to Spotify except when the listener presses a button that says so.
 */
const API = 'https://api.spotify.com/v1/';
const SCOPES = [
  'playlist-read-private',
  'playlist-read-collaborative',
  'playlist-modify-private',
  'user-library-read',
  'user-library-modify',
  'user-top-read',
  'user-read-recently-played',
  'user-read-currently-playing',
].join(' ');
export const SPOTIFY_CHANNEL = 'afterparty-spotify';
export const SPOTIFY_SONGS = 200;
const LISTS = 200;
const ALBUMS = 100;
/** Spotify answers with this many at most for favorites and for what was played last. */
const PAGE = 50;
export type SpotifyList = {
  kind: 'playlist' | 'album';
  id: string;
  name: string;
  /** Under the name: how many songs, or whose album it is. */
  note: string;
  mine: boolean;
  image?: string;
};
export type SpotifySource =
  | { kind: 'liked' | 'month' | 'year' | 'recent' | 'now' }
  | { kind: 'playlist' | 'album'; id: string };
export type SpotifySong = {
  id?: string;
  isrc?: string;
  title: string;
  artist: string;
  artists: string[];
  duration: number;
};
type Page<T> = { items?: (T | null)[]; next?: string | null };
type Picture = { url?: string; width?: number | null };
type ListItem = {
  id?: string;
  name?: string;
  images?: Picture[] | null;
  owner?: { id?: string };
  items?: { total?: number };
  tracks?: { total?: number };
};
type AlbumItem = {
  id?: string;
  name?: string;
  images?: Picture[] | null;
  artists?: { name?: string }[];
};
type Song = {
  id?: string;
  name?: string;
  type?: string;
  is_local?: boolean;
  duration_ms?: number;
  artists?: { name?: string }[];
  external_ids?: { isrc?: string };
};
const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
const random = () => base64url(crypto.getRandomValues(new Uint8Array(48)));

export async function spotifyRequest(clientId: string, origin: string) {
  const verifier = random(),
    state = random(),
    redirect = origin + '/spotify',
    digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  const url = new URL('https://accounts.spotify.com/authorize');
  url.search = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: redirect,
    state,
    scope: SCOPES,
    code_challenge_method: 'S256',
    code_challenge: base64url(new Uint8Array(digest)),
  }).toString();
  return { url: url.href, verifier, state, redirect };
}
export type SpotifyRequest = Awaited<ReturnType<typeof spotifyRequest>>;

export function songOf(value: unknown): SpotifySong | null {
  const song = value as Song | null;
  const artists = (song?.artists ?? []).map((artist) => artist?.name ?? '').filter(Boolean);
  if (!song?.name || song.is_local || (song.type && song.type !== 'track') || !artists.length)
    return null;
  return {
    ...(song.id ? { id: song.id } : {}),
    ...(song.external_ids?.isrc ? { isrc: song.external_ids.isrc } : {}),
    title: song.name.slice(0, 300),
    artist: artists.join(', ').slice(0, 200),
    artists: artists.slice(0, 10).map((name) => name.slice(0, 200)),
    duration: Math.max(0, Number(song.duration_ms) / 1000 || 0),
  };
}

/** The smallest cover that is still sharp at the size it is shown. */
function cover(images: Picture[] | null | undefined) {
  const usable = (images ?? []).flatMap((image) => {
    try {
      const url = new URL(image.url ?? '');
      return url.protocol === 'https:' && /\.(?:scdn\.co|spotifycdn\.com)$/.test(url.hostname)
        ? [{ url: url.href, width: image.width ?? 640 }]
        : [];
    } catch {
      return [];
    }
  });
  const large = usable.filter((image) => image.width >= 120).sort((a, b) => a.width - b.width);
  const image = (large[0] ?? usable[0])?.url;
  return image ? { image } : {};
}
const isId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9]{1,64}$/.test(value);

/** Where the listener finds the same thing on Spotify. */
export function spotifyAddress(source: SpotifySource) {
  if ('id' in source) return `https://open.spotify.com/${source.kind}/${source.id}`;
  return source.kind === 'liked'
    ? 'https://open.spotify.com/collection/tracks'
    : 'https://open.spotify.com/';
}

type Token = { access_token?: string; expires_in?: number; refresh_token?: string };
async function askToken(request: typeof fetch, fields: Record<string, string>) {
  const response = await request('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields),
    signal: timeoutSignal(15000),
  }).catch(() => null);
  const token = (await response?.json().catch(() => null)) as Token | null;
  return { status: response?.status ?? 0, token: response?.ok ? token : null };
}
const unreachable = () => new Error('Spotify could not be reached. Try again.');

export class SpotifyAccount {
  private token = '';
  private until = 0;
  private refresh = '';
  private renewing: Promise<void> | null = null;
  private closed = false;
  private readonly clientId: string;
  private readonly request: typeof fetch;
  private readonly rest: number;
  private constructor(clientId: string, request: typeof fetch, rest: number) {
    this.clientId = clientId;
    this.request = request;
    this.rest = rest;
  }
  static async open(
    clientId: string,
    asked: SpotifyRequest,
    code: string,
    request: typeof fetch = (...args) => fetch(...args),
    /** The first wait after too many requests at once, in milliseconds. */
    rest = 1000,
  ) {
    const { token } = await askToken(request, {
      grant_type: 'authorization_code',
      code,
      redirect_uri: asked.redirect,
      client_id: clientId,
      code_verifier: asked.verifier,
    });
    if (!token?.access_token) throw new Error('Spotify did not finish the sign-in. Try again.');
    const account = new SpotifyAccount(clientId, request, rest);
    account.keep(token);
    return account;
  }
  private keep(token: Token) {
    this.token = token.access_token ?? '';
    this.until = Date.now() + (token.expires_in ?? 3600) * 1000 - 30_000;
    // A new one replaces the old one, but Spotify does not always send it.
    this.refresh = token.refresh_token ?? this.refresh;
  }
  /** Work that is under way asks for nothing more, and so writes nothing more. */
  close() {
    this.closed = true;
    this.token = this.refresh = '';
  }
  /** One renewal at a time: the second of two would use a key that the first has replaced. */
  private renew() {
    this.renewing ??= (async () => {
      if (!this.refresh) throw new SpotifyExpired();
      const { status, token } = await askToken(this.request, {
        grant_type: 'refresh_token',
        refresh_token: this.refresh,
        client_id: this.clientId,
      });
      if (token?.access_token) return this.keep(token);
      throw status === 400 || status === 401 ? new SpotifyExpired() : unreachable();
    })().finally(() => {
      this.renewing = null;
    });
    return this.renewing;
  }
  private async ask<T>(path: string, method = 'GET', body?: object): Promise<T | null> {
    const url = new URL(path, API);
    if (url.origin !== 'https://api.spotify.com') throw new Error('Spotify sent an unknown page.');
    if (Date.now() >= this.until) await this.renew();
    let renewed = false,
      busy = 0;
    for (;;) {
      if (this.closed) throw new SpotifyExpired();
      const used = this.token;
      const response = await this.request(url, {
        method,
        headers: {
          Authorization: 'Bearer ' + used,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: timeoutSignal(15000),
      }).catch(() => null);
      if (response?.status === 401) {
        if (renewed) throw new SpotifyExpired();
        renewed = true;
        if (used === this.token) await this.renew();
        continue;
      }
      if (response?.status === 403)
        throw new Error('Spotify has not opened this for your account. Ask the owner to add you.');
      if (response?.status === 429) {
        const { error } = ((await response.json().catch(() => null)) ?? {}) as {
          error?: { reason?: string };
        };
        const wait = Number(response.headers.get('retry-after')) || 0;
        // Too many at once passes in seconds. A used-up allowance does not, so it is not asked again.
        if (error?.reason !== 'QUOTA_EXCEEDED' && wait <= 10 && busy < 3) {
          const pause = Math.max(wait * 1000, this.rest * 2 ** busy++);
          await new Promise((done) => setTimeout(done, pause));
          continue;
        }
        throw new Error('Spotify takes no more requests right now. Try again later.');
      }
      if (!response?.ok) throw unreachable();
      const text = response.status === 204 ? '' : await response.text();
      return text.startsWith('{') || text.startsWith('[') ? (JSON.parse(text) as T) : null;
    }
  }
  private async pages<T>(first: string, limit: number): Promise<T[]> {
    return (await this.some<T>(first, limit)).found;
  }
  /** Up to this many, and whether there were more. */
  private async some<T>(first: string, limit: number) {
    const found: T[] = [];
    let path: string | null = first;
    while (path && found.length < limit) {
      const page: Page<T> | null = await this.ask<Page<T>>(path);
      found.push(...(page?.items ?? []).filter((item) => item !== null));
      path = page?.next ?? null;
    }
    return { found: found.slice(0, limit), more: found.length > limit || path !== null };
  }
  /** Lists this account made or follows. Spotify keeps the songs in its own lists closed. */
  async lists(): Promise<SpotifyList[]> {
    const [me, lists] = await Promise.all([
      this.ask<{ id?: string }>('me'),
      this.pages<ListItem>('me/playlists?limit=50', LISTS),
    ]);
    return lists.flatMap((list) => {
      if (!isId(list.id) || !list.name || list.owner?.id === 'spotify') return [];
      const count = list.items?.total ?? list.tracks?.total;
      return [
        {
          kind: 'playlist' as const,
          id: list.id,
          name: list.name,
          note: count === undefined ? 'Playlist' : `${count} ${count === 1 ? 'song' : 'songs'}`,
          mine: Boolean(me?.id) && list.owner?.id === me?.id,
          ...cover(list.images),
        },
      ];
    });
  }
  async albums(): Promise<SpotifyList[]> {
    const saved = await this.pages<{ album?: AlbumItem }>('me/albums?limit=50', ALBUMS);
    return saved.flatMap(({ album }) =>
      isId(album?.id) && album.name
        ? [
            {
              kind: 'album' as const,
              id: album.id,
              name: album.name,
              note: (album.artists ?? []).map((artist) => artist.name).join(', '),
              mine: true,
              ...cover(album.images),
            },
          ]
        : [],
    );
  }
  async songs(source: SpotifySource): Promise<{ songs: SpotifySong[]; more: boolean }> {
    if (source.kind === 'now') {
      const now = await this.ask<{ item?: Song }>('me/player/currently-playing');
      const song = songOf(now?.item);
      return { songs: song ? [song] : [], more: false };
    }
    const [path, limit] =
      source.kind === 'playlist'
        ? [`playlists/${encodeURIComponent(source.id)}/items?limit=50`, SPOTIFY_SONGS]
        : source.kind === 'album'
          ? [`albums/${encodeURIComponent(source.id)}/tracks?limit=50`, SPOTIFY_SONGS]
          : source.kind === 'liked'
            ? ['me/tracks?limit=50', SPOTIFY_SONGS]
            : source.kind === 'recent'
              ? ['me/player/recently-played?limit=50', PAGE]
              : [
                  `me/top/tracks?limit=50&time_range=${source.kind === 'month' ? 'short_term' : 'long_term'}`,
                  PAGE,
                ];
    const { found, more } = await this.some<Song & { item?: Song; track?: Song }>(path, limit);
    const songs = found.flatMap((entry) => songOf(entry.item ?? entry.track ?? entry) ?? []);
    if (source.kind !== 'recent') return { songs, more: more && limit === SPOTIFY_SONGS };
    // The same song is there once for every time it was played.
    return {
      songs: songs.filter((song, at) => songs.findIndex((other) => other.id === song.id) === at),
      more: false,
    };
  }
  async search(words: string): Promise<SpotifySong[]> {
    const query = new URLSearchParams({ q: words.slice(0, 250), type: 'track', limit: '10' });
    const found = await this.ask<{ tracks?: Page<Song> }>(`search?${query}`);
    return (found?.tracks?.items ?? []).flatMap((song) => songOf(song) ?? []);
  }
  /** Puts a song in Liked Songs, or takes it out. */
  async like(id: string, liked: boolean) {
    const uris = encodeURIComponent(`spotify:track:${id}`);
    await this.ask(`me/library?uris=${uris}`, liked ? 'PUT' : 'DELETE');
  }
  async isLiked(id: string) {
    const uris = encodeURIComponent(`spotify:track:${id}`);
    return (await this.ask<boolean[]>(`me/library/contains?uris=${uris}`))?.[0] === true;
  }
  /** Makes a private list and answers with its address. */
  async makeList(name: string, ids: readonly string[]) {
    const list = await this.ask<{ id?: string }>('me/playlists', 'POST', {
      name: name.slice(0, 100),
      public: false,
      description: 'Played in Afterparty.',
    });
    if (!isId(list?.id)) throw unreachable();
    for (let at = 0; at < ids.length; at += 100)
      await this.ask(`playlists/${list.id}/items`, 'POST', {
        uris: ids.slice(at, at + 100).map((id) => `spotify:track:${id}`),
      }).catch(() => {
        throw new Error(
          'Spotify made the playlist but did not take all the songs. Look at it in Spotify.',
        );
      });
    return spotifyAddress({ kind: 'playlist', id: list.id });
  }
}
export class SpotifyExpired extends Error {
  constructor() {
    super('The Spotify sign-in has ended. Connect again.');
  }
}
