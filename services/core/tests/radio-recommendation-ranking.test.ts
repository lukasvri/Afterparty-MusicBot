import { fixtureRadioContent, fixtureRadioOwner } from './radio-content-fixture.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { selectRadio, RADIO_LIMITS, type RadioInput } from '../src/radio-pipeline.ts';
import { roomRecommendation } from '../src/room-radio.ts';
import { Recommendations } from '../src/recommendations.ts';
import { deezerCatalog } from './deezer-catalog-fixture.ts';
import { Store } from '../src/store.ts';
import { Providers } from '../src/providers.ts';
import { createRecommendationRanking, favoriteRecording } from '../src/recommendation-ranking.ts';
import { normalized } from '../src/matching.ts';
import { radioArtist } from '../src/radio.ts';
import type { CatalogSong } from '../src/matching.ts';
import type { Track } from '../src/types.ts';

const track = (id: string, artist: string, title: string, extra: Partial<Track> = {}): Track => ({
  id,
  entryId: id,
  title: `${artist} - ${title}`,
  artist: `${artist} - Topic`,
  duration: 210,
  source: 'youtube',
  music: true,
  live: false,
  embeddable: true,
  image: '',
  genres: ['deep house'],
  ...extra,
});
const seed = track('seed0000001', 'Aster', 'Opening');
const input = (extra: Partial<RadioInput> = {}): RadioInput => ({
  seed,
  recent: [],
  excluded: [],
  requireEmbeddable: true,
  search: async () => [],
  ...extra,
});
const song = (artist: string, title: string): CatalogSong => ({ artist, title, duration: 210 });

test('radio hydrates distinct artists within the existing three-match budget instead of exhausting one artist', async () => {
  const descriptors = [
    song('Beryl', 'First'),
    song('Beryl', 'Second'),
    song('Beryl', 'Third'),
    song('Cedar', 'Style Conflict'),
    song('Drift', 'Fresh Evening'),
  ];
  const before = structuredClone(descriptors),
    attempted: string[] = [];
  const selected = await selectRadio({
    ...input({
      similar: async () => descriptors,
      match: async (descriptor) => {
        attempted.push(descriptor.artist);
        if (descriptor.artist === 'Beryl') throw Error('synthetic unavailable recording');
        return track(`matched000${attempted.length}`, descriptor.artist, descriptor.title, {
          catalog: descriptor,
          genres: descriptor.artist === 'Cedar' ? ['tech house'] : ['deep house'],
        });
      },
      topTracks: async () => {
        assert.fail('a usable similar recording leaves recovery unused');
      },
    }),
    verifyContent: fixtureRadioContent,
  });
  assert.deepEqual(attempted, ['Beryl', 'Cedar', 'Drift']);
  assert.equal(selected.track?.title, 'Drift - Fresh Evening');
  assert.equal(selected.source, 'catalog');
  assert.equal(selected.diagnostic.catalogMatches, RADIO_LIMITS.similarMatches);
  assert.equal(selected.diagnostic.rejected.style, 1);
  assert.equal(selected.diagnostic.failedCatalogMatches, 1);
  assert.deepEqual(descriptors, before, 'ranking never reorders or changes caller metadata');
});

test('a diverse descriptor beyond an initial seed-artist run participates without adding hydration calls', async () => {
  const descriptors = [
    song('Aster', 'First'),
    song('Aster', 'Second'),
    song('Aster', 'Third'),
    song('Cedar', 'Morning'),
  ];
  const attempted: string[] = [];
  const selected = await selectRadio({
    ...input({
      similar: async () => descriptors,
      match: async (descriptor) => {
        attempted.push(descriptor.artist);
        return track(`matched000${attempted.length}`, descriptor.artist, descriptor.title, {
          catalog: descriptor,
        });
      },
    }),
    verifyContent: fixtureRadioContent,
  });
  assert.deepEqual(attempted, ['Cedar', 'Aster', 'Aster']);
  assert.equal(selected.track?.title, 'Cedar - Morning');
  assert.equal(selected.diagnostic.catalogMatches, 3);
});

