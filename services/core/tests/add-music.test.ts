import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ComponentType, ModalSubmitFields } from 'discord.js';
import { finishedComponents } from '../src/player-message.ts';
import { MUSIC_LINES, messageMusic, musicLines } from '../src/music-links.ts';
import { UserError, type Track } from '../src/types.ts';
import { discordFixture, settle, song, type Fixture, type Form } from './discord-fixture.ts';

const video = (n: number, extra = '') => 'https://youtu.be/' + song(n).id + extra;
/** The catalog knows songs by link or by name, and writes down what it was asked for. */
function catalog(f: Fixture) {
  const asked: string[] = [],
    waits = new Map<string, Promise<unknown>>();
  let entry = 0;
  f.engine.providers.resolve = async (query) => {
    asked.push(query);
    await waits.get(query);
    const [, n] = /(\d+)(?:\?.*)?$/.exec(query) ?? [];
    if (!n) throw new UserError('No results. Try another search.');
    return [song(Number(n), { entryId: 'found-' + ++entry })];
  };
  return { asked, waits };
}
const titles = (tracks: (Track | null)[]) => tracks.map((track) => track?.title);
const heard = (f: Fixture) => titles([f.engine.current, ...f.engine.queue]);

test('a full disk does not make a song that was added look refused', async (t) => {
  t.mock.method(console, 'warn', () => {});
  for (const channel of ['music', ''])
    await t.test(channel || 'no music channel chosen yet', async (each) => {
      const f = discordFixture(each);
      catalog(f);
      f.bot.musicChannelId = channel;
      f.store.db.exec('PRAGMA query_only=ON');
      const said = f.slash('play', { query: 'Song 1' });
      await settle();
      assert.deepEqual(heard(f), ['Song 1']);
      assert.equal(f.cards().length, 1);
      assert.equal(f.bot.musicChannelId, 'music');
      assert.deepEqual(
        said.map(({ how }) => how),
        ['deferReply', 'deleteReply'],
        said.at(-1)!.text,
      );
    });
});

test('what somebody pastes is read as one entry for each song', () => {
  const [a, b, c] = [video(1), video(2), video(3)];
  for (const [text, lines] of [
    ['Levels Avicii', ['Levels Avicii']],
    [`${a}\n${b}\r\n\n  ${c} `, [a, b, c]],
    // Some fields turn a line break into a space.
    [`${a} ${b}`, [a, b]],
    ['Levels Avicii\nAnimals Martin Garrix', ['Levels Avicii', 'Animals Martin Garrix']],
    [`1. First song: <${a}>\nLevels Avicii`, [a, 'Levels Avicii']],
    [`${a}\n${a}\nLevels\nlevels`, [a, 'Levels']],
    [' ', [' ']],
  ] as const)
    assert.deepEqual(musicLines(text), lines, text);
});

test('a message gives its music links, whether they are in the text or in a preview', () => {
  const [a, b] = [video(1), video(2)],
    long = 'https://www.youtube.com/watch?v=' + song(1).id,
    list = 'https://www.youtube.com/playlist?list=PL0123456789',
    spotify = 'https://open.spotify.com/track/0123456789012345678901';
  for (const [content, previews, found] of [
    [`Listen to this: ${a}!`, [], [a]],
    [`${a}?t=90 is good`, [long], [`${a}?t=90`]],
    ['', [long, null], [long]],
    [`${a} and ${b}.`, [], [a, b]],
    [`(<${a}>), [the set](${b})`, [], [a, b]],
    [`||${a}||`, [], [a]],
    [`${spotify}?si=abc`, [spotify], [`${spotify}?si=abc`]],
    [`${list} https://example.com/news`, [], [list]],
    ['Levels by Avicii', [], ['Levels by Avicii']],
  ] as [string, (string | null)[], string[]][])
    assert.deepEqual(messageMusic(content, previews), found, content);
  for (const content of ['', '  ', 'https://example.com/news', 'one\ntwo', 'x'.repeat(101)])
    assert.throws(() => messageMusic(content, []), /no music link/, content);
});

test('several songs are queued together in their order, and the ones not found are named', async (t) => {
  const f = discordFixture(t),
    { asked } = catalog(f);
  await f.engine.startTrack(song(50));
  const { count, failed } = await f.commands.addMany(['a1', 'nothing', 'a3'], 'listener');
  assert.equal(count, 2);
  assert.deepEqual(failed, ['nothing']);
  assert.deepEqual(asked, ['a1', 'nothing', 'a3'], 'one search after another');
  assert.deepEqual(heard(f), ['Song 50', 'Song 1', 'Song 3']);
  assert(f.engine.queue.every(({ requestedBy }) => requestedBy === 'listener'));
  await assert.rejects(f.commands.addMany(['nothing', 'nobody'], 'listener'), /No results/);
  const many = Array.from({ length: MUSIC_LINES + 2 }, (_, i) => 'b' + (i + 10));
  assert.deepEqual((await f.commands.addMany(many, 'listener')).failed, ['b20', 'b21']);
});

