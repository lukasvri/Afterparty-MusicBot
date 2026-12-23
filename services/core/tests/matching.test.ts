import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  catalogTitle,
  preferMatch,
  scoreMatch,
  scoreRadioEdit,
  type CatalogSong,
} from '../src/matching.ts';
import { Providers } from '../src/providers.ts';
import { Store } from '../src/store.ts';
import type { Track } from '../src/types.ts';

const ACCEPT = 0.85;
const video = (title: string, artist: string, duration: number): Track => ({
  id: 'abcdefghijk',
  entryId: 'abcdefghijk',
  title,
  artist,
  duration,
  image: '',
  live: false,
  embeddable: true,
  source: 'youtube',
});
type Case = [name: string, song: CatalogSong, candidate: Track];

// Catalog metadata shaped like Spotify's: every credited artist, comma separated,
// and edition notes in the title. Candidates are typical YouTube upload titles.
const sameRecording: Case[] = [
  [
    'plain title',
    { title: 'Mr. Brightside', artist: 'The Killers', duration: 222 },
    video('Mr. Brightside', 'The Killers - Topic', 223),
  ],
  [
    'remastered year suffix',
    { title: "Don't Stop Me Now - Remastered 2011", artist: 'Queen', duration: 209 },
    video("Queen - Don't Stop Me Now (Official Video)", 'Queen Official', 211),
  ],
  [
    'year remaster suffix',
    { title: 'Take On Me - 2015 Remaster', artist: 'a-ha', duration: 225 },
    video('a-ha - Take On Me (Official Video)', 'a-ha', 227),
  ],
  [
    'remaster on the video only',
    { title: 'Bohemian Rhapsody', artist: 'Queen', duration: 354 },
    video('Queen – Bohemian Rhapsody (Official Video Remastered)', 'Queen Official', 359),
  ],
  [
    'soundtrack note',
    { title: 'Lose Yourself - From "8 Mile" Soundtrack', artist: 'Eminem', duration: 326 },
    video('Eminem - Lose Yourself (Official Audio)', 'EminemVEVO', 322),
  ],
  [
    'featured artist only in the catalog title',
    {
      title: 'Rockabye (feat. Sean Paul & Anne-Marie)',
      artist: 'Clean Bandit, Sean Paul, Anne-Marie',
      artists: ['Clean Bandit', 'Sean Paul', 'Anne-Marie'],
      duration: 251,
    },
    video('Rockabye', 'Clean Bandit - Topic', 251),
  ],
  [
    'with credit',
    {
      title: 'Stay (with Justin Bieber)',
      artist: 'The Kid LAROI, Justin Bieber',
      artists: ['The Kid LAROI', 'Justin Bieber'],
      duration: 141,
    },
    video('The Kid LAROI, Justin Bieber - STAY (Official Audio)', 'The Kid LAROI', 142),
  ],
  [
    'ampersand and the word and',
    { title: 'Rock and Roll - Remaster', artist: 'Led Zeppelin', duration: 220 },
    video('Led Zeppelin - Rock & Roll (Official Audio)', 'Led Zeppelin', 221),
  ],
  [
    'single version note',
    { title: 'Heroes - Single Version', artist: 'David Bowie', duration: 214 },
    video('David Bowie - Heroes (Official Audio)', 'David Bowie', 215),
  ],
  [
    'mono note',
    { title: 'Help! - Mono', artist: 'The Beatles', duration: 140 },
    video('Help!', 'The Beatles - Topic', 139),
  ],
  [
    'several credited artists with the lead in the channel',
    {
      title: 'Higher Love',
      artist: 'Kygo, Whitney Houston',
      artists: ['Kygo', 'Whitney Houston'],
      duration: 228,
    },
    video('Kygo, Whitney Houston - Higher Love (Official Video)', 'Kygo', 232),
  ],
];

sameRecording.push([
  'a short title made of the word and',
  { title: 'And I', artist: 'Ciara', duration: 222 },
  video('Ciara - And I', 'Ciara', 223),
]);

