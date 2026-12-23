import { test } from 'node:test';
import assert from 'node:assert/strict';
import { playerEmbed } from '../src/player-message.ts';
import type { Track } from '../src/types.ts';
import { statusLine } from '../src/voice-status.ts';
import { song, PEOPLE, setup, until, website } from './voice-quiz-fixture.ts';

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

test('the line under the voice channel names no song of the game, right or wrong', async (t) => {
  const g = setup(t),
    lines = new Set<string | null>(),
    look = () => lines.add(statusLine(g.engine));
  await g.engine.startTrack(song(1), 0);
  g.engine.on('state', look);
  const watch = setInterval(look, 1);
  t.after(() => clearInterval(watch));
  await g.command('start', { rounds: 3 });
  const named: string[] = [];
  for (let round = 1; round <= 2; round++) {
    await g.question(round);
    named.push(
      ...g
        .card()
        .buttons.slice(0, 4)
        .flatMap((b) => b.label.split(' · ')),
    );
    for (const who of PEOPLE) await g.press(who, g.right().custom_id);
  }
  await g.question(3);
  await g.command('stop');
  await until(() => g.engine.current?.id === song(1).id);
  look();
  assert.equal(named.length, 16);
  // Between the music and the game there is a moment with neither.
  lines.delete(null);
  assert.deepEqual([...lines].sort(), ['🎵 Artist 1 · Song 1', '🎵 Guess the Song']);
  for (const line of lines) for (const name of named) assert(!line!.includes(name), name);
});

