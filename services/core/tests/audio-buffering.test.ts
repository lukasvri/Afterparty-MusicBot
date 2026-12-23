import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import {
  DiscordSink,
  encodeOpus,
  FRAME_BYTES,
  FRAME_MS,
  MIX_AHEAD_FRAMES,
  Mixer,
  PcmDecoder,
  READ_AHEAD_SECONDS,
} from '../src/audio.ts';
import { Engine } from '../src/engine.ts';
import { Providers } from '../src/providers.ts';
import { Store } from '../src/store.ts';
import type { Track } from '../src/types.ts';

const track = { id: 'synthetic', entryId: 'entry', title: 'Tone', duration: 3600 } as Track;
/** Loud noise, so that silence is easy to tell apart in the encoded packets. */
const loud = () => {
  const frame = Buffer.alloc(FRAME_BYTES);
  for (let i = 0; i < FRAME_BYTES; i += 2)
    frame.writeInt16LE((Math.random() * 40000 - 20000) | 0, i);
  return frame;
};
function mixing(volume: () => number) {
  const mixer = new Mixer({
    first: { track, decoder: { frame: async () => loud(), stop() {} } as unknown as PcmDecoder },
    offset: 0,
    bitrate: 96000,
    volume,
    crossfade: () => 0,
    next: async () => null,
    onSegment() {},
  });
  return mixer;
}

test('a new volume reaches the listener within a second', async (t) => {
  let volume = 100;
  const mixer = mixing(() => volume),
    { stream } = encodeOpus(mixer, 96000);
  t.after(() => stream.destroy());
  const packet = async (): Promise<Buffer> => {
    for (;;) {
      const next = stream.read() as Buffer | null;
      if (next) return next;
      await once(stream, 'readable');
    }
  };
  for (let i = 0; i < 20; i++) assert((await packet()).length > 60);
  // Give a mixer without a limit every chance to run far ahead, as it does while music plays.
  await new Promise((resolve) => setTimeout(resolve, 700));
  volume = 0;
  let packets = 0;
  while ((await packet()).length > 40) packets++;
  assert(packets * FRAME_MS < 1000, `the old volume lasted ${packets * FRAME_MS} ms`);
});

test('a new volume glides instead of jumping', async () => {
  let volume = 100;
  const mixer = mixing(() => volume),
    peak = async () => {
      const frame = (await mixer.produce())!;
      let top = 0;
      for (let i = 0; i < FRAME_BYTES; i += 2) top = Math.max(top, Math.abs(frame.readInt16LE(i)));
      return top;
    };
  const full = await peak();
  volume = 0;
  const steps = [];
  for (let i = 0; i < 12; i++) steps.push((await peak()) / full);
  assert(steps[0] > 0.8, 'the first frame is only a little quieter');
  assert.equal(steps.at(-1), 0, 'and it is silent within a quarter of a second');
  mixer.destroy();
});

test('a source that is cut off still plays everything already read ahead', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'afterparty-ahead-')),
    file = join(dir, 'long.wav'),
    seconds = READ_AHEAD_SECONDS + 40;
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const header = Buffer.alloc(44),
    size = seconds * 50 * FRAME_BYTES;
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + size, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(2, 22);
  header.writeUInt32LE(48000, 24);
  header.writeUInt32LE(192000, 28);
  header.writeUInt16LE(4, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(size, 40);
  writeFileSync(file, Buffer.concat([header, Buffer.alloc(size, 1)]));
  const decoder = new PcmDecoder({ url: file, headers: '' }, 0, undefined);
  await decoder.frame();
  await new Promise((resolve) => setTimeout(resolve, 600));
  const exit = once(decoder.child, 'exit');
  decoder.child.kill('SIGKILL');
  await exit;
  let frames = 0;
  await assert.rejects(async () => {
    while (await decoder.frame()) frames++;
  }, /Audio decoding stopped/);
  assert(frames >= READ_AHEAD_SECONDS * 50 - 1, `only ${frames} frames were ready`);
  assert(frames < seconds * 50, 'and the reserve has a limit');
});

/** A decoder whose data arrives exactly when the test says so. */
function fed() {
  const waiting: ((r: IteratorResult<Buffer>) => void)[] = [],
    ready: Buffer[] = [];
  const decoder = Object.assign(Object.create(PcmDecoder.prototype), {
    chunks: [],
    queued: 0,
    error: null,
    ended: false,
    child: { stdout: { destroy() {} }, kill() {} },
    iterator: {
      next: () =>
        ready.length
          ? Promise.resolve({ done: false, value: ready.shift()! })
          : new Promise((resolve) => waiting.push(resolve)),
    },
  }) as PcmDecoder;
  const give = (frames: number) => {
    const value = Buffer.alloc(frames * FRAME_BYTES);
    const next = waiting.shift();
    if (next) next({ done: false, value });
    else ready.push(value);
  };
  return { decoder, give };
}
/** Fails if the frame is held back although its data is there. */
async function soon(frame: Promise<unknown>) {
  const given = performance.now();
  await frame;
  assert(performance.now() - given < 300, 'the frame was held back');
}
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('after an audible gap one second is gathered before the music goes on', async () => {
  const { decoder, give } = fed();
  give(1);
  assert(await decoder.frame());
  let resumed = false;
  const next = decoder.frame().then(() => (resumed = true));
  await pause(MIX_AHEAD_FRAMES * FRAME_MS + 100);
  give(10);
  await pause(50);
  assert.equal(resumed, false, 'ten frames would only give the next small gap');
  give(45);
  await next;
});