const differentRecording: Case[] = [
  [
    'version marker after a soundtrack note',
    { title: 'Song - From "Film" - Live', artist: 'Artist', duration: 200 },
    video('Artist - Song', 'Artist', 200),
  ],
  [
    'an artist name containing a comma is not a credit list',
    { title: 'September', artist: 'Earth, Wind & Fire', duration: 215 },
    video('September', 'Earth', 215),
  ],
  [
    'live upload for a studio song',
    { title: 'Mr. Brightside', artist: 'The Killers', duration: 222 },
    video('The Killers - Mr. Brightside (Live at Wembley)', 'The Killers', 230),
  ],
  [
    'remix upload',
    { title: 'Blinding Lights', artist: 'The Weeknd', duration: 200 },
    video('The Weeknd - Blinding Lights (Chromatics Remix)', 'The Weeknd', 205),
  ],
  [
    'studio upload for a live song',
    { title: 'Heroes - Live', artist: 'David Bowie', duration: 214 },
    video('David Bowie - Heroes (Official Audio)', 'David Bowie', 215),
  ],
  [
    'radio edit wanted, album cut found',
    { title: 'Levels - Radio Edit', artist: 'Avicii', duration: 199 },
    video('Avicii - Levels', 'Avicii', 203),
  ],
  [
    'cover by another artist',
    {
      title: 'Higher Love',
      artist: 'Kygo, Whitney Houston',
      artists: ['Kygo', 'Whitney Houston'],
      duration: 228,
    },
    video('Higher Love - Acoustic Cover', 'Some Singer', 228),
  ],
  [
    'featured artist alone is not the lead',
    {
      title: 'Higher Love',
      artist: 'Kygo, Whitney Houston',
      artists: ['Kygo', 'Whitney Houston'],
      duration: 228,
    },
    video('Whitney Houston - Higher Love', 'Whitney Houston', 228),
  ],
  [
    'extended mix',
    { title: 'Levels', artist: 'Avicii', duration: 199 },
    video('Avicii - Levels (Extended Mix)', 'Avicii', 205),
  ],
  [
    'different song by the same artist',
    { title: 'Help!', artist: 'The Beatles', duration: 140 },
    video('Help Me Rhonda', 'The Beach Boys - Topic', 140),
  ],
];

test('catalog titles drop edition notes and credits but keep version markers', () => {
  assert.equal(catalogTitle("Don't Stop Me Now - Remastered 2011"), "Don't Stop Me Now");
  assert.equal(catalogTitle('Take On Me - 2015 Remaster'), 'Take On Me');
  assert.equal(catalogTitle('Lose Yourself - From "8 Mile" Soundtrack'), 'Lose Yourself');
  assert.equal(catalogTitle('Rockabye (feat. Sean Paul & Anne-Marie)'), 'Rockabye');
  assert.equal(catalogTitle('Heroes - Single Version'), 'Heroes');
  assert.equal(catalogTitle('Heroes - Live'), 'Heroes - Live');
  assert.equal(catalogTitle('Levels - Radio Edit'), 'Levels - Radio Edit');
  assert.equal(catalogTitle('From Eden'), 'From Eden');
  assert.equal(catalogTitle('Song - From "Film" - Live'), 'Song - Live');
  assert.equal(catalogTitle('Song - feat. Guest - Radio Edit'), 'Song - Radio Edit');
  assert.equal(catalogTitle('Ticket - From Me To You'), 'Ticket - From Me To You');
  assert.equal(catalogTitle('Theme - From the Motion Picture'), 'Theme');
});

for (const [name, song, candidate] of sameRecording)
  test(`matching accepts the same recording: ${name}`, () => {
    assert.ok(scoreMatch(song, candidate) >= ACCEPT, String(scoreMatch(song, candidate)));
  });

for (const [name, song, candidate] of differentRecording)
  test(`matching rejects a different recording: ${name}`, () => {
    assert.ok(scoreMatch(song, candidate) < ACCEPT, String(scoreMatch(song, candidate)));
  });

const by = (artist: string, title: string, duration: number): CatalogSong => {
  const artists = artist.split(', ');
  return { artist, title, duration, artists };
};
const score = (song: CatalogSong, upload: Track) =>
  scoreMatch(song, upload) || scoreRadioEdit(song, upload);

