import { fixtureRadioContent } from './radio-content-fixture.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { roomRecommendation } from '../src/room-radio.ts';
import { changeRoom, publicPlayback, type RoomPlayback } from '../src/room-state.ts';
import type { RoomVideo } from '../src/protocol.ts';
import type { Track } from '../src/types.ts';

const HOUR = 3600000;
const video = (id: string, artist: string, title: string, genres: string[] = []): RoomVideo => ({
  id,
  title: `${artist} - ${title} (Official Audio)`,
  artist,
  image: '',
  duration: 200,
  live: false,
  embeddable: true,
  music: true,
  genres,
});
const radio = (id: string, artist = 'Hardwell') => ({
  ...video(id, artist, 'Tune ' + id),
  radio: true,
});
const playing = (current: RoomVideo, more: Partial<RoomPlayback> = {}): RoomPlayback => ({
  current,
  queue: [{ ...video('manual00001', 'Aster', 'Chosen'), radio: false }],
  playing: true,
  position: 0,
  ...more,
});
const next = (state: RoomPlayback, position: number, extra: Record<string, unknown> = {}) =>
  changeRoom(state, { action: 'next', now: HOUR, ...extra }, true, position);

test('radio in a room learns which artist people skip, with and without a shared genre', async () => {
  const names = ['Alesso', 'Hardwell', 'Kygo', 'Zedd', 'Galantis', 'Kaskade', 'Afrojack', 'Oliver'];
  for (const genres of [['deep house'], []])
    for (const size of [3, 4, 5, 8]) {
      const pool = names
        .slice(0, size)
        .flatMap((artist, index) =>
          Array.from({ length: 16 }, (_, tune) =>
            video(
              `t${index}${String(tune).padStart(9, '0')}`,
              artist,
              `Tune ${'abcdefghijklmnop'[tune]}`,
              genres,
            ),
          ),
        );
      let state: RoomPlayback = {
        current: { ...video('seed0000001', 'Avicii', 'Opening', genres), radio: false },
        queue: [],
        playing: true,
        position: 0,
      };
      let now = HOUR,
        heard = 0;
      for (let pick = 0; pick < 24; pick++) {
        const recommended = await roomRecommendation(
          state,
          async () => [],
          () => {},
          fixtureRadioContent,
          { mix: async (_, eligible) => (pool as unknown as Track[]).filter(eligible) },
          now,
        );
        assert(recommended, `${size} artists, pick ${pick}`);
        const disliked = state.current!.artist === 'Hardwell';
        now += disliked ? 30000 : 200000;
        state = changeRoom(state, { action: 'next', now }, true, disliked ? 30 : 200, recommended);
        if (state.current!.artist === 'Hardwell') heard++;
      }
      assert(heard <= 2, `${heard} of 24 with ${size} artists, genres ${genres}`);
    }
});

test('only a radio song that a person stops early counts as skipped', () => {
  const song = radio('disliked001');
  const learned = (state: RoomPlayback) => state.radioSkips?.map((skip) => skip.track.id);
  assert.deepEqual(learned(next(playing(song), 30)), ['disliked001']);
  assert.equal(learned(next(playing(song), 2)), undefined, 'the first seconds');
  assert.equal(learned(next(playing(song), 150)), undefined, 'most of it was heard');
  assert.equal(learned(next(playing(song), 200)), undefined, 'it ended by itself');
  assert.equal(
    learned(next(playing(song), 30, { unplayable: true })),
    undefined,
    'it never played',
  );
  assert.equal(learned(next(playing({ ...song, radio: false }), 30)), undefined, 'a chosen song');
  const vote = (state: RoomPlayback, actor: string) =>
    changeRoom(
      state,
      { action: 'skip-vote', participantHash: actor.repeat(64), devices: 2, now: HOUR },
      false,
      30,
    );
  const once = vote(playing(song), 'b');
  assert.equal(learned(once), undefined, 'one of two votes');
  assert.deepEqual(learned(vote(once, 'c')), ['disliked001']);
});

test('what a room skipped stays private, survives a restart and stays small', () => {
  let state = playing(radio('disliked000'));
  for (let i = 1; i <= 60; i++) {
    const queue = [radio(`disliked${String(i).padStart(3, '0')}`)];
    state = next({ ...JSON.parse(JSON.stringify(state)), queue: [] }, 30, { now: HOUR + i });
    state.current = queue[0];
    state.playing = true;
  }
  assert.equal(state.radioSkips?.length, 40);
  assert.equal(state.radioSkips?.at(-1)?.track.id, 'disliked059');
  assert(JSON.stringify(state.radioSkips).length < 12000);
  const visible = JSON.stringify(publicPlayback({ ...state, history: [] }));
  assert(!visible.includes('radioSkips') && !visible.includes('disliked059'));
});

test('a skip is forgotten after a day', async () => {
  const skips = ['Hardwell', 'Hardwell', 'Hardwell'].map((artist, i) => ({
    track: radio(`old0000000${i}`, artist),
    at: HOUR,
  }));
  const pool = [
    video('hardwell001', 'Hardwell', 'New song'),
    video('kygo0000001', 'Kygo', 'New song'),
  ];
  const pick = (now: number) =>
    roomRecommendation(
      {
        current: { ...video('seed0000001', 'Avicii', 'Opening'), radio: false },
        queue: [],
        radioSkips: skips,
      },
      async () => [],
      () => {},
      fixtureRadioContent,
      { mix: async (_, eligible) => (pool as unknown as Track[]).filter(eligible) },
      now,
    );
  assert.equal((await pick(2 * HOUR))?.artist, 'Kygo');
  assert.equal((await pick(26 * HOUR))?.artist, 'Hardwell');
});
