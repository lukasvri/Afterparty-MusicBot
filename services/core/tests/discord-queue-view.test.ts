import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as settle } from 'node:timers/promises';
import { DiscordBot } from '../src/discord.ts';
import { Commands } from '../src/commands.ts';
import { Engine } from '../src/engine.ts';
import { PlayerMessage, playerEmbed } from '../src/player-message.ts';
import { Providers } from '../src/providers.ts';
import { Store } from '../src/store.ts';
import type { Track } from '../src/types.ts';

const song = (n: number, patch: Partial<Track> = {}): Track => ({
  id: 'song' + String(n).padStart(7, '0'),
  entryId: 'entry-' + n,
  title: 'Song ' + n,
  artist: 'Artist ' + n,
  image: '',
  duration: 60,
  live: false,
  embeddable: true,
  source: 'youtube',
  requestedBy: 'listener',
  ...patch,
});

function fixture(count = 0) {
  const store = new Store(':memory:');
  const engine = new Engine(store, new Providers(store, {}), {
    onIdle: null,
    onError: null,
    play() {},
    pause() {},
    resume() {},
    stop() {},
    duration: () => 0,
    advancing: () => false,
    buffering: () => false,
  });
  engine.connected = true;
  engine.queue = Array.from({ length: count }, (_, i) => song(i + 1));
  const bot = Object.assign(Object.create(DiscordBot.prototype), {
    guildId: 'guild',
    engine,
    commands: new Commands(engine),
    autocompleteAt: new Map<string, number>(),
    // The bot plays in the channel called 'voice'.
    connection: { joinConfig: { channelId: 'voice' } },
  }) as DiscordBot;
  return {
    bot,
    engine,
    store,
    close: () => {
      engine.close();
      store.close();
    },
  };
}

type Control = {
  custom_id: string;
  label: string;
  disabled?: boolean;
  options: { label: string; value: string }[];
};
type Row = { toJSON: () => { components: Control[] } };
type View = {
  embeds: { data: { description: string; footer: { text: string } } }[];
  components: Row[];
};
/** A listener in the given voice channel, seen the way the bot looks them up. */
const listener = (channel: string | null = 'voice') => ({
  user: { id: 'listener' },
  guild: {
    members: { fetch: async () => ({ voice: { channel: channel ? { id: channel } : null } }) },
  },
});
/** Presses a button, or picks a song, the way Discord reports it to the bot. */
async function press(
  bot: DiscordBot,
  customId: string,
  pick?: string,
  { channel = 'voice' as string | null, guildId = 'guild' } = {},
) {
  const views: View[] = [],
    refusals: string[] = [];
  bot.handleInteraction({
    ...listener(channel),
    guildId,
    customId,
    values: pick ? [pick] : [],
    isAutocomplete: () => false,
    isChatInputCommand: () => false,
    isButton: () => pick === undefined,
    isStringSelectMenu: () => pick !== undefined,
    deferUpdate: async () => {},
    editReply: async (view: View) => views.push(view),
    followUp: async (reply: { content: string }) => refusals.push(reply.content),
  } as never);
  await settle();
  const view = views.at(-1);
  return {
    refusals,
    answered: views.length > 0,
    text: view?.embeds[0].data.description ?? '',
    footer: view?.embeds[0].data.footer.text ?? '',
    controls: view?.components.flatMap((row) => row.toJSON().components) ?? [],
  };
}

test('queue buttons turn pages in place without needing a voice channel', async () => {
  const t = fixture(23);
  try {
    const outside = { channel: null };
    const second = await press(t.bot, 'krutt:queue-page:2:10', undefined, outside);
    assert.match(second.text, /Song 11\*\*/);
    assert(!second.text.includes('Song 10**'));
    assert.match(second.footer, /Page 2 of 3/);
    const [, previous, next] = second.controls;
    const last = await press(t.bot, next.custom_id, undefined, outside);
    assert.match(last.footer, /Page 3 of 3/);
    assert.equal(last.controls[2].disabled, true);
    const first = await press(t.bot, previous.custom_id, undefined, outside);
    assert.match(first.footer, /Page 1 of 3/);
    assert.equal(first.controls[1].disabled, true);
    assert.deepEqual(
      [second, last, first].flatMap((view) => view.refusals),
      [],
    );
  } finally {
    t.close();
  }
});

test('a queue that shrank, or a damaged button, still opens a page that exists', async () => {
  const t = fixture(12);
  try {
    assert.match((await press(t.bot, 'krutt:queue-page:9:10')).footer, /Page 2 of 2/);
    assert.match((await press(t.bot, 'krutt:queue-page:x:y')).footer, /Page 1 of 2/);
    t.engine.queue = [];
    const empty = await press(t.bot, 'krutt:queue-page:2:10');
    assert.match(empty.text, /queue is empty/);
    assert.deepEqual(empty.controls, []);
  } finally {
    t.close();
  }
});

