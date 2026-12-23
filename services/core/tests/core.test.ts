import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { Store } from '../src/store.ts';
import { Engine, positionFromSegments } from '../src/engine.ts';
import { Commands } from '../src/commands.ts';
import { Providers, scoreMatch, youtubeId } from '../src/providers.ts';
import { mixPcm, FRAME_BYTES, type Sink, type Prepared, type PcmDecoder } from '../src/audio.ts';
import { deferred } from './deferred.ts';
import type { Track } from '../src/types.ts';
import { parseTime } from '../src/discord.ts';
const track = (id = 'abcdefghijk', entryId = id): Track => ({
  id,
  entryId,
  title: id === 'abcdefghijk' ? 'Example song' : `Example song ${id}`,
  artist: 'Artist - Topic',
  duration: 200,
  image: '',
  live: false,
  embeddable: true,
  source: 'youtube',
});
class FakeSink implements Sink {
  ms = 0;
  playing = true;
  onIdle: ((id: string) => void) | null = null;
  onError: ((e: Error, id: string) => void) | null = null;
  play() {
    this.ms = 0;
    this.playing = true;
  }
  pause() {
    this.playing = false;
  }
  resume() {
    this.playing = true;
  }
  stop() {
    this.ms = 0;
    this.playing = false;
  }
  duration() {
    return this.ms;
  }
  advancing() {
    return this.playing;
  }
  buffering() {
    return false;
  }
}

test('English audio failures preserve diagnostic categories and ignore stale streams', () => {
  const t = setup();
  try {
    t.engine.runId = 'active';
    t.engine.recoverAudio = async () => {};
    for (const [message, reason] of [
      ['Audio decoding stopped (format).', 'decoder-failure'],
      ['Audio encoding stopped (unknown).', 'encoder-failure'],
      ['Audio encoding could not start.', 'encoder-failure'],
      ['stream-stall', 'stream-stall'],
      ['other failure', 'stream-error'],
    ] as const) {
      t.sink.onError!(new Error(message), 'active');
      assert.equal(t.engine.diagnostics.snapshot().events.at(-1)?.reason, reason);
    }
    const count = t.engine.diagnostics.snapshot().events.length;
    t.sink.onError!(new Error('Audio decoding stopped (format).'), 'stale');
    assert.equal(t.engine.diagnostics.snapshot().events.length, count);
  } finally {
    t.close();
  }
});

test('a long-running mix releases consumed segments while retaining the audible and future clocks', () => {
  const t = setup();
  try {
    t.engine.settings.radio = false;
    t.engine.connected = true;
    const segments = Array.from({ length: 1002 }, (_, i) => ({
      track: track('abcdefghijk', 'entry:' + i),
      startFrame: i * 500,
      offset: i % 7,
    }));
    t.engine.segments = [...segments];
    t.sink.ms = (1000 * 500 + 100) * 20;
    const expected = positionFromSegments(segments, t.sink.ms);
    t.engine.tick();
    assert.equal(t.engine.segments.length, 2);
    assert.deepEqual(positionFromSegments(t.engine.segments, t.sink.ms), expected);
    assert.equal(t.engine.current?.entryId, 'entry:1000');
    t.sink.ms = 1001 * 500 * 20;
    t.engine.tick();
    assert.equal(t.engine.segments.length, 1);
    assert.equal(t.engine.current?.entryId, 'entry:1001');
    assert.deepEqual(
      positionFromSegments(t.engine.segments, t.sink.ms),
      positionFromSegments(segments, t.sink.ms),
    );
  } finally {
    t.close();
  }
});

