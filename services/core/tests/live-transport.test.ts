import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ServerResponse } from 'node:http';
import { Store } from '../src/store.ts';
import { Providers } from '../src/providers.ts';
import { Engine } from '../src/engine.ts';
import { Commands } from '../src/commands.ts';
import { createServers } from '../src/server.ts';
import { ROOM_LEASE_MS } from '../src/protocol.ts';
import type { Sink } from '../src/audio.ts';
import type { PublicState, Track } from '../src/types.ts';

test('live streams send five periodic snapshots in five seconds and publish controls immediately', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let elapsed = 0;
  t.mock.method(performance, 'now', () => elapsed);
  const wallClock = 1000000;
  t.mock.method(Date, 'now', () => wallClock + elapsed);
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
  const engine = new Engine(store, new Providers(store, {}), sink);
  // Drive clock ticks explicitly, independently from audio and wall-clock time.
  clearInterval(engine.timer);
  const commands = new Commands(engine);
  const video: Track = {
    id: 'abcdefghijk',
    entryId: 'synthetic-entry',
    title: 'Synthetic video',
    artist: 'Synthetic artist',
    image: '',
    duration: 100,
    live: false,
    embeddable: true,
    concert: true,
    requestedBy: 'private-test-identity',
  };
  engine.connected = true;
  engine.current = video;
  const servers = await createServers(engine, commands, {
    key: 'synthetic-key',
    origin: 'https://site.example',
    publicPort: 0,
    host: '127.0.0.1',
  });
  const port = (servers.publicServer.address() as { port: number }).port;
  const request = (input: unknown) =>
    fetch(`http://127.0.0.1:${port}/v1/rooms`, {
      method: 'POST',
      headers: { Authorization: 'Bearer synthetic-key', 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
  const readers: ReadableStreamDefaultReader<Uint8Array>[] = [];
  try {
    const imported = await request({
      operation: 'import',
      code: 'TESTROOM',
      name: 'Synthetic room',
      owner_hash: 'a'.repeat(64),
      state: { current: video, queue: [], playing: false, position: 0, radio: false },
      version: 1,
      updated_at: Date.now(),
      expires_at: Date.now() + 60000,
    });
    assert.equal(imported.status, 200);
    await imported.json();
    const responses = new Map<string, ServerResponse>();
    servers.publicServer.on('request', (req, res) => responses.set(req.url!, res));
    const open = async (path: string) => {
      const stream = await fetch(`http://127.0.0.1:${port}${path}`, {
        headers: { Origin: 'https://site.example' },
      });
      assert.equal(stream.status, 200);
      const reader = stream.body!.getReader();
      readers.push(reader);
      const first = Buffer.from((await reader.read()).value!).toString();
      const response = responses.get(path);
      assert(response);
      return { first, write: t.mock.method(response, 'write') };
    };
    const { write } = await open('/events?room=TESTROOM');
    const { first, write: send } = await open('/events');
    assert.doesNotMatch(first, /private-test-identity/);
    const frame = (call: { arguments: unknown[] }) =>
      JSON.parse(String(call.arguments[0]).slice(6));
    const sentState = () => frame(send.mock.calls.at(-1)!).state as PublicState;

    // Count actual transport writes while simulating the same ten engine ticks
    // per second as production. This excludes initial connection snapshots.
    for (let i = 0; i < 50; i++) {
      elapsed += 100;
      t.mock.timers.tick(100);
      engine.emit('clock');
    }
    assert.equal(send.mock.callCount(), 5);
    assert.equal(write.mock.callCount(), 5);
    assert.equal(sentState().serverTime, wallClock + 5000);
    for (const call of send.mock.calls)
      assert.doesNotMatch(String(call.arguments[0]), /private-test-identity/);
    for (const call of write.mock.calls) {
      const frame = JSON.parse(String(call.arguments[0]).slice(6));
      assert.equal(frame.room.syncValidForMs, ROOM_LEASE_MS);
      assert.equal(frame.room.position, 0);
    }

    engine.pause();
    assert.equal(send.mock.callCount(), 6, 'pause must not wait for a periodic tick');
    assert.equal(sentState().playing, false);
    engine.loading = true;
    engine.emit('clock');
    assert.equal(send.mock.callCount(), 7, 'buffering transitions must be immediate');
    assert.equal(sentState().buffering, true);
    engine.loading = false;
    engine.emit('clock');
    assert.equal(send.mock.callCount(), 8);
    assert.equal(sentState().buffering, false);

    const changed = await request({
      operation: 'mutate',
      code: 'TESTROOM',
      action: 'play',
      version: 1,
      actorHash: 'a'.repeat(64),
    });
    assert.equal(changed.status, 200);
    const payload = (await changed.json()) as { room: { startsAt: number; serverTime: number } };
    assert.equal(write.mock.callCount(), 6, 'room controls must not wait for a periodic tick');
    assert.equal(payload.room.startsAt, Date.now() + 1500);
    assert.equal(payload.room.serverTime, Date.now());
  } finally {
    for (const reader of readers) await reader.cancel();
    await servers.close();
    commands.close();
    engine.close();
    store.close();
  }
});
