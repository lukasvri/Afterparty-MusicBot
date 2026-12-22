import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DiscordBot } from '../src/discord.ts';
import { Commands } from '../src/commands.ts';
import { Store } from '../src/store.ts';
import { Engine } from '../src/engine.ts';
import { Places } from '../src/places.ts';
import { Providers } from '../src/providers.ts';
import { publicTrack, type Track } from '../src/types.ts';
import { deferred } from './deferred.ts';

function favoriteFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'afterparty-discord-favorites-'));
  const store = new Store(join(dir, 'core.sqlite'));
  store.favorite('other-listener', 'Evening', 'other-selection');
  store.favorite('listener', 'Evening', 'my-selection');
  store.favorite('other-listener', 'Other favorite', 'other-favorite');
  let voiceChecks = 0;
  const added: string[] = [];
  const replies: string[] = [];
  const bot = Object.assign(Object.create(DiscordBot.prototype), {
    guildId: 'synthetic-guild',
    engine: {
      store,
      places: new Places(store),
      current: null,
      queue: [],
      providers: {
        suggest: async () => {
          throw Error('Unexpected provider search');
        },
      },
    },
    autocompleteAt: new Map<string, number>(),
    autocompleteLatest: new Map<string, unknown>(),
    sameVoice: async () => {
      voiceChecks++;
    },
    commands: {
      add: async (query: string) => {
        added.push(query);
        return 1;
      },
    },
    playerMessage: { confirmQueue: async () => {} },
  }) as DiscordBot;
  const interaction = (subcommand: string, name = 'Evening') => ({
    guildId: bot.guildId,
    user: { id: 'listener' },
    commandName: 'favorites',
    deferred: true,
    deferReply: async () => {},
    isButton: () => false,
    options: {
      getSubcommand: () => subcommand,
      getString: (key: string) => (key === 'name' ? name : 'new-selection'),
      getBoolean: () => false,
    },
    editReply: async (reply: string) => {
      replies.push(reply);
    },
    deleteReply: async () => {},
  });
  return {
    bot,
    store,
    added,
    replies,
    interaction,
    voiceChecks: () => voiceChecks,
    close: () => {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('favorite playback and listing select the requesting listener within the guild', async () => {
  const t = favoriteFixture();
  try {
    await t.bot.interaction(t.interaction('use') as never);
    assert.deepEqual(t.added, ['my-selection']);
    assert.equal(t.voiceChecks(), 1);
    await t.bot.interaction(t.interaction('list') as never);
    assert.equal(t.replies.length, 1);
    const list = t.replies[0] as unknown as { embeds: { data: { description?: string } }[] };
    assert.equal(list.embeds[0].data.description, '` 1` Evening');
    await t.bot.interaction(t.interaction('use', 'Other favorite') as never);
    assert.deepEqual(t.added, ['my-selection']);
    assert.match(t.replies.at(-1)!, /Favorite not found/);
  } finally {
    t.close();
  }
});

test('favorite create and remove do not require active voice playback or affect another author', async () => {
  const t = favoriteFixture();
  try {
    t.bot.sameVoice = async () => {
      throw Error('No active voice session');
    };
    await t.bot.interaction(t.interaction('create', 'New favorite') as never);
    assert.equal(
      t.store.favorites('listener').find((f) => f.name === 'New favorite')?.query,
      'new-selection',
    );
    await t.bot.interaction(t.interaction('remove') as never);
    assert(!t.store.favorites('listener').some((f) => f.name === 'Evening'));
    assert.equal(
      t.store.favorites('other-listener').find((f) => f.name === 'Evening')?.query,
      'other-selection',
    );
  } finally {
    t.close();
  }
});

function autocompleteInteraction(commandName: string, name: string, value: string) {
  const replies: { name: string; value: string }[][] = [];
  const result = deferred<void>();
  const interaction = {
    guildId: 'synthetic-guild',
    user: { id: 'listener' },
    commandName,
    responded: false,
    isAutocomplete: () => true,
    options: { getFocused: (full?: boolean) => (full ? { name, value } : value) },
    respond: async (choices: { name: string; value: string }[]) => {
      interaction.responded = true;
      replies.push(choices);
      result.resolve();
    },
  };
  return { interaction, replies, responded: result.promise };
}

test('favorite autocomplete returns usable names for the author even with a short or empty query', async () => {
  const t = favoriteFixture();
  try {
    for (const query of ['', 'e', 'EVEN', 'missing']) {
      const call = autocompleteInteraction('favorites', 'name', query);
      t.bot.handleInteraction(call.interaction as never);
      await call.responded;
      assert.deepEqual(call.replies, [
        query === 'missing' ? [] : [{ name: 'Evening', value: 'Evening' }],
      ]);
    }
  } finally {
    t.close();
  }
});

test('favorite autocomplete caps saved choices at the Discord limit without provider calls', async () => {
  const t = favoriteFixture();
  try {
    for (let i = 0; i < 30; i++) t.store.favorite('listener', 'Saved ' + i, 'selection ' + i);
    const call = autocompleteInteraction('favorites', 'name', 'Saved');
    t.bot.handleInteraction(call.interaction as never);
    await call.responded;
    assert.equal(call.replies[0].length, 25);
    assert(call.replies[0].every((choice) => choice.value === choice.name));
  } finally {
    t.close();
  }
});

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

test('fast typing searches once a second and answers for the last text', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000 });
  const t = favoriteFixture();
  const searches: string[] = [];
  try {
    t.bot.engine.providers.suggest = async (query: string) => {
      searches.push(query);
      return [{ id: 'abcdefghijk', artist: 'Artist', title: query }] as never;
    };
    const type = (value: string) => {
      const call = autocompleteInteraction('play', 'query', value);
      t.bot.handleInteraction(call.interaction as never);
      return call;
    };
    const first = type('Exa');
    context.mock.timers.tick(400);
    await first.responded;
    context.mock.timers.tick(200);
    const passed = type('Examp');
    context.mock.timers.tick(200);
    const last = type('Example song');
    await settle();
    assert.deepEqual(last.replies, [], 'the last text waits for its turn instead of going empty');
    context.mock.timers.tick(600);
    await Promise.all([passed.responded, last.responded]);
    assert.deepEqual(searches, ['Exa', 'Example song']);
    assert.deepEqual(passed.replies, [[]]);
    // Half words in one go are not searched at all.
    context.mock.timers.tick(5000);
    const half = type('Lev');
    context.mock.timers.tick(300);
    const whole = type('Levels');
    context.mock.timers.tick(400);
    await Promise.all([half.responded, whole.responded]);
    assert.deepEqual(searches.slice(2), ['Levels']);
    assert.deepEqual(last.replies, [
      [{ name: 'Artist · Example song', value: 'https://www.youtube.com/watch?v=abcdefghijk' }],
    ]);
    assert.equal(t.bot.autocompleteLatest.size, 0);
  } finally {
    t.close();
  }
});

