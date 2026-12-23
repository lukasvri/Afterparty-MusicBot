import { fixtureRadioContent, fixtureRadioOwner } from './radio-content-fixture.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.ts';
import { Rooms } from '../src/rooms.ts';
import { deferred } from './deferred.ts';
import {
  ROOM_RESUME_LEAD_MS,
  ROOM_START_LEAD_MS,
  readRoomLead,
  roomStartLead,
  skipVotesNeeded,
  type RoomVideo,
} from '../src/protocol.ts';
import { roomRecommendation } from '../src/room-radio.ts';
const video = {
  id: 'M7lc1UVf-VE',
  title: 'Example',
  artist: 'YouTube',
  image: '',
  duration: 60,
  live: false,
  embeddable: true,
};

test('the first approved room addition starts on the shared clock without resuming an existing pause', () => {
  const store = new Store(':memory:'),
    rooms = fixtureRadioOwner(new Rooms(store, () => 10000));
  try {
    rooms.import({
      code: 'TESTROOM',
      name: 'Test',
      owner_hash: 'a'.repeat(64),
      state: { current: null, queue: [], position: 0, playing: false },
      version: 1,
      updated_at: 10000,
      expires_at: 100000,
    });
    const added = rooms.mutate('TESTROOM', {
      action: 'add',
      version: 1,
      video,
      actorHash: 'a'.repeat(64),
    });
    assert.equal(added.current?.id, video.id);
    assert.equal(added.playing, true);
    assert.equal(added.startsAt, 11500);
    const paused = rooms.mutate('TESTROOM', {
      action: 'pause',
      version: added.version,
      actorHash: 'a'.repeat(64),
    });
    const queued = rooms.mutate('TESTROOM', {
      action: 'add',
      version: paused.version,
      video: { ...video, id: 'nextclip001' },
      actorHash: 'a'.repeat(64),
    });
    assert.equal(queued.current?.id, video.id);
    assert.equal(queued.playing, false);
    assert.equal(queued.queue.length, 1);
  } finally {
    rooms.dispose();
    store.close();
  }
});

test('a guest request in an empty room waits for host approval before starting', () => {
  const store = new Store(':memory:'),
    rooms = fixtureRadioOwner(new Rooms(store, () => 10000));
  try {
    rooms.import({
      code: 'TESTROOM',
      name: 'Test',
      owner_hash: 'a'.repeat(64),
      state: { current: null, queue: [], position: 0, playing: false, approvalRequired: true },
      version: 1,
      updated_at: 10000,
      expires_at: 100000,
    });
    const requested = rooms.mutate('TESTROOM', {
      action: 'add',
      version: 1,
      video,
      actorHash: 'b'.repeat(64),
    });
    assert.equal(requested.current, null);
    assert.equal(requested.playing, false);
    assert.equal(requested.requests?.length, 1);
    const approved = rooms.mutate('TESTROOM', {
      action: 'approve',
      videoId: video.id,
      version: requested.version,
      actorHash: 'a'.repeat(64),
    });
    assert.equal(approved.current?.id, video.id);
    assert.equal(approved.playing, true);
    assert.equal(approved.startsAt, 11500);
  } finally {
    rooms.dispose();
    store.close();
  }
});

test('native transport receipts identify a committed revision and deduplicate without undoing a newer pause', () => {
  const store = new Store(':memory:'),
    rooms = fixtureRadioOwner(new Rooms(store, () => 10000));
  try {
    rooms.import({
      code: 'TESTROOM',
      name: 'Test',
      owner_hash: 'a'.repeat(64),
      state: { current: video, queue: [], position: 0, playing: true },
      version: 1,
      updated_at: 10000,
      expires_at: 100000,
    });
    const command = {
      action: 'seek',
      position: 10,
      version: 1,
      actorHash: 'a'.repeat(64),
      commandId: '11111111-1111-4111-8111-111111111111',
      syncEpoch: rooms.epoch,
    };
    const committed = rooms.mutate('TESTROOM', command);
    assert.deepEqual(committed.commandReceipt, { id: command.commandId, version: 2 });
    rooms.mutate('TESTROOM', { action: 'pause', version: 2, actorHash: 'a'.repeat(64) });
    const duplicate = rooms.mutate('TESTROOM', command);
    assert.equal(duplicate.version, 3);
    assert.equal(duplicate.playing, false);
    assert.equal(duplicate.commandReceipt, undefined);
    assert.throws(() => rooms.mutate('TESTROOM', { ...command, position: 20 }), { status: 409 });
    assert.throws(() => rooms.mutate('TESTROOM', { ...command, actorHash: 'b'.repeat(64) }), {
      status: 403,
    });
  } finally {
    rooms.dispose();
    store.close();
  }
});