test('a short delay nobody hears is not made longer', async () => {
  const { decoder, give } = fed();
  give(1);
  await decoder.frame();
  const next = decoder.frame();
  await pause(60);
  give(1);
  await soon(next);
});

test('the first sound does not wait for a reserve', async () => {
  const { decoder, give } = fed();
  const first = decoder.frame();
  await pause(MIX_AHEAD_FRAMES * FRAME_MS + 100);
  give(1);
  await soon(first);
});

test('a stopped decoder with a full reserve refuses the next frame', async () => {
  const { decoder, give } = fed();
  give(READ_AHEAD_SECONDS * 50 + 2);
  await decoder.frame();
  await pause(20);
  decoder.stop();
  await assert.rejects(decoder.frame(), /stopped/);
});

test('a song that ends earlier than stated still prepares the next one in time', async () => {
  let left = 50,
    asked = -1;
  const decoder = {
    frame: async () => (left-- > 0 ? loud() : null),
    stop() {},
    // Everything has been read ahead, so the decoder already knows the real end.
    ended: true,
    get framesLeft() {
      return left;
    },
    fromEnd: loud,
  } as unknown as PcmDecoder;
  const mixer = new Mixer({
    first: { track, decoder },
    offset: 0,
    bitrate: 96000,
    volume: () => 100,
    crossfade: () => 0,
    next: async () => {
      asked = left;
      return null;
    },
    onSegment() {},
  });
  for (let i = 0; i < 10; i++) await mixer.produce();
  assert(asked > 40, 'the lookup starts while there is music left');
  mixer.destroy();
});

test('adding to the back of the queue keeps the prepared next song', async (t) => {
  const store = new Store(':memory:'),
    sink = new DiscordSink(),
    engine = new Engine(store, new Providers(store, {}), sink),
    prepared: string[] = [],
    stopped: string[] = [];
  t.after(() => {
    engine.stop();
    engine.close();
    store.close();
  });
  const song = (n: number): Track => ({
    ...track,
    id: 'song000000' + n,
    entryId: 'entry-' + n,
    artist: 'Artist',
    image: '',
    duration: 20,
    live: false,
    embeddable: true,
  });
  engine.connected = true;
  engine.settings.radio = false;
  engine.prepare = async (track) => {
    prepared.push(track.entryId!);
    const decoder = { frame: async () => loud(), stop: () => stopped.push(track.entryId!) };
    return { track, decoder: decoder as unknown as PcmDecoder };
  };
  const until = async (count: number) => {
    for (let i = 0; i < 100 && prepared.length < count; i++) await pause(10);
    assert.equal(prepared.length, count);
  };
  engine.queue = [song(2)];
  await engine.startTrack(song(1));
  await until(2);
  engine.enqueue([song(3)]);
  engine.setSettings({ volumeStep: 1 } as never);
  await pause(100);
  assert.deepEqual(prepared, ['entry-1', 'entry-2'], 'nothing is looked up again');
  assert.deepEqual(stopped, []);
  engine.move(1, 0);
  assert.deepEqual(stopped, ['entry-2'], 'a real change replaces it');
  await pause(20);
  assert.equal(engine.queue[0].entryId, 'entry-3');
});

test('a slow lookup of the next song is not mistaken for a broken source', () => {
  const sink = new DiscordSink(),
    player = sink.player as unknown as {
      behaviors: { noSubscriber: string; maxMissedFrames: number };
      _stepPrepare: () => void;
    },
    failures: string[] = [],
    stream = new Readable({ read() {}, objectMode: true });
  let waiting = true;
  player.behaviors.noSubscriber = 'play';
  sink.onError = (error) => failures.push(error.message);
  stream.push(Buffer.from([1, 2, 3, 4]));
  stream.read(0);
  sink.play(stream, 'synthetic', () => waiting);
  Reflect.set(player, 'state', {
    ...Reflect.get(player, 'state'),
    status: 'playing',
    missedFrames: 0,
    playbackDuration: 0,
  });
  const steps = player.behaviors.maxMissedFrames + 50;
  for (let i = 0; i < steps; i++) player._stepPrepare();
  assert.deepEqual(failures, []);
  assert(sink.duration() <= FRAME_MS, 'the clock of the finished song stands still');
  waiting = false;
  for (let i = 0; i < steps; i++) player._stepPrepare();
  assert.deepEqual(failures, ['stream-stall'], 'a source that really stops is still caught');
  sink.stop();
  stream.destroy();
});
