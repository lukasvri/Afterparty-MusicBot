import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { Readable } from 'node:stream';
import {
  DiscordSink,
  FRAME_BYTES,
  FRAME_MS,
  Mixer,
  OpusStream,
  encodeOpus,
  type PcmDecoder,
} from '../src/audio.ts';

const SILENCE = Buffer.from([0xf8, 0xff, 0xfe]);
const SAMPLES = FRAME_BYTES / 4;
const isSilent = (packet: Buffer) => packet.length <= 3;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A beat over a chord with overtones, so that every moment is loud and can be recognized. */
function frame(index: number) {
  const out = Buffer.alloc(FRAME_BYTES);
  for (let i = 0; i < SAMPLES; i++) {
    const t = (index * SAMPLES + i) / 48000,
      beat = t % 0.46875;
    let value = 9000 * Math.sin(2 * Math.PI * 50 * beat) * Math.exp(-beat * 7);
    for (const pitch of [110, 220.7, 329.6, 440.9, 554.4])
      for (let k = 1; k < 9; k++) value += (1700 / k) * Math.sin(2 * Math.PI * pitch * k * t + k);
    out.writeInt16LE(Math.round(value), i * 4);
    out.writeInt16LE(Math.round(value), i * 4 + 2);
  }
  return out;
}
function song(frames = Infinity, sound: (index: number) => Buffer | Promise<Buffer> = frame) {
  let next = 0;
  const decoder = { frame: async () => (next < frames ? sound(next++) : null), stop() {} };
  return new Mixer({
    first: {
      track: { id: 'abcdefghijk', title: 'Song', duration: 3600 } as never,
      decoder: decoder as unknown as PcmDecoder,
    },
    offset: 0,
    bitrate: 128000,
    volume: () => 100,
    crossfade: () => 0,
    next: async () => null,
    onSegment() {},
  });
}
async function packets(stream: Readable, count: number) {
  const out: Buffer[] = [];
  while (out.length < count) {
    const packet = stream.read() as Buffer | null;
    if (packet) out.push(packet);
    else await once(stream, 'readable');
  }
  return out;
}

const table = Array.from({ length: 256 }, (_, i) => {
  let value = i << 24;
  for (let bit = 0; bit < 8; bit++)
    value = value & 0x80000000 ? (value << 1) ^ 0x04c11db7 : value << 1;
  return value >>> 0;
});
/** One decoder for the whole sequence, as in the listener's app. */
function listen(sequence: Buffer[]) {
  const pages: Buffer[] = [];
  const page = (body: Buffer, flags: number, position: number) => {
    const sizes = [...Array<number>(Math.floor(body.length / 255)).fill(255), body.length % 255],
      head = Buffer.alloc(27 + sizes.length);
    head.write('OggS');
    head[5] = flags;
    head.writeBigUInt64LE(BigInt(position), 6);
    head.writeUInt32LE(pages.length, 18);
    head[26] = sizes.length;
    Buffer.from(sizes).copy(head, 27);
    const whole = Buffer.concat([head, body]);
    let crc = 0;
    for (const byte of whole) crc = ((crc << 8) ^ table[((crc >>> 24) ^ byte) & 255]) >>> 0;
    whole.writeUInt32LE(crc, 22);
    pages.push(whole);
  };
  const head = Buffer.alloc(19),
    tags = Buffer.alloc(16);
  head.write('OpusHead');
  head[8] = 1;
  head[9] = 2;
  head.writeUInt32LE(48000, 12);
  tags.write('OpusTags');
  page(head, 2, 0);
  page(tags, 0, 0);
  sequence.forEach((packet, i) =>
    page(packet, i === sequence.length - 1 ? 4 : 0, (i + 1) * SAMPLES),
  );
  const result = spawnSync(
    process.env.FFMPEG_PATH ?? 'ffmpeg',
    ['-v', 'error', '-c:a', 'libopus', '-i', 'pipe:0', '-f', 's16le', '-ac', '2', 'pipe:1'],
    { input: Buffer.concat(pages), maxBuffer: 1e8 },
  );
  assert.equal(result.status, 0, String(result.stderr));
  return result.stdout;
}
const loudness = (pcm: Buffer, index: number) => {
  let sum = 0;
  for (let i = index * FRAME_BYTES; i < (index + 1) * FRAME_BYTES; i += 2)
    sum += pcm.readInt16LE(i) ** 2;
  return 10 * Math.log10(sum / (FRAME_BYTES / 2) + 1);
};

