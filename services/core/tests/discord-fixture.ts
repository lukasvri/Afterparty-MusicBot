import { Collection } from 'discord.js';
import { Commands } from '../src/commands.ts';
import { DiscordBot } from '../src/discord.ts';
import { Engine } from '../src/engine.ts';
import { Providers } from '../src/providers.ts';
import { Store } from '../src/store.ts';
import type { Track } from '../src/types.ts';

export const song = (n: number, patch: Partial<Track> = {}): Track => ({
  id: 'song' + String(n).padStart(7, '0'),
  entryId: 'entry-' + n,
  title: 'Song ' + n,
  artist: 'Artist ' + n,
  image: '',
  duration: 240,
  live: false,
  embeddable: true,
  source: 'youtube',
  requestedBy: '100000000000000001',
  ...patch,
});

export type Control = {
  custom_id?: string;
  url?: string;
  label?: string;
  disabled?: boolean;
  options?: { label: string; value: string }[];
};
export type Card = {
  content: string;
  embeds: { toJSON(): { title?: string; description?: string } }[];
  components: { toJSON(): { components: Control[] } }[];
  flags?: number;
};
/** A label with its field, as it is sent in a form. */
export type FormField = {
  label: string;
  component: Control & {
    type: number;
    required?: boolean;
    placeholder?: string;
    max_length?: number;
    max_values?: number;
    options?: { label: string; value: string; default?: boolean }[];
  };
};
export type Form = { custom_id: string; title: string; components: FormField[] };

/** What Discord was asked for, in order. A message knows its own place in the channel. */
export type Shown = { how: 'send' | 'edit' | 'delete'; id: string; card: Card };

/**
 * A whole bot in one server, with the real engine and the real player message. Discord is a
 * double that writes down what it is asked for, and can be made to refuse.
 */
export function discordFixture(t: { after(clean: () => unknown): void }) {
  const store = new Store(':memory:'),
    heard = { ms: 0 };
  const engine = new Engine(store, new Providers(store, {}), {
    onIdle: null,
    onError: null,
    play() {},
    pause() {},
    resume() {},
    stop() {},
    duration: () => heard.ms,
    advancing: () => !engine.paused,
    buffering: () => false,
  } as never);
  engine.settings.radio = false;
  engine.connected = true;
  engine.startTrack = async (track, offset = 0, paused = false) => {
    heard.ms = 0;
    engine.current = track;
    engine.paused = paused;
    engine.queue = engine.queue.filter((waiting) => waiting.entryId !== track.entryId);
    engine.segments = [{ track, startFrame: 0, offset }];
    engine.changed();
  };
  const shown: Shown[] = [],
    discord: {
      edit: () => Promise<unknown>;
      send: () => Promise<unknown>;
    } = { edit: async () => {}, send: async () => {} };
  let messages = 0;
  const write = (id: string) => {
    const message = {
      id,
      author: { id: 'bot' },
      webhookId: null,
      components: [],
      createdTimestamp: Date.now(),
      edit: async (card: Card) => {
        await discord.edit();
        shown.push({ how: 'edit', id, card });
        return message;
      },
      delete: async () => void shown.push({ how: 'delete', id, card: null as never }),
    };
    return message;
  };
  const music = {
    id: 'music',
    name: 'music',
    isTextBased: () => true,
    isVoiceBased: () => false,
    messages: { fetch: async (id: unknown) => (typeof id === 'string' ? null : []) },
    send: async (card: Card) => {
      await discord.send();
      const id = 'card-' + ++messages;
      shown.push({ how: 'send', id, card });
      return write(id);
    },
  };
  const members = new Collection([['100000000000000001', { user: { bot: false } }]]),
    voice = { id: 'voice', isVoiceBased: () => true, isTextBased: () => false, members };
  /** Where a listener is. Null outside voice. */
  const seat: { channel: { id: string } | null } = { channel: voice };
  const guild = {
    id: 'guild',
    channels: { cache: new Collection<string, unknown>(Object.entries({ music, voice })) },
    members: { me: {}, fetch: async () => ({ voice: seat }) },
  };
  const commands = new Commands(engine);
  const bot = new DiscordBot(
    engine,
    commands,
    engine.sink as never,
    { DISCORD_GUILD_ID: 'guild', MUSIC_TEXT_CHANNEL_ID: 'music' },
    {
      isReady: () => true,
      user: { id: 'bot' },
      guilds: { cache: new Map([['guild', guild]]) },
    } as never,
    { close() {} } as never,
  );
  bot.connection = {
    joinConfig: { channelId: 'voice' },
    state: { status: 'ready' },
    destroy() {},
  } as never;
  t.after(() => {
    engine.close();
    commands.close();
    store.close();
  });
  const kinds = {
    isAutocomplete: () => false,
    isChatInputCommand: () => false,
    isButton: () => false,
    isStringSelectMenu: () => false,
    isMessageContextMenuCommand: () => false,
    isModalSubmit: () => false,
  };
  /** Hands an interaction to the bot. `said` holds every answer in the order it was asked for. */
  const send = (kind: Partial<Record<keyof typeof kinds, () => boolean>>, fields: object) => {
    const said: { how: string; text: string; reply: unknown }[] = [],
      say = (how: string) => async (reply?: unknown) => {
        if (how.startsWith('defer')) interaction.deferred = true;
        if (how === 'reply' || how === 'showModal') interaction.replied = true;
        const text = typeof reply === 'string' ? reply : (reply as { content?: string })?.content;
        said.push({ how, text: text ?? '', reply });
      };
    const interaction = {
      ...kinds,
      ...kind,
      guildId: 'guild',
      guild,
      channel: music,
      user: { id: '100000000000000001' },
      deferred: false,
      replied: false,
      deferReply: say('deferReply'),
      deferUpdate: say('deferUpdate'),
      editReply: say('editReply'),
      deleteReply: say('deleteReply'),
      followUp: say('followUp'),
      reply: say('reply'),
      update: say('update'),
      showModal: say('showModal'),
      ...fields,
    };
    bot.handleInteraction(interaction as never);
    return said;
  };
  const press = (customId: string, fields: object = {}) =>
    send({ isButton: () => true }, { customId, ...fields });
  const slash = (commandName: string, options: Record<string, unknown> = {}, fields = {}) =>
    send(
      { isChatInputCommand: () => true },
      {
        commandName,
        options: {
          getString: (key: string) => options[key] ?? null,
          getInteger: (key: string) => options[key] ?? null,
          getBoolean: (key: string) => options[key] ?? null,
          getSubcommand: () => options.subcommand,
        },
        ...fields,
      },
    );
  return {
    bot,
    engine,
    store,
    commands,
    guild,
    heard,
    shown,
    discord,
    seat,
    send,
    press,
    slash,
    /** The cards that are on screen, not the ones that were deleted. */
    cards: () => {
      const cards = new Map<string, Card>();
      for (const { how, id, card } of shown)
        if (how === 'delete') cards.delete(id);
        else cards.set(id, card);
      return [...cards.values()];
    },
  };
}
export type Fixture = ReturnType<typeof discordFixture>;

/** Lets everything that waits only for the doubles above happen. */
export const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise<void>((resolve) => setImmediate(resolve));
};
