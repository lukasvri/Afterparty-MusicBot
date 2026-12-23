import { after, before, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import type { Readable } from 'node:stream';
import {
  FRAME_BYTES,
  Mixer,
  OpusStream,
  PcmDecoder,
  type Prepared,
  type Sink,
} from '../src/audio.ts';
import { counters } from '../src/counters.ts';
import { Engine } from '../src/engine.ts';
import { Providers } from '../src/providers.ts';
import {
  ScanLine,
  SongLevel,
  SongLoudness,
  combine,
  evenGain,
  scanWindows,
  type MediaSource,
  type WindowSound,
} from '../src/song-loudness.ts';
import { Store } from '../src/store.ts';
import type { Track } from '../src/types.ts';

const ffmpeg = process.env.FFMPEG_PATH ?? 'ffmpeg',
  // The build that this suite listens with. Tests of failures point FFMPEG_PATH elsewhere.
  run = (args: string[], input?: Buffer) => {
    const result = spawnSync(ffmpeg, ['-y', '-hide_banner', '-nostats', ...args], {
      input,
      maxBuffer: 1e9,
    });
    assert.equal(result.status, 0, String(result.stderr));
    return result;
  };
let dir = '';
const file = (name: string) => join(dir, name + '.wav');
/** A quiet opening, a loud middle and a softer end, as in most dance music. */
function song(name: string, seconds: number, gain: number, pitch: number) {
  const part = (at: number) => (seconds * at).toFixed(2);
  run([
    '-f',
    'lavfi',
    '-i',
    `aevalsrc='(0.5*sin(2*PI*55*t)*exp(-9*mod(t,0.5))+0.2*sin(2*PI*${pitch}*t)+0.1*sin(2*PI*${pitch * 3}*t))*(0.25+0.75*between(t,${part(0.2)},${part(0.8)}))':s=48000:d=${seconds}`,
    '-af',
    `volume=${gain}dB,alimiter=limit=0.98:level=false,aformat=sample_fmts=s16:channel_layouts=stereo`,
    file(name),
  ]);
}
before(() => {
  dir = mkdtempSync(join(tmpdir(), 'afterparty-even-'));
  song('loud', 100, 16, 330);
  song('quiet', 100, -2, 440);
});
after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));

/** FFmpeg's own measurement of a whole piece of audio. */
function measure(args: string[], input?: Buffer) {
  const text = String(
    run([...args, '-af', 'ebur128=peak=true:framelog=quiet', '-f', 'null', '-'], input).stderr,
  );
  return {
    lufs: Number(/I:\s+(-?[\d.]+) LUFS/.exec(text)![1]),
    peak: Number(/Peak:\s+(-?[\d.]+) dBFS/.exec(text)![1]),
  };
}
const track = (id: string, duration = 100, more: Partial<Track> = {}): Track => ({
  id,
  entryId: 'entry-' + id,
  title: id,
  artist: 'Synthetic Artist',
  image: '',
  duration,
  live: false,
  embeddable: true,
  ...more,
});
const near = (a: number, b: number, by: number, what = '') =>
  assert(Math.abs(a - b) <= by, `${what} ${a} is not within ${by} of ${b}`);
const until = async (done: () => unknown) => {
  while (!done()) await new Promise((resolve) => setTimeout(resolve, 5));
};
const source: MediaSource = { url: 'synthetic', headers: '' };
const heard = (lufs: number, peak = 0.5): WindowSound => ({ blocks: [lufs], peak });

test('the gain aims for -14 LUFS, within its limits and with room for the peaks', () => {
  assert.equal(evenGain({ lufs: -7, peak: 0 }), -7);
  assert.equal(evenGain({ lufs: -14, peak: 0.5 }), -1.5, 'the peak decides');
  assert.equal(evenGain({ lufs: 3, peak: 3 }), -14);
  assert.equal(evenGain({ lufs: -30, peak: -20 }), 4);
  assert.equal(
    evenGain({ lufs: -17, peak: -5 }),
    2,
    'raised only as far as an unheard peak allows',
  );
  assert.equal(evenGain({ lufs: -20, peak: -2 }), 0);
});

