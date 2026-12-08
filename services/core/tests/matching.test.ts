import { test } from 'node:test';
import assert from 'node:assert/strict';
import { catalogTitle, scoreMatch, type CatalogSong } from '../src/matching.ts';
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
