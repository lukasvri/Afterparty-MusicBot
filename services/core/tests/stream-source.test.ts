import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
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
