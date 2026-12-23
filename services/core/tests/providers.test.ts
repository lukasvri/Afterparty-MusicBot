import type { YouTubeResponses } from '../src/external-types.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.ts';
import { Providers, runJson } from '../src/providers.ts';
import { UserError } from '../src/types.ts';
import { scoreMatch, mapLimited } from '../src/matching.ts';
import { spotifyRef, SpotifyCatalog, expandSpotifyLink } from '../src/spotify.ts';
import { soundcloudUrl, resolveSoundcloud } from '../src/soundcloud.ts';
import { Recommendations } from '../src/recommendations.ts';
import { deezerCatalog } from './deezer-catalog-fixture.ts';
import { audioBitrate } from '../src/audio.ts';
import type { Track } from '../src/types.ts';
import { deferred } from './deferred.ts';
import { setImmediate as yieldTurn } from 'node:timers/promises';
const source = {
  id: '4uLU6hMCjMI75M1A2tKUQC',
  isrc: 'GBARL9300135',
  title: 'Example Song',
  artist: 'Artist',
  duration: 200,
};
const track = (title = 'Artist - Example Song', id = 'abcdefghijk'): Track => ({
  id,
  title,
  artist: 'Artist - Topic',
  duration: 200,
  entryId: id,
  image: '',
  live: false,
  embeddable: true,
  source: 'youtube',
});
const setup = () => {
  const dir = mkdtempSync(join(tmpdir(), 'gutta-provider-'));
  const store = new Store(join(dir, 'db.sqlite'));
  return {
    store,
    close: () => {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
};

test('a direct startup source belongs to one entry and expires before playback', async (context) => {
  const t = setup();
  try {
    const p = new Providers(t.store, {}),
      original = track(),
      signal = new AbortController().signal;
    const query = 'https://www.youtube.com/watch?v=' + original.id;
    let calls = 0,
      now = 1000,
      prime: (() => void) | undefined;
    context.mock.method(Date, 'now', () => now);
    p.extract = async () => ({
      id: original.id,
      title: original.title,
      is_live: false,
      protocol: 'm3u8_native',
      playable_in_embed: true,
      duration: original.duration,
      url: 'https://media.example.test/' + ++calls,
    });
    const [first] = await p.resolve(query, (activate) => {
      prime = activate;
    });
    assert(prime);
    prime();
    assert.equal(p.hasReusableStreamSource(first), false);
    assert.equal(
      (await p.stream({ ...first, entryId: 'a-different-entry' }, signal, 'startup')).url,
      'https://media.example.test/2',
    );
    assert.equal((await p.stream(first, signal, 'startup')).url, 'https://media.example.test/1');
    assert.equal((await p.stream(first, signal, 'seek')).url, 'https://media.example.test/1');
    assert.equal((await p.stream(first, signal, 'startup')).url, 'https://media.example.test/3');
    const [later] = await p.resolve(query, (activate) => {
      prime = activate;
    });
    prime();
    now += 15000;
    assert.equal((await p.stream(later, signal, 'startup')).url, 'https://media.example.test/5');
  } finally {
    t.close();
  }
});

test('cold direct lookup preserves existing metadata for API keys and rejected media', async () => {
  const t = setup();
  try {
    const original = track(),
      query = 'https://www.youtube.com/watch?v=' + original.id;
    const rejectOffer = () => assert.fail('An unverified source was offered');
    const api = new Providers(t.store, { YOUTUBE_API_KEY: 'synthetic' });
    api.video = async () => [original];
    api.extract = async () => assert.fail('The API-backed path must use canonical metadata');
    assert.deepEqual(await api.resolve(query, rejectOffer), [original]);

    const p = new Providers(t.store, {});
    p.video = async () => [original];
    const valid = {
      id: original.id,
      title: original.title,
      is_live: false,
      playable_in_embed: true,
      duration: original.duration,
      url: 'https://media.example.test/recording',
    };
    for (const patch of [
      { id: 'wrong-recording' },
      { is_live: true },
      { playable_in_embed: false },
      { is_preview: true },
      { availability: 'private' },
      { url: 'file:///invalid' },
    ]) {
      p.extract = async () => ({ ...valid, ...patch });
      assert.deepEqual(await p.resolve(query, rejectOffer), [original]);
    }
    p.extract = async () => {
      throw new UserError('Unavailable', 502);
    };
    assert.deepEqual(await p.resolve(query, rejectOffer), [original]);
    p.extract = async () => {
      throw new UserError('Busy', 503);
    };
    await assert.rejects(p.resolve(query, rejectOffer), /Busy/);
  } finally {
    t.close();
  }
});

test('fast recorded YouTube startup falls back once when extraction fails', async () => {
  const t = setup();
  try {
    const p = new Providers(t.store, { AFTERPARTY_FAST_YOUTUBE_STARTUP: '1' }),
      attempts: string[] = [];
    p.extract = async (args) => {
      const fast = args.includes('youtube:player_skip=js');
      attempts.push(fast ? 'fast' : 'standard');
      if (fast) throw new UserError('Synthetic source unavailable', 502);
      return { url: 'https://media.example.test/standard', duration: 200 };
    };
    const result = await p.stream(track(), new AbortController().signal, 'startup');
    assert.equal(result.url, 'https://media.example.test/standard');
    assert.deepEqual(attempts, ['fast', 'standard']);
  } finally {
    t.close();
  }
});

test('fast startup accepts only a matching recorded HLS source and retains it for seeks', async () => {
  const t = setup();
  try {
    const p = new Providers(t.store, { AFTERPARTY_FAST_YOUTUBE_STARTUP: '1' }),
      video = track();
    const signal = new AbortController().signal,
      attempts: string[] = [];
    const timings: { waitMs: number; runMs: number }[] = [];
    const report = (timing: { waitMs: number; runMs: number }) => timings.push(timing);
    const valid = {
      id: video.id,
      is_live: false,
      protocol: 'm3u8_native',
      url: 'https://media.example.test/fast',
      duration: 200,
    };
    let candidate = { ...valid };
    p.extract = async (args, _signal, _priority, _profile, onTiming) => {
      const fast = args.includes('youtube:player_skip=js');
      attempts.push(fast ? 'fast' : 'standard');
      onTiming?.({ waitMs: 0, runMs: fast ? 20 : 40 });
      return fast ? candidate : { url: 'https://media.example.test/standard', duration: 200 };
    };
    assert.equal((await p.stream(video, signal, 'startup', report)).url, valid.url);
    assert.equal((await p.stream(video, signal, 'seek', report)).url, valid.url);
    assert.deepEqual(attempts.splice(0), ['fast']);
    assert.deepEqual(timings.splice(0), [{ waitMs: 0, runMs: 20 }]);
    for (const replacement of [
      { id: 'wrong-video' },
      { is_live: true },
      { protocol: 'https' },
      { duration: 0 },
      { url: 'file:///private.wav' },
    ]) {
      candidate = { ...valid, ...replacement };
      assert.equal(
        (await p.stream(video, signal, 'startup', report)).url,
        'https://media.example.test/standard',
      );
      assert.deepEqual(attempts.splice(0), ['fast', 'standard']);
      assert.deepEqual(timings.splice(0), [{ waitMs: 0, runMs: 40 }]);
    }
    await p.stream({ ...video, live: true }, signal, 'startup');
    await p.stream(
      { ...video, source: 'soundcloud', url: 'https://soundcloud.com/example/track' },
      signal,
      'startup',
    );
    await p.stream(video, signal);
    assert.deepEqual(attempts, ['standard', 'standard', 'standard']);
  } finally {
    t.close();
  }
});

test('fast startup has a four-second deadline and user cancellation prevents fallback', async (context) => {
  const t = setup();
  try {
    const p = new Providers(t.store, { AFTERPARTY_FAST_YOUTUBE_STARTUP: '1' }),
      playback = new AbortController();
    let deadline = new AbortController(),
      calls = 0;
    context.mock.method(AbortSignal, 'timeout', (ms: number) => {
      assert.equal(ms, 4000);
      return deadline.signal;
    });
    p.extract = async (_args, signal) => {
      calls++;
      if (calls === 1) {
        deadline.abort();
        assert(signal?.aborted);
        throw new UserError('Synthetic timeout');
      }
      if (calls === 3) {
        playback.abort();
        assert(signal?.aborted);
        throw new UserError('The request was cancelled.');
      }
      assert.equal(signal, playback.signal);
      return { url: 'https://media.example.test/standard', duration: 200 };
    };
    await p.stream(track(), playback.signal, 'startup');
    assert.equal(calls, 2);
    deadline = new AbortController();
    await assert.rejects(p.stream(track(), playback.signal, 'startup'), /cancelled/i);
    assert.equal(calls, 3);
  } finally {
    t.close();
  }
});

test('a cancelled search leaves its shared survivor alive and gives a later caller a fresh entry', async () => {
  const t = setup(),
    gate = deferred<void>();
  try {
    const p = new Providers(t.store, {}),
      controller = new AbortController();
    let calls = 0;
    p.youtube = async <K extends keyof YouTubeResponses>() => {
      calls++;
      await gate.promise;
      return { items: [{ id: { videoId: 'abcdefghijk' } }] } as YouTubeResponses[K];
    };
    p.video = async () => [track()];
    const cancelled = p.search('shared cancellation', 1, false, controller.signal);
    const survivor = p.search('shared cancellation', 1);
    const rejection = assert.rejects(cancelled, /cancel/i);
    controller.abort();
    gate.resolve();
    await rejection;
    const result = await survivor;
    assert.equal(result[0].id, 'abcdefghijk');
    assert.equal(calls, 1);
    assert.notEqual((await p.search('shared cancellation', 1))[0].entryId, result[0].entryId);
  } finally {
    gate.resolve();
    t.close();
  }
});

test('the last search cancellation aborts provider work and cannot cache a late result', async () => {
  const t = setup(),
    gate = deferred<void>();
  try {
    const p = new Providers(t.store, {}),
      controller = new AbortController();
    let calls = 0,
      sourceSignal: AbortSignal | undefined;
    p.youtube = async <K extends keyof YouTubeResponses>(
      _path: K,
      _params: Record<string, string>,
      signal?: AbortSignal,
    ) => {
      calls++;
      sourceSignal = signal;
      await gate.promise;
      return { items: [{ id: { videoId: 'abcdefghijk' } }] } as YouTubeResponses[K];
    };
    p.video = async () => [track()];
    const cancelled = p.search('abandoned search', 1, false, controller.signal);
    const rejection = assert.rejects(cancelled, /cancel/i);
    // The public result page is asked before the API, so let that attempt finish.
    await new Promise((resolve) => setImmediate(resolve));
    controller.abort();
    gate.resolve();
    await rejection;
    assert.equal(sourceSignal?.aborted, true);
    await p.search('abandoned search', 1);
    assert.equal(calls, 2);
  } finally {
    gate.resolve();
    t.close();
  }
});

test('one search deadline covers API, fallback and hydration without resetting its budget', async (context) => {
  const t = setup(),
    api = deferred<void>(),
    extractor = deferred<void>();
  context.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const p = new Providers(t.store, {});
    let sourceSignal: AbortSignal | undefined,
      hydrations = 0;
    p.youtube = async () => {
      await api.promise;
      throw Error('synthetic API outage');
    };
    p.extract = async (_args, signal) => {
      sourceSignal = signal;
      await extractor.promise;
      return { entries: [{ id: 'abcdefghijk' }] };
    };
    p.video = async () => {
      hydrations++;
      return [track()];
    };
    const pending = p.search('slow source', 1);
    const rejected = assert.rejects(
      pending,
      (error) =>
        error instanceof UserError && error.status === 504 && /try again/i.test(error.message),
    );
    context.mock.timers.tick(12000);
    api.resolve();
    for (let i = 0; i < 8; i++) await Promise.resolve();
    context.mock.timers.tick(12000);
    extractor.resolve();
    await rejected;
    assert.equal(sourceSignal?.aborted, true);
    assert.equal(hydrations, 0);
  } finally {
    api.resolve();
    extractor.resolve();
    context.mock.timers.reset();
    t.close();
  }
});

test('a search deadline kills its actual extractor and subsequent work still acquires a slot', async (context) => {
  const t = setup();
  context.mock.timers.enable({ apis: ['setTimeout'] });
  let subprocess: Promise<unknown> | undefined;
  try {
    const p = new Providers(t.store, {});
    p.youtube = async () => {
      throw Error('synthetic API outage');
    };
    p.extract = (_args, signal) => {
      const pending = runJson(process.execPath, ['-e', 'setInterval(()=>{},1000)'], signal);
      subprocess = pending.catch(() => {});
      return pending;
    };
    const pending = p.search('hung subprocess', 1);
    const rejected = assert.rejects(
      pending,
      (error) => error instanceof UserError && error.status === 504,
    );
    await yieldTurn();
    context.mock.timers.tick(24000);
    await rejected;
    await subprocess;
    assert.deepEqual(await runJson(process.execPath, ['-e', "process.stdout.write('{}')"]), {});
  } finally {
    context.mock.timers.reset();
    t.close();
  }
});

test('manual search returns ten verified results without waiting for a stalled metadata tail', async (context) => {
  const fixture = setup(),
    tail = [deferred<void>(), deferred<void>(), deferred<void>()];
  context.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const provider = new Providers(fixture.store, {}),
      ids = Array.from({ length: 13 }, (_, i) => String(i).padStart(11, 'a'));
    const pendingSignals: AbortSignal[] = [];
    let discoveries = 0;
    provider.youtube = async () => {
      throw Error('No API key');
    };
    provider.extract = async (args, signal) => {
      const target = args.at(-1)!;
      if (target.startsWith('ytsearch')) {
        discoveries++;
        return { entries: ids.map((id) => ({ id })) };
      }
      const id = new URL(target).searchParams.get('v')!;
      if (ids.indexOf(id) >= 10) {
        pendingSignals.push(signal!);
        await tail[ids.indexOf(id) - 10].promise;
      }
      return {
        id,
        title: 'Artist - Result ' + id,
        artist: 'Artist',
        duration: 180,
        playable_in_embed: id !== ids[0],
      };
    };
    let settled = false;
    const search = provider.searchResult('cold results', 30).then((result) => {
      settled = true;
      return result;
    });
    await yieldTurn();
    assert.equal(pendingSignals.length, 3);
    context.mock.timers.tick(1500);
    await yieldTurn();
    assert.equal(
      settled,
      false,
      'a result that cannot play in the site does not fill the first page',
    );
    tail[0].resolve();
    await yieldTurn();
    context.mock.timers.tick(1499);
    await yieldTurn();
    assert.equal(settled, false);
    context.mock.timers.tick(1);
    await yieldTurn();
    assert.equal(settled, true, 'a full first page should not wait for the 22-second cutoff');
    const first = await search;
    assert.equal(first.complete, false);
    assert.deepEqual(new Set(first.tracks.map((item) => item.id)), new Set(ids.slice(0, 11)));
    assert(pendingSignals.slice(1).every((signal) => signal.aborted));
    let retrySettled = false;
    const retrying = provider.searchResult('cold results', 30).then((result) => {
      retrySettled = true;
      return result;
    });
    await yieldTurn();
    tail[1].resolve();
    await yieldTurn();
    context.mock.timers.tick(1500);
    await yieldTurn();
    assert.equal(
      retrySettled,
      false,
      'a retry with ten cached tracks keeps its full metadata budget',
    );
    tail[2].resolve();
    const retry = await retrying;
    assert.equal(retry.complete, true);
    assert.equal(retry.tracks.length, 13);
    assert.equal(discoveries, 1, 'a retry must continue the original provider candidate list');
  } finally {
    tail.forEach((gate) => gate.resolve());
    await yieldTurn();
    context.mock.timers.reset();
    fixture.close();
  }
});