test('"next" and "now" keep the order, with music and without', async (t) => {
  for (const [options, playing, expected] of [
    [{ next: true }, true, ['Song 50', 'Song 1', 'Song 2', 'Song 3', 'Song 60']],
    [{ next: true, immediate: true }, true, ['Song 1', 'Song 2', 'Song 3', 'Song 60']],
    [{ next: true }, false, ['Song 1', 'Song 2', 'Song 3']],
    [{ next: true, immediate: true }, false, ['Song 1', 'Song 2', 'Song 3']],
    [{}, false, ['Song 1', 'Song 2', 'Song 3']],
  ] as const)
    await t.test(JSON.stringify([options, playing]), async (each) => {
      const f = discordFixture(each);
      catalog(f);
      if (playing) {
        await f.engine.startTrack(song(50));
        f.engine.queue = [song(60)];
      }
      const starts: string[] = [],
        start = f.engine.startTrack;
      f.engine.startTrack = async (track, ...rest) => {
        starts.push(track.title);
        return start(track, ...rest);
      };
      assert.equal((await f.commands.addMany(['a1', 'a2', 'a3'], 'listener', options)).count, 3);
      await settle();
      assert.deepEqual(heard(f), expected);
      const interrupts = playing && !('immediate' in options) ? [] : ['Song 1'];
      assert.deepEqual(starts, interrupts, 'nobody is interrupted more than once');
    });
});

test('an idle bot plays the first song while it looks for the rest, and a stop ends the search', async (t) => {
  const f = discordFixture(t),
    { asked, waits } = catalog(f);
  let go = () => {};
  waits.set('a2', new Promise<void>((resolve) => (go = resolve)));
  const adding = f.commands.addMany([video(1, '?t=90'), 'a2', 'a3'], 'listener');
  await settle();
  assert.equal(f.engine.current?.title, 'Song 1');
  assert.equal(f.engine.current?.offset, 90, 'at the moment in the link');
  await f.commands.execute({ action: 'stop' }, 'discord');
  go();
  await assert.rejects(adding, /Playback stopped/);
  assert.deepEqual(heard(f), [undefined]);
  assert.equal(asked.length, 2, 'nothing more is looked up');
});

test('a /play with several lines adds all of them and tells one person what was left out', async (t) => {
  const f = discordFixture(t);
  catalog(f);
  await f.engine.startTrack(song(50));
  const said = f.slash('play', { query: `${video(1)}\nno \`such\` song\n${video(3)}`, next: true });
  await settle();
  assert.deepEqual(heard(f), ['Song 50', 'Song 1', 'Song 3']);
  assert.match(f.cards().at(-1)!.content, /Added 2 tracks/);
  assert.equal(said.at(-1)!.how, 'editReply');
  assert.equal(said.at(-1)!.text, "Could not add 1 of 3.\n• `no 'such' song`");
});

const message = (content: string, previews: string[] = [], forwarded = '') => ({
  content,
  embeds: previews.map((url) => ({ url })),
  messageSnapshots: new Map(forwarded ? [['1', { content: forwarded, embeds: [] }]] : []),
});
const onMessage = (f: Fixture, commandName: string, targetMessage: object) =>
  f.send({ isMessageContextMenuCommand: () => true }, { commandName, targetMessage });

test('"Play this" on a message plays its links, and "Play this next" puts them first', async (t) => {
  const f = discordFixture(t);
  catalog(f);
  const said = onMessage(f, 'Play this', message(`${video(1)} ${video(2)}`));
  await settle();
  assert.deepEqual(
    said.map(({ how }) => how),
    ['deferReply', 'deleteReply'],
  );
  assert.deepEqual(heard(f), ['Song 1', 'Song 2']);
  onMessage(f, 'Play this next', message('', [video(3), video(4)]));
  await settle();
  assert.deepEqual(heard(f), ['Song 1', 'Song 3', 'Song 4', 'Song 2']);
  onMessage(f, 'Play this', message('', [], video(5)));
  await settle();
  assert.equal(heard(f).at(-1), 'Song 5', 'also from a forwarded message');
});

