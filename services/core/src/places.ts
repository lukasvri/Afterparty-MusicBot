import type { Store } from './store.ts';
import type { Track } from './types.ts';

const LONG_SECONDS = 20 * 60,
  EDGE_SECONDS = 3 * 60,
  KEPT = 10,
  KEPT_MS = 60 * 86400000;
export type Place = { id: string; artist: string; title: string; position: number; at: number };

/** Where long recordings were left, so a set can go on another evening. */
export class Places {
  private store: Store;
  constructor(store: Store) {
    this.store = store;
  }
  list(now = Date.now()) {
    return this.store.get<Place[]>('places', []).filter((place) => now - place.at < KEPT_MS);
  }
  /** Close to the start nothing is worth keeping. Close to the end the recording was finished. */
  leave(track: Track, position: number, now = Date.now()) {
    if (track.source !== 'youtube' || track.live || track.radio || track.duration < LONG_SECONDS)
      return;
    if (!Number.isFinite(position) || position < EDGE_SECONDS) return;
    const others = this.list(now).filter((place) => place.id !== track.id),
      { id, artist, title } = track;
    const places =
      position > track.duration - EDGE_SECONDS
        ? others
        : [{ id, artist, title, position: Math.floor(position), at: now }, ...others];
    this.store.trySave(() => this.store.set('places', places.slice(0, KEPT)));
  }
}

/** The start in a YouTube link, such as t=90, t=34m10s or start=90. Zero without one. */
export function startTime(link: string) {
  let value: string | null;
  try {
    const url = new URL(link);
    value = url.searchParams.get('t') ?? url.searchParams.get('start');
  } catch {
    return 0;
  }
  const [, hours, minutes, seconds] =
    /^(?:(\d{1,3})h)?(?:(\d{1,4})m)?(?:(\d{1,6})s?)?$/.exec(value ?? '') ?? [];
  return Number(hours ?? 0) * 3600 + Number(minutes ?? 0) * 60 + Number(seconds ?? 0);
}