test('short windows are spread over the song and stay inside it', () => {
  for (const duration of [4, 40, 90, 200, 7200]) {
    const windows = scanWindows(duration);
    assert(windows.length <= 6);
    for (const { at, length } of windows) {
      assert(length <= 15 && at >= 0 && at + length <= duration + 1e-9);
    }
  }
  assert.deepEqual(scanWindows(30), [
    { at: 0, length: 15 },
    { at: 15, length: 15 },
  ]);
  assert.equal(scanWindows(7200)[5].at, 6600 - 7.5);
});

test('quiet parts do not make a loud song seem quiet', () => {
  near(combine([heard(-8), heard(-8), heard(-40)])!.lufs, -8, 0.01);
  near(combine([{ blocks: [], peak: 0 }, heard(-9)])!.lufs, -9, 0.01);
  assert.equal(combine([{ blocks: [], peak: 0 }]), null, 'silence has no loudness');
});

test('a level glides once, slowly, and never moves again', () => {
  const level = new SongLevel(-4),
    db = () => 20 * Math.log10(level.next()[1]);
  near(db(), -4, 1e-9);
  level.settle(-10);
  let before = -4,
    frames = 0;
  while (before > -9.9999) {
    const now = db();
    assert(before - now <= 1.5 / 50 + 1e-9);
    before = now;
    frames++;
  }
  near(frames / 50, 4, 0.05, 'six decibels take four seconds:');
  level.settle(0);
  level.next();
  for (let i = 0; i < 100; i++) assert.deepEqual(level.next(), [10 ** -0.5, 10 ** -0.5]);
  const early = new SongLevel(-4);
  early.settle(-9);
  near(20 * Math.log10(early.next()[0]), -9, 1e-9, 'nobody heard it yet, so nothing glides:');
});

function lineFixture() {
  const line = new ScanLine(),
    asked: { url: string; at: number; signal: AbortSignal; answer: (s: WindowSound) => void }[] =
      [];
  let active = 0,
    most = 0;
  line.delayMs = 0;
  line.listen = ({ url }, { at }, signal) =>
    new Promise((resolve, reject) => {
      most = Math.max(most, ++active);
      const end = () => active--;
      signal.addEventListener('abort', () => (end(), reject(new Error('aborted'))), { once: true });
      asked.push({ url, at, signal, answer: (sound) => (end(), resolve(sound)) });
    });
  return { line, asked, most: () => most };
}
const server = (t: TestContext, line: ScanLine) => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  return { store, loudness: new SongLoudness(store, line) };
};
const count = (name: string) => counters.snapshot()[name] ?? 0;

test('one scan runs at a time for all servers, and a song that plays goes first', async (t) => {
  const { line, asked, most } = lineFixture(),
    one = server(t, line).loudness,
    two = server(t, line).loudness,
    at = (url: string) => ({ url, headers: '' });
  one.level(track('a', 10), at('a'));
  one.level(track('b', 10), at('b'));
  two.level(track('c', 10), at('c'), { current: true });
  for (const expected of ['a', 'c', 'b']) {
    await until(() => asked.length);
    const scan = asked.shift()!;
    assert.equal(scan.url, expected);
    scan.answer(heard(-10));
  }
  assert.equal(most(), 1);
});

test('a measured song is remembered, and the next unknown one starts at the usual gain', async (t) => {
  const { line, asked } = lineFixture(),
    { store, loudness } = server(t, line),
    done = count('loudness-scan-done'),
    gain = (level?: SongLevel) => 20 * Math.log10(level!.next()[0]);
  const first = loudness.level(track('a', 10), source);
  near(gain(first), -4, 1e-9);
  await until(() => asked.length);
  asked.shift()!.answer(heard(-8));
  await until(() => first!.settled);
  assert.equal(count('loudness-scan-done'), done + 1);
  assert.deepEqual(store.get('song-loudness', {}), { 'youtube:a': [-8, -6] });
  near(gain(loudness.level(track('b', 10), source)), -6, 1e-9);
  // Another evening the song needs no scan.
  const later = new SongLoudness(store, line).level(track('a', 10), undefined);
  assert(later!.settled);
  near(gain(later), -6, 1e-9);
});