test('cold video metadata skips player JavaScript without weakening source errors or stream extraction', async () => {
  const t = setup();
  try {
    const p = new Providers(t.store, {});
    p.youtube = async () => {
      throw Error('Unavailable API');
    };
    p.extract = async (args, _signal, _priority, profile) => {
      assert.equal(profile, 'metadata');
      assert(args.includes('youtube:player_skip=js;skip=hls,dash'));
      assert(args.includes('--no-ignore-no-formats-error'));
      assert(!args.includes('--ignore-no-formats-error'));
      return {
        title: 'Artist - Song',
        uploader: 'Artist',
        duration: 200,
        is_live: false,
        playable_in_embed: false,
      };
    };
    const [video] = await p.video(['abcdefghijk']);
    assert.equal(video.embeddable, false);
    assert.equal(video.duration, 200);
    p.extract = async (args, _signal, priority, profile) => {
      assert(!args.some((arg) => arg.includes('player_skip=js')));
      assert(args.includes('--js-runtimes'));
      assert.equal(priority, true);
      assert.notEqual(profile, 'metadata');
      return { url: 'https://media.example.test/audio', http_headers: {} };
    };
    assert.equal(
      (await p.stream(video, new AbortController().signal)).url,
      'https://media.example.test/audio',
    );
  } finally {
    t.close();
  }
});

