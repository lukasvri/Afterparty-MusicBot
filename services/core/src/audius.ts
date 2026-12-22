import { randomUUID } from 'node:crypto';
import { UserError, type Track } from './types.ts';
import { metadataAiGenerated } from './music-content.ts';
import { metadataGenres } from './radio.ts';

const API = 'https://api.audius.co/v1/';
const APP = 'Afterparty';
const ID = /^[A-Za-z0-9]{1,16}$/;
type Json = Record<string, unknown>;
const object = (value: unknown): Json =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {};
const text = (value: unknown, maximum: number) =>
  typeof value === 'string' && !/[\p{Cc}\p{Cf}]/u.test(value) ? value.trim().slice(0, maximum) : '';

/** A public page on Audius: a song, or an artist's playlist or album. */
export function audiusUrl(value: unknown): URL | null {
  try {
    if (typeof value !== 'string' || value.length > 2000) return null;
    const url = new URL(value);
    return url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.port &&
      ['audius.co', 'www.audius.co'].includes(url.hostname) &&
      url.pathname.split('/').filter(Boolean).length >= 2
      ? url
      : null;
  } catch {
    return null;
  }
}
/** Audius plays its own songs through this public address. It needs no key and no extractor. */
export const audiusStream = (id: string) => {
  if (!ID.test(id)) throw new UserError('This Audius track is unavailable.', 502);
  return `${API}tracks/${id}/stream?app_name=${APP}`;
};
export function audiusTrack(value: unknown): Track | null {
  const data = object(value),
    id = text(data.id, 16),
    title = text(data.title, 300),
    artist = text(object(data.user).name, 200),
    page = audiusUrl('https://audius.co' + text(data.permalink, 500)),
    duration = Number(data.duration);
  if (
    !ID.test(id) ||
    !title ||
    !artist ||
    !page ||
    !(duration > 0 && duration <= 86400) ||
    data.is_delete === true ||
    data.is_unlisted === true ||
    data.is_streamable === false ||
    data.is_available === false ||
    object(data.access).stream !== true
  )
    return null;
  const image = text(object(data.artwork)['480x480'], 1000),
    genres = metadataGenres(undefined, [text(data.genre, 80)].filter(Boolean)),
    ai =
      data.is_ai_generated === true ||
      data.is_ai_labeled === true ||
      metadataAiGenerated(title, artist, text(data.description, 2000)) === true;
  return {
    id,
    entryId: randomUUID(),
    title,
    artist,
    image: image.startsWith('https://') ? image : '',
    duration,
    live: false,
    embeddable: false,
    source: 'audius',
    url: page.href,
    ...(genres?.length ? { genres } : {}),
    ...(ai ? { aiGenerated: true } : {}),
  };
}

export class Audius {
  private readonly request: typeof fetch;
  constructor(request: typeof fetch = (...args) => fetch(...args)) {
    this.request = request;
  }
  private async read(path: string, query: Record<string, string>, signal?: AbortSignal) {
    const url = new URL(path, API);
    url.search = new URLSearchParams({ ...query, app_name: APP }).toString();
    const deadline = AbortSignal.timeout(8000);
    let response: Response;
    try {
      response = await this.request(url, {
        signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      });
    } catch {
      signal?.throwIfAborted();
      throw new UserError('Audius is unavailable. Try again later.', 502);
    }
    if (response.status === 404) throw new UserError('This Audius page does not exist.');
    if (!response.ok)
      throw new UserError(
        response.status === 429
          ? 'Audius is busy. Try again shortly.'
          : 'Audius is unavailable. Try again later.',
        response.status === 429 ? 429 : 502,
      );
    return object(await response.json().catch(() => null)).data;
  }
  private tracks(value: unknown) {
    return (Array.isArray(value) ? value : []).flatMap((item) => audiusTrack(item) ?? []);
  }
  async search(query: string, count: number, signal?: AbortSignal): Promise<Track[]> {
    const found = await this.read(
      'tracks/search',
      { query: query.slice(0, 200), limit: String(Math.min(20, count * 2)) },
      signal,
    );
    return this.tracks(found).slice(0, count);
  }
  /** What people on Audius play most this week, in one of its own genres or in all. */
  async trending(genre: string, count: number): Promise<Track[]> {
    const found = await this.read('tracks/trending', {
      time: 'week',
      ...(genre ? { genre } : {}),
    });
    return this.tracks(found).slice(0, count);
  }
  async resolve(link: string, limit: number): Promise<Track[]> {
    const page = audiusUrl(link);
    if (!page) throw new UserError('Use a valid Audius link.');
    const found = await this.read('resolve', { url: `https://audius.co${page.pathname}` });
    const list = Array.isArray(found) ? object(found[0]) : null;
    if (!list) {
      const track = audiusTrack(found);
      if (!track) throw new UserError('This Audius track is unavailable.');
      return [track];
    }
    const id = text(list.id, 16);
    if (!ID.test(id) || (!('playlist_name' in list) && !('track_count' in list)))
      throw new UserError('Use a link to a song, album or playlist on Audius.');
    const tracks = this.tracks(await this.read(`playlists/${id}/tracks`, {})).slice(0, limit);
    if (!tracks.length) throw new UserError('This Audius list has no available songs.');
    return tracks;
  }
}
