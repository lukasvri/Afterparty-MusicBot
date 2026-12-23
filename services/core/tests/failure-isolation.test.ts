import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Commands } from '../src/commands.ts';
import { Engine } from '../src/engine.ts';
import { Guilds, type GuildSession } from '../src/guilds.ts';
import { Providers } from '../src/providers.ts';
import { createServers } from '../src/server.ts';
import { Store } from '../src/store.ts';
import type { Sink } from '../src/audio.ts';
import type { Track } from '../src/types.ts';
import { deferred } from './deferred.ts';

const A = '100000000000000001',
  B = '100000000000000002',
  KEY = 'synthetic-key';
const song = (id: string, title = id): Track => ({
  id,
  entryId: 'entry-' + id,
  title,
  artist: 'Artist',
  image: '',
  duration: 3000,
  live: false,
  embeddable: true,
  source: 'youtube',
});
function session(id: string, file = ':memory:', store = new Store(file)) {
  let ms = 0;
  const sink: Sink = {
    onIdle: null,
    onError: null,
    play() {},
    pause() {},
    resume() {},
    stop() {},
    duration: () => ms,
    advancing: () => true,
    buffering: () => false,
  };
  const engine = new Engine(store, new Providers(store, {}), sink);
  clearInterval(engine.timer);
  // Nothing here may look for music. A source that never answers keeps a start pending.
  engine.providers.stream = () => new Promise(() => {});
  engine.settings.radio = false;
  const commands = new Commands(engine);
  return {
    id,
    name: 'Server ' + id.at(-1),
    roomCode: id === A ? 'DISCORD1' : 'D0ABCDEF',
    engine,
    commands,
    bot: null as unknown as GuildSession['bot'],
    store,
    play(track: Track, offset = 0) {
      engine.connected = true;
      engine.current = track;
      engine.segments = [{ track, startFrame: 0, offset }];
    },
    advance(seconds: number) {
      ms += seconds * 1000;
      engine.tick();
    },
    close() {
      if (!store.db.isOpen) return;
      commands.close();
      engine.close();
      store.close();
    },
  };
}
/** The real SQLITE_FULL: the file may not grow any more. Returns a way to give room again. */
function fillDisk(store: Store) {
  store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  const { page_count } = store.db.prepare('PRAGMA page_count').get() as { page_count: number };
  store.db.exec('PRAGMA max_page_count=' + page_count);
  return () => store.db.exec('PRAGMA max_page_count=1000000');
}

test('a command that finishes after its server was removed disturbs nobody', async () => {
  const guilds = new Guilds(A),
    first = session(A),
    second = session(B);
  guilds.register(first);
  guilds.register(second);
  second.engine.connected = true;
  const lookup = deferred<Track[]>();
  second.engine.providers.resolve = () => lookup.promise;
  const servers = await createServers(first.engine, first.commands, {
    key: KEY,
    origin: 'https://site.example',
    publicPort: 0,
    host: '127.0.0.1',
    guilds,
    isReady: () => true,
  });
  const base = `http://127.0.0.1:${(servers.publicServer.address() as AddressInfo).port}`;
  try {
    const accepted = await fetch(base + '/v1/command', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + KEY },
      body: JSON.stringify({ id: randomUUID(), guildId: B, action: 'enqueue', query: 'song' }),
    });
    assert.equal(accepted.status, 200);
    // The same steps as the GuildDelete handler in main.ts.
    guilds.remove(B);
    second.close();
    lookup.reject(new Error('cancelled'));
    // An unhandled rejection in these turns fails this test.
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal((await fetch(base + '/health')).status, 200);
  } finally {
    await servers.close();
    first.close();
    second.close();
  }
});

test('a command whose result cannot be saved fails alone', async (t) => {
  const s = session(A),
    warn = t.mock.method(console, 'warn', () => {});
  s.engine.connected = true;
  s.engine.providers.resolve = async () => [];
  const servers = await createServers(s.engine, s.commands, {
    key: KEY,
    origin: 'https://site.example',
    publicPort: 0,
    host: '127.0.0.1',
    isReady: () => true,
  });
  const base = `http://127.0.0.1:${(servers.publicServer.address() as AddressInfo).port}`;
  try {
    t.mock.method(s.store, 'finishJob', () => {
      throw Object.assign(new Error('database or disk is full'), { errcode: 13 });
    });
    await fetch(base + '/v1/command', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + KEY },
      body: JSON.stringify({ id: randomUUID(), action: 'enqueue', query: 'song' }),
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(warn.mock.callCount(), 1);
    assert.equal((await fetch(base + '/health')).status, 200);
  } finally {
    await servers.close();
    s.close();
  }
});