test('a game goes on while the disk is full', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const g = setup(t);
  g.store.db.exec('PRAGMA query_only=ON');
  await g.command('start', { rounds: 3 });
  await g.question(1);
  for (const who of PEOPLE) await g.press(who, g.right().custom_id);
  await g.question(2);
  await g.command('stop');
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

const ANN = '200000000000000001',
  BOB = '200000000000000002';

test('a whole game can be played on the website, with the sound in the voice channel', async (t) => {
  const g = setup(t, [ANN, BOB]),
    site = await website(t, g);
  let state = await site.send(ANN, 'read');
  assert.deepEqual(state.place, { server: 'Party server', channel: 'Lounge' });
  assert.equal(state.game, null);
  state = await site.send(ANN, 'start', { pack: 'hits', rounds: 3 });
  assert.equal(state.game?.phase, 'loading');
  for (let round = 1; round <= 3; round++) {
    await g.question(round);
    state = await site.send(ANN, 'read');
    const game = state.game!;
    assert.equal(game.phase, 'question');
    assert.equal(game.choices.length, 4);
    // Nothing in the whole reply points at the right one.
    assert.equal(game.right, null);
    assert.equal(game.song, null);
    assert.doesNotMatch(JSON.stringify(state), /song0001|youtube\.com/);
    const right = game.choices.findIndex((c) => c.startsWith(g.bot.quiz.playing! + ' · '));
    const answered = await site.send(ANN, 'answer', { game: game.id, round, choice: right });
    assert.deepEqual(answered.game!.mine, { choice: right, points: null });
    assert.deepEqual(answered.game!.answered, [ANN]);
    assert.equal((await site.send(BOB, 'read')).game!.mine, null);
    const again = await site.send(ANN, 'answer', { game: game.id, round, choice: right });
    assert.equal(again.status, 400);
    assert.match(again.error!, /already answered/);
    // The other one plays the same round with the buttons in Discord.
    await g.press(BOB, g.wrong().custom_id);
  }
  await until(() => !g.bot.quiz.running);
  state = await site.send(BOB, 'read');
  assert.equal(state.game!.end, 'finished');
  assert.deepEqual(
    state.game!.players.map(({ name, right, me }) => ({ name, right, me })),
    [
      { name: ANN, right: 3, me: false },
      { name: BOB, right: 0, me: true },
    ],
  );
  assert(state.game!.players[0].points > 2000);
});

test('the website shows the answer and the points when the round is over', async (t) => {
  const g = setup(t, [ANN], { answerMs: 60000, revealMs: 60000 }),
    site = await website(t, g);
  await site.send(ANN, 'start', { pack: 'edm', rounds: 3 });
  await g.question(1);
  const { game } = await site.send(ANN, 'read'),
    title = g.bot.quiz.playing!,
    right = game!.choices.findIndex((c) => c.startsWith(title + ' · '));
  await site.send(ANN, 'answer', { game: game!.id, round: 1, choice: right });
  await until(() => g.card().buttons[0].disabled === true);
  const told = (await site.send(ANN, 'read')).game!;
  assert.equal(told.phase, 'answer');
  assert.equal(told.right, right);
  assert.equal(told.song!.name, game!.choices[right]);
  assert.match(told.song!.url, /^https:/);
  assert(told.mine!.points! > 900);
  const ended = await site.send(ANN, 'stop', { game: game!.id });
  assert.equal(ended.game!.phase, 'over');
  assert.equal(ended.game!.end, 'stopped');
});

test('a waiting page hears about a change at once', async (t) => {
  const g = setup(t, [ANN, BOB]),
    site = await website(t, g);
  // No channel to write in: the game works without a card in Discord.
  g.bot.musicChannelId = '';
  const { version } = await site.send(BOB, 'read'),
    began = performance.now(),
    waiting = site.send(BOB, 'read', { version });
  await new Promise((resolve) => setTimeout(resolve, 150));
  await site.send(ANN, 'start', { pack: 'mix', rounds: 3 });
  const news = await waiting;
  assert.notEqual(news.version, version);
  assert.equal(news.game?.phase, 'loading');
  assert(performance.now() - began < 3000);
  assert.equal(g.cards.length, 0);
});

test('only people in the bot voice channel see and play the game', async (t) => {
  const g = setup(t, [ANN, BOB]),
    site = await website(t, g);
  assert.equal((await site.raw({ action: 'read' }, false)).status, 403);
  assert.equal((await site.raw({ action: 'read', tokenCipher: 'forged' })).status, 401);
  const started = await site.send(ANN, 'start', { pack: 'hits', rounds: 3 });
  await g.question(1);
  g.seats.delete(BOB);
  const away = await site.send(BOB, 'read');
  assert.equal(away.place, null);
  assert.equal(away.game, null);
  const refused = await site.send(BOB, 'answer', { game: started.game!.id, round: 1, choice: 0 });
  assert.equal(refused.status, 409);
  g.seats.set(BOB, { channel: { id: 'other', name: 'Other', isTextBased: () => false } });
  const other = await site.send(BOB, 'read');
  assert.equal(other.elsewhere, true);
  assert.equal(other.game, null);
  for (const [action, fields] of [
    ['answer', { game: started.game!.id, round: 1, choice: 0 }],
    ['stop', { game: started.game!.id }],
    ['start', { pack: 'hits', rounds: 3 }],
    ['steal', {}],
  ] as const)
    assert((await site.send(BOB, action, fields)).status >= 400, action);
  assert.equal(g.bot.quiz.running, true);
  assert.equal(g.bot.quiz.view(ANN)!.answered.length, 0);
});

test('stopping the bot does not wait for pages that are listening', async (t) => {
  const g = setup(t, [ANN]),
    site = await website(t, g),
    { version } = await site.send(ANN, 'read'),
    held = site.send(ANN, 'read', { version });
  await new Promise((resolve) => setTimeout(resolve, 100));
  const began = performance.now();
  await Promise.all([site.close(), held]);
  assert(performance.now() - began < 2000);
});

test('final scores stay with the people of that voice channel, and not for ever', async (t) => {
  const g = setup(t, [ANN, BOB]),
    site = await website(t, g),
    { game } = await site.send(ANN, 'start', { pack: 'hits', rounds: 3 });
  await site.send(ANN, 'stop', { game: game!.id });
  assert.equal((await site.send(BOB, 'read')).game!.phase, 'over');
  // The bot has left. Somebody joins another channel on the server.
  (g.bot as { connection: unknown }).connection = null;
  g.seats.set(BOB, { channel: { id: 'other', name: 'Other', isTextBased: () => false } });
  const other = await site.send(BOB, 'read');
  assert.equal(other.elsewhere, false);
  assert.equal(other.game, null);
  assert.equal((await site.send(ANN, 'read')).game!.phase, 'over');
  const later = performance.now() + 660000;
  t.mock.method(performance, 'now', () => later);
  assert.equal(g.bot.quiz.view(ANN), null);
});

test('many answers wake a waiting page once, and do not fill up the card in Discord', async (t) => {
  const people = Array.from({ length: 12 }, (_, i) => '2000000000000000' + (10 + i)),
    g = setup(t, people, { answerMs: 60000, revealMs: 60000 }),
    site = await website(t, g);
  g.discord.editMs = 150;
  await site.send(people[0], 'start', { pack: 'hits', rounds: 3 });
  await until(() => g.bot.quiz.view(people[0])?.phase === 'question');
  const { version, game } = await site.send(people[11], 'read');
  let woken = 0;
  const waiting = site.send(people[11], 'read', { version }).then((state) => (woken++, state));
  const before = g.cards.length;
  for (const person of people.slice(0, 10))
    await site.send(person, 'answer', { game: game!.id, round: 1, choice: 0 });
  assert.equal(woken, 0);
  assert.equal((await waiting).game!.answered.length, 10);
  assert(g.cards.length - before <= 6, `${g.cards.length - before} edits for ten answers`);
  // The end of the round is not held back.
  const began = performance.now();
  for (const person of people.slice(10))
    await site.send(person, 'answer', { game: game!.id, round: 1, choice: 0 });
  await until(() => g.card().buttons[0].disabled === true);
  assert(performance.now() - began < 900);
});

test('a new game from the website leaves the old card with its final scores', async (t) => {
  const g = setup(t, [ANN]),
    site = await website(t, g);
  g.discord.editMs = 200;
  const { game } = await site.send(ANN, 'start', { pack: 'hits', rounds: 3 });
  await until(() => g.bot.quiz.view(ANN)?.phase === 'question');
  await site.send(ANN, 'stop', { game: game!.id });
  const next = await site.send(ANN, 'start', { pack: 'hits', rounds: 3 });
  assert.equal(next.status, 200);
  await until(() =>
    g.cards.some((c) => c.embeds[0].toJSON().title === 'Final scores' && !c.components.length),
  );
});

test('a waiting page notices when somebody joins the voice channel', async (t) => {
  const g = setup(t, [ANN, BOB]),
    site = await website(t, g),
    seat = g.seats.get(BOB)!;
  g.seats.delete(BOB);
  const { version } = await site.send(BOB, 'read'),
    began = performance.now(),
    waiting = site.send(BOB, 'read', { version });
  setTimeout(() => g.seats.set(BOB, seat), 200);
  assert.equal((await waiting).place!.channel, 'Lounge');
  assert(performance.now() - began < 2000);
});