test('room scheduling uses the playing-room expiry index without rewriting durable rooms', () => {
  const store = new Store(':memory:'),
    rooms = fixtureRadioOwner(new Rooms(store, () => 10000));
  try {
    const insert = store.prepare('INSERT INTO video_rooms(code,data) VALUES(?,?)');
    for (let i = 0; i < 100; i++)
      insert.run(
        `R${String(i).padStart(7, '0')}`,
        JSON.stringify({ expiresAt: i % 3 ? 20000 : 9000, state: { playing: i % 2 === 0 } }),
      );
    const query =
      "SELECT data FROM video_rooms WHERE json_extract(data,'$.expiresAt')>? AND json_extract(data,'$.state.playing')=1";
    const plan = JSON.stringify(store.prepare('EXPLAIN QUERY PLAN ' + query).all(10000));
    assert.match(plan, /video_rooms_playing_expiry/);
    assert.equal(store.prepare(query).all(10000).length, 33);
    assert.equal(store.prepare('SELECT count(*) AS n FROM video_rooms').get()!.n, 100);
  } finally {
    rooms.dispose();
    store.close();
  }
});
test('one persisted room clock, shared start deadline, host protection and queue races', () => {
  const store = new Store(':memory:');
  let now = 10000;
  const rooms = fixtureRadioOwner(new Rooms(store, () => now));
  try {
    const input = {
      code: 'TESTROOM',
      name: 'Test',
      owner_hash: 'a'.repeat(64),
      state: { current: video, queue: [], position: 0, playing: false },
      version: 1,
      updated_at: now,
      expires_at: 100000,
    };
    rooms.import(input);
    assert.throws(() =>
      rooms.mutate('TESTROOM', {
        action: 'play',
        version: 1,
        actorHash: 'bad',
      }),
    );
    const started = rooms.mutate('TESTROOM', {
      action: 'play',
      version: 1,
      actorHash: 'a'.repeat(64),
    });
    assert.equal(started.startsAt, 11500);
    now = 11000;
    assert.equal(rooms.snapshot('TESTROOM').position, 0);
    now = 12000;
    assert.equal(rooms.snapshot('TESTROOM').position, 0.5);
    const paused = rooms.mutate('TESTROOM', {
      action: 'pause',
      version: 2,
      actorHash: 'a'.repeat(64),
    });
    now = 13000;
    assert.equal(rooms.snapshot('TESTROOM').position, 0.5);
    assert.equal(paused.playing, false);
    assert.throws(() =>
      rooms.mutate('TESTROOM', {
        action: 'play',
        version: 2,
        actorHash: 'a'.repeat(64),
      }),
    );
    const recovered = fixtureRadioOwner(new Rooms(store, () => now));
    assert.equal(recovered.snapshot('TESTROOM').position, 0.5);
    assert(!JSON.stringify(recovered.snapshot('TESTROOM')).includes('ownerHash'));
    rooms.import(input);
    assert.equal(rooms.snapshot('TESTROOM').version, 3);
  } finally {
    store.close();
  }
});

test('duplicate play acknowledgments preserve the agreed start and the advancing room clock', () => {
  const store = new Store(':memory:');
  let now = 10000;
  const rooms = fixtureRadioOwner(new Rooms(store, () => now)),
    owner = 'a'.repeat(64);
  try {
    rooms.import({
      code: 'TESTROOM',
      name: 'Clock',
      owner_hash: owner,
      state: {
        current: video,
        queue: [],
        playing: false,
        position: 12,
        radio: false,
        playbackKey: 'same-track',
      },
      version: 1,
      updated_at: now,
      expires_at: 100000,
    });
    let state = rooms.mutate('TESTROOM', { action: 'play', actorHash: owner, version: 1 });
    assert.equal(state.startsAt, 10000 + ROOM_RESUME_LEAD_MS);
    const start = 10000 + ROOM_RESUME_LEAD_MS;
    now = start - 250;
    state = rooms.mutate('TESTROOM', { action: 'play', actorHash: owner, version: state.version });
    assert.equal(state.startsAt, start);
    assert.equal(state.position, 12);
    now = start + 1000;
    state = rooms.mutate('TESTROOM', { action: 'play', actorHash: owner, version: state.version });
    assert.equal(state.startsAt, start);
    assert.equal(state.position, 13);
    now = start + 1500;
    assert.equal(rooms.snapshot('TESTROOM').position, 13.5);
    state = rooms.mutate('TESTROOM', {
      action: 'seek',
      position: 42,
      actorHash: owner,
      version: state.version,
    });
    assert.equal(state.startsAt, now, 'a playing scrub has no future-start pause');
    assert.equal(state.playbackKey, 'same-track');
    now += 250;
    assert.equal(rooms.snapshot('TESTROOM').position, 42.25);
    state = rooms.mutate('TESTROOM', { action: 'pause', actorHash: owner, version: state.version });
    assert.equal(state.startsAt, undefined);
    state = rooms.mutate('TESTROOM', {
      action: 'seek',
      position: video.duration,
      actorHash: owner,
      version: state.version,
    });
    assert.equal(state.position, video.duration - 1);
    assert.equal(state.playing, false);
    assert.equal(state.playbackKey, 'same-track');
    assert.equal(state.startsAt, undefined);
    now += 1000;
    assert.equal(rooms.snapshot('TESTROOM').position, video.duration - 1);
    state = rooms.mutate('TESTROOM', { action: 'play', actorHash: owner, version: state.version });
    assert.equal(state.startsAt, now + ROOM_RESUME_LEAD_MS);
  } finally {
    rooms.dispose();
    store.close();
  }
});

test('room seek rejects unknown-length and live videos without changing shared state', () => {
  for (const change of [{ live: true }, { duration: 0 }]) {
    const store = new Store(':memory:'),
      rooms = fixtureRadioOwner(new Rooms(store, () => 10000));
    try {
      rooms.import({
        code: 'TESTROOM',
        name: 'Clock',
        owner_hash: 'a'.repeat(64),
        state: {
          current: { ...video, ...change },
          queue: [],
          playing: false,
          position: 0,
          radio: false,
        },
        version: 1,
        updated_at: 10000,
        expires_at: 100000,
      });
      const before = rooms.snapshot('TESTROOM');
      assert.throws(
        () =>
          rooms.mutate('TESTROOM', {
            action: 'seek',
            position: 1,
            actorHash: 'a'.repeat(64),
            version: 1,
          }),
        /does not support seeking/,
      );
      assert.deepEqual(rooms.snapshot('TESTROOM'), before);
    } finally {
      rooms.dispose();
      store.close();
    }
  }
});

const seed = {
  ...video,
  id: 'seed1234567',
  title: 'Syn Cole - Feel Good | Future House | NCS - Copyright Free',
  artist: 'NCS',
  duration: 200,
};
const next = {
  ...video,
  id: 'next1234567',
  title: 'Other Artist - Synthetic Next | Future House',
  artist: 'NCS',
  duration: 200,
};
function setup() {
  const store = new Store(':memory:'),
    rooms = fixtureRadioOwner(new Rooms(store, () => 10000));
  rooms.import({
    code: 'TESTROOM',
    name: 'Synthetic room',
    owner_hash: 'a'.repeat(64),
    state: { current: seed, queue: [], position: 100, playing: true },
    version: 1,
    updated_at: 10000,
    expires_at: 100000,
  });
  return {
    store,
    rooms,
    input: { action: 'next', version: 1, actorHash: 'a'.repeat(64) },
  };
}

