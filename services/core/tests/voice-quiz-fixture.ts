import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { Collection } from 'discord.js';
import { Commands } from '../src/commands.ts';
import { DiscordBot } from '../src/discord.ts';
import { DiscordQuiz } from '../src/discord-quiz.ts';
import { Guilds } from '../src/guilds.ts';
import { DiscordOAuth } from '../src/oauth.ts';
import type { VoiceQuizState } from '../src/quiz-view.ts';
import { createServers } from '../src/server.ts';
import { Engine } from '../src/engine.ts';
import { PlayerMessage } from '../src/player-message.ts';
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
export const song = (n: number, patch: Partial<Track> = {}): Track => ({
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
/** A test, or anything else that cleans up at its end. */
type Context = { after(clean: () => unknown): void };
type Button = { custom_id: string; label: string; disabled?: boolean; style: number };
type Payload = {
  embeds: { toJSON(): { title?: string; description?: string } }[];
  components: { toJSON(): { components: Button[] } }[];
};
export const PEOPLE = ['ann', 'bob'];

export function setup(t: Context, people = PEOPLE, timing = { answerMs: 60000, revealMs: 30 }) {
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
  /** How slow Discord is with an edit. */
  const discord = { editMs: 0 };
  const message = {
    id: 'card',
    edit: async (payload: Payload) => {
      if (discord.editMs) await new Promise((resolve) => setTimeout(resolve, discord.editMs));
      cards.push(payload);
      return message;
    },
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
    name: 'Lounge',
    isVoiceBased: () => true,
    isTextBased: () => false,
    members: new Collection(people.map((id) => [id, { id, user: { id, bot: false } }] as const)),
  };
  /** Who sits in which voice channel, as Discord tells the bot. */
  const seats = new Collection<string, { channel: unknown }>(
    people.map((id) => [id, { channel: voice }]),
  );
  const guild = {
    voiceStates: { cache: seats },
    channels: {
      cache: new Collection<string, unknown>([
        ['voice', voice],
        ['text', text],
      ]),
    },
    members: {
      me: {},
      cache: new Collection(people.map((id) => [id, { displayName: id.toUpperCase() }])),
      fetch: async (id: string) => ({ id, voice: { channel: seats.get(id)?.channel ?? null } }),
    },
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
    seats,
    discord,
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
export async function until(done: () => boolean, ms = 8000) {
  const deadline = Date.now() + ms;
  while (!done()) {
    if (Date.now() > deadline) throw new Error('This never happened: ' + done.toString());
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** The website's side: real HTTP and real sealed sign-ins, against the game above. */
export async function website(
  t: Context,
  g: ReturnType<typeof setup>,
  holdKey = 'synthetic-quiz-key',
) {
  const id = '100000000000000001',
    guilds = new Guilds(id),
    oauth = new DiscordOAuth(holdKey, '1', 'synthetic', 'https://site.example');
  guilds.register({
    id,
    name: 'Party server',
    roomCode: guilds.roomCode(id),
    engine: g.engine,
    commands: g.bot.commands,
    bot: g.bot,
  });
  // The card of a game from the website goes to the music channel.
  g.bot.musicChannelId = 'text';
  const server = await createServers(g.engine, g.bot.commands, {
    key: holdKey,
    origin: 'https://site.example',
    publicPort: 0,
    host: '127.0.0.1',
    guilds,
    oauth,
  });
  t.after(() => server.close());
  const { port } = server.publicServer.address() as { port: number };
  const raw = (input: Record<string, unknown>, authorized = true) =>
    fetch(`http://127.0.0.1:${port}/v1/quiz`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(authorized ? { Authorization: 'Bearer ' + holdKey } : {}),
      },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(15000),
    });
  const grant = (user: string) =>
    oauth.seal({
      access: 'x',
      expiresAt: Date.now() + 60000,
      user: { id: user, name: 'Site ' + user },
    });
  const send = async (user: string, action: string, fields: Record<string, unknown> = {}) => {
    const response = await raw({ action, tokenCipher: grant(user), ...fields });
    return {
      status: response.status,
      ...((await response.json()) as VoiceQuizState & { error?: string }),
    };
  };
  return { raw, send, close: () => server.close() };
}