test('Core policy and room adapter prefer an older equal-frequency artist over the immediately previous artist', async () => {
  const history = [
    track('heard000001', 'Beryl', 'Earlier'),
    track('heard000002', 'Cedar', 'Earlier'),
    track('heard000003', 'Drift', 'Earlier'),
  ];
  const current = track('heard000004', 'Elm', 'Earlier', {
    radio: true,
    radioContentChecked: 1 as const,
  });
  const repeated = track('repeat00001', 'Elm', 'Next'),
    varied = track('varied00001', 'Beryl', 'Next');
  const search = async () => [repeated, varied];
  const selected = await selectRadio({
    ...input({ recent: [...history, current], search }),
    verifyContent: fixtureRadioContent,
  });
  const state = { current, radioSeed: seed, history, queue: [], radio: true },
    before = structuredClone(state);
  const room = await roomRecommendation(state, search, () => {}, fixtureRadioContent);
  assert.equal(selected.track?.id, varied.id);
  assert.equal(room?.id, varied.id);
  assert.deepEqual(state, before);
  const onlySafeFallback = await selectRadio({
    ...input({ recent: [...history, current], search: async () => [repeated] }),
    verifyContent: fixtureRadioContent,
  });
  assert.equal(
    onlySafeFallback.track?.id,
    repeated.id,
    'cooldown is a preference, never a new dead-end gate',
  );
});

test('a longer exposure tie-breaker prevents stable provider order from starving eligible artists', () => {
  const artists = Array.from(
    { length: 8 },
    (_, index) => `Artist ${String.fromCharCode(65 + index)}`,
  );
  const simulate = (extended: boolean) => {
    const history: Track[] = [];
    for (let round = 0; round < 24; round++) {
      const pool = artists.map((artist, index) => ({
        track: track(
          `next${String(round * artists.length + index).padStart(7, '0')}`,
          artist,
          `Song ${round}`,
        ),
        related: false,
        index,
      }));
      if (extended) pool.sort(createRecommendationRanking(seed, history).compare);
      else {
        // Previous policy: last-five frequency, two-song cooldown, then stable provider order.
        const recent = history.slice(-5).map((item) => normalized(radioArtist(item)));
        const frequency = (artist: string) =>
          recent.filter((item) => item === normalized(artist)).length * 2;
        const cooldown = (artist: string) =>
          Number(recent.at(-1) === normalized(artist)) * 2 +
          Number(recent.at(-2) === normalized(artist));
        pool.sort(
          (a, b) =>
            frequency(radioArtist(a.track)) - frequency(radioArtist(b.track)) ||
            cooldown(radioArtist(a.track)) - cooldown(radioArtist(b.track)) ||
            a.index - b.index,
        );
      }
      history.push(pool[0].track);
    }
    return history.map((item) => radioArtist(item));
  };
  const previous = simulate(false),
    current = simulate(true);
  assert.equal(
    new Set(previous).size,
    6,
    'the unchanged first two artists outside the six-track loop never played',
  );
  assert.equal(new Set(current).size, 8, 'all equally eligible artists get a turn');
  assert.equal(
    new Set(current.slice(0, artists.length)).size,
    8,
    'each artist plays in the first rotation',
  );
  for (const artist of artists) {
    const plays = current.filter((item) => item === artist).length;
    assert(
      plays >= 2 && plays <= 4,
      'bounded exposure balances turns without promising exact quotas',
    );
  }
  assert.deepEqual(
    simulate(true),
    current,
    'selection remains deterministic without random exploration',
  );
});

