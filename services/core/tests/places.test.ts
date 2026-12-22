import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Commands } from '../src/commands.ts';
import { Engine } from '../src/engine.ts';
import { startTime } from '../src/places.ts';
import { Providers } from '../src/providers.ts';
import { Store } from '../src/store.ts';
import type { Track } from '../src/types.ts';

const song = (id: string, duration = 3600): Track => ({
  id,
  entryId: id,
  title: 'Full set',
  artist: 'Aster',
  source: 'youtube',
  duration,
  image: '',
  live: false,
  embeddable: true,
});
function fixture() {
  const store = new Store(':memory:'),
    sink = {
      ms: 0,
      onIdle: null,
      onError: null,
      play() {},
      pause() {},
      resume() {},
      stop() {
        sink.ms = 0;
      },
      duration: () => sink.ms,
      advancing: () => true,
      buffering: () => false,
    },
    engine = new Engine(store, new Providers(store, {}), sink),
    starts: [string, number][] = [];
  clearInterval(engine.timer);
  engine.connected = true;
  engine.ensureRadio = async () => {};
  // Everything but the audio itself: nothing is fetched or decoded.
  engine.prepare = async (track, offset) => {
    starts.push([track.id, offset]);
    return new Promise(() => {});
  };
  return {
    store,
    engine,
    starts,
    commands: new Commands(engine),
    /** Lets the current song be heard at a position. */
    hear(track: Track, position: number) {
      engine.loading = false;
      engine.current = track;
      engine.segments = [{ track, startFrame: 0, offset: position }];
    },
    close() {
      engine.close();
      store.close();
    },
  };
}

test('a link starts where it says', () => {
  for (const [link, seconds] of [
    ['https://youtu.be/abcdefghijk?t=90', 90],
    ['https://www.youtube.com/watch?v=abcdefghijk&t=2050s', 2050],
    ['https://www.youtube.com/watch?v=abcdefghijk&t=1h2m3s', 3723],
    ['https://www.youtube.com/watch?v=abcdefghijk&t=34m', 2040],
    ['https://www.youtube.com/embed/abcdefghijk?start=15', 15],
    ['https://youtu.be/abcdefghijk', 0],
    ['https://youtu.be/abcdefghijk?t=-5', 0],
    ['https://youtu.be/abcdefghijk?t=soon', 0],
    ['https://youtu.be/abcdefghijk?t=', 0],
    ['aster full set', 0],
  ] as const)
    assert.equal(startTime(link), seconds, link);
});

test('a timed link starts there, but never past the end and not in a broadcast', async () => {
  for (const [track, link, offset] of [
    [song('timedset001'), 'https://youtu.be/timedset001?t=2050', 2050],
    [song('timedset002', 200), 'https://youtu.be/timedset002?t=2050', 0],
    [{ ...song('timedset003', 0), live: true }, 'https://youtu.be/timedset003?t=2050', 0],
  ] as const) {
    const f = fixture();
    try {
      f.engine.providers.resolve = async () => [track];
      await f.commands.add(link, 'listener');
      assert.deepEqual(f.starts, [[track.id, offset]]);
    } finally {
      f.close();
    }
  }
});

test('replay and repeat go to the beginning after a song was picked up in the middle', async () => {
  const f = fixture();
  try {
    f.engine.queue = [{ ...song('pickedup001'), offset: 1200 }];
    void f.engine.startNext();
    assert.deepEqual(f.starts, [['pickedup001', 1200]]);
    assert.equal(f.engine.snapshot().position, 1200);
    const current = f.engine.current!;
    f.hear(current, 1500);
    void f.commands.execute({ action: 'replay' }, 'discord', 'listener');
    await new Promise(setImmediate);
    assert.deepEqual(f.starts.at(-1), ['pickedup001', 0]);
    f.hear(f.engine.current!, 3599);
    f.engine.loop = true;
    void f.engine.naturalNext();
    assert.deepEqual(f.starts.at(-1), ['pickedup001', 0]);
    f.hear(f.engine.current!, 3599);
    // A song mixed into its own repeat still carries where it was picked up.
    void f.engine.preparedNext(current, new AbortController().signal);
    assert.deepEqual(f.starts.at(-1), ['pickedup001', 0]);
    f.engine.loop = false;
    f.engine.loopQueue = true;
    f.hear(current, 3599);
    f.engine.startNext = async () => {};
    await f.engine.naturalNext();
    assert.equal(f.engine.queue.at(-1)!.id, 'pickedup001');
    assert.equal(f.engine.queue.at(-1)!.offset, undefined);
  } finally {
    f.close();
  }
});