test('PCM fast paths preserve samples and never change the input during gain or fades', () => {
  const input = Buffer.alloc(FRAME_BYTES);
  for (let i = 0; i < FRAME_BYTES; i += 2) input.writeInt16LE(((i * 37) % 65536) - 32768, i);
  const original = Buffer.from(input),
    other = Buffer.alloc(FRAME_BYTES);
  for (const volume of [0, 25, 50, 100])
    for (const next of [null, other]) {
      const out = mixPcm(input, next, 0.5, volume);
      for (let i = 0; i < FRAME_BYTES; i += 2)
        assert.equal(
          out.readInt16LE(i),
          Math.round((input.readInt16LE(i) * (next ? Math.SQRT1_2 : 1) * volume) / 100) || 0,
        );
      assert.deepEqual(input, original);
    }
});
function setup(env: NodeJS.ProcessEnv = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'gutta-core-')),
    store = new Store(join(dir, 'db.sqlite')),
    providers = new Providers(store, env),
    sink = new FakeSink(),
    engine = new Engine(store, providers, sink);
  return {
    store,
    providers,
    sink,
    engine,
    close: () => {
      engine.close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function serveWave(audio: Buffer, request: IncomingMessage, response: ServerResponse) {
  const range = request.headers.range?.match(/^bytes=(\d+)-(\d*)$/);
  const start = range ? Number(range[1]) : 0;
  const end = range?.[2] ? Math.min(Number(range[2]), audio.length - 1) : audio.length - 1;
  if (
    (request.headers.range && !range) ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start > end ||
    start >= audio.length
  ) {
    response.writeHead(416, { 'Content-Range': `bytes */${audio.length}` });
    response.end();
    return;
  }
  response.writeHead(range ? 206 : 200, {
    'Content-Type': 'audio/wav',
    'Content-Length': end - start + 1,
    'Accept-Ranges': 'bytes',
    ...(range ? { 'Content-Range': `bytes ${start}-${end}/${audio.length}` } : {}),
    Connection: 'close',
  });
  response.end(audio.subarray(start, end + 1));
}

test('a cold direct concert uses one extraction and keeps the media URL private', async () => {
  const t = setup(),
    commands = new Commands(t.engine),
    song = track(),
    output = deferred<void>(),
    profiles: string[] = [];
  let audio = Buffer.alloc(0),
    timer: ReturnType<typeof setTimeout> | undefined;
  const server = createServer((request, response) => serveWave(audio, request, response));
  clearInterval(t.engine.timer);
  t.engine.connected = true;
  t.engine.settings.radio = false;
  try {
    const created = spawnSync(process.env.FFMPEG_PATH ?? 'ffmpeg', [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000:duration=1',
      '-ac',
      '2',
      '-f',
      'wav',
      'pipe:1',
    ]);
    assert.equal(created.status, 0, String(created.stderr));
    audio = created.stdout;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    assert(address && typeof address !== 'string');
    const source = 'http://127.0.0.1:' + address.port + '/private-ephemeral-source';
    t.providers.youtube = async () => {
      throw new Error('No YouTube API key');
    };
    t.providers.extract = async (args, _signal, _priority, profile = 'media') => {
      profiles.push(profile);
      assert.equal(args.at(-1), 'https://www.youtube.com/watch?v=' + song.id);
      return {
        id: song.id,
        title: song.title,
        uploader: song.artist,
        duration: 200,
        is_live: false,
        playable_in_embed: true,
        url: source,
      };
    };
    const sink: Sink = t.sink;
    sink.play = (stream, id) => {
      stream.once('error', (error) => t.sink.onError?.(error, id));
      stream.once('data', () => output.resolve());
      stream.resume();
    };
    await commands.execute(
      { action: 'enqueue', query: 'https://www.youtube.com/watch?v=' + song.id, concert: true },
      'admin',
    );
    await Promise.race([
      output.promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('No Opus from the cold concert')), 8000);
      }),
    ]);
    assert.equal(t.engine.current?.id, song.id);
    assert.equal(t.engine.current?.concert, true);
    assert.deepEqual(profiles, ['metadata']);
    assert(!JSON.stringify(t.engine.snapshot()).includes(source));
    assert(!JSON.stringify(t.store.get('recovery', null)).includes(source));
  } finally {
    clearTimeout(timer);
    commands.close();
    t.close();
    server.closeAllConnections();
    if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('stopping a cold direct concert aborts extraction and prevents fallback or playback', async () => {
  const t = setup(),
    commands = new Commands(t.engine),
    entered = deferred<AbortSignal>();
  const stopped = deferred<never>();
  t.engine.connected = true;
  t.providers.extract = async (_args, signal) => {
    assert(signal);
    entered.resolve(signal);
    signal.addEventListener('abort', () => stopped.reject(signal.reason), { once: true });
    return stopped.promise;
  };
  t.providers.video = async () => assert.fail('Stop must retire the lookup before fallback.');
  try {
    const before = t.engine.listenerCount('state');
    const opening = commands.add('https://www.youtube.com/watch?v=' + track().id, 'operator', {
      concert: true,
    });
    const rejected = assert.rejects(opening, /Playback stopped before the search finished/);
    const signal = await entered.promise;
    t.engine.stop();
    await rejected;
    assert(signal.aborted);
    assert.equal(t.engine.current, null);
    assert.deepEqual(t.engine.queue, []);
    assert.equal(t.engine.listenerCount('state'), before);
  } finally {
    commands.close();
    t.close();
  }
});

test('a fast source that fails decoding resumes through the standard resolver', async () => {
  const t = setup({ AFTERPARTY_FAST_YOUTUBE_STARTUP: '1' }),
    song = track();
  const attempts: string[] = [],
    output = deferred<void>();
  let audio = Buffer.alloc(0),
    timer: ReturnType<typeof setTimeout> | undefined;
  const server = createServer((request, response) => {
    if (request.url === '/fast') {
      response.writeHead(404);
      response.end();
      return;
    }
    response.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': audio.length });
    response.end(audio);
  });
  clearInterval(t.engine.timer);
  t.engine.connected = true;
  t.engine.settings.radio = false;
  try {
    const created = spawnSync(process.env.FFMPEG_PATH ?? 'ffmpeg', [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000:duration=1',
      '-ac',
      '2',
      '-f',
      'wav',
      'pipe:1',
    ]);
    assert.equal(created.status, 0, String(created.stderr));
    audio = created.stdout;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    assert(address && typeof address !== 'string');
    t.providers.extract = async (args) => {
      const mode = args.includes('youtube:player_skip=js') ? 'fast' : 'standard';
      attempts.push(mode);
      return {
        id: song.id,
        is_live: false,
        protocol: 'm3u8_native',
        url: `http://127.0.0.1:${address.port}/${mode}`,
        duration: 200,
      };
    };
    const sink: Sink = t.sink;
    sink.play = (stream, id) => {
      stream.once('error', (error) => t.sink.onError?.(error, id));
      stream.on('data', () => output.resolve());
    };
    await t.engine.startTrack(song);
    await Promise.race([
      output.promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('No recovered Opus packet')), 8000);
      }),
    ]);
    assert.deepEqual(attempts, ['fast', 'standard']);
    assert.equal(t.engine.current?.entryId, song.entryId);
    assert(t.engine.diagnostics.snapshot().events.some((event) => event.reason === 'recovery'));
  } finally {
    clearTimeout(timer);
    t.close();
    if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('playback preparation separates source resolution from the first decoded PCM frame', async (context) => {
  const t = setup(),
    controller = new AbortController(),
    gate = deferred<{ url: string; headers: string; duration: number }>();
  let decoder: PcmDecoder | undefined,
    now = 100;
  const phases: { reason: string; durationMs: number }[] = [];
  clearInterval(t.engine.timer);
  try {
    const source = join(
      dirname(String(t.store.db.prepare('PRAGMA database_list').get()!.file)),
      'startup.wav',
    );
    const created = spawnSync(process.env.FFMPEG_PATH ?? 'ffmpeg', [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000:duration=0.1',
      '-ac',
      '2',
      '-y',
      source,
    ]);
    assert.equal(created.status, 0, String(created.stderr));
    context.mock.method(performance, 'now', () => now);
    t.providers.stream = () => gate.promise;
    const preparing = t.engine.prepare(track(), 0, controller.signal, (reason, durationMs) =>
      phases.push({ reason, durationMs }),
    );
    assert.deepEqual(phases, [], 'no timing completes while source resolution is held');
    now = 700;
    gate.resolve({ url: source, headers: '', duration: 200 });
    decoder = (await preparing).decoder;
    assert.deepEqual(
      phases,
      [{ reason: 'source-ready', durationMs: 600 }],
      'source timing ends before decoding begins',
    );
    now = 1100;
    assert.equal((await decoder.frame())?.length, FRAME_BYTES);
    assert.deepEqual(phases, [
      { reason: 'source-ready', durationMs: 600 },
      { reason: 'decoder-ready', durationMs: 400 },
    ]);
    now = 1500;
    await decoder.frame();
    assert.equal(phases.length, 2, 'later frames never repeat the startup timing');
  } finally {
    decoder?.stop();
    controller.abort();
    await decoder?.closed;
    t.close();
  }
});

for (const rejectPlayback of [false, true])
  test(
    rejectPlayback
      ? 'skipping to the prefetched next song releases its reused decoder when the sink fails'
      : 'skipping to the prefetched next song plays audio without reopening the source',
    async (context) => {
      const t = setup(),
        first = { ...track('abcdefghijk'), concert: true },
        next = { ...track('lmnopqrstuv'), concert: true, offset: 1 };
      const commands = new Commands(t.engine);
      const extracted: string[] = [],
        output = deferred<void>();
      let audio = Buffer.alloc(0),
        timer: ReturnType<typeof setTimeout> | undefined,
        sourceRequests = 0;
      const server = createServer((request, response) => {
        if (request.url === `/${first.id}`) {
          // Keep the outgoing track alive until skip so an early EOF cannot promote the warm track.
          response.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': audio.length });
          response.write(audio.subarray(0, 64 * 1024));
          return;
        }
        sourceRequests++;
        serveWave(audio, request, response);
      });
      clearInterval(t.engine.timer);
      t.engine.connected = true;
      t.engine.settings.radio = false;
      try {
        const source = join(
          dirname(String(t.store.db.prepare('PRAGMA database_list').get()!.file)),
          'skip.wav',
        );
        const generated = spawnSync(process.env.FFMPEG_PATH ?? 'ffmpeg', [
          '-hide_banner',
          '-loglevel',
          'error',
          '-f',
          'lavfi',
          '-i',
          'sine=frequency=440:sample_rate=48000:duration=2',
          '-ac',
          '2',
          '-y',
          source,
        ]);
        assert.equal(generated.status, 0, String(generated.stderr));
        audio = readFileSync(source);
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject);
          server.listen(0, '127.0.0.1', resolve);
        });
        const address = server.address();
        assert(address && typeof address !== 'string');
        t.providers.extract = async (args) => {
          const id = new URL(args.at(-1)!).searchParams.get('v')!;
          extracted.push(id);
          return {
            id,
            is_live: false,
            protocol: 'm3u8_native',
            url: `http://127.0.0.1:${address.port}/${id}`,
            duration: 200,
          };
        };
        t.engine.queue = [next];
        await t.engine.startTrack(first);
        const old = t.engine.mixer!;
        old.prepare();
        await old.preparing;
        await old.nextRead;
        assert(old.nextFrames.length > 0, 'the queued source must deliver PCM before skip');
        const warmed = old.nextPrepared!.decoder;
        assert.deepEqual(extracted, [first.id, next.id]);
        const requestsBeforeSkip = sourceRequests;
        assert(requestsBeforeSkip > 0);
        const sink: Sink = t.sink;
        sink.play = (stream, id) => {
          if (rejectPlayback) throw new Error('Playback sink failed.');
          stream.once('error', (error) => t.sink.onError?.(error, id));
          stream.once('data', () => output.resolve());
          stream.resume();
        };
        const started = performance.now();
        await commands.execute(
          {
            action: 'skip',
            playbackKey: 'core:' + first.entryId,
            queueRevision: t.engine.revision(),
          },
          'public',
        );
        if (rejectPlayback) {
          assert(warmed.disposed, 'a failed sink must release the transferred decoder');
          assert.equal(t.engine.mixer, null);
          assert.equal(t.engine.runId, null);
          assert.equal(t.engine.lastError, 'Playback sink failed.');
          await warmed.closed;
          return;
        }
        await Promise.race([
          output.promise,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('No Opus from the skipped-to track')), 8000);
          }),
        ]);
        assert.equal(t.engine.current?.entryId, next.entryId);
        assert.equal(t.engine.snapshot().position, 1);
        assert.equal(t.engine.mixer?.main.decoder, warmed);
        assert.deepEqual(t.engine.queue, []);
        assert.deepEqual(
          extracted,
          [first.id, next.id],
          'the ready next source must not be extracted twice',
        );
        context.diagnostic(
          `First Opus after ${Math.round(performance.now() - started)} ms; source requests ${requestsBeforeSkip} before, ${sourceRequests} after skip`,
        );
        assert.equal(
          sourceRequests,
          requestsBeforeSkip,
          'skip must reuse the already-open decoder',
        );
        t.engine.stop();
        await warmed.closed;
        assert(warmed.disposed, 'the new mixer must clean up the transferred decoder');
      } finally {
        clearTimeout(timer);
        commands.close();
        t.close();
        server.closeAllConnections();
        if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    },
  );

