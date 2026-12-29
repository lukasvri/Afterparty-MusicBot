import type { Video } from '../../../../../lib/types.ts';
import {
  SPOTIFY_CHANNEL,
  SpotifyAccount,
  SpotifyExpired,
  spotifyRequest,
  type SpotifyList,
  type SpotifyRequest,
  type SpotifySong,
  type SpotifySource,
} from './spotify-connect.ts';
import type { FoundSongs } from './spotify-match.ts';

/** What came of saving songs to a new list. */
export type SavedList = { url: string; saved: number; missing: string[] };

/**
 * The one Spotify sign-in of this page. The library, the saved evenings and the player share it,
 * and it is gone when the page is closed. Only the browser may change it.
 */
class SpotifySession {
  connected = $state(false);
  connecting = $state(false);
  /** Another number for every sign-in: what was learned about one account is not true of the next. */
  visit = $state(0);
  /** Browsers only allow a window right after a click, so the address must be ready before it. */
  ready = $state(false);
  error = $state('');
  playlists = $state.raw<SpotifyList[]>([]);
  albums = $state.raw<SpotifyList[]>([]);
  private clientId = '';
  private account: SpotifyAccount | null = null;
  private asked: SpotifyRequest | null = null;
  private channel: BroadcastChannel | null = null;
  private known: FoundSongs = new Map();

  start(clientId: string) {
    if (this.clientId) return;
    this.clientId = clientId;
    this.channel = new BroadcastChannel(SPOTIFY_CHANNEL);
    this.channel.addEventListener('message', (event: MessageEvent) => void this.answered(event));
    void this.prepare();
  }
  private async prepare() {
    this.ready = false;
    this.asked = await spotifyRequest(this.clientId, location.origin);
    this.ready = true;
  }
  connect() {
    if (!this.asked) return;
    this.error = '';
    if (!window.open(this.asked.url, 'afterparty-spotify', 'popup,width=480,height=720'))
      this.error = 'Your browser blocked the Spotify window. Allow it and try again.';
  }
  private async answered(event: MessageEvent) {
    const answer = event.data as { state?: unknown; code?: unknown } | null;
    const request = this.asked;
    if (!request || !answer || answer.state !== request.state) return;
    this.asked = null;
    this.connecting = true;
    try {
      if (typeof answer.code !== 'string') throw new Error('Spotify was not connected.');
      const account = await SpotifyAccount.open(this.clientId, request, answer.code);
      // Playlists show whether this account may be used at all. Albums are only an extra.
      const [playlists, albums] = await Promise.all([
        account.lists(),
        account.albums().catch(() => []),
      ]);
      this.account = account;
      this.playlists = playlists;
      this.albums = albums;
      this.visit++;
      this.connected = true;
    } catch (failure) {
      this.error = message(failure);
      await this.prepare();
    } finally {
      this.connecting = false;
    }
  }
  disconnect() {
    this.account?.close();
    this.account = null;
    this.connected = false;
    this.playlists = [];
    this.albums = [];
    this.known = new Map();
    void this.prepare();
  }
  /** An ended sign-in also ends here, so every part of the page offers to connect again. */
  private async use<T>(work: (account: SpotifyAccount) => Promise<T>): Promise<T> {
    const account = this.account;
    if (!account) throw new SpotifyExpired();
    try {
      return await work(account);
    } catch (failure) {
      if (failure instanceof SpotifyExpired && this.account === account) {
        this.disconnect();
        this.error = failure.message;
      }
      throw failure;
    }
  }
  songs(source: SpotifySource) {
    return this.use((account) => account.songs(source));
  }
  /** The song on Spotify that is playing here, and whether it is in Liked Songs. */
  find(video: Video): Promise<{ song: SpotifySong; liked: boolean } | null> {
    return this.use(async (account) => {
      const { findSong } = await import('./spotify-match.ts');
      const song = await findSong(account, video, this.known);
      return song?.id ? { song, liked: await account.isLiked(song.id) } : null;
    });
  }
  like(id: string, liked: boolean) {
    return this.use((account) => account.like(id, liked));
  }
  save(name: string, videos: readonly Video[], progress: (done: number) => void) {
    return this.use(async (account): Promise<SavedList> => {
      const { findSongs } = await import('./spotify-match.ts');
      const songs = await findSongs(account, videos, this.known, progress);
      const ids = [...new Set(songs.flatMap((song) => song?.id ?? []))];
      if (!ids.length) throw new Error('None of these songs were found on Spotify.');
      return {
        url: await account.makeList(name, ids),
        saved: ids.length,
        missing: videos.filter((_, at) => !songs[at]).map((video) => video.title),
      };
    });
  }
}
export const message = (failure: unknown) =>
  failure instanceof Error ? failure.message : 'Spotify could not be reached.';
export const spotify = new SpotifySession();
