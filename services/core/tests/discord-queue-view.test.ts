import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as settle } from 'node:timers/promises';
import { ChannelType, Collection } from 'discord.js';
import { DiscordBot } from '../src/discord.ts';
import { Commands } from '../src/commands.ts';
import { Engine } from '../src/engine.ts';
import { finishedComponents, PlayerMessage, playerEmbed } from '../src/player-message.ts';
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
    autocompleteLatest: new Map<string, unknown>(),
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
    const [previous, next] = second.controls.filter((c) => !c.options);
    const last = await press(t.bot, next.custom_id, undefined, outside);
    assert.match(last.footer, /Page 3 of 3/);
    assert.equal(last.controls.at(-1)!.disabled, true);
    const first = await press(t.bot, previous.custom_id, undefined, outside);
    assert.match(first.footer, /Page 1 of 3/);
    assert.equal(first.controls.at(-2)!.disabled, true);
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

test('a song chosen in the queue plays next, and the list shows its new place', async () => {
  const t = fixture(14);
  try {
    t.engine.queue[1].radio = true;
    const page = await press(t.bot, 'krutt:queue-page:2:10');
    const menu = page.controls.find((c) => c.custom_id.startsWith('krutt:queue-next'))!;
    t.engine.queue.shift();
    const after = await press(t.bot, menu.custom_id, 'entry-12');
    assert.deepEqual(after.refusals, []);
    assert.equal(t.engine.queue[0].title, 'Song 12');
    assert.equal(t.engine.queue.length, 13);
    assert.match(after.text, /` 1` \*\*Song 12\*\*/);
    assert.match(after.text, /📻 \*\*Song 2\*\*/, 'radio picks are marked');
    const outside = await press(t.bot, menu.custom_id, 'entry-13', { channel: 'other' });
    assert.equal(outside.refusals.length, 1);
    assert.equal(t.engine.queue[0].title, 'Song 12');
    t.engine.queue = [song(1)];
    const single = await press(t.bot, 'krutt:queue-page:1:10');
    assert.deepEqual(
      single.controls.map((c) => c.custom_id),
      ['krutt:queue-remove:1:10:0'],
    );
  } finally {
    t.close();
  }
});

test('a long set can be moved around in from the card, a song and a stream cannot', async () => {
  const t = fixture();
  try {
    const seeks: number[] = [];
    t.engine.seek = async (seconds) => void seeks.push(seconds);
    const { player, posts } = card(t.engine);
    const rows = async (patch: Partial<Track>) => {
      t.engine.current = song(1, patch);
      await player.update(true, true);
      return posts
        .at(-1)!
        .components.map((row) =>
          row.toJSON().components.map((c) => ('custom_id' in c ? c.custom_id : '')),
        );
    };
    assert.equal((await rows({ duration: 240 })).length, 2);
    assert.equal((await rows({ duration: 7200, live: true })).length, 2);
    assert.deepEqual((await rows({ duration: 7200 }))[1], [
      'krutt:back60',
      'krutt:forward60',
      'krutt:forward300',
      'krutt:jump',
    ]);
    t.engine.snapshot = () => ({ current: t.engine.current, position: 100 }) as never;
    for (const id of ['back60', 'forward60', 'forward300']) await pressCard(t.bot, 'krutt:' + id);
    t.engine.snapshot = () => ({ current: t.engine.current, position: 7100 }) as never;
    await pressCard(t.bot, 'krutt:forward300');
    assert.deepEqual(seeks, [40, 160, 400, 7199.9]);
  } finally {
    t.close();
  }
});

test('Previous returns to the song before, and is off when there is none', async () => {
  const t = fixture();
  try {
    const started: string[] = [];
    t.engine.startTrack = async (track) => void started.push(track.title);
    const { player, posts } = card(t.engine);
    const button = async () => {
      await player.update(true, true);
      return posts.at(-1)!.components[0].toJSON().components[0] as { disabled?: boolean };
    };
    t.engine.current = song(2);
    assert.equal((await button()).disabled, true);
    t.engine.historyEntries = [song(1), song(2)];
    assert.equal((await button()).disabled, false);
    await pressCard(t.bot, 'krutt:previous');
    assert.deepEqual(started, ['Song 1']);
    assert.equal(t.engine.queue[0].title, 'Song 2');
  } finally {
    t.close();
  }
});