test('current playback timings ignore retired source generations', async () => {
  const t = setup(),
    gate = deferred<Prepared>();
  let report: ((reason: 'source-ready' | 'decoder-ready', durationMs: number) => void) | undefined,
    stopped = 0;
  let starting: Promise<void> | undefined;
  clearInterval(t.engine.timer);
  try {
    t.engine.prepare = async (_track, _offset, _signal, onTiming) => {
      report = onTiming;
      return gate.promise;
    };
    starting = t.engine.startTrack(track());
    assert.equal(typeof report, 'function', 'current playback wires phase timing into preparation');
    report!('source-ready', 123);
    t.engine.stop(false);
    report!('decoder-ready', 456);
    gate.resolve({
      track: track(),
      decoder: {
        stop() {
          stopped++;
        },
      } as PcmDecoder,
    });
    await starting;
    assert.deepEqual(
      t.engine.diagnostics
        .snapshot()
        .events.map(({ reason, durationMs }) => ({ reason, durationMs })),
      [{ reason: 'source-ready', durationMs: 123 }],
    );
    assert.equal(stopped, 1, 'retired prepared audio is still disposed');
  } finally {
    t.engine.stop(false);
    gate.resolve({ track: track(), decoder: { stop() {} } as PcmDecoder });
    await starting;
    t.close();
  }
});

test('cancelled or failed source resolution cannot report successful startup timings', async () => {
  for (const fail of [false, true]) {
    const t = setup(),
      controller = new AbortController(),
      gate = deferred<{ url: string; headers: string; duration: number }>(),
      phases: unknown[] = [];
    clearInterval(t.engine.timer);
    try {
      t.providers.stream = () => gate.promise;
      const preparing = t.engine.prepare(track(), 0, controller.signal, (...phase) =>
        phases.push(phase),
      );
      const rejected = assert.rejects(
        preparing,
        fail ? /synthetic source failure/ : /Playback cancelled/,
      );
      if (fail) gate.reject(new Error('synthetic source failure'));
      else {
        controller.abort();
        gate.resolve({
          url: 'https://private.invalid/?token=synthetic',
          headers: 'Authorization: synthetic\r\n',
          duration: 200,
        });
      }
      await rejected;
      assert.deepEqual(phases, []);
    } finally {
      controller.abort();
      t.close();
    }
  }
});

test('a failed decoder reports source timing without a false PCM-ready event or private source data', async () => {
  const t = setup(),
    controller = new AbortController(),
    phases: { reason: string; durationMs: number }[] = [];
  let decoder: PcmDecoder | undefined;
  clearInterval(t.engine.timer);
  try {
    const source = join(
      dirname(String(t.store.db.prepare('PRAGMA database_list').get()!.file)),
      'private-synthetic-missing.wav',
    );
    t.providers.stream = async () => ({ url: source, headers: '', duration: 200 });
    decoder = (
      await t.engine.prepare(track(), 0, controller.signal, (reason, durationMs) =>
        phases.push({ reason, durationMs }),
      )
    ).decoder;
    await assert.rejects(decoder.frame(), /Audio decoding stopped/);
    assert.deepEqual(
      phases.map((phase) => phase.reason),
      ['source-ready'],
    );
    assert(phases.every((phase) => Number.isFinite(phase.durationMs) && phase.durationMs >= 0));
    assert.equal(JSON.stringify(phases).includes('private-synthetic'), false);
  } finally {
    decoder?.stop();
    controller.abort();
    await decoder?.closed;
    t.close();
  }
});

test('seeking opts into source reuse while audio recovery requires fresh resolution', async () => {
  const t = setup();
  try {
    const reuse: (string | undefined)[] = [];
    t.engine.connected = true;
    t.engine.current = track();
    t.engine.startTrack = async (_track, _offset, _paused, reuseSource) => {
      reuse.push(reuseSource);
    };
    await t.engine.seek(20);
    await t.engine.recoverAudio();
    assert.deepEqual(reuse, ['seek', 'standard'], 'audio recovery always resolves a fresh source');
  } finally {
    t.close();
  }
});