test('own-room radio continues an empty queue and retains its shared clock', async () => {
  const { store, rooms, input } = setup();
  try {
    rooms.search = async (query) => {
      assert.equal(query, 'future house audio -"Feel Good"');
      return [next];
    };
    const state = await rooms.control('TESTROOM', input);
    assert.equal(state.current?.id, next.id);
    assert.equal(state.radio, true);
    assert.equal(state.playing, true);
    assert.equal(state.startsAt, 11500);
    assert.equal(
      fixtureRadioOwner(new Rooms(store, () => 10000)).snapshot('TESTROOM').current?.id,
      next.id,
    );
    assert(!JSON.stringify(state).includes('ownerHash'));
    assert(!JSON.stringify(state).includes('radioHistory'));
  } finally {
    store.close();
  }
});

test('manual queue and radio-off preference take precedence without a lookup', async () => {
  for (const mode of ['manual', 'off']) {
    const { store, rooms, input } = setup();
    try {
      let calls = 0;
      rooms.search = async () => {
        calls++;
        return [next];
      };
      if (mode === 'manual') rooms.mutate('TESTROOM', { action: 'add', version: 1, video: next });
      else
        rooms.mutate('TESTROOM', {
          action: 'radio',
          version: 1,
          actorHash: input.actorHash,
          enabled: false,
        });
      const state = await rooms.control('TESTROOM', { ...input, version: 2 });
      assert.equal(calls, 0);
      assert.equal(state.current?.id, mode === 'manual' ? next.id : undefined);
      assert.equal(state.radio, mode === 'manual');
    } finally {
      store.close();
    }
  }
});

test('guest and stale room-radio requests cannot spend a provider lookup', async () => {
  const { store, rooms, input } = setup();
  try {
    let calls = 0;
    rooms.search = async () => {
      calls++;
      return [next];
    };
    await assert.rejects(rooms.control('TESTROOM', { ...input, actorHash: 'guest' }), /host/);
    await assert.rejects(rooms.control('TESTROOM', { ...input, version: 0 }), /changed/);
    assert.equal(calls, 0);
  } finally {
    store.close();
  }
});

test('a late own-room radio result cannot replace a newer queue or pause', async () => {
  for (const action of ['add', 'pause', 'radio']) {
    const { store, rooms, input } = setup(),
      pending = deferred<RoomVideo[]>();
    try {
      rooms.search = () => pending.promise;
      const result = rooms.control('TESTROOM', input);
      rooms.mutate('TESTROOM', {
        ...input,
        action,
        video: next,
        enabled: false,
      });
      pending.resolve([next]);
      await assert.rejects(result, /changed/);
      const state = rooms.snapshot('TESTROOM');
      assert.equal(state.current?.id, seed.id);
      if (action === 'add') assert.equal(state.queue[0]?.id, next.id);
      if (action === 'pause') assert.equal(state.playing, false);
      if (action === 'radio') assert.equal(state.radio, false);
    } finally {
      store.close();
    }
  }
});

test('shared room recommendation filters repeats, live and blocked videos', async () => {
  const blocked = { ...next, embeddable: false };
  assert.equal(
    await roomRecommendation(
      { current: seed, queue: [] },
      async () => [seed, blocked, { ...next, live: true }],
      undefined,
      fixtureRadioContent,
    ),
    null,
  );
  assert.equal(
    await roomRecommendation(
      { current: seed, queue: [], radioHistory: [next] },
      async () => [next],
      undefined,
      fixtureRadioContent,
    ),
    null,
  );
  const selected = await roomRecommendation(
    { current: seed, queue: [] },
    async () => [next],
    undefined,
    fixtureRadioContent,
  );
  assert.equal(selected?.id, next.id);
});

test('a failed own-room recommendation preserves the seed and can be retried', async () => {
  const { store, rooms, input } = setup();
  try {
    rooms.search = async () => {
      throw new Error('Synthetic provider failure');
    };
    await assert.rejects(rooms.control('TESTROOM', input), /Synthetic provider failure/);
    assert.equal(rooms.snapshot('TESTROOM').version, 1);
    assert.equal(rooms.snapshot('TESTROOM').current?.id, seed.id);
    rooms.search = async () => [next];
    assert.equal((await rooms.control('TESTROOM', input)).current?.id, next.id);
  } finally {
    store.close();
  }
});

