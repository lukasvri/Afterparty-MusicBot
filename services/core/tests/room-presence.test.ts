import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { Commands } from '../src/commands.ts';
import { Engine } from '../src/engine.ts';
import { Providers } from '../src/providers.ts';
import { createServers } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { ROOM_WAIT_MS, Rooms } from '../src/rooms.ts';
import { fixtureRadioOwner } from './radio-content-fixture.ts';
import type { RoomTimeline } from '../src/protocol.ts';
import type { Sink } from '../src/audio.ts';

const origin = 'https://site.example';
const song = (id: string) => ({
  id,
  title: `Synthetic - ${id}`,
  artist: 'Synthetic',
  image: '',
  duration: 200,
  live: false,
  embeddable: true,
});
const MINUTE = 60000,
  HOUR = 60 * MINUTE;
/** A room on a clock the test moves. Radio always finds a new song. */
function waiting(t: TestContext, state: object = {}) {
  const store = new Store(':memory:');
  const f = { now: 10 * HOUR, devices: 1, lookups: 0 };
  const open = () => {
    const rooms = fixtureRadioOwner(new Rooms(store, () => f.now));
    rooms.devices = () => f.devices;
    rooms.search = async () => [
      {
        ...song(`radio${String(++f.lookups).padStart(6, '0')}`),
        title: `Artist ${f.lookups} - Tune ${f.lookups} | House`,
        artist: `Artist ${f.lookups}`,
        genres: ['house'],
      },
    ];
    return rooms;
  };
  const rooms = open();
  rooms.import({
    code: 'TESTROOM',
    name: 'Room',
    owner_hash: 'a'.repeat(64),
    state: {
      current: { ...song('current0001'), genres: ['house'] },
      queue: [],
      playing: true,
      position: 0,
      ...state,
    },
    version: 1,
    updated_at: f.now,
    expires_at: f.now + 48 * HOUR,
  });
  t.after(() => {
    rooms.dispose();
    store.close();
  });
  return {
    ...f,
    f,
    rooms,
    store,
    open,
    /** Time passes in steps of ten seconds, as Core's own checks see it. */
    async pass(ms: number, on = rooms) {
      for (const end = f.now + ms; f.now < end;) {
        f.now += 10000;
        await on.tick();
      }
    },
  };
}

test('radio stops choosing ten minutes after the last person left, and goes on when one returns', async (t) => {
  const { f, rooms, pass } = waiting(t);
  await pass(HOUR);
  const watched = f.lookups;
  assert(watched > 10, 'radio plays on while somebody is there');
  f.devices = 0;
  rooms.touch('TESTROOM');
  await pass(ROOM_WAIT_MS - 10000);
  assert(f.lookups > watched, 'a room that lost its people a moment ago plays on');
  await pass(5 * MINUTE);
  const { version, current } = rooms.snapshot('TESTROOM'),
    held = f.lookups;
  await pass(12 * HOUR);
  assert.equal(f.lookups, held, 'nothing is looked up for an empty room');
  assert.equal(rooms.snapshot('TESTROOM').version, version);
  assert.equal(rooms.snapshot('TESTROOM').current?.id, current?.id);
  f.devices = 1;
  await rooms.tick();
  assert.notEqual(rooms.snapshot('TESTROOM').current?.id, current?.id);
  assert.equal(rooms.snapshot('TESTROOM').playing, true);
});

test('losing the stream for five minutes changes nothing', async (t) => {
  const { f, rooms, pass } = waiting(t);
  await pass(HOUR);
  f.devices = 0;
  rooms.touch('TESTROOM');
  const before = f.lookups;
  await pass(5 * MINUTE);
  f.devices = 1;
  await pass(5 * MINUTE);
  assert(f.lookups >= before + 2);
});

test('a device that only polls keeps the radio going', async (t) => {
  const { f, rooms, pass } = waiting(t);
  f.devices = 0;
  for (let i = 0; i < 24; i++) {
    rooms.touch('TESTROOM');
    await pass(5 * MINUTE);
  }
  assert(f.lookups > 20);
});