test('seek preparation reaches the retained provider source while ordinary preparation remains fresh', async () => {
  const t = setup(),
    controller = new AbortController(),
    seeking = new AbortController();
  let decoder: PcmDecoder | undefined,
    calls = 0;
  const phases: { reason: string; durationMs: number }[] = [];
  const report = (reason: string, durationMs: number) => phases.push({ reason, durationMs });
  let audio = Buffer.alloc(0),
    requests = 0;
  const server = createServer((request, response) => {
    requests++;
    serveWave(audio, request, response);
  });
  clearInterval(t.engine.timer);
  try {
    const source = join(
        dirname(String(t.store.db.prepare('PRAGMA database_list').get()!.file)),
        'seek.wav',
      ),
      ffmpeg = process.env.FFMPEG_PATH ?? 'ffmpeg';
    const created = spawnSync(ffmpeg, [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000:duration=2',
      '-ac',
      '2',
      '-y',
      source,
    ]);
    assert.equal(created.status, 0, String(created.stderr));
    audio = readFileSync(source);
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    assert(address && typeof address !== 'string');
    t.providers.extract = async (_args, _signal, _priority, _profile, onTiming) => {
      calls++;
      onTiming?.({ waitMs: 30, runMs: 40 });
      return { url: `http://127.0.0.1:${address.port}/synthetic.wav`, duration: 2 };
    };
    const song = track();
    decoder = (await t.engine.prepare(song, 0, controller.signal, report)).decoder;
    assert.deepEqual(phases.slice(0, 2), [
      { reason: 'extractor-wait', durationMs: 30 },
      { reason: 'extractor-run', durationMs: 40 },
    ]);
    assert.equal((await decoder.frame())?.length, FRAME_BYTES);
    decoder.stop();
    await decoder.closed;
    controller.abort();
    phases.length = 0;
    const prepared = await t.engine.prepare(song, 0.02, seeking.signal, report, 'seek');
    decoder = prepared.decoder;
    assert.deepEqual(
      phases.map(({ reason }) => reason),
      ['source-ready'],
    );
    const frame = await decoder.frame();
    decoder.stop();
    await decoder.closed;
    assert.equal(calls, 1, 'the actual prepare/provider path must skip duplicate seek extraction');
    assert.equal(prepared.track.duration, 2);
    const expected = spawnSync(ffmpeg, [
      '-hide_banner',
      '-loglevel',
      'error',
      '-nostdin',
      '-ss',
      '0.02',
      '-i',
      source,
      '-vn',
      '-ac',
      '2',
      '-ar',
      '48000',
      '-f',
      's16le',
      'pipe:1',
    ]);
    assert.equal(expected.status, 0, String(expected.stderr));
    assert.equal(
      frame?.equals(expected.stdout.subarray(0, FRAME_BYTES)),
      true,
      'reused source still decodes the requested new offset',
    );
    assert(
      requests >= 2,
      'each preparation opens its own decoder source, including any range reads',
    );
    decoder = (await t.engine.prepare(song, 0, seeking.signal)).decoder;
    decoder.stop();
    await decoder.closed;
    assert.equal(
      calls,
      2,
      'a new playback or recovery resolves independently of the retained source',
    );
  } finally {
    decoder?.stop();
    controller.abort();
    seeking.abort();
    await decoder?.closed;
    if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    t.close();
  }
});
test('media clock uses consumed audio, including incoming crossfade offset', () => {
  const segments = [
    { track: track(), startFrame: 0, offset: 10 },
    { track: track('bcdefghijkl'), startFrame: 500, offset: 0 },
  ];
  assert.equal(positionFromSegments(segments, 9000).position, 19);
  assert.equal(positionFromSegments(segments, 10000).track?.id, 'bcdefghijkl');
  assert.equal(positionFromSegments(segments, 13000).position, 3);
});
test('public state excludes requester identity and private fields', () => {
  const t = setup();
  try {
    t.engine.current = { ...track(), requestedBy: 'private-member-id' };
    t.engine.queue = [{ ...track('bcdefghijkl'), requestedBy: 'private-member-id' }];
    const text = JSON.stringify(t.engine.snapshot());
    assert(!text.includes('private-member-id'));
    assert(!text.includes('requestedBy'));
  } finally {
    t.close();
  }
});
test('history records actual consumed audio once, not a cue or a retry', () => {
  const t = setup();
  try {
    t.engine.connected = true;
    t.engine.current = { ...track(), concert: true };
    t.engine.segments = [{ track: t.engine.current, startFrame: 0, offset: 0 }];
    t.engine.tick();
    assert.equal(t.store.history().length, 0);
    t.sink.ms = 20;
    t.engine.tick();
    t.engine.tick();
    assert.equal(t.store.history().length, 1);
    t.engine.pause();
    t.engine.resume();
    t.engine.tick();
    assert.equal(t.store.history().length, 1);
  } finally {
    t.close();
  }
});
test('public commands cannot reach admin controls', async () => {
  const t = setup();
  try {
    const commands = new Commands(t.engine);
    await assert.rejects(commands.execute({ action: 'stop' }, 'public'), /administrator access/);
    await assert.rejects(
      commands.execute({ action: 'volume', value: 10 }, 'public'),
      /administrator access/,
    );
  } finally {
    t.close();
  }
});
test('stale queue revision cannot skip a newer song', async () => {
  const t = setup();
  try {
    t.engine.connected = true;
    const commands = new Commands(t.engine);
    t.engine.current = { ...track(), concert: true };
    await assert.rejects(
      commands.execute(
        { action: 'skip', queueRevision: 'old', playbackKey: 'core:abcdefghijk' },
        'public',
      ),
      /The queue has changed/,
    );
  } finally {
    t.close();
  }
});
test('late search results after stop cannot restart playback', async () => {
  const t = setup();
  try {
    t.engine.connected = true;
    let resolve!: (tracks: Track[]) => void;
    t.providers.resolve = () => new Promise((r) => (resolve = r));
    const commands = new Commands(t.engine);
    const result = commands.add('song');
    t.engine.stop();
    resolve([track()]);
    await assert.rejects(result, /stopped before the search/);
    assert.equal(t.engine.queue.length, 0);
  } finally {
    t.close();
  }
});
test('concurrent search completions retain request order', async () => {
  const t = setup();
  try {
    t.engine.connected = true;
    t.engine.current = track();
    let first!: (tracks: Track[]) => void;
    t.providers.resolve = (q) =>
      q === 'first' ? new Promise((r) => (first = r)) : Promise.resolve([track('cdefghijklm')]);
    const c = new Commands(t.engine);
    const one = c.add('first'),
      two = c.add('second');
    first([track('bcdefghijkl')]);
    await Promise.all([one, two]);
    assert.deepEqual(
      t.engine.queue.map((t) => t.id),
      ['bcdefghijkl', 'cdefghijklm'],
    );
  } finally {
    t.close();
  }
});
test('duplicate enqueue is rejected at commit time', () => {
  const t = setup();
  try {
    t.engine.enqueue([track()]);
    assert.throws(() => t.engine.enqueue([track()]), /already/);
    assert.equal(t.engine.queue.length, 1);
  } finally {
    t.close();
  }
});
test('claimed jobs survive restart and are never blindly replayed', () => {
  const t = setup();
  try {
    assert.equal(t.store.job('id', { action: 'skip' }), null);
    assert.equal(t.store.job('id', {})?.status, 'processing');
    t.store.finishJob('id', 'done', 'OK');
    assert.equal(t.store.job('id', {})?.status, 'done');
  } finally {
    t.close();
  }
});
test('volume mixing remains bounded and preserves chosen gain through a fade', () => {
  const a = Buffer.alloc(FRAME_BYTES),
    b = Buffer.alloc(FRAME_BYTES);
  for (let i = 0; i < FRAME_BYTES; i += 2) {
    a.writeInt16LE(20000, i);
    b.writeInt16LE(10000, i);
  }
  // Halfway through a fade both songs have half their power.
  assert.equal(mixPcm(a, b, 0.5, 100).readInt16LE(0), Math.round(30000 * Math.SQRT1_2));
  assert.equal(mixPcm(a, b, 0.5, 50).readInt16LE(0), Math.round(15000 * Math.SQRT1_2));
  assert.equal(mixPcm(a, a, 0.5, 100).readInt16LE(0), 28284);
  assert.equal(mixPcm(a, b, 0, 100).readInt16LE(0), 20000);
  assert.equal(mixPcm(a, b, 1, 100).readInt16LE(0), 10000);
  assert.equal(mixPcm(a, null, 0, 0).readInt16LE(0), 0);
});
test('Spotify matching rejects wrong artists and compilation lengths', () => {
  const source = { title: 'Example Song', artist: 'Artist', duration: 200 };
  assert(scoreMatch(source, track()) > 0.9);
  assert.equal(
    scoreMatch(source, { ...track(), artist: 'Different', title: 'Different Example Song' }),
    0,
  );
  assert.equal(scoreMatch(source, { ...track(), duration: 900 }), 0);
});
test('only trusted YouTube forms produce video IDs', () => {
  assert.equal(youtubeId('https://youtu.be/abcdefghijk'), 'abcdefghijk');
  assert.equal(youtubeId('https://youtube.com/watch?v=abcdefghijk'), 'abcdefghijk');
  assert.equal(youtubeId('https://youtube.com.evil.example/watch?v=abcdefghijk'), null);
});
test('time input is parsed and invalid input rejected', () => {
  assert.equal(parseTime('1:30'), 90);
  assert.equal(parseTime('1h 2m 3s'), 3723);
  assert.throws(() => parseTime('NaN'));
});
test('signed short-lived command tickets cannot be modified, expired, or signed with a different key', async () => {
  const { createHmac, randomUUID } = await import('node:crypto');
  const { verifyTicket } = await import('../src/tickets.ts');
  const sign = (data: unknown, key = 'test') => {
    const payload = Buffer.from(JSON.stringify(data)).toString('base64url');
    return payload + '.' + createHmac('sha256', key).update(payload).digest('base64url');
  };
  const claims = {
    id: 'public:' + randomUUID(),
    scope: 'public',
    action: 'pause',
    aud: 'gutta-krutt-core',
    exp: Date.now() + 30000,
  };
  assert.equal(verifyTicket(sign(claims), 'test').action, 'pause');
  assert.throws(() => verifyTicket(sign(claims, 'wrong'), 'test'));
  assert.throws(() => verifyTicket(sign({ ...claims, exp: Date.now() - 1 }), 'test'));
  assert.throws(() => verifyTicket(sign({ ...claims, aud: 'other' }), 'test'));
  assert.throws(() => verifyTicket(sign({ ...claims, exp: Date.now() + 120000 }), 'test'));
});
test('concert rejects non-embeddable media before changing the shared queue', async () => {
  const t = setup();
  try {
    t.engine.connected = true;
    t.engine.current = track();
    t.providers.resolve = async () => [{ ...track('bcdefghijkl'), embeddable: false }];
    const commands = new Commands(t.engine);
    await assert.rejects(
      commands.add('bcdefghijkl', 'listener', { concert: true }),
      /cannot be shown/,
    );
    assert.equal(t.engine.queue.length, 0);
    t.providers.resolve = async () => [track('bcdefghijkl')];
    await commands.add('bcdefghijkl', 'listener', { concert: true });
    assert.equal(t.engine.queue.length, 1);
    assert.equal(t.engine.queue[0].requestedBy, 'listener');
  } finally {
    t.close();
  }
});

