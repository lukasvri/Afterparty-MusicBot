import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { VoiceStatus, statusLine } from '../src/voice-status.ts';
import { discordFixture, settle, song } from './discord-fixture.ts';

const line = (n: number) => `🎵 Artist ${n} · Song ${n}`;

/** The bot in a voice channel, with a Discord that keeps the line of the channel. */
function lounge(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const f = discordFixture(t),
    sent: (string | null)[] = [],
    asked: unknown[] = [],
    order: string[] = [];
  const discord = {
    allowed: true,
    /** What the request does before the line changes. */
    put: async () => {},
    /** What the channel shows after a request. */
    report: (status: string | null) => tell(status),
  };
  const tell = (status: string | null, id = 'voice') =>
    f.bot.rawEvent({ t: 'VOICE_CHANNEL_STATUS_UPDATE', d: { guild_id: 'guild', id, status } });
  const channel = { ...f.bot.client.guilds.cache.get('guild')!.channels.cache.get('voice')! };
  Object.assign(channel, { permissionsFor: () => ({ has: () => discord.allowed }) });
  const guild = f.guild as unknown as {
    channels: { cache: Map<string, unknown> };
    shard: object;
  };
  guild.channels.cache.set('voice', channel);
  guild.channels.cache.set('other', { ...channel, id: 'other' });
  guild.shard = { send: (packet: unknown) => void asked.push(packet) };
  Object.assign(f.bot.client, {
    rest: {
      put: async (route: string, { body }: { body: { status: string | null } }) => {
        assert.match(route, /^\/channels\/(voice|other)\/voice-status$/);
        sent.push(body.status);
        order.push('line');
        await discord.put();
        discord.report(body.status);
      },
    },
  });
  const connection = {
    joinConfig: { channelId: 'voice' },
    state: { status: 'ready' },
    destroy() {
      order.push('left');
      connection.state.status = 'destroyed';
    },
  };
  f.bot.connection = connection as never;
  const enter = () => f.bot.voiceStatus.enter('voice', statusLine(f.engine));
  enter();
  const later = async (ms: number) => {
    t.mock.timers.tick(ms);
    await settle();
  };
  return { ...f, sent, asked, order, discord, tell, enter, later, connection };
}

test('each song is one line, and only the newest one when songs change quickly', async (t) => {
  const f = lounge(t);
  assert.deepEqual(f.asked, [{ op: 43, d: { guild_id: 'guild', fields: ['status'] } }]);
  await f.engine.startTrack(song(1));
  await f.later(3000);
  assert.deepEqual(f.sent, [line(1)]);
  // The player reports its state all the time.
  for (let i = 0; i < 20; i++) f.engine.changed();
  await f.later(60_000);
  assert.deepEqual(f.sent, [line(1)]);
  for (let n = 2; n < 12; n++) {
    await f.engine.startTrack(song(n));
    await f.later(500);
  }
  await f.later(20_000);
  assert(f.sent.length <= 3, `${f.sent.length - 1} requests for ten songs in five seconds`);
  assert.equal(f.sent.at(-1), line(11));
  const before = f.sent.length;
  for (let n = 12; n < 22; n++) {
    await f.engine.startTrack(song(n));
    await f.later(4000);
  }
  await f.later(20_000);
  const written = f.sent.length - before;
  assert(written >= 3 && written <= 5, `${written} requests in 40 seconds of skipping`);
  assert.equal(f.sent.at(-1), line(21));
});

test('a real pause is shown, but not a short one or the wait for listeners', async (t) => {
  const f = lounge(t);
  await f.engine.startTrack(song(1));
  await f.later(3000);
  f.engine.paused = true;
  f.engine.changed();
  await f.later(5000);
  f.engine.paused = false;
  f.engine.changed();
  await f.later(30_000);
  assert.deepEqual(f.sent, [line(1)]);
  f.engine.paused = f.engine.autoPaused = true;
  f.engine.changed();
  await f.later(30_000);
  assert.deepEqual(f.sent, [line(1)]);
  f.engine.autoPaused = false;
  f.engine.changed();
  await f.later(10_000);
  assert.deepEqual(f.sent, [line(1), '⏸ Paused · Artist 1 · Song 1']);
});

test('without the permission or with the setting off, Discord is never asked to write', async (t) => {
  const f = lounge(t);
  f.discord.allowed = false;
  await f.engine.startTrack(song(1));
  await f.later(30_000);
  f.discord.allowed = true;
  f.engine.setSettings({ voiceStatus: false });
  await f.engine.startTrack(song(2));
  await f.later(30_000);
  assert.deepEqual(f.sent, []);
  assert.equal(f.bot.voiceStatus.leave(true), null);
});

test('turning the setting off takes the line away', async (t) => {
  const f = lounge(t);
  await f.engine.startTrack(song(1));
  await f.later(3000);
  f.engine.setSettings({ voiceStatus: false });
  await f.later(10_000);
  assert.deepEqual(f.sent, [line(1), null]);
});

test('a refusal ends the attempts until the bot joins again, and another failure does not', async (t) => {
  const f = lounge(t);
  f.discord.put = async () => Promise.reject(new Error('fetch failed'));
  await f.engine.startTrack(song(1));
  await f.later(3000);
  f.discord.put = async () =>
    Promise.reject(Object.assign(new Error('Missing Permissions'), { code: 50013 }));
  await f.engine.startTrack(song(2));
  await f.later(10_000);
  assert.deepEqual(f.sent, [line(1), line(2)]);
  f.discord.put = async () => {};
  await f.engine.startTrack(song(3));
  await f.later(30_000);
  assert.equal(f.sent.length, 2);
  f.enter();
  await f.later(10_000);
  assert.equal(f.sent.at(-1), line(3));
});