test('songs people chose play to the end of the queue with nobody there', async (t) => {
  const chosen = Array.from({ length: 12 }, (_, i) => song(`chosen${String(i).padStart(5, '0')}`));
  const { f, rooms, pass } = waiting(t, { queue: chosen });
  f.devices = 0;
  await pass(2 * HOUR);
  const state = rooms.snapshot('TESTROOM');
  assert.equal(state.current?.id, 'chosen00011');
  assert.equal(state.queue.length, 0);
  assert.equal(f.lookups, 0);
  assert.equal(state.playing, true, 'the radio is waiting, it has not ended');
});

test('with radio off an unwatched room ends as before', async (t) => {
  const { f, rooms, pass } = waiting(t, { radio: false });
  f.devices = 0;
  await pass(HOUR);
  assert.equal(rooms.snapshot('TESTROOM').current, null);
});

test('a restart of Core gives every room the full ten minutes', async (t) => {
  const { f, rooms, open, pass } = waiting(t);
  f.devices = 0;
  await pass(HOUR);
  const held = f.lookups;
  rooms.dispose();
  const again = open();
  t.after(() => again.dispose());
  await pass(9 * MINUTE, again);
  const resumed = f.lookups;
  assert(resumed > held);
  await pass(10 * MINUTE, again);
  const stopped = f.lookups;
  await pass(HOUR, again);
  assert.equal(f.lookups, stopped);
});

test('rooms that have ended leave the database, playing or not', async (t) => {
  const { f, rooms, store } = waiting(t);
  const rows = () => Number(store.db.prepare('SELECT count(*) AS n FROM video_rooms').get()!.n);
  const add = (code: string, playing: boolean, hours: number) =>
    rooms.import({
      code,
      name: 'Room',
      owner_hash: 'a'.repeat(64),
      state: { current: song('current0001'), queue: [], playing, position: 0 },
      version: 1,
      updated_at: f.now,
      expires_at: f.now + hours * HOUR,
    });
  add('PAUSED01', false, 1);
  add('PLAYING1', true, 1);
  await rooms.tick();
  assert.equal(rows(), 3);
  f.now += 2 * HOUR;
  await rooms.tick();
  assert.equal(rows(), 1);
  assert.equal(rooms.snapshot('TESTROOM').code, 'TESTROOM');
});

/** Every write is refused until the returned function is called. */
function fillDisk(t: TestContext, store: Store) {
  t.mock.method(console, 'warn', () => {});
  const prepare = store.prepare.bind(store);
  const full = t.mock.method(store, 'prepare', (sql: string) => {
    if (!/^\s*(INSERT|DELETE|UPDATE)/.test(sql)) return prepare(sql);
    throw Object.assign(new Error('database or disk is full'), { errcode: 13 });
  });
  return () => full.mock.restore();
}

test('a full disk does not stop the next song, and the room is saved when there is space', async (t) => {
  const { f, rooms, store, open } = waiting(t, {
    queue: [song('chosen00001'), song('chosen00002')],
  });
  const makeSpace = fillDisk(t, store);
  f.now += 201000;
  await rooms.tick();
  assert.equal(rooms.snapshot('TESTROOM').current?.id, 'chosen00001');
  const { version } = rooms.snapshot('TESTROOM');
  await rooms.tick();
  assert.equal(rooms.snapshot('TESTROOM').version, version, 'it moved on once');
  // A person still hears that a press was not kept, and it changes nothing.
  const pause = { action: 'pause', version, actorHash: 'a'.repeat(64) };
  assert.throws(() => rooms.mutate('TESTROOM', pause), /disk is full/);
  assert.equal(rooms.snapshot('TESTROOM').playing, true);
  f.now += 202000;
  await rooms.tick();
  assert.equal(rooms.snapshot('TESTROOM').current?.id, 'chosen00002');
  makeSpace();
  const later = rooms.snapshot('TESTROOM').version;
  rooms.mutate('TESTROOM', { ...pause, version: later });
  const again = open();
  t.after(() => again.dispose());
  assert.equal(again.snapshot('TESTROOM').current?.id, 'chosen00002');
  assert.equal(again.snapshot('TESTROOM').playing, false);
  rooms.close('TESTROOM');
  assert.throws(() => rooms.snapshot('TESTROOM'), /Room not found/);
});