test('ordinary Discord music is absent from the website while concert intent survives persistence', async () => {
  const t = setup();
  try {
    t.engine.connected = true;
    t.engine.current = track();
    t.providers.resolve = async () => [track('bcdefghijkl')];
    const c = new Commands(t.engine);
    await c.add('song', 'listener', { concert: true });
    assert.equal(t.engine.websiteSnapshot().current, null);
    assert.equal(t.engine.websiteSnapshot().playing, false);
    assert.equal(t.engine.websiteSnapshot().queue.length, 1);
    assert.equal(t.store.get<Track[]>('queue', [])[0]?.concert, true);
    await assert.rejects(
      c.execute({ action: 'pause', playbackKey: 'core:abcdefghijk' }, 'public'),
      /The concert has changed/,
    );
    t.engine.current = t.engine.queue[0];
    assert.equal(t.engine.websiteSnapshot().current?.id, 'bcdefghijkl');
    await c.execute({ action: 'pause', playbackKey: 'core:' + t.engine.current.entryId }, 'public');
    assert.equal(t.engine.paused, true);
  } finally {
    t.close();
  }
});

test('ordinary music retains Discord history without becoming a website concert', () => {
  const t = setup();
  try {
    t.engine.connected = true;
    t.engine.current = track();
    t.engine.segments = [{ track: t.engine.current, startFrame: 0, offset: 0 }];
    t.sink.ms = 20;
    t.engine.tick();
    assert.equal(t.store.history().length, 1);
    assert.equal(t.store.history()[0].video.concert, false);
    assert.equal(t.engine.websiteSnapshot().current, null);
  } finally {
    t.close();
  }
});

test('radio queues early, deduplicates concurrent lookups and keeps additions in order', async () => {
  const t = setup();
  try {
    t.engine.connected = true;
    t.engine.current = track();
    let calls = 0;
    t.providers.radio = async () => {
      calls++;
      return track('radio123456');
    };
    t.engine.tick();
    await t.engine.ensureRadio();
    assert.equal(calls, 1);
    assert.equal(t.engine.queue[0].radio, true);
    assert.equal(t.sink.duration(), 0);
    t.engine.enqueue([track('manual12345')]);
    assert.deepEqual(
      t.engine.queue.map((t) => t.id),
      ['radio123456', 'manual12345'],
    );
    t.engine.setSettings({ radio: false });
    assert.deepEqual(
      t.engine.queue.map((t) => t.id),
      ['manual12345'],
    );
  } finally {
    t.close();
  }
});

test('radio continues website concerts with public embeddable YouTube tracks', async () => {
  const t = setup();
  try {
    t.engine.connected = true;
    t.engine.current = { ...track(), concert: true };
    t.providers.radio = async () => track('radio123456');
    await t.engine.ensureRadio();
    assert.equal(t.engine.queue[0]?.concert, true);
    assert.equal(t.engine.queue[0]?.radio, true);
    assert.equal(t.engine.websiteSnapshot().queue[0]?.id, 'radio123456');
  } finally {
    t.close();
  }
});

test('website enqueue continues into radio while ordinary admin music stays private', async () => {
  for (const scope of ['public', 'admin'] as const) {
    const t = setup();
    try {
      t.engine.connected = true;
      t.providers.resolve = async () => [track()];
      t.providers.radio = async () => track('radio123456');
      t.engine.startTrack = async (selected) => {
        t.engine.generation++;
        t.engine.current = selected;
      };
      await new Commands(t.engine).execute({ action: 'enqueue', videoId: 'abcdefghijk' }, scope);
      assert.equal(t.engine.current?.concert, scope === 'public');
      await t.engine.ensureRadio();
      await t.engine.naturalNext();
      assert.equal(t.engine.current?.id, 'radio123456');
      assert.equal(t.engine.current?.concert, scope === 'public');
      assert.equal(
        t.engine.websiteSnapshot().current?.id,
        scope === 'public' ? 'radio123456' : undefined,
      );
    } finally {
      t.close();
    }
  }
});

test('concert radio cannot introduce SoundCloud or unembeddable tracks', async () => {
  for (const candidate of [
    { ...track('radio123456'), source: 'soundcloud' as const },
    { ...track('radio123456'), embeddable: false },
  ]) {
    const t = setup();
    try {
      t.engine.connected = true;
      t.engine.current = { ...track(), concert: true };
      t.providers.radio = async () => candidate;
      await t.engine.ensureRadio();
      assert.equal(t.engine.queue.length, 0);
      assert(t.engine.radioError);
    } finally {
      t.close();
    }
  }
});
test('late radio result cannot survive stop, a manual selection or disabling radio', async () => {
  for (const action of ['stop', 'manual', 'disable']) {
    const t = setup();
    try {
      t.engine.connected = true;
      t.engine.current = track();
      let finish!: (track: Track) => void;
      t.providers.radio = () => new Promise((r) => (finish = r));
      const job = t.engine.ensureRadio();
      if (action === 'stop') t.engine.stop();
      else if (action === 'manual') t.engine.enqueue([track('manual12345')]);
      else t.engine.setSettings({ radio: false });
      finish(track('radio123456'));
      await job;
      assert(!t.engine.queue.some((t) => t.radio));
      assert.equal(t.engine.queue.length, action === 'manual' ? 1 : 0);
    } finally {
      t.close();
    }
  }
});
test('radio lookup failure does not reject playback or retry every clock tick', async () => {
  const t = setup();
  try {
    t.engine.connected = true;
    t.engine.current = track();
    let calls = 0;
    t.providers.radio = async () => {
      calls++;
      throw Error('quota');
    };
    await t.engine.ensureRadio();
    await t.engine.ensureRadio();
    assert.equal(calls, 1);
    assert(t.engine.radioError);
    assert.equal(t.engine.current.id, 'abcdefghijk');
  } finally {
    t.close();
  }
});

test('radio retries temporary failure after a cooldown and queues a recovered result', async (context) => {
  const t = setup();
  let now = 1000;
  context.mock.method(Date, 'now', () => now);
  try {
    t.engine.connected = true;
    t.engine.current = track();
    let calls = 0;
    t.providers.radio = async () => {
      if (++calls === 1) throw Error('temporary failure');
      return track('radio123456');
    };
    await t.engine.ensureRadio();
    await t.engine.ensureRadio();
    assert.equal(calls, 1);
    now += 15000;
    await t.engine.ensureRadio();
    assert.equal(calls, 2);
    assert.equal(t.engine.queue[0]?.id, 'radio123456');
    assert.equal(t.engine.radioError, '');
  } finally {
    t.close();
  }
});