test('the memory of songs is bounded', async (t) => {
  const { line, asked } = lineFixture(),
    { store } = server(t, line);
  store.set(
    'song-loudness',
    Object.fromEntries(Array.from({ length: 1000 }, (_, n) => ['youtube:old' + n, [-9, 0]])),
  );
  const loudness = new SongLoudness(store, line),
    level = loudness.level(track('new', 10), source)!;
  await until(() => asked.length);
  asked[0].answer(heard(-9));
  await until(() => level.settled);
  const kept = Object.keys(store.get<Record<string, unknown>>('song-loudness', {}));
  assert.equal(kept.length, 1000);
  assert(!kept.includes('youtube:old0') && kept.includes('youtube:new'));
});

test('a scan ends with the song and goes on where it was after a skip to it', async (t) => {
  const { line, asked } = lineFixture(),
    { loudness } = server(t, line),
    failed = count('loudness-scan-failed'),
    song = track('a', 40),
    level = loudness.level(song, source)!;
  await until(() => asked.length);
  asked[0].answer(heard(-10));
  await until(() => asked.length === 2);
  loudness.keep(song.entryId);
  assert(!asked[1].signal.aborted);
  loudness.keep();
  assert(asked[1].signal.aborted);
  assert.equal(loudness.level(song, source, { before: level, current: true }), level);
  await until(() => asked.length === 3);
  assert.equal(asked[2].at, asked[1].at, 'the first window is not fetched again');
  assert.equal(count('loudness-scan-failed'), failed, 'an ended scan has not failed');
  loudness.keep();
});

/** What a song that nobody has measured starts with on a new server. */
const usual = 10 ** (-4 / 20);

test('after a failure the song keeps the usual gain, and a source that refuses is left alone', async (t) => {
  const { line, asked } = lineFixture(),
    { loudness } = server(t, line),
    failed = count('loudness-scan-failed');
  let now = 0;
  line.now = () => now;
  line.listen = async (from) => {
    asked.push(from as never);
    throw new Error('synthetic refusal');
  };
  for (const id of ['a', 'b', 'c']) {
    const level = loudness.level(track(id, 60), source)!;
    await until(() => level.settled);
    assert.deepEqual(level.next(), [usual, usual]);
  }
  assert.equal(asked.length, 3, 'one refusal ends the scan');
  assert.equal(count('loudness-scan-failed'), failed + 3);
  const during = loudness.level(track('d', 60), source)!;
  assert(during.settled, 'without a scan the usual gain is final');
  assert.deepEqual(during.next(), [usual, usual]);
  assert.equal(asked.length, 3);
  now += 10 * 60_000;
  assert.equal(loudness.level(track('d', 60), source)!.settled, false);
  loudness.keep();
});

test('a refused window does not make a loud song louder while it plays', async (t) => {
  const { line, asked } = lineFixture(),
    { store } = server(t, line),
    gain = (level: SongLevel) => 20 * Math.log10(level.next()[1]);
  store.set(
    'song-loudness',
    Object.fromEntries(Array.from({ length: 9 }, (_, n) => ['youtube:known' + n, [-7, -3]])),
  );
  const loudness = new SongLoudness(store, line),
    { listen } = line;
  line.listen = (from, window, signal) =>
    asked.length === 3
      ? Promise.reject(new Error('synthetic refusal'))
      : listen(from, window, signal);
  const level = loudness.level(track('a', 200), source, { current: true })!;
  near(gain(level), -7, 1e-9);
  for (let n = 0; n < 3; n++) {
    await until(() => asked.length > n);
    asked[n].answer(heard(-7));
  }
  await until(() => level.settled);
  for (let frame = 0; frame < 500; frame++) near(gain(level), -7, 1e-9);
});

test('a full disk does not end the line, and the song still gets its level', async (t) => {
  const { line, asked } = lineFixture(),
    { store, loudness } = server(t, line);
  t.mock.method(console, 'warn', () => {});
  store.db.exec('PRAGMA query_only=ON');
  for (const id of ['a', 'b']) {
    const level = loudness.level(track(id, 10), source)!;
    await until(() => asked.length);
    asked.shift()!.answer(heard(-8));
    await until(() => level.settled);
    near(20 * Math.log10(level.next()[0]), -6, 1e-9);
  }
  assert.equal(store.savingFails, true);
  assert(loudness.level(track('a', 10), undefined)!.settled, 'remembered until a restart');
});

