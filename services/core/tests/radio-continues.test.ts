// Radio that goes silent although playable songs exist: every case here happened in
// simulated sessions with the real engine.
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { selectConcertRadio } from '../src/concert-radio.ts';
import { DiscordBot } from '../src/discord.ts';
import { Engine } from '../src/engine.ts';
import { Providers } from '../src/providers.ts';
import { selectRadio, type RadioInput } from '../src/radio-pipeline.ts';
import { sameRadioSong } from '../src/radio.ts';
import { Store } from '../src/store.ts';
import type { Track } from '../src/types.ts';
import { deferred } from './deferred.ts';
import { fixtureRadioContent } from './radio-content-fixture.ts';

let number = 0;
const upload = (artist: string, title: string, extra: Partial<Track> = {}): Track => {
  const id = 'cont' + String(++number).padStart(7, '0');
  return {
    id,
    entryId: id,
    title,
    artist: artist + ' - Topic',
    duration: 200,
    image: '',
    live: false,
    embeddable: true,
    source: 'youtube',
    music: true,
    genres: [],
    ...extra,
  };
};
const pick = (artist: string, seed: Track) =>
  upload(artist, artist + ' Song', {
    radio: true,
    radioRelatedTo: seed.id,
    radioContentChecked: 1,
  });
const settle = () => new Promise((resolve) => setImmediate(resolve));

function session(t: TestContext) {
  let now = 1_800_000_000_000;
  t.mock.method(Date, 'now', () => now);
  const store = new Store(':memory:'),
    providers = new Providers(store, {}),
    sink = {
      ms: 0,
      onIdle: null,
      onError: null,
      play() {},
      pause() {},
      resume() {},
      stop: () => void (sink.ms = 0),
      duration: () => sink.ms,
      advancing: () => true,
      buffering: () => false,
    },
    engine = new Engine(store, providers, sink),
    broken = new Set<string>(),
    lookups: number[] = [],
    starts: string[] = [];
  clearInterval(engine.timer);
  engine.connected = true;
  const seed = upload('Aster', 'Opening');
  engine.prepare = async (track) => {
    starts.push(track.id);
    if (broken.has(track.id)) throw new Error('This video is not available.');
    return new Promise(() => {});
  };
  engine.current = seed;
  engine.radioSeed = seed;
  engine.settings.radio = true;
  t.after(() => {
    engine.close();
    store.close();
  });
  return {
    engine,
    seed,
    store,
    broken,
    lookups,
    starts,
    order: () => engine.current?.id,
    radio(find: () => Promise<Track | null>) {
      providers.radio = () => {
        lookups.push(now);
        return find();
      };
    },
    async wait(seconds: number) {
      for (let i = 0; i < seconds; i++) {
        now += 1000;
        engine.tick();
        await settle();
      }
    },
  };
}

test('music comes back by itself when a skip was faster than radio', async (t) => {
  const s = session(t),
    found = deferred<Track>(),
    next = pick('Birch', s.seed);
  s.radio(() => found.promise);
  await s.wait(1);
  await s.engine.skip();
  assert.equal(s.engine.current, null);
  found.resolve(next);
  await s.wait(2);
  assert.equal(s.order(), next.id);
});

test('music does not come back after Stop, without radio, or before a requested song', async (t) => {
  for (const change of [
    (e: Engine) => e.stop(),
    (e: Engine) => void e.setSettings({ radio: false }),
    (e: Engine) => (e.addsOnTheirWay = 1),
    (e: Engine) => (e.connected = false),
    () => {},
  ]) {
    const s = session(t);
    s.radio(async () => pick('Birch', s.seed));
    s.engine.queue = [];
    await s.engine.skip();
    change(s.engine);
    await s.wait(60);
    // The last one changes nothing and shows that the music would have started.
    assert.equal(Boolean(s.engine.current), change.length === 0, String(change));
    t.mock.restoreAll();
  }
});

