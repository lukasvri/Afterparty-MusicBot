import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { Commands } from '../src/commands.ts';
import { Engine } from '../src/engine.ts';
import { Providers } from '../src/providers.ts';
import { createServers } from '../src/server.ts';
import { Store } from '../src/store.ts';
import type { RoomTimeline } from '../src/protocol.ts';
import type { Sink } from '../src/audio.ts';

const origin = 'https://site.example';
const song = (id: string) => ({
  id,
  title: `Synthetic - ${id}`,
  artist: 'Synthetic',
  image: '',
  duration: 200,
  live: false,
  embeddable: true,
});
async function core(t: TestContext) {
  const store = new Store(':memory:');
  const sink: Sink = {
    onIdle: null,
    onError: null,
    play() {},
    pause() {},
    resume() {},
    stop() {},
    duration: () => 0,
    advancing: () => false,
    buffering: () => false,
  };
  const engine = new Engine(store, new Providers(store, {}), sink),
    commands = new Commands(engine);
  clearInterval(engine.timer);
  const servers = await createServers(engine, commands, {
    key: 'synthetic-key',
    origin,
    publicPort: 0,
    host: '127.0.0.1',
  });
  const base = `http://127.0.0.1:${(servers.publicServer.address() as AddressInfo).port}`;
  const open = new Set<AbortController>();
  t.after(async () => {
    for (const stream of open) stream.abort();
    await servers.close();
    commands.close();
    engine.close();
    store.close();
  });
  const room = async (input: object) => {
    const response = await fetch(base + '/v1/rooms', {
      method: 'POST',
      headers: { Authorization: 'Bearer synthetic-key' },
      body: JSON.stringify({ code: 'TESTROOM', ...input }),
    });
    const result = (await response.json()) as { room: RoomTimeline; error?: string };
    assert.equal(response.status, 200, result.error);
    return result.room;
  };
  return {
    room,
    /** A device opens the live stream. Returns the first frame and a way to leave. */
    async device(lead = '') {
      const stream = new AbortController();
      open.add(stream);
      const response = await fetch(`${base}/events?room=TESTROOM${lead}`, {
        headers: { Origin: origin },
        signal: stream.signal,
      });
      const reader = response.body!.getReader();
      const first = Buffer.from((await reader.read()).value!).toString();
      return {
        first: (JSON.parse(first.slice(6)) as { room: RoomTimeline }).room,
        async leave() {
          const before = (await room({ operation: 'read' })).skipVotesNeeded;
          stream.abort();
          await reader.cancel().catch(() => {});
          await sleep(50);
          return before;
        },
      };
    },
  };
}

test('Core counts the devices itself, a TV and a phone used as a remote included', async (t) => {
  const { room, device } = await core(t);
  await room({
    operation: 'import',
    name: 'Room',
    owner_hash: 'a'.repeat(64),
    state: {
      current: song('current0001'),
      queue: [song('second00001')],
      playing: true,
      position: 5,
      radio: false,
    },
    version: 1,
    updated_at: Date.now(),
    expires_at: Date.now() + 600000,
  });
  const vote = (actor: string, version: number) =>
    room({
      operation: 'mutate',
      action: 'skip-vote',
      version,
      actorHash: 'guest',
      participantHash: actor.repeat(64),
      // Nothing in a request can make the room look smaller.
      devices: 1,
      viewers: 1,
      skipVotesNeeded: 1,
    });
  assert.equal((await room({ operation: 'read' })).skipVotesNeeded, 3, 'nobody is counted yet');
  const tv = await device();
  assert.equal(tv.first.skipVotesNeeded, 1);
  assert.equal(tv.first.viewers, 1);
  const remote = await device('&lead=0');
  assert.equal(remote.first.skipVotesNeeded, 2);
  const others = [await device(), await device('&lead=300')];
  assert.equal(others[1].first.skipVotesNeeded, 3);
  let state = await vote('b', 1);
  assert.equal(state.current?.id, 'current0001');
  assert.equal(state.skipVotes, 1);
  for (const other of others) await other.leave();
  assert.equal((await room({ operation: 'read' })).skipVotesNeeded, 2);
  state = await vote('c', state.version);
  assert.equal(state.current?.id, 'second00001');
});