test('typed text finds own favorites and recent songs beside, or instead of, the search', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000 });
  const t = favoriteFixture();
  const link = (id: string) => 'https://www.youtube.com/watch?v=' + id;
  const track = (id: string, artist: string, title: string) =>
    ({ id, artist, title, duration: 200, image: '', source: 'youtube' }) as never;
  try {
    t.store.favorite('listener', 'Queen · Bohemian Rhapsody', 'https://youtu.be/favorite001');
    t.store.record('one', track('favorite001', 'Queen', 'Bohemian Rhapsody'), 1);
    t.store.record('two', track('recent00001', 'Queen', 'Bohemian Live'), 2);
    const own = [
      { name: '⭐ Queen · Bohemian Rhapsody', value: 'https://youtu.be/favorite001' },
      { name: 'Queen · Bohemian Live', value: link('recent00001') },
    ];
    const ask = async (value: string, pass = 400) => {
      const call = autocompleteInteraction('play', 'query', value);
      t.bot.handleInteraction(call.interaction as never);
      await settle();
      context.mock.timers.tick(400);
      await settle();
      context.mock.timers.tick(pass - 400);
      await call.responded;
      context.mock.timers.tick(5000);
      return call.replies[0];
    };
    t.bot.engine.providers.suggest = async () =>
      [track('favorite001', 'Queen', 'Bohemian'), track('found000001', 'Queen', 'New')] as never;
    assert.deepEqual(await ask('bohemian queen'), [
      ...own,
      { name: 'Queen · New', value: link('found000001') },
    ]);
    t.bot.engine.providers.suggest = async () => {
      throw Error('Provider unavailable');
    };
    assert.deepEqual(await ask('bohemian queen'), own);
    t.bot.engine.providers.suggest = () => new Promise(() => {});
    assert.deepEqual(await ask('bohemian queen', 2400), own, 'in time for the three seconds');
    t.bot.engine.providers.suggest = async () => {
      throw Error('Unexpected provider search');
    };
    assert.deepEqual(await ask(link('found000001')), [], 'a pasted link is already an answer');
  } finally {
    t.close();
  }
});