test('a full disk does not stop the music, and the administrator sees it until saving works', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'afterparty-full-disk-')),
    s = session(A, join(dir, 'core.sqlite')),
    warn = t.mock.method(console, 'warn', () => {});
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const guilds = new Guilds(A);
  guilds.register(s);
  s.bot = { privateState: () => ({}) } as GuildSession['bot'];
  const servers = await createServers(s.engine, s.commands, {
    key: KEY,
    origin: 'https://site.example',
    publicPort: 0,
    host: '127.0.0.1',
    guilds,
  });
  const base = `http://127.0.0.1:${(servers.publicServer.address() as AddressInfo).port}`;
  const audio = async () => {
    const response = await fetch(base + '/v1/admin?guildId=' + A, {
      headers: { Authorization: 'Bearer ' + KEY },
    });
    const detail = (await response.json()) as {
      audio: { savingFails: boolean; events: { reason: string }[] };
    };
    return detail.audio;
  };
  try {
    s.play(song('abcdefghijk'), 1500);
    s.advance(2);
    assert.equal((await audio()).savingFails, false);

    const makeRoom = fillDisk(s.store);
    const long = 'x'.repeat(60000);
    // The clock, the next audible song and its history, a long set that is left, a skipped pick.
    s.engine.current!.title = long;
    s.advance(2);
    s.play(song('bcdefghijkl', long), 1500);
    s.advance(2);
    s.engine.enqueue([song('cdefghijklm', long)]);
    void s.engine.skip();
    assert.equal(s.engine.current?.id, 'cdefghijklm');
    s.play({ ...song('defghijklmn', long), radio: true });
    s.engine.enqueue([song('efghijklmno', long)]);
    void s.engine.skip();
    assert.equal(s.engine.current?.id, 'efghijklmno');
    const failing = await audio();
    assert.equal(failing.savingFails, true);
    assert.equal(failing.events.filter((e) => e.reason === 'save-failed').length, 1);
    assert.equal(warn.mock.callCount(), 1, 'one warning a minute is enough');
    // Somebody who saves on purpose must still be told.
    assert.throws(() => s.store.set('settings', long.repeat(9)), { errcode: 13 });

    makeRoom();
    now += 61000;
    s.engine.checkpoint();
    assert.equal((await audio()).savingFails, false);
    assert.equal(s.store.get<{ track: Track }>('recovery', null!).track.id, 'efghijklmno');
    s.engine.stop();
  } finally {
    await servers.close();
    s.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

/** What a restart brings back: the song that goes on first, then the queue. */
function restarted(store: Store) {
  const next = session(A, ':memory:', store);
  clearInterval(next.engine.timer);
  return next.engine.queue.map((track) => track.id);
}
test('the queue is saved again once the disk has room, also when it does not change', (t) => {
  t.mock.method(console, 'warn', () => {});
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const dir = mkdtempSync(join(tmpdir(), 'afterparty-late-save-')),
    s = session(A, join(dir, 'core.sqlite'));
  const pass = (seconds: number) => {
    for (let n = 0; n < seconds; n++) {
      now += 1000;
      // The place in the song is small enough to be saved. The queue is not.
      s.advance(1);
      for (let tick = 1; tick < 10; tick++) s.engine.tick();
    }
  };
  try {
    s.play(song('aaaaaaaaaaa'));
    s.engine.enqueue([song('bbbbbbbbbbb'), song('ccccccccccc')]);
    s.advance(1);
    const makeRoom = fillDisk(s.store);
    s.engine.enqueue([song('ddddddddddd', 'x'.repeat(200000))]);
    s.engine.remove(0);
    pass(120);
    assert.equal(s.store.savingFails, true, 'the warning stays while something is not saved');
    assert.deepEqual(restarted(s.store), ['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc']);
    makeRoom();
    pass(2);
    assert.deepEqual(restarted(s.store), ['aaaaaaaaaaa', 'ccccccccccc', 'ddddddddddd']);
    pass(61);
    assert.equal(s.store.savingFails, false);
  } finally {
    s.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('music that was stopped while the disk was full does not come back after a restart', (t) => {
  t.mock.method(console, 'warn', () => {});
  const s = session(A);
  try {
    s.play(song('aaaaaaaaaaa'));
    s.engine.enqueue([song('bbbbbbbbbbb')]);
    s.advance(1);
    s.store.db.exec('PRAGMA query_only=ON');
    s.engine.stop();
    s.store.db.exec('PRAGMA query_only=OFF');
    // Not even a new volume may save the old song again.
    s.engine.saveSound();
    for (let tick = 0; tick < 20; tick++) s.engine.tick();
    assert.deepEqual(restarted(s.store), []);
  } finally {
    s.close();
  }
});

test('the website and the administrator control the music while the disk is full', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const s = session(A),
    guilds = new Guilds(A);
  guilds.register(s);
  s.bot = { privateState: () => ({}) } as GuildSession['bot'];
  const servers = await createServers(s.engine, s.commands, {
    key: KEY,
    origin: 'https://site.example',
    publicPort: 0,
    host: '127.0.0.1',
    guilds,
  });
  const base = `http://127.0.0.1:${(servers.publicServer.address() as AddressInfo).port}`;
  const headers = { Authorization: 'Bearer ' + KEY };
  const post = async (path: string, input: object, extra = headers as Record<string, string>) => {
    const response = await fetch(base + path, {
      method: 'POST',
      headers: extra,
      body: JSON.stringify(input),
    });
    return { status: response.status, data: (await response.json()) as Record<string, never> };
  };
  const admin = (commandId: string, action: string) =>
    post('/v1/admin', { operation: 'command', guildId: A, commandId, command: { action } });
  try {
    s.play({ ...song('aaaaaaaaaaa'), concert: true });
    s.engine.enqueue([song('bbbbbbbbbbb'), song('ccccccccccc')]);
    // This one was accepted before the disk was full, and ends afterwards.
    const early = randomUUID();
    s.store.job(early, { action: 'pause' });
    s.store.db.exec('PRAGMA query_only=ON');
    s.store.finishJob(early, 'done', 'Early.');

    const claims = Buffer.from(
      JSON.stringify({
        id: 'public:' + randomUUID(),
        scope: 'public',
        action: 'pause',
        playbackKey: 'core:entry-aaaaaaaaaaa',
        guildId: A,
        aud: 'gutta-krutt-core',
        exp: Date.now() + 30000,
      }),
    ).toString('base64url');
    const ticket = claims + '.' + createHmac('sha256', KEY).update(claims).digest('base64url');
    const paused = await post('/v1/ticket', { ticket }, { Origin: 'https://site.example' });
    assert.equal(paused.status, 200);
    assert.equal((paused.data.command as { status: string }).status, 'done');
    assert.equal(s.engine.paused, true);

    const skip = randomUUID();
    assert.equal((await admin(skip, 'skip')).status, 200);
    // The bridge and the browser can both bring the same command again.
    await admin(skip, 'skip');
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(s.engine.current?.id, 'bbbbbbbbbbb', 'one skip, not two');

    const stop = randomUUID();
    assert.equal((await post('/v1/command', { id: stop, guildId: A, action: 'stop' })).status, 200);
    const answer = await fetch(`${base}/v1/jobs?guildId=${A}&id=${stop}`, { headers });
    assert.equal(((await answer.json()) as { command: { status: string } }).command.status, 'done');
    assert.equal(s.engine.current, null);

    // The administration page looks for its own command in this list.
    const list = await fetch(`${base}/v1/admin?guildId=${A}`, { headers });
    const { commands } = (await list.json()) as {
      commands: { id: string; status: string; payload: { action: string } }[];
    };
    for (const id of [early, skip, stop]) {
      const found = commands.filter((command) => command.id === id);
      assert.equal(found.length, 1);
      assert.equal(found[0].status, id === skip ? 'processing' : 'done');
      assert.equal(typeof found[0].payload.action, 'string');
    }
  } finally {
    await servers.close();
    s.close();
  }
});

test('commands that are only remembered do not fill the memory', (t) => {
  t.mock.method(console, 'warn', () => {});
  const store = new Store(':memory:');
  try {
    store.db.exec('PRAGMA query_only=ON');
    for (let n = 0; n < 501; n++) assert.equal(store.job('job-' + n, { action: 'skip' }), null);
    assert.equal(store.job('job-500', {})?.status, 'processing');
    assert.equal(store.job('job-0', {}), null);
  } finally {
    store.close();
  }
});

test('a sleep timer still stops the music when the disk is full', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(console, 'warn', () => {});
  const s = session(A);
  try {
    s.play(song('abcdefghijk'));
    await s.commands.execute({ action: 'sleep', minutes: 1 });
    const set = t.mock.method(s.store, 'set', () => {
      throw Object.assign(new Error('database or disk is full'), { errcode: 13 });
    });
    t.mock.timers.tick(60000);
    assert.equal(s.engine.current, null);
    set.mock.restore();
  } finally {
    s.close();
  }
});

test('a saved sleep time lets a server start while the disk is full', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  t.mock.method(console, 'warn', () => {});
  for (const [when, minutes] of [
    ['passed', -1],
    ['still to come', 1],
  ] as const)
    await t.test(when, () => {
      const s = session(A),
        until = Date.now() + minutes * 60_000;
      try {
        s.store.set('sleep-until', until);
        s.store.db.exec('PRAGMA query_only=ON');
        const stop = t.mock.method(s.engine, 'stop', () => {});
        s.commands.restoreSleep();
        assert.equal(stop.mock.callCount(), when === 'passed' ? 1 : 0);
        assert.equal(s.commands.sleepUntil, when === 'passed' ? null : until);
        t.mock.timers.tick(60_000);
        assert.equal(stop.mock.callCount(), 1);
      } finally {
        s.close();
      }
    });
});

test('somebody who sets a sleep timer still hears that it was not saved', async () => {
  const s = session(A);
  try {
    s.store.db.exec('PRAGMA query_only=ON');
    await assert.rejects(s.commands.execute({ action: 'sleep', minutes: 1 }), /readonly/);
  } finally {
    s.commands.cancelSleep();
    s.close();
  }
});

test('a failed transaction reports its own error, also when SQLite has already undone it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'afterparty-rollback-')),
    store = new Store(join(dir, 'core.sqlite'));
  try {
    store.set('kept', 1);
    const makeRoom = fillDisk(store);
    assert.throws(
      () => store.setMany({ kept: 2, large: 'x'.repeat(200000) }),
      (error: { errcode?: number }) => error.errcode === 13,
    );
    assert.equal(store.db.isTransaction, false);
    assert.equal(store.get('kept', 0), 1);
    makeRoom();
    assert.throws(
      () =>
        store.transaction(() => {
          store.set('kept', 3);
          throw new Error('own error');
        }),
      /own error/,
    );
    assert.equal(store.get('kept', 0), 1);
    // Only a disk that cannot take the data is tolerated. Everything else is a fault.
    assert.throws(() => store.trySave(() => store.db.exec('NOT SQL')));
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

/** The real main.ts in its own process. Only Discord's client is replaced. */
async function core(refusedStarts: number, refused = B) {
  const probe = createServer().listen(0, '127.0.0.1');
  await new Promise((resolve) => probe.once('listening', resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  const data = mkdtempSync(join(tmpdir(), 'afterparty-startup-'));
  const child = spawn(
    process.execPath,
    [
      '--import',
      new URL('./offline-catalog.ts', import.meta.url).href,
      '--import',
      new URL('./offline-discord.ts', import.meta.url).href,
      new URL('../src/main.ts', import.meta.url).pathname.replace(/^\/(?=[A-Z]:)/, ''),
    ],
    {
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        DATA_DIR: data,
        CORE_PORT: String(port),
        DISCORD_GUILD_ID: A,
        PUBLIC_SITE_ADMIN_KEY: KEY,
        PUBLIC_SITE_URL: 'https://site.example',
        REFUSED_GUILD: refused,
        REFUSED_STARTS: String(refusedStarts),
      },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    },
  );
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (output += chunk));
  const exited = new Promise<number | null>((resolve) => child.once('exit', resolve));
  let ended = false;
  void exited.then(() => (ended = true));
  const base = `http://127.0.0.1:${port}`;
  return {
    base,
    exited,
    child,
    output: () => output,
    async until(ready: () => Promise<boolean>) {
      for (let n = 0; n < 200 && !ended; n++) {
        if (await ready().catch(() => false)) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      assert.fail('Core did not get there: ' + output);
    },
    servers: async () => {
      const response = await fetch(base + '/v1/application', {
        headers: { Authorization: 'Bearer ' + KEY },
      });
      const { guilds } = (await response.json()) as { guilds: { id: string }[] };
      return guilds
        .map((guild) => guild.id)
        .sort()
        .join();
    },
    async close() {
      child.kill();
      await exited;
      rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
  };
}

test('Core listens although one server refuses to start, and that server returns by itself', async () => {
  const app = await core(2);
  try {
    await app.until(async () => (await app.servers()).startsWith(A));
    assert.match(app.output(), /could not be started/);
    assert.equal((await fetch(app.base + '/health')).status, 200);
    await app.until(async () => (await app.servers()) === [A, B].join());
  } finally {
    await app.close();
  }
});

test('the default server can also return after a refused start, with a running clock', async () => {
  const app = await core(2, A);
  try {
    await app.until(async () => (await app.servers()) === B);
    await app.until(async () => {
      const stream = await fetch(app.base + '/events?guildId=' + A, {
        headers: { Origin: 'https://site.example' },
        signal: AbortSignal.timeout(3000),
      });
      const reader = stream.body!.getReader();
      await reader.read();
      // Only the engine's own timer sends another state without a change.
      const { done } = await reader.read();
      await reader.cancel();
      return !done;
    });
    assert.equal(await app.servers(), [A, B].join());
  } finally {
    await app.close();
  }
});

test('Core stops answering before it closes a database', async () => {
  const app = await core(0);
  try {
    await app.until(async () => (await app.servers()) === [A, B].join());
    app.child.stdin.write('stop\n');
    assert.equal(await app.exited, 0);
    const order = app.output().match(/closed (?:http|database)/g);
    assert.deepEqual(order, ['closed http', 'closed database', 'closed database']);
  } finally {
    await app.close();
  }
});
