import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { createServer as createSecureServer } from 'node:https';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PcmDecoder } from '../src/audio.ts';
import { Providers } from '../src/providers.ts';
import { Store } from '../src/store.ts';
import { UserError, type Track } from '../src/types.ts';

const track = (duration = 200): Track => ({
  id: 'abcdefghijk',
  title: 'Artist - Example Song',
  artist: 'Artist',
  duration,
  entryId: 'entry',
  image: '',
  live: false,
  embeddable: true,
  source: 'youtube',
});
const setup = (env: Record<string, string> = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'afterparty-stream-'));
  const store = new Store(join(dir, 'db.sqlite'));
  return {
    providers: new Providers(store, env),
    close: () => {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
};
const isFast = (args: string[]) => args.includes('youtube:player_skip=js');
const hls = (url: string, duration = 200) => ({
  id: 'abcdefghijk',
  is_live: false,
  protocol: 'm3u8_native',
  url,
  duration,
});

test('a new song starts without the player JavaScript step unless it is turned off', async () => {
  for (const [env, expected] of [
    [{}, true],
    [{ AFTERPARTY_FAST_YOUTUBE_STARTUP: '0' }, false],
  ] as const) {
    const t = setup(env);
    try {
      const seen: { fast: boolean; format: string; profile?: string }[] = [];
      t.providers.extract = async (args, _signal, _priority, profile) => {
        seen.push({ fast: isFast(args), format: args[args.indexOf('-f') + 1], profile });
        return hls('https://media.example.test/index.m3u8');
      };
      await t.providers.stream(track(), new AbortController().signal, 'startup');
      assert.equal(seen.length, 1);
      assert.equal(seen[0].fast, expected);
      if (expected) {
        // Direct file formats need the JavaScript step to be reliable.
        assert.equal(seen[0].format, 'bestaudio[protocol*=m3u8]');
        assert.equal(seen[0].profile, 'metadata');
      }
    } finally {
      t.close();
    }
  }
});

test('repeated fast failures pause the fast attempt, and one success clears the count', async (context) => {
  const t = setup();
  let now = 1_000_000;
  context.mock.method(Date, 'now', () => now);
  try {
    const signal = new AbortController().signal;
    let broken = true,
      attempts: string[] = [];
    t.providers.extract = async (args) => {
      attempts.push(isFast(args) ? 'fast' : 'standard');
      if (isFast(args) && broken) throw new UserError('Synthetic format failure', 502);
      return hls('https://media.example.test/index.m3u8');
    };
    const start = async () => {
      attempts = [];
      await t.providers.stream(track(), signal, 'startup');
      return attempts;
    };
    assert.deepEqual(await start(), ['fast', 'standard']);
    assert.deepEqual(await start(), ['fast', 'standard']);
    broken = false;
    assert.deepEqual(await start(), ['fast']);
    broken = true;
    for (let n = 0; n < 3; n++) assert.deepEqual(await start(), ['fast', 'standard']);
    assert.deepEqual(await start(), ['standard']);
    now += 10 * 60_000;
    broken = false;
    assert.deepEqual(await start(), ['fast']);
  } finally {
    t.close();
  }
});

test('seeking in a long set reuses its link until the link could expire during playback', async (context) => {
  const t = setup();
  const start = 1_800_000_000_000;
  let now = start;
  context.mock.method(Date, 'now', () => now);
  try {
    const signal = new AbortController().signal,
      set = track(4300);
    let calls = 0;
    t.providers.extract = async () =>
      hls(
        `https://manifest.example.test/hls_playlist/expire/${(now + 6 * 3600_000) / 1000}/n/${++calls}/index.m3u8`,
        4300,
      );
    const first = await t.providers.stream(set, signal, 'startup');
    now = start + 3600_000;
    assert.equal((await t.providers.stream(set, signal, 'seek')).url, first.url);
    // 6 h link, minus the 4300 s recording and five minutes to spare.
    now = start + (6 * 3600 - 4300 - 300) * 1000 - 1;
    assert.equal((await t.providers.stream(set, signal, 'seek')).url, first.url);
    now++;
    assert.notEqual((await t.providers.stream(set, signal, 'seek')).url, first.url);
    // Recovery after a playback error never trusts the old link.
    const latest = await t.providers.stream(set, signal, 'seek');
    assert.notEqual((await t.providers.stream(set, signal, 'standard')).url, latest.url);
  } finally {
    t.close();
  }
});

test('one failed HLS segment request is retried instead of dropping its music', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'afterparty-hls-'));
  const created = spawnSync(process.env.FFMPEG_PATH ?? 'ffmpeg', [
    ...['-hide_banner', '-loglevel', 'error', '-f', 'lavfi'],
    ...['-i', 'sine=frequency=440:sample_rate=48000:duration=8', '-c:a', 'aac'],
    ...['-f', 'hls', '-hls_time', '2', '-hls_list_size', '0', '-hls_playlist_type', 'vod'],
    join(dir, 'index.m3u8'),
  ]);
  try {
    assert.equal(created.status, 0, String(created.stderr));
    const segments = readdirSync(dir).filter((name) => name.endsWith('.ts'));
    assert(segments.length >= 3);
    const requests = new Map<string, number>();
    const server = createServer((request, response) => {
      const name = String(request.url).slice(1);
      const count = (requests.get(name) ?? 0) + 1;
      requests.set(name, count);
      if (name === 'index1.ts' && count === 1) return response.writeHead(503).end();
      response.writeHead(200).end(readFileSync(join(dir, name)));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert(address && typeof address !== 'string');
    const decoder = new PcmDecoder(
      { url: `http://127.0.0.1:${address.port}/index.m3u8`, headers: '' },
      0,
      undefined,
    );
    try {
      let frames = 0;
      while (await decoder.frame()) frames++;
      assert(requests.get('index1.ts')! >= 2, 'the failed segment was never requested again');
      assert(Math.abs(frames / 50 - 8) < 0.3, `${frames / 50} s of 8 s were played`);
    } finally {
      decoder.stop();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('HTTPS audio plays only when the certificate is trusted', async (context) => {
  const dir = mkdtempSync(join(tmpdir(), 'afterparty-tls-'));
  const key = join(dir, 'key.pem'),
    cert = join(dir, 'cert.pem');
  const ffmpeg = process.env.FFMPEG_PATH ?? 'ffmpeg';
  try {
    const made = spawnSync('openssl', [
      ...['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=localhost'],
      ...['-addext', 'subjectAltName=DNS:localhost', '-keyout', key, '-out', cert],
    ]);
    const version = String(spawnSync(ffmpeg, ['-version']).stdout);
    const major = Number(/^ffmpeg version n?(\d+)/.exec(version)?.[1]);
    // Older releases do not verify unless asked to, and only OpenSSL builds read SSL_CERT_FILE.
    if (made.status !== 0 || !(major >= 9) || !version.includes('--enable-openssl'))
      return context.skip('needs FFmpeg 9 built with OpenSSL');
    const audio = spawnSync(ffmpeg, [
      ...['-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=duration=1', '-f', 'wav', 'pipe:1'],
    ]).stdout;
    const server = createSecureServer(
      { key: readFileSync(key), cert: readFileSync(cert) },
      (_request, response) => response.writeHead(200, { 'Content-Type': 'audio/wav' }).end(audio),
    );
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert(address && typeof address !== 'string');
    const original = process.env.SSL_CERT_FILE;
    const play = async () => {
      const url = `https://localhost:${address.port}/audio.wav`;
      const decoder = new PcmDecoder({ url, headers: '' }, 0, undefined);
      try {
        return (await decoder.frame()) !== null;
      } catch {
        return false;
      } finally {
        decoder.stop();
      }
    };
    try {
      process.env.SSL_CERT_FILE = cert;
      assert.equal(await play(), true, 'the trusted certificate was refused');
      if (original === undefined) delete process.env.SSL_CERT_FILE;
      else process.env.SSL_CERT_FILE = original;
      assert.equal(await play(), false, 'an unknown certificate was accepted');
    } finally {
      if (original === undefined) delete process.env.SSL_CERT_FILE;
      else process.env.SSL_CERT_FILE = original;
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

for (const drop of [false, true])
  test(`a ${drop ? 'dropped connection resumes' : 'response without a length ends'} without repeating music`, async () => {
    const audio = spawnSync(process.env.FFMPEG_PATH ?? 'ffmpeg', [
      ...['-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=duration=3'],
      ...['-c:a', 'libmp3lame', '-f', 'mp3', 'pipe:1'],
    ]).stdout;
    let requests = 0;
    const server = createServer((request, response) => {
      requests++;
      if (!drop) {
        response.writeHead(200, { 'Content-Type': 'audio/mpeg' });
        response.write(audio);
        return response.end();
      }
      const start = Number(/bytes=(\d+)-/.exec(request.headers.range ?? '')?.[1] ?? 0);
      response.writeHead(start ? 206 : 200, {
        'Content-Type': 'audio/mpeg',
        'Accept-Ranges': 'bytes',
        'Content-Length': audio.length - start,
        ...(start && { 'Content-Range': `bytes ${start}-${audio.length - 1}/${audio.length}` }),
      });
      if (requests > 1) return response.end(audio.subarray(start));
      response.write(audio.subarray(0, audio.length >> 1));
      setTimeout(() => response.destroy(), 100);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert(address && typeof address !== 'string');
    const decoder = new PcmDecoder(
      { url: `http://127.0.0.1:${address.port}/song.mp3`, headers: '' },
      0,
      undefined,
    );
    try {
      let frames = 0;
      // Stop well past the real end so that a repeat fails instead of running forever.
      while (frames < 500 && (await decoder.frame())) frames++;
      assert(Math.abs(frames / 50 - 3) < 0.2, `${frames / 50} s of 3 s were played`);
      assert.equal(requests, drop ? 2 : 1);
    } finally {
      decoder.stop();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });

test('a direct link whose fast lookup failed goes straight to the standard method', async () => {
  const t = setup();
  try {
    const calls: string[] = [];
    t.providers.extract = async (args) => {
      calls.push(isFast(args) ? 'fast' : 'standard');
      if (isFast(args)) throw new UserError('Synthetic failure', 502);
      return hls('https://media.example.test/index.m3u8');
    };
    t.providers.video = async () => [track()];
    const signal = new AbortController().signal;
    const resolve = () =>
      t.providers.resolve('https://www.youtube.com/watch?v=abcdefghijk', () => {}, signal);
    for (let n = 0; n < 3; n++) {
      calls.length = 0;
      await resolve();
      await t.providers.stream(track(), signal, 'startup');
      assert.deepEqual(calls, ['fast', 'standard']);
    }
    calls.length = 0;
    await t.providers.stream(track(), signal, 'startup');
    assert.deepEqual(calls, ['standard'], 'failed direct links also pause the fast method');
  } finally {
    t.close();
  }
});

test('songs that no method can load do not pause the fast method', async () => {
  const t = setup();
  try {
    const signal = new AbortController().signal;
    t.providers.extract = async () => {
      throw new UserError('Synthetic private video', 502);
    };
    for (let n = 0; n < 4; n++)
      await assert.rejects(t.providers.stream(track(), signal, 'startup'));
    let fast = false;
    t.providers.extract = async (args) => {
      fast = isFast(args);
      return hls('https://media.example.test/index.m3u8');
    };
    await t.providers.stream(track(), signal, 'startup');
    assert.equal(fast, true);
  } finally {
    t.close();
  }
});

for (const live of [false, true])
  test(`a segment lost to an outage ${live ? 'is passed over in a live stream' : 'stops a recording for recovery'}`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'afterparty-outage-'));
    const created = spawnSync(process.env.FFMPEG_PATH ?? 'ffmpeg', [
      ...['-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=sample_rate=48000:duration=8'],
      ...['-c:a', 'aac', '-f', 'hls', '-hls_time', '2', '-hls_list_size', '0'],
      join(dir, 'index.m3u8'),
    ]);
    const server = createServer((request, response) => {
      const name = String(request.url).slice(1);
      if (name === 'index2.ts') return response.writeHead(503).end();
      response.writeHead(200).end(readFileSync(join(dir, name)));
    });
    try {
      assert.equal(created.status, 0, String(created.stderr));
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      assert(address && typeof address !== 'string');
      const url = `http://127.0.0.1:${address.port}/index.m3u8`;
      const decoder = new PcmDecoder({ url, headers: '', duration: live ? 0 : 8 }, 0, undefined);
      const play = async () => {
        let frames = 0;
        while (await decoder.frame()) frames++;
        return frames / 50;
      };
      try {
        if (live) assert(Math.abs((await play()) - 6) < 0.3);
        else {
          await assert.rejects(play(), /missing/i);
          assert.equal(decoder.stderrReason, 'network');
        }
      } finally {
        decoder.stop();
      }
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      rmSync(dir, { recursive: true, force: true });
    }
  });
