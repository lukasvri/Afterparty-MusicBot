import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { Engine } from './engine.ts';
import { Commands } from './commands.ts';
import { UserError, publicTrack } from './types.ts';
import { ROOM_CHECK_MS, Rooms } from './rooms.ts';
import { GuessHttp } from './guess-http.ts';
import { PlaylistImports } from './playlist-import.ts';
import { PLAYLIST_REQUEST_BYTES } from './playlist-songs.ts';
import type { GuessCatalog } from './guess-catalog.ts';
import type { GuessMediaSource } from './guess-media.ts';
import type { YearSongs } from './guess-year.ts';
import type { GuessSourceState } from './guess-source-manager.ts';
import { Social } from './social.ts';
import type { LiveReaction } from './social-protocol.ts';
import type { Guilds, GuildSession } from './guilds.ts';
import type { DiscordOAuth } from './oauth.ts';
import { QuizHttp } from './quiz-http.ts';
import { counters } from './counters.ts';
import { LIVE_VISITOR_HEADER, readLiveVisitor } from './bridge-checkpoint.ts';
import { verifyTicket } from './tickets.ts';
import {
  LIVE_SNAPSHOT_INTERVAL_MS,
  ROOM_START_LEAD_MS,
  readRoomLead,
  roomStartLead,
  skipVotesNeeded,
} from './protocol.ts';
const LOST_STREAM_MS = 15000;
/** Requests a minute. The website speaks for every visitor, so its signed calls need more. */
const SIGNED_REQUESTS = 6000,
  UNSIGNED_REQUESTS = 600;
/** Live connections in all, and how many of them may come without the website's signature. */
const STREAMS = 128,
  UNSIGNED_STREAMS = 64;
/** For one visitor of the website: several friends on one network, but not everything. */
const VISITOR_STREAMS = 24,
  VISITOR_REQUESTS = 600;