test('radio explores a less exposed safe artist with the same bounded discovery budget and original seed', async () => {
  const recent = Array.from({ length: 6 }, (_, index) =>
    track(
      `heard${String(index).padStart(6, '0')}`,
      `Artist ${String.fromCharCode(65 + index)}`,
      'Earlier',
    ),
  );
  const before = structuredClone(recent),
    original = structuredClone(seed);
  const repeated = track('repeat00001', 'Artist A', 'New Song');
  const fresh = track('newart00001', 'Artist G', 'New Song');
  const queries: string[] = [];
  const result = await selectRadio({
    ...input({
      recent,
      favorites: ['Artist A - New Song'],
      search: async (query) => {
        queries.push(query);
        return query.endsWith('official music video') ? [] : [repeated, fresh];
      },
    }),
    verifyContent: fixtureRadioContent,
  });
  assert.equal(
    result.track?.id,
    fresh.id,
    'a fully cooled-down favorite cannot hide an equally safe unheard artist',
  );
  assert.equal(result.track?.radioRelatedTo, seed.id);
  assert.equal(result.diagnostic.searches, RADIO_LIMITS.discoverySearches);
  assert.equal(result.diagnostic.catalogMatches, 0);
  assert.equal(
    queries.length,
    RADIO_LIMITS.discoverySearches + 1,
    'only the existing optional format lookup is added',
  );
  assert.deepEqual(recent, before);
  assert.deepEqual(seed, original);
  const otherRoom = await selectRadio({
    ...input({ search: async () => [repeated, fresh] }),
    verifyContent: fixtureRadioContent,
  });
  assert.equal(
    otherRoom.track?.id,
    repeated.id,
    'another room without this exposure history keeps its own ranking',
  );
});

test('favorites match complete artist/title identity and cannot buy incompatible genre or recording proof', async () => {
  const short = track('short000001', 'Cedar', 'Night');
  const homonym = track('other000001', 'Drift', 'Midnight');
  const favorite = track('favor000001', 'Beryl', 'Midnight');
  const selected = await selectRadio({
    ...input({ favorites: ['BÉRYL - Midnight'], search: async () => [short, homonym, favorite] }),
    verifyContent: fixtureRadioContent,
  });
  assert.equal(selected.track?.id, favorite.id);
  const unnamedArtist = {
    ...short,
    id: 'unnamed0001',
    title: 'Night',
    artist: 'Unverified Upload Channel',
  };
  const titleOnly = await selectRadio({
    ...input({ favorites: ['Night'], search: async () => [homonym, unnamedArtist] }),
    verifyContent: fixtureRadioContent,
  });
  assert.equal(
    titleOnly.track?.id,
    homonym.id,
    'a missing artist cannot turn a title-only name into favorite proof',
  );
  const conflict = await selectRadio({
    ...input({
      favorites: ['Beryl - Midnight'],
      search: async () => [{ ...favorite, genres: ['tech house'], radioRelatedTo: seed.id }, short],
    }),
    verifyContent: fixtureRadioContent,
  });
  assert.equal(conflict.track?.id, short.id);
  assert(conflict.diagnostic.rejected.style > 0);
  const mismatch = await selectRadio({
    ...input({
      favorites: ['Beryl - Midnight'],
      similar: async () => [song('Beryl', 'Midnight')],
      match: async (descriptor) =>
        track('spoof000001', 'Unrelated', 'Different', { catalog: descriptor }),
      search: async () => [short],
    }),
    verifyContent: fixtureRadioContent,
  });
  assert.equal(mismatch.track?.id, short.id);
  assert.equal(mismatch.diagnostic.rejected['catalog-match'], 1);
});

test('catalog ranking ignores malformed descriptor fields and copies away untrusted nested proof before matching', async () => {
  const attempted: CatalogSong[] = [];
  const supplied = [
    null,
    { ...song('Beryl', 'Bad'), artist: 'Bad\nArtist' },
    { ...song('Beryl', 'Bad'), duration: NaN },
    { ...song('Beryl', 'Bad'), title: 'x'.repeat(321) },
    { ...song('Beryl', 'Production tutorial') },
    {
      ...song('Beryl', 'Morning'),
      providerUrl: 'https://secret.example',
      radioRelatedTo: seed.id,
      nested: { token: 'secret' },
    },
  ];
  const selected = await selectRadio({
    ...input({
      similar: async () => supplied as CatalogSong[],
      match: async (descriptor) => {
        attempted.push(descriptor);
        return track('valid000001', descriptor.artist, descriptor.title, { catalog: descriptor });
      },
    }),
    verifyContent: fixtureRadioContent,
  });
  assert.deepEqual(attempted, [song('Beryl', 'Morning')]);
  assert.equal(selected.track?.id, 'valid000001');
  assert(!JSON.stringify(selected.diagnostic).includes('secret'));
});