// Uploads that say themselves that they are another arrangement, whatever their length.
const altered: [CatalogSong, Track][] = [
  [by('Eric Prydz', 'Opus', 543), video('Eric Prydz - Opus (Four Tet Rework)', 'Eric Prydz', 541)],
  [
    by('Alan Walker', 'Faded', 212),
    video('Alan Walker - Faded (Piano Version)', 'Piano Dreams', 214),
  ],
  [by('Alan Walker', 'Faded', 212), video('Alan Walker - Faded (Restrung)', 'Alan Walker', 215)],
  [
    by('David Guetta, Sia', 'Titanium', 245),
    video('David Guetta ft. Sia - Titanium (Acapella)', 'Studio Vocals', 244),
  ],
  [by('Zedd, Foxes', 'Clarity', 271), video('Zedd - Clarity (Hardstyle Flip)', 'Hard Edits', 270)],
  [
    by('Martin Garrix', 'Animals', 304),
    video('Martin Garrix - Animals (Orchestral Version)', 'Orchestra Fan', 300),
  ],
  [
    by('Martin Garrix', 'Animals', 304),
    video('Martin Garrix - Animals (8 Bit)', '8 Bit Universe', 300),
  ],
  [
    by('Martin Garrix', 'Animals', 304),
    video('Martin Garrix - Animals (Launchpad Performance)', 'Pad Kid', 300),
  ],
  [by('Avicii', 'Wake Me Up', 247), video('Avicii - Wake Me Up (Demo)', 'Leaks', 250)],
  [by('Marshmello', 'Alone', 273), video('Marshmello - Alone type beat', 'Beats', 270)],
  [by('Avicii', 'Levels', 338), video('Avicii - Levels (Drake AI Version)', 'AI Songs', 338)],
  [by('Avicii', 'Levels', 338), video('Avicii - Levels REACTION', 'Reacts', 338)],
  [by('Avicii', 'Levels', 338), video('Avicii - Levels (Dub)', 'Avicii', 338)],
  [by('Oasis', 'Wonderwall', 258), video('Oasis - Wonderwall (MTV Unplugged)', 'Oasis', 258)],
  [by('Billy Joel', 'Piano Man', 339), video('Billy Joel - Piano Man (Piano Version)', 'x', 339)],
  // The other way round the plain song is not the arrangement that was asked for.
  [
    by('Sigrid', "Don't Kill My Vibe Tonight Again Piano", 200),
    video("Sigrid - Don't Kill My Vibe Tonight Again", 'Sigrid', 200),
  ],
];
test('an upload that names itself another arrangement is refused', () => {
  for (const [song, upload] of altered)
    assert.equal(score(song, upload), 0, `${song.title} => ${upload.title}`);
});

test('a song, artist or album that is only called that still matches', () => {
  for (const [song, upload] of [
    [
      by('Beats International', 'Dub Be Good to Me', 240),
      video('Beats International - Dub Be Good To Me', 'x', 240),
    ],
    [
      by('Billy Joel', 'Piano Man', 339),
      video('Billy Joel - Piano Man (Official HD Video)', 'billyjoelVEVO', 338),
    ],
    [
      by('Dub Pistols, Rodney P', 'Mucky Weekend', 230),
      video('Dub Pistols feat. Rodney P - Mucky Weekend', 'x', 230),
    ],
    [
      by('Nirvana', 'About A Girl - Live', 217),
      video('Nirvana - About A Girl (Live On MTV Unplugged, 1993 / Unedited)', 'NirvanaVEVO', 217),
    ],
    [
      by('Eric Clapton', 'Layla - Live', 280),
      video('Eric Clapton - Layla (Live) [MTV Unplugged]', 'Eric Clapton', 282),
    ],
    [by('Rusko', 'Woo Boost', 225), video('Rusko - Woo Boost [Dub Police]', 'Dub Police', 225)],
    [
      by('Alan Walker', 'Faded - Restrung', 215),
      video('Alan Walker - Faded (Restrung)', 'Alan Walker', 215),
    ],
    [
      by('Billie Eilish', 'Bad Guy', 194),
      video('Billie Eilish - bad guy (Clean Version)', 'x', 194),
    ],
    [
      by('Alan Walker, Ava Max', 'Alone, Pt. II', 179),
      video('Alan Walker & Ava Max - Alone Part 2', 'Alan Walker', 179),
    ],
    [
      by('Alan Walker, Ava Max', 'Alone, Pt. II', 179),
      video('Alan Walker, Ava Max - Alone, Pt. II (Official Music Video)', 'Alan Walker', 185),
    ],
  ] as [CatalogSong, Track][])
    assert.ok(score(song, upload) >= ACCEPT, `${song.title} => ${upload.title}`);
});

