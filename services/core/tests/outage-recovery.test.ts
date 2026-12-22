import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createAudioPlayer,
  VoiceConnectionStatus,
  type DiscordGatewayAdapterLibraryMethods,
  type VoiceConnection,
} from '@discordjs/voice';
import { Store } from '../src/store.ts';
import { Providers } from '../src/providers.ts';
import { Engine } from '../src/engine.ts';
import { DiscordBot } from '../src/discord.ts';
import { Commands } from '../src/commands.ts';
import { playerEmbed } from '../src/player-message.ts';
import type { PcmDecoder, Prepared, Sink } from '../src/audio.ts';
import type { Track } from '../src/types.ts';

// Synthetic outages only: no Discord, music provider or network request is made here.
const concert: Track = {
  id: 'concert0001',
  entryId: 'concert-entry',
  title: 'Synthetic festival set',
  artist: 'Synthetic artist',
  duration: 7200,
  image: '',
  live: false,
  embeddable: true,
  source: 'youtube',
  concert: true,
};
const song = (n: number): Track => ({
  ...concert,
  id: `queued0000${n}`,
  entryId: `queued-${n}`,
  duration: 200,
  concert: false,
});
class FakeSink implements Sink {
  ms = 0;
  onIdle: ((id: string) => void) | null = null;
  onError: ((e: Error, id: string) => void) | null = null;
  play() {
    this.ms = 0;
  }
  pause() {}
  resume() {}
  stop() {
    this.ms = 0;
  }
  duration() {
    return this.ms;
  }
  advancing() {
    return true;
  }
  buffering() {
    return false;
  }
}
function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'afterparty-outage-')),
    store = new Store(join(dir, 'db.sqlite')),
    sink = new FakeSink(),
    engine = new Engine(store, new Providers(store, {}), sink);
  clearInterval(engine.timer);
  engine.connected = true;
  engine.settings.radio = false;
  engine.networkPollMs = 2;
  const network = { up: true, probes: 0 };
  engine.online = async () => {
    network.probes++;
    return network.up;
  };
  const starts: { id: string; offset: number }[] = [];
  engine.prepare = async (track, offset): Promise<Prepared> => {
    starts.push({ id: track.entryId, offset });
    if (!network.up) throw new Error('Could not load the media source. Try another link.');
    // A source that keeps playing: its next frame simply has not arrived yet.
    const frame = () => new Promise<Buffer | null>(() => {});
    return { track, decoder: { frame, stop() {} } as unknown as PcmDecoder };
  };
  const cleanup: (() => void)[] = [];
  t.after(() => {
    for (const step of cleanup) step();
    engine.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { engine, sink, store, network, starts, cleanup };
}
/** Puts the engine twelve minutes into the concert, with two songs waiting. */
function playing(engine: Engine, sink: FakeSink, seconds = 720) {
  engine.current = concert;
  engine.queue = [song(1), song(2)];
  engine.segments = [{ track: concert, startFrame: 0, offset: 0 }];
  engine.runId = 'synthetic-run';
  sink.ms = seconds * 1000;
}
async function until(condition: () => boolean, message: string) {
  const deadline = performance.now() + 4000;
  while (!condition()) {
    assert(performance.now() < deadline, message);
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

test('a network outage holds the concert at its position and the queue until the network returns', async (t) => {
  const f = setup(t);
  playing(f.engine, f.sink);
  f.network.up = false;
  void f.engine.recoverAudio();
  await until(() => f.network.probes >= 4, 'the engine keeps checking for the network');
  assert.equal(f.engine.current?.entryId, concert.entryId);
  assert.equal(f.engine.queue.length, 2, 'an outage never uses up queued songs');
  const waiting = f.engine.snapshot();
  assert.equal(waiting.position, 720);
  assert.equal(waiting.buffering, true);
  f.network.up = true;
  await until(() => f.starts.length === 2, 'playback starts again by itself');
  assert.deepEqual(f.starts.at(-1), { id: concert.entryId, offset: 720 });
  assert.equal(f.engine.queue.length, 2);
});

test('an outage while the next song starts keeps that song and the rest of the queue', async (t) => {
  const f = setup(t);
  f.engine.queue = [song(1), song(2), song(3)];
  f.network.up = false;
  void f.engine.startNext();
  await until(() => f.network.probes >= 3, 'the engine keeps checking for the network');
  assert.equal(f.engine.current?.entryId, 'queued-1');
  assert.equal(f.engine.queue.length, 2);
  f.network.up = true;
  await until(() => f.starts.length === 2, 'the same song is tried again');
  assert.equal(f.starts.at(-1)?.id, 'queued-1');
});

test('a source that fails repeatedly during an outage is not skipped', async (t) => {
  const f = setup(t);
  playing(f.engine, f.sink);
  f.engine.recoveryEntry = concert.entryId;
  f.engine.recoveryPosition = 719;
  f.engine.recoveryAttempts = 2;
  f.network.up = false;
  f.sink.ms = 1000;
  void f.engine.recoverAudio();
  await until(() => f.network.probes >= 4, 'the engine keeps checking for the network');
  assert.equal(f.engine.current?.entryId, concert.entryId);
  assert.equal(f.engine.queue.length, 2);
});

test('a broken song is still dropped at once while the network works', async (t) => {
  const f = setup(t);
  f.engine.queue = [song(1), song(2)];
  const prepare = f.engine.prepare.bind(f.engine);
  f.engine.prepare = async (...args) => {
    if (args[0].entryId === 'queued-1') throw new Error('Video unavailable');
    return prepare(...args);
  };
  await f.engine.startNext();
  await until(() => f.starts.length === 1, 'the next song starts');
  assert.equal(f.starts[0].id, 'queued-2');
  assert.equal(f.network.probes, 1);
});

for (const action of ['skip', 'stop', 'seek'] as const)
  test(`${action} during an outage replaces the wait`, async (t) => {
    const f = setup(t);
    playing(f.engine, f.sink);
    f.network.up = false;
    void f.engine.recoverAudio();
    await until(() => f.network.probes >= 2, 'the engine waits');
    f.network.up = true;
    if (action === 'skip') await f.engine.skip();
    else if (action === 'seek') await f.engine.seek(60);
    else f.engine.stop();
    const started = f.starts.length;
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(f.starts.length, started, 'the abandoned wait starts nothing');
    if (action === 'skip') assert.equal(f.starts.at(-1)?.id, 'queued-1');
    else if (action === 'seek')
      assert.deepEqual(f.starts.at(-1), { id: concert.entryId, offset: 60 });
    else assert.equal(f.engine.current, null);
  });

test('an endless outage ends the wait instead of holding forever', async (t) => {
  const f = setup(t);
  f.engine.networkWaitMs = 30;
  f.engine.queue = [song(1)];
  f.network.up = false;
  await f.engine.startNext();
  await until(() => f.engine.current === null, 'the wait ends');
  assert.notEqual(f.engine.lastError, '');
});

test('hours of healthy playback between failures never add up to a skip', async (t) => {
  const cases = [
    ['a live broadcast restarts its clock', { ...concert, live: true }, [3600, 1800, 1200, 900]],
    ['the listener went back in the recording', concert, [3600, 1800, 1200, 900]],
  ] as const;
  for (const [name, track, runs] of cases) {
    const f = setup(t);
    f.engine.current = track;
    let restarts = 0,
      skipped = 0;
    f.engine.startTrack = async () => {
      restarts++;
    };
    f.engine.skip = async () => {
      skipped++;
    };
    for (const seconds of runs) {
      f.engine.segments = [{ track, startFrame: 0, offset: 0 }];
      f.sink.ms = seconds * 1000;
      await f.engine.recoverAudio();
    }
    assert.deepEqual({ restarts, skipped }, { restarts: runs.length, skipped: 0 }, name);
  }
});

let fixtureId = 0;
async function voice(t: TestContext) {
  const f = setup(t);
  const shard = { ready: true, payloads: 0 };
  const listeners = [{ user: { bot: false } }];
  const members = Object.assign(listeners, { me: {} });
  const guild = {
    id: 'synthetic-outage-' + ++fixtureId,
    members,
    channels: { fetch: async () => channel, cache: new Map<string, unknown>() },
    voiceAdapterCreator: (methods: DiscordGatewayAdapterLibraryMethods) => {
      adapters.push(methods);
      return {
        sendPayload: () => {
          if (!shard.ready) return false;
          shard.payloads++;
          return true;
        },
        destroy() {},
      };
    },
  };
  const adapters: DiscordGatewayAdapterLibraryMethods[] = [];
  const channel = {
    id: 'synthetic-channel',
    bitrate: 96000,
    guild,
    members: listeners,
    isVoiceBased: () => true,
    permissionsFor: () => ({ has: () => true }),
  };
  const player = createAudioPlayer();
  const commands = new Commands(f.engine);
  f.cleanup.push(() => commands.close());
  const bot = Object.assign(Object.create(DiscordBot.prototype), {
    engine: f.engine,
    commands,
    guildId: guild.id,
    connection: null,
    voiceJoin: null,
    sink: { player },
    talking: new Set(),
    client: {
      user: { id: 'synthetic-bot' },
      isReady: () => shard.ready,
      guilds: { fetch: async () => guild },
    },
  }) as DiscordBot;
  const joining = bot.join(channel as never);
  transition(bot.connection!, VoiceConnectionStatus.Ready);
  await joining;
  playing(f.engine, f.sink);
  f.cleanup.push(() => {
    bot.disconnect();
    player.stop();
  });
  return { ...f, bot, guild, channel, shard, listeners, adapters };
}
function transition(connection: VoiceConnection, status: VoiceConnectionStatus) {
  Reflect.set(connection, 'state', { ...connection.state, status });
}
function close(connection: VoiceConnection, code: number) {
  Reflect.apply(Reflect.get(connection, 'onNetworkingClose'), connection, [code]);
}
const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
};

test('a voice drop while Discord itself is offline rejoins as soon as Discord is back', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await voice(t),
    connection = f.bot.connection!;
  f.shard.ready = false;
  close(connection, 1006);
  assert.equal(connection.state.status, VoiceConnectionStatus.Disconnected);
  const before = f.shard.payloads;
  t.mock.timers.tick(5000);
  f.shard.ready = true;
  t.mock.timers.tick(3000);
  assert.equal(f.shard.payloads, before + 1, 'the same connection asks to rejoin once');
  assert.equal(connection.state.status, VoiceConnectionStatus.Signalling);
  transition(connection, VoiceConnectionStatus.Ready);
  t.mock.timers.tick(60000);
  assert.equal(f.bot.connection, connection);
  assert.equal(f.engine.current?.entryId, concert.entryId, 'the concert never stopped');
});

test('a lost voice connection returns to the channel and continues the concert where it was', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await voice(t);
  f.engine.paused = true;
  f.shard.ready = false;
  close(f.bot.connection!, 1006);
  t.mock.timers.tick(20000);
  await settle();
  assert.equal(f.engine.connected, false);
  assert.deepEqual(
    f.engine.queue.map((track) => [track.entryId, track.offset]),
    [
      ['queued-1', undefined],
      ['queued-2', undefined],
    ],
  );
  t.mock.timers.tick(60000);
  await settle();
  assert.equal(f.bot.connection, null, 'nothing is attempted while Discord is offline');
  f.shard.ready = true;
  t.mock.timers.tick(60000);
  await settle();
  assert(f.bot.connection, 'the bot joins again by itself');
  transition(f.bot.connection, VoiceConnectionStatus.Ready);
  await settle();
  assert.deepEqual(f.starts, [{ id: concert.entryId, offset: 720 }]);
  assert.equal(f.engine.queue.length, 2);
  assert.equal(f.engine.paused, true, 'a paused concert stays paused');
});