test('the catalog canonicalizes bounded metadata and deduplicates artist/title identities before caching', async () => {
  const store = new Store(':memory:');
  let calls = 0;
  try {
    const recommendations = new Recommendations(
      store,
      deezerCatalog(
        seed,
        {
          radio: [
            { title: 'Morning', artist: ' Beryl ', nested: { token: 'private' } } as never,
            { title: 'MÓRNING', artist: 'BERYL' },
            { title: 'Bad\nTitle', artist: 'Beryl' },
            { title: 'Oversize', artist: 'x'.repeat(201) },
          ],
        },
        (url) => {
          if (url.pathname.endsWith('/radio')) calls++;
        },
      ),
    );
    const first = await recommendations.similar(seed);
    assert.deepEqual(first, [{ title: 'Morning', artist: 'Beryl', duration: 200 }]);
    first[0].artist = 'Changed';
    assert.deepEqual(await recommendations.similar(seed), [
      { title: 'Morning', artist: 'Beryl', duration: 200 },
    ]);
    assert.equal(calls, 1);
    const cacheKey = 'radio-catalog:v5:' + JSON.stringify(['similar', 'Aster', 'Opening']);
    store.set(cacheKey, {
      at: Date.now(),
      songs: [{ ...song('Beryl', 'Cached'), nested: { token: 'private' } }],
    });
    assert.deepEqual(await recommendations.similar(seed), [song('Beryl', 'Cached')]);
    assert.equal(calls, 1);
    store.set(cacheKey, {
      at: Date.now(),
      songs: [{ ...song('Beryl', 'Cached'), artist: 'Bad\nArtist' }],
    });
    assert.deepEqual(await recommendations.similar(seed), [
      { title: 'Morning', artist: 'Beryl', duration: 200 },
    ]);
    assert.equal(calls, 2);
  } finally {
    store.close();
  }
});

test('actual stored favorites use their recording query despite title-only or custom names, without cross-guild sharing', async (t) => {
  t.mock.method(console, 'info', () => {});
  const midnight = track('night000001', 'Cedar', 'Midnight'),
    homonym = track('other000001', 'Drift', 'Night');
  const favorite = track('favor000001', 'Beryl', 'Night');
  for (const name of ['Night', 'Custom favorite label']) {
    const store = new Store(':memory:'),
      otherStore = new Store(':memory:');
    try {
      store.favorite('synthetic-user', name, `https://www.youtube.com/watch?v=${favorite.id}`);
      const providers = fixtureRadioOwner(new Providers(store, {})),
        other = fixtureRadioOwner(new Providers(otherStore, {}));
      providers.search = other.search = async () => [midnight, homonym, favorite];
      assert.equal((await providers.radio(seed, []))?.id, favorite.id);
      assert.equal(
        (await other.radio(seed, []))?.id,
        midnight.id,
        'one guild store cannot influence another',
      );
      assert.equal(
        (await providers.radio(seed, [favorite.id]))?.id,
        midnight.id,
        'a favorite cannot override excluded IDs',
      );
      providers.search = async () => [{ ...favorite, genres: ['tech house'] }, midnight];
      assert.equal(
        (await providers.radio(seed, []))?.id,
        midnight.id,
        'favorite recording identity cannot override genre',
      );
      providers.search = async () => [
        { ...favorite, title: 'Aster - Night', artist: 'Aster - Topic' },
        midnight,
      ];
      assert.equal(
        (await providers.radio(seed, []))?.id,
        midnight.id,
        'genre-safe artist diversity remains ahead of favorites',
      );
    } finally {
      store.close();
      otherStore.close();
    }
  }
});

