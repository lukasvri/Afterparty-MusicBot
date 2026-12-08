import { fixtureRadioContent } from './radio-content-fixture.ts';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { roomRecommendation } from '../src/room-radio.ts';
import type { RoomVideo } from '../src/protocol.ts';
import type { Track } from '../src/types.ts';

beforeEach(() =>
  mock.method(globalThis, 'fetch', async () => {
    assert.fail('No live providers in room radio tests');
  }),
);
afterEach(() => mock.restoreAll());

const video = (id: string, title: string, artist: string): RoomVideo & Track => ({
  id,
  entryId: id,
  title,
  artist,
  duration: 210,
  image: '',
  live: false,
  embeddable: true,
  source: 'youtube',
  music: true,
});
const seed = { ...video('seed0000001', 'Aster - Opening (Official Audio)', 'Aster'), radio: false };
const sameArtist = video('aster000002', 'Aster - Second Song (Official Audio)', 'Aster');
const related = video('cedar000001', 'Cedar - Evening (Official Audio)', 'Cedar');
const search = async () => [sameArtist];

test('room radio without related-song data can only stay on the seed artist', async () => {
  const next = await roomRecommendation(
    { current: seed, queue: [] },
    search,
    () => {},
    fixtureRadioContent,
  );
  assert.equal(next?.id, sameArtist.id);
});

test('room radio uses the related-song catalog to move to another artist', async () => {
  const song = { title: 'Evening', artist: 'Cedar', duration: 210 };
  const asked: string[] = [];
  const next = await roomRecommendation(
    { current: seed, queue: [] },
    search,
    () => {},
    fixtureRadioContent,
    {
      similar: async (original) => {
        asked.push(original.title);
        return [song];
      },
      match: async () => ({ ...related, catalog: song }),
    },
  );
  assert.deepEqual(asked, [seed.title]);
  assert.equal(next?.id, related.id);
  assert.equal(next?.radioRelatedTo, seed.id);
});

test('room radio never takes an AI-generated catalog match', async () => {
  const song = { title: 'Evening', artist: 'Cedar', duration: 210 };
  const next = await roomRecommendation(
    { current: seed, queue: [] },
    async () => [],
    () => {},
    fixtureRadioContent,
    {
      similar: async () => [song],
      match: async () => ({ ...related, aiGenerated: true, catalog: song }),
    },
  );
  assert.equal(next, null);
});