test('clock advances without a host, once, and survives a restart', async () => {
  const store = new Store(':memory:');
  let now = 10000;
  let rooms = fixtureRadioOwner(new Rooms(store, () => now));
  try {
    rooms.import({
      code: 'TESTROOM',
      name: 'Clock',
      owner_hash: 'a'.repeat(64),
      state: {
        current: video,
        queue: [next],
        playing: true,
        position: 0,
        radio: false,
      },
      version: 1,
      updated_at: now,
      expires_at: 1000000,
    });
    now += 61000;
    await Promise.all([rooms.tick(), rooms.tick()]);
    assert.equal(rooms.snapshot('TESTROOM').current?.id, next.id);
    assert.equal(rooms.snapshot('TESTROOM').version, 2);
    rooms.dispose();
    rooms = fixtureRadioOwner(new Rooms(store, () => now));
    assert.equal(rooms.snapshot('TESTROOM').current?.id, next.id);
    now += 202000;
    await rooms.tick();
    assert.equal(rooms.snapshot('TESTROOM').current, null);
    assert.equal(rooms.snapshot('TESTROOM').playing, false);
  } finally {
    rooms.dispose();
    store.close();
  }
});
test('automatic radio cannot override a newer pause and failed radio ends cleanly', async () => {
  const store = new Store(':memory:');
  let now = 10000;
  const rooms = fixtureRadioOwner(new Rooms(store, () => now));
  try {
    rooms.import({
      code: 'TESTROOM',
      name: 'Clock',
      owner_hash: 'a'.repeat(64),
      state: { current: video, queue: [], playing: true, position: 0 },
      version: 1,
      updated_at: now,
      expires_at: 1000000,
    });
    const gate = deferred<RoomVideo[]>();
    rooms.search = () => gate.promise;
    now += 61000;
    const tick = rooms.tick();
    rooms.mutate('TESTROOM', {
      action: 'pause',
      version: 1,
      actorHash: 'a'.repeat(64),
    });
    gate.resolve([next]);
    await tick;
    assert.equal(rooms.snapshot('TESTROOM').playing, false);
    assert.equal(rooms.snapshot('TESTROOM').current?.id, video.id);
    rooms.mutate('TESTROOM', {
      action: 'play',
      version: 2,
      actorHash: 'a'.repeat(64),
    });
    rooms.search = async () => {
      throw Error('offline');
    };
    now += 2000;
    await rooms.tick();
    assert.equal(rooms.snapshot('TESTROOM').current, null);
  } finally {
    rooms.dispose();
    store.close();
  }
});
test('moderation, participant votes and queue undo never expose identities', () => {
  const { store, rooms, input } = setup();
  try {
    let version = 1;
    const act = (action: string, extra: Record<string, unknown> = {}, host = true) =>
      rooms.mutate('TESTROOM', {
        action,
        version: version++,
        actorHash: host ? input.actorHash : 'guest',
        ...extra,
      });
    act('approval', { enabled: true });
    const requested = act('add', { video: next, displayName: 'Synthetic guest' }, false);
    assert.equal(requested.queue.length, 0);
    assert.equal(requested.requests?.length, 1);
    assert.throws(
      () =>
        rooms.mutate('TESTROOM', {
          action: 'approve',
          videoId: next.id,
          version: 3,
          actorHash: 'guest',
        }),
      /host/,
    );
    act('approve', { videoId: next.id });
    assert.equal(rooms.snapshot('TESTROOM').queue[0].requestedBy, 'Synthetic guest');
    act('vote', { videoId: next.id, participantHash: 'b'.repeat(64) }, false);
    assert.equal(rooms.snapshot('TESTROOM').voteCounts?.[next.id], 1);
    assert(!JSON.stringify(rooms.snapshot('TESTROOM')).includes('b'.repeat(64)));
    act('vote', { videoId: next.id, participantHash: 'b'.repeat(64) }, false);
    assert.equal(rooms.snapshot('TESTROOM').voteCounts?.[next.id], 0);
    act('clear');
    act('undo');
    assert.equal(rooms.snapshot('TESTROOM').queue.length, 1);
    for (const actor of ['b', 'c', 'd'])
      act('skip-vote', { participantHash: actor.repeat(64) }, false);
    assert.equal(rooms.snapshot('TESTROOM').current?.id, next.id);
    assert.equal(rooms.snapshot('TESTROOM').skipVotes, 0);
  } finally {
    store.close();
  }
});

test('live events never disclose imported website access metadata', () => {
  const store = new Store(':memory:');
  const rooms = fixtureRadioOwner(new Rooms(store, () => 10000));
  try {
    rooms.import({
      code: 'TESTROOM',
      name: 'Private access',
      owner_hash: 'a'.repeat(64),
      state: {
        current: null,
        queue: [],
        playing: false,
        position: 0,
        cohostHashes: ['b'.repeat(64)],
        inviteHashes: ['c'.repeat(64)],
        transferHash: 'd'.repeat(64),
        engineOwnerHash: 'a'.repeat(64),
      },
      version: 1,
      updated_at: 10000,
      expires_at: 100000,
    });
    const payload = JSON.stringify(rooms.snapshot('TESTROOM'));
    for (const value of ['a', 'b', 'c', 'd']) assert(!payload.includes(value.repeat(64)));
  } finally {
    store.close();
  }
});

test('the third guest skip vote continues radio through the same revision guard', async () => {
  const { store, rooms } = setup();
  try {
    rooms.search = async () => [next];
    for (const [i, actor] of ['b', 'c', 'd'].entries())
      await rooms.control('TESTROOM', {
        action: 'skip-vote',
        version: i + 1,
        participantHash: actor.repeat(64),
        actorHash: 'guest',
      });
    assert.equal(rooms.snapshot('TESTROOM').current?.id, next.id);
    assert.equal(rooms.snapshot('TESTROOM').skipVotes, 0);
  } finally {
    store.close();
  }
});

test('undo preserves guest tracks added after the host cleared the queue', () => {
  const { store, rooms, input } = setup();
  try {
    rooms.mutate('TESTROOM', { action: 'add', video: next, version: 1 });
    rooms.mutate('TESTROOM', {
      action: 'clear',
      actorHash: input.actorHash,
      version: 2,
    });
    rooms.mutate('TESTROOM', {
      action: 'add',
      video: { ...next, id: 'more1234567' },
      version: 3,
    });
    const restored = rooms.mutate('TESTROOM', {
      action: 'undo',
      actorHash: input.actorHash,
      version: 4,
    });
    assert.deepEqual(
      restored.queue.map((v) => v.id),
      [next.id, 'more1234567'],
    );
  } finally {
    store.close();
  }
});

test('radio falls back to a second artist search and can restart after the last track ended', async () => {
  const { store, rooms, input } = setup();
  try {
    rooms.search = async () => [];
    await assert.rejects(rooms.control('TESTROOM', input), /Radio could not find/);
    const ended = rooms.mutate('TESTROOM', {
      ...input,
      version: rooms.snapshot('TESTROOM').version,
    });
    assert.equal(ended.current, null);
    const queries: string[] = [];
    rooms.search = async (query) => {
      queries.push(query);
      return queries.length === 1 ? [] : [next];
    };
    const resumed = await rooms.control('TESTROOM', {
      ...input,
      action: 'radio',
      enabled: true,
      version: ended.version,
    });
    assert.equal(resumed.current?.id, next.id);
    assert.equal(resumed.playing, true);
    assert.equal(queries.length, 3);
    assert.deepEqual(queries, [
      'future house audio -"Feel Good"',
      'Syn Cole music audio',
      'Other Artist "Synthetic Next" official music video',
    ]);
  } finally {
    store.close();
  }
});