test('a long set that was left is the first suggestion, with a link to where it stopped', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000 });
  const t = favoriteFixture();
  const ask = async (value: string) => {
    const call = autocompleteInteraction('play', 'query', value);
    t.bot.handleInteraction(call.interaction as never);
    context.mock.timers.tick(400);
    await call.responded;
    context.mock.timers.tick(5000);
    return call.replies[0] as { name: string; value: string }[];
  };
  try {
    const set = {
      id: 'longset0001',
      artist: 'Aster',
      title: 'Night Garden',
      duration: 3600,
      image: '',
      source: 'youtube',
    } as never;
    t.store.favorite('listener', 'Another song', 'https://youtu.be/favorite001');
    t.store.record('one', set, 1);
    t.bot.engine.places.leave(set, 2050);
    const link = 'https://www.youtube.com/watch?v=longset0001';
    assert.deepEqual((await ask(''))[0], {
      name: '▶ Continue at 34:10 · Aster · Night Garden',
      value: link + '&t=2050s',
    });
    t.bot.engine.providers.suggest = async () => [];
    assert.deepEqual(
      (await ask('night garden')).map((choice) => choice.value),
      [link + '&t=2050s', link],
      'and it can still be played from the beginning',
    );
    assert.deepEqual(await ask('something else'), []);
    // Long after it left the history, the search still offers the beginning.
    t.bot.engine.store.history = () => [];
    t.bot.engine.providers.suggest = async () => [set] as never;
    assert.deepEqual(
      (await ask('night garden')).map((choice) => choice.value),
      [link + '&t=2050s', link],
    );
    assert.equal((await ask('continue'))[0].value, link + '&t=2050s');
    const first = async () => (await ask(''))[0].value;
    Object.assign(t.bot.engine, { queue: [set] });
    assert.equal(await first(), link + '&t=2050s', 'waiting while nothing plays');
    Object.assign(t.bot.engine, { current: { id: 'another0001' } });
    assert.equal(await first(), 'https://youtu.be/favorite001', 'not while it waits its turn');
    Object.assign(t.bot.engine, { current: set, queue: [] });
    assert.equal(await first(), 'https://youtu.be/favorite001', 'not while it plays');
  } finally {
    t.close();
  }
});