test('empty radio results retry at most three times per song and report no matches', async (context) => {
  const t = setup();
  let now = 1000;
  context.mock.method(Date, 'now', () => now);
  try {
    t.engine.connected = true;
    t.engine.current = track();
    let calls = 0;
    t.providers.radio = async () => {
      calls++;
      return null;
    };
    for (let i = 0; i < 5; i++) {
      await t.engine.ensureRadio();
      now += 15000;
    }
    assert.equal(calls, 3);
    assert(t.engine.radioError);
    assert.equal(t.engine.queue.length, 0);
  } finally {
    t.close();
  }
});

test('re-enabling radio discards the disabled lookup and starts a fresh selection', async () => {
  const t = setup(),
    pending = deferred<Track>();
  try {
    t.engine.connected = true;
    t.engine.current = track();
    let calls = 0;
    t.providers.radio = async () => (++calls === 1 ? pending.promise : track('newradio123'));
    const old = t.engine.ensureRadio();
    t.engine.setSettings({ radio: false });
    t.engine.setSettings({ radio: true });
    pending.resolve(track('oldradio123'));
    await old;
    assert.equal(t.engine.queue.length, 0);
    await t.engine.ensureRadio();
    assert.equal(calls, 2);
    assert.equal(t.engine.queue[0]?.id, 'newradio123');
  } finally {
    t.close();
  }
});

test('requesting a radio suggestion explicitly promotes it to a manual choice', () => {
  const t = setup();
  try {
    t.engine.current = track();
    t.engine.queue = [{ ...track('radio123456'), radio: true }];
    t.engine.enqueue([{ ...track('radio123456'), requestedBy: 'listener' }]);
    assert.equal(t.engine.queue.length, 1);
    assert.equal(t.engine.queue[0].radio, undefined);
    assert.equal(t.engine.queue[0].requestedBy, 'listener');
  } finally {
    t.close();
  }
});

test('skipping an early radio suggestion records cooldown without blocking manual replay', async () => {
  const t = setup();
  try {
    t.engine.current = { ...track(), radio: true };
    await t.engine.skip();
    assert(t.store.get<Record<string, number>>('radio-skips', {})[track().id]);
    assert.equal(t.engine.enqueue([track()]), 1);
  } finally {
    t.close();
  }
});

test('clock and recovery avoid snapshots while preserving position and revision', () => {
  const t = setup();
  try {
    t.engine.settings.radio = false;
    t.engine.current = track();
    t.engine.segments = [{ track: t.engine.current, startFrame: 0, offset: 10 }];
    t.engine.lastEntry = t.engine.current.entryId;
    t.sink.ms = 2000;
    let snapshots = 0,
      clocks = 0;
    const snapshot = t.engine.snapshot.bind(t.engine);
    t.engine.snapshot = () => {
      snapshots++;
      return snapshot();
    };
    t.engine.on('clock', () => clocks++);
    const revision = t.engine.revision();
    t.engine.tick();
    assert.equal(snapshots, 0);
    assert.equal(clocks, 1);
    assert.equal(t.store.get<{ position: number } | null>('recovery', null)?.position, 12);
    assert.equal(t.engine.revision(), revision);
    t.engine.queue.push(track('bcdefghijkl'));
    assert.notEqual(t.engine.revision(), revision);
    const added = t.engine.revision();
    t.engine.queue[0].entryId = 'replacement';
    assert.notEqual(t.engine.revision(), added);
    t.engine.pause();
    t.engine.checkpoint();
    assert.equal(t.store.get<{ paused: boolean } | null>('recovery', null)?.paused, true);
  } finally {
    t.close();
  }
});

test('pause and resume durably replace recovery intent before a clock tick or state notification', () => {
  for (const paused of [true, false]) {
    const t = setup();
    let reopened: Store | undefined;
    try {
      clearInterval(t.engine.timer);
      t.engine.connected = true;
      t.engine.current = track();
      t.engine.segments = [{ track: t.engine.current, startFrame: 0, offset: 10 }];
      t.sink.ms = 2000;
      t.engine.paused = !paused;
      t.engine.checkpoint();
      t.engine.on('state', () =>
        assert.equal(
          t.store.get<{ paused: boolean }>('recovery', { paused: !paused }).paused,
          paused,
          'intent is durable before publishing its state change',
        ),
      );
      if (paused) t.engine.pause();
      else t.engine.resume();
      const file = String(t.store.db.prepare('PRAGMA database_list').get()!.file);
      reopened = new Store(file);
      const recovery = reopened.get<{ paused: boolean; position: number; track: Track } | null>(
        'recovery',
        null,
      );
      assert.equal(recovery?.paused, paused);
      assert.equal(recovery?.position, 12);
      assert.equal(recovery?.track.entryId, t.engine.current.entryId);
    } finally {
      t.engine.removeAllListeners('state');
      reopened?.close();
      t.close();
    }
  }
});

test('a superseded paused seek cannot pause its replacement or reject after stop', async () => {
  for (const action of ['replace', 'stop']) {
    const t = setup(),
      pending = deferred<Prepared>(),
      replacement = deferred<Prepared>();
    let newer: Promise<void> | undefined;
    try {
      t.engine.current = track();
      t.engine.paused = true;
      t.engine.prepare = async (song) =>
        song.id === track().id ? pending.promise : replacement.promise;
      const seek = t.engine.seek(10);
      if (action === 'replace') newer = t.engine.startTrack(track('bcdefghijkl'));
      else t.engine.stop();
      pending.reject(Error('cancelled preparation'));
      await seek;
      assert.equal(t.engine.paused, false);
      assert.equal(t.engine.current?.id, action === 'replace' ? 'bcdefghijkl' : undefined);
    } finally {
      t.engine.stop();
      if (newer) {
        replacement.reject(Error('test cleanup'));
        await newer;
      }
      t.close();
    }
  }
});

test('pause state remains visible during seek and accepts newer pause or resume intent', async () => {
  for (const paused of [false, true]) {
    const t = setup(),
      pending = deferred<Prepared>();
    try {
      t.engine.connected = true;
      t.engine.current = track();
      t.engine.paused = !paused;
      t.engine.prepare = () => pending.promise;
      const seek = t.engine.seek(10);
      assert.equal(t.engine.paused, !paused);
      if (paused) t.engine.pause();
      else t.engine.resume();
      pending.resolve({
        track: track(),
        decoder: { frame: async () => null, stop: () => {} } as PcmDecoder,
      });
      await seek;
      assert.equal(t.engine.paused, paused);
      assert.equal(t.sink.playing, !paused);
    } finally {
      t.close();
    }
  }
});

test('a pending seek publishes and durably retains its intended offset without advancing during extraction', async () => {
  const t = setup(),
    pending = deferred<Prepared>();
  let seek: Promise<void> | undefined;
  try {
    clearInterval(t.engine.timer);
    t.engine.connected = true;
    t.engine.current = { ...track(), concert: true };
    t.engine.segments = [{ track: t.engine.current, startFrame: 0, offset: 12 }];
    t.sink.ms = 2000;
    const playback = t.engine.snapshot().playbackKey,
      revision = t.engine.revision();
    t.engine.prepare = () => pending.promise;
    seek = t.engine.seek(42.75);
    assert.equal(t.engine.snapshot().position, 42.75);
    assert.equal(t.engine.snapshot().buffering, true);
    assert.equal(t.engine.snapshot().playbackKey, playback);
    assert.equal(t.engine.revision(), revision);
    assert.equal(
      t.store.get<{ position: number }>('recovery', { position: -1 }).position,
      42.75,
      'seek is durable before a periodic tick',
    );
    t.sink.ms = 5000;
    t.engine.tick();
    assert.equal(
      t.engine.snapshot().position,
      42.75,
      'an old sink clock cannot advance pending extraction',
    );
    t.engine.pause();
    assert.deepEqual(
      t.store.get<{ position: number; paused: boolean }>('recovery', {
        position: -1,
        paused: false,
      }).position,
      42.75,
    );
    assert.equal(t.store.get<{ paused: boolean }>('recovery', { paused: false }).paused, true);
    const reopened = new Store(String(t.store.db.prepare('PRAGMA database_list').get()!.file));
    try {
      const recovery = reopened.get<{ position: number; paused: boolean; track: Track }>(
        'recovery',
        null!,
      );
      assert.equal(recovery.position, 42.75);
      assert.equal(recovery.paused, true);
      assert.equal(recovery.track.entryId, t.engine.current.entryId);
    } finally {
      reopened.close();
    }
  } finally {
    t.engine.stop();
    pending.reject(Error('test cleanup'));
    await seek;
    t.close();
  }
});