test('radio queues the next song before the end, preserves the clock, and yields to manual choices', async () => {
  const store = new Store(':memory:');
  let now = 10000,
    searches = 0;
  const rooms = fixtureRadioOwner(new Rooms(store, () => now));
  rooms.import({
    code: 'TESTROOM',
    name: 'Preview radio',
    owner_hash: 'a'.repeat(64),
    state: { current: seed, queue: [], position: 169, playing: true },
    version: 1,
    updated_at: now,
    expires_at: 100000,
  });
  rooms.search = async () => {
    searches++;
    return [next];
  };
  try {
    await rooms.tick();
    assert.equal(searches, 3);
    now += 1000;
    await rooms.tick();
    const prepared = rooms.snapshot('TESTROOM');
    assert.equal(prepared.current?.id, seed.id);
    assert.equal(prepared.position, 170);
    assert.equal(prepared.queue[0]?.id, next.id);
    assert.equal(prepared.queue[0]?.radio, true);
    await rooms.tick();
    assert.equal(searches, 3);
    now += 30000;
    await rooms.tick();
    assert.equal(rooms.snapshot('TESTROOM').current?.id, next.id);
    assert.equal(searches, 3, 'the bounded pools are already resolved before transition');
  } finally {
    rooms.dispose();
    store.close();
  }
});

test('House room prefetch fills the queue on the first playing tick without waiting for the tail', async () => {
  const store = new Store(':memory:');
  let now = 10000;
  const rooms = fixtureRadioOwner(new Rooms(store, () => now));
  const original = {
    ...seed,
    title: 'SAM WAITIN - AFTERMATH | House | NCS - Copyright Free Music',
    artist: 'NoCopyrightSounds',
  };
  const fresh = { ...next, title: 'Other Artist - Synthetic Next | House' };
  rooms.import({
    code: 'TESTROOM',
    name: 'Early House radio',
    owner_hash: 'a'.repeat(64),
    state: { current: original, queue: [], position: 0, playing: true },
    version: 1,
    updated_at: now,
    expires_at: 100000,
  });
  let searches = 0;
  rooms.search = async (query) => {
    searches++;
    return query.startsWith('house audio') ? [fresh] : [];
  };
  try {
    await rooms.tick();
    const queued = rooms.snapshot('TESTROOM');
    assert.equal(queued.current?.id, original.id);
    assert.equal(queued.position, 0);
    assert.equal(queued.playing, true);
    assert.deepEqual(
      queued.queue.map((song) => song.id),
      [fresh.id],
    );
    assert.equal(searches, 4, 'one refinement, two discovery pools and one optional format lookup');
    now += 1000;
    await rooms.tick();
    assert.equal(searches, 4, 'a prepared song suppresses repeated discovery');
    assert.equal(rooms.snapshot('TESTROOM').position, 1);
  } finally {
    rooms.dispose();
    store.close();
  }
});

test('turning radio off removes its prepared track while an ordinary addition preserves queue order', async () => {
  for (const action of ['radio', 'add']) {
    const { rooms, store } = setup();
    try {
      const prepared = rooms.mutate(
        'TESTROOM',
        { action: 'radio-prefetch', version: 1, actorHash: 'a'.repeat(64) },
        next,
      );
      assert.equal(prepared.queue.length, 1);
      const manual = { ...video, id: 'manual12345' };
      const result = rooms.mutate('TESTROOM', {
        action,
        enabled: false,
        video: manual,
        version: prepared.version,
        actorHash: 'a'.repeat(64),
      });
      assert.deepEqual(
        result.queue.map((v) => v.id),
        action === 'add' ? [next.id, manual.id] : [],
      );
    } finally {
      store.close();
    }
  }
});

test('a removed radio suggestion is not immediately recommended again', async () => {
  const { rooms, store } = setup();
  try {
    const prepared = rooms.mutate(
      'TESTROOM',
      { action: 'radio-prefetch', version: 1, actorHash: 'a'.repeat(64) },
      next,
    );
    const removed = rooms.mutate('TESTROOM', {
      action: 'remove',
      videoId: next.id,
      version: prepared.version,
      actorHash: 'a'.repeat(64),
    });
    rooms.search = async () => [next];
    const retried = await rooms.control('TESTROOM', {
      action: 'radio-prefetch',
      version: removed.version,
      actorHash: 'a'.repeat(64),
    });
    assert.equal(retried.queue.length, 0);
  } finally {
    store.close();
  }
});

test('untagged radio seeds can learn genre from the same recording and cross artists', async () => {
  const plain = { ...seed, title: 'Syn Cole - Feel Good' };
  const queries: string[] = [];
  const result = await roomRecommendation(
    { current: plain, queue: [] },
    async (query) => {
      queries.push(query);
      return queries.length === 1 ? [seed] : [next];
    },
    undefined,
    fixtureRadioContent,
  );
  assert.equal(result?.id, next.id);
  assert(queries[1].startsWith('future house'));
});

test('skip shares an in-flight radio lookup and takes priority over prefetch', async () => {
  const { rooms, store, input } = setup();
  const gate = deferred<RoomVideo[]>();
  let calls = 0;
  rooms.search = async () => {
    calls++;
    return gate.promise;
  };
  try {
    const preload = rooms.control('TESTROOM', { ...input, action: 'radio-prefetch' });
    const skip = rooms.control('TESTROOM', input);
    gate.resolve([next]);
    await preload;
    const result = await skip;
    assert.equal(result.current?.id, next.id);
    assert.equal(result.queue.length, 0);
    assert.equal(calls, 3);
  } finally {
    store.close();
  }
});
test('the last skip vote joins a prefetch on its way instead of losing to it', async () => {
  const { rooms, store, input } = setup();
  const gate = deferred<RoomVideo[]>();
  rooms.search = () => gate.promise;
  rooms.devices = () => 1;
  try {
    const preload = rooms.control('TESTROOM', { ...input, action: 'radio-prefetch' });
    const skip = rooms.control('TESTROOM', {
      action: 'skip-vote',
      version: 1,
      participantHash: 'b'.repeat(64),
      actorHash: 'guest',
    });
    gate.resolve([next]);
    await preload;
    assert.equal((await skip).current?.id, next.id);
  } finally {
    rooms.dispose();
    store.close();
  }
});
test('an unsuccessful early skip keeps the current song and allows retry', async () => {
  const { rooms, store, input } = setup();
  try {
    rooms.search = async () => [];
    await assert.rejects(rooms.control('TESTROOM', input), /Radio could not find/);
    assert.equal(rooms.snapshot('TESTROOM').current?.id, seed.id);
    assert.equal(rooms.snapshot('TESTROOM').playing, true);
    rooms.search = async () => [next];
    assert.equal(
      (await rooms.control('TESTROOM', { ...input, version: rooms.snapshot('TESTROOM').version }))
        .current?.id,
      next.id,
    );
  } finally {
    store.close();
  }
});