test('same-entry seeking reuses a validated stream without caller mutation or persistent URLs', async () => {
  const t = setup();
  try {
    const p = new Providers(t.store, {}),
      video = track(),
      signal = new AbortController().signal;
    let calls = 0;
    p.extract = async () => {
      calls++;
      return {
        url: 'https://media.example.test/audio?token=synthetic',
        http_headers: { Authorization: 'synthetic' },
        duration: 200,
      };
    };
    const first = await p.stream(video, signal);
    first.url = 'https://mutated.invalid/';
    first.headers = 'mutated';
    first.duration = 1;
    const seek = await p.stream(video, signal, 'seek');
    assert.equal(calls, 1, 'same-entry seek must not repeat media extraction');
    assert.equal(seek.url, 'https://media.example.test/audio?token=synthetic');
    assert.equal(seek.headers, 'Authorization: synthetic\r\n');
    assert.equal(seek.duration, 200);
    seek.url = 'https://also-mutated.invalid/';
    assert.equal(
      (await p.stream(video, signal, 'seek')).url,
      'https://media.example.test/audio?token=synthetic',
    );
    assert(
      !JSON.stringify(t.store.db.prepare('SELECT value FROM kv').all()).includes(
        'media.example.test',
      ),
    );
  } finally {
    t.close();
  }
});

test('seek source retention expires after five minutes and rejects clock rollback', async (context) => {
  const t = setup();
  let now = 1000;
  context.mock.method(Date, 'now', () => now);
  try {
    const p = new Providers(t.store, {}),
      video = track(),
      signal = new AbortController().signal;
    let calls = 0;
    p.extract = async () => {
      calls++;
      return { url: 'https://media.example.test/' + calls, duration: 200 };
    };
    await p.stream(video, signal);
    now += 299999;
    await p.stream(video, signal, 'seek');
    assert.equal(calls, 1);
    now++;
    await p.stream(video, signal, 'seek');
    assert.equal(calls, 2);
    now--;
    await p.stream(video, signal, 'seek');
    assert.equal(calls, 3, 'clock rollback cannot prolong source retention');
  } finally {
    t.close();
  }
});

test('a prefetched skip respects source expiry and keeps the configured cold startup path', async (context) => {
  const t = setup();
  let now = 1000;
  context.mock.method(Date, 'now', () => now);
  try {
    const p = new Providers(t.store, { AFTERPARTY_FAST_YOUTUBE_STARTUP: '1' }),
      video = track(),
      signal = new AbortController().signal;
    const clients: string[] = [];
    p.extract = async (args) => {
      clients.push(args.includes('youtube:player_skip=js') ? 'fast' : 'standard');
      return {
        id: video.id,
        is_live: false,
        protocol: 'm3u8_native',
        url: 'https://media.example.test/' + clients.length,
        duration: 200,
      };
    };
    assert.equal((await p.stream(video, signal)).url, 'https://media.example.test/1');
    now += 299999;
    assert.equal((await p.stream(video, signal, 'skip')).url, 'https://media.example.test/1');
    now++;
    assert.equal((await p.stream(video, signal, 'skip')).url, 'https://media.example.test/2');
    assert.deepEqual(clients, ['standard', 'fast']);
  } finally {
    t.close();
  }
});

test('seek source retention preserves current and prefetched entries within a two-entry bound', async () => {
  const t = setup();
  try {
    const p = new Providers(t.store, {}),
      signal = new AbortController().signal,
      a = track('a', 'aaaaaaaaaaa'),
      b = track('b', 'bbbbbbbbbbb'),
      c = track('c', 'ccccccccccc');
    let calls = 0;
    p.extract = async () => {
      calls++;
      return { url: 'https://media.example.test/' + calls, duration: 200 };
    };
    await p.stream(a, signal);
    await p.stream(b, signal);
    await p.stream(a, signal, 'seek');
    assert.equal(calls, 2);
    await p.stream(c, signal);
    await p.stream(a, signal, 'seek');
    assert.equal(calls, 3);
    await p.stream(b, signal, 'seek');
    assert.equal(calls, 4, 'least recently used source is retired at the bound');
  } finally {
    t.close();
  }
});

test('seek sources stay scoped to entry, provider identity and provider instance', async () => {
  const t = setup();
  try {
    const p = new Providers(t.store, {}),
      other = new Providers(t.store, {}),
      signal = new AbortController().signal,
      video = track();
    let calls = 0;
    p.extract = other.extract = async () => {
      calls++;
      return { url: 'https://media.example.test/' + calls, duration: 200 };
    };
    await p.stream(video, signal);
    await p.stream({ ...video, entryId: 'new-entry' }, signal, 'seek');
    assert.equal(calls, 2);
    await p.stream(
      { ...video, source: 'soundcloud', url: 'https://soundcloud.com/example/one' },
      signal,
      'seek',
    );
    assert.equal(calls, 3);
    await other.stream(video, signal, 'seek');
    assert.equal(calls, 4);
  } finally {
    t.close();
  }
});