test('a room that moved on while the disk was full is saved without another change', async (t) => {
  for (const when of ['while it plays on', 'when Core stops'] as const)
    await t.test(when, async (each) => {
      const { f, rooms, store, open, pass } = waiting(each, {
        radio: false,
        queue: [song('chosen00001'), { ...song('longset0001'), duration: 7200 }],
      });
      const makeSpace = fillDisk(each, store);
      await pass(8 * MINUTE);
      const { version, current, position } = rooms.snapshot('TESTROOM');
      assert.equal(current?.id, 'longset0001');
      makeSpace();
      if (when === 'while it plays on') await pass(HOUR);
      else rooms.dispose();
      const again = open();
      each.after(() => again.dispose());
      const saved = again.snapshot('TESTROOM');
      assert.equal(saved.current?.id, 'longset0001');
      assert.equal(saved.version, version);
      assert.equal(saved.position, position + (when === 'while it plays on' ? 3600 : 0));
      // The disk is not written for a room that is already saved.
      const writes = each.mock.method(rooms, 'save');
      await pass(MINUTE);
      assert.equal(writes.mock.callCount(), 0);
      assert.equal(f.lookups, 0);
    });
});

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
  const servers = await createServers(engine, commands, {
    key: 'synthetic-key',
    origin,
    publicPort: 0,
    host: '127.0.0.1',
  });
  const base = `http://127.0.0.1:${(servers.publicServer.address() as AddressInfo).port}`;
  const open = new Set<AbortController>();
  t.after(async () => {
    for (const stream of open) stream.abort();
    await servers.close();
    commands.close();
    engine.close();
    store.close();
  });
  const room = async (input: object) => {
    const response = await fetch(base + '/v1/rooms', {
      method: 'POST',
      headers: { Authorization: 'Bearer synthetic-key' },
      body: JSON.stringify({ code: 'TESTROOM', ...input }),
    });
    const result = (await response.json()) as { room: RoomTimeline; error?: string };
    assert.equal(response.status, 200, result.error);
    return result.room;
  };
  return {
    room,
    /** A device opens the live stream. Returns the first frame and a way to leave. */
    async device(lead = '') {
      const stream = new AbortController();
      open.add(stream);
      const response = await fetch(`${base}/events?room=TESTROOM${lead}`, {
        headers: { Origin: origin },
        signal: stream.signal,
      });
      const reader = response.body!.getReader();
      const first = Buffer.from((await reader.read()).value!).toString();
      return {
        first: (JSON.parse(first.slice(6)) as { room: RoomTimeline }).room,
        async leave() {
          const before = (await room({ operation: 'read' })).skipVotesNeeded;
          stream.abort();
          await reader.cancel().catch(() => {});
          await sleep(50);
          return before;
        },
      };
    },
  };
}

test('Core notices who reads a room, and not the admin list', async (t) => {
  const touched: string[] = [];
  t.mock.method(Rooms.prototype, 'touch', (code: string) => touched.push(code));
  const { room, device } = await core(t);
  const open = {
    operation: 'import',
    name: 'Room',
    owner_hash: 'a'.repeat(64),
    state: { current: song('current0001'), queue: [], playing: false, position: 5, radio: false },
    version: 1,
    updated_at: Date.now(),
    expires_at: Date.now() + 600000,
  };
  await room({ ...open, watching: false });
  assert.deepEqual(touched, []);
  // An older website says nothing, and then a read counts.
  await room(open);
  await room({ ...open, watching: true });
  assert.equal(touched.length, 2);
  await room({ operation: 'mutate', action: 'play', version: 1, actorHash: 'a'.repeat(64) });
  assert.equal(touched.length, 3);
  const phone = await device();
  await phone.leave();
  // One for the read inside leave, and one when the stream closed: that starts the wait.
  assert.deepEqual(touched.slice(3), ['TESTROOM', 'TESTROOM']);
});