for (const skipFirst of [false, true])
  test(`empty shared radio lookup persists backoff (skip first: ${skipFirst})`, async () => {
    const store = new Store(':memory:');
    let now = 10000,
      calls = 0;
    const rooms = fixtureRadioOwner(new Rooms(store, () => now));
    rooms.import({
      code: 'TESTROOM',
      name: 'Cooldown',
      owner_hash: 'a'.repeat(64),
      state: { current: seed, queue: [], position: 10, playing: true },
      version: 1,
      updated_at: now,
      expires_at: 100000,
    });
    const gate = deferred<RoomVideo[]>();
    rooms.search = async () => {
      calls++;
      return gate.promise;
    };
    const input = { action: 'next', version: 1, actorHash: 'a'.repeat(64) };
    try {
      let tick, skip;
      if (skipFirst) {
        skip = rooms.control('TESTROOM', input);
        tick = rooms.tick();
      } else {
        tick = rooms.tick();
        skip = rooms.control('TESTROOM', input);
      }
      const rejection = assert.rejects(
        skip,
        (error) => error instanceof Error && 'status' in error && error.status === 422,
      );
      gate.resolve([]);
      await Promise.all([tick, rejection]);
      assert.equal(calls, 2, 'one shared lookup with its two search queries');
      assert.equal(rooms.snapshot('TESTROOM').current?.id, seed.id);
      assert.equal(rooms.snapshot('TESTROOM').playing, true);
      const recovered = fixtureRadioOwner(new Rooms(store, () => now));
      recovered.search = rooms.search;
      for (let i = 0; i < 29; i++) {
        now += 500;
        await recovered.tick();
      }
      assert.equal(calls, 2, 'persisted cooldown survives reload and repeated 500ms ticks');
      now += 500;
      await recovered.tick();
      assert.equal(calls, 4, 'radio retries when the 15 second cooldown expires');
      recovered.dispose();
    } finally {
      rooms.dispose();
      store.close();
    }
  });

test('retrying radio during playback prepares a song without restarting the shared clock', async () => {
  const { store, rooms, input } = setup();
  try {
    const room = rooms.load('TESTROOM');
    room.state.playbackKey = 'same-playback';
    room.state.startsAt = 9000;
    rooms.save(room);
    rooms.search = async () => [next];
    const retried = await rooms.control('TESTROOM', { ...input, action: 'radio', enabled: true });
    assert.equal(retried.current?.id, seed.id);
    assert.equal(retried.position, 100);
    assert.equal(retried.playbackKey, 'same-playback');
    assert.equal(retried.startsAt, 9000);
    assert.equal(retried.playing, true);
    assert.deepEqual(
      retried.queue.map((video) => video.id),
      [next.id],
    );
  } finally {
    rooms.dispose();
    store.close();
  }
});

test('an empty current-track radio retry reports an actionable failure and persists backoff', async () => {
  const { store, rooms, input } = setup();
  let calls = 0;
  try {
    rooms.search = async () => {
      calls++;
      return [];
    };
    await assert.rejects(
      rooms.control('TESTROOM', { ...input, action: 'radio', enabled: true }),
      (error) =>
        error instanceof Error &&
        'status' in error &&
        error.status === 422 &&
        /Try radio again/.test(error.message),
    );
    const saved = rooms.load('TESTROOM');
    assert.equal(saved.state.current?.id, seed.id);
    assert.equal(saved.state.position, 100);
    assert.equal(saved.state.playing, true);
    assert.equal(saved.state.radioRetryAt, 25000);
    assert.equal(saved.version, 2);
    await rooms.tick();
    assert.equal(
      calls,
      2,
      'the failed explicit retry cannot immediately trigger an automatic retry',
    );
    rooms.search = async () => [next];
    const recovered = await rooms.control('TESTROOM', {
      ...input,
      action: 'radio',
      enabled: true,
      version: saved.version,
    });
    assert.equal(recovered.queue[0]?.id, next.id);
  } finally {
    rooms.dispose();
    store.close();
  }
});

test('current-track radio retry rejects guests and stale callers before searching', async () => {
  const { store, rooms, input } = setup();
  try {
    rooms.search = async () => {
      assert.fail('unauthorized retry spent a search');
    };
    for (const change of [{ actorHash: 'guest' }, { version: 0 }])
      await assert.rejects(
        rooms.control('TESTROOM', { ...input, ...change, action: 'radio', enabled: true }),
        (error) =>
          error instanceof Error && 'status' in error && [403, 409].includes(Number(error.status)),
      );
  } finally {
    rooms.dispose();
    store.close();
  }
});

for (const winner of ['add', 'radio'])
  test(`a late radio retry cannot override a newer ${winner} command`, async () => {
    const { store, rooms, input } = setup();
    const gate = deferred<RoomVideo[]>();
    try {
      rooms.search = async () => gate.promise;
      const pending = rooms.control('TESTROOM', { ...input, action: 'radio', enabled: true });
      const rejected = assert.rejects(
        pending,
        (error) => error instanceof Error && 'status' in error && error.status === 409,
      );
      rooms.mutate('TESTROOM', { ...input, action: winner, enabled: false, video: next });
      gate.resolve([next]);
      await rejected;
      const current = rooms.snapshot('TESTROOM');
      assert.equal(current.current?.id, seed.id);
      assert.equal(current.radio, winner !== 'radio');
      assert.deepEqual(
        current.queue.map((video) => video.id),
        winner === 'add' ? [next.id] : [],
      );
    } finally {
      rooms.dispose();
      store.close();
    }
  });