test('Discord dropping the offline bot from the channel is not treated as a kick', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await voice(t);
  const left = { id: 'synthetic-bot', channelId: null, guild: f.guild };
  close(f.bot.connection!, 1006);
  f.bot.gatewayLost();
  f.bot.voiceState(left as never, left as never);
  assert.equal(f.engine.connected, true, 'recovery continues');
  transition(f.bot.connection!, VoiceConnectionStatus.Ready);
  f.bot.voiceState(left as never, left as never);
  assert.equal(f.engine.connected, false, 'a real removal still ends the session');
  t.mock.timers.tick(600000);
  await settle();
  assert.equal(f.bot.connection, null);
});

test('being removed from the channel never makes the bot come back', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await voice(t);
  const left = { id: 'synthetic-bot', channelId: null, guild: f.guild };
  close(f.bot.connection!, 4014);
  f.bot.voiceState(left as never, left as never);
  assert.equal(f.engine.connected, false);
  t.mock.timers.tick(600000);
  await settle();
  assert.equal(f.bot.connection, null);
});

for (const reason of ['disconnect', 'stop', 'listeners'] as const)
  test(`the return ends after ${reason}`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const f = await voice(t);
    f.shard.ready = false;
    close(f.bot.connection!, 1006);
    t.mock.timers.tick(20000);
    await settle();
    if (reason === 'disconnect') f.bot.disconnect();
    else if (reason === 'stop') f.engine.stop();
    else f.listeners.length = 0;
    f.shard.ready = true;
    for (let i = 0; i < 10; i++) {
      t.mock.timers.tick(60000);
      await settle();
    }
    assert.equal(f.bot.connection, null);
    assert.deepEqual(f.starts, []);
  });