test('full festival sets are suggested without a search, first when somebody asks for one', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000 });
  const t = favoriteFixture();
  const ask = async (value: string) => {
    const call = autocompleteInteraction('play', 'query', value);
    t.bot.handleInteraction(call.interaction as never);
    context.mock.timers.tick(400);
    await call.responded;
    context.mock.timers.tick(5000);
    return call.replies[0] as { name: string; value: string }[];
  };
  const isSet = (choice: { name: string }) => choice.name.endsWith(' · full set');
  try {
    const known = suggestSets('hardwell ultra').sets[0];
    t.bot.engine.providers.suggest = async () =>
      [
        { id: 'abcdefghijk', artist: 'Hardwell', title: 'Spaceman' },
        { id: known.id, artist: 'Hardwell', title: 'Live at Ultra' },
      ] as never;
    const asked = await ask('hardwell ultra');
    assert.equal(asked[0].name, known.name);
    assert.equal(asked.at(-1)!.name, 'Hardwell · Spaceman');
    assert.equal(new Set(asked.map((choice) => choice.value)).size, asked.length);
    const artist = await ask('hardwell');
    assert.deepEqual(
      artist.slice(0, 2).map(isSet),
      [false, false],
      'a name alone gives songs first',
    );
    assert(artist.slice(2).length > 0 && artist.slice(2).every(isSet));
    t.bot.engine.providers.suggest = async () => {
      throw Error('Provider unavailable');
    };
    assert((await ask('hardwell ultra')).every(isSet), 'sets remain when YouTube does not answer');
    assert.deepEqual(await ask('hardwell spaceman'), []);
  } finally {
    t.close();
  }
});

test('music autocomplete remains bounded and recovers provider failures', async (context) => {
  const t = favoriteFixture();
  let now = 10_000,
    searches = 0;
  context.mock.method(Date, 'now', () => now);
  try {
    t.bot.engine.providers.suggest = async () => {
      searches++;
      if (searches > 1) throw Error('Provider unavailable');
      return [{ id: 'abcdefghijk', artist: 'Artist', title: 'Example song' }] as never;
    };
    const first = autocompleteInteraction('play', 'query', 'Qwerty');
    t.bot.handleInteraction(first.interaction as never);
    await first.responded;
    assert.deepEqual(first.replies[0], [
      { name: 'Artist · Example song', value: 'https://www.youtube.com/watch?v=abcdefghijk' },
    ]);
    now += 1000;
    const failed = autocompleteInteraction('play-next', 'query', 'Another');
    t.bot.handleInteraction(failed.interaction as never);
    await failed.responded;
    assert.deepEqual(failed.replies[0], []);
    assert.equal(searches, 2);
  } finally {
    t.close();
  }
});

test('invalid sleep replacement leaves the previous deadline and timer operational', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  let stopped = 0;
  const store = new Store(':memory:');
  const commands = new Commands({
    store,
    stop: () => {
      stopped++;
    },
  } as never);
  try {
    await commands.execute({ action: 'sleep-timer', minutes: 1 });
    assert.equal(commands.sleepUntil, 61_000);
    await assert.rejects(commands.execute({ action: 'sleep-timer', minutes: 0 }), /1 to 1440/);
    assert.equal(commands.sleepUntil, 61_000);
    context.mock.timers.tick(60_000);
    assert.equal(stopped, 1);
    assert.equal(commands.sleepUntil, null);
    assert.equal(commands.sleep, null);
  } finally {
    commands.close();
    store.close();
  }
});

test('the stop timer survives a restart and stops nothing after the music was ended', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  const store = new Store(':memory:');
  let stopped = 0;
  const start = () => {
    const commands = new Commands({ store, stop: () => stopped++ } as never);
    commands.restoreSleep();
    return commands;
  };
  const running: Commands[] = [];
  const restart = () => {
    running.at(-1)?.close();
    running.push(start());
    return running.at(-1)!;
  };
  try {
    await restart().execute({ action: 'sleep-timer', minutes: 10 });
    context.mock.timers.tick(4 * 60_000);
    assert.equal(restart().sleepUntil, 601_000, 'the same moment, not ten new minutes');
    context.mock.timers.tick(6 * 60_000 - 1);
    assert.equal(stopped, 0);
    context.mock.timers.tick(1);
    assert.equal(stopped, 1);
    assert.equal(restart().sleepUntil, null, 'a used timer is gone');
    assert.equal(stopped, 1);

    // The moment passed while the bot was down, so the saved music must not start again.
    await running.at(-1)!.execute({ action: 'sleep-timer', minutes: 1 });
    running.at(-1)!.close();
    context.mock.timers.tick(120_000);
    assert.equal(stopped, 1);
    assert.equal(restart().sleepUntil, null);
    assert.equal(stopped, 2);

    for (const action of ['stop', 'disconnect', 'cancel-sleep-timer']) {
      const commands = running.at(-1)!;
      await commands.execute({ action: 'sleep-timer', minutes: 5 });
      await commands.execute({ action });
      const before: number = stopped;
      assert.equal(commands.sleepUntil, null, action);
      context.mock.timers.tick(600_000);
      restart();
      assert.equal(stopped, before, action);
    }
  } finally {
    running.at(-1)?.close();
    store.close();
  }
});