test('a fault in one server does not end the line for the others', async (t) => {
  const { line, asked } = lineFixture(),
    broken = server(t, line),
    other = server(t, line),
    warned = t.mock.method(console, 'warn', () => {});
  broken.store.trySave = () => {
    throw new Error('synthetic fault');
  };
  const first = broken.loudness.level(track('a', 10), source)!,
    second = other.loudness.level(track('b', 10), source)!;
  for (const level of [first, second]) {
    await until(() => asked.length);
    asked.shift()!.answer(heard(-8));
    await until(() => level.settled);
  }
  assert.deepEqual(
    warned.mock.calls.map((call) => call.arguments),
    [['The loudness of a song could not be used.']],
  );
});

test('live streams and songs of unknown length are never scanned', (t) => {
  const { line, asked } = lineFixture(),
    { loudness } = server(t, line);
  assert.equal(loudness.level(track('a', 100, { live: true }), source), undefined);
  assert.equal(loudness.level(track('b', 0), source), undefined);
  assert.equal(asked.length, 0);
});

test('six windows measure a whole song closely enough', async (t) => {
  const line = new ScanLine();
  line.delayMs = 0;
  const { store, loudness } = server(t, line);
  for (const name of ['loud', 'quiet']) {
    const level = loudness.level(track(name), { url: file(name), headers: '' })!;
    await until(() => level.settled);
    const [lufs, peak] = store.get<Record<string, [number, number]>>('song-loudness', {})[
        'youtube:' + name
      ],
      whole = measure(['-i', file(name)]);
    t.diagnostic(`${name}: ${lufs} LUFS ${peak} dBTP, whole song ${whole.lufs} and ${whole.peak}`);
    near(lufs, whole.lufs, 1);
    near(peak, whole.peak, 0.5);
  }
});

test('a missing file is a failed scan and not an endless one', async (t) => {
  const line = new ScanLine();
  line.delayMs = 0;
  const level = server(t, line).loudness.level(track('gone'), { url: file('gone'), headers: '' })!;
  await until(() => level.settled);
  assert.deepEqual(level.next(), [usual, usual]);
});

test('the gain is the same in the opening and in the loudest part', async () => {
  const level = new SongLevel(-7),
    decoder = new PcmDecoder({ url: file('loud'), headers: '' }, 0, undefined, ffmpeg);
  level.settle(-7);
  const mixer = new Mixer({
    first: { track: track('loud'), decoder, level },
    offset: 0,
    volume: () => 100,
    crossfade: () => 0,
    bitrate: 192000,
    next: async () => null,
    onSegment() {},
  });
  const frames: Buffer[] = [];
  for await (const chunk of mixer) frames.push(chunk as Buffer);
  await decoder.closed;
  const original = run(['-i', file('loud'), '-f', 's16le', 'pipe:1']).stdout,
    played = Buffer.concat(frames),
    factor = 10 ** (-7 / 20);
  assert.equal(played.length, original.length);
  for (let i = 0; i < original.length; i += 7682)
    near(played.readInt16LE(i), original.readInt16LE(i) * factor, 1);
});

/** Plays as fast as the encoder allows, but waits where a real evening would have had time. */
class RecordingSink implements Sink {
  onIdle = null;
  onError = null;
  packets = 0;
  over = false;
  hold: () => boolean = () => false;
  ogg: Buffer[] = [];
  play(stream: Readable) {
    (stream as OpusStream).process.stdout.on('data', (chunk) => this.ogg.push(Buffer.from(chunk)));
    void (async () => {
      stream.once('end', () => (this.over = true));
      while (!this.over && !stream.destroyed) {
        if (!this.hold() && stream.read()) this.packets++;
        else await new Promise((resolve) => setTimeout(resolve, 1));
      }
    })();
  }
  pause() {}
  resume() {}
  stop() {}
  duration() {
    return this.packets * 20;
  }
  advancing() {
    return true;
  }
  buffering() {
    return false;
  }
}
function engineFixture(t: TestContext) {
  const store = new Store(':memory:'),
    providers = new Providers(store, {}),
    sink = new RecordingSink(),
    engine = new Engine(store, providers, sink),
    line = new ScanLine();
  line.delayMs = 0;
  engine.loudness = new SongLoudness(store, line);
  engine.setSettings({ radio: false });
  engine.connected = true;
  let lookups = 0;
  providers.stream = async (song) => {
    lookups++;
    return { url: file(song.id), headers: '', duration: song.duration };
  };
  t.after(() => {
    engine.close();
    store.close();
  });
  return { store, engine, sink, line, lookups: () => lookups };
}