test('a restart or a new request while voice is lost keeps the place in the concert', async (t) => {
  const f = setup(t);
  playing(f.engine, f.sink);
  f.engine.suspend();
  assert.equal(f.engine.current, null);
  // Shutdown takes one last checkpoint before the process ends.
  f.engine.checkpoint();
  const restarted = new Engine(f.store, new Providers(f.store, {}), new FakeSink());
  clearInterval(restarted.timer);
  assert.equal(restarted.queue[0].entryId, concert.entryId);
  assert.equal(restarted.queue[0].offset, 720);
  restarted.close();
  // A listener who asks for music brings the bot back before it returns by itself.
  f.engine.connected = true;
  f.engine.enqueue([song(3)]);
  await until(() => f.starts.length === 1, 'playback starts');
  assert.deepEqual(f.starts, [{ id: concert.entryId, offset: 720 }]);
  assert.deepEqual(
    f.engine.queue.map((track) => track.entryId),
    ['queued-1', 'queued-2', 'queued-3'],
  );
});

test('resuming a concert that was paused when voice was lost plays it', async (t) => {
  const f = setup(t);
  playing(f.engine, f.sink);
  f.engine.paused = true;
  f.engine.queue = [];
  f.engine.suspend();
  f.engine.connected = true;
  f.engine.resume();
  await until(() => f.starts.length === 1, 'playback starts');
  assert.deepEqual(f.starts, [{ id: concert.entryId, offset: 720 }]);
  assert.equal(f.engine.paused, false);
});