test('Core counts the devices itself, a TV and a phone used as a remote included', async (t) => {
  const { room, device } = await core(t);
  await room({
    operation: 'import',
    name: 'Room',
    owner_hash: 'a'.repeat(64),
    state: {
      current: song('current0001'),
      queue: [song('second00001')],
      playing: true,
      position: 5,
      radio: false,
    },
    version: 1,
    updated_at: Date.now(),
    expires_at: Date.now() + 600000,
  });
  const vote = (actor: string, version: number) =>
    room({
      operation: 'mutate',
      action: 'skip-vote',
      version,
      actorHash: 'guest',
      participantHash: actor.repeat(64),
      // Nothing in a request can make the room look smaller.
      devices: 1,
      viewers: 1,
      skipVotesNeeded: 1,
    });
  assert.equal((await room({ operation: 'read' })).skipVotesNeeded, 3, 'nobody is counted yet');
  const tv = await device();
  assert.equal(tv.first.skipVotesNeeded, 1);
  assert.equal(tv.first.viewers, 1);
  const remote = await device('&lead=0');
  assert.equal(remote.first.skipVotesNeeded, 2);
  const others = [await device(), await device('&lead=300')];
  assert.equal(others[1].first.skipVotesNeeded, 3);
  let state = await vote('b', 1);
  assert.equal(state.current?.id, 'current0001');
  assert.equal(state.skipVotes, 1);
  for (const other of others) await other.leave();
  assert.equal((await room({ operation: 'read' })).skipVotesNeeded, 2);
  state = await vote('c', state.version);
  assert.equal(state.current?.id, 'second00001');
});

test('somebody without a live stream counts, so one press cannot outvote the other', async (t) => {
  let ahead = 0;
  const now = Date.now;
  t.mock.method(Date, 'now', () => now() + ahead);
  const { room, device } = await core(t);
  const [host, guest] = ['a', 'b'].map((id) => id.repeat(64));
  /** What the website sends for every device about every five seconds. */
  const read = (participantHash?: string, watching = true) =>
    room({
      operation: 'import',
      name: 'Room',
      owner_hash: 'c'.repeat(64),
      state: {
        current: song('current0001'),
        queue: [song('second00001'), song('third000001')],
        playing: true,
        position: 5,
        radio: false,
      },
      version: 1,
      updated_at: Date.now(),
      expires_at: Date.now() + 600000,
      watching,
      participantHash,
    });
  const vote = async (participantHash: string) =>
    room({
      operation: 'mutate',
      action: 'skip-vote',
      version: (await room({ operation: 'read' })).version,
      actorHash: 'guest',
      participantHash,
    });
  await read(host);
  const tv = await device();
  assert.equal((await read(host)).skipVotesNeeded, 1, 'the same device is not counted twice');
  await read(guest, false);
  assert.equal((await read()).skipVotesNeeded, 1, 'the admin list is nobody in the room');
  assert.equal((await read(guest)).skipVotesNeeded, 2);
  let state = await vote(guest);
  assert.equal(state.skipVotes, 1);
  assert.equal(state.current?.id, 'current0001');
  state = await vote(host);
  assert.equal(state.current?.id, 'second00001');

  // The other way round: the host's stream is gone for a moment.
  await tv.leave();
  await device();
  state = await vote(guest);
  assert.equal(state.current?.id, 'second00001');
  ahead = 16000;
  assert.equal((await read(guest)).skipVotesNeeded, 1, 'who has left does not count for long');
  state = await vote(guest);
  assert.equal(state.current?.id, 'third000001');
});
