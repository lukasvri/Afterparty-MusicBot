import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rankMusicSearch } from '../src/music-search.ts';

type Result = { id: string; title: string; artist: string; duration: number };
const r = (
  id: string,
  title: string,
  artist: string,
  duration = 210,
): Result & {
  embeddable: boolean;
  live: boolean;
} => ({ id: id.padEnd(11, '0'), title, artist, duration, embeddable: true, live: false });

// Provider pools in a realistic but unhelpful order: edits, loops and fan uploads
// first. The wanted result is the ordinary recording a listener asked for.
const cases: [query: string, wanted: string, pool: ReturnType<typeof r>[]][] = [
  [
    'blinding lights',
    'topic',
    [
      r('loop', 'Blinding Lights 1 Hour', 'Loop Channel', 3600),
      r('eightd', 'The Weeknd - Blinding Lights (8D Audio)', '8D Tunes'),
      r('topic', 'Blinding Lights', 'The Weeknd - Topic', 200),
    ],
  ],
  [
    'the weeknd blinding lights',
    'video',
    [
      r('boost', 'The Weeknd - Blinding Lights [Bass Boosted]', 'Bass Nation'),
      r('reverb', 'The Weeknd - Blinding Lights (slowed + reverb)', 'Reverb Room'),
      r('video', 'The Weeknd - Blinding Lights (Official Video)', 'TheWeekndVEVO', 262),
    ],
  ],
  [
    'kygo higher love',
    'audio',
    [
      r('tenhours', 'Kygo, Whitney Houston - Higher Love 10 HOURS', 'Hours Of Music', 36000),
      r('mashup', 'Higher Love x Firestone Mashup - Kygo', 'Mashup Hub'),
      r('audio', 'Kygo, Whitney Houston - Higher Love (Audio)', 'Kygo', 228),
    ],
  ],
  [
    'avicii levels',
    'levels',
    [
      r('tiktok', 'Avicii - Levels (TikTok Version)', 'Edits'),
      r('nightcore', 'Nightcore - Levels', 'Nightcore Hub'),
      r('levels', 'Avicii - Levels', 'Avicii - Topic', 199),
    ],
  ],
  [
    'mr brightside',
    'topic',
    [
      r('compilation', 'Best of 2000s Rock: Mr Brightside and more', 'Mixes', 4200),
      r('topic', 'Mr. Brightside', 'The Killers - Topic', 222),
    ],
  ],
  [
    'lose yourself',
    'official',
    [
      r('lyrics', 'Eminem - Lose Yourself (Lyrics)', 'Lyrics Hub', 326),
      r('official', 'Eminem - Lose Yourself [HD]', 'EminemMusic', 326),
    ],
  ],
  [
    'bohemian rhapsody',
    'official',
    [
      r('lyrics', 'Queen - Bohemian Rhapsody (Lyrics)', 'Rock Lyrics', 355),
      r('official', 'Queen – Bohemian Rhapsody (Official Video Remastered)', 'Queen Official', 359),
    ],
  ],
  [
    'higher love',
    'artist',
    [
      r('fan', 'Higher Love - Kygo & Whitney Houston (lyrics)', 'Vibe Music', 228),
      r('artist', 'Kygo, Whitney Houston - Higher Love', 'Kygo', 228),
    ],
  ],
  [
    'levels avicii',
    'topic',
    [
      r('visual', 'Avicii - Levels (Lyric Visualizer)', 'Lyric Planet', 199),
      r('topic', 'Levels', 'Avicii - Topic', 199),
    ],
  ],
  [
    'heroes tonight',
    'original',
    [
      r('nightcore', 'Nightcore - Heroes Tonight', 'Nightcore Hub'),
      r('original', 'Janji - Heroes Tonight (feat. Johnning) [NCS Release]', 'NoCopyrightSounds'),
    ],
  ],
  [
    'tomorrowland 2024 martin garrix',
    'set',
    [
      r('clip', 'Martin Garrix - Animals', 'Martin Garrix', 300),
      r('set', 'Martin Garrix live at Tomorrowland 2024 (Full Set)', 'Tomorrowland', 3600),
    ],
  ],
];

let correct = 0;
for (const [query, wanted, pool] of cases)
  test(`search ranks the listener's recording first: ${query}`, () => {
    const top = rankMusicSearch(query, pool)[0].id;
    if (top === wanted.padEnd(11, '0')) correct++;
    assert.equal(top, wanted.padEnd(11, '0'));
  });
test('search ranking table summary', () => {
  console.info(`search-ranking-table ${correct}/${cases.length}`);
});