test('duplicate cleanup keeps a queued concert separate from the same private Discord song', async () => {
  const current = { id: 'abcdefghijk', entryId: 'current-private', concert: false };
  const concert = { ...current, entryId: 'queued-concert', concert: true };
  const next = { id: 'bcdefghijkl', entryId: 'next-private', concert: false };
  let invalidations = 0,
    persisted = 0,
    changes = 0;
  const engine = {
    current,
    queue: [
      { ...current, entryId: 'duplicate-private' },
      concert,
      { ...concert, entryId: 'duplicate-concert' },
      next,
    ],
    mixer: {
      invalidateNext: () => {
        invalidations++;
      },
    },
    persist: () => {
      persisted++;
    },
    changed: () => {
      changes++;
    },
  };
  const commands = new Commands(engine as never);
  await commands.execute({ action: 'cleanup-duplicates' }, 'discord', 'listener');
  assert.deepEqual(engine.queue, [concert, next]);
  assert.equal(engine.current, current);
  assert.equal(invalidations, 1);
  assert.equal(persisted, 1);
  assert.equal(changes, 1);
});

function replayFixture() {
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
  // Exercise actual queue/history/anchor handling without launching audio.
  engine.startTrack = async (track) => {
    engine.adoptTrack(track);
  };
  const commands = new Commands(engine);
  const song = (id: string, title: string, concert = false): Track => ({
    id,
    entryId: id,
    title,
    artist: 'Aster - Topic',
    source: 'youtube',
    duration: 210,
    image: '',
    live: false,
    embeddable: true,
    concert,
    radio: true,
    radioRelatedTo: 'original001',
    requestedBy: 'private-listener',
  });
  return {
    store,
    engine,
    commands,
    song,
    close: () => {
      commands.close();
      engine.close();
      store.close();
    },
  };
}

test('unskip preserves explicitly replayed radio tracks and their private or concert intent', async () => {
  for (const concert of [false, true]) {
    const t = replayFixture();
    try {
      const previous = t.song('previous001', 'Previous song', concert);
      const current = t.song('current0001', 'Displaced song', concert);
      t.engine.current = current;
      t.engine.historyEntries = [previous, current];
      t.store.record('played-previous', publicTrack(previous)!);
      t.store.record('played-current', publicTrack(current)!);
      await t.commands.execute({ action: 'unskip' }, 'discord', 'listener');
      assert.equal(t.engine.current?.id, previous.id);
      assert.notEqual(t.engine.current?.entryId, previous.entryId);
      assert.equal(t.engine.current?.radio, false);
      assert.equal(t.engine.radioSeed?.id, previous.id);
      const queued = t.engine.queue[0];
      assert.notEqual(queued.entryId, current.entryId);
      assert.equal(queued.radioRelatedTo, undefined);
      await t.engine.startNext();
      assert.equal(
        t.engine.current?.id,
        current.id,
        'The displaced song must survive history filtering',
      );
      assert.equal(t.engine.current?.concert, concert);
      assert.equal(t.engine.radioSeed?.id, current.id);
      assert.equal(t.engine.websiteSnapshot().current?.id, concert ? current.id : undefined);
      assert(!JSON.stringify(t.engine.snapshot()).includes('private-listener'));
    } finally {
      t.close();
    }
  }
});