test('a playing concert gets more tries when the network returns just before the check', async (t) => {
  const f = setup(t);
  playing(f.engine, f.sink);
  const prepare = f.engine.prepare.bind(f.engine);
  let failures = 2;
  f.engine.prepare = async (...args) => {
    if (failures-- > 0) throw new Error('Could not load the media source. Try another link.');
    return prepare(...args);
  };
  void f.engine.recoverAudio();
  await until(() => f.starts.length === 1, 'the concert starts again');
  assert.deepEqual(f.starts, [{ id: concert.entryId, offset: 720 }]);
  assert.equal(f.engine.queue.length, 2);
});

test('a playing song whose source is really gone gives way after a few tries', async (t) => {
  const f = setup(t);
  playing(f.engine, f.sink);
  const prepare = f.engine.prepare.bind(f.engine);
  let failures = 0;
  f.engine.prepare = async (...args) => {
    if (args[0].entryId === concert.entryId) {
      failures++;
      throw new Error('Video unavailable');
    }
    return prepare(...args);
  };
  void f.engine.recoverAudio();
  await until(() => f.starts.length === 1, 'the next song starts');
  assert.equal(f.starts[0].id, 'queued-1');
  assert.equal(failures, 4);
});

test('a command that meets an outage finishes instead of waiting for the network', async (t) => {
  const f = setup(t);
  playing(f.engine, f.sink);
  f.engine.networkPollMs = 60000;
  f.network.up = false;
  await f.engine.serialize(() => f.engine.skip());
  assert.equal(f.engine.current?.entryId, 'queued-1');
  assert.equal(f.engine.waitingForNetwork, true);
  assert.equal(await f.engine.serialize(() => 'next queue edit'), 'next queue edit');
});

