import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { Collection } from 'discord.js';
import { Commands } from '../src/commands.ts';
import { DiscordBot } from '../src/discord.ts';
import { DiscordQuiz } from '../src/discord-quiz.ts';
import { Engine } from '../src/engine.ts';
import { PlayerMessage, playerEmbed } from '../src/player-message.ts';
import { Providers } from '../src/providers.ts';
import { Store } from '../src/store.ts';
import type { Track } from '../src/types.ts';

/** A minute of quiet noise, so that FFmpeg has something real to decode. */
function wave(seconds: number) {
  const rate = 8000,
    data = Buffer.alloc(rate * seconds * 2),
    head = Buffer.alloc(44);
  for (let i = 0; i < data.length; i += 2) data.writeInt16LE(((i * 7919) % 2000) - 1000, i);
  head.write('RIFF', 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36);
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}
const song = (n: number, patch: Partial<Track> = {}): Track => ({
  id: 'song' + String(n).padStart(7, '0'),
  entryId: 'entry-' + n,
  title: 'Song ' + n,
  artist: 'Artist ' + n,
  image: '',
  duration: 200,
  live: false,
  embeddable: true,
  source: 'youtube',
  requestedBy: 'ann',
  ...patch,
});
/** Takes the sound the way Discord does, and says that it is heard. */
class Ear {
  heard = 0;
  stops = 0;
  playing = 0;
  player = {};
  onIdle = null;
  onError = null;
  play(stream: Readable) {
    this.playing++;
    this.heard = 20;
    stream.on('error', () => {});
    stream.once('data', () => stream.pause());
  }
  pause() {}
  resume() {}
  stop() {
    this.stops++;
    this.heard = 0;
  }
  duration() {
    return this.heard;
  }
  advancing() {
    return this.heard > 0;
  }
  buffering() {
    return false;
  }
}
type Button = { custom_id: string; label: string; disabled?: boolean; style: number };
type Payload = {
  embeds: { toJSON(): { title?: string; description?: string } }[];
  components: { toJSON(): { components: Button[] } }[];
};
const PEOPLE = ['ann', 'bob'];