test('a pick that cannot start is replaced, and its artist is not blamed', async (t) => {
  const s = session(t),
    picks = ['Birch', 'Cedar'].map((artist) => pick(artist, s.seed));
  s.broken.add(picks[0].id);
  s.radio(async () => picks.find((track) => !s.starts.includes(track.id)) ?? null);
  await s.wait(1);
  await s.engine.skip();
  await s.wait(2);
  assert.equal(s.engine.current?.id, picks[1].id);
  assert.deepEqual(s.store.get('radio-skipped-tracks', []), []);
  assert(s.store.get<Record<string, number>>('radio-skips', {})[picks[0].id]);
});

test('a source that refuses every song is asked ever more rarely', async (t) => {
  const s = session(t);
  s.radio(async () => {
    const track = pick('Artist' + number, s.seed);
    s.broken.add(track.id);
    return track;
  });
  await s.engine.skip();
  await s.wait(600);
  assert(s.starts.length >= 4 && s.starts.length <= 10, String(s.starts.length));
});

test('slow refusals and sound that fails after the start count as broken too', async (t) => {
  for (const audio of [false, true]) {
    const s = session(t);
    s.engine.sink.advancing = () => false;
    s.radio(async () => pick('Artist' + number, s.seed));
    s.engine.prepare = async (track) => {
      s.starts.push(track.id);
      // The next pick has every chance to be found while this one still loads.
      if (!audio) {
        for (let i = 0; i < 3; i++) {
          s.engine.tick();
          await settle();
        }
        throw new Error('This video is not available.');
      }
      setImmediate(() => void s.engine.recoverAudio());
      return new Promise(() => {});
    };
    await s.engine.skip();
    await s.wait(600);
    // Sound that fails gets two more tries each time.
    const picks = new Set(s.starts).size;
    assert(picks >= 4 && picks <= 10, `${picks} picks`);
    assert(s.lookups.length <= 11, `${s.lookups.length} lookups`);
    assert.deepEqual(s.store.get('radio-skipped-tracks', []), [], 'nobody disliked them');
    t.mock.restoreAll();
  }
});

test('silence after an outage in a long song is a new chance for radio', async (t) => {
  const s = session(t);
  // Longer is a set, which only other sets may follow.
  s.seed.duration = 1190;
  let works = false;
  const next = pick('Birch', s.seed);
  s.radio(async () => {
    if (!works) throw new Error('offline');
    return next;
  });
  await s.wait(1180);
  assert.equal(s.lookups.length, 8);
  works = true;
  await s.engine.skip();
  await s.wait(20);
  assert.equal(s.order(), next.id);
});

test('radio says that it is looking only while it is', async (t) => {
  for (const change of [
    (e: Engine) => (e.loop = true),
    (e: Engine) => (e.loopQueue = true),
    (e: Engine) => e.setSettings({ radio: false }),
    (e: Engine) => (e.current!.live = true),
  ]) {
    const s = session(t);
    s.radio(async () => null);
    change(s.engine);
    await s.engine.skip();
    assert.equal(s.engine.radioWaiting, false, String(change));
    t.mock.restoreAll();
  }
  const s = session(t);
  s.radio(async () => null);
  await s.engine.skip();
  await s.wait(5);
  assert.equal(s.engine.radioWaiting, true);
  await s.wait(3600);
  assert.equal(s.lookups.length, 8);
  assert.equal(s.engine.radioWaiting, false, 'it gave up');
  // A loop that is switched on ends the wait for good, also when it is switched off again.
  const later = session(t);
  later.radio(async () => null);
  await later.engine.skip();
  later.engine.loop = true;
  await later.wait(1);
  later.engine.loop = false;
  later.radio(async () => pick('Birch', later.seed));
  await later.wait(60);
  assert.equal(later.engine.current, null);
});

test('a paused song that cannot start again leaves nothing running or stuck', async (t) => {
  const s = session(t);
  s.radio(async () => pick('Birch', s.seed));
  s.broken.add(s.seed.id);
  await s.engine.startTrack(s.seed, 0, true);
  await s.wait(60);
  assert.equal(s.engine.current, null);
  assert.equal(s.engine.paused, false);
  assert.equal(s.engine.radioWaiting, false);
});

