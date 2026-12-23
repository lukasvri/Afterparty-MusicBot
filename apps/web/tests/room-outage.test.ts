// The real room client in virtual time, against a room whose Core goes away and comes back.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import type { Room } from '../../../lib/types.ts';
import { ROOM_ANSWER_MS } from '../../../services/core/src/protocol.ts';
import type { RoomClientState } from '../src/lib/rooms/room-client.ts';

// The shared browser helper predates Node's explicit TypeScript extensions.
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith('/lib/browser-api.ts') && specifier === './browser-storage')
      return next('./browser-storage.ts', context);
    return next(specifier, context);
  },
});
const { createRoomClient } = await import('../src/lib/rooms/room-client.ts');
hook.deregister();

/** `silent`: the machine with Core is gone, so nothing answers and nothing closes either. */
type Failure = 'core' | 'silent' | 'network' | 401 | 403 | 404 | 429 | 503;
class Source {
  readyState = 0;
  listeners: Record<string, (event?: unknown) => void> = {};
  addEventListener(name: string, listener: (event?: unknown) => void) {
    this.listeners[name] = listener;
  }
  close() {
    this.readyState = 2;
  }
}

function outage(frames = 370) {
  const start = 1_000_000;
  let time = start,
    order = 0;
  let timers: { at: number; id: number; run: () => void }[] = [];
  const set = (run: () => void, ms = 0) => {
    timers.push({ at: time + Math.max(0, ms), id: ++order, run });
    return order;
  };
  const clear = (id: number) => {
    timers = timers.filter((timer) => timer.id !== id);
  };
  const wait = (ms: number) => new Promise<void>((resolve) => set(resolve, ms));
  const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
  const LATENCY = 40;
  let failure: Failure | null = null,
    epoch = 'epoch-one',
    playing = true,
    version = 1,
    writes = 0,
    reads = 0;
  const snapshot = (): Room => ({
    code: 'ROOM0001',
    name: 'Synthetic room',
    current: {
      id: 'current0001',
      title: 'Synthetic song',
      artist: 'Synthetic artist',
      duration: 7200,
      image: '',
      live: false,
      embeddable: true,
    },
    queue: [],
    playing,
    position: playing ? (time - start) / 1000 : 5,
    version,
    serverTime: time,
    viewers: 2,
    isHost: true,
    isOwner: true,
    expiresAt: start + 1e9,
    playbackKey: 'one',
    syncSource: 'live',
    syncEpoch: epoch,
    syncValidForMs: 5000,
  });
  const sources = new Set<Source>();
  const send = (source: Source) => {
    const data = JSON.stringify({ type: 'room', room: snapshot() });
    set(() => source.readyState === 1 && source.listeners.message?.({ data }), LATENCY);
  };
  const beat = () => {
    if (!failure) for (const source of sources) send(source);
    set(beat, 1000);
  };
  set(beat, frames);
  const saved = new Map<string, string>();
  const client = createRoomClient({
    request: async <T>(_path: string, init: RequestInit = {}) => {
      if (init.method === 'POST') writes++;
      else reads++;
      await wait(LATENCY * 2);
      // The website gives up waiting for Core before it says that nobody answered.
      const unanswered = failure === 'silent';
      if (unanswered) await wait(ROOM_ANSWER_MS);
      if (failure === 'network') throw new TypeError('Failed to fetch');
      if (failure === 'core' || unanswered)
        throw Object.assign(new Error('Synthetic outage'), { status: 503, code: 'CORE_OFFLINE' });
      if (failure) throw Object.assign(new Error('Synthetic refusal'), { status: failure });
      return snapshot() as T;
    },
    clockRequest: async () => {
      await wait(LATENCY * 2);
      if (failure === 'silent') await wait(5000);
      return failure
        ? new Response('{}', { status: 502 })
        : Response.json({ serverTime: time - LATENCY });
    },
    eventSource: () => {
      const source = new Source();
      set(() => {
        if (source.readyState === 2 || failure === 'silent') return;
        if (failure) {
          source.readyState = 2;
          source.listeners.error?.();
          return;
        }
        source.readyState = 1;
        sources.add(source);
        source.listeners.open?.();
        send(source);
      }, LATENCY * 2);
      return source as unknown as EventSource;
    },
    storage: {
      get: (key) => saved.get(key) ?? null,
      set: (key, value) => {
        saved.set(key, value);
        return true;
      },
    },
    now: () => time,
    wallNow: () => time,
    setTimeout: set as unknown as typeof setTimeout,
    clearTimeout: clear as unknown as typeof clearTimeout,
  });
  let state!: RoomClientState;
  client.subscribe((next) => {
    state = next;
  });
  return {
    client,
    get state() {
      return state;
    },
    get writes() {
      return writes;
    },
    get reads() {
      return reads;
    },
    /** How far the video is from the shared clock, in milliseconds. */
    get drift() {
      return Math.abs(client.playback()!.position * 1000 - (time - start));
    },
    pause() {
      playing = false;
      version++;
    },
    fail(kind: Failure) {
      failure = kind;
      if (kind === 'silent') return;
      for (const source of sources) {
        source.readyState = 2;
        source.listeners.error?.();
      }
      sources.clear();
    },
    restart() {
      failure = null;
      epoch = 'epoch-two';
    },
    /** Moves time on, and answers how many milliseconds of it were silent. */
    async run(ms: number) {
      let silent = 0;
      for (const until = time + ms; time < until;) {
        const step = Math.min(until, time + 50);
        for (;;) {
          timers.sort((a, b) => a.at - b.at || a.id - b.id);
          if (!timers.length || timers[0].at > step) break;
          const timer = timers.shift()!;
          time = timer.at;
          timer.run();
          await settle();
        }
        time = step;
        if (!client.playback()?.playing) silent += 50;
      }
      return silent;
    },
  };
}
async function joined(frames?: number) {
  const f = outage(frames);
  void f.client.join('ROOM0001');
  await f.run(20000);
  assert.equal(f.state.connection, 'connected');
  assert.equal(await f.run(5000), 0);
  return f;
}