// Labels write such notes on the original as well, so at the same length they only rank lower.
test('an unknown edit or version at the same length ranks below the others', () => {
  for (const [song, upload, plain] of [
    [
      by('Martin Garrix', 'Animals', 304),
      video('Martin Garrix - Animals (Spinnin Records Edit)', 'Martin Garrix', 304),
      video('Martin Garrix - Animals', 'x', 302),
    ],
    [
      by('New Order', 'Blue Monday', 447),
      video('New Order - Blue Monday (12" Version)', 'New Order', 447),
      video('New Order - Blue Monday', 'x', 445),
    ],
    [
      by('Darude', 'Sandstorm', 225),
      video('Darude - Sandstorm (Official Music Video) [Short Version]', 'Darude', 225),
      video('Darude - Sandstorm', 'x', 223),
    ],
    [
      by('Avicii', 'Levels', 338),
      video('Avicii - Levels (Skrillex Edit)', 'Avicii', 340),
      video('Avicii - Levels', 'x', 336),
    ],
  ] as [CatalogSong, Track, Track][]) {
    assert.ok(score(song, upload) >= ACCEPT, upload.title);
    assert.equal(preferMatch(song, upload).other, 1, upload.title);
    assert.equal(preferMatch(song, plain).other, 0, plain.title);
    // Another length says that it really is another recording.
    assert.equal(score(song, { ...upload, duration: upload.duration + 9 }), 0, upload.title);
  }
  for (const title of [
    'Avicii - Levels (Original Version)',
    'Avicii - Levels (Official Video Edit)',
    'Avicii - Levels feat. Somebody (Official Audio)',
    'Avicii - Levels (Avicii Version)',
  ])
    assert.equal(preferMatch(by('Avicii', 'Levels', 338), video(title, 'x', 338)).other, 0, title);
});

test('catalogs and uploads may disagree about edit notes when the length is the same', () => {
  const same: [CatalogSong, Track][] = [
    [
      by('Martin Garrix', 'Animals - Extended Mix', 304),
      video('Martin Garrix - Animals (Original Mix)', 'Spinnin Records', 304),
    ],
    [
      by('OMI, Felix Jaehn', 'Cheerleader - Felix Jaehn Remix Radio Edit', 180),
      video('OMI - Cheerleader (Felix Jaehn Remix) [Official Video]', 'UltraRecords', 182),
    ],
    [
      by('Steve Aoki, Showtek, MAKJ', 'Rave - Edit', 190),
      video('Steve Aoki, Showtek, MAKJ - Rave (Official Video)', 'Steve Aoki', 192),
    ],
    [by('Eric Prydz', 'Opus - Radio Edit', 220), video('Eric Prydz - Opus (Edit)', 'x', 220)],
  ];
  for (const [song, upload] of same) {
    assert.ok(score(song, upload) >= ACCEPT, `${song.title} => ${upload.title}`);
    assert.ok(score(song, { ...upload, duration: song.duration + 9 }) < ACCEPT, upload.title);
  }
  // Another remix stays another remix.
  assert.equal(
    score(
      by('OMI', 'Cheerleader - Felix Jaehn Remix Radio Edit', 180),
      video('OMI - Cheerleader (Ricky Blaze Remix)', 'x', 180),
    ),
    0,
  );
});

test("the plain song wins over the artist's own alternative version, also after an old match", async () => {
  const store = new Store(':memory:'),
    providers = new Providers(store, {});
  const song = by('Alan Walker', 'Faded', 212);
  const found = [
    { ...video('Alan Walker - Faded (Restrung)', 'Alan Walker', 214), id: 'restrung001' },
    { ...video('Alan Walker - Faded (Night Edit)', 'Alan Walker', 212), id: 'nightedit01' },
    { ...video('Alan Walker - Faded (Lyrics)', 'Bass Nation', 212), id: 'original001' },
  ];
  providers.search = async () => found;
  providers.video = async (ids) => found.filter((track) => ids.includes(track.id));
  const key = JSON.stringify(['', song.artist, song.title, song.duration]);
  store.set('match:v3:' + key, { at: Date.now(), track: found[1] });
  store.set('radio-match:v2:' + key, { at: Date.now(), track: found[1] });
  try {
    assert.equal((await providers.matchSong(song)).id, 'original001');
    assert.equal((await providers.matchSong(song, 'radio')).id, 'original001');
    found.pop();
    store.set('match:v4:' + key, null);
    assert.equal((await providers.matchSong(song)).id, 'nightedit01', 'better than nothing');
  } finally {
    store.close();
  }
});
