import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { discordFixture, settle, song } from './discord-fixture.ts';

/** A playing bot whose card was drawn long enough ago that a change may be shown at once. */
async function playing(context: TestContext) {
  context.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const f = discordFixture(context);
  await f.engine.startTrack(song(1));
  f.engine.queue = [song(2), song(3)];
  await f.bot.updateMessage(true);
  await settle();
  context.mock.timers.tick(5000);
  f.shown.length = 0;
  const title = () => f.shown.at(-1)?.card.embeds[0].toJSON().title;
  const labels = () =>
    f.shown.at(-1)!.card.components.flatMap((row) => row.toJSON().components.map((c) => c.label));
  return { ...f, title, labels };
}
const answers = (said: { how: string }[]) => said.map(({ how }) => how);

test('a press acts before Discord has answered anything', async (context) => {
  const f = await playing(context);
  f.press('krutt:pause-resume', { deferUpdate: () => new Promise(() => {}) });
  await settle();
  assert.equal(f.engine.paused, true);
});

test('a press gives one new card and no private message, although the music reports it too', async (context) => {
  const f = await playing(context);
  let reports = 0;
  f.engine.on('state', () => reports++);
  const said = f.press('krutt:pause-resume');
  await settle();
  assert(reports > 0);
  assert.deepEqual(answers(said), ['deferUpdate']);
  assert.equal(f.shown.length, 1);
  assert(f.labels().includes('Resume'));
  context.mock.timers.tick(3000);
  await f.bot.updateMessage();
  assert.equal(f.shown.length, 1, 'the next tick has nothing to add');
  for (const [button, title] of [
    ['krutt:skip', 'Song 2'],
    ['krutt:loop', 'Song 2'],
    ['krutt:stop', 'Playback finished'],
    ['krutt:restore', 'Song 2'],
  ]) {
    const before: number = f.shown.length;
    assert.deepEqual(answers(f.press(button)), ['deferUpdate'], button);
    await settle();
    assert.equal(f.shown.length, before + 1, button);
    assert.equal(f.title(), title, button);
    context.mock.timers.tick(5000);
  }
});

test('a slow press is acknowledged at once, shows that it works, and then the result', async (context) => {
  const f = await playing(context);
  context.mock.timers.reset();
  context.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_800_000_010_000 });
  const start = f.engine.startTrack;
  let found = () => {};
  f.engine.startTrack = async (track) => {
    f.engine.loading = true;
    f.engine.current = track;
    f.engine.changed();
    await new Promise<void>((resolve) => (found = resolve));
    f.engine.loading = false;
    return start(track);
  };
  const author = () =>
    (f.shown.at(-1)?.card.embeds[0].toJSON() as { author?: { name: string } }).author!.name;
  const said = f.press('krutt:skip');
  await settle();
  assert.deepEqual(answers(said), ['deferUpdate']);
  assert.equal(f.shown.length, 0);
  context.mock.timers.tick(1000);
  await settle();
  assert.match(author(), /Loading/);
  found();
  await settle();
  assert.match(author(), /Now playing/);
  assert.equal(f.shown.length, 2);
  assert.deepEqual(answers(said), ['deferUpdate']);
});

test('a refused press is told to one person and leaves the card alone', async (context) => {
  const f = await playing(context);
  f.seat.channel = { id: 'another' };
  const said = f.press('krutt:pause-resume');
  await settle();
  assert.deepEqual(answers(said), ['deferUpdate', 'followUp']);
  assert.equal(said[1].text, 'You must be in the same voice channel as the bot.');
  assert.equal((said[1].reply as { flags: number }).flags, 64);
  assert.equal(f.engine.paused, false);
  assert.equal(f.shown.length, 0);
});

test('a press that Discord could not be told about still counts', async (context) => {
  const f = await playing(context);
  context.mock.method(console, 'warn', () => {});
  f.press('krutt:pause-resume', {
    deferUpdate: async () => {
      throw Object.assign(new Error('Unknown interaction'), { code: 10062 });
    },
  });
  await settle();
  assert.equal(f.engine.paused, true);
  assert.equal(f.shown.length, 1);
});

test('two people who press at once both get the state after both', async (context) => {
  const f = await playing(context);
  f.press('krutt:loop');
  f.press('krutt:pause-resume');
  await settle();
  assert.equal(f.engine.loop, true);
  assert.equal(f.engine.paused, true);
  assert.equal(f.shown.length, 1);
  context.mock.timers.tick(5000);
  f.engine.setVolume(40);
  await settle();
  assert.equal(f.shown.length, 2, 'what happens afterwards is shown as before');
});
