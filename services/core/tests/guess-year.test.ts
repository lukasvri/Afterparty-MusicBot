import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { GuessGame, type GuessAccess } from '../src/guess-game.ts';
import type { YearSong } from '../src/guess-catalog.ts';
import { YearSongs } from '../src/guess-year.ts';
import { NoMatchError, UserError, type Track } from '../src/types.ts';
import { SONG_PACKS } from '../src/voice-quiz.ts';
import { ROOM, yearGame, type YearAnswer } from './year-game-fixture.ts';

const video = (title: string, changes: Partial<Track> = {}): Track => ({
  id: 'abcdefghijk',
  entryId: 'entry',
  title,
  artist: 'Channel',
  image: '',
  duration: 200,
  live: false,
  embeddable: true,
  ...changes,
});
const access = (actor: string, host = false): GuessAccess => ({
  scope: 'room',
  scopeId: 'ROOM0001',
  host,
  actor,
});
function game(songs: YearSong[]) {
  let time = Date.UTC(2026, 11, 22),
    sequence = 0;
  const count = songs.length;
  const id = () => `00000000-0000-4000-8000-${String(++sequence).padStart(12, '0')}`;
  const model = new GuessGame({
    years: {
      categories: () => [{ id: 'year-mix', name: 'Mix', available: true, count, asks: 'year' }],
      take: (_id, wanted) => songs.splice(0, wanted),
    },
    recordings: () => false,
    now: () => time,
    id,
  });
  const act = (actor: string, action: string, fields: Record<string, unknown> = {}) => {
    const caller = access(actor, actor === 'host');
    if (action === 'read') return model.apply(caller, { action });
    if (action === 'join') return model.apply(caller, { action, eventId: id(), nickname: actor });
    const { game } = model.apply(caller, { action: 'read' });
    return model.apply(caller, {
      action,
      sessionId: game.sessionId,
      roundId: game.round?.roundId ?? null,
      revision: game.revision,
      eventId: id(),
      ...fields,
    });
  };
  return { act, model, id, wait: (ms: number) => (time += ms) };
}
const songs = (...years: number[]) =>
  years.map((year, n) => ({
    title: `Song ${n}`,
    artist: `Artist ${n}`,
    year,
    video: { id: 'abcdefghijk', start: 50 },
  }));
const five = { durationSeconds: 45, roundCount: 2, maxPoints: 1000, minPoints: 0, hints: false };

test('a year round keeps answers and points to itself until everybody has answered', () => {
  const { act, wait } = game(songs(1999, 2010));
  const lobby = act('host', 'join').game;
  assert.equal(lobby.settings.answerMode, 'year');
  assert.deepEqual(
    lobby.categories.map((category) => category.id),
    ['year-mix'],
    'Empty recording collections stay out of the way',
  );
  act('guest', 'join');
  act('host', 'configure', {
    categoryId: 'year-mix',
    settings: { ...five, answerMode: 'year' },
  });
  const started = act('host', 'start').game;
  assert.deepEqual(started.round?.video, { id: 'abcdefghijk', start: 50 });
  assert.deepEqual(started.round?.song, { title: 'Song 0', artist: 'Artist 0' });
  assert(!JSON.stringify(started).includes('1999'), 'The year is not on any page yet');
  wait(2000);
  const first = act('guest', 'guess', { text: '1997' });
  assert.equal(first.game.phase, 'round');
  assert.equal(first.self.year, 1997);
  assert.equal(first.self.result, null, 'A player does not learn how close it was');
  const seen = act('host', 'read').game;
  assert.equal(seen.answeredCount, 1);
  assert(!JSON.stringify(seen).includes('1997'), 'Nobody can copy the answer of another player');
  assert(seen.scoreboard.every((player) => player.total === 0));
  assert.throws(() => act('guest', 'guess', { text: '1999' }), /not accepting/);

  const over = act('host', 'guess', { text: '1999' });
  assert.equal(over.game.phase, 'reveal', 'The last answer ends the round');
  assert.equal(over.game.round?.answer?.year, 1999);
  assert.deepEqual(
    over.game.scoreboard.map(({ nickname, total, year, awarded }) => [
      nickname,
      total,
      year,
      awarded,
    ]),
    [
      ['host', 1000, 1999, 1000],
      ['guest', 800, 1997, 800],
    ],
  );
  assert.deepEqual(act('guest', 'read').self.result, { correct: false, awarded: 800 });
  assert.equal(act('host', 'read').game.scoreboard[0].total, 1000, 'Points count once');
});