test('a loud and a quiet song come out of the encoder equally loud', async (t) => {
  const f = engineFixture(t),
    levels: Prepared[] = [];
  f.sink.hold = () => {
    const { mixer } = f.engine;
    if (!mixer) return true;
    for (const song of [mixer.main, mixer.nextPrepared])
      if (song && !levels.includes(song)) levels.push(song);
    // The first song is heard for a second before its scan is done. The next one has time.
    return f.sink.packets > 50 && levels.some(({ level }) => level && !level.settled);
  };
  f.engine.enqueue([track('loud'), track('quiet')]);
  await until(() => f.sink.over);
  assert.equal(f.lookups(), 2, 'scans use the address that the player has');
  assert.deepEqual(
    levels.map((song) => song.track.id),
    ['loud', 'quiet'],
  );
  const heardOgg = Buffer.concat(f.sink.ogg),
    part = (from: number, to: number) =>
      measure(
        ['-i', 'pipe:0'],
        run(
          ['-i', 'pipe:0', '-ss', String(from), '-to', String(to), '-f', 'wav', 'pipe:1'],
          heardOgg,
        ).stdout,
      );
  // The glide is over after ten seconds. The second song starts six seconds before the first ends.
  const loud = part(10, 93),
    quiet = part(101, 193);
  t.diagnostic(
    `loud ${loud.lufs} LUFS ${loud.peak} dBTP, quiet ${quiet.lufs} LUFS ${quiet.peak} dBTP`,
  );
  near(loud.lufs, quiet.lufs, 1, 'both songs:');
  near(loud.lufs, -14, 1);
  assert(loud.peak <= -0.5 && quiet.peak <= -0.5, 'the peaks keep their room');
});

test('stopping, skipping and closing end the scan of a song that is gone', async (t) => {
  const f = engineFixture(t),
    { asked, line } = lineFixture();
  f.engine.loudness = new SongLoudness(f.store, line);
  f.sink.hold = () => true;
  f.engine.enqueue([track('loud'), track('quiet')]);
  await until(() => asked.length === 1);
  const level = f.engine.mixer!.main.level;
  await f.engine.seek(30);
  assert.equal(f.engine.mixer!.main.level, level, 'a seek keeps the level that is heard');
  assert(!asked[0].signal.aborted, 'and the scan of the same song');
  await f.engine.skip();
  assert(asked[0].signal.aborted);
  await until(() => asked.length === 2);
  assert.equal(asked[1].url, file('quiet'));
  f.engine.stop();
  assert(asked[1].signal.aborted);
  f.engine.enqueue([track('loud', 100, { entryId: 'again' })]);
  await until(() => asked.length === 3);
  f.engine.close();
  assert(asked[2].signal.aborted);
});

test('with the setting off nothing is measured and the sound is untouched', async (t) => {
  const f = engineFixture(t);
  assert.equal(f.engine.settings.evenLoudness, true, 'on by default');
  f.engine.setSettings({ evenLoudness: false });
  f.sink.hold = () => true;
  f.engine.enqueue([track('loud')]);
  await until(() => f.engine.mixer);
  assert.equal(f.engine.mixer!.main.level, undefined);
  assert.deepEqual(f.store.get('song-loudness', null), null);
  const frame = await f.engine.mixer!.main.decoder.frame();
  assert.equal(frame!.length, FRAME_BYTES);
});

test('a song that is prepared for the voice quiz has no gain of its own', async (t) => {
  const f = engineFixture(t),
    song = await f.engine.prepare(track('loud'), 0, new AbortController().signal);
  assert.equal(song.level, undefined);
  song.decoder.stop();
  await song.decoder.closed;
});
