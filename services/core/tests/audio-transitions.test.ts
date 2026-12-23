import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import {
  ENCODER_LEAD_FRAMES,
  FRAME_BYTES,
  Mixer,
  PcmDecoder,
  encodeOpus,
  type Prepared,
} from '../src/audio.ts';
import { Engine, positionFromSegments, type Segment } from '../src/engine.ts';
import { Providers } from '../src/providers.ts';
import { Store } from '../src/store.ts';
import type { Track } from '../src/types.ts';

const ffmpeg = process.env.FFMPEG_PATH ?? 'ffmpeg';
let dir = '';
const run = (args: string[], input?: Buffer) => {
  const result = spawnSync(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', ...args], {
    input,
    maxBuffer: 1e8,
  });
  assert.equal(result.status, 0, String(result.stderr));
  return result.stdout;
};
/** Steady pink noise, so that every moment has the same level, with silence around it. */
function song(name: string, seconds: number, { head = 0, tail = 0, seed = 1, gain = 0 } = {}) {
  run([
    '-f',
    'lavfi',
    '-i',
    `anoisesrc=color=pink:amplitude=0.5:seed=${seed}:sample_rate=48000:duration=${seconds}`,
    '-af',
    `volume=${gain}dB,aformat=channel_layouts=stereo${head ? `,adelay=${head * 1000}:all=1` : ''}${tail ? `,apad=pad_dur=${tail}` : ''}`,
    file(name),
  ]);
}
const file = (name: string) => join(dir, name + '.wav');
before(() => {
  dir = mkdtempSync(join(tmpdir(), 'afterparty-tight-'));
  song('plain-a', 16, { seed: 1 });
  song('plain-b', 24, { seed: 2 });
  song('tail', 16, { seed: 3, tail: 3.5 });
  song('head', 24, { seed: 4, head: 1.5 });
  song('long-tail', 10, { seed: 5, tail: 18 });
  song('long-head', 14, { seed: 6, head: 12 });
});
after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));

const pcm = (name: string) =>
  run(['-i', file(name), '-f', 's16le', '-ar', '48000', '-ac', '2', 'pipe:1']);
const level = (data: Buffer, from: number, frames: number) => {
  let sum = 0;
  for (let i = from * FRAME_BYTES; i < (from + frames) * FRAME_BYTES; i += 2)
    sum += data.readInt16LE(i) ** 2;
  return 10 * Math.log10(sum / ((frames * FRAME_BYTES) / 2) / 32768 ** 2 + 1e-10);
};
function track(id: string, duration: number, more: Partial<Track> = {}): Track {
  return {
    id,
    entryId: id,
    title: id,
    artist: 'Synthetic Artist',
    image: '',
    duration,
    live: false,
    embeddable: true,
    ...more,
  };
}
const source = (name: string, duration: number, more: Partial<Track> = {}): Prepared => ({
  track: track(name, duration, more),
  decoder: new PcmDecoder({ url: file(name), headers: '' }, more.offset ?? 0, undefined, ffmpeg),
});
/** Plays both songs through the real mixer and returns everything Discord would get. */
async function play(first: Prepared, next: Prepared, crossfade: number, offset = 0) {
  const segments: Segment[] = [],
    notes: string[] = [];
  let supplied = false;
  const mixer = new Mixer({
    first,
    offset,
    volume: () => 100,
    crossfade: () => crossfade,
    bitrate: 192000,
    next: async () => (supplied ? null : ((supplied = true), next)),
    onSegment: (t, startFrame, initial) => segments.push({ track: t, startFrame, offset: initial }),
    onDiagnostic: (reason) => notes.push(reason),
  });
  mixer.prepare();
  await mixer.preparing;
  await mixer.nextRead;
  const frames = [(await mixer.produce())!];
  // Discord takes a frame every 20 ms, so FFmpeg is always far ahead of what is heard.
  while (!first.decoder.ended) {
    await new Promise((resolve) => setTimeout(resolve, 2));
    if (first.decoder.framesLeft > 900) frames.push((await mixer.produce())!);
  }
  for await (const chunk of mixer) frames.push(chunk as Buffer);
  await Promise.all([first.decoder.closed, next.decoder.closed]);
  return { sound: Buffer.concat(frames), segments, notes };
}
/** The quietest half second of a stretch, in dB. */
function quietest(sound: Buffer, from: number, to: number) {
  let least = Infinity;
  for (let at = from; at + 25 <= to; at += 5) least = Math.min(least, level(sound, at, 25));
  return least;
}