test('a long set is remembered where it was left, until it is finished', async () => {
  const f = fixture(),
    places = () => f.engine.places.list().map(({ id, position }) => [id, position]);
  try {
    f.hear(song('longset0001'), 2050.7);
    f.engine.stop();
    assert.deepEqual(places(), [['longset0001', 2050]]);
    // Skipping counts as leaving. Short songs and the first minutes do not.
    f.hear(song('longset0002'), 900);
    f.engine.queue = [song('shortsong01', 200)];
    void f.engine.skip();
    await new Promise(setImmediate);
    f.hear(song('shortsong01', 200), 190);
    f.engine.stop();
    f.hear(song('longset0001'), 60);
    f.engine.stop();
    assert.deepEqual(places(), [
      ['longset0002', 900],
      ['longset0001', 2050],
    ]);
    // Jumping within a recording is not leaving it.
    f.hear(song('longset0003'), 1000);
    void f.engine.seek(2000);
    assert.equal(places().length, 2);
    f.engine.stop();
    // Played to the end, alone or mixed into the next song.
    f.hear(song('longset0001'), 3590);
    f.engine.stop(false);
    f.engine.current = song('longset0002');
    f.engine.segments = [
      { track: song('longset0002'), startFrame: 0, offset: 3590 },
      { track: song('shortsong01', 200), startFrame: 500, offset: 0 },
    ];
    (f.engine.sink as unknown as { ms: number }).ms = 11_000;
    f.engine.tick();
    assert.deepEqual(places(), [['longset0003', 2000]]);
  } finally {
    f.close();
  }
});

test('a set that was continued and ended by itself is finished', async () => {
  const f = fixture();
  try {
    f.engine.places.leave(song('longset0001'), 2050);
    f.hear(song('longset0001'), 2050);
    f.engine.runId = 'run';
    (f.engine.sink as unknown as { ms: number }).ms = (3600 - 2050) * 1000;
    f.engine.sink.onIdle!('run');
    await new Promise(setImmediate);
    assert.equal(f.engine.current, null);
    assert.deepEqual(f.engine.places.list(), []);
  } finally {
    f.close();
  }
});

test('continuing a set that already waits plays it once, from its place', async () => {
  const held = song('longset0001'),
    other = song('shortsong01', 200);
  for (const lost of [false, true]) {
    const f = fixture();
    try {
      f.engine.providers.resolve = async () => [song('longset0001')];
      f.engine.queue = [other];
      f.hear(held, 2400);
      if (lost) f.engine.suspend();
      else {
        f.engine.setAside();
        f.engine.setConnection(false);
      }
      f.engine.connected = true;
      const count = await f.commands.add('https://youtu.be/longset0001?t=2400', 'listener');
      assert.equal(count, 1);
      await new Promise(setImmediate);
      assert.deepEqual(f.starts, [['longset0001', 2400]]);
      assert.equal(f.engine.current?.id, 'longset0001');
      assert.deepEqual(
        f.engine.queue.map(({ id }) => id),
        ['shortsong01'],
      );
      // While it plays, asking again is still refused.
      await assert.rejects(f.commands.add('longset0001', 'listener'), /already in the queue/);
    } finally {
      f.close();
    }
  }
});

test('a source that gives up keeps the place that was reached', () => {
  const f = fixture();
  try {
    f.engine.places.leave(song('longset0001'), 400);
    f.engine.current = song('longset0001');
    f.engine.segments = [
      { track: song('longset0001'), startFrame: 0, offset: 400 },
      { track: song('shortsong01', 200), startFrame: 50_000, offset: 0 },
    ];
    (f.engine.sink as unknown as { ms: number }).ms = 1_001_000;
    f.engine.tick();
    assert.equal(f.engine.places.list()[0].position, 1400);
  } finally {
    f.close();
  }
});

test('a set that cannot be started again keeps its place', async () => {
  const f = fixture();
  try {
    f.engine.online = async () => true;
    f.engine.prepare = async () => {
      throw Error('Synthetic refusal');
    };
    Object.assign(f.engine, { startFailures: 99 });
    f.hear(song('longset0001'), 2000);
    await f.engine.startTrack(f.engine.current!, 2000, false, 'standard');
    assert.equal(f.engine.current, null);
    assert.equal(f.engine.places.list()[0]?.position, 2000);
  } finally {
    f.close();
  }
});

test('a set that ends on repeat is finished too', async () => {
  for (const repeat of ['loop', 'loopQueue'] as const) {
    const f = fixture();
    try {
      f.engine[repeat] = true;
      f.engine.places.leave(song('longset0001'), 2400);
      f.hear(song('longset0001'), 3599);
      void f.engine.naturalNext();
      await new Promise(setImmediate);
      assert.deepEqual(f.starts, [['longset0001', 0]]);
      assert.deepEqual(f.engine.places.list(), []);
    } finally {
      f.close();
    }
  }
});

test('radio picks are not remembered', () => {
  const f = fixture();
  try {
    f.hear({ ...song('radioset001'), radio: true }, 2000);
    f.engine.stop();
    assert.deepEqual(f.engine.places.list(), []);
  } finally {
    f.close();
  }
});

test('old places are forgotten and the list stays short', () => {
  const f = fixture();
  try {
    f.engine.places.leave(song('ancient0001'), 1000, Date.now() - 61 * 86400000);
    assert.deepEqual(f.engine.places.list(), []);
    for (let i = 0; i < 15; i++)
      f.engine.places.leave(song('manysets' + String(i).padStart(3, '0')), 1000);
    assert.equal(f.engine.places.list().length, 10);
    assert.equal(f.engine.places.list()[0].id, 'manysets014');
  } finally {
    f.close();
  }
});