test('fresh playback and failed or preview-only refresh never fall back to a retained seek source', async () => {
  const t = setup();
  try {
    const p = new Providers(t.store, {}),
      signal = new AbortController().signal,
      video = track();
    let calls = 0;
    p.extract = async () => {
      calls++;
      return { url: 'https://media.example.test/' + calls, duration: 200 };
    };
    await p.stream(video, signal);
    await p.stream(video, signal);
    assert.equal(calls, 2, 'ordinary playback resolves afresh');
    p.extract = async () => {
      throw new UserError('synthetic unavailable source', 502);
    };
    await assert.rejects(p.stream(video, signal), /unavailable source/);
    await assert.rejects(p.stream(video, signal, 'seek'), /unavailable source/);
    p.extract = async () => ({
      url: 'https://media.example.test/preview',
      duration: 30,
      is_preview: true,
    });
    await assert.rejects(p.stream(video, signal), /preview/);
    await assert.rejects(p.stream(video, signal, 'seek'), /preview/);
  } finally {
    t.close();
  }
});

test('seek source retention honors cancellation on hits and before a late extraction can be remembered', async () => {
  const t = setup(),
    gate = deferred<void>();
  try {
    const p = new Providers(t.store, {}),
      video = track(),
      signal = new AbortController().signal;
    let calls = 0;
    p.extract = async () => {
      calls++;
      return { url: 'https://media.example.test/' + calls, duration: 200 };
    };
    await p.stream(video, signal);
    const cancelled = new AbortController();
    cancelled.abort();
    await assert.rejects(p.stream(video, cancelled.signal, 'seek'), /cancel/i);
    assert.equal(calls, 1);
    p.extract = async () => {
      calls++;
      await gate.promise;
      return { url: 'https://media.example.test/late', duration: 200 };
    };
    const late = new AbortController(),
      next = { ...video, entryId: 'late-entry' },
      pending = p.stream(next, late.signal);
    const rejected = assert.rejects(pending, /cancel/i);
    late.abort();
    gate.resolve();
    await rejected;
    p.extract = async () => {
      calls++;
      return { url: 'https://media.example.test/fresh', duration: 200 };
    };
    assert.equal((await p.stream(next, signal, 'seek')).url, 'https://media.example.test/fresh');
    assert.equal(calls, 3);
  } finally {
    gate.resolve();
    t.close();
  }
});

test('live streams always resolve afresh even when reuse is requested', async () => {
  const t = setup();
  try {
    const p = new Providers(t.store, {}),
      video = { ...track(), live: true },
      signal = new AbortController().signal;
    let calls = 0;
    p.extract = async () => {
      calls++;
      return { url: 'https://media.example.test/live', duration: 200 };
    };
    await p.stream(video, signal);
    await p.stream(video, signal, 'seek');
    assert.equal(calls, 2);
  } finally {
    t.close();
  }
});

test('extractor-reported live streams bypass seek retention when track metadata is stale', async () => {
  const t = setup();
  try {
    const p = new Providers(t.store, {}),
      video = track(),
      signal = new AbortController().signal;
    let calls = 0;
    p.extract = async () => {
      calls++;
      return { url: 'https://media.example.test/live/' + calls, duration: 200, is_live: true };
    };
    assert.equal(video.live, false);
    assert.equal((await p.stream(video, signal)).url, 'https://media.example.test/live/1');
    assert.equal((await p.stream(video, signal, 'seek')).url, 'https://media.example.test/live/2');
    assert.equal(calls, 2, 'extractor-reported live sources must resolve afresh');
  } finally {
    t.close();
  }
});

test('a formats-only metadata failure retries the full extractor once and then shares its verified result', async () => {
  const t = setup();
  try {
    const formatError = await runJson(process.execPath, [
      '-e',
      "process.stderr.write('ERROR: No video formats found!');process.exitCode=1;",
    ]).then(
      () => assert.fail('Expected a source failure'),
      (error) => error,
    );
    const p = new Providers(t.store, {});
    p.youtube = async () => {
      throw Error('Unavailable API');
    };
    let calls = 0;
    p.extract = async (args) => {
      calls++;
      if (calls === 1) throw formatError;
      assert(!args.some((arg) => arg.includes('player_skip=js')));
      return { title: 'Artist - Song', artist: 'Artist', duration: 200, playable_in_embed: true };
    };
    const [first, joined] = await Promise.all([p.video(['abcdefghijk']), p.video(['abcdefghijk'])]);
    assert.equal(calls, 2);
    assert.equal(first[0].id, joined[0].id);
    assert.notEqual(first[0].entryId, joined[0].entryId);
    await p.video(['abcdefghijk']);
    assert.equal(calls, 2);
  } finally {
    t.close();
  }
});

test('metadata never retries private/source failures and never loops after full-format failure', async () => {
  const t = setup();
  try {
    const p = new Providers(t.store, {});
    p.youtube = async () => {
      throw Error('Unavailable API');
    };
    let calls = 0;
    p.extract = async () => {
      calls++;
      throw new UserError('Private or unavailable source', 502);
    };
    await assert.rejects(p.video(['abcdefghijk']), /Private or unavailable/);
    assert.equal(calls, 1);
    const formatError = await runJson(process.execPath, [
      '-e',
      "process.stderr.write('ERROR: Requested format is not available');process.exitCode=1;",
    ]).then(
      () => assert.fail('Expected a source failure'),
      (error) => error,
    );
    calls = 0;
    p.extract = async () => {
      calls++;
      throw formatError;
    };
    await assert.rejects(p.video(['abcdefghijk']));
    assert.equal(calls, 2);
  } finally {
    t.close();
  }
});