test('music is back at full strength right after a pause, and nothing is lost', async (t) => {
  const stream = new OpusStream(song(), 128000),
    unbroken = new OpusStream(song(), 128000);
  t.after(() => {
    stream.destroy();
    unbroken.destroy();
  });
  const normal = listen(await packets(unbroken, 200)),
    sent: Buffer[] = [],
    breaks = [60, 71, 82, 93, 104, 115, 126, 137, 148, 159];
  let played = 0;
  for (const [n, at] of [...breaks, 180].entries()) {
    sent.push(...(await packets(stream, at - played)));
    played = at;
    if (n === breaks.length) break;
    sent.push(...Array<Buffer>(5).fill(SILENCE));
    stream.restart();
  }
  const heard = listen(sent);
  for (const [n, at] of breaks.entries()) {
    assert(loudness(heard, at + n * 5 + 3) < 20, 'the pause itself is silent');
    for (let i = 1; i < 8; i++) {
      const change = loudness(heard, at + (n + 1) * 5 + i) - loudness(normal, at + i);
      assert(Math.abs(change) < 1, `${i * FRAME_MS} ms after the pause: ${change} dB`);
    }
  }
  // The song goes on exactly where it stopped: compare with the original, 312 samples later.
  let error = 0,
    signal = 0;
  const original = Buffer.concat(Array.from({ length: 12 }, (_, i) => frame(62 + i)));
  for (let i = 0; i < SAMPLES * 8; i++) {
    const value = original.readInt16LE(i * 4),
      got = heard.readInt16LE((67 * SAMPLES + 312 + i) * 4);
    signal += value ** 2;
    error += (value - got) ** 2;
  }
  assert(error < signal / 50, `error ${error / signal}`);
});

test('music that goes on in the middle of a wave does not click', async (t) => {
  // Every frame of this deep tone starts at the top of the wave.
  const wave = Buffer.alloc(FRAME_BYTES);
  for (let i = 0; i < SAMPLES * 2; i++)
    wave.writeInt16LE(Math.round(15000 * Math.cos((2 * Math.PI * (i >> 1)) / SAMPLES)), i * 2);
  const stream = new OpusStream(
    song(Infinity, () => wave),
    128000,
  );
  t.after(() => stream.destroy());
  const before = await packets(stream, 30);
  stream.restart();
  const heard = listen([
    ...before,
    ...Array<Buffer>(5).fill(SILENCE),
    ...(await packets(stream, 10)),
  ]);
  let jump = 0;
  for (let i = 35 * SAMPLES; i < 38 * SAMPLES; i++)
    jump = Math.max(jump, Math.abs(heard.readInt16LE(i * 4) - heard.readInt16LE((i - 1) * 4)));
  assert(jump < 600, `a jump of ${jump}`);
});

test('a pause near the end still plays the rest, and an unused restart does nothing', async (t) => {
  const { stream } = encodeOpus(song(30), 96000);
  t.after(() => stream.destroy());
  const first = stream.process;
  stream.restart();
  assert.equal(stream.process, first, 'nothing was heard yet');
  const count = (await packets(stream, 25)).length;
  await pause(200);
  stream.restart();
  stream.restart();
  assert.notEqual(stream.process, first);
  let rest = 0;
  for await (const packet of stream) if (packet.length) rest++;
  assert(count + rest >= 30 && count + rest <= 31, String(count + rest));
});

type SteppedPlayer = {
  behaviors: { noSubscriber: string };
  _stepPrepare: () => void;
  _preparePacket: (packet: Buffer) => void;
  checkPlayable: () => boolean;
  state: { status: string };
};
function listener(t: { after: (done: () => void) => void }) {
  const sink = new DiscordSink(),
    player = sink.player as unknown as SteppedPlayer,
    sent: Buffer[] = [];
  player.behaviors.noSubscriber = 'play';
  player._preparePacket = (packet) => sent.push(packet);
  t.after(() => sink.stop());
  return {
    sink,
    player,
    sent,
    /** One 20 ms step of the voice library. */
    async step(times = 1) {
      for (let i = 0; i < times; i++) {
        if (player.checkPlayable()) player._stepPrepare();
        await new Promise((resolve) => setImmediate(resolve));
      }
    },
  };
}