test('going back again reaches earlier songs instead of returning to the one just left', async () => {
  const t = replayFixture();
  try {
    const [first, second, third] = ['A', 'B', 'C'].map((name) =>
      t.song('song000000' + name, 'Song ' + name),
    );
    const back = () => t.commands.execute({ action: 'unskip' }, 'discord', 'listener');
    // Repeating a song plays the same recording under a new entry.
    const repeated = { ...third, entryId: 'repeated' };
    t.engine.current = repeated;
    t.engine.historyEntries = [first, second, third, repeated];
    const heard = () => t.engine.historyEntries.push(t.engine.current!);
    await back();
    assert.equal(t.engine.current?.id, second.id);
    heard();
    await back();
    assert.equal(t.engine.current?.id, first.id);
    // Not audible yet, so it is not in the history when the next press comes.
    await assert.rejects(back(), /no previous song/);
    assert.equal(t.engine.current?.id, first.id);
    assert.deepEqual(
      t.engine.queue.map((song) => song.id),
      [second.id, third.id],
      'the way forward is still there',
    );
  } finally {
    t.close();
  }
});

test('an unexpected command failure is logged without its private text', async (context) => {
  const t = favoriteFixture();
  const warn = context.mock.method(console, 'warn', () => {});
  try {
    t.bot.sameVoice = async () => {
      throw Object.assign(Error('secret words'), { code: 50013 });
    };
    await t.bot.interaction(t.interaction('use') as never);
    assert.match(t.replies.at(-1)!, /could not be completed/);
    const line = warn.mock.calls.map((call) => call.arguments.join(' ')).join();
    assert.match(line, /favorites.*Error.*50013/);
    assert.doesNotMatch(line, /secret|listener|Evening/);
    await t.bot.interaction(t.interaction('use', 'Missing') as never);
    assert.equal(warn.mock.callCount(), 1, 'an expected refusal is not an error');
  } finally {
    t.close();
  }
});

test('saved queue restoration replays chosen recordings without changing the saved copy or publication intent', async () => {
  for (const action of ['snapshot-restore', 'snapshot-load']) {
    const t = replayFixture();
    try {
      t.engine.current = { ...t.song('original001', 'Opening'), radio: false };
      const privateSong = t.song('private0001', 'Private song');
      const concert = t.song('concert0001', 'Shared concert', true);
      const existing = { ...t.song('existing001', 'Existing request'), radio: false };
      t.engine.queue = [existing];
      const saved = {
        id: 'saved',
        name: 'Saved queue',
        createdAt: '2026-10-17T00:00:00Z',
        tracks: [privateSong, concert],
      };
      t.store.set('snapshots', [saved]);
      t.store.record('played-private', publicTrack(privateSong)!);
      t.store.record('played-concert', publicTrack(concert)!);
      const replace = action === 'snapshot-restore';
      await t.commands.execute({ action, id: 'saved', replace }, 'admin');
      assert.deepEqual(
        t.engine.queue.map((track) => track.id),
        [...(replace ? [] : [existing.id]), privateSong.id, concert.id],
      );
      if (!replace) await t.engine.startNext();
      for (const selected of [privateSong, concert]) {
        await t.engine.startNext();
        assert.equal(t.engine.current?.id, selected.id);
        assert.notEqual(t.engine.current?.entryId, selected.entryId);
        assert.equal(t.engine.current?.radio, false);
        assert.equal(t.engine.current?.radioRelatedTo, undefined);
        assert.equal(t.engine.radioSeed?.id, selected.id);
        assert.equal(
          t.engine.websiteSnapshot().current?.id,
          selected.concert ? selected.id : undefined,
        );
      }
      assert.deepEqual(t.store.get('snapshots', []), [saved]);
    } finally {
      t.close();
    }
  }
});
import { suggestSets } from '../src/festival-sets.ts';
