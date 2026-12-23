import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { MessageFlags } from 'discord.js';
import { counters } from '../src/counters.ts';
import { playerEmbed } from '../src/player-message.ts';
import { discordFixture, settle, song } from './discord-fixture.ts';

const START = 1_800_000_000_000,
  MINUTE = 60_000;
/** A bot that plays one song, with a clock the test moves. Three seconds pass per tick, as in Core. */
async function playing(context: TestContext, duration = 240) {
  context.mock.timers.enable({ apis: ['Date'], now: START });
  const f = discordFixture(context),
    track = song(1, { duration });
  await f.engine.startTrack(track);
  await settle();
  const pass = async (ms: number) => {
    for (let left = ms; left > 0; left -= 3000) {
      context.mock.timers.tick(Math.min(3000, left));
      if (!f.engine.paused) f.heard.ms += Math.min(3000, left);
      await f.bot.updateMessage();
    }
  };
  const description = () => f.cards().at(-1)!.embeds[0].toJSON().description!;
  return { ...f, track, pass, description };
}
const refusal = () => Object.assign(new Error('Maximum number of edits'), { code: 30046 });
const ends = (text: string) => Number(/ends <t:(\d+):t>/.exec(text)?.[1]);

test('Discord counts down, so a song needs few edits and a long set no more', async (context) => {
  for (const duration of [240, 7200])
    await context.test(`${duration} seconds`, async (each) => {
      const f = await playing(each, duration);
      const before = f.shown.filter(({ how }) => how === 'edit').length;
      await f.pass((duration - 3) * 1000);
      const edits = f.shown.filter(({ how }) => how === 'edit').length - before;
      assert(edits < 40, `${edits} edits`);
      assert(edits >= 15, 'the bar still moves');
      assert.equal(f.cards().length, 1);
    });
});

test('the end is a Discord time outside code formatting, and only a real change moves it', async (context) => {
  const f = await playing(context, 3600);
  const end = START / 1000 + 3600;
  assert.match(f.description(), new RegExp(`ends <t:${end}:t> \\(<t:${end}:R>\\)`));
  assert.doesNotMatch(f.description(), /`[^`]*<t:[^`]*`/, 'Discord shows no times inside code');
  // The audio clock and the wall clock never agree to the second.
  f.heard.ms += 1000;
  await f.pass(6 * MINUTE);
  assert.equal(ends(f.description()), end);
  await f.commands.execute({ action: 'seek', seconds: 1800 }, 'discord');
  await f.bot.updateMessage(true);
  const after = ends(f.description());
  assert.equal(after, Date.now() / 1000 + 1800);
  f.engine.pause();
  await f.bot.updateMessage(true);
  assert.match(f.description(), /`30:00` ━+●─+ `1:00:00`/, 'a pause shows the exact place');
  assert.doesNotMatch(f.description(), /<t:/);
  const paused = f.shown.length;
  await f.pass(10 * MINUTE);
  assert.equal(f.shown.length, paused, 'nothing moves while paused');
  f.engine.resume();
  await f.bot.updateMessage(true);
  assert.equal(ends(f.description()), after + 600);
});

test('a card without a running clock says so instead of counting down', async (context) => {
  const f = await playing(context);
  f.engine.loading = true;
  assert.doesNotMatch(playerEmbed(f.bot).toJSON().description!, /<t:/);
  f.engine.loading = false;
  f.track.live = true;
  assert.match(playerEmbed(f.bot).toJSON().description!, /`● LIVE`/);
});

test('a card that lives across songs is replaced before Discord calls it old', async (context) => {
  const f = await playing(context, 7200);
  await f.pass(54 * MINUTE);
  assert.equal(f.shown.filter(({ how }) => how === 'send').length, 1);
  await f.engine.startTrack(song(2, { duration: 7200 }));
  await f.pass(8 * MINUTE);
  const sent = f.shown.filter(({ how }) => how === 'send');
  assert.equal(sent.length, 2, 'the same card is used for the next song');
  assert.equal(sent[1].card.flags, MessageFlags.SuppressNotifications);
  assert.equal(f.store.get('player-message', ''), sent[1].id);
  assert.equal(f.cards().length, 1, 'and the old one is taken away');
  await f.pass(40 * MINUTE);
  assert.equal(f.shown.filter(({ how }) => how === 'send').length, 2);
});

test('an old card of a bot that plays nothing is not posted again', async (context) => {
  const f = await playing(context);
  await f.pass(3000);
  f.engine.stop();
  await settle();
  context.mock.timers.tick(3 * 60 * MINUTE);
  await f.bot.playerMessage.tell('A line', 'vote');
  assert.equal(f.shown.filter(({ how }) => how === 'send').length, 1);
});

test('a refused edit gives one new card, and never more than one a minute', async (context) => {
  const f = await playing(context, 7200);
  const count = (name: string) => counters.snapshot()[name] ?? 0,
    refused = count('card-edit-refused'),
    replaced = count('card-replaced');
  f.discord.edit = async () => {
    throw refusal();
  };
  f.engine.pause();
  await f.bot.updateMessage(true);
  assert.deepEqual(
    f.shown.map(({ how }) => how),
    ['send', 'send', 'delete'],
  );
  assert.equal(f.store.get('player-message', ''), 'card-2');
  assert.match(f.description(), /`0:00`/);
  assert.equal(count('card-replaced'), replaced + 1);
  for (let i = 0; i < 10; i++) {
    context.mock.timers.tick(5000);
    if (f.engine.paused) f.engine.resume();
    else f.engine.pause();
    await f.bot.updateMessage(true).catch(() => {});
  }
  assert.equal(f.shown.filter(({ how }) => how === 'send').length, 2);
  assert(count('card-edit-refused') > refused);
  context.mock.timers.tick(MINUTE);
  await f.bot.playerMessage.tell('A line', 'vote');
  assert.equal(f.shown.filter(({ how }) => how === 'send').length, 3);
  assert.equal(f.cards().length, 1);
});

test('music that did change is never reported as a failure because the card was not drawn', async (context) => {
  const f = await playing(context, 7200);
  context.mock.method(console, 'warn', () => {});
  f.discord.edit = f.discord.send = async () => {
    throw Object.assign(new Error('Service unavailable'), { code: 0 });
  };
  const pressed = f.press('krutt:pause-resume');
  await settle();
  assert.equal(f.engine.paused, true);
  assert.doesNotMatch(JSON.stringify(pressed), /could not be completed/);
  f.commands.add = async () => 1;
  const asked = f.slash('play', { query: 'a song' });
  await settle();
  assert.match(asked.at(-1)!.text, /^Done\. The player could not be shown/);
});

test('a press is answered although Discord never answers the edit', async (context) => {
  const f = await playing(context, 7200);
  f.discord.edit = () => new Promise(() => {});
  const pressed = f.press('krutt:pause-resume');
  await settle();
  assert.equal(f.engine.paused, true);
  assert(pressed.length > 0 && pressed.every(({ text }) => !text));
});
