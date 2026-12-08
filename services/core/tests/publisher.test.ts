import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { Store } from '../src/store.ts';
import { Providers } from '../src/providers.ts';
import { Engine } from '../src/engine.ts';
import { Commands } from '../src/commands.ts';
import { Publisher } from '../src/publisher.ts';
import type { Sink } from '../src/audio.ts';
import type { PublicTrack } from '../src/types.ts';
import { deferred } from './deferred.ts';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const video: PublicTrack = {
  id: 'abcdefghijk',
  title: 'Synthetic concert',
  artist: 'Test artist',
  image: '',
  duration: 100,
  live: false,
  embeddable: true,
  concert: true,
};

function fixture() {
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
  clearInterval(engine.timer);
  const commands = new Commands(engine);
  return {
    store,
    engine,
    commands,
    close() {
      commands.close();
      engine.close();
      store.close();
    },
  };
}

test('publication ordering survives database reopen and refuses corrupt or exhausted counters', () => {
  const directory = mkdtempSync(join(tmpdir(), 'afterparty-publication-'));
  const file = join(directory, 'synthetic.sqlite');
  let store: Store | undefined;
  try {
    store = new Store(file);
    assert.equal(store.nextBridgeRevision(), 1);
    assert.equal(store.nextBridgeRevision(), 2);
    store.close();
    store = new Store(file);
    assert.equal(store.nextBridgeRevision(), 3);
    store.set('bridge-publication-revision', Number.MAX_SAFE_INTEGER);
    assert.throws(() => store!.nextBridgeRevision(), /invalid or exhausted/);
    store.set('bridge-publication-revision', -1);
    assert.throws(() => store!.nextBridgeRevision(), /invalid or exhausted/);
  } finally {
    store?.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('advancing positions reuse their checkpoint, while pause, seek, replacement and restart publish new intent', async (t) => {
  const f = fixture();
  let monotonic = 1000;
  t.mock.method(performance, 'now', () => monotonic);
  let snapshot = {
    ...f.engine.websiteSnapshot(),
    current: video,
    playing: true,
    sequence: 1,
    position: 10,
  };
  t.mock.method(f.engine, 'websiteSnapshot', () => ({ ...snapshot }));
  const sent: Array<{ bridgeRevision: number; checkpointRevision: number }> = [];
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)));
    return Response.json({ serverTime: Date.now(), commands: [] });
  });
  let publisher = new Publisher(f.engine, f.commands, 'https://synthetic.invalid', 'test-key');
  try {
    await setImmediate();
    monotonic += 5000;
    snapshot.position = 15;
    await publisher.sync();
    assert.deepEqual(
      sent.map((value) => [value.bridgeRevision, value.checkpointRevision]),
      [
        [1, 1],
        [2, 1],
      ],
    );
    snapshot = { ...snapshot, sequence: 2, playing: false };
    await publisher.sync();
    snapshot = { ...snapshot, sequence: 3, position: 42 };
    await publisher.sync();
    snapshot = { ...snapshot, sequence: 4, current: { ...video, id: 'bcdefghijkl' } };
    await publisher.sync();
    assert.deepEqual(
      sent.slice(2).map((value) => value.checkpointRevision),
      [3, 4, 5],
    );
    monotonic += 60000;
    await publisher.sync();
    assert.equal(
      sent.at(-1)?.checkpointRevision,
      5,
      'an idle publisher does not add minute checkpoints',
    );
    snapshot = { ...snapshot, sequence: 5, playing: true };
    await publisher.sync();
    monotonic += 60000;
    await publisher.sync();
    assert.equal(
      sent.at(-1)?.checkpointRevision,
      8,
      'active position is bounded by a minute checkpoint',
    );
    publisher.close();
    publisher = new Publisher(f.engine, f.commands, 'https://synthetic.invalid', 'test-key');
    await setImmediate();
    assert.equal(sent.at(-1)?.bridgeRevision, 9);
    assert.equal(
      sent.at(-1)?.checkpointRevision,
      9,
      'a new publisher always establishes a newer checkpoint',
    );
  } finally {
    publisher.close();
    f.close();
  }
});