test('nobody waits for a closed page, and the time still ends a round', () => {
  const { act, wait } = game(songs(1999, 2010));
  act('host', 'join');
  act('guest', 'join');
  act('host', 'configure', { categoryId: 'year-mix', settings: { ...five, answerMode: 'year' } });
  act('host', 'start');
  wait(2000);
  assert.equal(act('host', 'guess', { text: '2020' }).game.phase, 'round');
  wait(13_000);
  const gone = act('host', 'read').game;
  assert.equal(gone.phase, 'reveal');
  assert.equal(gone.scoreboard.find((player) => player.nickname === 'host')?.awarded, 0);
  act('host', 'next');
  wait(2000);
  act('guest', 'read');
  act('guest', 'guess', { text: '2010' });
  wait(46_000);
  const late = act('host', 'read').game;
  assert.equal(late.phase, 'reveal');
  assert.equal(late.scoreboard[0].nickname, 'guest', 'The locked year still counts');
  assert.equal(act('host', 'next').game.phase, 'results');
});

test('a friend who joins just before the host presses start does not undo it', () => {
  const { model, id } = game(songs(1999, 2010)),
    host = access('host', true),
    join = (actor: string) =>
      model.apply(access(actor), { action: 'join', eventId: id(), nickname: actor }),
    press = (seen: ReturnType<typeof join>['game'], action: string, fields = {}) =>
      model.apply(host, {
        action,
        sessionId: seen.sessionId,
        roundId: seen.round?.roundId ?? null,
        revision: seen.revision,
        eventId: id(),
        ...fields,
      }).game;
  const empty = model.apply(host, { action: 'join', eventId: id(), nickname: 'host' }).game;
  join('guest');
  const settings = { ...five, answerMode: 'year' },
    chosen = press(empty, 'configure', { categoryId: 'year-mix', settings });
  assert.throws(() => press(empty, 'start'), /The game changed/, 'Not with older settings');
  join('late');
  const round = press(chosen, 'start');
  assert.equal(round.phase, 'round');
  assert.throws(() => press(chosen, 'start'), /The game changed/, 'Only once');
});

test('a screen that only plays the songs does not hold up the game for long', () => {
  const { act, wait } = game(songs(1999, 2010, 2011));
  act('host', 'join');
  act('screen', 'join');
  act('host', 'configure', {
    categoryId: 'year-mix',
    settings: { ...five, roundCount: 3, answerMode: 'year' },
  });
  act('host', 'start');
  for (const phase of ['round', 'round', 'reveal']) {
    wait(2000);
    act('screen', 'read');
    assert.equal(act('host', 'guess', { text: '2000' }).game.phase, phase);
    if (phase === 'round') act('host', 'reveal');
    act('host', 'next');
  }
});

test('the host can end a round although somebody just answered', () => {
  const { act, model, id, wait } = game(songs(1999, 2010));
  act('host', 'join');
  act('guest', 'join');
  act('host', 'configure', { categoryId: 'year-mix', settings: { ...five, answerMode: 'year' } });
  const seen = act('host', 'start').game,
    press = (action: string) =>
      model.apply(access('host', true), {
        action,
        sessionId: seen.sessionId,
        roundId: seen.round!.roundId,
        revision: seen.revision,
        eventId: id(),
      }).game.phase;
  wait(2000);
  act('guest', 'guess', { text: '2000' });
  assert.equal(press('reveal'), 'reveal');
  assert.throws(() => press('next'), /The game changed/, 'Not with the state from before');
});

test('an answer is a year, and only the year collections ask for one', () => {
  const { act, wait } = game(songs(1999, 2010));
  act('host', 'join');
  assert.throws(
    () =>
      act('host', 'configure', {
        categoryId: 'year-mix',
        settings: { ...five, answerMode: 'title' },
      }),
    UserError,
  );
  act('host', 'configure', { categoryId: 'year-mix', settings: { ...five, answerMode: 'year' } });
  act('host', 'start');
  wait(2000);
  for (const text of ['Song 0', '99', '1899', '2027', '19990'])
    assert.throws(() => act('host', 'guess', { text }), /Answer with a year/, text);
  assert.equal(act('host', 'guess', { text: '1999' }).game.phase, 'reveal');
});

test('songs are found ahead, a few at a time, and only with a video the page may play', async () => {
  let busy = 0,
    most = 0,
    asked = 0;
  const years = new YearSongs(async (song) => {
    asked++;
    most = Math.max(most, ++busy);
    await new Promise((resolve) => setImmediate(resolve));
    busy--;
    if (asked % 5 === 0) throw new NoMatchError('No upload.');
    if (asked % 5 === 1) return video(`${song.title} (Live 1985)`);
    if (asked % 5 === 2) return video(song.title, { embeddable: false });
    return video(song.title);
  });
  assert.throws(() => years.take('year-edm', 1), /Still finding/);
  await Promise.all([years.prepare('year-edm', 6), years.prepare('year-edm', 6)]);
  assert(most <= 3, `${most} lookups at once`);
  const first = years.take('year-edm', 5),
    names = new Set(first.map((song) => song.title));
  assert.equal(names.size, 5);
  assert(first.every((song) => song.year > 1950 && song.video.start > 0));
  await years.prepare('year-edm', 5);
  assert(
    years.take('year-edm', 5).every((song) => !names.has(song.title)),
    'The next game gets other songs',
  );
});