function setup(t: TestContext, people = PEOPLE, timing = { answerMs: 60000, revealMs: 30 }) {
  const folder = mkdtempSync(join(tmpdir(), 'afterparty-quiz-')),
    file = join(folder, 'song.wav');
  writeFileSync(file, wave(100));
  const store = new Store(':memory:'),
    providers = new Providers(store, {}),
    sink = new Ear(),
    engine = new Engine(store, providers, sink as never);
  engine.settings.radio = false;
  engine.connected = true;
  const looked: string[] = [],
    streamed: string[] = [];
  providers.matchSong = async (wanted) => {
    looked.push(wanted.title);
    return song(1000 + looked.length, { title: wanted.title, artist: wanted.artist, duration: 60 });
  };
  providers.stream = async (track) => {
    streamed.push(track.title);
    return { url: file, headers: '', duration: 60 };
  };
  /** Everything Discord was asked to show, newest last. */
  const cards: Payload[] = [];
  const message = {
    id: 'card',
    edit: async (payload: Payload) => (cards.push(payload), message),
    delete: async () => {},
  };
  const text = {
    id: 'text',
    isTextBased: () => true,
    isDMBased: () => false,
    permissionsFor: () => ({ has: () => true }),
    send: async (payload: Payload) => (cards.push(payload), message),
  };
  const voice = {
    id: 'voice',
    isVoiceBased: () => true,
    isTextBased: () => false,
    members: new Collection(people.map((id) => [id, { id, user: { id, bot: false } }] as const)),
  };
  const guild = {
    channels: { cache: new Collection<string, unknown>([['voice', voice]]) },
    members: { me: {}, fetch: async (id: string) => ({ id, voice: { channel: voice } }) },
  };
  const bot = Object.assign(Object.create(DiscordBot.prototype), {
    guildId: 'guild',
    engine,
    sink,
    commands: new Commands(engine),
    client: { isReady: () => false, guilds: { cache: new Collection([['guild', guild]]) } },
    connection: {
      joinConfig: { channelId: 'voice' },
      state: { status: 'ready' },
      destroy() {},
    },
    talking: new Set(),
    votes: new Set(),
  }) as DiscordBot;
  bot.playerMessage = new PlayerMessage(bot);
  bot.quiz = new DiscordQuiz(bot);
  bot.quiz.timing = timing;
  t.after(async () => {
    engine.close();
    store.close();
    await until(() => !bot.quiz.running);
    rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  });
  const command = async (sub: string, values: Record<string, unknown> = {}, name = 'guess') => {
    const replies: unknown[] = [];
    await bot.interaction({
      commandName: name,
      user: { id: 'ann' },
      guild,
      channel: text,
      deferred: true,
      deferReply: async () => {},
      isButton: () => false,
      options: {
        getSubcommand: () => sub,
        getString: (key: string) => values[key] ?? null,
        getInteger: (key: string) => values[key] ?? null,
        getBoolean: () => null,
      },
      editReply: async (reply: unknown) => replies.push(reply),
      deleteReply: async () => {},
    } as never);
    return replies.map(String);
  };
  const press = async (who: string, customId: string) => {
    const told: string[] = [];
    bot.handleInteraction({
      guildId: 'guild',
      guild,
      channel: text,
      customId,
      user: { id: who },
      isAutocomplete: () => false,
      isChatInputCommand: () => false,
      isButton: () => true,
      isStringSelectMenu: () => false,
      deferUpdate: async () => {},
      update: async (payload: Payload) => cards.push(payload),
      editReply: async (payload: Payload) => cards.push(payload),
      reply: async (reply: { content: string }) => told.push(reply.content),
      followUp: async (reply: { content: string }) => told.push(reply.content),
    } as never);
    await until(() => told.length > 0 || customId.includes(':end') || customId.includes(':again'));
    return told.join(' ');
  };
  const card = () => {
    const last = cards.at(-1)!,
      embed = last.embeds[0].toJSON();
    return {
      title: embed.title ?? '',
      text: embed.description ?? '',
      buttons: last.components.flatMap((row) => row.toJSON().components),
    };
  };
  const question = (round: number) =>
    until(() => card().title.includes(`Round ${round} `) && !card().buttons[0]?.disabled);
  /** The button with the song that plays now, which only the server knows. */
  const right = () => card().buttons.find((b) => b.label.startsWith(streamedNow() + ' · '))!;
  const streamedNow = () => bot.quiz.playing!;
  const wrong = () => card().buttons.find((b) => !b.label.startsWith(streamedNow() + ' · '))!;
  return {
    bot,
    engine,
    store,
    providers,
    sink,
    cards,
    card,
    command,
    press,
    question,
    right,
    wrong,
    looked,
    streamed,
  };
}
async function until(done: () => boolean, ms = 8000) {
  const deadline = Date.now() + ms;
  while (!done()) {
    if (Date.now() > deadline) throw new Error('This never happened: ' + done.toString());
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test('a whole game is played with buttons and ends with a scoreboard', async (t) => {
  const g = setup(t);
  await g.command('start', { songs: 'hits', rounds: 3 });
  for (let round = 1; round <= 3; round++) {
    await g.question(round);
    const { buttons } = g.card(),
      choices = buttons.slice(0, 4);
    assert.equal(new Set(choices.map((b) => b.label)).size, 4);
    assert.equal(g.right() && g.wrong() ? 1 : 0, 1);
    const title = g.bot.quiz.playing!;
    assert.match(await g.press('ann', g.right().custom_id), new RegExp('You chose'));
    // One of two has answered, and the card says so without saying what.
    await until(() => g.card().text.includes('1 of 2'));
    await g.press('bob', g.wrong().custom_id);
    // Nobody is left to wait for, so the answer comes long before the time is up.
    await until(() => g.cards.some((c) => (c.embeds[0].toJSON().title ?? '').includes(title)));
  }
  await until(() => /final/i.test(g.card().title));
  assert.match(g.card().text, /<@ann>.*3 right/s);
  assert(g.card().text.indexOf('<@ann>') < g.card().text.indexOf('<@bob>'));
  assert.equal(g.bot.quiz.running, false);
});

test('nothing gives the song away before the answer', async (t) => {
  const g = setup(t);
  await g.command('start', { rounds: 3 });
  await g.question(1);
  const title = g.bot.quiz.playing!;
  // The four buttons name four songs. Nothing else may single one out.
  const shown = g.cards.map((c) => JSON.stringify(c.embeds.map((e) => e.toJSON()))).join();
  assert(!shown.includes(title));
  assert.equal(g.card().buttons.filter((b) => b.label.includes(title)).length, 1);
  assert(
    new Set(
      g
        .card()
        .buttons.slice(0, 4)
        .map((b) => b.style),
    ).size === 1,
  );
  assert(!g.card().buttons.some((b) => b.custom_id.includes(title)));
  assert.equal(g.engine.snapshot().current, null);
  assert(!JSON.stringify(playerEmbed(g.bot).toJSON()).includes(title));
  assert.equal(g.store.history(10).length, 0);
  assert.equal(g.engine.historyEntries.length, 0);
  assert(!JSON.stringify(g.bot.engine.queue).includes(title));
});

test('the music waits for the first song and continues at its place afterwards', async (t) => {
  const g = setup(t);
  await g.engine.startTrack(song(1), 0);
  g.engine.queue = [song(2)];
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve)),
    stream = g.providers.stream;
  g.providers.stream = async (...args) => (await held, stream.apply(g.providers, args));
  g.sink.heard = 42000;
  await g.command('start', { rounds: 3 });
  // Finding the first song takes a while. Silence meanwhile would only be boring.
  assert.equal(g.engine.current?.id, song(1).id);
  release();
  await g.question(1);
  assert.equal(g.engine.current, null);
  await g.command('stop');
  await until(() => g.engine.current?.id === song(1).id);
  assert.equal(Math.round(g.engine.snapshot().position), 42);
  assert.deepEqual(
    g.engine.queue.map((track) => track.id),
    [song(2).id],
  );
});