test('radio waits for listeners, and goes on when somebody returns', async (t) => {
  const s = session(t),
    found = deferred<Track | null>(),
    next = pick('Birch', s.seed);
  const bot = Object.assign(Object.create(DiscordBot.prototype), {
    engine: s.engine,
    emptyChannel: null,
    playerMessage: { tell: async () => {} },
  }) as { waitForListener(): void; listenerReturned(): void };
  s.radio(() => found.promise);
  const ending = s.engine.naturalNext();
  await settle();
  bot.waitForListener();
  found.resolve(null);
  await ending;
  s.radio(async () => next);
  await s.wait(50);
  assert.equal(s.engine.current, null, 'nothing starts for nobody');
  bot.listenerReturned();
  await s.wait(20);
  assert.equal(s.order(), next.id);
  assert.equal(s.engine.paused, false);
});

test('a neighbour without a mix does not block the others', async (t) => {
  const s = session(t),
    providers = s.engine.providers as unknown as {
      extract: (args: string[]) => Promise<{ entries: object[] }>;
      video: (ids: string[]) => Promise<Track[]>;
      widerMix: (seed: Track, eligible: () => boolean) => Promise<Track[]>;
    },
    neighbours = ['Birch', 'Cedar', 'Dahlia'].map((artist) => upload(artist, artist + ' Song')),
    asked: string[] = [];
  s.store.set('radio-mix:v1:' + s.seed.id, { at: Date.now(), entries: neighbours });
  providers.extract = async (args) => {
    const at = neighbours.findIndex((track) => args.at(-1)!.includes('v=' + track.id));
    asked.push(neighbours[at].artist);
    if (at === 0) return { entries: [] };
    if (at === 1) throw new Error('offline');
    return { entries: [{ id: 'elderelder1', title: 'Elder Song', channel: 'Elder' }] };
  };
  providers.video = async (ids) => ids.map((id) => ({ ...upload('Elder', 'Elder Song'), id }));
  assert.deepEqual(await providers.widerMix(s.seed, () => true), []);
  await assert.rejects(
    providers.widerMix(s.seed, () => true),
    /offline/,
  );
  assert.equal((await providers.widerMix(s.seed, () => true)).length, 1);
  assert.equal((await providers.widerMix(s.seed, () => true)).length, 1);
  assert.deepEqual(
    asked,
    neighbours.map((track) => track.artist),
  );
});

test('radio tries again later in a long song, with a limit', async (t) => {
  const s = session(t);
  s.seed.duration = 7200;
  s.radio(async () => {
    throw new Error('offline');
  });
  await s.wait(3600);
  assert.equal(s.lookups.length, 8);
  const waits = s.lookups.slice(1).map((at, i) => Math.round((at - s.lookups[i]) / 1000));
  assert.deepEqual(waits, [15, 15, 60, 120, 240, 300, 300]);
});

test('a new song by hand replaces the pick that belonged to the old one', async (t) => {
  const s = session(t);
  s.engine.queue = [pick('Birch', s.seed)];
  s.radio(async () => null);
  void s.engine.startTrack(upload('Fern', 'Another'));
  await s.wait(2);
  assert.deepEqual(s.engine.queue, []);
  assert.equal(s.lookups.length, 1);
});

const input = (extra: Partial<RadioInput>): RadioInput => ({
  seed: upload('Aster', 'Opening'),
  recent: [],
  excluded: [],
  requireEmbeddable: false,
  search: async () => [],
  unplayableSongs: new Set(),
  deferredSongs: new Set(),
  verifyContent: fixtureRadioContent,
  ...extra,
});

test('uploads that can never be checked do not hide the ones that can', async () => {
  const songs = ['Birch', 'Cedar', 'Dahlia', 'Elm', 'Fern', 'Gorse'].map((artist) =>
      upload(artist, artist + ' Song'),
    ),
    unknown = new Set(songs.slice(0, 4).map((track) => track.id)),
    shared = input({
      mix: async (_seed, eligible) => songs.filter(eligible),
      verifyContent: async (track) => (unknown.has(track.id) ? 'unknown' : 'not-observed'),
    });
  assert.equal((await selectRadio(shared)).track, null);
  const second = await selectRadio(shared);
  assert(second.track && !unknown.has(second.track.id));
});