test('publisher validates replies before acknowledging and keeps private music off the bridge', async (t) => {
  const f = fixture();
  let monotonic = 1000;
  t.mock.method(performance, 'now', () => monotonic);
  t.mock.method(console, 'warn', () => {});
  f.store.record('concert', video);
  f.store.record('private', { ...video, title: 'Private song', concert: false });
  f.store.job('result', { bridge: true });
  f.store.finishJob('result', 'done', 'Synthetic result');
  f.engine.current = {
    ...video,
    entryId: 'private-entry',
    title: 'Private song',
    concert: false,
    requestedBy: 'synthetic-private-requester',
  };
  f.engine.queue = [
    { ...video, entryId: 'concert-entry', requestedBy: 'synthetic-private-requester' },
  ];
  const requests: string[] = [];
  let reply: unknown = { commands: [] };
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
    requests.push(String(init.body));
    return Response.json(reply);
  });
  const publisher = new Publisher(f.engine, f.commands, 'https://synthetic.invalid', 'test-key', {
    guildId: 'synthetic-guild',
  });
  try {
    await setImmediate();
    assert.equal(publisher.running, false);
    assert.equal(requests.length, 1);
    assert.doesNotMatch(requests[0], /Private song|private-requester/);
    const sent = JSON.parse(requests[0]);
    assert.equal(sent.state.current, null);
    assert.equal(sent.state.queue.length, 1);
    assert.deepEqual(
      sent.events.map((event: { id: string }) => event.id),
      ['concert'],
    );
    assert.equal(f.store.events().length, 2);
    assert.equal(f.store.bridgeResults().length, 1);
    assert.equal(publisher.offset, 0);
    reply = { serverTime: Date.now(), commands: [] };
    monotonic += 5000;
    await publisher.sync();
    assert.equal(requests.length, 2);
    assert.equal(f.store.events().length, 0);
    assert.equal(f.store.bridgeResults().length, 0);
    assert.equal(f.store.history().length, 2);
  } finally {
    publisher.close();
    f.close();
  }
});

for (const malformed of [
  { serverTime: 1000 },
  { serverTime: '1000', commands: [] },
  { serverTime: 1000, commands: [{ id: 'synthetic', action: 'pause' }] },
  { serverTime: 1000, commands: [null] },
])
  test(
    'malformed bridge response cannot mark history as sent: ' + JSON.stringify(malformed),
    async (t) => {
      const f = fixture();
      f.store.record('concert', video);
      t.mock.method(console, 'warn', () => {});
      t.mock.method(globalThis, 'fetch', async () => Response.json(malformed));
      const execute = t.mock.method(f.commands, 'execute', async () => 'Unexpected');
      const publisher = new Publisher(
        f.engine,
        f.commands,
        'https://synthetic.invalid',
        'test-key',
      );
      try {
        await setImmediate();
        assert.equal(f.store.events().length, 1);
        assert.equal(f.store.jobs().length, 0);
        assert.equal(execute.mock.callCount(), 0);
      } finally {
        publisher.close();
        f.close();
      }
    },
  );

for (const localTime of [400000, 1600000])
  test(`bridge command expiry uses the website clock with host time ${localTime}`, async (t) => {
    const f = fixture();
    t.mock.method(Date, 'now', () => localTime);
    t.mock.method(performance, 'now', () => 1000);
    const calls: { id: unknown; scope: unknown }[] = [];
    t.mock.method(f.commands, 'execute', async (input: Record<string, unknown>, scope: string) => {
      calls.push({ id: input.id, scope });
      return 'Applied once';
    });
    const jobs = [
      { id: 'public:valid', action: 'pause', expiresAt: 1030000 },
      { id: 'expired', action: 'pause', expiresAt: 999999 },
    ];
    t.mock.method(globalThis, 'fetch', async () =>
      Response.json({ serverTime: 1000000, commands: jobs }),
    );
    const publisher = new Publisher(f.engine, f.commands, 'https://synthetic.invalid', 'test-key');
    try {
      await setImmediate();
      assert.deepEqual(calls, [{ id: 'public:valid', scope: 'public' }]);
      assert.equal(f.store.jobs().find((job) => job.id === 'public:valid')?.status, 'done');
      assert.equal(f.store.jobs().find((job) => job.id === 'expired')?.status, 'failed');
      assert.equal(publisher.offset, 1000000 - localTime);
      await publisher.sync();
      assert.equal(calls.length, 1, 'a retried bridge response must not execute the job again');
    } finally {
      publisher.close();
      f.close();
    }
  });

test('publisher coalesces changes, sends one request at a time and backs off failed requests', async (t) => {
  const f = fixture();
  let monotonic = 1000;
  t.mock.method(performance, 'now', () => monotonic);
  t.mock.method(console, 'warn', () => {});
  const first = deferred<Response>();
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    if (++calls === 1) return first.promise;
    throw new Error('Synthetic outage');
  });
  const publisher = new Publisher(f.engine, f.commands, 'https://synthetic.invalid', 'test-key');
  try {
    for (let i = 0; i < 100; i++) f.engine.changed();
    await publisher.sync();
    assert.equal(calls, 1);
    first.reject(new Error('Synthetic outage'));
    await setImmediate();
    for (const delay of [5000, 10000, 20000, 30000, 30000]) {
      for (let i = 0; i < 100; i++) f.engine.changed();
      const before: number = calls;
      monotonic += delay - 1;
      await publisher.sync();
      assert.equal(calls, before, 'changes must respect the retry delay');
      monotonic++;
      await publisher.sync();
      assert.equal(calls, before + 1);
    }
  } finally {
    publisher.close();
    f.close();
  }
});

