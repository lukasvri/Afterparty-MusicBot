import type { CatalogSong } from './matching.ts';
import type { RadioContentProof } from './protocol.ts';
export type Track = RadioContentProof & {
  genres?: string[];
  music?: boolean;
  aiGenerated?: boolean;
  id: string;
  title: string;
  artist: string;
  image: string;
  duration: number;
  live: boolean;
  embeddable: boolean;
  source?: 'youtube' | 'soundcloud' | 'audius';
  url?: string;
  requestedBy?: string;
  entryId: string;
  concert?: boolean;
  radio?: boolean;
  radioRelatedTo?: string;
  offset?: number;
  catalog?: CatalogSong;
};
/** Every other source plays from its own address instead of a video ID. */
export const onYouTube = (track: { source?: string | undefined }) =>
  (track.source ?? 'youtube') === 'youtube';
export type PublicTrack = Pick<
  Track,
  | 'genres'
  | 'music'
  | 'aiGenerated'
  | 'id'
  | 'title'
  | 'artist'
  | 'image'
  | 'duration'
  | 'live'
  | 'embeddable'
  | 'source'
  | 'url'
  | 'concert'
>;
export type PublicState = {
  ready: boolean;
  connected: boolean;
  playing: boolean;
  position: number;
  volume: number;
  current: PublicTrack | null;
  queue: PublicTrack[];
  queueRevision: string;
  playbackKey: string | null;
  lastSeen: number;
  online: boolean;
  engine: 'gutta-krutt-core';
  epoch: string;
  sequence: number;
  serverTime: number;
  buffering: boolean;
};
export function publicTrack(t: Track | null): PublicTrack | null {
  return t
    ? {
        id: t.id,
        title: t.title,
        artist: t.artist,
        image: t.image,
        duration: t.duration,
        live: t.live,
        embeddable: t.embeddable,
        genres: t.genres,
        ...(t.music !== undefined ? { music: t.music } : {}),
        ...(t.aiGenerated === true ? { aiGenerated: true } : {}),
        concert: t.concert === true,
        ...(onYouTube(t) ? {} : { source: t.source, url: t.url }),
      }
    : null;
}
export type { Settings } from './settings.ts';
export { defaultSettings } from './settings.ts';
export class UserError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}
/** A definitive answer that no upload fits a song, unlike a provider failure that may pass. */
export class NoMatchError extends UserError {}

export type SavedQueue = { id: string; name: string; createdAt: string; tracks: Track[] };