test('music paused before the game stays paused after it', async (t) => {
  const g = setup(t);
  await g.engine.startTrack(song(1), 0);
  g.engine.pause();
  await g.command('start', { rounds: 3 });
  await g.question(1);
  await g.command('stop');
  await until(() => g.engine.current?.id === song(1).id);
  assert.equal(g.engine.paused, true);
});

test('songs added during a game wait for its end, and skipping is refused', async (t) => {
  const g = setup(t);
  await g.command('start', { rounds: 3 });
  await g.question(1);
  const rounds = g.sink.playing;
  assert.equal(g.engine.enqueue([song(5)], true, true), 1);
  assert.equal(g.engine.current, null);
  for (const action of ['skip', 'resume', 'seek', 'unskip', 'replay', 'pause'])
    await assert.rejects(
      g.bot.commands.execute({ action, seconds: 1 }, 'admin'),
      /Guess the Song is playing/,
      action,
    );
  assert.equal(g.sink.playing, rounds);
  // Stop ends the game first, not the queue somebody just filled.
  await g.bot.commands.execute({ action: 'stop' }, 'admin');
  await until(() => g.engine.current?.id === song(5).id);
});

test('leaving the voice channel or the sleep timer ends the game for good', async (t) => {
  for (const end of ['disconnect', 'sleep'] as const) {
    const g = setup(t);
    await g.engine.startTrack(song(1), 0);
    await g.command('start', { rounds: 3 });
    await g.question(1);
    if (end === 'disconnect') g.bot.disconnect();
    else g.engine.stop();
    await until(() => !g.bot.quiz.running);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(g.engine.current, null, end);
    assert.equal(g.engine.suspended, false, end);
    assert.equal(g.engine.lent, false, end);
  }
});

test('a lost voice connection ends the game and still brings the music back', async (t) => {
  const g = setup(t);
  await g.engine.startTrack(song(1), 0);
  await g.command('start', { rounds: 3 });
  await g.question(1);
  g.engine.suspend();
  await until(() => !g.bot.quiz.running);
  assert.equal(g.engine.suspended, true);
  g.engine.setConnection(true);
  await g.engine.startNext();
  assert.equal(g.engine.current?.id, song(1).id);
});