test('pause checkpoints pair the consumed crossfade entry with its offset before the next clock tick', () => {
  const t = setup();
  let restored: Engine | undefined;
  try {
    clearInterval(t.engine.timer);
    const outgoing = track('outgoing000'),
      incoming = track('incoming000'),
      later = track('later000000');
    t.engine.connected = true;
    t.engine.current = outgoing;
    t.engine.queue = [incoming, later];
    t.engine.segments = [
      { track: outgoing, startFrame: 0, offset: 30 },
      { track: incoming, startFrame: 500, offset: 7 },
    ];
    t.sink.ms = 12000;
    t.engine.persist();
    t.engine.pause();
    const checkpoint = t.store.get<{ track: Track; position: number; paused: boolean }>(
      'recovery',
      null!,
    );
    assert.equal(checkpoint.track.entryId, incoming.entryId);
    assert.equal(checkpoint.position, 9);
    assert.equal(checkpoint.paused, true);
    restored = new Engine(t.store, t.providers, new FakeSink());
    clearInterval(restored.timer);
    assert.deepEqual(
      restored.queue.map((item) => item.entryId),
      [incoming.entryId, later.entryId],
    );
    assert.equal(
      restored.queue[0].offset,
      9,
      'an already queued active entry must retain the checkpoint offset',
    );
    assert.equal(restored.connected, false, 'reading recovery does not start audio');
  } finally {
    restored?.close();
    t.close();
  }
});

test('shutdown preserves the pending paused checkpoint until voice playback can be restored', () => {
  const t = setup();
  let restored: Engine | undefined;
  try {
    const song = track();
    const checkpoint = { track: song, position: 61.25, paused: true };
    t.store.set('recovery', checkpoint);

    for (let restart = 0; restart < 2; restart++) {
      restored = new Engine(t.store, t.providers, new FakeSink());
      assert.equal(restored.queue[0].offset, checkpoint.position);
      assert.equal(restored.current, null);
      restored.checkpoint();
      restored.close();
      restored = undefined;
      assert.deepEqual(t.store.get('recovery', null), checkpoint);
    }

    restored = new Engine(t.store, t.providers, new FakeSink());
    restored.stop();
    restored.checkpoint();
    assert.equal(t.store.get('recovery', null), null);
  } finally {
    restored?.close();
    t.close();
  }
});

for (const consumed of [9980, 10000, 12000])
  test(`seek targets the consumed recording at crossfade boundary ${consumed} ms`, async () => {
    const t = setup(),
      pending = deferred<Prepared>();
    let seeking: Promise<void> | undefined;
    try {
      clearInterval(t.engine.timer);
      const outgoing = track('outgoing000'),
        incoming = track('incoming000'),
        later = track('later000000');
      t.engine.connected = true;
      t.engine.current = outgoing;
      t.engine.queue = [incoming, later];
      t.engine.paused = true;
      t.engine.segments = [
        { track: outgoing, startFrame: 0, offset: 30 },
        { track: incoming, startFrame: 500, offset: 7 },
      ];
      t.sink.ms = consumed;
      const expected = consumed < 10000 ? outgoing : incoming;
      t.engine.prepare = (song, offset) => {
        assert.equal(song.entryId, expected.entryId);
        assert.equal(offset, 42);
        return pending.promise;
      };
      seeking = t.engine.seek(42);
      assert.equal(t.engine.current?.entryId, expected.entryId);
      assert.equal(t.engine.snapshot().position, 42);
      assert.deepEqual(
        t.engine.queue.map((item) => item.entryId),
        consumed < 10000 ? [incoming.entryId, later.entryId] : [later.entryId],
      );
      assert.equal(t.engine.paused, true);
    } finally {
      t.engine.stop();
      pending.reject(Error('test cleanup'));
      await seeking;
      t.close();
    }
  });

for (const count of [1, 2])
  test(`numbered skip ${count} cannot restart the already consumed incoming crossfade entry`, async () => {
    const t = setup();
    try {
      clearInterval(t.engine.timer);
      const outgoing = track('outgoing000'),
        incoming = track('incoming000'),
        later = track('later000000'),
        last = track('last0000000');
      t.engine.connected = true;
      t.engine.current = outgoing;
      t.engine.queue = [incoming, later, last];
      t.engine.segments = [
        { track: outgoing, startFrame: 0, offset: 30 },
        { track: incoming, startFrame: 500, offset: 7 },
      ];
      t.sink.ms = 12000;
      assert.deepEqual(
        t.engine.snapshot().queue.map((item) => item.id),
        [later.id, last.id],
      );
      const before = structuredClone({ current: t.engine.current, queue: t.engine.queue });
      await assert.rejects(t.engine.skip(4), /Invalid number/);
      assert.deepEqual(
        { current: t.engine.current, queue: t.engine.queue },
        before,
        'invalid counts cannot consume an entry',
      );
      const starts: Track[] = [];
      t.engine.startTrack = async (song) => {
        starts.push(song);
      };
      await t.engine.skip(count);
      assert.deepEqual(
        starts.map((item) => item.entryId),
        [count === 1 ? later.entryId : last.entryId],
      );
      assert.deepEqual(
        t.engine.queue.map((item) => item.entryId),
        count === 1 ? [last.entryId] : [],
      );
    } finally {
      t.close();
    }
  });

test('natural radio completion preserves a pause received while discovery was pending', async () => {
  const t = setup(),
    pending = deferred<void>();
  try {
    clearInterval(t.engine.timer);
    t.engine.connected = true;
    t.engine.current = track();
    t.engine.ensureRadio = () => pending.promise;
    const started: { track: Track; paused: boolean }[] = [];
    t.engine.startTrack = async (song, _offset, paused = false) => {
      started.push({ track: song, paused });
    };
    const completion = t.engine.naturalNext();
    t.engine.pause();
    t.engine.queue.push(track('bcdefghijkl'));
    pending.resolve();
    await completion;
    assert.equal(started.length, 1);
    assert.equal(started[0].paused, true);
    assert.equal(started[0].track.id, 'bcdefghijkl');
  } finally {
    pending.resolve();
    t.close();
  }
});

test('failed preparation keeps the latest pause intent when cueing the next queued song', async () => {
  const t = setup(),
    first = deferred<Prepared>(),
    next = deferred<Prepared>();
  let seek: Promise<void> | undefined;
  try {
    clearInterval(t.engine.timer);
    t.engine.connected = true;
    t.engine.current = track();
    t.engine.queue = [track('bcdefghijkl')];
    t.engine.prepare = (song) => (song.id === 'abcdefghijk' ? first.promise : next.promise);
    seek = t.engine.seek(30);
    t.engine.pause();
    first.reject(Error('synthetic extraction failure'));
    await seek;
    assert.equal(t.engine.current?.id, 'bcdefghijkl');
    assert.equal(t.engine.paused, true);
    assert.equal(t.sink.playing, false);
    assert.equal(t.store.get<{ paused: boolean; track: Track }>('recovery', null!).paused, true);
    assert.equal(t.store.get<{ track: Track }>('recovery', null!).track.id, 'bcdefghijkl');
  } finally {
    t.engine.stop();
    first.reject(Error('test cleanup'));
    next.reject(Error('test cleanup'));
    await seek;
    await Promise.resolve();
    t.close();
  }
});