test('an outage does not use up the radio lookups for the song it holds', async (t) => {
  const f = setup(t);
  playing(f.engine, f.sink);
  f.engine.queue = [];
  f.engine.settings.radio = true;
  let lookups = 0;
  f.engine.providers.radio = async () => {
    lookups++;
    return null;
  };
  f.network.up = false;
  void f.engine.recoverAudio();
  await until(() => f.engine.waitingForNetwork, 'the engine waits');
  f.engine.radioAttempt = concert.entryId;
  f.engine.radioAttempts = 3;
  f.engine.tick();
  assert.equal(lookups, 0);
  f.network.up = true;
  await until(() => f.starts.length === 2, 'playback starts again');
  f.engine.tick();
  assert.equal(lookups, 1);
});

test('a returned song is one history entry and the player explains the wait', async (t) => {
  const f = setup(t);
  playing(f.engine, f.sink);
  f.engine.tick();
  f.engine.suspend();
  const bot = { engine: f.engine, site: '', guildId: 'synthetic' } as unknown as DiscordBot;
  assert.match(playerEmbed(bot).data.title!, /connection lost/i);
  f.engine.connected = true;
  await f.engine.startNext();
  f.sink.ms = 1000;
  f.engine.tick();
  assert.deepEqual(
    f.engine.historyEntries.map((track) => track.entryId),
    [concert.entryId],
  );
  f.network.up = false;
  f.engine.waitingForNetwork = true;
  assert.match(playerEmbed(bot).data.author!.name, /network/i);
});

test('a bot removed while it reconnects stays away when the gateway works', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await voice(t);
  const left = { id: 'synthetic-bot', channelId: null, guild: f.guild };
  close(f.bot.connection!, 4006);
  f.bot.voiceState(left as never, left as never);
  assert.equal(f.engine.connected, false);
  t.mock.timers.tick(600000);
  await settle();
  assert.equal(f.bot.connection, null);
});

for (const cause of ['voice server removed', 'gateway session dropped'] as const)
  test(`the bot returns when nobody removed it: ${cause}`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const f = await voice(t),
      lost = f.bot.connection!;
    if (cause === 'gateway session dropped') close(lost, 4014);
    else f.adapters[0].onVoiceServerUpdate({ endpoint: null, guild_id: f.guild.id, token: '' });
    assert.equal(lost.state.status, VoiceConnectionStatus.Disconnected);
    t.mock.timers.tick(20000);
    await settle();
    t.mock.timers.tick(5000);
    await settle();
    assert(f.bot.connection && f.bot.connection !== lost, 'the bot joins again');
  });

test('a moved bot returns to the channel it was moved to', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await voice(t);
  const asked: string[] = [];
  f.guild.channels.fetch = async (id?: string) => {
    asked.push(id!);
    return f.channel;
  };
  const moved = { id: 'synthetic-bot', channelId: 'other-channel', guild: f.guild };
  f.bot.voiceState(moved as never, moved as never);
  close(f.bot.connection!, 1006);
  t.mock.timers.tick(20000);
  await settle();
  t.mock.timers.tick(5000);
  await settle();
  assert.deepEqual(asked, ['other-channel']);
});

