import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createReactionSender } from '../src/lib/social/reaction-sender.ts';

const room = { code: 'TESTROOM', playbackKey: 'song-one' } as const;
function fixture(answer: (body: Record<string, string>, count: number) => Response) {
  const sent: Record<string, string>[] = [];
  const send = createReactionSender({
    storage: { get: () => null, set: () => true },
    fetch: async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, string>;
      sent.push(body);
      return answer(body, sent.length);
    },
  });
  return { send, sent, actions: () => sent.map((body) => body.action).join(' ') };
}
const good = (body: Record<string, string>) =>
  Response.json(body.action === 'join' ? { token: 'pass' } : {});

test('the first reaction joins, quick presses share it, and the next song needs no new one', async () => {
  const f = fixture(good);
  assert.deepEqual(await Promise.all([f.send(room, '🔥', '1'), f.send(room, '👏', '2')]), [
    'sent',
    'sent',
  ]);
  assert.equal(await f.send({ ...room, playbackKey: 'song-two' }, '🎉', '3'), 'sent');
  assert.equal(f.actions(), 'join reaction reaction reaction');
  assert.equal(f.sent.at(-1)?.playbackKey, 'song-two');
  assert.equal(f.sent.at(-1)?.eventId, '3');
});

test('an old pass is renewed once, and every refusal has its own answer', async () => {
  const renewed = fixture((body, count) =>
    count === 2 ? new Response(null, { status: 401 }) : good(body),
  );
  assert.equal(await renewed.send(room, '🔥', '1'), 'sent');
  assert.equal(renewed.actions(), 'join reaction join reaction');
  const always = (status: number) =>
    fixture((body) => (body.action === 'join' ? good(body) : new Response(null, { status })));
  assert.equal(await always(401).send(room, '🔥', '1'), 'failed');
  assert.equal(await always(429).send(room, '🔥', '1'), 'busy');
  assert.equal(await always(403).send(room, '🔥', '1'), 'off');
  const signedOut = fixture(() => new Response(null, { status: 401 }));
  const concert = { ...room, mode: 'discord', guildId: '111111111111111111' } as const;
  assert.equal(await signedOut.send(concert, '🔥', '1'), 'sign-in');
  assert.equal(signedOut.sent[0]?.scopeId, concert.guildId);
});