test('a message without music, or a person outside voice, is refused in private', async (t) => {
  const f = discordFixture(t),
    { asked } = catalog(f);
  const none = onMessage(f, 'Play this', message('https://example.com/news'));
  await settle();
  assert.equal(none.at(-1)!.text, 'That message has no music link.');
  f.seat.channel = null;
  const outside = onMessage(f, 'Play this', message(video(1)));
  await settle();
  assert.equal(outside.at(-1)!.text, 'Join a voice channel first.');
  assert.equal((outside[0].reply as { flags: number }).flags, 64);
  assert.deepEqual(asked, []);
  assert.equal(f.shown.length, 0);
});

/** What the form sends back, read by the real Discord library. */
function submitted(values: { query?: string; own?: string[]; when?: string }) {
  const label = (component: object) => ({ type: ComponentType.Label, id: 1, component });
  return Reflect.construct(ModalSubmitFields, [
    [
      label({ type: ComponentType.TextInput, customId: 'query', value: values.query ?? '' }),
      ...(values.own
        ? [label({ type: ComponentType.StringSelect, customId: 'own', values: values.own })]
        : []),
      label({ type: ComponentType.RadioGroup, customId: 'when', value: values.when ?? 'end' }),
    ],
  ]) as ModalSubmitFields;
}
const submit = (f: Fixture, values: Parameters<typeof submitted>[0]) =>
  f.send(
    { isModalSubmit: () => true },
    { customId: 'krutt:add', isFromMessage: () => true, fields: submitted(values) },
  );
const formOf = (said: { reply: unknown }[]) =>
  (said[0].reply as { toJSON(): Form }).toJSON() as Form;

test('Add opens its form as the very first answer, with the listener’s own music inside the limits', async (t) => {
  const f = discordFixture(t);
  const said = f.press('krutt:add');
  assert.deepEqual(
    said.map(({ how }) => how),
    ['showModal'],
  );
  const empty = formOf(said);
  assert.equal(empty.custom_id, 'krutt:add');
  assert.deepEqual(
    empty.components.map(({ component }) => component.custom_id),
    ['query', 'when'],
    'a menu without choices is refused by Discord',
  );
  for (let i = 0; i < 300; i++)
    f.store.favorite(
      '100000000000000001',
      `${i} ` + '🎶'.repeat(60),
      i % 7 ? 'https://example.com/' + 'x'.repeat(i) : 'selection ' + i,
    );
  // A favorite can be the very link a set was left at.
  f.engine.places.leave(song(9, { duration: 7200 }), 1000);
  f.store.favorite(
    '100000000000000001',
    '0 moment',
    `https://www.youtube.com/watch?v=${song(9).id}&t=1000s`,
  );
  const { components } = formOf(f.press('krutt:add'));
  assert(components.length <= 5);
  assert(components.every(({ label }) => label.length <= 45));
  const { options, required, max_values: most } = components[1].component;
  assert.equal(required, false);
  assert.equal(most, 5);
  assert(options!.length > 5 && options!.length <= 25);
  assert(options!.every(({ label, value }) => label.length <= 100 && value.length <= 100));
  assert.equal(new Set(options!.map(({ value }) => value)).size, options!.length);
});

test('the form adds what was typed and what was chosen, at the time that was chosen', async (t) => {
  const f = discordFixture(t);
  catalog(f);
  await f.engine.startTrack(song(50));
  f.engine.queue = [song(60)];
  submit(f, { query: 'a1\na2', own: [video(3), video(1)], when: 'next' });
  await settle();
  assert.deepEqual(heard(f), ['Song 50', 'Song 1', 'Song 2', 'Song 3', 'Song 60']);
  submit(f, { own: [video(4)], when: 'now' });
  await settle();
  assert.equal(f.engine.current?.title, 'Song 4');
  const said = submit(f, { query: 'a5' });
  await settle();
  assert.equal(heard(f).at(-1), 'Song 5');
  assert.deepEqual(
    said.map(({ how }) => how),
    ['deferReply', 'deleteReply'],
  );
});

test('an empty form, or one from outside voice, is refused in private', async (t) => {
  const f = discordFixture(t),
    { asked } = catalog(f);
  const empty = submit(f, { query: ' \n ' });
  await settle();
  assert.match(empty.at(-1)!.text, /Write a song or a link/);
  f.seat.channel = null;
  const outside = submit(f, { query: 'a1' });
  await settle();
  assert.equal(outside.at(-1)!.text, 'Join a voice channel first.');
  assert.deepEqual(asked, []);
});

test('every card has the Add button, except while something else holds the voice channel', async (t) => {
  const f = discordFixture(t),
    has = () =>
      finishedComponents(f.bot).some((row) =>
        row.toJSON().components.some((c) => 'custom_id' in c && c.custom_id === 'krutt:add'),
      );
  assert.equal(has(), true);
  f.engine.queue = [song(1)];
  assert.equal(has(), true);
  f.engine.lent = true;
  assert.equal(has(), false);
});
