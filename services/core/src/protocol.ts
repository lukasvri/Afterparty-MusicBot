// Shared by the web client and the local Discord/room service. No runtime secrets.
export const RADIO_CONTENT_VERSION = 1;
export type RadioContentProof = { radioContentChecked?: typeof RADIO_CONTENT_VERSION };
export type RoomVideo = RadioContentProof & {
  id: string;
  title: string;
  artist: string;
  image: string;
  duration: number;
  live: boolean;
  embeddable: boolean;
  genres?: string[];
  music?: boolean;
  /** Explicit provider/upload declaration, not a general provenance detector. */
  aiGenerated?: boolean;
  requestedBy?: string;
  radio?: boolean;
  /** Private room recommendation proof; removed from publicPlayback snapshots. */
  radioRelatedTo?: string;
};
export type RoomCommandReceipt = { id: string; version: number };
export const ROOM_COMMAND_RECEIPT_LIMIT = 32;
export function validRoomCommandId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value)
  );
}
export type RoomTimeline = {
  code: string;
  name: string;
  current: RoomVideo | null;
  queue: RoomVideo[];
  playing: boolean;
  position: number;
  version: number;
  serverTime: number;
  viewers: number;
  isHost: boolean;
  expiresAt: number;
  playbackKey?: string;
  syncSource: 'live';
  syncEpoch: string;
  syncValidForMs: number;
  startsAt?: number;
  radio?: boolean;
  approvalRequired?: boolean;
  voteOrder?: boolean;
  requests?: RoomVideo[];
  history?: RoomVideo[];
  voteCounts?: Record<string, number>;
  skipVotes?: number;
  skipVotesNeeded?: number;
  commandReceipt?: RoomCommandReceipt;
};
/** Browser-room seeks leave the same final second available on every authority. */
export function roomSeekPosition(position: number, duration: number): number {
  return Math.max(0, Math.min(Math.max(0, duration - 1), position));
}
/** Shared start barrier for a newly loaded video, which every device must fetch. */
export const ROOM_START_LEAD_MS = 1500;
/** Time for the news of a start to reach everybody, on top of what their players need. */
const ROOM_NEWS_MS = 350;
const ROOM_SHORTEST_START_MS = 600;
/**
 * How long a new video waits so that everybody hears its first second. Each device tells how
 * late its player starts, and the slowest one decides. Without an answer it is the full time.
 */
export function roomStartLead(leads: readonly (number | null)[]) {
  if (!leads.length || leads.includes(null)) return ROOM_START_LEAD_MS;
  return Math.min(
    ROOM_START_LEAD_MS,
    Math.max(ROOM_SHORTEST_START_MS, Math.max(...(leads as number[])) + ROOM_NEWS_MS),
  );
}
/** A device's own number from the stream address, or null when it has not measured itself. */
export const readRoomLead = (value: string | null) =>
  value !== null && /^\d{1,4}$/.test(value) ? Number(value) : null;
/**
 * More than half of the devices in the room, and at most three. A TV and a phone used as a
 * remote are devices too. Without a count, which no request may supply, it takes three.
 */
export const skipVotesNeeded = (devices?: number) =>
  devices ? Math.min(3, Math.floor(devices / 2) + 1) : 3;
/** Resuming the same, already buffered video only needs the update to reach devices. */
export const ROOM_RESUME_LEAD_MS = 750;
export const ROOM_LEASE_MS = 5000;
/** How long a room plays on by itself while Core is away. Nobody can change it meanwhile. */
export const ROOM_COAST_MS = 120000;
/**
 * How long the website waits for Core before it answers that Core is away. A device first waits
 * two seconds for a frame, and both have to fit in the lease, or the video stops in between.
 */
export const ROOM_ANSWER_MS = 2500;
export const ROOM_QUEUE_LIMIT = 50;
/** Pending guest requests reserve the same room capacity as queued tracks. */
export function roomQueueCapacity(queueLength: number, pendingLength = 0): number {
  if (
    !Number.isSafeInteger(queueLength) ||
    queueLength < 0 ||
    !Number.isSafeInteger(pendingLength) ||
    pendingLength < 0
  )
    return 0;
  return Math.max(0, ROOM_QUEUE_LIMIT - queueLength - pendingLength);
}
// Clients project the timestamped timeline locally between these snapshots.
// Control changes and buffering transitions are still sent immediately.
export const LIVE_SNAPSHOT_INTERVAL_MS = 1000;
export function readRoomTimeline(value: unknown): RoomTimeline | null {
  if (!value || typeof value !== 'object') return null;
  const r = value as RoomTimeline;
  const video = (v: RoomVideo | null) =>
    v === null ||
    Boolean(
      v &&
      /^[\w-]{11}$/.test(v.id) &&
      typeof v.title === 'string' &&
      typeof v.artist === 'string' &&
      typeof v.image === 'string' &&
      Number.isFinite(v.duration) &&
      v.duration >= 0 &&
      (v.music === undefined || typeof v.music === 'boolean') &&
      typeof v.live === 'boolean',
    );
  if (
    !/^[A-Z0-9]{8}$/.test(r.code) ||
    r.code === 'DISCORD1' ||
    typeof r.name !== 'string' ||
    !Number.isInteger(r.version) ||
    r.version < 1 ||
    !Number.isFinite(r.serverTime) ||
    !Number.isFinite(r.position) ||
    r.position < 0 ||
    typeof r.playing !== 'boolean' ||
    (r.radio !== undefined && typeof r.radio !== 'boolean') ||
    !video(r.current) ||
    !Array.isArray(r.queue) ||
    r.queue.length > ROOM_QUEUE_LIMIT ||
    !r.queue.every((v) => v && video(v)) ||
    r.syncSource !== 'live' ||
    typeof r.syncEpoch !== 'string' ||
    !r.syncEpoch ||
    r.syncEpoch.length > 160 ||
    !Number.isFinite(r.syncValidForMs) ||
    r.syncValidForMs < 0 ||
    r.syncValidForMs > ROOM_LEASE_MS ||
    !Number.isFinite(r.expiresAt) ||
    !Number.isInteger(r.viewers) ||
    r.viewers < 0 ||
    typeof r.isHost !== 'boolean' ||
    (r.startsAt !== undefined && !Number.isFinite(r.startsAt)) ||
    (r.skipVotesNeeded !== undefined && !Number.isInteger(r.skipVotesNeeded)) ||
    (r.commandReceipt !== undefined &&
      (!r.commandReceipt ||
        !validRoomCommandId(r.commandReceipt.id) ||
        r.commandReceipt.version !== r.version))
  )
    return null;
  return r;
}
export function elapsedPlayingMs(
  serverTime: number,
  startsAt: number | undefined,
  elapsedMs: number,
) {
  return Math.max(0, serverTime + elapsedMs - Math.max(serverTime, startsAt ?? serverTime));
}