test('a crossfade joins the music and not the silence around it', async (t) => {
  const { sound, segments, notes } = await play(source('tail', 19.5), source('head', 25.5), 6),
    [, second] = segments,
    normal = Math.min(level(pcm('tail'), 100, 500), level(pcm('head'), 200, 500)),
    least = quietest(sound, second.startFrame - 200, second.startFrame + 500);
  t.diagnostic(`songs ${normal.toFixed(1)} dB, quietest half second ${least.toFixed(1)} dB`);
  assert(least > normal - 2, `${least} dB against ${normal} dB`);
  assert(Math.abs(second.startFrame / 50 - 10) < 0.1, 'the fade ends where the music ends');
  assert(Math.abs(second.offset - 1.5) < 0.1);
  assert.deepEqual(notes, []);
});

test('two songs keep their energy through the middle of a fade', async (t) => {
  const { sound, segments } = await play(source('plain-a', 16), source('plain-b', 24), 6),
    start = segments[1].startFrame,
    ends = [level(sound, start - 100, 100), level(sound, start + 300, 100)],
    middle = level(sound, start + 100, 100);
  t.diagnostic(
    `before ${ends[0].toFixed(1)}, middle ${middle.toFixed(1)}, after ${ends[1].toFixed(1)} dB`,
  );
  for (const end of ends) assert(Math.abs(middle - end) < 1, `${middle} dB against ${end} dB`);
  assert.equal(start, 500, 'songs without silence are joined where they always were');
  assert.equal(segments[1].offset, 0);
});

test('without a crossfade one song follows the other at once', async () => {
  const { sound, segments } = await play(source('tail', 19.5), source('head', 25.5), 0);
  let silent = 0;
  for (let at = 0; at < sound.length / FRAME_BYTES; at++) if (level(sound, at, 1) < -60) silent++;
  assert(silent * 20 <= 100, `${silent * 20} ms of silence`);
  assert(Math.abs(segments[1].startFrame - 800) <= 1);
  assert(Math.abs(sound.length / FRAME_BYTES - 40 * 50) <= 5);
});

for (const crossfade of [0, 6])
  test(`the clock follows the sound after trimming, with ${crossfade} s of crossfade`, async () => {
    const { sound, segments } = await play(source('tail', 19.5), source('head', 25.5), crossfade),
      original = pcm('head'),
      from = segments[1].startFrame + crossfade * 50;
    for (const at of [from, from + 1, from + 137, from + 700]) {
      const clock = positionFromSegments(segments, at * 20),
        frame = Math.round(clock.position * 50) * FRAME_BYTES;
      assert.equal(clock.track!.id, 'head');
      assert(
        sound
          .subarray(at * FRAME_BYTES, (at + 1) * FRAME_BYTES)
          .equals(original.subarray(frame, frame + FRAME_BYTES)),
        `frame ${at} is what the clock says`,
      );
    }
  });

test('concerts and a chosen start keep every second', async () => {
  const concert = await play(
    source('tail', 19.5, { concert: true }),
    source('head', 25.5, { concert: true }),
    0,
  );
  assert.equal(concert.segments[1].startFrame, 975);
  assert.equal(concert.segments[1].offset, 0);
  assert.equal(concert.sound.length / FRAME_BYTES, (19.5 + 25.5) * 50);
  assert.deepEqual(concert.notes, ['quiet-transition'], 'five seconds of silence are noticed');
  const chosen = await play(source('plain-a', 16), source('head', 25.5, { offset: 0.5 }), 0);
  assert.equal(chosen.segments[1].offset, 0.5);
  assert.equal(chosen.sound.length / FRAME_BYTES, (16 + 25) * 50);
});