test('one hop to a neighbouring mix replaces a run of one artist', async () => {
  const own = upload('Aster', 'Second'),
    near = upload('Birch', 'Birch Song');
  let hops = 0;
  const wider = async (_seed: Track, eligible: (entry: Track) => boolean) => {
    hops++;
    return [near].filter(eligible);
  };
  const stuck = input({
    recent: [upload('Aster', 'First')],
    mix: async () => [own],
    widerMix: wider,
  });
  assert.equal((await selectRadio(stuck)).track?.id, near.id);
  const varied = input({ ...stuck, mix: async () => [own, upload('Cedar', 'Cedar Song')] });
  assert.equal((await selectRadio(varied)).track?.artist, 'Cedar - Topic');
  assert.equal(hops, 1);
});

test('a song nobody knows still has the mix of that video', async () => {
  const mixed = upload('Birch', 'Birch Song'),
    plain = upload('', 'Bylys', { artist: 'LyricsNorge' }),
    searches: string[] = [];
  const found = await selectRadio(
    input({
      seed: plain,
      mix: async (_seed, eligible) => [mixed].filter(eligible),
      search: async (query) => {
        searches.push(query);
        return [];
      },
    }),
  );
  assert.equal(found.track?.id, mixed.id);
  assert(searches.every((query) => query.includes('Birch')));
  assert.equal(
    (await selectRadio(input({ seed: plain, mix: async () => [] }))).diagnostic.outcome,
    'insufficient-metadata',
  );
});

test('an artist that is skipped twice waits behind the others', async () => {
  const songs = [upload('Birch', 'Birch Song'), upload('Cedar', 'Cedar Song')],
    mix: RadioInput['mix'] = async (_seed, eligible) => songs.filter(eligible),
    skipped = [upload('Birch', 'One'), upload('Birch', 'Two')];
  const first = async (skips: Track[]) =>
    (await selectRadio(input({ mix, skipped: skips }))).track?.artist;
  assert.equal(await first(skipped.slice(1)), 'Birch - Topic');
  assert.equal(await first(skipped), 'Cedar - Topic');
  songs.pop();
  assert.equal(await first(skipped), 'Birch - Topic', 'the only song can still play');
});

test('a slow search for the music video does not hold back the chosen song', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const song = upload('Birch', 'Birch Song');
  const found = selectRadio(
    input({
      mix: async (_seed, eligible) => [song].filter(eligible),
      search: (query) =>
        query.includes('official music video') ? new Promise(() => {}) : Promise.resolve([]),
    }),
  );
  for (let i = 0; i < 50; i++) await settle();
  t.mock.timers.tick(4000);
  assert.equal((await found).track?.id, song.id);
});

test('another version of the same song is not a new song', () => {
  const same = (a: [string, string], b: [string, string]) =>
    sameRadioSong(upload(...a), upload(...b));
  assert(same(['Alan Walker', 'Faded'], ['Alan Walker', 'Faded - Club Mix']));
  assert(same(['Alan Walker', 'Faded'], ['Alan Walker', 'Faded VIP Mix']));
  assert(same(['Kygo & Selena Gomez', "It Ain't Me"], ['Selena Gomez & Kygo', "It Ain't Me"]));
  assert(!same(['Alan Walker', 'Alone'], ['Alan Walker', 'Alone, Pt. II']));
});

test('sets go on when performers have no sets or are unknown to the catalog', async () => {
  const set = (artist: string, title: string) => upload(artist, title, { artist, duration: 4000 });
  const seed = set('Hardwell', 'Hardwell live at Ultra 2025'),
    good = set('Fern', 'Fern live at Tomorrowland 2025'),
    own = set('Hardwell', 'Hardwell live at Creamfields 2024'),
    barren = new Set<string>();
  const follow = (related: string[] | null) =>
    selectConcertRadio({
      seed,
      recent: [],
      excluded: [],
      barren,
      search: async (query) => [good, own].filter((track) => query.startsWith(track.artist)),
      relatedPerformers: async () => related && { artist: 'Hardwell', related },
      verifyContent: async () => 'not-observed',
    });
  const names = ['Birch', 'Cedar', 'Dahlia', 'Fern'];
  assert.equal(await follow(names), null);
  assert.equal((await follow(names))?.id, good.id);
  assert.equal((await follow(null))?.id, own.id);
});
