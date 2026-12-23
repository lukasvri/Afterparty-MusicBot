import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Commands } from '../src/commands.ts';
import { Engine } from '../src/engine.ts';
import { Providers } from '../src/providers.ts';
import { createServers } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { LIVE_VISITOR_HEADER } from '../src/bridge-checkpoint.ts';
import type { Sink } from '../src/audio.ts';

const KEY = 'synthetic-key',
  origin = 'https://site.example';
const signed = { Authorization: 'Bearer ' + KEY };
async function core(t: TestContext) {
  const store = new Store(':memory:');
  const sink: Sink = {
    onIdle: null,
    onError: null,
    play() {},
    pause() {},
    resume() {},
    stop() {},
    duration: () => 0,
    advancing: () => false,
    buffering: () => false,
  };
  const engine = new Engine(store, new Providers(store, {}), sink),
    commands = new Commands(engine);
  clearInterval(engine.timer);
  engine.ready = true;
  engine.connected = true;
  engine.current = {
    id: 'abcdefghijk',
    entryId: 'entry',
    title: 'Song',
    artist: 'Artist',
    image: '',
    duration: 100,
    live: false,
    embeddable: true,
    concert: true,
  };
  const servers = await createServers(engine, commands, {
    key: KEY,
    origin,
    publicPort: 0,
    host: '127.0.0.1',
  });
  const base = `http://127.0.0.1:${(servers.publicServer.address() as AddressInfo).port}`;
  // A response that nobody holds is collected, and its connection with it.
  const streams = new Map<AbortController, Response>();
  t.after(async () => {
    for (const stream of streams.keys()) stream.abort();
    await servers.close();
    commands.close();
    engine.close();
    store.close();
  });
  const status = async (path: string, init: RequestInit = {}) => {
    const response = await fetch(base + path, init);
    await response.arrayBuffer();
    return response.status;
  };
  /** Many requests, a few at a time. Returns how many came back with each status. */
  const flood = async (count: number, path: string, init?: RequestInit) => {
    const seen: Record<number, number> = {};
    let left = count;
    await Promise.all(
      Array.from({ length: 16 }, async () => {
        while (left-- > 0) {
          const code = await status(path, init);
          seen[code] = (seen[code] ?? 0) + 1;
        }
      }),
    );
    return seen;
  };
  let served: ServerResponse;
  servers.publicServer.on('request', (_request, response) => (served = response));
  const room = (input: object) =>
    status('/v1/rooms', { method: 'POST', headers: signed, body: JSON.stringify(input) });
  assert.equal(
    await room({
      operation: 'import',
      code: 'TESTROOM',
      name: 'Room',
      owner_hash: 'a'.repeat(64),
      state: { current: null, queue: [], playing: false, position: 0, radio: false },
      version: 1,
      updated_at: Date.now(),
      expires_at: Date.now() + 600000,
    }),
    200,
  );
  return {
    engine,
    status,
    flood,
    readRoom: () => room({ operation: 'read', code: 'TESTROOM' }),
    base,
    async stream(headers: Record<string, string>, query = 'room=TESTROOM') {
      const controller = new AbortController();
      const response = await fetch(base + '/events?' + query, {
        headers: { Origin: origin, ...headers },
        signal: controller.signal,
      });
      if (response.ok) streams.set(controller, response);
      else await response.arrayBuffer();
      const gone = once(served, 'close');
      return {
        status: response.status,
        /** Resolves when Core knows it too. */
        close: async () => {
          streams.delete(controller);
          controller.abort();
          await gone;
        },
      };
    },
    ticket: () => {
      const claims = Buffer.from(
        JSON.stringify({
          id: 'public:' + randomUUID(),
          scope: 'public',
          action: 'pause',
          playbackKey: 'core:entry',
          aud: 'gutta-krutt-core',
          exp: Date.now() + 30000,
        }),
      ).toString('base64url');
      const signature = createHmac('sha256', KEY).update(claims).digest('base64url');
      return status('/v1/ticket', {
        method: 'POST',
        headers: { Origin: origin },
        body: JSON.stringify({ ticket: claims + '.' + signature }),
      });
    },
  };
}

test('unsigned traffic cannot take the place of the website, a room stream or the health check', async (t) => {
  const app = await core(t);
  assert.deepEqual(await app.flood(620, '/unknown'), { 404: 600, 429: 20 });
  // A wrong key, a wrong page and a forged ticket belong to the same strangers.
  assert.equal(await app.status('/v1/rooms', { headers: { Authorization: 'Bearer wrong' } }), 429);
  assert.equal(
    await app.status('/v1/clock', { headers: { Origin: 'https://other.example' } }),
    429,
  );
  assert.equal(
    await app.status('/v1/ticket', {
      method: 'POST',
      headers: { Origin: origin },
      body: JSON.stringify({ ticket: 'forged.ticket' }),
    }),
    429,
  );

  assert.equal(await app.readRoom(), 200);
  assert.equal((await app.stream(signed)).status, 200);
  assert.equal(await app.status('/v1/clock', { headers: { Origin: origin, ...signed } }), 200);
  // Also from a website that does not sign its live requests yet.
  assert.equal((await app.stream({})).status, 200);
  assert.equal(await app.status('/health'), 200);
  assert.equal(await app.ticket(), 200);
  assert.equal(app.engine.paused, true);
});

