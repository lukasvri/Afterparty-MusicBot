import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import type { VoiceQuizState } from '../../../services/core/src/quiz-view.ts';
import type { VoiceGameView } from '../src/lib/games/voice-game-client.ts';
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith('/lib/browser-api.ts') && specifier === './browser-storage')
      return next('./browser-storage.ts', context);
    return next(specifier, context);
  },
});
const { createVoiceGame } = await import('../src/lib/games/voice-game-client.ts');
hook.deregister();

const state = (version: string, serverTime: number, seated = true): VoiceQuizState => ({
  signedIn: true,
  name: 'Ann',
  version,
  serverTime,
  place: seated ? { server: 'Party', channel: 'Lounge' } : null,
  elsewhere: false,
  packs: [],
  rounds: { min: 3, max: 20, usual: 10 },
  game: null,
});
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
function fixture() {
  const sent: {
      fields: Record<string, unknown>;
      reply: (status: number, data: unknown) => void;
    }[] = [],
    waits: { ms: number; go: () => void }[] = [];
  let time = 0,
    visible = true,
    view!: VoiceGameView;
  const client = createVoiceGame({
    now: () => time,
    visible: () => visible,
    wait: (ms, signal) =>
      new Promise((resolve) => {
        waits.push({ ms, go: resolve });
        signal.addEventListener('abort', () => resolve(), { once: true });
      }),
    fetch: ((_url: string, init: RequestInit) =>
      new Promise((resolve, reject) => {
        init.signal!.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        sent.push({
          fields: JSON.parse(String(init.body)),
          reply: (status, data) => resolve(Response.json(data, { status })),
        });
      })) as typeof fetch,
  });
  client.subscribe((next) => (view = next));
  return {
    client,
    sent,
    waits,
    view: () => view,
    pass: (ms: number) => (time += ms),
    show: (value: boolean) => ((visible = value), client.visibility()),
  };
}

test('a signed-out page asks once and then rests', async () => {
  const f = fixture();
  f.client.start();
  f.sent[0].reply(200, { signedIn: false });
  await settle();
  assert.equal(f.view().signedIn, false);
  assert.equal(f.sent.length, 1);
  assert.equal(f.waits.length, 0);
  // Signing in happened in another tab.
  f.show(true);
  assert.equal(f.sent.length, 2);
  f.client.destroy();
});

test('each read waits for news after the last one, without racing a busy bot', async () => {
  const f = fixture();
  f.client.start();
  assert.deepEqual(f.sent[0].fields, { action: 'read' });
  f.sent[0].reply(200, state('a', 1000));
  await settle();
  assert.deepEqual(f.sent[1].fields, { action: 'read', version: 'a' });
  // The same version at once means that the bot could not hold the request.
  f.sent[1].reply(200, state('a', 1001));
  await settle();
  assert.equal(f.sent.length, 2);
  assert.equal(f.waits[0].ms, 1000);
  f.waits[0].go();
  await settle();
  f.pass(10000);
  f.sent[2].reply(200, state('a', 11000));
  await settle();
  assert.equal(f.sent.length, 4);
  f.sent[3].reply(200, state('away', 12000, false));
  await settle();
  assert.equal(f.waits[1].ms, 4000);
  f.client.destroy();
});

test('an older read never replaces the answer that was just given', async () => {
  const f = fixture();
  f.client.start();
  f.sent[0].reply(200, state('a', 1000));
  await settle();
  const acting = f.client.act('answer', { game: 'g', round: 1, choice: 2 });
  assert.equal(f.view().busy, true);
  assert.equal(await f.client.act('answer', { choice: 3 }), false, 'one action at a time');
  assert.deepEqual(f.sent[2].fields, { action: 'answer', game: 'g', round: 1, choice: 2 });
  f.sent[2].reply(200, state('c', 3000));
  assert.equal(await acting, true);
  f.sent[1].reply(200, state('b', 2000));
  await settle();
  assert.equal(f.view().state!.version, 'c');
  f.pass(500);
  assert.equal(f.client.clock(), 3500);
  f.client.destroy();
});

test('a lost connection keeps the game, retries slower and slower, and recovers', async () => {
  const f = fixture();
  f.client.start();
  f.sent[0].reply(200, state('a', 1000));
  await settle();
  for (const [i, ms] of [1000, 2000, 4000].entries()) {
    f.sent[i + 1].reply(503, { error: 'x' });
    await settle();
    assert.equal(f.view().offline, true);
    assert.equal(f.view().state!.version, 'a');
    assert.equal(f.waits[i].ms, ms);
    f.waits[i].go();
    await settle();
  }
  assert.deepEqual(f.sent[4].fields, { action: 'read' }, 'a fresh state, not a wait');
  f.sent[4].reply(200, state('b', 9000));
  await settle();
  assert.equal(f.view().offline, false);
  f.client.destroy();
});

test('a refused action says why, and a hidden page asks for nothing', async () => {
  const f = fixture();
  f.client.start();
  f.sent[0].reply(200, state('a', 1000));
  await settle();
  const acting = f.client.act('answer', {});
  f.sent[2].reply(400, { error: 'You have already answered this round.' });
  assert.equal(await acting, false);
  assert.equal(f.view().error, 'You have already answered this round.');
  f.show(false);
  await settle();
  assert.equal(f.sent.length, 3);
  assert.equal(f.view().offline, false);
  f.show(true);
  assert.equal(f.sent.length, 4);
  f.client.destroy();
});