test('native receipt history is bounded and a restarted epoch rejects old command identities', () => {
  const store = new Store(':memory:'),
    rooms = fixtureRadioOwner(new Rooms(store, () => 10000));
  try {
    rooms.import({
      code: 'TESTROOM',
      name: 'Test',
      owner_hash: 'a'.repeat(64),
      state: { current: video, queue: [], position: 0, playing: true },
      version: 1,
      updated_at: 10000,
      expires_at: 100000,
    });
    const commands = Array.from({ length: 33 }, (_, i) => ({
      action: 'seek',
      position: 10,
      version: i + 1,
      actorHash: 'a'.repeat(64),
      commandId: crypto.randomUUID(),
      syncEpoch: rooms.epoch,
    }));
    for (const command of commands) rooms.mutate('TESTROOM', command);
    assert.equal(rooms.mutate('TESTROOM', commands.at(-1)!).version, 34);
    assert.throws(() => rooms.mutate('TESTROOM', commands[0]), { status: 409 });
    const published = JSON.stringify(rooms.snapshot('TESTROOM'));
    assert.equal(published.includes('commandReceipts'), false);
    assert.equal(published.includes('a'.repeat(64)), false);
    for (const commandId of ['too-short', 'x'.repeat(1000)])
      assert.throws(() => rooms.mutate('TESTROOM', { ...commands[0], version: 34, commandId }), {
        status: 400,
      });
    const restarted = fixtureRadioOwner(new Rooms(store, () => 10000));
    try {
      assert.throws(() => restarted.mutate('TESTROOM', { ...commands.at(-1)!, version: 34 }), {
        status: 409,
      });
      assert.equal(restarted.snapshot('TESTROOM').version, 34);
    } finally {
      restarted.dispose();
    }
  } finally {
    rooms.dispose();
    store.close();
  }
});

test('votes order the queue only when the host wants it, and radio stays last', () => {
  const store = new Store(':memory:');
  const rooms = fixtureRadioOwner(new Rooms(store, () => 10000));
  const host = 'a'.repeat(64);
  const song = (id: string, radio = false) => ({ ...video, id, title: id, radio });
  try {
    rooms.import({
      code: 'TESTROOM',
      name: 'Test',
      owner_hash: host,
      state: {
        current: video,
        queue: [song('aaaaaaaaaaa'), song('bbbbbbbbbbb'), song('ccccccccccc')],
        playing: false,
        position: 0,
        radio: false,
      },
      version: 1,
      updated_at: 10000,
      expires_at: 100000,
    });
    let version = 1;
    const act = (input: Record<string, unknown>, who = 'b') => {
      const room = rooms.mutate('TESTROOM', { ...input, version, participantHash: who.repeat(64) });
      version = room.version;
      return room.queue.map((track) => track.id[0]).join('');
    };
    assert.equal(act({ action: 'vote', videoId: 'ccccccccccc' }), 'abc');
    assert.throws(() => act({ action: 'vote-order', enabled: true }), /host/);
    assert.equal(act({ action: 'vote-order', enabled: true, actorHash: host }), 'cab');
    act({ action: 'vote', videoId: 'bbbbbbbbbbb' });
    assert.equal(act({ action: 'vote', videoId: 'bbbbbbbbbbb' }, 'd'), 'bca');
    assert.equal(
      act({ action: 'add', video: song('ddddddddddd') }),
      'bcad',
      'a new song waits last',
    );
    assert.equal(rooms.snapshot('TESTROOM').voteOrder, true);
    // What the host places stays there, whatever the guests vote for.
    act({ action: 'move', videoId: 'ddddddddddd', to: 0, actorHash: host });
    assert.equal(act({ action: 'vote', videoId: 'aaaaaaaaaaa' }), 'dbca');
    assert.equal(act({ action: 'vote', videoId: 'aaaaaaaaaaa' }, 'e'), 'dbac');
    assert(!JSON.stringify(rooms.snapshot('TESTROOM')).includes('b'.repeat(64)));
  } finally {
    rooms.dispose();
    store.close();
  }
});

test('the votes a skip needs follow the devices in the room, and never pass three', () => {
  const needed = [undefined, 0, 1, 2, 3, 4, 5, 10, 200].map((devices) => skipVotesNeeded(devices));
  assert.deepEqual(needed, [3, 3, 1, 2, 2, 3, 3, 3, 3]);
});

test('two people can skip together, and a request cannot say how many they are', async () => {
  const { store, rooms } = setup();
  let devices = 2;
  const vote = (actor: string, extra = {}) =>
    rooms.control('TESTROOM', {
      action: 'skip-vote',
      version: rooms.snapshot('TESTROOM').version,
      participantHash: actor.repeat(64),
      actorHash: 'guest',
      ...extra,
    });
  try {
    rooms.devices = () => devices;
    rooms.search = async () => [next];
    assert.equal(rooms.snapshot('TESTROOM').skipVotesNeeded, 2);
    const first = await vote('b', { devices: 1, viewers: 1, skipVotesNeeded: 1 });
    assert.equal(first.current?.id, seed.id);
    assert.equal(first.skipVotes, 1);
    assert.equal((await vote('b')).skipVotes, 0, 'a vote can be taken back');
    await vote('b');
    // The last vote finds the next song although the queue is empty.
    const skipped = await vote('c');
    assert.equal(skipped.current?.id, next.id);
    assert.equal(skipped.skipVotes, 0);

    devices = 4;
    assert.equal(rooms.snapshot('TESTROOM').skipVotesNeeded, 3);
    await vote('b');
    await vote('c');
    assert.equal(rooms.snapshot('TESTROOM').current?.id, next.id);
    // Two have left. Nobody skips by leaving, but one press is enough now.
    devices = 2;
    assert.equal(rooms.snapshot('TESTROOM').skipVotes, 2);
    rooms.search = async () => [
      { ...next, id: 'third000001', title: 'Third Artist - Third Song | Future House' },
    ];
    assert.equal((await vote('b')).current?.id, 'third000001');
  } finally {
    rooms.dispose();
    store.close();
  }
});