test('favorite identities are source qualified and reject arbitrary queries, lookalike hosts and short-link expansion', async () => {
  const id = 'favor000001';
  for (const query of [
    `https://www.youtube.com/watch?v=${id}&t=12`,
    `https://youtu.be/${id}`,
    `https://music.youtube.com/watch?v=${id}`,
    id,
  ])
    assert.deepEqual(favoriteRecording(query), { source: 'youtube', id });
  assert.deepEqual(favoriteRecording('https://www.soundcloud.com/beryl/night/?si=tracking#t=5'), {
    source: 'soundcloud',
    url: 'https://soundcloud.com/beryl/night',
  });
  for (const query of [
    'Night',
    'https://youtube.com.evil.test/watch?v=' + id,
    'http://youtube.com/watch?v=' + id,
    'https://user:secret@youtube.com/watch?v=' + id,
    'https://youtube.com:8443/watch?v=' + id,
    'https://on.soundcloud.com/unknown',
    'https://soundcloud.com/beryl/sets/collection',
    'https://soundcloud.com/search/sounds',
  ])
    assert.equal(favoriteRecording(query), null);
  const youtube = track(id, 'Beryl', 'Night'),
    soundcloud = {
      ...youtube,
      source: 'soundcloud' as const,
      url: 'https://soundcloud.com/beryl/night',
    };
  const yt = await selectRadio({
    ...input({
      requireEmbeddable: false,
      favoriteRecordings: [{ source: 'youtube', id }],
      search: async () => [soundcloud, youtube],
    }),
    verifyContent: fixtureRadioContent,
  });
  assert.equal(yt.track?.source, 'youtube');
  const sc = await selectRadio({
    ...input({
      requireEmbeddable: false,
      favoriteRecordings: [{ source: 'soundcloud', url: 'https://soundcloud.com/beryl/night' }],
      search: async () => [youtube, soundcloud],
    }),
    verifyContent: fixtureRadioContent,
  });
  assert.equal(sc.track?.source, 'soundcloud');
});

test('an artist that is skipped again and again stays away, also when everybody shares a genre', async () => {
  const names = ['Alesso', 'Hardwell', 'Kygo', 'Zedd', 'Galantis', 'Kaskade', 'Afrojack', 'Oliver'];
  for (const genres of [['deep house'], []])
    for (const size of [3, 4, 5, 8]) {
      const pool = names.slice(0, size).flatMap((artist, index) =>
        Array.from({ length: 16 }, (_, tune) =>
          track(
            `t${index}${String(tune).padStart(9, '0')}`,
            artist,
            `Tune ${'abcdefghijklmnop'[tune]}`,
            {
              genres,
            },
          ),
        ),
      );
      const recent: Track[] = [],
        skipped: Track[] = [];
      for (let pick = 0; pick < 24; pick++) {
        const { track: next } = await selectRadio({
          ...input({
            seed: { ...seed, genres },
            recent: [...recent],
            skipped,
            mix: async (_, eligible) => pool.filter(eligible),
          }),
          verifyContent: fixtureRadioContent,
        });
        assert(next, `${size} artists, pick ${pick}`);
        recent.push(next);
        if (radioArtist(next) === 'Hardwell') skipped.push(next);
      }
      assert(skipped.length <= 2, `${skipped.length} of 24 with ${size} artists, ${genres}`);
    }
  // The skipped artist can still play when there is nobody else.
  const only = track('only0000001', 'Hardwell', 'Last');
  const heard = ['one', 'two', 'three'].map((name) =>
    track(`${name}00000000`.slice(0, 11), 'Hardwell', name),
  );
  const { track: last } = await selectRadio({
    ...input({ recent: heard, skipped: heard, search: async () => [only] }),
    verifyContent: fixtureRadioContent,
  });
  assert.equal(last?.id, only.id);
});
