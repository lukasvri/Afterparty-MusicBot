import { env } from 'cloudflare:workers';

/**
 * Turns "Connect Spotify" on. A client ID is public, but Spotify only accepts the sign-in after
 * the owner has added this site's `/spotify` address to the app, so it is a separate setting.
 */
export function spotifyClientId(): string | null {
  const value = (env as { SPOTIFY_CONNECT_CLIENT_ID?: string }).SPOTIFY_CONNECT_CLIENT_ID;
  return value && /^[a-f0-9]{32}$/i.test(value) ? value : null;
}
