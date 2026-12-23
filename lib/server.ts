import {readLiveState,liveRoom} from "./live-room.ts";
import type {YouTubeResponses} from "@/services/core/src/external-types";
import { metadataGenres, metadataMusic } from "../services/core/src/radio.ts";
import { metadataAiGenerated } from "../services/core/src/music-content.ts";
import { rankMusicSearch, MUSIC_SEARCH_CACHE_MS, EMPTY_MUSIC_SEARCH_CACHE_MS, MANUAL_MUSIC_SEARCH_CACHE_PREFIX } from "../services/core/src/music-search.ts";
import { ProviderWork, MUSIC_REQUEST_DEADLINE_MS } from "../services/core/src/provider-work.ts";
import { visitorIdentity } from "./visitor-identity.ts";
import { visitorSQL } from "./room-visitors.ts";
import { env as cloudEnv } from "cloudflare:workers";
import type { Video, RoomState, Room, MusicSearchResponse } from "./types";
import { hasPasswordSession } from "./admin-session";
import { coreUrl, coreRequest, corePresence } from "./core-server";
import { recordPlay } from "./party";
import {
  changeRoom,
  needsRecommendation,
  finished,
  prefetchDue,
  publicPlayback,
  prepareRoomCommand,
  recordRoomCommand,
  roomCommandReceipt,
  guestActions,
  revisionFree,
  roomPlaybackPosition,
} from "../services/core/src/room-state.ts";
import {
  roomRecommendation,
  playableRoomQueue,
} from "../services/core/src/room-radio.ts";
import { ROOM_ANSWER_MS } from "../services/core/src/protocol.ts";
import { CORE_OFFLINE, CORE_PRESENCE_CAPABILITY, BRIDGE_RECONCILIATION_REQUIRED, validBridgeCheckpoint } from "../services/core/src/bridge-checkpoint.ts";
type Env = Cloudflare.Env & {
  YOUTUBE_API_KEY?: string;
  ADMIN_BRIDGE_KEY?: string;
};
const env = () => cloudEnv as Env;
export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
  ) {
    super(message);
  }
}
export function fail(status: number, message: string): never {
  throw new ApiError(status, message);
}
export const db = () =>
  env().DB ?? fail(503, "Romtjenesten er ikke klar ennå.");
export const hash = async (text: string) =>
  Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)),
    ),
  )
    .map((x) => x.toString(16).padStart(2, "0"))
    .join("");
const secret = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(32)))
    .map((x) => x.toString(16).padStart(2, "0"))
    .join("");