test('a source that is down is left alone, and rooms share what is found', async () => {
  let time = 0,
    asked = 0,
    down = true;
  const years = new YearSongs(
    async (song) => {
      asked++;
      if (down) throw new Error('Unreachable.');
      return video(song.title);
    },
    () => time,
  );
  await years.prepare('year-hits', 10);
  await years.prepare('year-hits', 10);
  assert.equal(asked, 3);
  down = false;
  time += 61_000;
  await years.prepare('year-hits', 10);
  assert.equal(years.take('year-hits', 10).length, 10);
  const played = new Set<string>();
  for (let n = 0; n < 100; n++) {
    await years.prepare('year-mix', 20);
    for (const song of years.take('year-mix', 20)) played.add(`${song.title} ${song.artist}`);
  }
  const { count } = years.categories()[0];
  assert(![...played].some((song) => song.startsWith('Infinity 2008')), 'Its title is the answer');
  assert.equal(played.size, count - 1, 'Every other song gets its turn');
  assert(asked <= count + 3, `${asked} lookups for ${count} songs`);
});

test('songs without a video are not asked for again and again', async () => {
  let asked = 0;
  const years = new YearSongs(async (song) => {
    if (++asked % 2) throw new NoMatchError('No upload.');
    return video(song.title);
  });
  const { count } = years.categories().find((category) => category.id === 'year-norsk')!;
  await years.prepare('year-norsk', 25);
  await years.prepare('year-norsk', 25);
  assert.equal(asked, count);
  assert.equal(years.take('year-norsk', 15).length, 15);
  await years.prepare('year-norsk', 15);
  assert.equal(years.take('year-norsk', 15).length, 15, 'The found songs can be used again');
  assert.equal(asked, count);
});

test('every collection has enough songs with a year for the longest game', () => {
  for (const { id, songs } of SONG_PACKS) {
    const dated = songs.filter((song) => song[3] !== undefined);
    assert(dated.length >= 25, `${id} has ${dated.length}`);
    for (const [title, , , year] of dated)
      assert(Number.isInteger(year) && year! >= 1950 && year! <= 2026, title);
  }
});

test('a room plays a round over HTTP, and start waits for the videos', async (t) => {
  let release = () => {};
  const found = new Promise<void>((resolve) => (release = resolve));
  const { send } = await yearGame(t, async () => {
    await found;
    return {};
  });
  const room = { scope: 'room', scopeId: ROOM },
    joined = await send(true, { ...room, action: 'join', eventId: randomUUID() });
  assert.equal(joined.status, 200);
  assert.equal(joined.data.game.categories[0].id, 'year-mix');
  assert(joined.data.game.categories.every((category) => category.asks === 'year'));
  const act = (from: YearAnswer, action: string, fields = {}) =>
    send(true, {
      ...room,
      action,
      token: joined.data.token,
      sessionId: from.game.sessionId,
      roundId: from.game.round?.roundId ?? null,
      revision: from.game.revision,
      eventId: randomUUID(),
      ...fields,
    });
  const starting = act(joined.data, 'start');
  setTimeout(release, 50);
  const started = await starting;
  assert.equal(started.status, 200);
  assert.equal(started.data.game.phase, 'round');
  assert.match(started.data.game.round!.video!.id, /^video\d{6}$/);
  assert.equal(started.data.game.round!.answer, undefined);
  await new Promise((resolve) => setTimeout(resolve, 1600));
  const answered = await act(started.data, 'guess', { text: '2000' });
  assert.equal(answered.data.game.phase, 'reveal');
  assert.equal(answered.data.self.year, 2000);
  assert(Number.isInteger(answered.data.game.round!.answer!.year));
});

test('a start without videos says so and can be tried again', async (t) => {
  let down = true;
  const { send, years } = await yearGame(t, async () => {
    if (down) throw new Error('Unreachable.');
    return {};
  });
  const room = { scope: 'room', scopeId: ROOM },
    { data } = await send(true, { ...room, action: 'join', eventId: randomUUID() });
  const refused = await send(true, {
    ...room,
    action: 'start',
    token: data.token,
    sessionId: data.game.sessionId,
    roundId: null,
    revision: data.game.revision,
    eventId: randomUUID(),
  });
  assert.equal(refused.status, 503);
  assert.match(refused.data.error!, /Still finding the songs/);
  down = false;
  assert.throws(() => years.take('year-mix', 1), 'Nothing was made up in the meantime');
});
