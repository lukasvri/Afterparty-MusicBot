import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ComponentType, MessageFlags, ModalSubmitFields } from 'discord.js';
import { jumpForm } from '../src/player-forms.ts';
import { formatTime } from '../src/player-message.ts';
import {
  discordFixture,
  settle,
  song,
  type Control,
  type Fixture,
  type Form,
} from './discord-fixture.ts';

const ME = '100000000000000001',
  set = song(1, { title: 'Live at the Main Stage', duration: 7200 }),
  link = 'https://www.youtube.com/watch?v=' + set.id;
/** Playing for this long. */
async function play(f: Fixture, track = set, seconds = 0) {
  await f.engine.startTrack(track);
  f.heard.ms = seconds * 1000;
}
const favorites = (f: Fixture) => f.store.favorites(ME).map(({ name, query }) => [name, query]);
const buttons = (said: { reply: unknown }) =>
  (
    (said.reply as { components?: { toJSON(): { components: Control[] } }[] }).components ?? []
  ).flatMap((row) => row.toJSON().components);

test('Save in a long set keeps the moment, and several moments of one set', async (t) => {
  const f = discordFixture(t);
  await play(f, set, 2540);
  const said = f.press('krutt:favorite');
  await settle();
  assert.match(said.at(-1)!.text, /Saved .*42:10/);
  f.heard.ms = 5410_000;
  f.press('krutt:favorite');
  await settle();
  assert.deepEqual(favorites(f), [
    ['1:30:00 · Live at the Main Stage', link + '&t=5400s'],
    ['42:10 · Live at the Main Stage', link + '&t=2530s'],
  ]);
  // Both are offered in `/play` and in the Add form, and one of them starts at its time.
  const added = f.press('krutt:add');
  const form = (added[0].reply as { toJSON(): Form }).toJSON();
  const offered = form.components[1].component.options!.map(({ label }) => label);
  assert.deepEqual(offered.slice(0, 2), [
    '⭐ 1:30:00 · Live at the Main Stage',
    '⭐ 42:10 · Live at the Main Stage',
  ]);
  f.engine.current = null;
  f.engine.providers.resolve = async () => [{ ...set, entryId: 'again' }];
  f.slash('favorites', { subcommand: 'use', name: '42:10 · Live at the Main Stage' });
  await settle();
  assert.equal(f.engine.current!.offset, 2530);
});

test('a song, a stream, the first minute and other sources are saved whole', async (t) => {
  const f = discordFixture(t);
  for (const [patch, seconds, query] of [
    [{ duration: 240 }, 100, link],
    [{ duration: 7200, live: true }, 100, link],
    [{ duration: 7200 }, 59, link],
    [
      { duration: 7200, source: 'audius', url: 'https://audius.co/a/b' },
      900,
      'https://audius.co/a/b',
    ],
  ] as const) {
    await play(f, { ...set, ...patch }, seconds);
    const said = f.press('krutt:favorite');
    await settle();
    assert.deepEqual(favorites(f), [[set.title, query]]);
    assert.deepEqual(buttons(said.at(-1)!), []);
  }
});

test('a long title never pushes the time out of the name', async (t) => {
  const f = discordFixture(t);
  await play(f, { ...set, title: '🎶'.repeat(60) }, 2540);
  f.press('krutt:favorite');
  await settle();
  const [[name]] = favorites(f);
  assert(name.startsWith('42:10 · 🎶') && name.length <= 80);
  assert(!/[\uD800-\uDBFF]$/.test(name), 'half an emoji');
});

test('the saved moment can become the whole set, in the same private message', async (t) => {
  const f = discordFixture(t);
  await play(f, set, 2540);
  const said = f.press('krutt:favorite');
  await settle();
  const [button] = buttons(said.at(-1)!);
  assert.equal(button.label, 'Save the whole set instead');
  // The next song may play before somebody makes up their mind.
  await play(f, song(2));
  const whole = f.press(button.custom_id!);
  await settle();
  assert.equal(whole.at(-1)!.how, 'update');
  assert.deepEqual(favorites(f), [[set.title, link]]);
  assert.deepEqual(buttons(whole.at(-1)!), []);
  const twice = f.press(button.custom_id!);
  await settle();
  assert.match(twice.at(-1)!.text, /no longer saved/);
  assert.deepEqual(favorites(f), [[set.title, link]]);
});

test('a disk that takes nothing keeps the saved moment and the bot', async (t) => {
  t.mock.method(console, 'warn', () => {});
  for (const [why, refuse, allow] of [
    ['no write at all', 'PRAGMA query_only=ON', 'PRAGMA query_only=OFF'],
    [
      'only the new favorite',
      "CREATE TRIGGER full BEFORE INSERT ON favorites BEGIN SELECT RAISE(ABORT, 'full'); END",
      'DROP TRIGGER full',
    ],
  ])
    await t.test(why, async (each) => {
      const f = discordFixture(each);
      await play(f, set, 2540);
      const said = f.press('krutt:favorite');
      await settle();
      const [button] = buttons(said.at(-1)!),
        moment = [['42:10 · Live at the Main Stage', link + '&t=2530s']];
      f.store.db.exec(refuse);
      const refused = f.press(button.custom_id!);
      await settle();
      // An own answer, so that the button is still there for another try.
      assert.deepEqual(
        refused.map(({ how }) => how),
        ['reply'],
      );
      assert.match(refused[0].text, /could not be completed/);
      assert.equal((refused[0].reply as { flags: number }).flags, MessageFlags.Ephemeral);
      assert.deepEqual(favorites(f), moment);
      f.store.db.exec(allow);
      f.press(button.custom_id!);
      await settle();
      assert.deepEqual(favorites(f), [[set.title, link]]);
    });
});

