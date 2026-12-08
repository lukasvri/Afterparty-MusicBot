import { randomUUID } from 'node:crypto';
import {
  PreparedGuessCatalog,
  type GuessCatalog,
  type GuessSong,
  type PreparedGuessRecord,
} from './guess-catalog.ts';
import { GUESS_AUDIO_MAX_BYTES, guessWaveSeconds } from './guess-audio-format.ts';
import type { GuessMediaSource } from './guess-media.ts';
import { UserError } from './types.ts';

/** Trusted private inputs only. Approval and evidence are operator attestations, not legal verification. */
export type OperatorGuessInventoryRecord = {
  song: Omit<GuessSong, 'mediaKey'>;
  categoryIds: readonly string[];
  permission: { approved: true; reference: string; expiresAt: number };
  wav: Uint8Array;
};
const unavailable = () => new UserError('The prepared game audio inventory is unavailable.', 503);
const DEFAULT_TTL_MS = 300_000,
  MAX_TTL_MS = 1_800_000;
export type OperatorGuessInventoryOptions = { lifetimeMs?: number };
/** Internal copied audio and availability deadline, with no rights/permission assertion. */
export type TrustedGuessInventoryRecord = Omit<OperatorGuessInventoryRecord, 'permission'>;
export type TrustedGuessInventoryOptions = OperatorGuessInventoryOptions & { expiresAt: number };

function permissionExpires(
  permission: OperatorGuessInventoryRecord['permission'],
  now: number,
): number {
  if (
    !permission ||
    permission.approved !== true ||
    !Number.isSafeInteger(permission.expiresAt) ||
    permission.expiresAt <= now ||
    typeof permission.reference !== 'string' ||
    permission.reference.length > 2048 ||
    /[\p{Cc}\p{Cf}]/u.test(permission.reference) ||
    permission.reference.trim() !== permission.reference
  )
    throw unavailable();
  let reference: URL;
  try {
    reference = new URL(permission.reference);
  } catch {
    throw unavailable();
  }
  if (
    reference.protocol !== 'https:' ||
    !reference.hostname ||
    reference.username ||
    reference.password
  )
    throw unavailable();
  return permission.expiresAt;
}

/**
 * Prepare at most eight already-authorized canonical WAVs without fetching, files or provider activation.
 * The entire snapshot expires at the earliest recording permission or configured lifetime.
 * The default is five minutes; trusted callers may request at most thirty minutes.
 * References remain private and are only checked syntactically. Call dispose to release bytes early.
 */
export function prepareOperatorGuessInventory(
  records: readonly OperatorGuessInventoryRecord[],
  options: OperatorGuessInventoryOptions = {},
): {
  catalog: GuessCatalog;
  media: GuessMediaSource;
  dispose(): void;
} {
  const now = Date.now();
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw unavailable();
  const lifetimeMs = options.lifetimeMs === undefined ? DEFAULT_TTL_MS : options.lifetimeMs;
  if (!Number.isSafeInteger(lifetimeMs) || lifetimeMs < 1 || lifetimeMs > MAX_TTL_MS)
    throw unavailable();
  if (!Array.isArray(records) || records.length > 8) throw unavailable();
  let expiresAt = now + lifetimeMs;
  const prepared = [...records].map((record) => {
    if (!record) throw unavailable();
    expiresAt = Math.min(expiresAt, permissionExpires(record.permission, now));
    return { song: record.song, categoryIds: record.categoryIds, wav: record.wav };
  });
  return prepareTrustedGuessInventory(prepared, { lifetimeMs, expiresAt });
}

/** Internal server-only WAV storage. A configured preset supplies availability, never fabricated permission. */
export function prepareTrustedGuessInventory(
  records: readonly TrustedGuessInventoryRecord[],
  options: TrustedGuessInventoryOptions,
): {
  catalog: GuessCatalog;
  media: GuessMediaSource;
  dispose(): void;
} {
  const now = Date.now();
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw unavailable();
  const lifetimeMs = options.lifetimeMs === undefined ? DEFAULT_TTL_MS : options.lifetimeMs;
  if (
    !Number.isSafeInteger(lifetimeMs) ||
    lifetimeMs < 1 ||
    lifetimeMs > MAX_TTL_MS ||
    !Number.isSafeInteger(options.expiresAt) ||
    options.expiresAt <= now ||
    !Array.isArray(records) ||
    records.length > 8
  )
    throw unavailable();
  const clips = new Map<string, Uint8Array>();
  const expiresAt = Math.min(now + lifetimeMs, options.expiresAt);
  const prepared: PreparedGuessRecord[] = [...records].map((record) => {
    if (
      !record ||
      !(record.wav instanceof Uint8Array) ||
      record.wav.byteLength > GUESS_AUDIO_MAX_BYTES
    )
      throw unavailable();
    // Uint8Array construction copies Buffer inputs too; Buffer.slice() would retain caller-owned memory.
    const bytes = new Uint8Array(record.wav);
    let durationSeconds: number;
    try {
      durationSeconds = guessWaveSeconds(bytes);
    } catch {
      throw unavailable();
    }
    if (durationSeconds < 15) throw unavailable();
    const mediaKey = randomUUID().replaceAll('-', '');
    clips.set(mediaKey, bytes);
    return {
      categoryIds: record.categoryIds,
      song: { ...record.song, mediaKey },
      media: { key: mediaKey, mimeType: 'audio/wav', durationSeconds },
    };
  });
  const stored = new PreparedGuessCatalog(prepared);
  let disposed = false;
  const dispose = () => {
    disposed = true;
    clips.clear();
    clearTimeout(timer);
  };
  const active = () => {
    if (disposed || Date.now() >= expiresAt) {
      dispose();
      throw unavailable();
    }
  };
  const timer = setTimeout(dispose, Math.max(0, expiresAt - Date.now()));
  timer.unref();
  const catalog: GuessCatalog = {
    categories() {
      if (disposed || Date.now() >= expiresAt) {
        dispose();
        return stored
          .categories()
          .map((c) => ({ ...c, available: false, count: 0, durations: [] }));
      }
      return stored.categories();
    },
    select(categoryId, options) {
      active();
      const song = stored.select(categoryId, options);
      active();
      return song;
    },
    media(key) {
      active();
      const descriptor = stored.media(key);
      active();
      return descriptor;
    },
  };
  const media: GuessMediaSource = {
    async read(key, signal) {
      active();
      signal.throwIfAborted();
      const bytes = clips.get(key);
      if (!bytes) throw unavailable();
      const copy = new Uint8Array(bytes);
      // Recheck after yielding so cancellation/disposal/permission expiry cannot return a stale copy.
      await Promise.resolve();
      active();
      signal.throwIfAborted();
      return copy;
    },
  };
  return { catalog, media, dispose };
}
