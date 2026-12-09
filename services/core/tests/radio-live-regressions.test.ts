// Regressions found by running radio chains against the live catalog and search.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixtureRadioContent } from './radio-content-fixture.ts';
import { selectRadio } from '../src/radio-pipeline.ts';
import { sameRadioRecording } from '../src/radio.ts';
import { Recommendations } from '../src/recommendations.ts';
import { Store } from '../src/store.ts';
import type { Track } from '../src/types.ts';

let identifier = 0;
const upload = (artist: string, title: string, extra: Partial<Track> = {}): Track => ({
  id: 'live' + String(++identifier).padStart(7, '0'),
  entryId: 'live-' + identifier,
  title,
  artist,
  duration: 200,
  image: '',
  live: false,
  embeddable: true,
  source: 'youtube',
  music: true,
  genres: [],
  ...extra,
});

test('a catalog lead artist matches an upload that credits every artist', () => {
  const song = { artist: 'Kygo', title: 'Born To Be Yours', duration: 200 };
  const expected = upload('Kygo - Topic', song.title, { catalog: song });
  assert(
    sameRadioRecording(
      expected,
      upload('TheGoodVibe', 'Kygo & Imagine Dragons - Born to be Yours'),
    ),
  );
  assert(
    sameRadioRecording(
      expected,
      upload('KygoVEVO', 'Kygo, Imagine Dragons - Born To Be Yours (Official Audio)'),
    ),
  );
  assert(!sameRadioRecording(expected, upload('Someone', 'Kygomania - Born To Be Yours')));
});

test('Deezer confirms a song whose artist was renamed or is credited with others', async () => {
  const requests: string[] = [];
  const request = (async (input: URL) => {
    requests.push(input.pathname + input.search);
    if (input.pathname === '/search')
      return Response.json({
        data: [{ id: 1, title: 'Gunerius', duration: 200, artist: { id: 9, name: 'Karpe' } }],
      });
    if (input.pathname === '/artist/9/radio')
      return Response.json({
        data: [{ id: 2, title: 'Spring', duration: 200, artist: { id: 5, name: 'Cezinando' } }],
      });
    if (input.pathname === '/artist/9/top')
      return Response.json({
        data: [{ id: 3, title: 'PAF', duration: 200, artist: { id: 9, name: 'Karpe' } }],
      });
    return new Response(null, { status: 404 });
  }) as typeof fetch;
  const store = new Store(':memory:');
  try {
    const recommendations = new Recommendations(store, request);
    const seed = upload('KARPE', 'Karpe Diem - Gunerius (Offisiell video)');
    assert.deepEqual(
      (await recommendations.similar(seed)).map((song) => `${song.artist} - ${song.title}`),
      ['Cezinando - Spring'],
    );
    // Without a song title to confirm it, a different artist name is not enough.
    assert.deepEqual(await recommendations.topTracks(seed), []);
    assert(!requests.includes('/artist/9/top?limit=25'));
  } finally {
    store.close();
  }
});

test('radio skips copyright-free library uploads and songs named after the genre', async () => {
  const seed = upload('KygoOfficialVEVO', 'Kygo - Firestone (Official Video)', {
    genres: ['tropical house'],
  });
  const library = upload(
    'NoCopyrightSounds',
    'Diviners - Tropic Love | Tropical House | NCS - Copyright Free Music',
    {
      genres: ['tropical house'],
    },
  );
  const named = upload('Electrónic - Topic', 'Tropical House', { genres: ['tropical house'] });
  const real = upload('FelixJaehnVEVO', "Felix Jaehn - Ain't Nobody (Official Video)", {
    genres: ['tropical house'],
  });
  const selected = await selectRadio({
    seed,
    recent: [],
    excluded: [],
    requireEmbeddable: true,
    search: async () => [library, named, real],
    verifyContent: fixtureRadioContent,
  });
  assert.equal(selected.track?.id, real.id);
});

test('a catalog song without an acceptable upload is not retried on the next pick', async () => {
  const seed = upload('Kygo - Topic', 'Firestone', {
    catalog: { artist: 'Kygo', title: 'Firestone', duration: 200 },
  });
  const matched: string[] = [];
  const unplayableSongs = new Set<string>();
  const pick = () =>
    selectRadio({
      seed,
      recent: [],
      excluded: [],
      requireEmbeddable: true,
      search: async () => [],
      similar: async () => [
        { artist: 'Ghost', title: 'Missing', duration: 200 },
        { artist: 'Real', title: 'Found', duration: 200 },
      ],
      match: async (song) => {
        matched.push(song.title);
        return song.title === 'Missing'
          ? upload('Someone', 'Another Artist - Another Song')
          : upload('Real - Topic', 'Found', { catalog: song });
      },
      unplayableSongs,
      verifyContent: fixtureRadioContent,
    });
  assert.equal((await pick()).track?.title, 'Found');
  matched.length = 0;
  await pick();
  assert(!matched.includes('Missing'), 'the failed song is skipped');
});
