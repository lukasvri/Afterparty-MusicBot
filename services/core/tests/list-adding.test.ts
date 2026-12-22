import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Commands } from '../src/commands.ts';
import { Engine } from '../src/engine.ts';
import { Providers } from '../src/providers.ts';
import { Store } from '../src/store.ts';
import type { Track } from '../src/types.ts';
import { deferred } from './deferred.ts';

const song = (id: string, extra: Partial<Track> = {}): Track => ({
  id,
  entryId: 'entry-' + id,
  title: id,
  artist: 'Aster',
  source: 'youtube',
  duration: 200,
  image: '',
  live: false,
  embeddable: true,
  ...extra,
});
function fixture() {
  const store = new Store(':memory:'),
    providers = new Providers(store, {}),
    engine = new Engine(store, providers, {
      onIdle: null,
      onError: null,
      play() {},
      pause() {},
      resume() {},
      stop() {},
      duration: () => 0,
      advancing: () => true,
      buffering: () => false,
    }),
    rest = deferred<Track[]>();
  clearInterval(engine.timer);
  engine.connected = true;
  engine.ensureRadio = async () => {};
  engine.prepare = async () => new Promise(() => {});
  // A list whose first song is known long before the others.
  providers.resolve = async (_query, _start, _signal, onList) => {
    onList?.first?.(song('one'));
    const tracks = await rest.promise;
    onList?.skipped?.(2, 3);
    return tracks;
  };
  return {
    engine,
    commands: new Commands(engine),
    rest,
    // Everything that is asked for, playing or waiting.
    order: () => [...(engine.current ? [engine.current] : []), ...engine.queue].map((t) => t.id),
    close() {
      engine.close();
      store.close();
    },
  };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

test('the first song of a long list plays while the others are still being matched', async () => {
  const f = fixture();
  try {
    let radio = 0;
    f.engine.ensureRadio = async () => void radio++;
    const adding = f.commands.add('list', 'listener');
    await settle();
    assert.deepEqual(f.order(), ['one']);
    // Radio would put its own song between the first and the second of the list.
    f.engine.tick();
    assert.equal(radio, 0);
    f.rest.resolve([song('one'), song('two'), song('three')]);
    assert.equal(await adding, 3);
    assert.equal(f.engine.lastMissing, 2);
    assert.equal(f.engine.lastUnchecked, 3);
    assert.deepEqual(f.order(), ['one', 'two', 'three']);
    assert.equal(f.engine.queue.find((track) => track.id === 'two')?.requestedBy, 'listener');
    f.engine.tick();
    assert.equal(radio, 1);
  } finally {
    f.close();
  }
});

test('a stop while a list is matched also keeps the rest of it out', async () => {
  const f = fixture();
  try {
    const adding = f.commands.add('list');
    await settle();
    f.engine.stop();
    f.rest.resolve([song('one'), song('two')]);
    await assert.rejects(adding, /stopped before the search/);
    assert.deepEqual(f.order(), []);
  } finally {
    f.close();
  }
});

test('a list does not start early when it is shuffled or music already plays', async () => {
  for (const busy of [true, false]) {
    const f = fixture();
    try {
      if (busy) f.engine.current = song('playing');
      const before = f.order(),
        adding = f.commands.add('list', 'listener', { shuffle: !busy });
      await settle();
      assert.deepEqual(f.order(), before);
      f.rest.resolve([song('one'), song('two')]);
      assert.equal(await adding, 2);
      assert.deepEqual(new Set(f.order()), new Set([...before, 'one', 'two']));
    } finally {
      f.close();
    }
  }
});