test('pausing in the player gives the encoder a new start', async (t) => {
  const { sink, sent, step } = listener(t),
    stream = new OpusStream(song(), 96000);
  sink.play(stream, 'song');
  await once(stream, 'readable');
  await pause(100);
  await step(8);
  assert(sent.length >= 5);
  const before = stream.process;
  sink.pause();
  assert.notEqual(stream.process, before);
  sent.length = 0;
  await step(8);
  assert.deepEqual(sent, Array(5).fill(SILENCE));
  await pause(200);
  const played = sink.duration();
  sink.resume();
  sent.length = 0;
  await step(5);
  assert(sent.length >= 4 && sent.every((packet) => !isSilent(packet)));
  assert.equal(sink.duration() - played, sent.length * FRAME_MS);
});

test('music that stops because the source ran dry comes back whole and at full strength', async (t) => {
  let open!: () => void;
  const gate = new Promise<void>((resolve) => (open = resolve)),
    normal = new OpusStream(song(), 96000),
    { sink, sent, step } = listener(t),
    waits: number[] = [];
  t.after(() => normal.destroy());
  const stream = new OpusStream(
    song(Infinity, async (index) => {
      if (index >= 60) await gate;
      return frame(index);
    }),
    96000,
  );
  sink.onUnderrun = (ms) => waits.push(ms);
  sink.play(stream, 'song');
  await once(stream, 'readable');
  const paced = async (steps: number) => {
    for (let i = 0; i < steps; i++) {
      await step();
      await pause(4);
    }
  };
  await paced(110);
  const before = sent.findIndex(isSilent);
  assert(before >= 50 && before < 60, String(before));
  assert(sent.slice(before).every(isSilent), 'one clean break, without a blip in the middle');
  open();
  await pause(300);
  await paced(30);
  const after = sent.findIndex((packet, i) => i > before && !isSilent(packet));
  assert(sent.slice(after).every((packet) => !isSilent(packet)));
  assert.equal(waits.length, 1);
  const heard = listen(sent),
    expected = listen(await packets(normal, before + 20));
  for (let i = 1; i < 12; i++) {
    const change = loudness(heard, after + i) - loudness(expected, before + i);
    assert(Math.abs(change) < 1, `${i * FRAME_MS} ms after the break: ${change} dB`);
  }
});

test('skipping songs on one server loses nothing on another', async (t) => {
  // This one runs on the library's own timer, which all servers share.
  const numbered = () => {
    let next = 0;
    return new Readable({
      objectMode: true,
      read() {
        const packet = Buffer.alloc(40);
        packet.writeUInt32LE(next++);
        this.push(packet);
      },
    });
  };
  const server = () => {
    const sink = new DiscordSink(),
      sent: number[] = [];
    let ready: Buffer | undefined;
    // Like a voice connection, it keeps one prepared packet, and a second one replaces it.
    const connection = {
      state: { status: 'ready' },
      setSpeaking() {},
      prepareAudioPacket(packet: Buffer) {
        ready = packet;
      },
      dispatchAudio() {
        if (ready && !isSilent(ready)) sent.push(ready.readUInt32LE());
        ready = undefined;
      },
    };
    (sink.player as unknown as { subscribers: unknown[] }).subscribers.push({ connection });
    t.after(() => sink.stop());
    return { sink, sent };
  };
  const one = server(),
    other = server();
  one.sink.play(numbered(), '0');
  await pause(100);
  for (let i = 1; i <= 3; i++) {
    one.sink.stop();
    one.sink.play(numbered(), String(i));
    await pause(180);
  }
  other.sink.play(numbered(), 'other');
  await pause(100);
  const busy = performance.now() + 45;
  while (performance.now() < busy);
  await pause(800);
  for (const { sent } of [one, other]) {
    const last = sent.slice(-30);
    assert.equal(last.length, 30);
    assert.equal(last.at(-1)! - last[0], 29, 'packets were lost: ' + last.join(' '));
  }
});

