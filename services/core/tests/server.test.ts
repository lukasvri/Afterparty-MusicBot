import type { RoomTimeline } from '../src/protocol.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { spawnSync } from 'node:child_process';
import WebSocket from 'ws';
import { Store } from '../src/store.ts';
import { Recommendations } from '../src/recommendations.ts';
import { Providers } from '../src/providers.ts';
import { Engine } from '../src/engine.ts';
import { Commands } from '../src/commands.ts';
import { createServers } from '../src/server.ts';
import type { Sink } from '../src/audio.ts';
import { deferred } from './deferred.ts';
import { setImmediate as yieldTurn } from 'node:timers/promises';

test('disconnecting a catalog client cancels only its subscription to shared provider work', async () => {
  const store = new Store(':memory:'),
    providers = new Providers(store, {}),
    started = deferred<void>(),
    gate = deferred<void>();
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
  const engine = new Engine(store, providers, sink),
    commands = new Commands(engine);
  const servers = await createServers(engine, commands, {
    key: 'synthetic-key',
    origin: 'https://site.example',
    publicPort: 0,
    host: '127.0.0.1',
  });
  const base = `http://127.0.0.1:${(servers.publicServer.address() as { port: number }).port}`;
  const controller = new AbortController();
  let sourceSignal: AbortSignal | undefined,
    calls = 0;
  providers.youtube = async (_path, _params, signal) => {
    calls++;
    sourceSignal = signal;
    started.resolve();
    await gate.promise;
    return { items: [] };
  };
  try {
    const request = fetch(base + '/v1/catalog?q=shared%20disconnect', {
      headers: { Authorization: 'Bearer synthetic-key' },
      signal: controller.signal,
    });
    const rejected = assert.rejects(request, /abort/i);
    await started.promise;
    const survivor = providers.search('shared disconnect');
    await yieldTurn();
    controller.abort();
    await rejected;
    for (let n = 0; n < 50; n++) {
      await yieldTurn();
      if (sourceSignal?.aborted) break;
    }
    assert.equal(sourceSignal?.aborted, false);
    gate.resolve();
    assert.deepEqual(await survivor, []);
    assert.equal(calls, 1);
    const secondStarted = deferred<void>(),
      secondGate = deferred<void>(),
      second = new AbortController();
    providers.youtube = async (_path, _params, signal) => {
      sourceSignal = signal;
      secondStarted.resolve();
      await secondGate.promise;
      return { items: [] };
    };
    const lone = fetch(base + '/v1/catalog?q=lone%20disconnect', {
      headers: { Authorization: 'Bearer synthetic-key' },
      signal: second.signal,
    });
    const loneRejected = assert.rejects(lone, /abort/i);
    await secondStarted.promise;
    second.abort();
    await loneRejected;
    // Observe the actual server-side response close, not just fetch's local rejection.
    for (let n = 0; n < 100 && !sourceSignal?.aborted; n++)
      await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(sourceSignal?.aborted, true);
    secondGate.resolve();
    await yieldTurn();
  } finally {
    controller.abort();
    gate.resolve();
    await servers.close();
    commands.close();
    engine.close();
    store.close();
  }
});
test('malformed WebSocket upgrade targets cannot crash Core before origin validation', () => {
  // A child isolates an uncaught upgrade-listener exception from the test runner.
  const source = new URL('../src/', import.meta.url).href;
  const probe = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      `
  import assert from 'node:assert/strict';
  import net from 'node:net';
  import {once} from 'node:events';
  import WebSocket from ${JSON.stringify(import.meta.resolve('ws'))};
  import {Store} from ${JSON.stringify(source + 'store.ts')};
  import {Providers} from ${JSON.stringify(source + 'providers.ts')};
  import {Engine} from ${JSON.stringify(source + 'engine.ts')};
  import {Commands} from ${JSON.stringify(source + 'commands.ts')};
  import {createServers} from ${JSON.stringify(source + 'server.ts')};
  const store=new Store(':memory:');
  const sink={onIdle:null,onError:null,play(){},pause(){},resume(){},stop(){},duration:()=>0,advancing:()=>false,buffering:()=>false};
  const engine=new Engine(store,new Providers(store,{}),sink),commands=new Commands(engine);
  const servers=await createServers(engine,commands,{key:'synthetic-key',origin:'https://site.example',publicPort:0,host:'127.0.0.1'});
  const port=servers.publicServer.address().port;
  try {
   for(const origin of ['https://site.example','https://other.example']) {
    const response=await new Promise((resolve,reject)=>{
     const socket=net.connect(port,'127.0.0.1');let received='';
     socket.setTimeout(3000,()=>socket.destroy(new Error('Upgrade rejection timed out')));
     socket.on('error',reject);socket.on('data',chunk=>received+=chunk);socket.on('close',()=>resolve(received));
     socket.on('connect',()=>socket.write('GET //[ HTTP/1.1\\r\\nHost: localhost\\r\\nConnection: Upgrade\\r\\nUpgrade: websocket\\r\\nOrigin: '+origin+'\\r\\n\\r\\n'));
    });
    assert(response.startsWith('HTTP/1.1 400 '));
   }
   assert.equal((await fetch('http://127.0.0.1:'+port+'/v1/jobs')).status,403);
   const ws=new WebSocket('ws://127.0.0.1:'+port+'/live',{origin:'https://site.example'});
   try {
    const [message]=await once(ws,'message');assert.equal(JSON.parse(String(message)).type,'state');
   } finally {ws.terminate();await once(ws,'close');}
  } finally {await servers.close();commands.close();engine.close();store.close();}
 `,
    ],
    { encoding: 'utf8', timeout: 15000 },
  );
  assert.equal(probe.status, 0, probe.stderr || String(probe.error ?? 'Probe failed'));
});
test('public transport is read only, admin stays private, commands are acknowledged once', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gutta-api-')),
    store = new Store(join(dir, 'db.sqlite'));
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
  engine.connected = true;
  engine.ready = true;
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
    requestedBy: 'private-id',
  };
  const servers = await createServers(engine, commands, {
    key: 'test-key',
    origin: 'https://site.example',
    publicPort: 0,
    host: '127.0.0.1',
  });
  const publicPort = (servers.publicServer.address() as { port: number }).port,
    base = `http://127.0.0.1:${publicPort}`;
  try {
    assert.equal((await fetch(base + '/v1/jobs?diagnostics=1')).status, 403);
    assert.equal((await fetch(base + '/v1/state?authority=1')).status, 403);
    assert.equal(
      (
        await fetch(base + '/v1/state?authority=1', {
          headers: { Authorization: 'Bearer test-key' },
        })
      ).status,
      200,
    );
    const diagnostics = await fetch(base + '/v1/jobs?diagnostics=1', {
      headers: { Authorization: 'Bearer test-key' },
    });
    assert.equal(diagnostics.status, 200);
    assert.equal(((await diagnostics.json()) as { clients: number }).clients, 0);
    assert.equal('adminServer' in servers, false);
    // Removed dashboard paths stay unavailable even with valid bridge credentials.
    for (const [path, methods] of [
      ['/', ['GET']],
      ['/index.html', ['GET']],
      ['/app.js', ['GET']],
      ['/app.css', ['GET']],
      ['/api/session', ['GET', 'POST', 'DELETE']],
      ['/api/health', ['GET']],
      ['/api/state', ['GET']],
      ['/api/player', ['POST']],
      ['/api/settings', ['PUT']],
      ['/api/public-rooms', ['GET', 'DELETE']],
    ] as const) {
      for (const method of methods) {
        const response = await fetch(base + path, {
          method,
          headers: { Authorization: 'Bearer test-key', 'Content-Type': 'application/json' },
          ...(method === 'GET' ? {} : { body: '{}' }),
        });
        assert.equal(response.status, 404, method + ' ' + path);
        assert.equal(response.headers.get('set-cookie'), null);
      }
    }
    assert.equal((await fetch(base + '/health')).status, 200);
    const state = await fetch(base + '/v1/state');
    assert.equal(state.status, 200);
    assert(!(await state.text()).includes('private-id'));
    const input = {
      id: 'public:' + randomUUID(),
      scope: 'public',
      action: 'pause',
      playbackKey: 'core:entry',
    };
    assert.equal(
      (await fetch(base + '/v1/command', { method: 'POST', body: JSON.stringify(input) })).status,
      403,
    );
    const request = () =>
      fetch(base + '/v1/command', {
        method: 'POST',
        headers: { Authorization: 'Bearer test-key', 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      }).then((r) => r.json()) as Promise<{ id: string }>;
    const first = await request(),
      again = await request();
    assert.equal(first.id, again.id);
    assert.equal(store.jobs().length, 1);
    assert.equal(engine.paused, true);
    const blocked = await fetch(base + '/v1/command', {
      method: 'POST',
      headers: { Authorization: 'Bearer test-key' },
      body: JSON.stringify({ id: 'public:' + randomUUID(), scope: 'public', action: 'stop' }),
    });
    assert.equal(blocked.status, 403);
    const claims = {
      id: 'public:' + randomUUID(),
      scope: 'public',
      action: 'resume',
      playbackKey: 'core:entry',
      aud: 'gutta-krutt-core',
      exp: Date.now() + 30000,
    };
    const encoded = Buffer.from(JSON.stringify(claims)).toString('base64url'),
      ticket = encoded + '.' + createHmac('sha256', 'test-key').update(encoded).digest('base64url');
    const signed = () =>
      fetch(base + '/v1/ticket', {
        method: 'POST',
        headers: { Origin: 'https://site.example', 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticket }),
      });
    const executed = await signed();
    assert.equal(executed.status, 200);
    assert.equal(executed.headers.get('access-control-allow-origin'), 'https://site.example');
    assert.equal(
      ((await executed.json()) as { command: { status: string } }).command.status,
      'done',
    );
    await signed();
    assert.equal(store.jobs().length, 2);
    assert.equal(
      (
        await fetch(base + '/v1/ticket', {
          method: 'POST',
          headers: { Origin: 'https://evil.example' },
          body: JSON.stringify({ ticket }),
        })
      ).status,
      403,
    );
    const callRoom = (input: unknown, authorized = true) =>
      fetch(base + '/v1/rooms', {
        method: 'POST',
        headers: authorized
          ? { Authorization: 'Bearer test-key', 'Content-Type': 'application/json' }
          : {},
        body: JSON.stringify(input),
      });
    assert.equal((await callRoom({ operation: 'read', code: 'TESTROOM' }, false)).status, 403);
    const demo = {
      id: 'M7lc1UVf-VE',
      title: 'Room video',
      artist: 'Artist',
      image: '',
      duration: 100,
      live: false,
      embeddable: true,
    };
    await callRoom({
      operation: 'import',
      code: 'TESTROOM',
      name: 'Room',
      owner_hash: 'a'.repeat(64),
      state: { current: demo, queue: [], playing: false, position: 0 },
      version: 1,
      updated_at: Date.now(),
      expires_at: Date.now() + 60000,
    });
    const streams = await Promise.all(
      [1, 2].map(() =>
        fetch(base + '/events?room=TESTROOM', { headers: { Origin: 'https://site.example' } }),
      ),
    );
    const readers = streams.map((r) => r.body!.getReader());
    for (const reader of readers) {
      const frame = await reader.read();
      const raw = Buffer.from(frame.value!).toString();
      assert(raw.includes('"type":"room"'));
      assert(!raw.includes('ownerHash'));
    }
    const scheduled = await callRoom({
      operation: 'mutate',
      code: 'TESTROOM',
      action: 'play',
      version: 1,
      actorHash: 'a'.repeat(64),
    });
    const same = ((await scheduled.json()) as { room: RoomTimeline }).room;
    assert(same.startsAt !== undefined && same.startsAt > same.serverTime);
    for (const reader of readers) {
      const frame = await reader.read();
      const raw = Buffer.from(frame.value!).toString();
      assert(raw.includes('"version":2'));
      assert(raw.includes('"startsAt":' + same.startsAt));
      await reader.cancel();
    }
    const blockedStream = await fetch(base + '/events', {
      headers: { Origin: 'https://evil.example' },
    });
    assert.equal(blockedStream.status, 403);
    const liveStream = await fetch(base + '/events', {
      headers: { Origin: 'https://site.example' },
    });
    assert.equal(liveStream.status, 200);
    assert.equal(liveStream.headers.get('access-control-allow-origin'), 'https://site.example');
    const reader = liveStream.body!.getReader();
    const firstFrame = await reader.read();
    assert(String(Buffer.from(firstFrame.value!)).includes('data: {'));
    assert(!String(Buffer.from(firstFrame.value!)).includes('private-id'));
    await reader.cancel();
    const clock = await fetch(base + '/v1/clock', { headers: { Origin: 'https://site.example' } });
    assert.equal(clock.status, 200);
    assert(Number.isFinite(((await clock.json()) as { serverTime: number }).serverTime));
    const ws = new WebSocket(`ws://127.0.0.1:${publicPort}/live`, {
      origin: 'https://site.example',
    });
    const [message] = await once(ws, 'message');
    const frame = JSON.parse(String(message));
    assert.equal(frame.type, 'state');
    assert(!String(message).includes('private-id'));
    const pong = new Promise<[unknown]>((resolve, reject) => {
      const timer = setTimeout(() => {
        ws.off('message', receive);
        reject(new Error('Timed out waiting for pong'));
      }, 3000);
      const receive = (raw: unknown) => {
        if (JSON.parse(String(raw)).type === 'pong') {
          clearTimeout(timer);
          ws.off('message', receive);
          resolve([raw]);
        }
      };
      ws.on('message', receive);
    });
    ws.send(JSON.stringify({ type: 'ping', sent: 123 }));
    const [raw] = await pong;
    assert.equal(JSON.parse(String(raw)).sent, 123);
    const close = once(ws, 'close');
    ws.close();
    await close;
    const wrong = new WebSocket(`ws://127.0.0.1:${publicPort}/live`, {
      origin: 'https://evil.example',
    });
    await once(wrong, 'error');
    if (wrong.readyState !== WebSocket.CLOSED) await once(wrong, 'close');
    assert.equal(wrong.readyState, WebSocket.CLOSED);
  } finally {
    await servers.close();
    commands.close();
    engine.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the authenticated own-room bridge advances radio without a Discord connection', async (t) => {
  const originalFetch = globalThis.fetch;
  t.mock.method(
    globalThis,
    'fetch',
    async (target: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const url = new URL(
        typeof target === 'string' ? target : target instanceof URL ? target.href : target.url,
      );
      if (url.origin === 'https://www.youtube.com') {
        assert.equal(url.pathname, '/watch');
        return new Response(watchPage(url.searchParams.get('v')!));
      }
      return originalFetch(target, init);
    },
  );
  const dir = mkdtempSync(join(tmpdir(), 'gutta-room-radio-api-')),
    store = new Store(join(dir, 'db.sqlite'));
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
  const providers = new Providers(store, {}),
    engine = new Engine(store, providers, sink),
    commands = new Commands(engine);
  // This test covers the search stages; the related-song catalog knows no songs.
  providers.recommendations = new Recommendations(store, async () => Response.json({ data: [] }));
  const seed = {
    id: 'seed1234567',
    title: 'Syn Cole - Feel Good | Future House | NCS - Copyright Free',
    artist: 'NCS',
    image: '',
    duration: 200,
    live: false,
    embeddable: true,
  };
  let lookups = 0;
  providers.search = async (query, count, musicOnly) => {
    lookups++;
    assert(
      [
        'future house audio -"Feel Good"',
        'Syn Cole music audio',
        'Other Artist "Synthetic next" official music video',
      ].includes(query),
    );
    assert.equal(count, 20);
    assert.equal(musicOnly, true);
    return [
      {
        ...seed,
        id: 'next1234567',
        title: 'Other Artist - Synthetic next | Future House',
        entryId: 'synthetic',
      },
    ];
  };
  const servers = await createServers(engine, commands, {
    key: 'synthetic-key',
    origin: 'https://site.example',
    publicPort: 0,
    host: '127.0.0.1',
  });
  const base = `http://127.0.0.1:${(servers.publicServer.address() as { port: number }).port}`;
  const request = (input: unknown) =>
    fetch(base + '/v1/rooms', {
      method: 'POST',
      headers: { Authorization: 'Bearer synthetic-key', 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
  try {
    const imported = await request({
      operation: 'import',
      code: 'TESTROOM',
      name: 'Synthetic room',
      owner_hash: 'a'.repeat(64),
      state: { current: seed, queue: [], playing: true, position: 199 },
      version: 1,
      updated_at: Date.now(),
      expires_at: Date.now() + 60000,
    });
    assert.equal(imported.status, 200);
    const guest = await request({
      operation: 'mutate',
      code: 'TESTROOM',
      action: 'next',
      version: 1,
      actorHash: 'b'.repeat(64),
    });
    assert.equal(guest.status, 403);
    assert.equal(lookups, 0);
    const response = await request({
      operation: 'mutate',
      code: 'TESTROOM',
      action: 'next',
      version: 1,
      actorHash: 'a'.repeat(64),
    });
    assert.equal(response.status, 200);
    const { room } = (await response.json()) as { room: RoomTimeline };
    assert.equal(room.current?.id, 'next1234567');
    assert.equal(room.playing, true);
    assert.equal(room.version, 2);
    assert.equal(lookups, 3);
    assert.equal(engine.current, null);
    assert.equal(engine.connected, false);
    assert.equal(store.history(10).length, 0);
  } finally {
    await servers.close();
    commands.close();
    engine.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('reconciliation quarantine masks only the selected public guild, rejects authority and old public tickets, and preserves private state and audio', async () => {
  const { Guilds } = await import('../src/guilds.ts');
  const guildA = '111111111111111',
    guildB = '222222222222222';
  const guilds = new Guilds(guildA);
  const sessions = [guildA, guildB].map((id) => {
    const store = new Store(':memory:');
    let pauses = 0;
    const sink: Sink = {
      onIdle: null,
      onError: null,
      play() {},
      pause() {
        pauses++;
      },
      resume() {},
      stop() {},
      duration: () => 0,
      advancing: () => false,
      buffering: () => false,
    };
    const engine = new Engine(store, new Providers(store, {}), sink),
      commands = new Commands(engine);
    engine.connected = true;
    engine.ready = true;
    engine.current = {
      id: 'abcdefghijk',
      entryId: 'entry',
      title: 'Concert',
      artist: 'Artist',
      image: '',
      duration: 100,
      live: false,
      embeddable: true,
      concert: true,
    };
    const session = {
      id,
      name: 'Synthetic',
      roomCode: guilds.roomCode(id),
      engine,
      commands,
      bot: {} as never,
    };
    guilds.register(session);
    return { ...session, store, pauses: () => pauses };
  });
  const servers = await createServers(sessions[0].engine, sessions[0].commands, {
    key: 'synthetic-key',
    origin: 'https://site.example',
    publicPort: 0,
    host: '127.0.0.1',
    guilds,
  });
  const base = `http://127.0.0.1:${(servers.publicServer.address() as { port: number }).port}`;
  const auth = { Authorization: 'Bearer synthetic-key' };
  try {
    const claims = {
      id: 'public:' + randomUUID(),
      scope: 'public',
      guildId: guildA,
      action: 'pause',
      playbackKey: 'core:entry',
      aud: 'gutta-krutt-core',
      exp: Date.now() + 30000,
    };
    const encoded = Buffer.from(JSON.stringify(claims)).toString('base64url'),
      ticket =
        encoded + '.' + createHmac('sha256', 'synthetic-key').update(encoded).digest('base64url');
    sessions[0].store.set('bridge-reconciliation-block', true);
    assert.equal(
      (await fetch(base + '/v1/state?authority=1&guildId=' + guildA, { headers: auth })).status,
      409,
    );
    const publicState = (await (await fetch(base + '/v1/state?guildId=' + guildA)).json()) as {
      state: { online: boolean; ready: boolean; playing: boolean };
    };
    assert.equal(publicState.state.online, false);
    assert.equal(publicState.state.ready, false);
    assert.equal(publicState.state.playing, false);
    const privateState = (await (
      await fetch(base + '/v1/state?all=1&guildId=' + guildA, { headers: auth })
    ).json()) as { state: { playing: boolean } };
    assert.equal(privateState.state.playing, true);
    const other = (await (
      await fetch(base + '/v1/state?authority=1&guildId=' + guildB, { headers: auth })
    ).json()) as { state: { online: boolean; playing: boolean } };
    assert.equal(other.state.online, true);
    assert.equal(other.state.playing, true);
    const response = await fetch(base + '/v1/ticket', {
      method: 'POST',
      headers: { Origin: 'https://site.example', 'Content-Type': 'application/json' },
      body: JSON.stringify({ ticket }),
    });
    assert.equal(response.status, 409);
    assert.equal(sessions[0].store.jobs().length, 0);
    const stream = await fetch(base + '/events?guildId=' + guildA, {
      headers: { Origin: 'https://site.example' },
    });
    const reader = stream.body!.getReader();
    const frame = Buffer.from((await reader.read()).value!).toString();
    assert(frame.includes('"online":false'));
    assert(frame.includes('"playing":false'));
    await reader.cancel();
    const ws = new WebSocket(base.replace('http:', 'ws:') + '/live?guildId=' + guildA, {
      origin: 'https://site.example',
    });
    const [message] = await once(ws, 'message');
    const event = JSON.parse(String(message));
    assert.equal(event.state.online, false);
    assert.equal(event.state.ready, false);
    assert.equal(event.state.playing, false);
    ws.close();
    await once(ws, 'close');
    assert.equal(sessions[0].engine.paused, false);
    assert.equal(sessions[0].pauses(), 0);
    assert.equal(sessions[0].store.get('bridge-reconciliation-block', false), true);
  } finally {
    await servers.close();
    for (const session of sessions) {
      session.commands.close();
      session.engine.close();
      session.store.close();
    }
  }
});
import { watchPage } from './youtube-watch-fixture.ts';