test('no more than fifteen seconds are cut at the end, and a long opening is left alone', async () => {
  const { segments } = await play(source('long-tail', 28), source('long-head', 26), 0);
  assert.equal(segments[1].startFrame, 13 * 50);
  assert.equal(segments[1].offset, 0);
});

test('a quiet ending that can be heard is not cut', async () => {
  run([
    '-i',
    file('plain-a'),
    '-af',
    "volume='if(gt(t,12),0.07,1)':eval=frame",
    file('quiet-ending'),
  ]);
  const ending = level(pcm('quiet-ending'), 650, 100);
  assert(ending < -40 && ending > -48, `${ending} dB`);
  const { segments } = await play(source('quiet-ending', 16), source('plain-b', 24), 0);
  assert.equal(segments[1].startFrame, 800);
});

for (const crossfade of [0, 6])
  test(`a song that is added during a silent ending is heard from its first sound, with ${crossfade} s of crossfade`, async (t) => {
    const first = source('tail', 19.5),
      next = source('head', 25.5),
      segments: Segment[] = [];
    let added = false,
      allowed = 0,
      read = 0;
    const { decoder } = next,
      decoded = decoder.frame.bind(decoder);
    // The new source answers late, and then pauses in the middle of its silent opening.
    decoder.frame = async () => {
      while (read >= allowed) await new Promise((resolve) => setTimeout(resolve, 1));
      read++;
      return decoded();
    };
    const mixer = new Mixer({
      first,
      offset: 0,
      volume: () => 100,
      crossfade: () => crossfade,
      bitrate: 192000,
      next: async () => (added ? next : null),
      onSegment: (t, startFrame, initial) =>
        segments.push({ track: t, startFrame, offset: initial }),
    });
    t.after(() => {
      mixer.destroy();
      return Promise.all([first.decoder.closed, decoder.closed]);
    });
    for (let n = 0; n < 820; n++) await mixer.produce();
    while (!first.decoder.ended) await new Promise((resolve) => setTimeout(resolve, 2));
    added = true;
    mixer.invalidateNext();
    for (const step of [0, 20]) {
      allowed = step;
      while (read < step) await new Promise((resolve) => setTimeout(resolve, 1));
      for (let n = 0; n < 20; n++) {
        await mixer.produce();
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(segments.length, 1, `nothing to hear yet after ${step} frames`);
      }
    }
    allowed = Infinity;
    await mixer.nextRead;
    const frame = await mixer.produce();
    assert.equal(segments.length, 2, 'the rest of the silence is left out');
    assert(Math.abs(segments[1].offset - 1.46) < 0.03, `it starts at ${segments[1].offset}`);
    assert.equal(frame!.length, FRAME_BYTES);
    assert.equal(segments[1].startFrame, 860);
  });

