import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Commands } from '../src/commands.ts';
import { Engine } from '../src/engine.ts';
import { Providers } from '../src/providers.ts';
import { Store } from '../src/store.ts';
import type { Sink } from '../src/audio.ts';
import type { Track } from '../src/types.ts';

const song: Track = {
  id: 'abcdefghijk',
  entryId: 'held-song',
  title: 'Song',
  artist: 'Artist',
  image: '',
  duration: 300,
  live: false,
  embeddable: true,
  source: 'youtube',
};
/** Runs each step in a new process life: another engine on the same database file. */
async function lives(...steps: ((core: { engine: Engine; commands: Commands }) => unknown)[]) {
  const dir = mkdtempSync(join(tmpdir(), 'afterparty-restart-'));
  try {
    for (const step of steps) {
      const store = new Store(join(dir, 'core.sqlite'));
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
      try {
        await step({ engine, commands });
      } finally {
        // As after a crash: nothing gets the chance to save on the way out.
        commands.close();
        store.close();
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const play = (engine: Engine) => {
  engine.connected = true;
  engine.current = song;
  engine.segments = [{ track: song, startFrame: 0, offset: 42 }];
};
const sound = ({ volume, loop, loopQueue }: Engine) => ({ volume, loop, loopQueue });
const usual = { volume: 100, loop: false, loopQueue: false };

test('a restart brings back the volume and repeat with the song, also when changed in a pause', async () => {
  await lives(
    async ({ engine, commands }) => {
      play(engine);
      engine.pause();
      await commands.execute({ action: 'loop-queue', value: true });
      await commands.execute({ action: 'loop' });
      await commands.execute({ action: 'volume', value: 25 });
    },
    ({ engine }) => {
      assert.deepEqual(sound(engine), { volume: 25, loop: true, loopQueue: true });
      assert.equal(engine.queue[0].entryId, song.entryId);
      assert.equal(engine.queue[0].offset, 42);
    },
  );
});

test('a choice made while the song waits for its voice channel survives the restart as well', async () => {
  await lives(
    ({ engine }) => {
      play(engine);
      engine.suspend();
      engine.setVolume(30);
    },
    // Nobody has started the bot again yet.
    ({ engine }) => {
      assert.equal(engine.volume, 30);
      engine.setVolume(35);
    },
    ({ engine }) => {
      assert.equal(engine.volume, 35);
      assert.equal(engine.queue[0].offset, 42);
    },
  );
});

test('after a stop the next start uses the default volume and no repeat', async () => {
  await lives(
    async ({ engine, commands }) => {
      engine.setSettings({ defaultVolume: 60 });
      play(engine);
      await commands.execute({ action: 'volume', value: 25 });
      await commands.execute({ action: 'loop-queue', value: true });
      await commands.execute({ action: 'stop' });
      engine.setVolume(20);
    },
    ({ engine }) => assert.deepEqual(sound(engine), { ...usual, volume: 60 }),
  );
});

test('a saved song from before this version, or with a broken value, gets the ordinary sound', async () => {
  await lives(
    ({ engine }) => engine.store.set('recovery', { track: song, position: 42, paused: false }),
    ({ engine }) => {
      assert.deepEqual(sound(engine), usual);
      assert.equal(engine.queue[0].offset, 42);
      engine.store.set('recovery', { track: song, position: 42, paused: false, volume: 900 });
    },
    ({ engine }) => assert.deepEqual(sound(engine), usual),
  );
});