test('closing an engine rejects delayed adds and cannot restart playback', async () => {
  const t = setup();
  try {
    t.engine.connected = true;
    t.engine.current = track();
    const pending = deferred<Track[]>();
    t.providers.resolve = () => pending.promise;
    const result = new Commands(t.engine).add('delayed');
    let starts = 0;
    t.engine.startNext = async () => {
      starts++;
    };
    t.engine.close();
    pending.resolve([track('bcdefghijkl')]);
    await assert.rejects(result, /stopped before the search/);
    assert.equal(t.engine.connected, false);
    assert.equal(starts, 0);
    assert.deepEqual(t.store.get('queue', []), []);
  } finally {
    t.close();
  }
});

test('audio buffering is distinct from pause and recovery retries the same consumed position twice', async () => {
  const t = setup();
  try {
    const e = t.engine;
    e.connected = true;
    e.current = track();
    e.segments = [{ track: e.current, startFrame: 0, offset: 20 }];
    t.sink.ms = 2000;
    t.sink.advancing = () => false;
    t.sink.buffering = () => true;
    assert.equal(e.snapshot().playing, true);
    assert.equal(e.snapshot().buffering, true);
    e.pause();
    assert.equal(e.snapshot().playing, false);
    e.paused = false;
    const attempts: number[] = [];
    e.startTrack = async (_track, offset) => {
      attempts.push(offset ?? 0);
    };
    let skipped = 0;
    e.skip = async () => {
      skipped++;
    };
    await e.recoverAudio();
    await e.recoverAudio();
    await e.recoverAudio();
    assert.deepEqual(attempts, [22, 22]);
    assert.equal(skipped, 1);
    assert.equal(e.diagnostics.snapshot().events.at(-1)?.reason, 'recovery-exhausted');
  } finally {
    t.close();
  }
});

for (const consumed of [9980, 10000, 12000]) {
  test(`crossfade recovery pairs track and offset at consumed ${consumed} ms and consumes only the active entry`, async () => {
    const t = setup();
    try {
      const e = t.engine,
        outgoing = track('outgoing000'),
        incoming = { ...track('incoming000'), offset: 7 },
        later = track('later000000');
      e.connected = true;
      e.paused = true;
      e.current = outgoing;
      e.queue = [incoming, later];
      e.segments = [
        { track: outgoing, startFrame: 0, offset: 30 },
        { track: incoming, startFrame: 500, offset: 7 },
      ];
      t.sink.ms = consumed;
      const expected = consumed < 10000 ? outgoing : incoming;
      const pending = deferred<Prepared>();
      e.prepare = (song, offset) => {
        assert.equal(song.entryId, expected.entryId);
        assert(
          Math.abs(offset - (consumed < 10000 ? 39.98 : 7 + (consumed - 10000) / 1000)) < 1e-9,
        );
        return pending.promise;
      };
      const recovering = e.recoverAudio();
      // Real startTrack has run up to prepare, before any clock tick.
      assert.equal(e.current?.entryId, expected.entryId);
      assert.deepEqual(
        e.queue.map((v) => v.entryId),
        consumed < 10000 ? [incoming.entryId, later.entryId] : [later.entryId],
      );
      assert.deepEqual(
        t.store.get<Track[]>('queue', []).map((v) => v.entryId),
        e.queue.map((v) => v.entryId),
      );
      assert.equal(e.recoveryEntry, expected.entryId);
      assert.equal(e.recoveryAttempts, 1);
      pending.resolve({
        track: expected,
        decoder: { frame: async () => null, stop() {} } as PcmDecoder,
      });
      await recovering;
      e.tick();
      assert.equal(e.paused, true);
      assert(!e.queue.some((v) => v.entryId === e.current?.entryId));
    } finally {
      t.close();
    }
  });
}

test('exhausted crossfade recovery skips the consumed incoming entry, not back into it', async () => {
  const t = setup();
  try {
    const e = t.engine,
      outgoing = track('outgoing000'),
      incoming = track('incoming000'),
      later = track('later000000');
    e.connected = true;
    e.current = outgoing;
    e.queue = [incoming, later];
    e.segments = [
      { track: outgoing, startFrame: 0, offset: 30 },
      { track: incoming, startFrame: 500, offset: 7 },
    ];
    t.sink.ms = 12000;
    e.recoveryEntry = incoming.entryId;
    e.recoveryAttempts = 2;
    const starts: Track[] = [];
    e.startTrack = async (song) => {
      starts.push(song);
    };
    await e.recoverAudio();
    assert.deepEqual(
      starts.map((v) => v.entryId),
      [later.entryId],
    );
    assert.equal(e.queue.length, 0);
    assert.equal(e.diagnostics.snapshot().events.at(-1)?.reason, 'recovery-exhausted');
  } finally {
    t.close();
  }
});

for (const sameRecording of [false, true]) {
  test(`manual enqueue ${sameRecording ? 'promotes the selected radio recording' : 'preserves a full radio queue and rejects a different recording'}`, () => {
    const t = setup();
    clearInterval(t.engine.timer);
    try {
      t.engine.settings.playlistLimit = 1;
      const radio = { ...track('radio123456'), radio: true };
      t.engine.queue = [radio];
      const manual = track(sameRecording ? radio.id : 'manual12345');
      t.engine.persist();
      if (sameRecording) {
        assert.equal(t.engine.enqueue([manual]), 1);
        assert.deepEqual(t.engine.queue, [manual]);
      } else {
        assert.throws(() => t.engine.enqueue([manual]), /full/);
        assert.deepEqual(t.engine.queue, [radio]);
      }
      assert.deepEqual(t.store.get<Track[]>('queue', []), t.engine.queue);
    } finally {
      t.close();
    }
  });
}
for (const next of [false, true]) {
  test(`manual enqueue uses retained capacity and preserves atomic rejection (next=${next})`, () => {
    const t = setup();
    clearInterval(t.engine.timer);
    try {
      t.engine.settings.playlistLimit = 4;
      const existing = track('manual12345'),
        radio = { ...track('radio123456'), radio: true };
      const first = track('first123456'),
        second = track('second12345');
      t.engine.queue = [existing, radio];
      t.engine.persist();
      const before = {
        queue: [...t.engine.queue],
        saved: t.store.get<Track[]>('queue', []),
        revision: t.engine.revision(),
      };
      assert.throws(
        () => t.engine.enqueue([first, second, track('third123456')], next),
        /The queue is full/,
      );
      assert.deepEqual(
        {
          queue: t.engine.queue,
          saved: t.store.get<Track[]>('queue', []),
          revision: t.engine.revision(),
        },
        before,
      );
      assert.equal(t.engine.enqueue([existing, first, first, second], next), 2);
      assert.deepEqual(
        t.engine.queue,
        next ? [first, second, existing, radio] : [existing, radio, first, second],
      );
      assert.equal(t.engine.queue.length, t.engine.settings.playlistLimit);
    } finally {
      t.close();
    }
  });
}

test('short outages far apart in a long concert never skip it', async () => {
  const t = setup(),
    e = t.engine;
  try {
    clearInterval(e.timer);
    e.connected = true;
    e.current = { ...track(), duration: 7200, concert: true };
    e.runId = 'concert-run';
    t.sink.ms = 0;
    let restarts = 0,
      skipped = 0;
    e.startTrack = async () => {
      restarts++;
    };
    e.skip = async () => {
      skipped++;
    };
    for (let outage = 1; outage <= 6; outage++) {
      e.segments = [{ track: e.current, startFrame: 0, offset: outage * 900 }];
      await e.recoverAudio();
    }
    assert.equal(restarts, 6);
    assert.equal(skipped, 0);
  } finally {
    t.close();
  }
});