test('concurrent identical searches share one lookup and return independent queue entry identities', async () => {
  const t = setup(),
    gate = deferred<void>();
  try {
    const p = new Providers(t.store, {});
    let calls = 0;
    p.youtube = async <K extends keyof YouTubeResponses>() => {
      calls++;
      await gate.promise;
      return { items: [{ id: { videoId: 'abcdefghijk' } }] } as YouTubeResponses[K];
    };
    p.video = async () => [track()];
    const pending = Array.from({ length: 20 }, () => p.search('Artist audio', 8, true));
    gate.resolve();
    const results = await Promise.all(pending);
    assert.equal(calls, 1);
    assert(results.every((tracks) => tracks[0].id === 'abcdefghijk'));
    assert.equal(new Set(results.map((tracks) => tracks[0].entryId)).size, 20);
    await p.search('Artist audio', 8, true);
    assert.equal(calls, 1);
  } finally {
    gate.resolve();
    t.close();
  }
});
test('YouTube HTML entities decode without double-unescaping ampersands', async () => {
  const t = setup();
  try {
    const p = new Providers(t.store, {});
    p.youtube = async <K extends keyof YouTubeResponses>(path: K) =>
      path === 'search'
        ? ({ items: [{ id: { videoId: 'abcdefghijk' } }] } as YouTubeResponses[K])
        : ({
            items: [
              {
                id: 'abcdefghijk',
                snippet: {
                  title: '&amp;quot;Quoted&amp;quot;',
                  channelTitle: 'A &amp; B',
                  description: '',
                  categoryId: '10',
                  liveBroadcastContent: 'none',
                },
                contentDetails: { duration: 'PT3M' },
                status: { embeddable: true },
              },
            ],
          } as YouTubeResponses[K]);
    const [result] = await p.search('encoded entities', 1);
    assert.equal(result.title, '&quot;Quoted&quot;');
    assert.equal(result.artist, 'A & B');
  } finally {
    t.close();
  }
});
test('a failed shared search is released so the next request can recover', async () => {
  const t = setup();
  try {
    const p = new Providers(t.store, {});
    let calls = 0;
    p.youtube = async () => {
      calls++;
      throw Error('synthetic unavailable API');
    };
    p.extract = async () => {
      throw Error('synthetic unavailable extractor');
    };
    const failed = await Promise.allSettled([p.search('Artist audio'), p.search('Artist audio')]);
    assert(failed.every((result) => result.status === 'rejected'));
    assert.equal(calls, 1);
    p.youtube = async <K extends keyof YouTubeResponses>() => {
      calls++;
      return { items: [{ id: { videoId: 'abcdefghijk' } }] } as YouTubeResponses[K];
    };
    p.video = async () => [track()];
    assert.equal((await p.search('Artist audio'))[0].id, 'abcdefghijk');
    assert.equal(calls, 2);
  } finally {
    t.close();
  }
});
test('an empty manual result after failed metadata hydration can recover immediately', async () => {
  const t = setup();
  try {
    const p = new Providers(t.store, {});
    let searches = 0,
      available = false;
    p.youtube = async <K extends keyof YouTubeResponses>(path: K) => {
      if (path === 'search') {
        searches++;
        return { items: [{ id: { videoId: 'abcdefghijk' } }] } as YouTubeResponses[K];
      }
      if (!available) throw Error('synthetic unavailable metadata');
      return {
        items: [
          {
            id: 'abcdefghijk',
            snippet: {
              title: 'Example Song',
              channelTitle: 'Artist',
              description: '',
              categoryId: '10',
              liveBroadcastContent: 'none',
            },
            contentDetails: { duration: 'PT3M' },
            status: { embeddable: true },
          },
        ],
      } as YouTubeResponses[K];
    };
    p.extract = async () => {
      throw Error('synthetic unavailable extractor');
    };
    assert.deepEqual(await p.searchResult('Artist Example Song', 1), {
      tracks: [],
      complete: false,
    });
    available = true;
    assert.equal((await p.search('Artist Example Song', 1))[0]?.id, 'abcdefghijk');
    assert.equal(searches, 1);
  } finally {
    t.close();
  }
});
test('matching rejects different versions, substrings, wrong durations and supports ISRC metadata', () => {
  assert(scoreMatch(source, track()) > 0.9);
  for (const suffix of [
    'Live',
    'Remix',
    'Acoustic',
    'Karaoke',
    'Cover',
    'Slowed',
    'Sped Up',
    'Instrumental',
  ])
    assert.equal(scoreMatch(source, track('Artist - Example Song ' + suffix)), 0);
  assert.equal(scoreMatch({ ...source, artist: 'Art' }, track()), 0);
  assert.equal(scoreMatch(source, { ...track(), duration: 240 }), 0);
  assert(
    scoreMatch({ ...source, title: 'Example Song Remix' }, track('Artist - Example Song Remix')) >
      0.9,
  );
});
test('Spotify references support URI and regional URLs without accepting spoofed hosts', async () => {
  for (const url of [
    'spotify:track:' + source.id,
    'https://open.spotify.com/intl-no/track/' + source.id + '?si=x',
  ])
    assert.equal(spotifyRef(url)?.id, source.id);
  assert.equal(spotifyRef('https://evil.test/open.spotify.com/track/' + source.id), null);
  assert.equal(spotifyRef('https://open.spotify.com.evil.test/track/' + source.id), null);
  await assert.rejects(
    expandSpotifyLink(
      'https://spotify.link/test',
      async () =>
        new Response(null, { status: 302, headers: { location: 'http://127.0.0.1:3990' } }),
    ),
    /Invalid/,
  );
});

test('version words in a title or artist credit cannot substitute for an explicit recording version', () => {
  for (const title of ['Live Forever', 'Live Forever With A Long Completely Distinct Song Title']) {
    const live = { ...source, title: title + ' Live' };
    assert.equal(scoreMatch(live, track('Artist - ' + title)), 0);
    assert(scoreMatch(live, track('Artist - ' + title + ' (Live)')) > 0.9);
  }
  const liveArtist = { ...source, artist: 'Live', title: 'Live Forever Live' };
  assert.equal(
    scoreMatch(liveArtist, { ...track('Live - Live Forever'), artist: 'Live - Topic' }),
    0,
  );
  assert(
    scoreMatch(liveArtist, { ...track('Live - Live Forever (Live)'), artist: 'Live - Topic' }) >
      0.9,
  );
  assert(
    scoreMatch(
      { ...liveArtist, title: 'Live Forever' },
      { ...track('Live Forever'), artist: 'Live - Topic' },
    ) > 0.9,
  );
});
test('Spotify paginates in order and ignores episodes and local files', async () => {
  const song = (id: string) => ({
    id,
    name: 'Song ' + id,
    artists: [{ name: 'Artist' }],
    duration_ms: 200000,
    type: 'track',
    external_ids: { isrc: source.isrc },
  });
  const calls: string[] = [];
  const fake = async (url: Parameters<typeof fetch>[0]) => {
    calls.push(String(url));
    if (String(url).includes('/api/token'))
      return Response.json({ access_token: 'test', expires_in: 3600 });
    if (String(url).includes('offset=2'))
      return Response.json({ items: [{ item: song('two') }], next: null });
    return Response.json({
      items: [
        { track: song('one') },
        { track: { ...song('local'), is_local: true } },
        { track: { ...song('podcast'), type: 'episode' } },
      ],
      next: 'https://api.spotify.com/v1/playlists/list/items?offset=2',
    });
  };
  const p = new SpotifyCatalog('id', 'secret', fake as typeof fetch);
  const songs = await p.load('playlist', 'list', 3);
  assert.deepEqual(
    songs.map((t) => t.id),
    ['one', 'two'],
  );
  assert.equal(songs[0].isrc, source.isrc);
  assert.equal(calls.filter((s) => s.includes('/api/token')).length, 1);
});
test('matching uses ISRC first, verifies candidate and caches a fresh entry identity', async () => {
  const t = setup();
  try {
    const p = new Providers(t.store, {});
    const queries: string[] = [];
    p.search = async (q) => {
      queries.push(q);
      return [track()];
    };
    p.video = async () => [track()];
    const a = await p.matchSong(source),
      b = await p.matchSong(source);
    assert.deepEqual(queries, ['"' + source.isrc + '"']);
    assert.equal(a.catalog?.id, source.id);
    assert.notEqual(a.entryId, b.entryId);
    p.search = async (q) =>
      q.includes(source.isrc) ? [track('Artist - Example Song Live')] : [track()];
    await p.matchSong({ ...source, id: 'different' });
  } finally {
    t.close();
  }
});