test('an answer counts once, only for people in the channel and only while the round is open', async (t) => {
  const g = setup(t);
  await g.command('start', { rounds: 3 });
  await g.question(1);
  const right = g.right().custom_id,
    wrong = g.wrong().custom_id;
  await g.press('ann', wrong);
  assert.match(await g.press('ann', right), /already answered/);
  g.bot.guildId = 'guild';
  await g.press('bob', wrong);
  await g.question(2);
  assert.match(await g.press('ann', right), /round is over/);
  assert.match(await g.press('ann', 'afterparty-guess:unknown:1:0'), /game is over/);
});

test('a faster right answer gives more points', async (t) => {
  const g = setup(t, PEOPLE, { answerMs: 900, revealMs: 30 });
  await g.command('start', { rounds: 3 });
  await g.question(1);
  const right = g.right().custom_id;
  await g.press('bob', right);
  await new Promise((resolve) => setTimeout(resolve, 400));
  await g.press('ann', right);
  await until(() => /\+\d+/.test(g.card().text));
  const points = (who: string) => Number(new RegExp(`<@${who}> \\+(\\d+)`).exec(g.card().text)![1]);
  assert(points('bob') > points('ann') + 200);
  assert(points('ann') >= 100 && points('bob') <= 1000);
});

test('songs that cannot be found or played are replaced without anybody noticing', async (t) => {
  const g = setup(t);
  const stream = g.providers.stream;
  let calls = 0;
  g.providers.stream = async (...args) => {
    if (++calls <= 2) throw new Error('This video is unavailable');
    return stream.apply(g.providers, args);
  };
  await g.command('start', { rounds: 3 });
  await g.question(1);
  assert(!g.cards.some((c) => /unavailable|wrong/i.test(c.embeds[0].toJSON().description ?? '')));
});

test('a song plays on until the next one is ready, so nobody waits in silence', async (t) => {
  const g = setup(t),
    stream = g.providers.stream;
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  let calls = 0;
  g.providers.stream = async (...args) => {
    if (++calls === 2) await held;
    return stream.apply(g.providers, args);
  };
  await g.command('start', { rounds: 3 });
  await g.question(1);
  const before = g.sink.stops;
  for (const who of PEOPLE) await g.press(who, g.right().custom_id);
  await until(() => g.card().buttons[0].disabled === true);
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.equal(g.sink.stops, before);
  release();
  await g.question(2);
  assert.equal(g.sink.stops, before + 1);
});

test('a source that gives nothing ends the game with a reason and few requests', async (t) => {
  const g = setup(t);
  let calls = 0;
  g.providers.matchSong = async () => {
    calls++;
    throw new Error('refused');
  };
  await g.engine.startTrack(song(1), 0);
  await g.command('start', { rounds: 3 });
  await until(() => !g.bot.quiz.running);
  assert.match(g.card().text, /could not get/i);
  assert(calls <= 4, String(calls));
  assert.equal(g.engine.current?.id, song(1).id);
});

test('a game nobody plays stops by itself', async (t) => {
  const g = setup(t, PEOPLE, { answerMs: 40, revealMs: 10 });
  await g.command('start', { rounds: 10 });
  await until(() => !g.bot.quiz.running);
  assert.match(g.card().text, /nobody answered/i);
  assert(g.sink.playing <= 3);
});

test('music that comes back to an empty channel waits for somebody to hear it', async (t) => {
  const g = setup(t);
  await g.engine.startTrack(song(1), 0);
  await g.command('start', { rounds: 3 });
  await g.question(1);
  g.engine.nobodyListening = true;
  g.bot.quiz.stop();
  await until(() => g.engine.current?.id === song(1).id);
  assert.equal(g.engine.paused, true);
  assert.equal(g.engine.autoPaused, true);
});

test('the songs this server has played can be the quiz, without new searches', async (t) => {
  const g = setup(t);
  assert.match((await g.command('start', { songs: 'server' }))[0], /not played enough/);
  assert.equal(g.bot.quiz.running, false);
  for (let n = 1; n <= 9; n++)
    g.store.record(
      'played-' + n,
      song(n, { title: `Name ${'abcdefghi'[n - 1]}`, artist: `Band ${n} - Topic`, duration: 100 }),
    );
  g.store.record('long', song(20, { title: 'Full set', duration: 7200 }));
  await g.command('start', { songs: 'server', rounds: 5 });
  await g.question(1);
  assert.deepEqual(g.looked, []);
  assert(!g.card().buttons.some((b) => b.label.includes('Full set')));
  assert(
    g
      .card()
      .buttons.slice(0, 4)
      .every((b) => /^Name [a-i] · Band \d$/.test(b.label)),
  );
});