test('a song that is cut off ends in silence before the next one starts', async (t) => {
  const { sink, sent, step, player } = listener(t),
    ended: string[] = [],
    tone = (value: number) =>
      new Readable({
        objectMode: true,
        read() {
          this.push(Buffer.alloc(40, value));
        },
      });
  sink.onIdle = (id) => ended.push(id);
  sink.onError = (_error, id) => ended.push(id);
  sink.play(tone(1), 'first');
  await step(4);
  sent.length = 0;
  sink.stop();
  assert.equal(sink.advancing(), false);
  assert.equal(sink.buffering(), false);
  sink.play(tone(2), 'second');
  assert.equal(sink.buffering(), true);
  assert.equal(sink.duration(), 0);
  await step(14);
  assert.deepEqual(sent.slice(0, 5), Array(5).fill(SILENCE));
  assert(sent.length > 6 && sent.slice(5).every((packet) => packet[0] === 2));
  sent.length = 0;
  sink.stop();
  await step(12);
  assert.deepEqual(sent, Array(5).fill(SILENCE));
  assert.equal(player.state.status, 'idle');
  assert.deepEqual(ended, [], 'a deliberate stop is neither an end nor an error');
});

test('a natural end is reported once, and a paused or broken start stays under control', async (t) => {
  const { sink, sent, step, player } = listener(t),
    ended: string[] = [],
    failed: string[] = [];
  sink.onIdle = (id) => ended.push(id);
  sink.onError = (error, id) => failed.push(id + ' ' + error.message);
  sink.play(Readable.from([Buffer.alloc(40, 1), Buffer.alloc(40, 1)]), 'short');
  await step(16);
  assert.deepEqual(ended, ['short']);
  assert.deepEqual(sent.slice(-5), Array(5).fill(SILENCE));
  assert.equal(player.state.status, 'idle');

  const endless = () =>
    new Readable({
      objectMode: true,
      read() {
        this.push(Buffer.alloc(40, 3));
      },
    });
  sink.play(endless(), 'one');
  await step(3);
  sink.stop();
  const broken = endless();
  sink.play(broken, 'broken');
  broken.destroy(new Error('no encoder'));
  await step(10);
  assert.deepEqual(failed, ['broken no encoder']);

  sink.play(endless(), 'two');
  await step(3);
  sink.stop();
  sink.play(endless(), 'waiting');
  sink.pause();
  sent.length = 0;
  await step(14);
  assert(sent.every(isSilent), 'a song started on pause stays silent');
  sink.resume();
  await step(2);
  assert.equal(sent.at(-1)![0], 3);
  assert.deepEqual(ended, ['short']);
});

/** Bass and drums. A held chord alone is nothing that a real song consists of. */
function dance(index: number) {
  const out = Buffer.alloc(FRAME_BYTES);
  for (let i = 0; i < SAMPLES; i++) {
    const n = index * SAMPLES + i,
      time = n / 48000,
      beat = time % 0.46875,
      hat = (time + 0.234375) % 0.46875,
      noise = ((Math.imul(n ^ (n >>> 7), 0x9e3779b1) >>> 16) / 65536 - 0.5) * 9000;
    let value = 14000 * Math.sin(2 * Math.PI * 50 * beat) * Math.exp(-beat * 9);
    for (let k = 1; k < 9; k++) value += (4000 / k) * Math.sin(2 * Math.PI * 55 * k * time + k);
    value += noise * Math.exp(-hat * 35);
    out.writeInt16LE(Math.round(value), i * 4);
    out.writeInt16LE(Math.round(value), i * 4 + 2);
  }
  return out;
}
test('the sound recovers quickly after a lost packet, at every bitrate', async (t) => {
  for (const bitrate of [64000, 96000, 192000]) {
    const stream = new OpusStream(song(Infinity, dance), bitrate),
      sent = await packets(stream, 1000);
    stream.destroy();
    const whole = listen(sent),
      heard = listen(sent.map((packet, i) => (i % 50 === 25 ? SILENCE : packet))),
      errors = [1, 2, 3, 4].map((after) => {
        let error = 0,
          signal = 0;
        for (let lost = 25; lost + 10 < sent.length; lost += 50)
          // The decoder leaves out the first 312 samples.
          for (let i = 0; i < FRAME_BYTES; i += 2) {
            const at = (lost + after) * FRAME_BYTES - 312 * 4 + i;
            error += (heard.readInt16LE(at) - whole.readInt16LE(at)) ** 2;
            signal += whole.readInt16LE(at) ** 2;
          }
        return 10 * Math.log10(error / signal);
      });
    t.diagnostic(
      `${bitrate}: ${errors.map((e) => e.toFixed(1)).join(' ')} dB, ${sent.reduce((n, p) => n + p.length, 0)} bytes`,
    );
    // Without an expected loss this is -3 dB, and the damage is heard for twice as long.
    assert(errors[2] < -16, `60 ms after a lost packet the error is ${errors[2]} dB`);
  }
});