for (const seconds of [3, 8, 15, 30, 60, 110])
  test(`the music plays through ${seconds} seconds without Core, and controls wait`, async () => {
    // A restart can come at any moment between two reads.
    for (const phase of [0, 1300, 2600, 3900, 4900]) {
      const f = await joined();
      await f.run(phase);
      f.fail('core');
      assert.equal(await f.run(seconds * 1000), 0, `silence, phase ${phase}`);
      assert.equal(f.state.coasting, true);
      assert.notEqual(f.state.connection, 'connected');
      assert.equal(f.state.error, '');
      assert(f.drift < 100, `${f.drift} ms from the shared clock`);
      assert.equal(await f.client.control('pause'), false);
      assert.equal(await f.client.add('newtrack001'), false);
      assert.equal(f.writes, 0);
      f.restart();
      assert.equal(await f.run(20000), 0, 'the return is silent too');
      assert.equal(f.state.coasting, false);
      assert.equal(f.state.connection, 'connected');
      assert.equal(f.state.room?.syncEpoch, 'epoch-two');
      assert(f.drift < 100);
      f.client.destroy();
    }
  });

test('the music plays through an outage in which nothing answers', async () => {
  // The devices of a room start their reads at any moment between two frames.
  for (const frames of [90, 370, 650, 930])
    for (let phase = 0; phase < 5000; phase += 100) {
      const f = await joined(frames);
      await f.run(phase);
      f.fail('silent');
      assert.equal(await f.run(20000), 0, `silence, frames ${frames}, phase ${phase}`);
      assert.equal(f.state.coasting, true);
      assert.equal(f.state.error, '');
      f.restart();
      assert.equal(await f.run(20000), 0, 'the return is silent too');
      assert.equal(f.state.connection, 'connected');
      assert(f.drift < 100);
      f.client.destroy();
    }
});

test('a room whose frames arrive reads its access every five seconds, not more often', async () => {
  const f = await joined();
  const before = f.reads;
  await f.run(60000);
  assert(f.reads - before <= 13, `${f.reads - before} reads in a minute`);
  f.client.destroy();
});

test('two minutes without Core is the limit, and a longer outage never starts it again', async () => {
  const f = await joined();
  f.fail('core');
  assert.equal(await f.run(119000), 0);
  // A device that also loses its own network for a moment gets no new two minutes.
  await f.run(5000);
  assert.equal(await f.run(60000), 60000);
  assert.equal(f.state.coasting, false);
  assert.equal(f.state.connection, 'reconnecting');
  assert.notEqual(f.state.error, '');
  f.restart();
  await f.run(3000);
  assert.equal(f.state.connection, 'connected');
  assert.equal(await f.run(10000), 0);
  // The next outage is a new one.
  f.fail('core');
  assert.equal(await f.run(60000), 0);
  f.client.destroy();
});

test('losing the own network in an outage stops the music and does not renew the limit', async () => {
  const f = await joined();
  f.fail('core');
  assert.equal(await f.run(100000), 0);
  f.fail('network');
  await f.run(2000);
  assert.equal(await f.run(3000), 3000);
  f.fail('core');
  await f.run(2000);
  assert.equal(await f.run(5000), 0);
  await f.run(20000);
  assert.equal(await f.run(30000), 30000);
  f.client.destroy();
});

for (const failure of ['network', 401, 403, 404, 429, 503] as const)
  test(`${failure} is not Core being away, and stops the music as before`, async () => {
    const f = await joined();
    f.fail(failure);
    await f.run(7000);
    assert.equal(f.state.coasting, false);
    assert.equal(await f.run(10000), 10000);
    f.client.destroy();
  });

test('a read limit that many devices at one address share does not end the coast', async () => {
  const f = await joined();
  f.fail('core');
  assert.equal(await f.run(45000), 0);
  f.fail(429);
  assert.equal(await f.run(15000), 0);
  assert.equal(f.state.coasting, true);
  assert.equal(f.state.error, '');
  assert.equal(await f.client.control('pause'), false);
  f.restart();
  assert.equal(await f.run(20000), 0);
  assert.equal(f.state.connection, 'connected');
  // It keeps the coast that runs, and gives no new two minutes.
  f.fail('core');
  assert.equal(await f.run(100000), 0);
  f.fail(429);
  await f.run(25000);
  assert.equal(await f.run(20000), 20000);
  assert.notEqual(f.state.error, '');
  f.client.destroy();
});

test('access lost during an outage stops at once', async () => {
  const f = await joined();
  f.fail('core');
  assert.equal(await f.run(10000), 0);
  f.fail(403);
  await f.run(1500);
  assert.equal(await f.run(5000), 5000);
  f.client.destroy();
});

test('a room that was paused stays paused through an outage', async () => {
  const f = await joined();
  f.pause();
  await f.run(6000);
  f.fail('core');
  assert.equal(await f.run(30000), 30000);
  assert.equal(f.client.playback()?.position, 5);
  f.restart();
  assert.equal(await f.run(10000), 10000);
  f.client.destroy();
});