test('the menu removes the chosen song even when the queue moved in the meantime', async () => {
  const t = fixture(3);
  try {
    const menu = (await press(t.bot, 'krutt:queue-page:1:10')).controls[0];
    assert.deepEqual(
      menu.options.map((o) => o.label),
      ['1. Song 1', '2. Song 2', '3. Song 3'],
    );
    t.engine.queue.unshift(song(9));
    const after = await press(t.bot, menu.custom_id, menu.options[1].value);
    assert.deepEqual(
      t.engine.queue.map((s) => s.title),
      ['Song 9', 'Song 1', 'Song 3'],
    );
    assert(!after.text.includes('Song 2**'));
    const again = await press(t.bot, menu.custom_id, menu.options[1].value);
    assert.deepEqual(again.refusals, ['That song is no longer in the queue.']);
    assert.equal(t.engine.queue.length, 3);
  } finally {
    t.close();
  }
});

test('only someone in the same voice channel and server can remove a song', async () => {
  const t = fixture(2);
  try {
    const remove = (at: { channel?: string | null; guildId?: string }) =>
      press(t.bot, 'krutt:queue-remove:1:10:0', 'entry-1', at);
    assert.deepEqual((await remove({ channel: null })).refusals, ['Join a voice channel first.']);
    assert.deepEqual((await remove({ channel: 'another' })).refusals, [
      'You must be in the same voice channel as the bot.',
    ]);
    assert.equal((await remove({ guildId: 'another' })).answered, false);
    assert.equal(t.engine.queue.length, 2);
    assert.deepEqual((await remove({})).refusals, []);
    assert.equal(t.engine.queue.length, 1);
  } finally {
    t.close();
  }
});

test('a disconnected bot shows the queue without offering a removal it would refuse', async () => {
  const t = fixture(2);
  try {
    t.engine.connected = false;
    t.bot.connection = null;
    assert.deepEqual((await press(t.bot, 'krutt:queue-page:1:10')).controls, []);
    const stale = await press(t.bot, 'krutt:queue-remove:1:10:0', 'entry-1');
    assert.deepEqual(stale.refusals, ['Start playback with /play first.']);
    assert.equal(t.engine.queue.length, 2);
  } finally {
    t.close();
  }
});

test('every song on the largest page can be chosen within the limits Discord enforces', async () => {
  const t = fixture(60);
  try {
    // The emoji lies across the last place a label has room for.
    t.engine.queue[0].title = 'x'.repeat(96) + '🎶 and more';
    t.engine.queue[1].artist = '';
    const menus = (await press(t.bot, 'krutt:queue-page:1:30')).controls.filter((c) => c.options);
    assert.deepEqual(
      menus.map((menu) => menu.options.length),
      [25, 5],
    );
    assert.equal(new Set(menus.map((menu) => menu.custom_id)).size, 2);
    const options = menus.flatMap((menu) => menu.options);
    assert(options.every((o) => o.label.length <= 100 && !/[\uD800-\uDBFF]$/.test(o.label)));
    assert.equal(options[29].label, '30. Song 30');
    await press(t.bot, menus[1].custom_id, options[29].value);
    assert(!t.engine.queue.some((s) => s.title === 'Song 30'));
  } finally {
    t.close();
  }
});

test('an empty play field offers favorites first, then recent songs, without a search', async () => {
  const t = fixture();
  try {
    t.engine.providers.search = async () => {
      throw Error('Unexpected provider search');
    };
    t.store.favorite('listener', 'Evening', 'https://youtu.be/favorite001');
    t.store.favorite('listener', 'Too long', 'x'.repeat(101));
    t.store.favorite('someone-else', 'Private', 'https://youtu.be/favorite002');
    t.store.record('one', song(1) as never, 1);
    t.store.record('two', song(2) as never, 2);
    t.store.record('repeat', song(1) as never, 3);
    const ask = async (value: string) => {
      let choices: { name: string; value: string }[] = [];
      await t.bot.autocomplete({
        commandName: 'play',
        user: { id: 'listener' },
        responded: false,
        options: { getFocused: () => ({ name: 'query', value }) },
        respond: async (list: typeof choices) => {
          choices = list;
        },
      } as never);
      return choices;
    };
    assert.deepEqual(await ask(''), [
      { name: '⭐ Evening', value: 'https://youtu.be/favorite001' },
      { name: 'Artist 1 · Song 1', value: 'https://www.youtube.com/watch?v=song0000001' },
      { name: 'Artist 2 · Song 2', value: 'https://www.youtube.com/watch?v=song0000002' },
    ]);
    assert.deepEqual(
      (await ask('EV')).map((c) => c.name),
      ['⭐ Evening'],
    );
    for (let i = 0; i < 30; i++) t.store.favorite('listener', 'Saved ' + i, 'selection ' + i);
    const crowded = (await ask('')).map((c) => c.name);
    assert(crowded.length <= 25);
    assert(crowded.includes('Artist 2 · Song 2'), 'favorites leave room for recent songs');
  } finally {
    t.close();
  }
});