test('listeners can stop held music, and other controls explain the wait', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await voice(t);
  close(f.bot.connection!, 1006);
  t.mock.timers.tick(20000);
  await settle();
  const from = (channelId: string) =>
    ({
      user: { id: 'listener' },
      guild: { members: { fetch: async () => ({ voice: { channel: { id: channelId } } }) } },
    }) as never;
  await assert.rejects(f.bot.sameVoice(from('synthetic-channel')), /trying to return.*\/stop/);
  await assert.rejects(f.bot.sameVoice(from('elsewhere'), { ending: true }), /same voice channel/);
  await f.bot.sameVoice(from('synthetic-channel'), { ending: true });
  // Stopped while the bot is already joining again.
  t.mock.timers.tick(5000);
  await settle();
  assert(f.bot.connection);
  f.engine.stop();
  transition(f.bot.connection, VoiceConnectionStatus.Ready);
  await settle();
  assert.equal(f.bot.connection, null, 'the bot does not sit silently in the channel');
  assert.deepEqual(f.starts, []);
  await assert.rejects(f.bot.sameVoice(from('synthetic-channel')), /Start playback with \/play/);
});

/** Everyone but the bot leaves, or somebody comes back. */
function people(f: Awaited<ReturnType<typeof voice>>, count: number) {
  f.listeners.splice(
    0,
    Infinity,
    ...Array.from({ length: count }, () => ({ user: { bot: false } })),
  );
  f.guild.channels.cache.set(f.channel.id, f.channel);
  const change = { id: 'synthetic-listener', channelId: null, guild: f.guild };
  f.bot.voiceState(change as never, change as never);
}
/** Records the lines shown above the player. */
function notices(f: Awaited<ReturnType<typeof voice>>) {
  const lines: string[] = [];
  f.bot.playerMessage = { tell: async (text: string) => void lines.push(text) } as never;
  return lines;
}

test('an empty channel pauses the music, and a quick return continues it', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await voice(t),
    lines = notices(f),
    connection = f.bot.connection;
  people(f, 0);
  assert.equal(f.engine.paused, true);
  assert.match(lines[0], /channel is empty/);
  t.mock.timers.tick(59000);
  people(f, 1);
  assert.equal(f.engine.paused, false);
  assert.equal(lines.at(-1), '', 'the message goes away');
  t.mock.timers.tick(600000);
  assert.equal(f.bot.connection, connection, 'the earlier countdown is gone');
  assert.equal(f.engine.current?.entryId, concert.entryId);
});

test('a song somebody paused stays paused when a listener returns', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await voice(t),
    lines = notices(f);
  f.engine.pause();
  people(f, 0);
  people(f, 1);
  assert.equal(f.engine.paused, true);
  assert.deepEqual(lines.filter(Boolean), [], 'nothing is announced');
});

test('the bot leaves an empty channel after a minute and keeps the song where it stopped', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await voice(t);
  notices(f);
  people(f, 0);
  t.mock.timers.tick(60000);
  assert.equal(f.bot.connection, null);
  assert.deepEqual(
    f.engine.queue.map((track) => [track.entryId, track.offset]),
    [
      [concert.entryId, 720],
      ['queued-1', undefined],
      ['queued-2', undefined],
    ],
  );
  assert.equal(f.store.get<{ paused: boolean } | null>('recovery', null)?.paused, false);
});

test('one lonely song does not delay the next evening, but can still be brought back', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await voice(t);
  notices(f);
  f.engine.queue = [{ ...song(1), radio: true }];
  people(f, 0);
  t.mock.timers.tick(60000);
  assert.deepEqual(f.engine.queue, []);
  assert.deepEqual(
    f.engine.cleared.map((track) => [track.id, track.offset]),
    [[concert.id, 720]],
  );
});

