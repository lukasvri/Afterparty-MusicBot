import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Video } from '../../../lib/types.ts';
import type { SpotifySong } from '../src/lib/library/spotify-connect.ts';
import { findSongs, sameSong, songWords } from '../src/lib/library/spotify-match.ts';

const video = (
  title: string,
  artist: string,
  duration = 200,
  extra: Partial<Video> = {},
): Video => ({
  id: title,
  title,
  artist,
  duration,
  image: '',
  live: false,
  embeddable: true,
  ...extra,
});
const song = (title: string, artist: string, duration = 200): SpotifySong => ({
  id: `${title} ${duration}`,
  title,
  artist,
  artists: artist.split(', '),
  duration,
});

test('a search asks for the song and not for the upload', () => {
  const words = (title: string, artist: string) => songWords({ title, artist });
  assert.equal(words('Aster - Night Bus (Official Video)', 'AsterVEVO'), 'Aster - Night Bus');
  assert.equal(words('Aster - Night Bus [Lyric Video] | Label', 'Label'), 'Aster - Night Bus');
  assert.equal(words('Night Bus', 'Aster - Topic'), 'Aster Night Bus');
  assert.equal(words('Night Bus (Birch Remix)', 'Aster'), 'Aster Night Bus (Birch Remix)');
});

test('the same recording is chosen, and another version never is', () => {
  const plain = song('Night Bus', 'Aster'),
    remix = song('Night Bus - Birch Remix', 'Aster, Birch'),
    live = song('Night Bus - Live', 'Aster');
  const upload = video('Aster - Night Bus (Official Video)', 'Aster');
  assert.equal(sameSong(upload, [remix, live, plain]), plain);
  assert.equal(sameSong(upload, [remix, live]), null);
  assert.equal(sameSong(video('Aster - Night Bus (Birch Remix)', 'Aster'), [plain, remix]), remix);
  assert.equal(sameSong(upload, [song('Night Bus', 'Someone Else')]), null);
});

test('a music video with film around the song still finds it, when nothing fits better', () => {
  const upload = video('Aster - Night Bus (Official Video)', 'Aster', 260);
  const short = song('Night Bus', 'Aster', 200),
    exact = song('Night Bus', 'Aster', 259);
  assert.equal(sameSong(upload, [short]), short);
  assert.equal(sameSong(upload, [short, exact]), exact);
  assert.equal(sameSong({ ...upload, duration: 420 }, [short]), null);
});

test('film around a song is no excuse for another edit, part, place or song', () => {
  const plain = [song('Night Bus', 'Aster', 200)];
  for (const title of [
    'Aster - Night Bus (Birch Edit)',
    'Aster - Night Bus (Tropical House Version)',
    'Aster - Night Bus (Hardstyle Edit)',
    'Aster - Night Bus @ Tomorrowland 2015',
    'Aster - Seven Hills / Night Bus (Tomorrowland 2015)',
    'Aster - Night Bus Guitar Lesson',
    'Aster - Night Bus, Pt. II',
    'Aster - Hello, Night Bus',
  ])
    assert.equal(sameSong(video(title, 'Aster', 240), plain), null, title);
  assert.equal(sameSong(video('Aster - Night Bus (Birch Edit)', 'Aster', 200), plain), null);
});

test('the closest title wins, whatever Spotify lists first', () => {
  const old = song('Love Story', 'Aster', 235),
    own = song("Love Story (Aster's Version)", 'Aster', 235),
    first = song('Alone', 'Aster', 161),
    second = song('Alone, Pt. II', 'Aster', 179);
  const version = video("Aster - Love Story (Aster's Version)", 'Aster', 236),
    part = video('Aster - Alone, Pt. II (Official Music Video)', 'Aster', 200);
  for (const [a, b] of [
    [0, 1],
    [1, 0],
  ]) {
    assert.equal(sameSong(version, [[old, own][a], [old, own][b]]), own);
    assert.equal(sameSong(part, [[first, second][a], [first, second][b]]), second);
  }
});

test('sets and live videos are never looked up, and an error is not asked about twice', async () => {
  const asked: string[] = [];
  let broken = true;
  const account = {
    async search(words: string) {
      asked.push(words);
      if (words.includes('Second') && broken) throw new Error('Busy');
      return [song('First', 'Aster'), song('Second', 'Aster')];
    },
  };
  const videos = [
    video('Aster - First', 'Aster'),
    video('Aster - Full set', 'Aster', 3600),
    video('Aster - Radio', 'Aster', 0, { live: true }),
    video('Aster - Second', 'Aster'),
  ];
  const known = new Map();
  await assert.rejects(
    findSongs(account, videos, known, () => {}),
    /Busy/,
  );
  broken = false;
  let done = 0;
  const found = await findSongs(account, videos, known, (count) => (done = count));
  assert.deepEqual(
    found.map((one) => one?.title ?? null),
    ['First', null, null, 'Second'],
  );
  assert.equal(done, 4);
  assert.deepEqual(asked, ['Aster - First', 'Aster - Second', 'Aster - Second']);
});