export function equalSecret(a: string, b: string) {
  return timingSafeEqual(
    createHash('sha256').update(a).digest(),
    createHash('sha256').update(b).digest(),
  );
}
export function json(response: ServerResponse, status: number, data: unknown) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(JSON.stringify(data));
}
export async function body(request: IncomingMessage, maximum = 16384) {
  let size = 0;
  const parts: Buffer[] = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maximum) throw new UserError('The request is too large.', 413);
    parts.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(parts).toString());
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value as Record<string, unknown>;
  } catch {
    throw new UserError('Invalid JSON.');
  }
}
type Options = {
  key: string;
  guessCatalog?: GuessCatalog;
  guessMedia?: GuessMediaSource;
  guessYears?: YearSongs;
  prepareSource?: () => Promise<boolean>;
  sourceState?: () => GuessSourceState;
  origin: string;
  publicPort?: number;
  guilds?: Guilds;
  oauth?: DiscordOAuth;
  applicationId?: () => string;
  isReady?: () => boolean;
  host?: string;
  onRequest?: (ms: number) => void;
};
export async function createServers(engine: Engine, commands: Commands, options: Options) {
  if (!options.key) throw new Error('The bridge connection is missing a secret.');
  const rooms = new Rooms(engine.store);
  const playlists = new PlaylistImports((input, signal) =>
    engine.providers.importPlaylist(input, signal),
  );
  const social = new Social(engine.store, options.key);
  const socialClients = new Map<ServerResponse, { key: string; host: boolean }>();
  social.on('change', (key, state, reaction) => {
    if (reaction) shareReaction(key, state.reactions.at(-1)!);
    const payload = JSON.stringify({ social: state });
    for (const [client, access] of socialClients) {
      if (access.key !== key) continue;
      if (client.destroyed || client.writableLength > 16384) {
        if (!reaction) client.destroy();
        continue;
      }
      try {
        client.write('data: ' + payload.slice(0, -1) + ',"canManage":' + access.host + '}\n\n');
      } catch {
        client.destroy();
      }
    }
  });
  rooms.search = (query) => engine.providers.search(query, 20, true);
  rooms.radioCatalog = () => engine.providers.radioCatalog();
  const roomClients = new Map<ServerResponse, string>();
  const roomLeads = new Map<ServerResponse, number | null>();
  // Somebody who just lost the stream is most likely on the way back, and hears of a start later.
  const lostStreams = new Map<string, number>();
  rooms.startLead = (room) =>
    Date.now() - (lostStreams.get(room) ?? 0) < LOST_STREAM_MS
      ? ROOM_START_LEAD_MS
      : roomStartLead(
          [...roomClients].flatMap(([client, code]) =>
            code === room ? [roomLeads.get(client) ?? null] : [],
          ),
        );
  const devices = (code: string) =>
    [...roomClients.values()].filter((value) => value === code).length;
  /** Who the website lately spoke for, newest last. Each is in one room. */
  const participants = new Map<string, { code: string; at: number }>();
  const hearParticipant = (hash: unknown, code: string) => {
    if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)) return;
    const now = Date.now();
    participants.delete(hash);
    participants.set(hash, { code, at: now });
    for (const [id, { at }] of participants) {
      if (now - at < LOST_STREAM_MS) break;
      participants.delete(id);
    }
  };
  /**
   * A device without a stream, such as one that reconnects, still reads the room every few seconds.
   * One with both must not count twice, so the larger number holds. It can only ask for more votes.
   */
  const present = (code: string, streams = devices(code)) => {
    const since = Date.now() - LOST_STREAM_MS;
    return Math.max(
      streams,
      [...participants.values()].filter((heard) => heard.code === code && heard.at > since).length,
    );
  };
  rooms.devices = present;
  const roomState = (code: string, joining = false) => {
    const viewers = devices(code) + (joining ? 1 : 0);
    return {
      ...rooms.snapshot(code),
      viewers,
      skipVotesNeeded: skipVotesNeeded(present(code, viewers)),
    };
  };
  /** Everybody already has a live stream open, so a reaction arrives there. It names nobody. */
  const shareReaction = (key: string, reaction: LiveReaction) => {
    const payload = 'data: ' + JSON.stringify({ type: 'reaction', reaction }) + '\n\n';
    const [scope, id] = key.split(':');
    for (const [client, target] of scope === 'room' ? roomClients : eventGuilds)
      // The music is more important: a slow connection goes without the reaction.
      if (target === id && !client.destroyed && client.writableLength < 16384)
        client.write(payload);
  };
  const rate = new Map<string, { until: number; count: number }>();
  const socialUnauthorized = new Map<string, { until: number; count: number }>();
  const eventClients = new Set<ServerResponse>();
  const eventGuilds = new Map<ServerResponse, string>();
  const unsignedStreams = new Set<ServerResponse>();
  /** Open streams for each visitor. Only the website's keyed hash is known here. */
  const visitorStreams = new Map<string, number>();
  const limit = (key: string, max: number, window = 60000) => {
    const now = Date.now();
    if (rate.size > 2000) for (const [k, v] of rate) if (v.until < now) rate.delete(k);
    let v = rate.get(key);
    if (!v || v.until < now) {
      v = { count: 0, until: now + window };
      rate.set(key, v);
    }
    if (++v.count > max) throw new UserError('Too many requests. Try again later.', 429);
  };
  const signed = (request: IncomingMessage) =>
    equalSecret(String(request.headers.authorization ?? '').replace(/^Bearer /, ''), options.key);
  const authenticate = (request: IncomingMessage) => {
    if (!signed(request)) throw new UserError('Access denied.', 403);
  };
  const liveVisitor = (request: IncomingMessage) =>
    signed(request) ? readLiveVisitor(request.headers[LIVE_VISITOR_HEADER]) : null;
  /**
   * Everybody behind the proxy shares one address, and its forwarding headers prove nothing.
   * So each kind of caller has an own allowance, and none can use up that of another.
   */
  const charge = (request: IncomingMessage, path: string) => {
    const live = path === '/events' || path === '/v1/clock';
    if (signed(request)) {
      const visitor = live && liveVisitor(request);
      if (visitor) limit('visitor:' + visitor, VISITOR_REQUESTS);
      limit(live ? 'signed-live' : 'signed', SIGNED_REQUESTS);
      return;
    }
    const group =
      path === '/health'
        ? 'health:'
        : live && request.headers.origin === options.origin
          ? 'live:'
          : 'public:';
    limit(group + request.socket.remoteAddress, UNSIGNED_REQUESTS);
  };
  const select = (id?: unknown) =>
    options.guilds
      ? options.guilds.get(id)
      : {
          id: '',
          name: 'Afterparty',
          roomCode: 'DISCORD1',
          engine,
          commands,
          bot: null,
        };
  const snapshot = (session: ReturnType<typeof select>, all = false) =>
    options.guilds
      ? options.guilds.state(session as GuildSession, all)
      : all
        ? session.engine.snapshot()
        : session.engine.websiteSnapshot();
  const execute = (id: string, input: Record<string, unknown>, scope: 'public' | 'admin') => {
    const target = select(input.guildId);
    if (scope === 'public' && target.engine.store.get('bridge-reconciliation-block', false))
      throw new UserError('This server requires manual state reconciliation.', 409);
    const previous = target.engine.store.job(id, input);
    if (!previous) {
      void target.commands
        .execute(input, scope)
        .then((result) => target.engine.store.finishJob(id, 'done', result))
        .catch((error) =>
          target.engine.store.finishJob(
            id,
            'failed',
            error instanceof Error ? error.message : 'The command failed.',
          ),
        )
        .catch(() => console.warn('The result of a command could not be saved.'));
    }
    return { id, status: previous?.status ?? 'processing' };
  };
  const guessing = new GuessHttp({
    key: options.key,
    authenticate,
    body,
    json,
    catalog: options.guessCatalog,
    media: options.guessMedia,
    years: options.guessYears,
    prepareSource: options.prepareSource,
    sourceState: options.sourceState,
    browserRoom: (id) => id !== 'DISCORD1' && !options.guilds?.byRoom(id),
    guild: async (grant, id, signal) => {
      if (!options.oauth || select(id).id !== id)
        throw new UserError('Discord sign-in required.', 403);
      return options.oauth.member(grant, id, signal);
    },
  });
  const quiz = new QuizHttp({
    authenticate,
    body,
    json,
    limit,
    user: (grant) => {
      if (!options.oauth) throw new UserError('Discord sign-in is not configured.', 503);
      return options.oauth.open(grant).user;
    },
    servers: () =>
      [...(options.guilds?.sessions.values() ?? [])].map(({ id, name, bot }) => ({
        id,
        name,
        quiz: bot?.quiz ?? null,
      })),
  });
  const publicServer = createServer(async (request, response) => {
    const started = performance.now();
    // A page that waits for news in a game is not a slow answer.
    if (!request.url?.startsWith('/v1/quiz'))
      response.once('finish', () => options.onRequest?.(performance.now() - started));
    try {
      // No upgrade is offered, so the connection ends with this answer.
      if (request.headers.upgrade) {
        response.setHeader('Connection', 'close');
        throw new UserError('Connection upgrades are not supported.');
      }
      if (!URL.canParse(request.url ?? '/', 'http://core')) throw new UserError('Invalid address.');
      const url = new URL(request.url ?? '/', 'http://core');
      if (url.pathname === '/v1/playlists') {
        authenticate(request);
        if (request.method !== 'POST') throw new UserError('Method not allowed.', 405);
        limit('playlist:' + request.socket.remoteAddress, 180);
        const input = await body(request, PLAYLIST_REQUEST_BYTES);
        if (input.action === 'start') {
          if (
            Object.keys(input).some((key) => !['action', 'url', 'songs'].includes(key)) ||
            (input.url === undefined) === (input.songs === undefined)
          )
            throw new UserError('Invalid playlist request.');
          json(response, 202, playlists.start(input.songs ?? input.url));
        } else if (input.action === 'read' || input.action === 'cancel') {
          if (Object.keys(input).some((key) => !['action', 'id', 'token'].includes(key)))
            throw new UserError('Invalid playlist request.');
          json(response, 200, playlists.read(input.id, input.token, input.action === 'cancel'));
        } else throw new UserError('Invalid playlist action.');
        return;
      }
      if (url.pathname === '/v1/guess') {
        await guessing.handle(request, response);
        return;
      }
      if (url.pathname === '/v1/quiz') {
        await quiz.handle(request, response);
        return;
      }
      if (url.pathname === '/v1/social') {
        // Invalid bridge callers cannot consume the allowance reserved for social
        // participants or playback. Keep their own bounded socket/global guard.
        try {
          authenticate(request);
        } catch (error) {
          limit('social-unauthorized-global', 600);
          const now = Date.now(),
            peer = request.socket.remoteAddress ?? 'unknown';
          for (const [id, entry] of socialUnauthorized)
            if (entry.until <= now) socialUnauthorized.delete(id);
          let entry = socialUnauthorized.get(peer);
          if (!entry) {
            if (socialUnauthorized.size >= 1024)
              throw new UserError('Too many requests. Try again later.', 429);
            entry = { count: 0, until: now + 60000 };
            socialUnauthorized.set(peer, entry);
          }
          if (++entry.count > 120) throw new UserError('Too many requests. Try again later.', 429);
          throw error;
        }
      }
      // Social and tickets are counted once it is known who sent them.
      if (!['/v1/social', '/v1/ticket'].includes(url.pathname)) charge(request, url.pathname);
      if (request.method === 'GET' && ['/events', '/v1/clock'].includes(url.pathname)) {
        if (request.headers.origin !== options.origin) throw new UserError('Access denied.', 403);
        response.setHeader('Access-Control-Allow-Origin', options.origin);
        response.setHeader('Vary', 'Origin');
        if (url.pathname === '/v1/clock') {
          json(response, 200, { serverTime: Date.now() });
          return;
        }
        const unsigned = !signed(request),
          visitor = liveVisitor(request),
          held = (visitor && visitorStreams.get(visitor)) || 0;
        if (
          eventClients.size + roomClients.size + socialClients.size >= STREAMS ||
          (unsigned && unsignedStreams.size >= UNSIGNED_STREAMS) ||
          held >= VISITOR_STREAMS
        )
          throw new UserError('Too many connections.', 503);
        const code = url.searchParams.get('room');
        const target = code ? null : select(url.searchParams.get('guildId'));
        const initial = code
          ? { type: 'room', room: roomState(code, true) }
          : { type: 'state', state: snapshot(target!) };
        response.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Accel-Buffering': 'no',
          Connection: 'keep-alive',
          'X-Content-Type-Options': 'nosniff',
        });
        response.flushHeaders();
        if (unsigned) unsignedStreams.add(response);
        if (visitor) visitorStreams.set(visitor, held + 1);
        if (code) {
          roomClients.set(response, code);
          roomLeads.set(response, readRoomLead(url.searchParams.get('lead')));
        } else {
          eventClients.add(response);
          eventGuilds.set(response, target!.id);
        }
        response.write('data: ' + JSON.stringify(initial) + '\n\n');
        response.once('close', () => {
          unsignedStreams.delete(response);
          if (visitor) {
            const left = visitorStreams.get(visitor)! - 1;
            if (left) visitorStreams.set(visitor, left);
            else visitorStreams.delete(visitor);
          }
          eventClients.delete(response);
          eventGuilds.delete(response);
          if (code && roomLeads.get(response) !== 0) {
            for (const [room, at] of lostStreams)
              if (Date.now() - at >= LOST_STREAM_MS) lostStreams.delete(room);
            lostStreams.set(code, Date.now());
            rooms.touch(code);
          }
          roomClients.delete(response);
          roomLeads.delete(response);
        });
        return;
      }
      if (url.pathname === '/v1/ticket') {
        if (request.headers.origin !== options.origin) {
          charge(request, url.pathname);
          throw new UserError('Access denied.', 403);
        }
        response.setHeader('Access-Control-Allow-Origin', options.origin);
        response.setHeader('Vary', 'Origin');
        if (request.method === 'OPTIONS') {
          response.setHeader('Access-Control-Allow-Methods', 'POST');
          response.setHeader('Access-Control-Allow-Headers', 'Content-Type');
          response.writeHead(204);
          response.end();
          return;
        }
        let input: ReturnType<typeof verifyTicket>;
        try {
          if (request.method !== 'POST') throw new UserError('Method not allowed.', 405);
          input = verifyTicket((await body(request)).ticket, options.key);
        } catch (error) {
          charge(request, url.pathname);
          throw error;
        }
        limit('ticket:' + request.socket.remoteAddress, UNSIGNED_REQUESTS);
        const target = select(input.guildId);
        const id = String(input.id);
        execute(id, { ...input, bridge: true }, input.scope === 'public' ? 'public' : 'admin');
        const deadline = Date.now() + 25000;
        while (!response.destroyed && Date.now() < deadline) {
          const job = target.engine.store.jobStatus(id);
          if (job && job.status !== 'processing') {
            json(response, 200, { command: job, state: snapshot(target) });
            return;
          }
          await new Promise((r) => setTimeout(r, 25));
        }
        json(response, 202, {
          command: { id, status: 'processing' },
          state: snapshot(target),
        });
        return;
      }
      if (request.method === 'GET' && url.pathname === '/v1/state') {
        const all = url.searchParams.get('all') === '1';
        const authority = url.searchParams.get('authority') === '1';
        if (all || authority) authenticate(request);
        const target =
          url.searchParams.get('room') && options.guilds
            ? (options.guilds.byRoom(url.searchParams.get('room')!) ?? select('invalid'))
            : select(url.searchParams.get('guildId'));
        if (authority && target.engine.store.get('bridge-reconciliation-block', false))
          throw new UserError('This server requires manual state reconciliation.', 409);
        json(response, 200, { state: snapshot(target, all) });
        return;
      }
      if (request.method === 'GET' && url.pathname === '/health') {
        json(response, (options.isReady?.() ?? engine.ready) ? 200 : 503, {
          ready: options.isReady?.() ?? engine.ready,
          engine: 'gutta-krutt-core',
          audio: {
            buffering: engine.diagnostics.snapshot().buffering,
            interruptions: engine.diagnostics.snapshot().interruptions,
            maxInterruptionMs: engine.diagnostics.snapshot().maxInterruptionMs,
          },
        });
        return;
      }
      if (url.pathname === '/v1/catalog') {
        authenticate(request);
        const query = url.searchParams.get('q')?.trim(),
          ids = url.searchParams.get('ids'),
          mode = url.searchParams.get('mode');
        if (url.searchParams.getAll('mode').length > 1 || (mode !== null && mode !== 'radio'))
          throw new UserError('Invalid catalog search mode.');
        if (query !== undefined && (query.length < 2 || query.length > 120))
          throw new UserError('Enter between 2 and 120 characters.');
        if (ids && !/^[\w,-]{11,600}$/.test(ids)) throw new UserError('Invalid video IDs.');
        const controller = new AbortController();
        const disconnected = () =>
          controller.abort(new UserError('The request was cancelled.', 499));
        response.once('close', disconnected);
        try {
          const result = ids
            ? {
                tracks: await engine.providers.video(
                  ids.split(',').slice(0, 50),
                  false,
                  controller.signal,
                ),
                complete: true,
              }
            : query
              ? await engine.providers.searchResult(
                  query,
                  mode === 'radio' ? 20 : 30,
                  mode === 'radio',
                  controller.signal,
                )
              : { tracks: [], complete: true };
          if (!response.destroyed)
            json(response, 200, {
              videos: result.tracks.map((t) => publicTrack(t)),
              complete: result.complete,
            });
        } finally {
          response.removeListener('close', disconnected);
        }
        return;
      }
      if (url.pathname === '/v1/application') {
        authenticate(request);
        json(response, 200, {
          clientId: options.applicationId?.() ?? '',
          defaultGuildId: options.guilds?.defaultId ?? '',
          oauthReady: Boolean(options.oauth?.secret),
          guilds: options.guilds?.list() ?? [],
        });
        return;
      }
      if (url.pathname === '/v1/oauth') {
        authenticate(request);
        if (request.method !== 'POST' || !options.oauth)
          throw new UserError('Discord sign-in is not configured.', 503);
        const input = await body(request);
        json(
          response,
          200,
          input.operation === 'exchange'
            ? await options.oauth.exchange(input.code)
            : await options.oauth.guilds(input.tokenCipher),
        );
        return;
      }
      if (url.pathname === '/v1/admin') {
        authenticate(request);
        const input =
          request.method === 'GET'
            ? {
                guildId: url.searchParams.get('guildId'),
                tokenCipher: request.headers['x-discord-grant'],
              }
            : await body(request, 65536);
        const target = select(input.guildId);
        if (input.tokenCipher) {
          if (!options.oauth) throw new UserError('Access denied.', 403);
          await options.oauth.require(input.tokenCipher, target.id);
        } else if (options.guilds && target.id !== options.guilds.defaultId)
          throw new UserError('Discord sign-in is required for this server.', 403);
        if (request.method === 'GET') {
          json(response, 200, {
            ...target.bot?.privateState(),
            state: snapshot(target, true),
            audio: {
              ...target.engine.diagnostics.snapshot(),
              ...target.engine.sink.diagnostics?.(),
              savingFails: target.engine.store.savingFails,
              // Totals for this Core, not for the selected server.
              counters: counters.snapshot(),
            },
            guildId: target.id,
            roomCode: target.roomCode,
            commands: target.engine.store.jobs(),
          });
          return;
        }
        if (input.operation === 'settings') {
          json(response, 200, {
            settings: target.commands.updateSettings(input.settings as Record<string, unknown>),
          });
          return;
        }
        if (input.operation === 'channels') {
          const guild = target.bot?.client.guilds.cache.get(target.id);
          json(response, 200, {
            channels: guild
              ? [...guild.channels.cache.values()]
                  .filter((c) => c.isTextBased() || c.isVoiceBased())
                  .map((c) => ({
                    id: c.id,
                    name: c.name,
                    voice: c.isVoiceBased(),
                  }))
              : [],
          });
          return;
        }
        if (input.operation === 'join') {
          const channel = target.bot?.client.guilds.cache
            .get(target.id)
            ?.channels.cache.get(String(input.channelId));
          if (!channel?.isVoiceBased())
            throw new UserError('Choose a voice channel on this server.');
          await target.bot!.join(channel);
          json(response, 200, { ok: true });
          return;
        }
        if (input.operation === 'music-channel') {
          const channel = target.bot?.client.guilds.cache
            .get(target.id)
            ?.channels.cache.get(String(input.channelId));
          if (!channel?.isTextBased() || !('send' in channel))
            throw new UserError('Choose a text channel on this server.');
          target.bot!.musicChannelId = channel.id;
          target.engine.store.set('music-channel', channel.id);
          json(response, 200, { ok: true });
          return;
        }
        if (input.operation === 'command') {
          const id = String(input.commandId ?? '');
          if (!/^[a-f0-9-]{36}$/.test(id)) throw new UserError('Invalid command ID.');
          const command = {
            ...(input.command as Record<string, unknown>),
            guildId: target.id,
          };
          json(response, 200, execute(id, command, 'admin'));
          return;
        }
        throw new UserError('Unknown administration action.');
      }
      if (url.pathname === '/v1/concert-queue') {
        authenticate(request);
        const input = await body(request);
        const target = select(input.guildId);
        const admin = input.admin === true;
        if (admin) {
          if (input.tokenCipher) {
            if (!options.oauth) throw new UserError('Access denied.', 403);
            await options.oauth.require(input.tokenCipher, target.id);
          } else if (options.guilds && target.id !== options.guilds.defaultId)
            throw new UserError('Discord sign-in is required for this server.', 403);
        }
        const queue = target.commands.concertQueue;
        const state =
          input.action === 'read'
            ? queue.snapshot()
            : await target.engine.serialize(() => queue.apply(input, admin));
        json(response, 200, { state, canManage: admin });
        return;
      }
      if (url.pathname === '/v1/social') {
        authenticate(request);
        if (request.method !== 'POST') throw new UserError('Method not allowed.', 405);
        const input = await body(request, 8192);
        let host = false;
        let playback: { playbackKey: string | null; videoId: string | null; position: number };
        try {
          if (input.scope === 'room') {
            if (
              typeof input.scopeId !== 'string' ||
              !/^[A-Z0-9]{8}$/.test(input.scopeId) ||
              input.scopeId === 'DISCORD1' ||
              options.guilds?.byRoom(input.scopeId)
            )
              throw new UserError('Invalid browser room.', 404);
            const state = rooms.snapshot(input.scopeId);
            playback = {
              playbackKey: state.playbackKey ?? null,
              videoId: state.current?.id ?? null,
              position: state.position,
            };
            host = input.host === true;
          } else if (input.scope === 'guild') {
            if (
              typeof input.scopeId !== 'string' ||
              !/^\d{14,22}$/.test(input.scopeId) ||
              !options.oauth
            )
              throw new UserError('Discord sign-in required.', 403);
            const target = select(input.scopeId);
            if (target.id !== input.scopeId) throw new UserError('Invalid server.', 403);
            const access = await options.oauth.member(input.tokenCipher, target.id);
            host = access.canManage;
            const state = snapshot(target);
            playback = {
              playbackKey: state.playbackKey,
              videoId: state.current?.id ?? null,
              position: state.position,
            };
          } else throw new UserError('Invalid social scope.');
          // OAuth membership can outlive a disconnected HTTP client. Do not create
          // state, retain a dead stream, or attach cleanup after close already fired.
          if (request.aborted || response.destroyed) return;
          social.authorize(input, host);
        } catch (error) {
          // Signed bridge requests can still carry invalid/expired participant
          // grants or forbidden host actions. Their rejection cannot drain the
          // participant allowance or the shared playback socket budget.
          limit('social-rejected-global', 600);
          limit('social-rejected:' + request.socket.remoteAddress, 120);
          throw error;
        }
        limit('social-global', 300);
        charge(request, url.pathname);
        const result = { ...social.apply(input, playback, host), canManage: host };
        if (input.action === 'stream') {
          if (
            socialClients.size >= 64 ||
            socialClients.size + eventClients.size + roomClients.size >= STREAMS
          )
            throw new UserError('Social connections are busy.', 503);
          response.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-store',
            'X-Accel-Buffering': 'no',
            'X-Content-Type-Options': 'nosniff',
          });
          response.flushHeaders();
          socialClients.set(response, { key: input.scope + ':' + input.scopeId, host });
          response.write('data: ' + JSON.stringify(result) + '\n\n');
          const heartbeat = setInterval(() => {
            if (response.writableLength > 16384) response.destroy();
            else response.write(': heartbeat\n\n');
          }, 15000);
          const expiry = setTimeout(() => response.end(), 60000);
          response.once('close', () => {
            clearInterval(heartbeat);
            clearTimeout(expiry);
            socialClients.delete(response);
          });
        } else json(response, 200, result);
        return;
      }
      if (url.pathname === '/v1/rooms') {
        authenticate(request);
        if (request.method !== 'POST') throw new UserError('Method not allowed.', 405);
        const input = await body(request, 1048576),
          code = String(input.code ?? '');
        // Every request comes from somebody with the room open, except the admin list.
        if (input.operation !== 'close' && input.watching !== false) {
          rooms.touch(code);
          hearParticipant(input.participantHash, code);
        }
        if (input.operation === 'import') {
          json(response, 200, { room: rooms.import(input) });
          return;
        }
        if (input.operation === 'read') {
          json(response, 200, { room: rooms.snapshot(code) });
          return;
        }
        if (input.operation === 'close') {
          rooms.close(code);
          json(response, 200, { ok: true });
          return;
        }
        if (input.operation === 'mutate') {
          json(response, 200, { room: await rooms.control(code, input) });
          return;
        }
        throw new UserError('Unknown room action.');
      }
      if (!['/v1/command', '/v1/jobs'].includes(url.pathname)) {
        json(response, 404, { error: 'Endpoint not found.' });
        return;
      }
      authenticate(request);
      if (request.method === 'POST' && url.pathname === '/v1/command') {
        const input = await body(request);
        const id = String(input.id ?? '');
        if (!/^(?:public:)?[a-f0-9-]{36}$/.test(id)) throw new UserError('Invalid command ID.');
        const scope = input.scope === 'public' ? 'public' : 'admin';
        if (
          scope === 'public' &&
          !['enqueue', 'skip', 'pause', 'resume'].includes(String(input.action))
        )
          throw new UserError('Access to this action is denied.', 403);
        json(response, 200, execute(id, input, scope));
        return;
      }
      if (request.method === 'GET' && url.pathname === '/v1/jobs') {
        authenticate(request);
        if (url.searchParams.get('diagnostics') === '1') {
          json(response, 200, {
            clients: eventClients.size + roomClients.size + socialClients.size,
            httpStreams: eventClients.size,
          });
          return;
        }
        const target = select(url.searchParams.get('guildId')),
          id = url.searchParams.get('id');
        json(
          response,
          200,
          id
            ? {
                command: target.engine.store.jobStatus(id),
              }
            : { commands: target.engine.store.jobs() },
        );
        return;
      }
      json(response, 405, { error: 'Method not allowed.' });
    } catch (error) {
      json(response, error instanceof UserError ? error.status : 500, {
        error:
          error instanceof UserError
            ? error.message
            : 'The service could not complete the request.',
      });
    }
  });
  const broadcast = (guildId?: string) => {
    const snapshots = new Map<string, string>();
    const payload = (id: string) => {
      let p = snapshots.get(id);
      if (!p) {
        p = JSON.stringify({ type: 'state', state: snapshot(select(id)) });
        snapshots.set(id, p);
      }
      return p;
    };
    for (const client of eventClients) {
      const id = eventGuilds.get(client) ?? '';
      if (guildId && id !== guildId) continue;
      if (client.destroyed || client.writableLength > 65536) {
        client.destroy();
        eventClients.delete(client);
        eventGuilds.delete(client);
      } else {
        try {
          client.write('data: ' + payload(id) + '\n\n');
        } catch {
          client.end();
        }
      }
    }
  };
  const roomBroadcast = (only?: string) => {
    const snapshots = new Map<string, string>();
    for (const [client, code] of roomClients) {
      if (only && code !== only) continue;
      if (client.destroyed || client.writableLength > 65536) {
        client.destroy();
        roomClients.delete(client);
        continue;
      }
      try {
        let payload = snapshots.get(code);
        if (!payload) {
          payload = 'data: ' + JSON.stringify({ type: 'room', room: roomState(code) }) + '\n\n';
          snapshots.set(code, payload);
        }
        client.write(payload);
      } catch {
        client.end();
        roomClients.delete(client);
      }
    }
  };
  rooms.on('change', roomBroadcast);
  const roomClock = setInterval(roomBroadcast, LIVE_SNAPSHOT_INTERVAL_MS);
  const roomAdvance = setInterval(() => {
    void rooms.tick().catch(() => {});
  }, ROOM_CHECK_MS);
  const subscriptions = new Map<Engine, { state: () => void; clock: () => void }>();
  const subscribe = (source: Engine, id = '') => {
    let last = performance.now();
    let buffering = source.loading || source.sink.buffering();
    const state = () => {
        last = performance.now();
        buffering = source.loading || source.sink.buffering();
        broadcast(id);
      },
      clock = () => {
        // Buffering pauses the shared timeline, so do not wait for the next
        // periodic snapshot to tell clients that audible playback has stopped.
        const nextBuffering = source.loading || source.sink.buffering();
        if (nextBuffering !== buffering || performance.now() - last >= LIVE_SNAPSHOT_INTERVAL_MS)
          state();
      };
    source.on('state', state);
    source.on('clock', clock);
    subscriptions.set(source, { state, clock });
  };
  const added = (s: GuildSession) => subscribe(s.engine, s.id),
    removed = (s: GuildSession) => {
      const listeners = subscriptions.get(s.engine);
      if (listeners) {
        s.engine.off('state', listeners.state);
        s.engine.off('clock', listeners.clock);
        subscriptions.delete(s.engine);
      }
      for (const [client, id] of eventGuilds)
        if (id === s.id) {
          client.end();
          eventGuilds.delete(client);
          eventClients.delete(client);
        }
    };
  if (options.guilds) {
    for (const s of options.guilds.sessions.values()) added(s);
    options.guilds.on('added', added);
    options.guilds.on('removed', removed);
  } else subscribe(engine);
  publicServer.requestTimeout = 15000;
  publicServer.headersTimeout = 10000;
  publicServer.on('clientError', (_e, socket) => socket.destroy());
  let closePromise: Promise<void> | undefined;
  const close = (failedStartup = false) =>
    (closePromise ??= (async () => {
      clearInterval(roomClock);
      clearInterval(roomAdvance);
      rooms.dispose();
      quiz.close();
      playlists.close();
      for (const client of socialClients.keys()) client.end();
      socialClients.clear();
      social.removeAllListeners();
      for (const client of roomClients.keys()) client.end();
      roomClients.clear();
      for (const [source, listeners] of subscriptions) {
        source.off('state', listeners.state);
        source.off('clock', listeners.clock);
      }
      subscriptions.clear();
      options.guilds?.off('added', added);
      options.guilds?.off('removed', removed);
      for (const client of eventClients) client.end();
      eventClients.clear();
      await new Promise<void>((resolve) => {
        publicServer.close(() => resolve());
        if (failedStartup) publicServer.closeAllConnections();
      });
    })());
  try {
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => {
        publicServer.off('listening', onListening);
        publicServer.off('error', onError);
        reject(error);
      };
      const onListening = () => {
        publicServer.off('error', onError);
        resolve();
      };
      publicServer.once('error', onError);
      publicServer.once('listening', onListening);
      try {
        publicServer.listen(options.publicPort ?? 3990, options.host ?? '0.0.0.0');
      } catch (error) {
        onError(error as Error);
      }
    });
  } catch (error) {
    await close(true);
    throw error;
  }
  return { publicServer, close: () => close() };
}