test('a stop timer ends with the party, but not with a lost connection', async (t) => {
  for (const [reason, kept] of [
    ['empty', false],
    ['removed', false],
    ['outage', true],
  ] as const)
    await t.test(reason, async (t) => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const f = await voice(t);
      notices(f);
      await f.bot.commands.execute({ action: 'sleep-timer', minutes: 60 });
      if (reason === 'empty') {
        people(f, 0);
        t.mock.timers.tick(60000);
      } else if (reason === 'removed') {
        const left = { id: 'synthetic-bot', channelId: null, guild: f.guild };
        f.bot.voiceState(left as never, left as never);
      } else {
        f.shard.ready = false;
        close(f.bot.connection!, 1006);
        t.mock.timers.tick(20000);
      }
      await settle();
      assert.equal(f.bot.connection, null);
      assert.equal(f.bot.commands.sleepUntil !== null, kept);
    });
});

test('a server that turned the setting off keeps playing to an empty channel', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await voice(t);
  notices(f);
  f.engine.settings.leaveIfNoListeners = false;
  people(f, 0);
  t.mock.timers.tick(600000);
  assert.equal(f.engine.paused, false);
  assert(f.bot.connection);
});

test('losing voice while the channel is empty does not turn the wait into a lasting pause', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await voice(t);
  notices(f);
  people(f, 0);
  close(f.bot.connection!, 1006);
  t.mock.timers.tick(20000);
  assert.equal(f.engine.suspended, true);
  people(f, 1);
  t.mock.timers.tick(5000);
  await settle();
  transition(f.bot.connection!, VoiceConnectionStatus.Ready);
  await settle();
  assert.equal(f.engine.paused, false);
});

test('a mistaken stop can be undone with the queue and position intact', async (t) => {
  const f = setup(t);
  playing(f.engine, f.sink);
  f.engine.queue.push({ ...song(3), radio: true });
  const commands = new Commands(f.engine);
  await commands.execute({ action: 'stop' }, 'discord');
  assert.equal(f.engine.queue.length, 0);
  // Leaving the channel afterwards must not empty the memory.
  f.engine.setConnection(false);
  f.engine.setConnection(true);
  await commands.execute({ action: 'restore-cleared' }, 'discord');
  await until(() => f.starts.length > 0, 'the song starts again');
  assert.equal(f.starts[0].offset, 720);
  assert.equal(f.engine.snapshot().current?.id, concert.id);
  assert.deepEqual(
    f.engine.queue.map((track) => track.id),
    [song(1).id, song(2).id],
    'radio picks are not brought back',
  );
  await assert.rejects(commands.execute({ action: 'restore-cleared' }, 'discord'), /no stopped/);
});

test('new music makes an older stop final', async (t) => {
  const f = setup(t);
  playing(f.engine, f.sink);
  f.engine.stop();
  assert.equal(f.engine.cleared.length, 3);
  f.engine.enqueue([song(5)]);
  assert.deepEqual(f.engine.cleared, []);
});

test('a dropped song is reported with its own name', async (t) => {
  const f = setup(t),
    dropped: (string | undefined)[] = [];
  f.engine.on('playbackFailure', (track: Track | null) => dropped.push(track?.entryId));
  f.engine.prepare = async () => {
    throw new Error('Could not load the media source.');
  };
  await f.engine.startTrack(song(7));
  assert.deepEqual(dropped, ['queued-7']);
});

const savedPause = (f: { store: Store }) =>
  f.store.get<{ paused: boolean } | null>('recovery', null)?.paused;

for (const [ending, end] of [
  ['a Core crash', () => {}],
  ['a kick', (f: Awaited<ReturnType<typeof voice>>) => f.bot.disconnect()],
] as const)
  test(`the wait for a listener is never saved as a pause: ${ending}`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const f = await voice(t);
    notices(f);
    people(f, 0);
    assert.equal(f.engine.paused, true);
    end(f);
    assert.equal(savedPause(f), false);
  });