test('Deezer metadata is opt-in and uses strict existing source matching without Spotify enrichment or preview playback', async (t) => {
  const f = setup();
  try {
    let fetches = 0,
      enrichments = 0;
    const queries: string[] = [];
    t.mock.method(globalThis, 'fetch', async () => {
      fetches++;
      return Response.json({
        id: 123,
        title: 'Example Song',
        duration: 200,
        readable: true,
        artist: { name: 'Artist' },
        isrc: source.isrc,
        preview: 'https://untrusted.example/secret.mp3',
      });
    });
    for (const value of [undefined, '0', 'true', 'yes'])
      for (const query of [
        'https://www.deezer.com/track/123',
        'https://www.deezer.com/track/123?utm_source=user_sharing',
        'https://link.deezer.com/s/synthetic?utm_medium=desktop',
      ])
        await assert.rejects(
          new Providers(f.store, { DEEZER_METADATA: value }).resolve(query),
          /not enabled/,
        );
    assert.equal(fetches, 0, 'disabled imports never contact the provider');
    const p = new Providers(f.store, { DEEZER_METADATA: '1' });
    t.mock.method(p.spotifyCatalog, 'enrich', async () => {
      enrichments++;
      throw Error('must not enrich Deezer as Spotify');
    });
    p.search = async (query) => {
      queries.push(query);
      return [track('Artist - Example Song Live'), track()];
    };
    p.video = async () => [track()];
    const first = await p.resolve('https://www.deezer.com/track/123'),
      second = await p.resolve('https://www.deezer.com/track/123');
    assert.equal(first[0].id, 'abcdefghijk');
    assert.equal(first[0].source, 'youtube');
    assert.equal(first[0].catalog?.isrc, source.isrc);
    assert.equal(first[0].catalog?.id, undefined);
    assert.equal(enrichments, 0);
    assert.deepEqual(queries, ['"' + source.isrc + '"']);
    assert.notEqual(first[0].entryId, second[0].entryId);
    assert.equal(JSON.stringify(first).includes('secret.mp3'), false);
    assert.equal(fetches, 2);
    p.search = async () => [track('Artist - Different Song')];
    p.video = async () => [];
    await assert.rejects(p.resolve('https://www.deezer.com/track/123'), /reliable audio match/);
    const before = fetches;
    await assert.rejects(p.resolve('https://www.deezer.com.evil.test/track/123'), /Use a/);
    assert.equal(fetches, before);
  } finally {
    f.close();
  }
});
test('enabled Deezer sharing links discard tracking and retain strict source matching after bounded expansion', async (t) => {
  const f = setup();
  try {
    const requests: string[] = [],
      queries: string[] = [];
    t.mock.method(globalThis, 'fetch', async (url: Parameters<typeof fetch>[0]) => {
      requests.push(String(url));
      if (String(url) === 'https://link.deezer.com/s/synthetic')
        return new Response(null, {
          status: 302,
          headers: { location: 'https://www.deezer.com/en/track/123?utm_source=user_sharing' },
        });
      assert.equal(String(url), 'https://api.deezer.com/track/123');
      return Response.json({
        id: 123,
        title: 'Example Song',
        duration: 200,
        readable: true,
        artist: { name: 'Artist' },
        isrc: source.isrc,
        preview: 'https://untrusted.example/secret.mp3',
      });
    });
    const p = new Providers(f.store, { DEEZER_METADATA: '1' });
    t.mock.method(p.spotifyCatalog, 'enrich', async () => {
      throw Error('Deezer must not use Spotify identifiers');
    });
    p.search = async (query) => {
      queries.push(query);
      return [track('Artist - Example Song Live'), track()];
    };
    p.video = async () => [track()];
    const [matched] = await p.resolve(
      'https://link.deezer.com/s/synthetic?utm_campaign=clipboard-generic',
    );
    assert.deepEqual(requests, [
      'https://link.deezer.com/s/synthetic',
      'https://api.deezer.com/track/123',
    ]);
    assert.deepEqual(queries, ['"' + source.isrc + '"']);
    assert.equal(matched.id, 'abcdefghijk');
    assert.equal(matched.catalog?.id, undefined);
    assert(!JSON.stringify(matched).includes('secret.mp3'));
    requests.length = 0;
    await p.resolve('https://www.deezer.com/track/123?utm_source=deezer&utm_content=track-123');
    assert.deepEqual(requests, ['https://api.deezer.com/track/123']);
    const before = requests.length;
    await assert.rejects(p.resolve('https://link.deezer.com.evil.test/s/synthetic'), /Use a/);
    assert.equal(requests.length, before);
  } finally {
    f.close();
  }
});
test('Deezer playlist imports preserve order and keep at most three recording matches active', async (t) => {
  const f = setup(),
    gates = Array.from({ length: 4 }, () => deferred<void>()),
    firstThree = deferred<void>(),
    fourth = deferred<void>();
  try {
    t.mock.method(globalThis, 'fetch', async () =>
      Response.json({
        data: Array.from({ length: 4 }, (_, i) => ({
          id: i + 1,
          title: 'Song ' + i,
          artist: { name: 'Artist' },
          duration: 200,
        })),
        total: 4,
      }),
    );
    const p = new Providers(f.store, { DEEZER_METADATA: '1' }),
      started: number[] = [];
    let active = 0,
      maxActive = 0;
    p.matchSong = async (song) => {
      const index = Number(song.title.slice(5));
      started.push(index);
      active++;
      maxActive = Math.max(maxActive, active);
      if (started.length === 3) firstThree.resolve();
      if (index === 3) fourth.resolve();
      try {
        await gates[index].promise;
        return track('Artist - ' + song.title);
      } finally {
        active--;
      }
    };
    const pending = p.resolve('https://www.deezer.com/playlist/123?utm_source=user_sharing');
    await firstThree.promise;
    assert.deepEqual(started, [0, 1, 2]);
    assert.equal(active, 3);
    gates[2].resolve();
    await fourth.promise;
    assert.deepEqual(started, [0, 1, 2, 3]);
    gates[3].resolve();
    gates[1].resolve();
    gates[0].resolve();
    assert.deepEqual(
      (await pending).map((song) => song.title),
      ['Artist - Song 0', 'Artist - Song 1', 'Artist - Song 2', 'Artist - Song 3'],
    );
    assert.equal(maxActive, 3);
  } finally {
    gates.forEach((gate) => gate.resolve());
    f.close();
  }
});
test('bounded matching preserves playlist order despite out-of-order completion', async () => {
  const out = await mapLimited([20, 0, 5], 2, async (n) => {
    await new Promise((r) => setTimeout(r, n));
    return n;
  });
  assert.deepEqual(out, [20, 0, 5]);
});
const sc = (id: string) => ({
  id,
  title: 'Sound ' + id,
  uploader: 'Artist',
  duration: 180,
  webpage_url: 'https://soundcloud.com/artist/' + id,
  thumbnail: 'https://example.test/image',
});
test('SoundCloud supports search, share URLs and sets with a bounded ordered playlist', async () => {
  assert(soundcloudUrl('https://on.soundcloud.com/test'));
  assert(!soundcloudUrl('https://soundcloud.com.evil.test/test'));
  const args: string[][] = [];
  const extract = async (a: string[]) => {
    args.push(a);
    return { entries: [sc('one'), sc('two')] };
  };
  const songs = await resolveSoundcloud('https://soundcloud.com/artist/sets/set', 2, extract);
  assert.deepEqual(
    songs.map((t) => t.id),
    ['one', 'two'],
  );
  assert(songs.every((t) => t.source === 'soundcloud' && !t.embeddable));
  const search = await resolveSoundcloud('sc: some music', 50, extract);
  assert.equal(search.length, 1);
  assert(args.at(-1)?.includes('scsearch5:some music'));
  await assert.rejects(
    resolveSoundcloud('https://soundcloud.com/artist/blocked', 1, async () => ({
      ...sc('blocked'),
      is_preview: true,
    })),
    /preview/,
  );
});
test('the Deezer catalog uses a bounded cached lookup and keeps metadata only', async () => {
  const t = setup();
  try {
    let calls = 0;
    const seed = { ...track(), catalog: source };
    const r = new Recommendations(
      t.store,
      deezerCatalog(
        seed,
        { radio: [{ title: 'Other Song', artist: 'Other Artist', duration: 201 }] },
        () => calls++,
      ),
    );
    assert.deepEqual(await r.similar(seed), [
      { title: 'Other Song', artist: 'Other Artist', duration: 201 },
    ]);
    await r.similar(seed);
    assert.equal(calls, 2, 'one search and one radio request, then the cache');
  } finally {
    t.close();
  }
});
test('audio bitrate follows requested quality and the actual voice channel ceiling', () => {
  assert.equal(audioBitrate(256000, 192), 192000);
  assert.equal(audioBitrate(64000, 192), 64000);
  assert.equal(audioBitrate(384000, 384), 384000);
  assert.equal(audioBitrate(NaN, 192), 64000);
});