/** Constant samples show the gain itself. */
function constant(id: string, value: number, frames = Infinity): Prepared {
  const packet = Buffer.alloc(FRAME_BYTES);
  for (let i = 0; i < FRAME_BYTES; i += 2) packet.writeInt16LE(value, i);
  let left = frames;
  return {
    track: track(id, 100),
    decoder: {
      ready: true,
      frame: async () => (left-- > 0 ? packet : null),
      stop() {},
    } as unknown as PcmDecoder,
  };
}
async function fade(value: number, volume = 100) {
  const next = constant('b', value);
  const mixer = new Mixer({
    first: constant('a', value),
    offset: 94,
    volume: () => volume,
    crossfade: () => 6,
    bitrate: 192000,
    next: async () => next,
    onSegment() {},
  });
  mixer.prepare();
  await mixer.preparing;
  await mixer.nextRead;
  const samples: number[] = [];
  for (let n = 0; n < 300; n++) {
    const frame = (await mixer.produce())!;
    for (let i = 0; i < FRAME_BYTES; i += 4) samples.push(frame.readInt16LE(i));
  }
  mixer.destroy();
  return samples;
}
test('a fade that fits is untouched, and one that would clip bends once without pumping', async () => {
  const power = (value: number, n: number) => {
    const at = (Math.PI / 2) * (n / 300);
    return value * (Math.cos(at) + Math.sin(at));
  };
  const quiet = await fade(20000);
  for (let n = 1; n < 300; n++)
    assert(Math.abs(quiet[n * 960] - power(20000, n)) <= 1, `frame ${n} follows the curve`);
  const loud = await fade(32000);
  let steepest = 0,
    clipped = 0,
    least = Infinity;
  for (let i = 1; i < loud.length; i++) {
    steepest = Math.max(steepest, Math.abs(loud[i] - loud[i - 1]));
    if (loud[i] >= 32767) clipped++;
    least = Math.min(least, loud[i]);
  }
  assert(clipped < loud.length / 100, `${clipped} samples at the limit`);
  assert(least > 31000, `the level dips to ${least}`);
  assert(steepest < 60, `a step of ${steepest} would click`);
  // At half volume the same songs have room, so nothing is held back.
  const lower = await fade(32000, 50);
  assert(Math.abs(lower[150 * 960] - power(16000, 150)) <= 1);
});

test('skipping to a trimmed song starts the clock at its first sound', async (t) => {
  const store = new Store(':memory:'),
    engine = new Engine(store, new Providers(store, {}), {
      onIdle: null,
      onError: null,
      play() {},
      pause() {},
      resume() {},
      stop() {},
      duration: () => 0,
      advancing: () => false,
      buffering: () => false,
    });
  t.after(() => {
    engine.close();
    store.close();
  });
  engine.setSettings({ radio: false });
  engine.connected = true;
  engine.prepare = async (song, offset) => source(song.id, song.duration, { offset });
  engine.providers.hasReusableStreamSource = () => true;
  engine.enqueue([track('plain-a', 16), track('head', 25.5)]);
  while (!engine.mixer) await new Promise((resolve) => setTimeout(resolve, 5));
  engine.mixer.prepare();
  await engine.mixer.preparing;
  await engine.mixer.nextRead;
  await engine.skip();
  assert.equal(engine.current?.id, 'head');
  const { position } = engine.snapshot();
  assert(Math.abs(position - 1.46) < 0.03, `the clock starts at ${position}`);
  await engine.seek(0.5);
  assert.equal(engine.snapshot().position, 0.5, 'a chosen position is kept');
});

test('the tight transition survives the Opus encoder', async (t) => {
  const first = source('tail', 19.5),
    next = source('head', 25.5);
  let supplied = false,
    at = 0;
  const mixer = new Mixer({
    first,
    offset: 0,
    volume: () => 100,
    crossfade: () => 6,
    bitrate: 192000,
    next: async () => (supplied ? null : ((supplied = true), next)),
    onSegment: (_track, frame) => (at = frame),
  });
  mixer.prepare();
  await mixer.preparing;
  await mixer.nextRead;
  const encoded = encodeOpus(mixer, 192000),
    ogg: Buffer[] = [],
    closed = once(encoded.process, 'close');
  encoded.process.stdout.on('data', (chunk) => ogg.push(Buffer.from(chunk)));
  for await (const packet of encoded.stream) assert(packet.length > 0);
  await closed;
  const heard = run(
      ['-i', 'pipe:0', '-f', 's16le', '-ar', '48000', '-ac', '2', 'pipe:1'],
      Buffer.concat(ogg),
    ),
    start = at + ENCODER_LEAD_FRAMES,
    normal = level(heard, 100, 300),
    least = quietest(heard, start - 200, start + 500);
  t.diagnostic(`song ${normal.toFixed(1)} dB, quietest half second ${least.toFixed(1)} dB`);
  assert(least > normal - 2);
});