test('unsigned live requests and health checks are bounded and only exhaust themselves', async (t) => {
  const app = await core(t);
  const clock = { headers: { Origin: origin } };
  assert.deepEqual(await app.flood(620, '/v1/clock', clock), { 200: 600, 429: 20 });
  assert.deepEqual(await app.flood(620, '/health'), { 200: 600, 429: 20 });
  assert.equal((await app.stream({})).status, 429);
  assert.equal((await app.stream(signed)).status, 200);
  assert.equal(await app.status('/health', { headers: signed }), 200);
  assert.equal(await app.readRoom(), 200);
  assert.equal(await app.status('/unknown'), 404);
});

test('signed traffic has a higher bound, and live reads cannot use up commands', async (t) => {
  const app = await core(t);
  const clock = { headers: { Origin: origin, ...signed } };
  assert.deepEqual(await app.flood(6020, '/v1/clock', clock), { 200: 6000, 429: 20 });
  assert.equal(await app.readRoom(), 200);
  assert.equal(await app.ticket(), 200);
});

test('one visitor of the website cannot take the live connections of the others', async (t) => {
  const app = await core(t);
  const visitor = (digit: string) => ({ ...signed, [LIVE_VISITOR_HEADER]: digit.repeat(32) });
  const mine = [];
  for (let n = 0; n < 24; n++) mine.push(await app.stream(visitor('a')));
  assert(mine.every(({ status }) => status === 200));
  assert.equal((await app.stream(visitor('a'))).status, 503);
  assert.equal((await app.stream(visitor('b'))).status, 200);
  // A website that does not tell its visitors apart yet works as before.
  for (let n = 0; n < 25; n++) assert.equal((await app.stream(signed)).status, 200);
  // Without the signature the header proves nothing, so it neither helps nor harms anybody.
  for (let n = 0; n < 25; n++) {
    const stranger = await app.stream({ [LIVE_VISITOR_HEADER]: 'b'.repeat(32) });
    assert.equal(stranger.status, 200);
  }
  assert.equal((await app.stream(visitor('b'))).status, 200);
  void mine[0].close();
  for (let n = 0; n < 50; n++) {
    const again = await app.stream(visitor('a'));
    if (again.status === 200) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail('a closed stream must free the place of its visitor');
});

test('one visitor of the website cannot use up the live requests of the others', async (t) => {
  const app = await core(t);
  const clock = (digit: string) => ({
    headers: { Origin: origin, ...signed, [LIVE_VISITOR_HEADER]: digit.repeat(32) },
  });
  assert.deepEqual(await app.flood(6100, '/v1/clock', clock('a')), { 200: 600, 429: 5500 });
  assert.equal(await app.status('/v1/clock', clock('b')), 200);
  assert.equal((await app.stream(signed)).status, 200);
});

test('a remote that goes away does not make the next song wait, but a lost player does', async (t) => {
  const app = await core(t),
    owner = 'a'.repeat(64),
    video = (id: string) => ({
      id,
      title: id,
      artist: 'Artist',
      image: '',
      duration: 200,
      live: false,
      embeddable: true,
    });
  const rooms = async (input: object) => {
    const response = await fetch(app.base + '/v1/rooms', {
      method: 'POST',
      headers: signed,
      body: JSON.stringify({ code: 'SONGROOM', ...input }),
    });
    assert.equal(response.status, 200);
    return (await response.json()) as {
      room: { version: number; startsAt: number; serverTime: number };
    };
  };
  await rooms({
    operation: 'import',
    name: 'Songs',
    owner_hash: owner,
    state: {
      current: video('aaaaaaaaaaa'),
      queue: ['bbbbbbbbbbb', 'ccccccccccc', 'ddddddddddd'].map(video),
      playing: true,
      position: 0,
      radio: false,
    },
    version: 1,
    updated_at: Date.now(),
    expires_at: Date.now() + 600000,
  });
  const next = async () => {
    const { version } = (await rooms({ operation: 'read' })).room;
    const { room } = await rooms({
      operation: 'mutate',
      action: 'next',
      version,
      actorHash: owner,
    });
    // The clock can move on by a millisecond between the start and the answer.
    return Math.round((room.startsAt - room.serverTime) / 50) * 50;
  };
  await app.stream({}, 'room=SONGROOM&lead=200');
  const tv = await app.stream({}, 'room=SONGROOM&lead=200'),
    remote = await app.stream({}, 'room=SONGROOM&lead=0');
  assert.equal(await next(), 600);
  await remote.close();
  assert.equal(await next(), 600);
  await tv.close();
  assert.equal(await next(), 1500);
});

test('half of the live connections are kept for signed streams', async (t) => {
  const app = await core(t);
  const unsigned = [];
  for (let n = 0; n < 64; n++) unsigned.push(await app.stream({}));
  assert(unsigned.every(({ status }) => status === 200));
  assert.equal((await app.stream({})).status, 503);
  for (let n = 0; n < 64; n++) assert.equal((await app.stream(signed)).status, 200);
  assert.equal((await app.stream(signed)).status, 503, 'the total stays bounded');
  void unsigned[0].close();
  for (let n = 0; n < 50; n++) {
    const again = await app.stream({});
    if (again.status === 200) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail('a closed stream must free its place');
});