test('public Spotify embed fallback is retained while rate limits are not retried through it', async () => {
  let embeds = 0;
  const fake = async (url: Parameters<typeof fetch>[0]) => {
    if (String(url).includes('/embed/')) {
      embeds++;
      return new Response(
        '<script id="__NEXT_DATA__">' +
          JSON.stringify({
            props: {
              pageProps: {
                state: {
                  data: {
                    entity: {
                      trackList: [{ title: 'Song', subtitle: 'Artist', duration: 200000 }],
                    },
                  },
                },
              },
            },
          }) +
          '</script>',
      );
    }
    return new Response('', { status: 403 });
  };
  const p = new SpotifyCatalog('', '', fake as typeof fetch);
  assert.equal((await p.load('playlist', 'test', 5))[0].title, 'Song');
  assert.equal(embeds, 1);
  const rateLimited = new SpotifyCatalog(
    'id',
    'secret',
    async (url: Parameters<typeof fetch>[0]) =>
      String(url).includes('/api/token')
        ? Response.json({ access_token: 'test', expires_in: 3600 })
        : new Response('', { status: 429 }),
  );
  await assert.rejects(rateLimited.load('playlist', 'test', 5), /busy/);
});

test('radio uses Last.fm, prioritizes favorites, excludes skipped suggestions and falls back on provider failure', async () => {
  const t = setup();
  try {
    const p = new Providers(t.store, {}),
      seed = track();
    p.verifyRadioContent = fixtureRadioContent;
    p.search = async () => [];
    p.recommendations.topTracks = async () => [];
    p.recommendations.similar = async () => [
      { title: 'Other', artist: 'Artist', duration: 200 },
      { title: 'Favorite', artist: 'Artist', duration: 200 },
    ];
    p.matchSong = async (song) =>
      track('Artist - ' + song.title, song.title === 'Favorite' ? 'favorite001' : 'other000001');
    t.store.favorite('listener', 'Artist - Favorite', 'https://youtube.com/watch?v=favorite001');
    assert.equal((await p.radio(seed, []))?.id, 'favorite001');
    t.store.set('radio-skips', { favorite001: Date.now() });
    assert.equal((await p.radio(seed, []))?.id, 'other000001');
    p.recommendations.similar = async () => {
      throw Error('Last.fm unavailable');
    };
    p.search = async () => [track('Artist - Fallback', 'fallback001')];
    assert.equal((await p.radio(seed, []))?.id, 'fallback001');
  } finally {
    t.close();
  }
});

test('concert radio falls back past incompatible recommendations to an embeddable video', async () => {
  const t = setup();
  try {
    const p = new Providers(t.store, {}),
      seed = { ...track(), concert: true };
    p.verifyRadioContent = fixtureRadioContent;
    p.recommendations.topTracks = async () => [];
    p.recommendations.similar = async () => [
      { title: 'Audio only', artist: 'Artist', duration: 200 },
    ];
    p.matchSong = async () => ({
      ...track('Artist - Audio only', 'audio'),
      source: 'soundcloud',
      embeddable: false,
    });
    p.search = async () => [
      { ...track('Artist - Blocked', 'blocked'), embeddable: false },
      track('Artist - Next', 'next'),
    ];
    assert.equal((await p.radio(seed, []))?.id, 'next');
  } finally {
    t.close();
  }
});

test('the Deezer catalog keeps a separate version label on a related song', async () => {
  const t = setup();
  try {
    const seed = { ...track(), catalog: source };
    const r = new Recommendations(
      t.store,
      deezerCatalog(seed, {
        radio: [
          { title: 'Alive', title_version: '(Live)', artist: 'Other Artist' },
          { title: 'Morning (Remix)', title_version: '(Remix)', artist: 'Other Artist' },
        ],
      }),
    );
    // The live version keeps its label, so radio's live filter drops it instead
    // of searching for the studio song "Alive".
    assert.deepEqual(
      (await r.similar(seed)).map((song) => song.title),
      ['Morning (Remix)'],
    );
  } finally {
    t.close();
  }
});

test('the Deezer catalog searches for a Topic track by its actual artist and title', async () => {
  const t = setup();
  try {
    for (const title of ['Example Song', 'Example Song - Remastered']) {
      const queried: string[] = [];
      const r = new Recommendations(t.store, async (url: Parameters<typeof fetch>[0]) => {
        const parsed = new URL(String(url));
        if (parsed.pathname === '/search') queried.push(parsed.searchParams.get('q') ?? '');
        return Response.json({ data: [] });
      });
      assert.deepEqual(await r.similar(track(title)), []);
      // Deezer needs every query word, so a miss retries with the title alone.
      assert.deepEqual(queried, [`Artist ${title}`, title]);
    }
  } finally {
    t.close();
  }
});

test('the Deezer catalog ignores a song it cannot confirm for the seed artist', async () => {
  const t = setup();
  try {
    const requests: string[] = [];
    const r = new Recommendations(t.store, async (url: Parameters<typeof fetch>[0]) => {
      requests.push(new URL(String(url)).pathname);
      return Response.json({
        data: [
          { id: 1, title: 'Example Song', artist: { id: 8, name: 'Other Artist' } },
          { id: 2, title: 'Different Song', artist: { id: 7, name: 'Artist' } },
        ],
      });
    });
    assert.deepEqual(await r.similar(track('Example Song')), []);
    assert.deepEqual(requests, ['/search', '/search'], 'no radio list for an unconfirmed song');
  } finally {
    t.close();
  }
});

test('YouTube search falls back on quota failure and preserves literal query semantics in its cache', async () => {
  const t = setup();
  try {
    const p = new Providers(t.store, {});
    let searches = 0;
    p.youtube = async <K extends keyof YouTubeResponses>(path: K) => {
      if (path === 'search') throw Error('quota');
      return {
        items: [
          {
            id: 'abcdefghijk',
            snippet: { title: 'Song', channelTitle: 'Artist' },
            contentDetails: { duration: 'PT3M20S' },
            status: { embeddable: true },
          },
        ],
      } as YouTubeResponses[K];
    };
    p.extract = async (args) => {
      searches++;
      assert(args.some((a) => a.startsWith('ytsearch')));
      return { entries: [{ id: 'abcdefghijk' }] };
    };
    assert.equal((await p.search('Artist audio -"Song"', 5))[0].id, 'abcdefghijk');
    await p.search('Artist audio -"Song"', 5);
    assert.equal(searches, 1);
    await p.search('Artist audio Song', 5);
    assert.equal(searches, 2);
  } finally {
    t.close();
  }
});