function card(engine: Engine) {
  const posts: { content: string; components: Row[] }[] = [];
  const channel = {
    isTextBased: () => true,
    messages: { fetch: async (id: unknown) => (typeof id === 'string' ? null : []) },
    send: async (payload: (typeof posts)[number]) => {
      posts.push(payload);
      return { id: 'new', author: { id: 'bot' }, webhookId: null, delete: async () => {} };
    },
  };
  const bot = {
    client: {
      isReady: () => true,
      user: { id: 'bot' },
      guilds: { cache: new Map([['guild', { channels: { cache: new Map([['m', channel]]) } }]]) },
    },
    guildId: 'guild',
    musicChannelId: 'm',
    site: 'https://example.test',
    engine,
  };
  return { posts, bot, player: new PlayerMessage(bot as never) };
}

test('the confirmation names one added song and its number in the queue', async () => {
  const t = fixture();
  try {
    t.engine.current = song(1);
    t.engine.enqueue([song(2)]);
    t.engine.enqueue([song(3, { title: 'A *starred* song' })]);
    const { posts, player } = card(t.engine);
    await player.confirmQueue(1, false);
    assert.equal(
      posts.at(-1)!.content,
      '✓ Added **A \\*starred\\* song** · number 2 in the queue.',
    );
    t.engine.enqueue([song(4), song(5)]);
    await player.confirmQueue(2, false);
    assert.equal(posts.at(-1)!.content, '✓ Added 2 tracks to the queue.');
    t.engine.enqueue([song(6)]);
    t.engine.current = t.engine.queue.pop()!;
    await player.confirmQueue(1, false);
    assert.equal(posts.at(-1)!.content, '✓ Added **Song 6**.');
  } finally {
    t.close();
  }
});

async function pressCard(bot: DiscordBot, customId: string) {
  let done = 0;
  bot.updateMessage = async () => {};
  await bot.interaction({
    ...listener(),
    customId,
    isButton: () => true,
    deferReply: async () => {},
    deleteReply: async () => void done++,
    editReply: async (text: string) => assert.fail(text),
  } as never);
  assert.equal(done, 1);
}
/** The finished card as Discord would show it. */
async function finished(engine: Engine) {
  const c = card(engine);
  engine.current = song(50);
  await c.player.update(true, true);
  engine.current = null;
  await c.player.update(true, true);
  return {
    text: playerEmbed(c.bot as never).toJSON().description!,
    button: c.posts.at(-1)!.components[0]?.toJSON().components[0],
  };
}

test('the finished card offers the last song again, and the button adds it', async () => {
  const t = fixture();
  try {
    t.engine.historyEntries = [song(1), song(2, { concert: true })];
    const view = await finished(t.engine);
    assert.equal(view.button.label, 'Play again');
    assert.match(view.text, /Last song: \*\*Song 2\*\*/);
    const added: unknown[][] = [];
    t.bot.commands.add = async (...args: unknown[]) => {
      added.push(args);
      return 1;
    };
    t.bot.playerMessage = { confirmQueue: async () => {} } as never;
    await pressCard(t.bot, view.button.custom_id);
    assert.deepEqual(added, [
      ['https://www.youtube.com/watch?v=song0000002', 'listener', { concert: true }],
    ]);
  } finally {
    t.close();
  }
});

test('a finished card with songs left says so and continues with the first of them', async () => {
  const t = fixture(2);
  try {
    t.engine.historyEntries = [song(9)];
    const view = await finished(t.engine);
    assert.equal(view.button.label, 'Continue');
    assert.match(view.text, /2 tracks · 2:00 waiting/);
    assert.doesNotMatch(view.text, /queue is empty/);
    const started: string[] = [];
    t.engine.startTrack = async (track) => {
      started.push(track.title);
    };
    await pressCard(t.bot, view.button.custom_id);
    assert.deepEqual(started, ['Song 1']);
  } finally {
    t.close();
  }
});

test('an old failure is forgotten once a later song is heard', () => {
  const t = fixture();
  try {
    t.engine.lastError = 'Could not start the song.';
    t.engine.current = song(1);
    t.engine.segments = [{ startFrame: 0, offset: 0, track: t.engine.current }] as never;
    const sink = t.engine.sink as { advancing: () => boolean; duration: () => number };
    t.engine.tick();
    assert.notEqual(t.engine.lastError, '', 'a silent song proves nothing');
    sink.advancing = () => true;
    sink.duration = () => 1;
    t.engine.tick();
    assert.equal(t.engine.lastError, '');
  } finally {
    t.close();
  }
});