test('many saved moments leave room for the ordinary favorites', async (t) => {
  const f = discordFixture(t);
  await play(f);
  for (let n = 1; n <= 12; n++)
    f.store.favorite(ME, `1:${n + 10}:00 · Big set`, `${link}&t=${4200 + n * 60}s`);
  f.store.favorite(ME, 'Levels', 'https://www.youtube.com/watch?v=' + song(5).id);
  const [added] = f.press('krutt:add');
  const form = (added.reply as { toJSON(): Form }).toJSON();
  const offered = form.components[1].component.options!.map(({ label }) => label);
  assert.equal(offered[0], '⭐ Levels');
  assert.equal(offered.filter((label) => label.includes('Big set')).length, 5);
});

test('the Jump form offers moments and even times that Discord accepts', () => {
  for (const duration of [15 * 60, 3600, 7200, 8 * 3600, 24 * 3600])
    for (const saved of [0, 3, 40]) {
      const moments = Array.from({ length: saved }, (_, i) => ({
        name: `${formatTime(61 * (i + 1))} · Drop`,
        seconds: 61 * (i + 1),
      }));
      const { components, custom_id: id } = jumpForm(
        { ...set, duration },
        moments,
      ).toJSON() as unknown as Form;
      assert.equal(id, 'krutt:jump:' + set.entryId);
      const { options, required } = components[1].component,
        times = options!.map(({ value }) => Number(value));
      assert.equal(required, false);
      assert(options!.length <= 25 && options!.length > 5, `${duration} s: ${options!.length}`);
      assert.equal(new Set(times).size, times.length);
      assert(times.every((time) => time > 0 && time < duration));
      assert(options!.every(({ label }) => label.length <= 100));
      const own = Math.min(saved, 15, Math.ceil(duration / 61) - 1);
      assert.deepEqual(
        options!.slice(0, own).map(({ label }) => label),
        moments.slice(0, own).map(({ name }) => '⭐ ' + name),
      );
      const even = times.slice(own);
      assert.deepEqual(
        even,
        even.toSorted((a, b) => a - b),
      );
      assert(even.every((time) => time % (even.length > 1 ? even[1] - even[0] : 60) === 0));
    }
});

const jump = (f: Fixture, customId: string, values: { time?: string; chosen?: string }) => {
  const label = (component: object) => ({ type: ComponentType.Label, id: 1, component });
  return f.send(
    { isModalSubmit: () => true },
    {
      customId,
      isFromMessage: () => true,
      fields: Reflect.construct(ModalSubmitFields, [
        [
          label({ type: ComponentType.TextInput, customId: 'time', value: values.time ?? '' }),
          label({
            type: ComponentType.StringSelect,
            customId: 'choice',
            values: values.chosen ? [values.chosen] : [],
          }),
        ],
      ]),
    },
  );
};
test('Jump goes to the typed or chosen time, and tells what is wrong with another', async (t) => {
  const f = discordFixture(t),
    seeks: number[] = [];
  await play(f);
  const { startTrack } = f.engine;
  f.engine.startTrack = async (track, seconds = 0, ...rest) => {
    if (track.entryId === set.entryId) seeks.push(seconds);
    return startTrack(track, seconds, ...rest);
  };
  f.store.favorite(ME, '42:10 · Drop', link + '&t=2530s');
  f.store.favorite(ME, 'Another set', `https://www.youtube.com/watch?v=${song(2).id}&t=99s`);
  f.store.favorite('somebody-else', '50:00 · Drop', link + '&t=3000s');
  const said = f.press('krutt:jump');
  assert.deepEqual(
    said.map(({ how }) => how),
    ['showModal'],
  );
  const form = (said[0].reply as { toJSON(): Form }).toJSON(),
    [first, second] = form.components[1].component.options!;
  assert.deepEqual([first.label, first.value], ['⭐ 42:10 · Drop', '2530']);
  assert.equal(second.label, '5:00');
  for (const [values, seconds] of [
    [{ time: '1:12:00' }, 4320],
    [{ time: ' 72m ' }, 4320],
    [{ chosen: '2530' }, 2530],
    [{ time: '10:00', chosen: '2530' }, 600],
  ] as const) {
    const answer = jump(f, form.custom_id, values);
    await settle();
    assert.equal(seeks.at(-1), seconds);
    assert.deepEqual(
      answer.map(({ how }) => how),
      ['deferUpdate'],
      'the card is the answer',
    );
  }
  const count = seeks.length;
  for (const [values, reason] of [
    [{ time: 'abc' }, /Use seconds/],
    [{}, /Write a time/],
    [{ time: '2:00:00' }, /past the end/],
  ] as const) {
    const answer = jump(f, form.custom_id, values);
    await settle();
    assert.equal(answer.at(-1)!.how, 'followUp');
    assert.match(answer.at(-1)!.text, reason);
  }
  await play(f, song(2, { duration: 7200 }));
  const late = jump(f, form.custom_id, { time: '10:00' });
  await settle();
  assert.equal(late.at(-1)!.text, 'That set is no longer playing.');
  assert.equal(seeks.length, count);
});

test('a Jump button on an old card says in private that nothing can be moved in', async (t) => {
  const f = discordFixture(t);
  for (const track of [null, { ...set, live: true }]) {
    if (track) await play(f, track);
    const said = f.press('krutt:jump');
    await settle();
    assert.deepEqual(
      said.map(({ how, text }) => [how, text]),
      [['reply', 'This track cannot be seeked.']],
    );
    assert.equal((said[0].reply as { flags: number }).flags, 64);
  }
});