test('bounded extractor queue releases slots when a waiting request is cancelled', async () => {
  const { runJson } = await import('../src/providers.ts');
  const occupied = Array.from({ length: 4 }, () =>
    runJson(process.execPath, ['-e', 'setTimeout(()=>process.stdout.write("{}"),150)']),
  );
  const controller = new AbortController(),
    queued = runJson(process.execPath, ['-e', 'process.stdout.write("{}")'], controller.signal);
  controller.abort();
  await assert.rejects(queued, /cancelled|busy/);
  await Promise.all(occupied);
  assert.deepEqual(await runJson(process.execPath, ['-e', 'process.stdout.write("{}")']), {});
});

test('radio search survives an unavailable candidate in the no-key extractor fallback', async () => {
  const t = setup();
  try {
    const p = new Providers(t.store, {}),
      seed = {
        ...track('Syn Cole - Feel Good | Future House | NCS - Copyright Free', 'seed1234567'),
        artist: 'NCS',
        concert: true,
      };
    p.verifyRadioContent = fixtureRadioContent;
    p.youtube = async () => {
      throw Error('API unavailable');
    };
    p.extract = async (args) => {
      if (args.some((arg) => arg.startsWith('ytsearch')))
        return { entries: [{ id: 'next1234567' }, { id: 'other123456' }, { id: 'blocked1234' }] };
      const id = new URL(args.at(-1)!).searchParams.get('v');
      if (id === 'blocked1234') throw Error('Video unavailable');
      return {
        title: 'Other Artist - Synthetic ' + id + ' | Future House',
        artist: 'Syn Cole',
        duration: 200,
        playable_in_embed: true,
      };
    };
    const next = await p.radio(seed, []);
    assert.equal(next?.id, 'next1234567');
    assert.equal(next?.embeddable, true);
    await assert.rejects(p.video(['blocked1234']), /Video unavailable/);
  } finally {
    t.close();
  }
});

test('empty cached searches are refreshed so a radio retry can recover', async () => {
  const t = setup();
  try {
    const p = new Providers(t.store, {}),
      query = 'Syn Cole audio -"Feel Good"';
    let calls = 0;
    t.store.set('search:v2:' + JSON.stringify([query.toLowerCase(), 20, true]), {
      at: Date.now(),
      tracks: [],
    });
    p.youtube = async <K extends keyof YouTubeResponses>() => {
      calls++;
      return { items: [{ id: { videoId: 'next1234567' } }] } as YouTubeResponses[K];
    };
    p.video = async () => [track('Syn Cole - Synthetic Next', 'next1234567')];
    assert.equal((await p.search(query, 20, true))[0]?.id, 'next1234567');
    assert.equal(calls, 1);
    await p.search(query, 20, true);
    assert.equal(calls, 1);
  } finally {
    t.close();
  }
});

test('manual empty search results avoid repeated provider calls for one minute, then recover', async (context) => {
  const t = setup();
  let now = 1000000,
    calls = 0;
  context.mock.method(Date, 'now', () => now);
  try {
    const p = new Providers(t.store, {});
    p.youtube = async <K extends keyof YouTubeResponses>() => {
      calls++;
      return { items: [] } as unknown as YouTubeResponses[K];
    };
    assert.deepEqual(await p.search('missing song'), []);
    now += 59999;
    assert.deepEqual(await p.search('missing song'), []);
    assert.equal(calls, 1);
    now++;
    p.youtube = async <K extends keyof YouTubeResponses>() => {
      calls++;
      return { items: [{ id: { videoId: 'next1234567' } }] } as unknown as YouTubeResponses[K];
    };
    p.video = async () => [track('Artist - Found after expiry', 'next1234567')];
    assert.equal((await p.search('missing song'))[0]?.id, 'next1234567');
    assert.equal(calls, 2);
  } finally {
    t.close();
  }
});

test('radio can retry immediately after a successful empty provider result', async () => {
  const t = setup();
  let calls = 0;
  try {
    const p = new Providers(t.store, {});
    p.youtube = async <K extends keyof YouTubeResponses>() => {
      calls++;
      return {
        items: calls === 1 ? [] : [{ id: { videoId: 'next1234567' } }],
      } as unknown as YouTubeResponses[K];
    };
    p.video = async (ids) => ids.map((id) => track('Artist - Newly available', id));
    assert.deepEqual(await p.search('radio recovery', 20, true), []);
    assert.equal((await p.search('radio recovery', 20, true))[0]?.id, 'next1234567');
    assert.equal(calls, 2);
  } finally {
    t.close();
  }
});

test('video metadata retains explicit genre tags for unlabelled song titles', async () => {
  const t = setup();
  try {
    const p = new Providers(t.store, {});
    p.youtube = async <K extends keyof YouTubeResponses>() =>
      ({
        items: [
          {
            id: 'abcdefghijk',
            snippet: {
              title: 'Artist - Song',
              channelTitle: 'Publisher',
              tags: ['future house'],
              description: 'Genre: Future House\nNew release',
            },
            contentDetails: { duration: 'PT3M20S' },
            status: { embeddable: true },
          },
        ],
      }) as YouTubeResponses[K];
    const [video] = await p.video(['abcdefghijk']);
    assert.deepEqual(video.genres, ['future house']);
  } finally {
    t.close();
  }
});
import { fixtureRadioContent } from './radio-content-fixture.ts';

test('a disk that takes nothing costs only the cache: songs, searches and suggestions still arrive', async (context) => {
  context.mock.method(console, 'warn', () => {});
  const t = setup();
  try {
    const p = new Providers(t.store, {});
    p.youtube = async <K extends keyof YouTubeResponses>(path: K) => {
      if (path === 'search') throw Error('quota');
      return {
        items: [
          {
            id: 'abcdefghijk',
            snippet: { title: 'Artist - Example Song', channelTitle: 'Artist - Topic' },
            contentDetails: { duration: 'PT3M20S' },
            status: { embeddable: true },
          },
        ],
      } as YouTubeResponses[K];
    };
    p.extract = async () => ({ entries: [{ id: 'abcdefghijk', title: 'Example Song' }] });
    const seed = { ...track(), id: 'bcdefghijkl', catalog: source };
    const recommendations = new Recommendations(
      t.store,
      deezerCatalog(seed, { radio: [{ title: 'Other Song', artist: 'Other Artist' }] }),
    );
    t.store.db.exec('PRAGMA query_only=ON');
    assert.equal((await p.video(['abcdefghijk']))[0]?.id, 'abcdefghijk');
    assert.equal((await p.search('Example Song', 5))[0]?.id, 'abcdefghijk');
    assert.equal((await p.matchSong(source)).id, 'abcdefghijk');
    assert.equal((await p['youtubeMix'](seed, () => true))[0]?.id, 'abcdefghijk');
    assert.equal((await recommendations.similar(seed))[0]?.title, 'Other Song');
    assert.equal(t.store.savingFails, true);
  } finally {
    t.close();
  }
});