test('a pause somebody chose during the wait is respected and saved', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await voice(t);
  notices(f);
  people(f, 0);
  f.engine.resume();
  f.engine.pause();
  people(f, 1);
  assert.equal(f.engine.paused, true);
  assert.equal(savedPause(f), true);
});

test('seeking on the website during the wait does not make the pause permanent', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await voice(t);
  notices(f);
  people(f, 0);
  await f.engine.seek(900);
  assert.equal(f.engine.paused, true);
  people(f, 1);
  assert.equal(f.engine.paused, false);
});

for (const reason of ['a return Discord never reported', 'the setting was turned off'] as const)
  test(`the bot looks again before it leaves: ${reason}`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const f = await voice(t);
    notices(f);
    people(f, 0);
    if (reason === 'the setting was turned off') f.engine.settings.leaveIfNoListeners = false;
    else f.listeners.push({ user: { bot: false } });
    t.mock.timers.tick(60000);
    assert(f.bot.connection, 'the bot stays');
    assert.equal(f.engine.paused, false, 'the music continues');
  });

/** Somebody in another voice channel uses the bot. */
function elsewhere(f: Awaited<ReturnType<typeof voice>>) {
  const channel = { ...f.channel, id: 'second-channel', members: [{ user: { bot: false } }] };
  f.guild.channels.cache.set(channel.id, channel);
  return {
    user: { id: 'synthetic-listener' },
    guild: {
      channels: f.guild.channels,
      members: { fetch: async () => ({ voice: { channel } }) },
    },
  } as never;
}

test('a group that changes channel can bring the waiting bot along', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await voice(t),
    who = elsewhere(f),
    left = { id: 'synthetic-bot', channelId: null, guild: f.guild };
  notices(f);
  await assert.rejects(f.bot.sameVoice(who, { join: true }), /same voice channel/);
  people(f, 0);
  await assert.rejects(f.bot.sameVoice(who), /Use `\/play`/);
  const joining = f.bot.sameVoice(who, { join: true });
  await settle();
  // Discord confirms the old goodbye while the bot is joining the next channel.
  f.bot.voiceState(left as never, left as never);
  assert(f.bot.connection, 'the goodbye is not mistaken for a kick');
  transition(f.bot.connection, VoiceConnectionStatus.Ready);
  await joining;
  assert.equal(f.bot.connection.joinConfig.channelId, 'second-channel');
  assert.deepEqual(
    [f.engine.queue[0].entryId, f.engine.queue[0].offset],
    [concert.entryId, 720],
    'the interrupted song is first in line',
  );
  f.bot.voiceState(left as never, left as never);
  assert.equal(f.bot.connection, null, 'a real kick afterwards still counts');
});

test('a waiting bot can be stopped from another channel', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await voice(t),
    who = elsewhere(f);
  notices(f);
  await assert.rejects(f.bot.sameVoice(who, { ending: true }), /same voice channel/);
  people(f, 0);
  await f.bot.sameVoice(who, { ending: true });
});

test('a radio pick left behind does not come back ahead of a requested song', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await voice(t);
  notices(f);
  f.engine.current = { ...concert, radio: true };
  f.engine.segments = [{ track: f.engine.current, startFrame: 0, offset: 0 }];
  people(f, 0);
  t.mock.timers.tick(60000);
  assert.deepEqual(
    f.engine.queue.map((track) => track.entryId),
    ['queued-1', 'queued-2'],
  );
  assert.equal(f.store.get('recovery', null), null);
});

test('a song that breaks halfway and is given up is reported too', async (t) => {
  const f = setup(t),
    dropped: (string | undefined)[] = [];
  f.engine.on('playbackFailure', (track: Track | null) => dropped.push(track?.entryId));
  playing(f.engine, f.sink);
  // The source starts every time and then breaks at the same place.
  for (let i = 0; i < 3; i++) {
    f.engine.segments = [{ track: concert, startFrame: 0, offset: 720 }];
    f.sink.ms = 0;
    await f.engine.recoverAudio();
  }
  assert.deepEqual(dropped, [concert.entryId]);
});
