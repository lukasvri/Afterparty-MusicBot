// Production radio retried the same unplayable catalog songs on every pick, so it
// stayed on one artist until nothing was left. These cover the real matcher's
// behavior: it throws when no upload fits.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixtureRadioContent } from './radio-content-fixture.ts';
import { Providers } from '../src/providers.ts';
import { selectRadio, type RadioInput } from '../src/radio-pipeline.ts';
import { roomRecommendation } from '../src/room-radio.ts';
import { radioSongMatcher, sameRadioRecording, sameRadioSong } from '../src/radio.ts';
import { Store } from '../src/store.ts';
import { NoMatchError, UserError, type Track } from '../src/types.ts';

let identifier = 0;
const upload = (artist: string, title: string, extra: Partial<Track> = {}): Track => ({
  id: 'unpl' + String(++identifier).padStart(7, '0'),
  entryId: 'unpl-' + identifier,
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
const seed = upload('Aster - Topic', 'Opening', {
  catalog: { artist: 'Aster', title: 'Opening', duration: 200 },
});
const catalog = ['Birch', 'Cedar', 'Dahlia', 'Elm', 'Fern'].map((artist) => ({
  artist,
  title: `${artist} Song`,
  duration: 200,
}));
const input = (extra: Partial<RadioInput>): RadioInput => ({
  seed,
  recent: [],
  excluded: [],
  requireEmbeddable: true,
  search: async () => [upload('AsterVEVO', 'Aster - Another Song')],
  similar: async () => catalog,
  unplayableSongs: new Set(),
  verifyContent: fixtureRadioContent,
  ...extra,
});

test('songs the matcher cannot find make room for new catalog songs on the next pick', async () => {
  const attempted: string[] = [];
  const shared = input({
    match: async (song) => {
      attempted.push(song.artist);
      if (song.artist !== 'Elm') throw new NoMatchError('no upload');
      return upload('Elm - Topic', song.title, { catalog: song });
    },
  });
  const first = await selectRadio(shared);
  assert.equal(first.source, 'artist');
  assert.deepEqual(attempted, ['Birch', 'Cedar', 'Dahlia']);
  // A clear "no such upload" is an answer, not a provider failure.
  assert.equal(first.diagnostic.failedCatalogMatches, 0);
  assert.equal(first.diagnostic.rejected['catalog-match'], 3);
  assert.equal(first.diagnostic.stages.catalog, 'filtered');
  attempted.length = 0;
  const second = await selectRadio(shared);
  assert.equal(second.source, 'catalog');
  assert.equal(second.track?.artist, 'Elm - Topic');
  assert(!attempted.some((artist) => ['Birch', 'Cedar', 'Dahlia'].includes(artist)));
});

test('a temporary provider failure is retried on the next pick', async () => {
  let available = false;
  const shared = input({
    similar: async () => catalog.slice(0, 1),
    match: async (song) => {
      if (!available) throw new UserError('busy', 503);
      return upload('Birch - Topic', song.title, { catalog: song });
    },
  });
  const failed = await selectRadio(shared);
  assert.equal(failed.diagnostic.failedCatalogMatches, 1);
  assert.equal(shared.unplayableSongs?.size, 0);
  available = true;
  assert.equal((await selectRadio(shared)).track?.artist, 'Birch - Topic');
});

test('during an outage radio tries other songs before repeating the failed ones', async () => {
  const attempted: string[] = [];
  const shared = input({
    deferredSongs: new Set(),
    match: async (song) => {
      attempted.push(song.artist);
      throw new UserError('busy', 503);
    },
  });
  for (let pick = 0; pick < 2; pick++) await selectRadio(shared);
  assert.deepEqual(attempted, ['Birch', 'Cedar', 'Dahlia', 'Elm', 'Fern', 'Birch']);
  assert.equal(shared.unplayableSongs?.size, 0);
});

const withProviders = async (run: (providers: Providers) => Promise<void>) => {
  const store = new Store(':memory:');
  try {
    await run(new Providers(store, {}));
  } finally {
    store.close();
  }
};

test('website room radio also moves past songs without an upload', () =>
  withProviders(async (providers) => {
    const asked: string[] = [];
    providers.search = async (query) => {
      asked.push(query);
      return [];
    };
    providers.recommendations.similar = async () => catalog;
    providers.recommendations.topTracks = async () => [];
    const pick = () =>
      roomRecommendation(
        { current: { ...seed, radio: false }, queue: [] },
        async () => [],
        () => {},
        fixtureRadioContent,
        providers.radioCatalog(),
      );
    await pick();
    assert(asked.some((query) => query.includes('Birch')));
    asked.length = 0;
    await pick();
    assert(!asked.some((query) => query.includes('Birch')));
    assert(asked.some((query) => query.includes('Elm')));
  }));

test('radio takes the upload its own recording check accepts over a closer-scoring one', () =>
  withProviders(async (providers) => {
    const song = { artist: 'Birch', title: 'Toxic Pony', duration: 198 };
    const mashup = upload('Birch Music', 'Other Star x Birch - Toxic Pony', { duration: 198 });
    const right = upload('Lyrics Channel', 'Birch - Toxic Pony (Lyrics)', { duration: 199 });
    providers.search = async () => [mashup, right];
    providers.video = async (ids) => [mashup, right].filter((track) => ids.includes(track.id));
    const { match } = providers.radioCatalog();
    assert.equal((await match!(song)).id, right.id);
    assert.equal((await match!(song)).id, right.id, 'the cached answer is the same upload');
    // Imports keep the closest score, and neither path changes the other's cache.
    assert.equal((await providers.matchSong(song)).id, mashup.id);
    assert.equal((await match!(song)).id, right.id);
  }));

test('a match without any fitting upload is reported as a definitive answer', () =>
  withProviders(async (providers) => {
    providers.search = async () => [upload('Someone', 'Something Else')];
    await assert.rejects(providers.matchSong(catalog[0]), (error: unknown) => {
      assert(error instanceof NoMatchError);
      assert.equal(error.status, 400);
      return true;
    });
  }));

test('an upload that could not be checked is not proof that the song is missing', () =>
  withProviders(async (providers) => {
    const right = upload('Birch - Topic', 'Birch Song');
    let available = false;
    providers.youtube = async () => {
      throw new UserError('quota', 429);
    };
    providers.extract = async (args) => {
      if (args.includes('--flat-playlist')) return { entries: [{ id: right.id }] };
      if (!available) throw new UserError('busy', 503);
      return { id: right.id, title: right.title, uploader: right.artist, duration: 200 };
    };
    const { match } = providers.radioCatalog();
    await assert.rejects(match!(catalog[0]), (error: unknown) => {
      assert(error instanceof UserError);
      assert(!(error instanceof NoMatchError));
      return true;
    });
    available = true;
    assert.equal((await match!(catalog[0])).id, right.id);
  }));

test('radio searches by title when the ISRC only finds an upload it would reject', () =>
  withProviders(async (providers) => {
    const song = { artist: 'Birch', title: 'Toxic Pony', duration: 198, isrc: 'USABC1234567' };
    const mashup = upload('Birch Music', 'Other Star x Birch - Toxic Pony', { duration: 198 });
    const right = upload('Lyrics Channel', 'Birch - Toxic Pony (Lyrics)', { duration: 199 });
    providers.search = async (query) => (query.includes(song.isrc) ? [mashup] : [mashup, right]);
    assert.equal((await providers.radioCatalog().match!(song)).id, right.id);
  }));

test('a version named after a featured artist stays a different recording', () => {
  const plain = upload('Label', 'Birch - Drown feat. Clint Cane');
  const mix = (name: string) => upload('Label', `Birch - Drown feat. Clint Cane - ${name}`);
  assert(!sameRadioRecording(plain, mix('Club Mix')));
  assert(!sameRadioRecording(plain, mix('Nightcore')));
  assert(!sameRadioRecording(mix('Tiesto Remix'), mix('Guetta Remix')));
});

test('a featured artist named before the song title is the same credit', () => {
  const song = { artist: 'Birch', title: 'Drown (feat. Clint Cane)', duration: 200 };
  const expected = upload('Birch - Topic', song.title, { catalog: song });
  assert(
    sameRadioRecording(
      expected,
      upload('Birch', 'Birch feat. Clint Cane - Drown (Official Video)'),
    ),
  );
  assert(
    !sameRadioRecording(
      expected,
      upload('Birch', 'Birch feat. Someone Else - Drown (Official Video)'),
    ),
  );
});

test('the indexed song matcher agrees with pairwise comparison', () => {
  const known = [
    seed,
    upload('Birch - Topic', 'Rain (Remix)'),
    upload('Label', 'Cedar & Elm - Evening (Official Audio)'),
    upload('Beatles', 'The Beatles - Something'),
  ];
  const matches = radioSongMatcher(known);
  for (const track of [
    ...known,
    upload('Cedar - Topic', 'Evening'),
    upload('Birch - Topic', 'Rain'),
    upload('Fern - Topic', 'Rain'),
    upload('Beatles', 'Beatles - Something'),
    upload('Aster - Topic', 'Closing'),
  ])
    assert.equal(
      matches(track),
      known.some((item) => sameRadioSong(item, track)),
      track.title,
    );
});

test('a long history is read a fixed number of times, not once per catalog song', async () => {
  const reads = async (songs: number) => {
    let count = 0;
    const recent = Array.from({ length: 100 }, (_, index) => {
      const track = upload(`History ${index} - Topic`, `Past ${index}`);
      const title = track.title;
      Object.defineProperty(track, 'title', { enumerable: true, get: () => (count++, title) });
      return track;
    });
    await selectRadio(
      input({
        recent,
        similar: async (_seed, alreadyKnown) => {
          const found = Array.from({ length: songs }, (_, index) => ({
            artist: `Artist ${index}`,
            title: `Song ${index}`,
            duration: 200,
          }));
          found.forEach(alreadyKnown);
          return found;
        },
        match: async () => {
          throw new NoMatchError('no upload');
        },
      }),
    );
    return count;
  };
  assert.equal(await reads(50), await reads(5));
});