test('a skip vote that radio cannot follow keeps the song, as the host sees it too', async () => {
  const { store, rooms } = setup();
  try {
    rooms.devices = () => 1;
    rooms.search = async () => [];
    await assert.rejects(
      rooms.control('TESTROOM', {
        action: 'skip-vote',
        version: 1,
        participantHash: 'b'.repeat(64),
        actorHash: 'guest',
      }),
      /Radio could not find/,
    );
    assert.equal(rooms.snapshot('TESTROOM').current?.id, seed.id);
    assert.equal(rooms.snapshot('TESTROOM').playing, true);
  } finally {
    rooms.dispose();
    store.close();
  }
});

test('adding and voting need no current revision, and every other action does', () => {
  const { store, rooms, input } = setup();
  const guest = { actorHash: 'guest', participantHash: 'b'.repeat(64), version: 1 };
  const song = (id: string) => ({ ...next, id });
  const refused = (work: () => unknown, status: number) =>
    assert.throws(work, (error: { status?: number }) => error.status === status);
  try {
    // Two people press in the same second, and both saw the same room.
    rooms.mutate('TESTROOM', { ...input, action: 'add', video: song('first000001') });
    rooms.mutate('TESTROOM', { ...guest, action: 'add', video: song('second00001') });
    rooms.mutate('TESTROOM', { ...guest, action: 'vote', videoId: 'second00001' });
    const state = rooms.snapshot('TESTROOM');
    assert.deepEqual(
      state.queue.map((track) => track.id),
      ['first000001', 'second00001'],
    );
    assert.equal(state.voteCounts?.second00001, 1);
    assert.equal(state.version, 4);
    // The room as it is now still decides.
    refused(
      () => rooms.mutate('TESTROOM', { ...guest, action: 'add', video: song('first000001') }),
      409,
    );
    refused(
      () => rooms.mutate('TESTROOM', { ...guest, action: 'vote', videoId: 'removed0001' }),
      409,
    );
    for (const action of ['pause', 'play', 'seek', 'next', 'remove', 'move', 'clear', 'undo'])
      refused(
        () => rooms.mutate('TESTROOM', { ...input, action, videoId: 'first000001', to: 1 }),
        409,
      );
    refused(() => rooms.mutate('TESTROOM', { ...guest, action: 'skip-vote' }), 409);
    rooms.mutate('TESTROOM', { ...input, action: 'approval', enabled: true, version: 4 });
    rooms.mutate('TESTROOM', { ...guest, action: 'add', video: song('waiting0001') });
    assert.equal(rooms.snapshot('TESTROOM').queue.length, 2);
    assert.equal(rooms.snapshot('TESTROOM').requests?.length, 1);
    for (let i = 3; i < 50; i++)
      rooms.mutate('TESTROOM', {
        ...input,
        action: 'add',
        video: song(`many${String(i).padStart(7, '0')}`),
      });
    refused(
      () => rooms.mutate('TESTROOM', { ...input, action: 'add', video: song('toomany0001') }),
      400,
    );
  } finally {
    rooms.dispose();
    store.close();
  }
});

test('a start waits for the slowest device, and the full time for an unknown one', () => {
  assert.equal(roomStartLead([]), ROOM_START_LEAD_MS);
  assert.equal(roomStartLead([200, null]), ROOM_START_LEAD_MS);
  assert.equal(roomStartLead([5000]), ROOM_START_LEAD_MS);
  assert.equal(roomStartLead([100, 700]), 1050);
  assert.equal(roomStartLead([0]), 600);
  for (const value of [null, '', '-1', '1e3', '12345']) assert.equal(readRoomLead(value), null);
  assert.equal(readRoomLead('480'), 480);
});

test('many rooms ending together each move on once, with one timer each', async (t) => {
  const store = new Store(':memory:');
  const rooms = fixtureRadioOwner(new Rooms(store));
  const codes = Array.from({ length: 12 }, (_, i) => `TESTRM${String(i).padStart(2, '0')}`);
  try {
    for (const [i, code] of codes.entries())
      rooms.import({
        code,
        name: 'Test',
        owner_hash: 'a'.repeat(64),
        state: {
          current: video,
          queue: [{ ...video, id: 'bbbbbbbbbbb' }],
          playing: true,
          position: 59.95 - i * 0.02,
          radio: false,
        },
        version: 1,
        updated_at: Date.now(),
        expires_at: Date.now() + 60000,
      });
    const ticks = t.mock.method(rooms, 'tick');
    let moved = 0;
    const all = new Promise<void>((resolve) => {
      rooms.on('change', () => {
        if (++moved === codes.length) resolve();
      });
    });
    await rooms.tick();
    await all;
    assert.equal(ticks.mock.callCount(), 1);
    for (const code of codes) assert.equal(rooms.snapshot(code).version, 2);
  } finally {
    rooms.dispose();
    store.close();
  }
});

test('a song that ends between two checks is followed at once', async () => {
  const store = new Store(':memory:');
  const rooms = fixtureRadioOwner(new Rooms(store));
  const next = { ...video, id: 'bbbbbbbbbbb' };
  try {
    rooms.import({
      code: 'TESTROOM',
      name: 'Test',
      owner_hash: 'a'.repeat(64),
      state: { current: video, queue: [next], playing: true, position: 59.9, radio: false },
      version: 1,
      updated_at: Date.now(),
      expires_at: Date.now() + 60000,
    });
    const changed = new Promise<void>((resolve) => {
      rooms.once('change', () => resolve());
    });
    await rooms.tick();
    assert.equal(rooms.snapshot('TESTROOM').current?.id, video.id);
    await changed;
    assert.equal(rooms.snapshot('TESTROOM').current?.id, next.id);
  } finally {
    rooms.dispose();
    store.close();
  }
});