test('the card says that radio is still looking instead of calling the queue finished', async () => {
  const t = fixture();
  try {
    const { bot, player } = card(t.engine);
    t.engine.setSettings({ radio: true });
    t.engine.current = song(1);
    await player.update(true, true);
    const upNext = () =>
      playerEmbed(bot as never)
        .toJSON()
        .fields!.find((f) => f.name === 'Up next')!;
    assert.equal(upNext().value, '📻 Radio finds a song');
    t.engine.setSettings({ radio: false });
    assert.match(upNext().value, /Nothing yet/);
    t.engine.current = null;
    assert.equal(playerEmbed(bot as never).toJSON().title, 'Playback finished');
    t.engine.radioWaiting = true;
    assert.match(playerEmbed(bot as never).toJSON().title!, /Radio is looking/);
    const labels = finishedComponents(bot as never)[0]
      .toJSON()
      .components.map((c) => ('label' in c ? c.label : ''));
    assert.deepEqual(labels, ['Stop', 'Add'], 'radio can be told not to go on');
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
    const all = (await press(t.bot, 'krutt:queue-page:1:30')).controls.filter((c) => c.options);
    assert.deepEqual(
      all.map((menu) => menu.options.length),
      // The first song is next already, so it cannot be chosen to play next.
      [25, 5, 24, 5],
    );
    assert.equal(new Set(all.map((menu) => menu.custom_id)).size, 4);
    const options = all.flatMap((menu) => menu.options),
      menus = all.filter((menu) => menu.custom_id.startsWith('krutt:queue-remove'));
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
    t.engine.providers.suggest = async () => {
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
      return {
        id: 'new',
        author: { id: 'bot' },
        webhookId: null,
        delete: async () => {},
        edit: async (next: (typeof posts)[number]) => void posts.push(next),
      };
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
      '✓ Added **A \\*starred\\* song** · number 2 in the queue, starts in about 2 min.',
    );
    // Nobody knows when a paused or repeated song ends.
    t.engine.paused = true;
    await player.confirmQueue(1, false);
    assert.equal(
      posts.at(-1)!.content,
      '✓ Added **A \\*starred\\* song** · number 2 in the queue.',
    );
    t.engine.paused = false;
    t.engine.enqueue([song(4), song(5)]);
    await player.confirmQueue(2, false);
    assert.equal(posts.at(-1)!.content, '✓ Added 2 tracks to the queue.');
    t.engine.lastMissing = 1;
    await player.confirmQueue(2, false);
    assert.equal(
      posts.at(-1)!.content,
      '✓ Added 2 tracks to the queue. 1 song has no matching upload on YouTube.',
    );
    t.engine.lastMissing = 0;
    t.engine.lastUnchecked = 47;
    await player.confirmQueue(2, false);
    assert.equal(
      posts.at(-1)!.content,
      '✓ Added 2 tracks to the queue. 47 could not be looked up now. Add the list again later to get the rest.',
    );
    // A set that goes on from 0:50 of its minute takes ten seconds more.
    t.engine.queue = [song(7, { offset: 50 }), song(8)];
    assert.equal(t.engine.secondsUntil('entry-8'), 70);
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
  bot.playerMessage = { ...bot.playerMessage, hold: () => () => {} } as never;
  await bot.interaction({
    ...listener(),
    customId,
    isButton: () => true,
    // The card is the answer, so nobody gets a private message that only comes and goes.
    deferReply: async () => assert.fail('a private reply'),
    deferUpdate: async () => void done++,
    followUp: async ({ content }: { content: string }) => assert.fail(content),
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

test('stopping offers the whole queue back on the card, and the button restores it', async () => {
  const t = fixture(3);
  try {
    t.engine.current = song(9);
    const c = card(t.engine);
    await c.player.update(true, true);
    t.engine.stop();
    await c.player.update(true, true);
    const button = c.posts.at(-1)!.components[0].toJSON().components[0];
    assert.equal(button.label, 'Bring back 4 songs');
    assert.match(playerEmbed(c.bot as never).toJSON().description!, /can be brought back/);
    t.engine.startTrack = async (track) => {
      t.engine.adoptTrack(track);
    };
    await pressCard(t.bot, button.custom_id);
    assert.deepEqual(
      [t.engine.current, ...t.engine.queue].map((s) => (s as Track | null)?.title),
      ['Song 9', 'Song 1', 'Song 2', 'Song 3'],
    );
  } finally {
    t.close();
  }
});

/** A bot built the way Core builds it, without a Discord login. */
function wholeBot(t: ReturnType<typeof fixture>) {
  const bot = new DiscordBot(
    t.engine,
    t.bot.commands,
    t.engine.sink as never,
    { DISCORD_GUILD_ID: 'guild' },
    { isReady: () => false, user: { id: 'bot' } } as never,
    { close() {} } as never,
  );
  bot.connection = t.bot.connection;
  const lines: string[] = [];
  bot.playerMessage.tell = async (text) => void lines.push(text);
  return { bot, lines };
}
/** Runs a slash command from a listener in the bot's channel and returns the private reply. */
async function slash(bot: DiscordBot, commandName: string, sub = '', number?: number) {
  const replies: string[] = [],
    who = listener();
  const members = new Collection([
    ['listener', { user: { bot: false } }],
    ['friend', { user: { bot: false } }],
  ]);
  await bot.interaction({
    ...who,
    guild: {
      members: { fetch: async () => ({ voice: { channel: { id: 'voice', members } } }) },
    },
    commandName,
    isButton: () => false,
    deferReply: async () => {},
    deferred: true,
    options: { getSubcommand: () => sub, getInteger: () => number ?? null },
    editReply: async (text: string) => replies.push(text),
  } as never);
  return replies.join();
}

test('the channel hears about a requested song that was skipped, but not about radio picks', async () => {
  const t = fixture();
  try {
    const { bot, lines } = wholeBot(t);
    t.engine.emit('playbackFailure', song(1, { title: 'Broken *song*' }));
    t.engine.emit('playbackFailure', song(2, { radio: true }));
    t.engine.emit('playbackFailure', null);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /Skipped \*\*Broken \\\*song\\\*\*\*/);
    bot.disconnect = () => {};
    await bot.close();
    t.engine.emit('playbackFailure', song(3));
    assert.equal(lines.length, 1, 'a closed bot no longer listens');
  } finally {
    t.close();
  }
});

test('a vote to skip is visible to everyone who can add theirs', async () => {
  const t = fixture(1);
  try {
    t.engine.current = song(9);
    const { bot, lines } = wholeBot(t);
    assert.equal(await slash(bot, 'vote-skip', 'status'), '0/2 votes to skip.');
    assert.deepEqual(lines, []);
    assert.equal(await slash(bot, 'vote-skip', 'vote'), '1/2 votes to skip.');
    assert.match(lines[0], /1 of 2 votes/);
    await slash(bot, 'vote-skip', 'undo');
    assert.equal(lines.at(-1), '', 'the withdrawn vote is no longer shown');
    t.engine.changed();
    await slash(bot, 'vote-skip', 'vote');
    t.engine.current = song(8);
    t.engine.changed();
    assert.equal(lines.at(-1), '', 'the next song starts without old votes');
    assert.equal(lines.length, 4);
  } finally {
    t.close();
  }
});

test('skip and cleanup say what actually happened', async () => {
  const t = fixture(2);
  try {
    t.engine.current = song(9);
    t.engine.startTrack = async (track) => {
      t.engine.current = track;
    };
    const { bot } = wholeBot(t);
    assert.equal(await slash(bot, 'skip'), 'Skipped. Now playing **Song 1**.');
    assert.match(await slash(bot, 'skip', '', 5), /at most 2,/);
    t.engine.queue.push({ ...song(2), entryId: 'copy' });
    assert.equal(await slash(bot, 'cleanup', 'duplicates'), 'Removed 1 song from the queue.');
    assert.match(await slash(bot, 'cleanup', 'duplicates'), /Nothing to clean up/);
    t.engine.queue = [];
    assert.equal(await slash(bot, 'skip'), 'Skipped.');
  } finally {
    t.close();
  }
});

test('taking away one kind of line leaves the others alone', async () => {
  const t = fixture(1);
  try {
    const c = card(t.engine),
      shown = () => c.posts.at(-1)!.content;
    await c.player.update(true, true);
    await c.player.tell('Broken song', 'failure');
    await c.player.tell('', 'vote');
    assert.equal(shown(), 'Broken song');
    await c.player.tell('', 'failure');
    assert.equal(shown(), '');
    await c.player.tell('1 of 2 votes', 'vote');
    await c.player.confirmQueue(1, false);
    await c.player.tell('', 'vote');
    assert.match(shown(), /Added 1 track/);
  } finally {
    t.close();
  }
});

test('the voice test gives a stopped queue back untouched', async () => {
  const t = fixture(2);
  try {
    t.engine.stop();
    t.engine.connected = false;
    const channel = {
      type: ChannelType.GuildVoice,
      isVoiceBased: () => true,
      members: new Collection(),
      permissionsFor: () => ({ has: () => true }),
    };
    Object.assign(t.bot, {
      connection: null,
      talking: new Set(),
      join: async () => {},
      client: {
        guilds: {
          fetch: async () => ({
            members: { me: {} },
            channels: { fetch: async () => new Collection([['voice', channel]]) },
          }),
        },
      },
    });
    t.bot.commands.add = async () => {
      t.engine.enqueue([song(9)]);
      throw new Error('The test audio stopped.');
    };
    await assert.rejects(t.bot.diagnostic(), /test audio stopped/);
    assert.deepEqual(
      t.engine.cleared.map((s) => s.title),
      ['Song 1', 'Song 2'],
    );
  } finally {
    t.close();
  }
});