test('only one game runs at a time, and a finished one can be played again', async (t) => {
  const g = setup(t, PEOPLE, { answerMs: 40, revealMs: 10 });
  await g.command('start', { rounds: 3 });
  assert.match((await g.command('start'))[0], /already/);
  await until(() => !g.bot.quiz.running);
  const again = g.card().buttons.find((b) => b.custom_id.includes(':again'))!;
  await g.press('ann', again.custom_id);
  await until(() => g.bot.quiz.running);
  assert.match((await g.command('stop'))[0], /ended/i);
  assert.match((await g.command('stop'))[0], /No game/i);
});

test('a game that starts while the bot returns to lost music brings that music back too', async (t) => {
  const g = setup(t);
  await g.engine.startTrack(song(1), 0);
  g.engine.suspend();
  g.engine.setConnection(true);
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  g.providers.matchSong = async () => (await held, Promise.reject(new Error('refused')));
  await g.command('start', { rounds: 3 });
  assert.equal(g.engine.current?.id, song(1).id);
  release();
  await until(() => !g.bot.quiz.running);
  assert.equal(g.engine.current?.id, song(1).id);
});

test('a queue that nobody had started stays idle after a game', async (t) => {
  const g = setup(t);
  g.engine.queue = [song(7)];
  await g.command('start', { rounds: 3 });
  await g.question(1);
  await g.command('stop');
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(g.engine.current, null);
  assert.equal(g.engine.queue.length, 1);
});

test('the stop command says that only the game ended, and saving the queue keeps the held song', async (t) => {
  const g = setup(t);
  await g.engine.startTrack(song(1), 0);
  await g.command('start', { rounds: 3 });
  await g.question(1);
  await g.bot.commands.execute({ action: 'snapshot-save', name: 'Evening' }, 'admin');
  const [saved] = g.store.get<{ tracks: Track[] }[]>('snapshots', []);
  assert.deepEqual(
    saved.tracks.map((track) => track.id),
    [song(1).id],
  );
  assert.match((await g.command('', {}, 'stop'))[0], /game has ended.*music continues/);
  await until(() => g.engine.current?.id === song(1).id);
});

test('a small collection that runs out ends with scores, not with blame', async (t) => {
  const g = setup(t, PEOPLE, { answerMs: 60000, revealMs: 10 }),
    stream = g.providers.stream;
  for (let n = 1; n <= 8; n++)
    g.store.record(
      'played-' + n,
      song(n, { title: 'Name ' + 'abcdefgh'[n - 1], artist: `Band ${n} - Topic`, duration: 100 }),
    );
  g.providers.stream = async (track, ...rest) => {
    if (track.id === song(3).id) throw new Error('This video is unavailable');
    return stream.call(g.providers, track, ...rest);
  };
  await g.command('start', { songs: 'server', rounds: 8 });
  for (let round = 1; round <= 7; round++) {
    await g.question(round);
    for (const who of PEOPLE) await g.press(who, g.right().custom_id);
  }
  await until(() => !g.bot.quiz.running);
  assert.doesNotMatch(g.card().text, /YouTube/);
  assert.match(g.card().text, /7 right/);
});

test('songs from the last games come back late', async (t) => {
  const g = setup(t, PEOPLE, { answerMs: 60000, revealMs: 10 });
  const asked: string[] = [];
  for (let game = 0; game < 2; game++) {
    await g.command('start', { songs: 'norsk', rounds: 5 });
    for (let round = 1; round <= 5; round++) {
      await g.question(round);
      asked.push(g.right().label);
      for (const who of PEOPLE) await g.press(who, g.right().custom_id);
      await until(
        () => !g.card().title.includes(`Round ${round} `) || g.card().buttons[0].disabled!,
      );
    }
    await until(() => !g.bot.quiz.running);
  }
  assert.equal(new Set(asked).size, 10);
});