const bearer = (request: Request) =>
  (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
export const isAdmin = async (request?: Request) => {
  const provided = request ? bearer(request) : "";
  if (
    provided &&
    env().ADMIN_BRIDGE_KEY &&
    (await hash(provided)) === (await hash(env().ADMIN_BRIDGE_KEY!))
  )
    return true;
  if (request && (await hasPasswordSession(request))) return true;
  return false;
};
export async function limit(
  request: Request,
  scope: string,
  maximum: number,
  milliseconds: number,
  global = false,
) {
  const identity = global
    ? "global"
    : await hash(
        request.headers.get("cf-connecting-ip") ??
          request.headers.get("x-real-ip") ??
          "shared",
      );
  const now = Date.now();
  const key = `${scope}:${identity}`;
  const result = await db()
    .prepare(
      "INSERT INTO limits(key,count,until) VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET count=CASE WHEN until<? THEN 1 ELSE count+1 END, until=CASE WHEN until<? THEN ? ELSE until END WHERE until<? OR count<? RETURNING count",
    )
    .bind(key, now + milliseconds, now, now, now + milliseconds, now, maximum)
    .first();
  if (!result)
    fail(
      429,
      "Ta en liten pause og prøv igjen. Grensen beskytter søket og rommene mot misbruk.",
    );
}
export async function body(request: Request, maximum = 16000) {
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin) {
    // Drain rejected bodies within the existing cap so the request finishes cleanly.
    const reader = request.body?.getReader();
    if (reader) {
      let size = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > maximum) {
            await reader.cancel();
            break;
          }
        }
      } finally {
        reader.releaseLock();
      }
    }
    fail(403, "Forespørselen kommer fra en annen nettside.");
  }
  if (
    !(request.headers.get("content-type") ?? "").startsWith("application/json")
  )
    fail(415, "Bruk JSON.");
  if (Number(request.headers.get("content-length") ?? 0) > maximum)
    fail(413, "Forespørselen er for stor.");
  const reader = request.body?.getReader();
  let size = 0;
  const parts: Uint8Array[] = [];
  if (reader) {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maximum) {
        await reader.cancel();
        fail(413, "Forespørselen er for stor.");
      }
      parts.push(value);
    }
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.byteLength;
  }
  const input = new TextDecoder().decode(bytes);
  let result;
  try {
    result = JSON.parse(input);
  } catch {
    fail(400, "Ugyldig forespørsel.");
  }
  if (!result || typeof result !== "object" || Array.isArray(result))
    fail(400, "Ugyldig forespørsel.");
  return result as Record<string, unknown>;
}
export async function api(operation: () => Promise<unknown>) {
  try {
    return Response.json(await operation(), {
      headers: {
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    const remote = error as Error & { status?: number; code?: string };
    const status =
      error instanceof ApiError
        ? error.status
        : Number.isInteger(remote?.status) &&
            remote.status! >= 400 &&
            remote.status! <= 599
          ? remote.status!
          : 500;
    return Response.json(
      {
        ...((status === 409 && remote.code === BRIDGE_RECONCILIATION_REQUIRED) ||
        (status === 503 && remote.code === CORE_OFFLINE) ? {code: remote.code} : {}),
        error:
          status !== 500 && error instanceof Error
            ? error.message
            : "Noe gikk galt. Prøv igjen.",
      },
      {
        status,
        headers: {
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        },
      },
    );
  }
}
export function videoId(input: string) {
  if (/^[\w-]{11}$/.test(input)) return input;
  let url;
  try {
    url = new URL(input.trim());
  } catch {
    return fail(400, "Bruk en YouTube-lenke til en video.");
  }
  if (
    !["https:", "http:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    ![
      "youtube.com",
      "www.youtube.com",
      "m.youtube.com",
      "music.youtube.com",
      "youtu.be",
    ].includes(url.hostname)
  )
    fail(400, "Bruk en YouTube-lenke.");
  const parts = url.pathname.split("/").filter(Boolean);
  const id =
    url.hostname === "youtu.be" && parts.length === 1
      ? parts[0]
      : url.pathname === "/watch"
        ? url.searchParams.get("v")
        : parts.length === 2 && ["live", "shorts", "embed"].includes(parts[0])
          ? parts[1]
          : null;
  if (!id || !/^[\w-]{11}$/.test(id)) fail(400, "Lenken må peke til en video.");
  return id;
}
const inFlight = new Map<string, ProviderWork<unknown>>();
async function cached<T>(key: string, provider: (signal: AbortSignal) => Promise<T>, lifetime: (result: T) => number | null = () => 3600000, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  let pending = inFlight.get(key);
  if (!pending) {
    if (inFlight.size >= 64) fail(503, "Musikksøket er opptatt. Prøv igjen om litt.");
    const shared = new ProviderWork<unknown>(MUSIC_REQUEST_DEADLINE_MS, () => {
      if (inFlight.get(key) === shared) inFlight.delete(key);
    });
    inFlight.set(key, shared); pending = shared;
    shared.run(async signal => {
      const row = await db()
        .prepare("SELECT data FROM cached WHERE key=? AND expires_at>?")
        .bind(key, Date.now())
        .first<{ data: string }>();
      signal.throwIfAborted();
      if (row) {
        try { return JSON.parse(row.data); }
        catch { /* refresh invalid cache */ }
      }
      const result = await provider(signal);
      signal.throwIfAborted();
      const ttl = lifetime(result);
      if (ttl !== null) await db()
        .prepare(
          "INSERT INTO cached(key,data,expires_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET data=excluded.data, expires_at=excluded.expires_at",
        )
        .bind(key, JSON.stringify(result), Date.now() + ttl)
        .run();
      signal.throwIfAborted();
      return result;
    });
  }
  return structuredClone(await pending.wait(signal)) as T;
}
async function youtube<K extends keyof YouTubeResponses>(path: K, params: Record<string, string>, signal: AbortSignal) {
  signal.throwIfAborted();
  const key = env().YOUTUBE_API_KEY;
  if (!key) fail(503, "Musikksøket er ikke konfigurert ennå.");
  const url = new URL(`https://www.googleapis.com/youtube/v3/${path}`);
  for (const [k, v] of Object.entries({ ...params, key }))
    url.searchParams.set(k, v);
  const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]) });
  signal.throwIfAborted();
  if (!response.ok)
    fail(
      response.status === 403 ? 429 : 502,
      "YouTube-søket er midlertidig utilgjengelig. Prøv igjen senere.",
    );
  const result = await response.json() as YouTubeResponses[K];
  signal.throwIfAborted();
  return result;
}
function duration(input: string) {
  const m = input?.match(/^P(?:(\d+)D)?T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
  return m
    ? Number(m[1] ?? 0) * 86400 +
        Number(m[2] ?? 0) * 3600 +
        Number(m[3] ?? 0) * 60 +
        Number(m[4] ?? 0)
    : 0;
}
function decode(input: string) {
  return input
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}
export async function videos(
  request: Request,
  ids: string[],
  signal: AbortSignal = request.signal,
): Promise<Video[]> {
  if (!ids.length) return [];
  return cached(`videos:v5:${ids.join(",")}`, async signal => {
    if (coreUrl()) {
      try {
        return (
          await coreRequest<{ videos: Video[] }>(
            "/v1/catalog?ids=" + ids.join(","),
            "GET", undefined, {}, signal,
          )
        ).videos;
      } catch {
        signal.throwIfAborted();
        /* retain the direct metadata API */
      }
    }
    await limit(request, "video-budget", 1200, 86400000, true);
    const data = await youtube("videos", {
      id: ids.join(","),
      part: "snippet,contentDetails,status",
    }, signal);
    return data.items.map((v) => ({
      id: v.id,
      genres: metadataGenres(v.snippet.description, v.snippet.tags),
      music: metadataMusic(v.snippet.categoryId),
      aiGenerated: metadataAiGenerated(v.snippet.title, v.snippet.channelTitle, v.snippet.description, v.snippet.tags, v.status.containsSyntheticMedia),
      title: decode(v.snippet.title),
      artist: decode(v.snippet.channelTitle),
      image: `https://i.ytimg.com/vi/${v.id}/hqdefault.jpg`,
      duration: duration(v.contentDetails.duration),
      live: v.snippet.liveBroadcastContent === "live",
      embeddable: v.status.embeddable !== false,
    }));
  }, undefined, signal);
}
export async function search(request: Request, query: string) {
  return searchVideos(request, query, false);
}
/** Only room handlers can select the internal radio mode; public search has a fixed budget. */
async function searchVideos(request: Request, query: string, radio: boolean) {
  const job = new ProviderWork<MusicSearchResponse>(MUSIC_REQUEST_DEADLINE_MS, () => {});
  job.run(signal => searchWithinDeadline(request, query, radio, signal));
  return job.wait(request.signal);
}
async function searchWithinDeadline(request: Request, query: string, radio: boolean, signal: AbortSignal): Promise<MusicSearchResponse> {
  query = query.trim();
  if (query.length < 2 || query.length > 120)
    fail(400, "Skriv mellom 2 og 120 tegn.");
  await limit(request, radio ? "radio-visitor" : "search-visitor", radio ? 120 : 20, 600000);
  signal.throwIfAborted();
  if (/^https?:\/\//.test(query))
    return { videos: await videos(request, [videoId(query)], signal), complete: true };
  const count = radio ? 20 : 30;
  const cachePrefix = radio ? "search:v7:radio:" : MANUAL_MUSIC_SEARCH_CACHE_PREFIX + "user:";
  return cached<MusicSearchResponse>(cachePrefix + query.toLowerCase(), async signal => {
    if (coreUrl()) {
      try {
        const response = await coreRequest<{ videos: Video[]; complete?: boolean }>(
            "/v1/catalog?q=" + encodeURIComponent(query) + (radio ? "&mode=radio" : ""),
            "GET", undefined, {}, signal,
          );
        const result = response.videos.slice(0, count);
        return { videos: radio ? result : rankMusicSearch(query, result), complete: response.complete !== false };
      } catch {
        signal.throwIfAborted();
        /* retain the direct metadata API */
      }
    }
    await limit(request, "search-budget", 40, 86400000, true);
    const data = await youtube("search", {
      part: "snippet",
      q: query,
      type: "video",
      maxResults: String(count),
      videoEmbeddable: "true",
      safeSearch: "moderate",
      ...(radio ? { videoCategoryId: "10" } : {}),
    }, signal);
    const result = await videos(
      request,
      [...new Set(data.items.map((v) => v.id.videoId).filter(id => /^[\w-]{11}$/.test(id)))].slice(0, count),
      signal,
    );
    return { videos: radio ? result : rankMusicSearch(query, result), complete: true };
  }, result => result.complete ? result.videos.length ? MUSIC_SEARCH_CACHE_MS : EMPTY_MUSIC_SEARCH_CACHE_MS : null, signal);
}
type Row = {
  is_public?: number;
  guild_id?: string;
  code: string;
  name: string;
  owner_hash: string;
  state: string;
  version: number;
  updated_at: number;
  expires_at: number;
};
export async function row(code: string) {
  if (!/^[A-Z0-9]{8}$/.test(code)) fail(404, "Rommet finnes ikke.");
  const value = await db()
    .prepare("SELECT * FROM rooms WHERE code=? AND expires_at>?")
    .bind(code, Date.now())
    .first<Row>();
  if (!value)
    fail(404, "Rommet er avsluttet eller har gått ut. Lag et nytt rom.");
  return value;
}
/** One visitor in one room, for Core's votes and counts. Core never gets the visitor itself. */
const participant = async (code: string, actor: string | null) =>
  actor && /^[a-f0-9-]{32,40}$/.test(actor) ? await hash(code + ":" + actor) : "";
export async function publicRoom(
  request: Request,
  value: Row,
  heartbeat = true,
  allowRadioPrefetch = true,
  coreChecked = false,
): Promise<Room> {
  const state = JSON.parse(value.state) as RoomState;
  const actor = visitorIdentity(request.headers);
  const discord = Boolean(value.guild_id) || value.code === "DISCORD1";
  // Unchanged room snapshots do not need a write on every bridge heartbeat.
  // Read liveness from the same guild's heartbeat, retaining legacy room-only
  // snapshots when no bot_state record has been published yet.
  const bridgeHeartbeat = discord
    ? await db().prepare("SELECT state,updated_at FROM bot_state WHERE key=?")
      .bind(value.guild_id ? `discord:${value.guild_id}` : "discord")
      .first<{ state: string; updated_at: number }>()
    : null;
  const transient = bridgeHeartbeat ? JSON.parse(bridgeHeartbeat.state) as Record<string, unknown> : null;
  const authority = transient?.presenceCapability === CORE_PRESENCE_CAPABILITY || (state as RoomState & {presenceCapability?:string}).presenceCapability === CORE_PRESENCE_CAPABILITY;
  if (discord && !coreChecked && coreUrl()) {
    try {
      const live = readLiveState(await corePresence(value.guild_id ?? undefined, value.code, request.signal));
      if (live) return liveRoom(live);
    } catch { /* negotiated checkpoints become offline immediately */ }
  }
  const now = Date.now();
  const heartbeatAt = bridgeHeartbeat?.updated_at ?? value.updated_at;
  let positionAt = value.updated_at;
  if (discord && bridgeHeartbeat && !authority) {
    // New publishers checkpoint explicit intent separately. Use only this room's
    // canonical, sanitized heartbeat for its advancing clock, never another guild
    // or a legacy alias. The durable room remains the restart checkpoint.
    const transient = JSON.parse(bridgeHeartbeat.state) as Record<string, unknown>;
    if (validBridgeCheckpoint(transient) &&
      (value.guild_id
        ? transient.guildId === value.guild_id && transient.roomCode === value.code
        : !transient.guildId && value.code === "DISCORD1")) {
      const playback = transient as unknown as {
        current: Video | null; queue: Video[]; playing: boolean;
        buffering?: boolean; position: number; playbackKey?: string;
      };
      Object.assign(state, {
        current: playback.current?.concert === true ? playback.current : null,
        queue: Array.isArray(playback.queue) ? playback.queue.filter(video => video.concert === true) : [],
        playing: playback.current?.concert === true && playback.playing,
        buffering: playback.buffering,
        position: playback.current?.concert === true ? playback.position : 0,
        playbackKey: playback.playbackKey,
      });
      positionAt = heartbeatAt;
    }
  }
  const discordOnline = discord && !authority && now - heartbeatAt < 15000;
  if (discord && !discordOnline) state.playing = false;
  const visibleState = publicPlayback(state);
  const actorHash = await hash(bearer(request));
  const owner = actorHash === value.owner_hash;
  const host = owner || (state.cohostHashes ?? []).includes(actorHash);
  const countViewers = async () => {
    if (heartbeat && actor && /^[a-f0-9-]{32,40}$/.test(actor))
      await db()
        .prepare(
          visitorSQL.heartbeat,
        )
        .bind(`${value.code}:${actor}`, value.code, now + 45000, now + 30000)
        .run();
    return db()
      .prepare(visitorSQL.count)
      .bind(value.code, now)
      .first<{ n: number }>();
  };
  if (!discord && coreUrl()) {
    const participantHash = heartbeat ? await participant(value.code, actor) : "";
    const [data, viewers] = await Promise.all([
      coreRequest<{ room: Room }>("/v1/rooms", "POST", {
        operation: "import",
        ...value,
        owner_hash: state.engineOwnerHash ?? value.owner_hash,
        // The admin list looks at every room without being in any of them.
        watching: heartbeat,
        participantHash,
      // Shorter than the lease of a playing video, so that the browser hears why before it stops.
      }, {}, AbortSignal.timeout(ROOM_ANSWER_MS)).catch((error: Error & { code?: string }) => {
        if (error.code === CORE_OFFLINE)
          throw new ApiError(503, "The room service is not responding. Trying again…", CORE_OFFLINE);
        return fail(503, "Rommet venter på sanntidstjenesten. Prøv igjen.");
      }),
      countViewers(),
    ]);
    return {
      ...data.room,
      isPublic: value.is_public === 1,
      viewers: viewers?.n ?? 0,
      isHost: host,
      isOwner: owner,
    };
  }
  const viewers = await countViewers();
  if (!discord && (finished(state, value.updated_at, now) || (allowRadioPrefetch && prefetchDue(state, value.updated_at, now)))) {
    const action = finished(state, value.updated_at, now) ? "next" : "radio-prefetch";
    let recommended: Video | null = null;
    try {
      recommended = await roomRecommendation(
        state,
        async (query) => (await searchVideos(request, query, true)).videos,
      );
    } catch {
      /* end cleanly when radio is unavailable */
    }
    const next = changeRoom(
      state,
      { action, now: Date.now() },
      true,
      roomPlaybackPosition(state, value.updated_at, Date.now()),
      recommended,
    );
    const saved = next;
    await db()
      .prepare(
        "UPDATE rooms SET state=?,version=version+1,updated_at=? WHERE code=? AND version=?",
      )
      .bind(JSON.stringify(saved), Date.now(), value.code, value.version)
      .run();
    return publicRoom(request, await row(value.code), false);
  }
  const position = discord
    ? state.position + (state.playing && !state.buffering ? Math.min(12000, Math.max(0, now - positionAt)) / 1000 : 0)
    : roomPlaybackPosition(state, value.updated_at, now);
  return {
    code: value.code,
    name: value.name,
    ...visibleState,
    ...roomCommandReceipt(state, value.version),
    radio: state.radio !== false,
    isPublic: value.is_public === 1,
    position:
      state.current && !state.current.live
        ? Math.min(state.current.duration, position)
        : position,
    version: value.version,
    serverTime: now,
    viewers: viewers?.n ?? 0,
    isHost: !discord && host,
    isOwner: !discord && owner,
    expiresAt: value.expires_at,
    ...(discord
      ? {
          mode: "discord" as const,
          guildId: value.guild_id,
          discordOnline,
          buffering:state.buffering,
          syncValidForMs: discordOnline ? Math.max(0, 12000 - (now - heartbeatAt)) : 0,
        }
      : {}),
  };
}
export async function createRoom(
  request: Request,
  name: string,
  isPublic = false,
) {
  await limit(request, "create-room", 5, 3600000);
  await limit(request, "room-budget", 100, 86400000, true);
  name = String(name ?? "").trim();
  if (!name || name.length > 48)
    fail(400, "Gi rommet et navn med 1 til 48 tegn.");
  const code = Array.from(crypto.getRandomValues(new Uint8Array(8)))
    .map((v) => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[v % 32])
    .join("");
  const token = secret();
  const now = Date.now();
  await db().batch([
    db().prepare(visitorSQL.expire).bind(now),
    db().prepare("DELETE FROM rooms WHERE expires_at<?").bind(now),
    db().prepare("DELETE FROM cached WHERE expires_at<?").bind(now),
    db().prepare("DELETE FROM limits WHERE until<?").bind(now),
  ]);
  await db()
    .prepare(
      "INSERT INTO rooms(code,name,owner_hash,state,version,updated_at,expires_at,is_public) VALUES(?,?,?,?,1,?,?,?)",
    )
    .bind(
      code,
      name,
      await hash(token),
      JSON.stringify({ current: null, queue: [], playing: false, position: 0, voteOrder: true }),
      now,
      now + 172800000,
      isPublic ? 1 : 0,
    )
    .run();
  return { room: await publicRoom(request, await row(code)), token };
}
/** Explicitly listed user rooms only. No tokens, queue, guild or visitor identities. */
export async function openRooms(request: Request) {
  await limit(request, "room-directory", 60, 60000);
  const now = Date.now();
  const result = await db()
    .prepare(
      visitorSQL.directory,
    )
    .bind(now, now)
    .all<{ code: string; name: string; expires_at: number; viewers: number }>();
  return {
    rooms: result.results.map((r) => ({
      code: r.code,
      name: r.name,
      viewers: r.viewers,
      expiresAt: r.expires_at,
    })),
  };
}
/** Authorize at the website boundary; client-supplied hashes and metadata are never forwarded. */
export async function mutate(
  request: Request,
  code: string,
  input: Record<string, unknown>,
) {
  let [value] = await Promise.all([row(code), limit(request, "room-actions", 60, 60000)]);
  if (code === "DISCORD1" || value.guild_id)
    fail(403, "Discord-rommet styres fra boten eller adminpanelet.");
  let state = JSON.parse(value.state) as RoomState;
  const actorHash = await hash(bearer(request)),
    owner = actorHash === value.owner_hash;
  let host = owner || (state.cohostHashes ?? []).includes(actorHash);
  const action = String(input.action);
  const engineOwner = state.engineOwnerHash ?? value.owner_hash;
  const actor = visitorIdentity(request.headers);
  const participantHash = await participant(code, actor);
  if (
    ["invite", "transfer-invite", "revoke-hosts", "claim-host"].includes(action)
  ) {
    if (action !== "claim-host" && !owner)
      fail(403, "Bare eieren kan dele eller overføre vertsrollen.");
    let token: string | undefined,
      newOwner = value.owner_hash;
    state.engineOwnerHash = engineOwner;
    if (action === "invite") {
      token = secret();
      state.inviteHashes = [
        ...(state.inviteHashes ?? []),
        await hash(token),
      ].slice(-10);
    }
    if (action === "transfer-invite") {
      token = secret();
      state.transferHash = await hash(token);
    }
    if (action === "revoke-hosts") {
      state.cohostHashes = [];
      state.inviteHashes = [];
      delete state.transferHash;
    }
    if (action === "claim-host") {
      const invitation = await hash(String(input.token ?? ""));
      if (
        state.transferHash !== invitation &&
        !(state.inviteHashes ?? []).includes(invitation)
      )
        fail(403, "Invitasjonen er brukt eller ugyldig. Be verten om en ny.");
      token = secret();
      const credential = await hash(token);
      if (state.transferHash === invitation) {
        newOwner = credential;
        state.cohostHashes = [];
        state.inviteHashes = [];
        delete state.transferHash;
      } else {
        state.inviteHashes = (state.inviteHashes ?? []).filter(
          (v) => v !== invitation,
        );
        state.cohostHashes = [...(state.cohostHashes ?? []), credential].slice(
          -10,
        );
      }
    }
    const updated = await db()
      .prepare(
        "UPDATE rooms SET state=?,owner_hash=?,version=version+1 WHERE code=? AND version=?",
      )
      .bind(JSON.stringify(state), newOwner, code, value.version)
      .run();
    if (!updated.meta.changes) fail(409, "Rommet er endret. Prøv igjen.");
    return { token, room: await publicRoom(request, await row(code)) };
  }
  if (action === "visibility") {
    if (!owner) fail(403, "Bare eieren kan endre synligheten.");
    if (typeof input.isPublic !== "boolean")
      fail(400, "Velg offentlig eller privat rom.");
    await db()
      .prepare("UPDATE rooms SET is_public=? WHERE code=?")
      .bind(input.isPublic ? 1 : 0, code)
      .run();
    return { room: await publicRoom(request, await row(code), true, false) };
  }
  if (!host && !guestActions.has(action))
    fail(403, "Bare verten eller medverten kan styre avspillingen.");
  const live = coreUrl() !== null;
  const importRoom = async () =>
    (
      await coreRequest<{ room: Room }>("/v1/rooms", "POST", {
        operation: "import",
        ...value,
        owner_hash: engineOwner,
      })
    ).room;
  if (action === "played") {
    const current = live ? await importRoom() : state;
    if (
      !host ||
      !current.playing ||
      !current.current ||
      input.videoId !== current.current.id
    )
      fail(403, "Spillehendelsen samsvarer ikke med rommet.");
    await recordPlay(
      current.playbackKey ?? `room:${code}:${value.version}`,
      current.current,
      "web",
      Date.now(),
    );
    return { ok: true };
  }
  // Core compares the revision itself. Asking it first would double the wait for every press.
  const current = () => input.version === value.version || revisionFree.has(action);
  if (!live && input.commandId === undefined && !current())
    fail(409, "Rommet er endret. Prøv igjen med den nye køen.");
  let video: Video | undefined;
  if (action === "add" || action === "play-video") {
    if (typeof input.videoId !== "string" || !/^[\w-]{11}$/.test(input.videoId))
      fail(400, "Velg en YouTube-video.");
    video = (await videos(request, [input.videoId]))[0];
    if (!video) fail(404, "Videoen er ikke tilgjengelig.");
  }
  const command = {
    commandId: input.commandId,
    syncEpoch: input.syncEpoch,
    action,
    version: input.version,
    videoId: input.videoId,
    position: input.position,
    index: input.index,
    to: input.to,
    enabled: input.enabled,
    unplayable: input.unplayable === true,
    displayName: String(input.displayName ?? "Gjest")
      .trim()
      .slice(0, 32),
    video,
    participantHash,
    actorHash: host ? engineOwner : participantHash,
  };
  if (live) {
    const send = () =>
      coreRequest<{ room: Room }>("/v1/rooms", "POST", {
        ...command,
        operation: "mutate",
        code,
      });
    const result = await send().catch(async (error: Error & { status?: number }) => {
      // Only a room that Core has never seen has to be handed over first.
      if (error.status !== 404) throw error;
      await importRoom();
      return send();
    });
    return {
      room: {
        ...result.room,
        isHost: host,
        isOwner: owner,
        isPublic: value.is_public === 1,
      },
    };
  }
  const receipt = prepareRoomCommand(state, command, value.version);
  if (receipt?.duplicate) return { room: await publicRoom(request, value, true, false) };
  if (!current())
    fail(409, "Rommet er endret. Prøv igjen med den nye køen.");
  let recommended: Video | null = null;
  if (needsRecommendation(state, command))
    recommended = await roomRecommendation(
      { ...state, ...(command.action === "radio" ? { radio: command.enabled === true } : {}) },
      async (query) => (await searchVideos(request, query, true)).videos,
    );
  const skipping = action === "next" || (action === "skip-vote" && needsRecommendation(state, command));
  let emptyEarlyNext: boolean;
  for (let attempt = 1; ; attempt++) {
    const now = Date.now(),
      position = roomPlaybackPosition(state, value.updated_at, now);
    emptyEarlyNext = Boolean(skipping && state.current && state.radio !== false &&
      !playableRoomQueue(state).length && !recommended && !finished(state, value.updated_at, now));
    // Match Core: save the normal prefetch cooldown before rejecting an empty
    // early skip. The same revision guard protects a newer pause or radio change.
    const next = changeRoom(state, {
      ...command, action: emptyEarlyNext ? "radio-prefetch" : action, now,
    }, host || emptyEarlyNext, position, recommended);
    recordRoomCommand(next, receipt);
    const result = await db()
      .prepare(
        "UPDATE rooms SET state=?,version=version+1,updated_at=? WHERE code=? AND version=?",
      )
      .bind(JSON.stringify(next), now, code, value.version)
      .run();
    if (result.meta.changes) break;
    if (!revisionFree.has(action) || attempt === 3)
      fail(409, "En annen endring kom først. Prøv igjen.");
    // Somebody else was first. The same song is checked against the room, and the access, as they are now.
    value = await row(code);
    state = JSON.parse(value.state) as RoomState;
    host = actorHash === value.owner_hash || (state.cohostHashes ?? []).includes(actorHash);
  }
  if (emptyEarlyNext)
    fail(422, "Radioen fann ikkje neste låt. Prøv igjen eller legg til ei låt.");
  if (needsRecommendation(state, command) && action === "radio" && command.enabled === true && !recommended)
    fail(422, "Radioen fann ingen passande låtar. Prøv radio igjen eller legg til ei låt.");
  return { room: await publicRoom(request, await row(code), true, false) };
}
export async function adminRooms(request: Request) {
  if (!(await isAdmin(request)))
    fail(403, "Denne siden er bare for administratoren.");
  const all = await db()
    .prepare(
      "SELECT * FROM rooms WHERE expires_at>? ORDER BY updated_at DESC LIMIT 100",
    )
    .bind(Date.now())
    .all<Row>();
  return {
    rooms: await Promise.all(
      all.results.map((r) => publicRoom(request, r, false)),
    ),
  };
}
export async function closeRoom(request: Request, code: string) {
  if (!(await isAdmin(request)))
    fail(403, "Bare administratoren kan avslutte rom.");
  if (code === "DISCORD1" || (await row(code)).guild_id)
    fail(400, "Discord-rommet følger boten og kan ikke avsluttes her.");
  if (coreUrl()) {
    await coreRequest("/v1/rooms", "POST", {
      operation: "import",
      ...(await row(code)),
    });
    await coreRequest("/v1/rooms", "POST", { operation: "close", code });
  }
  await db().batch([
    db().prepare("DELETE FROM rooms WHERE code=?").bind(code),
    db().prepare(visitorSQL.removeRoom).bind(code),
  ]);
  return { ok: true };
}