test('a line that somebody else wrote is neither replaced nor taken away', async (t) => {
  for (const when of ['before', 'after'] as const)
    await t.test(when, async (each) => {
      const f = lounge(each);
      if (when === 'before')
        f.bot.rawEvent({
          t: 'CHANNEL_INFO',
          d: { guild_id: 'guild', channels: [{ id: 'voice', status: 'Movie night at 8' }] },
        });
      await f.engine.startTrack(song(1));
      await f.later(3000);
      if (when === 'after') f.tell('Movie night at 8');
      const before = f.sent.length;
      assert.equal(before, when === 'after' ? 1 : 0);
      await f.engine.startTrack(song(2));
      await f.later(30_000);
      assert.equal(f.sent.length, before);
      // The line of another channel or server is not about this one.
      f.tell('', 'elsewhere');
      f.bot.rawEvent({
        t: 'VOICE_CHANNEL_STATUS_UPDATE',
        d: { guild_id: 'another', id: 'voice', status: '' },
      });
      await f.later(30_000);
      assert.equal(f.sent.length, before);
      f.tell('');
      await f.later(10_000);
      assert.equal(f.sent.at(-1), line(2), 'the channel is free again');
      f.tell('Movie night at 8');
      f.bot.disconnect();
      assert.deepEqual(f.order.slice(-1), ['left'], 'at once, and without touching the line');
    });
});

test('a line somebody removed comes back with the next song, not before', async (t) => {
  const f = lounge(t);
  await f.engine.startTrack(song(1));
  await f.later(3000);
  f.tell(null);
  await f.later(60_000);
  assert.equal(f.sent.length, 1);
  await f.engine.startTrack(song(2));
  await f.later(3000);
  assert.deepEqual(f.sent, [line(1), line(2)]);
});

test('the bot knows its own line after a restart, also when Discord changed its spaces', async (t) => {
  const f = lounge(t);
  await f.engine.startTrack(song(1));
  await f.later(3000);
  const sent: (string | null)[] = [];
  const restarted = new VoiceStatus(
    {
      put: async (_channel, status) => void sent.push(status),
      allowed: () => true,
      ask: () => restarted.heard('voice', '🎵  Artist 1 ·  Song 1 '),
    },
    f.store,
  );
  restarted.enter('voice', null);
  await f.later(10_000);
  assert.deepEqual(sent, [null], 'nothing plays, so the old line goes');
});

test('a line that Discord gives back a little changed is written once', async (t) => {
  const f = lounge(t);
  f.discord.report = () => {};
  await f.engine.startTrack(song(1, { title: 'Song\u200b 1' }));
  await f.later(3000);
  // Discord answers the request first, and tells what the channel shows after that.
  f.tell(line(1));
  await f.later(600_000);
  assert.equal(f.sent.length, 1);
  await f.engine.startTrack(song(2));
  await f.later(10_000);
  assert.equal(f.sent.at(-1), line(2), 'the next song is still a new line');
});

test('leaving takes the line away first, and a slow Discord does not keep the bot there', async (t) => {
  for (const hangs of [false, true])
    await t.test(hangs ? 'hanging' : 'answering', async (each) => {
      const f = lounge(each);
      await f.engine.startTrack(song(1));
      await f.later(3000);
      if (hangs) f.discord.put = () => new Promise(() => {});
      f.order.length = 0;
      f.bot.disconnect();
      assert.equal(f.bot.connection, null);
      assert.equal(f.engine.connected, false, 'the music ends at once');
      await settle();
      assert.equal(f.sent.at(-1), null);
      assert.deepEqual(f.order, hangs ? ['line'] : ['line', 'left']);
      const closed = f.bot.close();
      await f.later(500);
      await closed;
      assert.deepEqual(f.order, ['line', 'left']);
    });
});

test('a lost connection leaves at once, since the line cannot be changed from outside', async (t) => {
  const f = lounge(t);
  await f.engine.startTrack(song(1));
  await f.later(3000);
  f.connection.state.status = 'disconnected';
  f.bot.disconnect();
  assert.deepEqual(f.order, ['line', 'left']);
  assert.deepEqual(f.sent, [line(1)]);
});

test('a bot that is moved writes the line in its new channel', async (t) => {
  const f = lounge(t);
  await f.engine.startTrack(song(1));
  await f.later(3000);
  const at = (channelId: string) => ({ id: 'bot', channelId, guild: f.guild });
  f.bot.voiceState(at('voice') as never, at('other') as never);
  await f.later(10_000);
  assert.deepEqual(f.sent, [line(1), line(1)]);
  assert.equal(f.asked.length, 2);
});

test('the line is short, has no upload noise and never names a song of a game', () => {
  const engine = {
    settings: { voiceStatus: true },
    lent: false,
    paused: false,
    autoPaused: false,
    current: song(1, { title: 'Levels_x (Official Video)', artist: 'Avicii' }),
  };
  assert.equal(statusLine(engine), '🎵 Avicii · Levels_x');
  const named = { ...engine, current: song(1, { title: 'Avicii - Levels', artist: 'Avicii' }) };
  assert.equal(statusLine(named), '🎵 Avicii - Levels');
  const long = { ...engine, current: song(1, { title: 'x'.repeat(400), artist: 'y'.repeat(400) }) };
  assert(statusLine(long)!.length < 150);
  assert.equal(statusLine({ ...engine, lent: true }), '🎵 Guess the Song');
  assert.equal(statusLine({ ...engine, current: null }), null);
});
