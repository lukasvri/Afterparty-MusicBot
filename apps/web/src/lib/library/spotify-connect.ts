import { timeoutSignal } from '../../../../../lib/abort-signals.ts';
/**
 * Signs a listener in to their own Spotify account from this browser only (authorization code
 * with PKCE). The access lasts an hour, stays in this page's memory and never reaches a server
 * of Afterparty. Only song names from a chosen list are sent on, to find playable videos.
 */
const API = 'https://api.spotify.com/v1/';
const SCOPES = 'playlist-read-private playlist-read-collaborative user-library-read';
export const SPOTIFY_CHANNEL = 'afterparty-spotify';
export const SPOTIFY_SONGS = 200;
const LISTS = 200;
export type SpotifyList = { id: string; name: string; count: number };
export type SpotifySong = {
  id?: string;
  isrc?: string;
  title: string;
  artist: string;
  artists: string[];
  duration: number;
};
type Page<T> = { items?: (T | null)[]; next?: string | null };
type ListItem = {
  id?: string;
  name?: string;
  collaborative?: boolean;
  owner?: { id?: string };
  items?: { total?: number };
  tracks?: { total?: number };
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

export class SpotifyAccount {
  private readonly token: string;
  private readonly until: number;
  private readonly request: typeof fetch;
  private constructor(token: string, seconds: number, request: typeof fetch) {
    this.token = token;
    this.until = Date.now() + seconds * 1000 - 30_000;
    this.request = request;
  }
  static async open(
    clientId: string,
    asked: SpotifyRequest,
    code: string,
    request: typeof fetch = (...args) => fetch(...args),
  ) {
    const response = await request('https://accounts.spotify.com/api/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: asked.redirect,
        client_id: clientId,
        code_verifier: asked.verifier,
      }),
      signal: timeoutSignal(15000),
    }).catch(() => null);
    const answer = (await response?.json().catch(() => null)) as {
      access_token?: string;
      expires_in?: number;
    } | null;
    if (!response?.ok || !answer?.access_token)
      throw new Error('Spotify did not finish the sign-in. Try again.');
    return new SpotifyAccount(answer.access_token, answer.expires_in ?? 3600, request);
  }
  private async read<T>(path: string): Promise<T> {
    const url = new URL(path, API);
    if (url.origin !== 'https://api.spotify.com') throw new Error('Spotify sent an unknown page.');
    if (Date.now() >= this.until) throw new SpotifyExpired();
    const response = await this.request(url, {
      headers: { Authorization: 'Bearer ' + this.token },
      signal: timeoutSignal(15000),
    }).catch(() => null);
    if (response?.status === 401) throw new SpotifyExpired();
    if (response?.status === 403)
      throw new Error('Spotify has not opened this for your account. Ask the owner to add you.');
    if (response?.status === 429) throw new Error('Spotify is busy. Try again later.');
    if (!response?.ok) throw new Error('Spotify could not be reached. Try again.');
    return (await response.json()) as T;
  }
  private async pages<T>(first: string, limit: number): Promise<T[]> {
    const found: T[] = [];
    let path: string | null = first;
    while (path && found.length < limit) {
      const page: Page<T> = await this.read<Page<T>>(path);
      found.push(...(page.items ?? []).filter((item) => item !== null));
      path = page.next ?? null;
    }
    return found.slice(0, limit);
  }
  /** Lists this account made or takes part in. Spotify opens no others to a small app. */
  async lists(): Promise<SpotifyList[]> {
    const [me, lists] = await Promise.all([
      this.read<{ id?: string }>('me'),
      this.pages<ListItem>('me/playlists?limit=50', LISTS),
    ]);
    return lists.flatMap((list) =>
      list.id && list.name && (list.collaborative || (me.id && list.owner?.id === me.id))
        ? [{ id: list.id, name: list.name, count: list.items?.total ?? list.tracks?.total ?? 0 }]
        : [],
    );
  }
  /** The songs in a list, or the liked songs when no list is given. */
  async songs(list: string | null): Promise<SpotifySong[]> {
    const path = list
      ? `playlists/${encodeURIComponent(list)}/items?limit=50`
      : 'me/tracks?limit=50';
    const items = await this.pages<{ item?: Song; track?: Song }>(path, SPOTIFY_SONGS);
    return items.flatMap((entry) => songOf(entry.item ?? entry.track) ?? []);
  }
}
export class SpotifyExpired extends Error {
  constructor() {
    super('The Spotify sign-in has ended. Connect again.');
  }
}
