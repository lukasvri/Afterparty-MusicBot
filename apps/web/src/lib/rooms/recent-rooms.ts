import type { Room } from '../../../../../lib/types.ts';

/** The rooms this browser was in lately, for a way back. Never leaves the device. */
export type RecentRoom = { code: string; name: string; host: boolean; until: number };
type Storage = { get(key: string): string | null; set(key: string, value: string): boolean };

export const RECENT_ROOMS_KEY = 'afterparty-recent-rooms';
const LIMIT = 5;
const HOUR = 3600000;

export function readRecentRooms(storage: Storage, now = Date.now()): RecentRoom[] {
  let saved: unknown;
  try {
    saved = JSON.parse(storage.get(RECENT_ROOMS_KEY) ?? '[]');
  } catch {
    return [];
  }
  const rooms = new Map<string, RecentRoom>();
  for (const item of Array.isArray(saved) ? saved : []) {
    const { code, name, host, until } = (item ?? {}) as Partial<RecentRoom>;
    if (typeof code !== 'string' || !/^[A-Z0-9]{8}$/.test(code) || rooms.has(code)) continue;
    if (typeof name !== 'string' || typeof until !== 'number' || !(until > now)) continue;
    rooms.set(code, { code, name: name.slice(0, 80), host: host === true, until });
  }
  return [...rooms.values()].slice(0, LIMIT);
}

function save(storage: Storage, rooms: RecentRoom[]) {
  storage.set(RECENT_ROOMS_KEY, JSON.stringify(rooms.slice(0, LIMIT)));
}

export function noteRoom(
  storage: Storage,
  room: Pick<Room, 'code' | 'name' | 'isHost' | 'expiresAt'>,
  now = Date.now(),
) {
  const rooms = readRecentRooms(storage, now);
  const next: RecentRoom = {
    code: room.code,
    name: room.name.slice(0, 80),
    host: room.isHost === true,
    until: room.expiresAt,
  };
  const [first] = rooms;
  // The room is read every few seconds and its end moves each time.
  if (
    first?.code === next.code &&
    first.name === next.name &&
    first.host === next.host &&
    Math.abs(first.until - next.until) < HOUR
  )
    return;
  save(storage, [next, ...rooms.filter(({ code }) => code !== room.code)]);
}

export function forgetRoom(storage: Storage, code: string, now = Date.now()) {
  const rooms = readRecentRooms(storage, now);
  const left = rooms.filter((room) => room.code !== code);
  if (left.length < rooms.length) save(storage, left);
}