test('bridge sampling recovers when the host wall clock changes during a request', async (t) => {
  const f = fixture();
  let wallClock = 1000000;
  let monotonic = 1000;
  t.mock.method(Date, 'now', () => wallClock);
  t.mock.method(performance, 'now', () => monotonic);
  const samples: number[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
    samples.push(JSON.parse(String(init.body)).sampledAt);
    if (samples.length === 1) {
      monotonic += 200;
      wallClock += 300200;
      return Response.json({ serverTime: 1000100, commands: [] });
    }
    return Response.json({ serverTime: 1000200, commands: [] });
  });
  const publisher = new Publisher(f.engine, f.commands, 'https://synthetic.invalid', 'test-key');
  try {
    await setImmediate();
    assert.equal(publisher.offset, -300000);
    await publisher.sync();
    assert.deepEqual(samples, [1000000, 1000200]);
  } finally {
    publisher.close();
    f.close();
  }
});

test('closing the publisher aborts its request and ignores a late reply after the database closes', async (t) => {
  const f = fixture();
  const response = deferred<Response>();
  let signal: AbortSignal | null | undefined;
  t.mock.method(globalThis, 'fetch', (_url: unknown, init: RequestInit) => {
    signal = init.signal;
    return response.promise;
  });
  const execute = t.mock.method(f.commands, 'execute', async () => 'Unexpected');
  const acknowledge = t.mock.method(f.store, 'acknowledge');
  const publisher = new Publisher(f.engine, f.commands, 'https://synthetic.invalid', 'test-key');
  assert.equal(signal?.aborted, false);
  publisher.close();
  assert.equal(signal?.aborted, true);
  f.close();
  response.resolve(
    Response.json({
      serverTime: Date.now(),
      commands: [{ id: 'late', action: 'pause', expiresAt: Date.now() + 30000 }],
    }),
  );
  await setImmediate();
  assert.equal(execute.mock.callCount(), 0);
  assert.equal(acknowledge.mock.callCount(), 0);
  assert.equal(publisher.running, false);
});

test('a command that finishes after publisher closure does not write to a closed database', async (t) => {
  const f = fixture();
  const result = deferred<string>();
  t.mock.method(f.commands, 'execute', () => result.promise);
  const finish = t.mock.method(f.store, 'finishJob');
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      serverTime: Date.now(),
      commands: [{ id: 'pending', action: 'pause', expiresAt: Date.now() + 30000 }],
    }),
  );
  const publisher = new Publisher(f.engine, f.commands, 'https://synthetic.invalid', 'test-key');
  await setImmediate();
  assert.equal(f.store.jobs()[0]?.status, 'processing');
  publisher.close();
  f.close();
  result.resolve('Finished after shutdown');
  await setImmediate();
  assert.equal(finish.mock.callCount(), 0);
});

test('terminal reconciliation persists across publishers and restart without allocating, acknowledging or changing audio', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'afterparty-reconciliation-'));
  const file = join(directory, 'core.sqlite');
  const f = fixture();
  f.store.close();
  f.engine.store = new Store(file);
  let calls = 0;
  t.mock.method(console, 'warn', () => {});
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    return Response.json(
      { code: 'bridge_reconciliation_required', error: 'Reconcile first' },
      { status: 409 },
    );
  });
  const checkpoint = t.mock.method(f.engine, 'checkpoint');
  const stop = t.mock.method(f.engine, 'stop');
  f.engine.store.record('pending', video);
  let publisher = new Publisher(
    f.engine,
    f.commands,
    'https://synthetic.invalid',
    'synthetic-key',
    { presenceCapability: 'core-authority-v1' },
  );
  try {
    await setImmediate();
    assert.equal(f.engine.store.get('bridge-reconciliation-block', false), true);
    assert.equal(f.engine.store.get('bridge-publication-revision', 0), 1);
    assert.equal(f.engine.store.events().length, 1);
    for (let i = 0; i < 10; i++) {
      publisher.changed();
      await publisher.sync();
    }
    publisher.close();
    f.engine.store.close();
    f.engine.store = new Store(file);
    publisher = new Publisher(f.engine, f.commands, 'https://synthetic.invalid', 'synthetic-key', {
      presenceCapability: 'core-authority-v1',
    });
    await setImmediate();
    await publisher.sync();
    assert.equal(calls, 1);
    assert.equal(f.engine.store.get('bridge-publication-revision', 0), 1);
    assert.equal(stop.mock.callCount(), 0);
    assert.equal(checkpoint.mock.callCount(), 0);
  } finally {
    publisher.close();
    f.commands.close();
    f.engine.close();
    f.engine.store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('closing during terminal reply parsing cannot write a reconciliation block to a closed database', async (t) => {
  const f = fixture();
  const parsed = deferred<{ code: string }>();
  const response = Response.json({}, { status: 409 });
  t.mock.method(response, 'json', () => parsed.promise);
  t.mock.method(globalThis, 'fetch', async () => response);
  const publisher = new Publisher(
    f.engine,
    f.commands,
    'https://synthetic.invalid',
    'synthetic-key',
  );
  await setImmediate();
  publisher.close();
  f.close();
  parsed.resolve({ code: 'bridge_reconciliation_required' });
  await setImmediate();
  assert.equal(publisher.running, false);
});
