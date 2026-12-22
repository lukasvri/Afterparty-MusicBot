import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Providers } from '../src/providers.ts';
import { rankMusicSearch } from '../src/music-search.ts';
import { Store } from '../src/store.ts';
import { NoMatchError, UserError, type Track } from '../src/types.ts';

// Which upload is chosen among realistic, awkward ones. A candidate is written as
// key|title|channel|seconds, in the order YouTube gives them, with ¦ for a | in a title.
const candidate = (value: string) => {
  const [key, title, artist, duration] = value.split('|').map((part) => part.replaceAll('¦', '|'));
  return {
    id: key.replace(/[^\w-]/g, '').padEnd(11, '0'),
    key,
    title,
    artist,
    duration: Number(duration),
    live: false,
    embeddable: true,
  };
};

/** The words somebody types, the uploads that may come first, and the candidates. */
const searches: [query: string, wanted: string, ...candidates: string[]][] = [
  [
    'levels',
    'ok',
    'ok|Avicii - Levels|AviciiOfficialVEVO|200',
    'lyr|Avicii - Levels (Lyrics)|7clouds|199',
    '8d|Avicii - Levels (8D Audio)|8D Tunes|200',
    'top|Levels|Avicii - Topic|200',
  ],
  [
    'avicii levels',
    'ok|top',
    'ok|Avicii - Levels|AviciiOfficialVEVO|200',
    'lyr|Avicii - Levels (Lyrics)|7clouds|199',
    '8d|Avicii - Levels (8D Audio)|8D Tunes|200',
    'top|Levels|Avicii - Topic|200',
    'rmx|Avicii - Levels (Skrillex Remix)|Skrillex|281',
  ],
  [
    'blinding lights',
    'ok|top|aud',
    'ok|The Weeknd - Blinding Lights (Official Video)|TheWeekndVEVO|263',
    'aud|The Weeknd - Blinding Lights (Official Audio)|TheWeekndVEVO|202',
    '8d|The Weeknd - Blinding Lights (8D AUDIO)|8D Tunes|201',
    'top|Blinding Lights|The Weeknd - Topic|201',
  ],
  [
    'the weeknd blinding lights',
    'ok|top',
    'ok|The Weeknd - Blinding Lights (Official Video)|TheWeekndVEVO|263',
    '8d|The Weeknd - Blinding Lights (8D AUDIO)|8D Tunes|201',
    'top|Blinding Lights|The Weeknd - Topic|201',
  ],
  [
    'dont you worry child',
    'ok|top',
    "ok|Swedish House Mafia - Don't You Worry Child ft. John Martin (Official Video)|SwedishHouseMafiaVEVO|284",
    "top|Don't You Worry Child (Radio Edit)|Swedish House Mafia - Topic|213",
    'cov|Dont You Worry Child - Swedish House Mafia (Acoustic Cover)|Beth|212',
    'nc|Nightcore - Dont You Worry Child|NightcoreReality|170',
  ],
  [
    'swedish house mafia dont you worry child',
    'ok|top',
    "ok|Swedish House Mafia - Don't You Worry Child ft. John Martin (Official Video)|SwedishHouseMafiaVEVO|284",
    'lyr|Swedish House Mafia - Dont You Worry Child (Lyrics)|LyricVibes|213',
    "top|Don't You Worry Child (Radio Edit)|Swedish House Mafia - Topic|213",
  ],
  [
    'cant hold us',
    'ok|top',
    "ok|MACKLEMORE & RYAN LEWIS - CAN'T HOLD US FEAT. RAY DALTON (OFFICIAL MUSIC VIDEO)|Macklemore|424",
    'nc|Nightcore - Cant Hold Us|Nightcore Zone|210',
    "top|Can't Hold Us (feat. Ray Dalton)|Macklemore & Ryan Lewis - Topic|259",
  ],
  [
    'it aint me kygo',
    'ok|top',
    "ok|Kygo, Selena Gomez - It Ain't Me (Audio)|KygoOfficialVEVO|221",
    'cov|It Aint Me - Kygo ft Selena Gomez (Piano Cover)|Pianella|210',
    "top|It Ain't Me|Kygo - Topic|221",
  ],
  [
    'kygo ft selena gomez it aint me',
    'ok|top',
    "ok|Kygo, Selena Gomez - It Ain't Me (Audio)|KygoOfficialVEVO|221",
    'lyr|Kygo ft. Selena Gomez - It Aint Me (Lyrics)|Syrebralvibes|221',
    "top|It Ain't Me|Kygo - Topic|221",
  ],
  [
    "kygo & selena gomez it ain't me",
    'ok|top',
    "ok|Kygo, Selena Gomez - It Ain't Me (Audio)|KygoOfficialVEVO|221",
    "lyr|Kygo & Selena Gomez - It Ain't Me (Lyrics)|Syrebralvibes|221",
  ],
  [
    'martin garrix and bebe rexha in the name of love',
    'ok|top',
    'ok|Martin Garrix & Bebe Rexha - In The Name Of Love (Official Video)|Martin Garrix|206',
    'cov|In The Name Of Love - Martin Garrix and Bebe Rexha - Cover by Jada|Jada|200',
    'top|In the Name of Love|Martin Garrix - Topic|196',
  ],
  [
    'animals',
    'ok|top',
    "ok|Martin Garrix - Animals (Official Video)|Spinnin' Records|192",
    'm5|Maroon 5 - Animals (Official Music Video)|Maroon5VEVO|230',
    'kid|ANIMALS|Kids Learning Tube|240',
  ],
  [
    'faded',
    'ok|top',
    'ok|Alan Walker - Faded|Alan Walker|213',
    'ai|Faded|AI Covers World|212',
    'zhu|ZHU - Faded|ZHU|224',
  ],
  [
    'alan walker faded remix',
    'rmx',
    'ok|Alan Walker - Faded|Alan Walker|213',
    "rmx|Alan Walker - Faded (Tiësto's Deep House Remix)|Alan Walker|269",
    'nc|Alan Walker - Faded (Nightcore Remix)|NC|170',
  ],
  [
    'heroes tonight',
    'ok',
    'ok|Janji - Heroes Tonight (feat. Johnning) ¦ Progressive House ¦ NCS - Copyright Free Music|NoCopyrightSounds|208',
    're|Heroes Tonight|GamingMusicHD|208',
    'nc|Heroes Tonight (Nightcore)|NC|170',
  ],
  [
    'titanium',
    'ok|top',
    'ok|David Guetta - Titanium ft. Sia (Official Video)|David Guetta|246',
    'cov|Titanium - Madilyn Bailey (Lyrics)|Lyric Land|220',
    'pi|Titanium|The Piano Guys Fan|230',
    'top|Titanium (feat. Sia)|David Guetta - Topic|245',
  ],
  [
    'stay',
    'laroi|top',
    'laroi|The Kid LAROI, Justin Bieber - STAY (Official Video)|TheKidLAROIVEVO|158',
    'rih|Rihanna - Stay ft. Mikky Ekko|RihannaVEVO|245',
    'x|Stay|Random Kid|140',
  ],
  [
    'wake me up',
    'ok|top',
    'ok|Avicii - Wake Me Up (Official Video)|AviciiOfficialVEVO|272',
    'gd|Wake Me Up When September Ends|Green Day - Topic|285',
    'top|Wake Me Up|Avicii - Topic|247',
  ],
  [
    'wake me up avicii live',
    'live',
    'ok|Avicii - Wake Me Up (Official Video)|AviciiOfficialVEVO|272',
    'live|Avicii - Wake Me Up (Live at Ultra 2013)|UMF TV|280',
  ],
  [
    'set fire to the rain',
    'ok|top',
    'live|Adele - Set Fire To The Rain (Live at The Royal Albert Hall)|AdeleVEVO|290',
    'ok|Adele - Set Fire to the Rain (Official Audio)|Adele|243',
    'top|Set Fire to the Rain|Adele - Topic|242',
  ],
  [
    'set fire to the rain adele',
    'ok|top',
    'live|Adele - Set Fire To The Rain (Live at The Royal Albert Hall)|AdeleVEVO|290',
    'ok|Adele - Set Fire to the Rain (Official Audio)|Adele|243',
    'top|Set Fire to the Rain|Adele - Topic|242',
  ],
  [
    'adele set fire to the rain',
    'ok|top',
    'live|Adele - Set Fire To The Rain (Live at The Royal Albert Hall)|AdeleVEVO|290',
    'ok|Adele - Set Fire to the Rain (Official Audio)|Adele|243',
    'top|Set Fire to the Rain|Adele - Topic|242',
  ],
  [
    'set you free n-trance',
    'ok|top',
    'ok|N-Trance - Set You Free (Official Video)|All Around The World|215',
    'live|N-Trance - Set You Free (Live in Manchester)|NTranceTV|400',
    'mix|N-Trance Set You Free 90s Dance Mix|OldSkool|3600',
  ],
  [
    'ultra nate free',
    'ok|top',
    'ok|Ultra Naté - Free (Official Video)|Strictly Rhythm|220',
    'mix|Ultra Nate - Free (1 Hour)|Loops|3600',
    'top|Free|Ultra Naté - Topic|216',
  ],
  [
    'afterlife avenged sevenfold',
    'ok|top',
    'ok|Avenged Sevenfold - Afterlife (Official Music Video)|Avenged Sevenfold|354',
    'live|Avenged Sevenfold - Afterlife (Live in the LBC)|Avenged Sevenfold|360',
    'top|Afterlife|Avenged Sevenfold - Topic|352',
  ],
  [
    'levels avicii',
    'ok|top',
    'ok|Avicii - Levels|AviciiOfficialVEVO|200',
    'lyr|Levels - Avicii (Lyrics)|7clouds|199',
    '8d|Levels - Avicii (8D)|8D|200',
  ],
  [
    'lean on major lazer',
    'ok|top',
    'ok|Major Lazer & DJ Snake - Lean On (feat. MØ) [Official 4K Music Video]|Major Lazer Official|179',
    'cov|Lean On - Major Lazer|KIDZ BOP Fan|178',
    'lyr|Major Lazer & DJ Snake - Lean On (feat. MØ) (Lyrics)|7clouds|177',
  ],
  [
    'the nights avicii',
    'ok|top',
    'ok|Avicii - The Nights|AviciiOfficialVEVO|191',
    'cov|The Nights - Avicii|Dave Winkler|185',
    'top|The Nights|Avicii - Topic|177',
  ],
  [
    'avicii',
    'any',
    'any|Avicii - The Nights|AviciiOfficialVEVO|191',
    'doc|AVICII|Netflix Nordic|120',
    'mix|Avicii Greatest Hits 2024 - Best Songs Of Avicii|Music Hits|5400',
    'any|Avicii - Wake Me Up (Official Video)|AviciiOfficialVEVO|272',
  ],
  [
    'karpe',
    'any',
    'any|Karpe - PAF.no|Karpe|250',
    'x|Karpe|Fisketuren|600',
    'conc|Karpe - Oslo Spektrum (Full Concert)|NRK P3|5400',
  ],
  [
    'kygo',
    'any',
    'any|Kygo - Firestone ft. Conrad Sewell (Official Video)|KygoOfficialVEVO|275',
    'mix|Kygo Mix 2025 - Best Songs & Remixes|Summer Vibes|3700',
    "any2|Kygo, Selena Gomez - It Ain't Me (Audio)|KygoOfficialVEVO|221",
  ],
  [
    'best of avicii',
    'mix',
    'mix|Best of Avicii Mix|EDM World|5400',
    'lev|Avicii - Levels|AviciiOfficialVEVO|200',
  ],
  [
    'røyksopp eple',
    'ok|top',
    'ok|Röyksopp - Eple (Official HD Video)|Röyksopp|218',
    'cov|Røyksopp Eple cover på gitar|Ola|200',
    'top|Eple|Röyksopp - Topic|216',
  ],
  [
    'royksopp eple',
    'ok|top',
    'ok|Røyksopp - Eple (Official Video)|Røyksopp|218',
    'cov|Eple - Royksopp (synth cover)|SynthGuy|200',
    'top|Eple|Røyksopp - Topic|216',
  ],
  [
    'mo lean on',
    'ok',
    'ok|Major Lazer & DJ Snake - Lean On (feat. MØ) [Official 4K Music Video]|Major Lazer Official|179',
    'cov|Lean On - Mo (cover)|Mo Sings|178',
  ],
  [
    'sondre justad nå har du fått meg',
    'ok|top',
    'ok|Sondre Justad - Nå har du fått meg (Official Video)|Sondre Justad|230',
    'top|Nå har du fått meg|Sondre Justad - Topic|228',
  ],
  [
    'sondre justad na har du fatt meg',
    'ok|top',
    'cov|Sondre Justad - Nå har du fått meg (cover)|Kari|230',
    'ok|Sondre Justad - Nå har du fått meg (Official Video)|Sondre Justad|230',
  ],
  [
    'fy faen hkeem',
    'ok|top',
    'ok|Hkeem - Fy Faen (feat. Temur)|Hkeem|182',
    'lyr|Fy Faen - Hkeem ft Temur (Lyrics)|NorskLyrics|182',
    'top|Fy Faen|Hkeem - Topic|181',
  ],
  [
    'kjøre ned til køben',
    'ok|top',
    'ok|Kjøre Ned Til Køben (Offisiell video)|Rølpegutta|190',
    'sup|Kjøre Ned Til Køben (Sped Up)|TikTok Norge|150',
  ],
  [
    'tix karantene',
    'ok|top',
    'ok|TIX - Karantene (Offisiell musikkvideo)|TIX|185',
    'par|TIX Karantene (parodi)|Gutta|170',
    'top|Karantene|TIX - Topic|181',
  ],
  [
    'staysman banjo',
    'ok|top',
    'ok|Staysman & Lazz - Banjo|Staysman & Lazz|180',
    'live|Staysman - Banjo (Allsang på grensen)|TV 2 Allsang|200',
  ],
  [
    'madcon beggin',
    'ok|top',
    "ok|Madcon - Beggin' (Official Video)|MadconVEVO|213",
    "mk|Måneskin - Beggin' (Lyrics)|7clouds|211",
    "top|Beggin'|Madcon - Topic|215",
  ],
  [
    'a-ha take on me',
    'ok|top',
    'ok|a-ha - Take On Me (Official Video) [4K]|a-ha|244',
    'live|a-ha - Take On Me (Live From MTV Unplugged)|a-ha|262',
    'top|Take On Me|a-ha - Topic|225',
  ],
  [
    'opus eric prydz',
    'ok|top',
    'ed|Eric Prydz - Opus (Four Tet Remix)|Eric Prydz|480',
    'ok|Eric Prydz - Opus|Eric Prydz|543',
    'top|Opus|Eric Prydz - Topic|543',
  ],
  [
    'eric prydz opus',
    'ok|top',
    'hol|Eric Prydz - Opus (HOLO Live)|Eric Prydz|560',
    'ok|Eric Prydz - Opus (Official Audio)|Eric Prydz|543',
  ],
  [
    'cola camelphat',
    'ok|top',
    'ext|CamelPhat & Elderbrook - Cola (Extended Mix)|Defected|412',
    'ok|CamelPhat & Elderbrook - Cola|Defected Records|216',
    'top|Cola|CamelPhat - Topic|216',
  ],
  [
    'cola camelphat extended mix',
    'ext',
    'ok|CamelPhat & Elderbrook - Cola|Defected Records|216',
    'ext|CamelPhat & Elderbrook - Cola (Extended Mix)|Defected|412',
  ],
  [
    'cola camelphat extended',
    'ext',
    'ok|CamelPhat & Elderbrook - Cola|Defected Records|216',
    'ext|CamelPhat & Elderbrook - Cola (Extended Mix)|Defected|412',
  ],
  [
    'one more time daft punk',
    'ok|top',
    'ok|Daft Punk - One More Time (Official Video)|Daft Punk|322',
    'boot|Daft Punk - One More Time (Hardstyle Bootleg)|HardHQ|240',
    'top|One More Time|Daft Punk - Topic|320',
  ],
  [
    'pepas farruko tiesto remix',
    'rmx',
    'ok|Farruko - Pepas (Official Video)|Farruko|288',
    'rmx|Farruko - Pepas (Tiësto Remix)|Tiësto|190',
  ],
  [
    'tiësto the business',
    'ok|top',
    'ok|Tiësto - The Business (Official Music Video)|Tiësto|165',
    'ext|Tiësto - The Business (Extended Mix)|Musical Freedom|245',
    'top|The Business|Tiësto - Topic|164',
  ],
  [
    'fisher losing it',
    'ok|top',
    'ok|FISHER - Losing It (Official Audio)|FISHER|248',
    'live|FISHER - Losing It @ Tomorrowland|Raver|220',
    'top|Losing It|FISHER - Topic|248',
  ],
  ['drove eller dodo', 'ok', 'ok|Dodo - Drove|Dodo|200'],
  [
    'alan waker faded',
    'ok',
    'ok|Alan Walker - Faded|Alan Walker|213',
    'fan|Alan Waker Faded piano|Tim|200',
  ],
  [
    'avici wake me up',
    'ok|top',
    'ok|Avicii - Wake Me Up (Official Video)|AviciiOfficialVEVO|272',
    'fan|Avici - Wake me up|user882|247',
    'top|Wake Me Up|Avicii - Topic|247',
  ],
  [
    'darude sand storm',
    'ok|top',
    'ok|Darude - Sandstorm (Official Video)|Darude|226',
    'x|Sand Storm Darude meme|Memes|60',
  ],
  [
    'martin garrix tomorrowland 2024',
    'set',
    'clip|Martin Garrix - Animals (Tomorrowland 2024)|Fan|200',
    'set|Martin Garrix LIVE @ Tomorrowland 2024 (Mainstage)|Tomorrowland|3600',
    'after|Tomorrowland 2024 Aftermovie|Tomorrowland|900',
  ],
  [
    'hardwell ultra 2024',
    'set',
    'set|HARDWELL LIVE AT ULTRA MIAMI 2024|UMF TV|3500',
    'id|Hardwell - ID (Ultra 2024)|Rips|210',
  ],
  [
    'fred again boiler room',
    'set',
    'set|Fred again.. ¦ Boiler Room: London|Boiler Room|4500',
    'clip|Fred again.. - Jungle Boiler Room|clips|120',
  ],
  [
    'shape of you',
    'ok|top',
    'ok|Ed Sheeran - Shape of You (Official Music Video)|Ed Sheeran|263',
    'sl|Shape of You|Slowed Songs|300',
    'dan|Shape of You - Ed Sheeran / Kyle Hanagami Choreography|Kyle Hanagami|240',
  ],
  [
    'despacito',
    'ok|top',
    'ok|Luis Fonsi - Despacito ft. Daddy Yankee|LuisFonsiVEVO|282',
    'cov|Despacito|Violin Boy|200',
    'top|Despacito|Luis Fonsi - Topic|229',
  ],
  [
    'where are u now',
    'ok|top',
    'ok|Jack Ü - Where Are Ü Now (with Justin Bieber)|Skrillex|251',
    'lyr|Where Are U Now (Lyrics) Jack U Justin Bieber|LyricHub|250',
  ],
  [
    'sandstorm',
    'ok|top',
    'ok|Darude - Sandstorm|Darude|226',
    'ten|Darude - Sandstorm (10 hours)|x|36000',
    'ear|Sandstorm|Earrape Central|220',
  ],
  [
    'turn down for what',
    'ok|top',
    'ok|DJ Snake, Lil Jon - Turn Down for What|DJSnakeVEVO|214',
    'cl|Turn Down For What (Clean)|Clean Songs|213',
    'par|Turn Down For What|Parody Crew|200',
  ],
  [
    'calvin harris summer',
    'ok|top',
    'ok|Calvin Harris - Summer (Official Video)|CalvinHarrisVEVO|234',
    'mix|Calvin Harris Summer Mix 2024|Deep|3600',
    'top|Summer|Calvin Harris - Topic|223',
  ],
  [
    'insomnia faithless',
    'ok|top',
    'ok|Faithless - Insomnia (Official Video)|Faithless|215',
    'live|Faithless - Insomnia Live at Pinkpop|Pinkpop|500',
    'top|Insomnia (Monster Mix)|Faithless - Topic|520',
  ],
  [
    'one night only',
    'ok',
    'ok|Broiler - One Night Only (Official Video)|Broiler|200',
    'x|One Night Stand Only|Q|200',
  ],
  [
    'the night marshmello',
    'ok',
    'ok|Marshmello - The Night (Official Video)|Marshmello|200',
    'x|Marshmello - The Nights Mashup|Rips|200',
  ],
  [
    'silence marshmello khalid',
    'ok',
    'ok|Marshmello ft. Khalid - Silence (Official Music Video)|Marshmello|190',
    'x|Silence - Marshmello Khalid (Live Lounge)|BBC|200',
  ],
  [
    'closer',
    'ok',
    'ok|The Chainsmokers - Closer (Lyric) ft. Halsey|ChainsmokersVEVO|262',
    'x|Closer|NineInch Fan|250',
    'kpop|Closer (Choreography)|Dance|200',
  ],
  [
    'piano man billy joel',
    'ok',
    'ok|Billy Joel - Piano Man (Official HD Video)|billyjoelVEVO|338',
    'x|Billy Joel - Piano Man (Live at Shea)|billyjoelVEVO|340',
  ],
  [
    'hey brother acoustic',
    'ac',
    'ok|Avicii - Hey Brother|AviciiOfficialVEVO|255',
    'ac|Avicii - Hey Brother (Acoustic)|Cover|255',
  ],
  [
    'strobe deadmau5 extended',
    'ext',
    'ok|deadmau5 - Strobe|deadmau5|217',
    'ext|deadmau5 - Strobe (Extended)|mau5trap|637',
  ],
  [
    'satisfaction benny benassi',
    'ok',
    'ok|Benny Benassi - Satisfaction (Official Video)|Ultra Records|220',
    'x|Benny Benassi Satisfaction hardstyle bootleg|HQ|220',
  ],
  [
    'with or without you u2',
    'ok',
    'ok|U2 - With Or Without You (Official Music Video)|U2VEVO|290',
    'x|With Or Without You - U2 (Karaoke)|Sing King|290',
  ],
  [
    'x ed sheeran shape',
    'ok',
    'ok|Ed Sheeran - Shape of You (Official Music Video)|Ed Sheeran|263',
    'x|x|qq|60',
  ],
  ['kids mgmt', 'ok', 'ok|MGMT - Kids (Official HD Video)|MGMT|300', 'x|Kids sing MGMT|School|300'],
  [
    'iron maiden',
    'ok',
    'ok|Iron Maiden - The Trooper (Official Video)|Iron Maiden|250',
    't|Iron Maiden - Iron Maiden|Iron Maiden|220',
  ],
  [
    'kaizers orchestra ompa til du dør',
    'ok',
    'ok|Kaizers Orchestra - Ompa til du dør|Kaizers Orchestra|290',
    'x|Ompa til du dor - cover Kaizers|L|290',
  ],
  [
    'dj snake lil jon turn down for what',
    'ok',
    'ok|DJ Snake, Lil Jon - Turn Down for What|DJSnakeVEVO|214',
    'x|Turn Down For What - DJ Snake Lil Jon (Bass Boosted)|BB|214',
  ],
  ['ready to go set', 'ok', 'ok|Republica - Ready To Go|Republica|230', 'x|Ready set go|T|230'],
  ['sett deg ned', 'ok', 'ok|Vamp - Sett deg ned|Vamp|230', 'x|Vamp konsert full|T|5000'],
  [
    'summer',
    'ok',
    'ok|Calvin Harris - Summer (Official Video)|CalvinHarrisVEVO|234',
    'x|Summer|Nature Sounds|4000',
  ],
  [
    'lady hear me tonight',
    'ok',
    'ok|Modjo - Lady (Hear Me Tonight) (Official Video)|ModjoVEVO|224',
    'x|Lady Hear Me Tonight (Slowed)|s|300',
  ],
];

test('a search puts the recording people meant first, both while typing and on Enter', () => {
  const wrong: string[] = [];
  for (const [query, wanted, ...pool] of searches)
    for (const typed of [query, `${query} audio`]) {
      const first = rankMusicSearch(typed, pool.map(candidate))[0].key;
      if (
        !wanted
          .split('|')
          .some((key) => key === first || (key === 'any' && first.startsWith('any')))
      )
        wrong.push(`${typed}: ${first}, not ${wanted}`);
    }
  assert.deepEqual(wrong, []);
});

/** A catalog song, the uploads that may be chosen (none when all are wrong), and the candidates. */
const songs: [
  label: string,
  title: string,
  artists: string[],
  seconds: number,
  wanted: string,
  candidates: string[],
][] = [
  [
    '8D re-upload first',
    'Blinding Lights',
    ['The Weeknd'],
    200.04,
    'top|ok',
    [
      '8d|The Weeknd - Blinding Lights (8D AUDIO)|8D Tunes|200',
      'top|Blinding Lights|The Weeknd - Topic|202',
    ],
  ],
  [
    'lyric re-upload, closer length',
    'Levels',
    ['Avicii'],
    199.9,
    'top|ok',
    ['lyr|Avicii - Levels (Lyrics)|7clouds|200', 'top|Levels|Avicii - Topic|203'],
  ],
  [
    'bootleg same length',
    'Levels',
    ['Avicii'],
    199.9,
    'top|ok',
    ['boot|Avicii - Levels (Hardstyle Bootleg)|HardHQ|200', 'top|Levels|Avicii - Topic|202'],
  ],
  [
    'bass boosted only',
    'Levels',
    ['Avicii'],
    199.9,
    '',
    ['bb|Avicii - Levels (Bass Boosted)|Bass Nation|200'],
  ],
  [
    'nightcore only, near length',
    'Rush E',
    ['Sheet Music Boss'],
    170,
    '',
    ['nc|Nightcore - Rush E Sheet Music Boss|NC|160'],
  ],
  [
    'piano tutorial',
    'Faded',
    ['Alan Walker'],
    212,
    'top',
    ['pi|Alan Walker - Faded (Piano Tutorial)|Pianella|210', 'top|Faded|Alan Walker - Topic|213'],
  ],
  [
    'festival mix vs original',
    'Animals',
    ['Martin Garrix'],
    192,
    'top',
    [
      'fm|Martin Garrix - Animals (Festival Mix)|EDM Rips|192',
      'top|Animals|Martin Garrix - Topic|193',
    ],
  ],
  [
    'VIP mix vs original',
    'Tremor',
    ['Dimitri Vegas & Like Mike', 'Martin Garrix'],
    210,
    'top',
    [
      'vip|Dimitri Vegas & Like Mike, Martin Garrix - Tremor (VIP Mix)|Rips|210',
      'top|Tremor|Dimitri Vegas & Like Mike - Topic|211',
    ],
  ],
  [
    'remixer in dash form',
    "Faded - Tiësto's Deep House Remix",
    ['Alan Walker', 'Tiësto'],
    269,
    'ok',
    [
      'orig|Alan Walker - Faded|Alan Walker|213',
      "ok|Alan Walker - Faded (Tiësto's Deep House Remix)|Alan Walker|270",
    ],
  ],
  [
    'wrong remixer same length',
    'Cola - Franky Rizardo Remix',
    ['CamelPhat', 'Elderbrook', 'Franky Rizardo'],
    380,
    'ok',
    [
      'bad|CamelPhat & Elderbrook - Cola (Robin Schulz Remix)|Defected|378',
      'ok|CamelPhat & Elderbrook - Cola (Franky Rizardo Remix)|Defected|380',
    ],
  ],
  [
    'wrong remixer long title',
    "Don't You Worry Child - Tom Staar Remix",
    ['Swedish House Mafia', 'John Martin'],
    380,
    '',
    ["bad|Swedish House Mafia - Don't You Worry Child (Joris Voorn Remix)|SHM|378"],
  ],
  [
    'wrong remixer one word name',
    'In The Name Of Love - Dallask Remix',
    ['Martin Garrix', 'Bebe Rexha'],
    220,
    '',
    ['bad|Martin Garrix & Bebe Rexha - In The Name Of Love (Snavs Remix)|STMPD|222'],
  ],
  [
    'original mix note',
    'Opus - Original Mix',
    ['Eric Prydz'],
    543,
    'ok',
    ['ok|Eric Prydz - Opus|Eric Prydz|543'],
  ],
  [
    'original mix note on upload',
    'Opus',
    ['Eric Prydz'],
    543,
    'ok',
    ['ok|Eric Prydz - Opus (Original Mix)|Eric Prydz|543'],
  ],
  [
    'radio edit topic',
    'Levels - Radio Edit',
    ['Avicii'],
    199,
    'top',
    ['ok|Avicii - Levels|AviciiOfficialVEVO|200', 'top|Levels (Radio Edit)|Avicii - Topic|199'],
  ],
  [
    'radio edit, only the official upload',
    'Titanium (feat. Sia) - Radio Edit',
    ['David Guetta', 'Sia'],
    245,
    'ok',
    ['ok|David Guetta - Titanium ft. Sia (Official Video)|David Guetta|246'],
  ],
  [
    'plain on Spotify, radio edit on Topic',
    "Don't You Worry Child",
    ['Swedish House Mafia', 'John Martin'],
    213,
    'top',
    ["top|Don't You Worry Child (Radio Edit)|Swedish House Mafia - Topic|213"],
  ],
  [
    'extended mix',
    'Cola - Extended Mix',
    ['CamelPhat', 'Elderbrook'],
    412,
    'ok',
    ['ok|CamelPhat & Elderbrook - Cola (Extended Mix)|Defected Records|412'],
  ],
  [
    'extended mix vs extended version',
    'Losing It - Extended',
    ['FISHER'],
    480,
    'ok',
    ['ok|FISHER - Losing It (Extended Mix)|Catch & Release|481'],
  ],
  [
    'club mix note dropped upload',
    'Pjanoo - Club Mix',
    ['Eric Prydz'],
    452,
    'ok',
    ['ok|Eric Prydz - Pjanoo (Club Mix)|Ministry of Sound|450'],
  ],
  [
    'remix word in album note',
    'Pepas - Tiësto Remix',
    ['Farruko', 'Tiësto'],
    190,
    'ok',
    ['ok|Farruko - Pepas (Tiësto Remix) [Official Audio]|Tiësto|190'],
  ],
  ['mixed note', 'Losing It - Mixed', ['FISHER'], 190, '', ['ok|FISHER - Losing It|FISHER|248']],
  [
    'edit note',
    'Innerbloom - Edit',
    ['RÜFÜS DU SOL'],
    220,
    'ok',
    ['ok|RÜFÜS DU SOL - Innerbloom (Edit)|RUFUS DU SOL|221'],
  ],
  [
    '& vs x',
    'Wizard',
    ['Martin Garrix', 'Jay Hardway'],
    283,
    'ok',
    ["ok|Martin Garrix x Jay Hardway - Wizard (Official Video)|Spinnin' Records|285"],
  ],
  [
    'lead billed as and',
    'In the Name of Love',
    ['Martin Garrix', 'Bebe Rexha'],
    195,
    'top',
    ['top|In the Name of Love|Martin Garrix - Topic|196'],
  ],
  [
    'label uploader',
    'Scary Monsters and Nice Sprites',
    ['Skrillex'],
    243,
    'ok',
    ['ok|SKRILLEX - Scary Monsters And Nice Sprites|NCS|244'],
  ],
  [
    'label uploader without artist',
    'Heroes Tonight',
    ['Janji', 'Johnning'],
    208,
    'ok',
    [
      'ok|Janji - Heroes Tonight (feat. Johnning) ¦ Progressive House ¦ NCS - Copyright Free Music|NoCopyrightSounds|208',
    ],
  ],
  [
    'VEVO glued channel, title without artist',
    'Blinding Lights',
    ['The Weeknd'],
    200,
    'ok',
    ['ok|Blinding Lights (Official Audio)|TheWeekndVEVO|202'],
  ],
  ['MØ', 'Final Song', ['MØ'], 235, 'ok', ['ok|MØ - Final Song (Official Video)|MØ|236']],
  [
    'MO without slash',
    'Final Song',
    ['MØ'],
    235,
    'ok',
    ['ok|MO - Final Song (Official Video)|MOMOMOYOUTHVEVO|236'],
  ],
  [
    'Röyksopp / Røyksopp',
    'Eple',
    ['Röyksopp'],
    216,
    'ok',
    ['ok|Røyksopp - Eple (Official Video)|Astralwerks|217'],
  ],
  [
    'RÜFÜS vs RUFUS',
    'Innerbloom',
    ['RÜFÜS DU SOL'],
    578,
    'ok',
    ['ok|RUFUS DU SOL - Innerbloom (Official Audio)|RUFUS DU SOL|578'],
  ],
  [
    'Norwegian title',
    'Nå har du fått meg',
    ['Sondre Justad'],
    230,
    'ok',
    ['ok|Sondre Justad - Nå har du fått meg (Offisiell video)|Sondre Justad|231'],
  ],
  ['aa spelling', 'Gå', ['Karpe'], 200, 'ok', ['ok|Karpe - Gå (Official Audio)|Karpe|201']],
  ['one letter title Å', 'Å', ['Karpe'], 200, 'ok', ['ok|Å|Karpe - Topic|200']],
  [
    'one digit title 7',
    '7',
    ['Catfish and the Bottlemen'],
    259,
    'ok',
    ['ok|7|Catfish and the Bottlemen - Topic|259'],
  ],
  [
    'title Video',
    'Video',
    ['India.Arie'],
    246,
    'ok',
    ['ok|India.Arie - Video (Official Video)|IndiaArieVEVO|246'],
  ],
  [
    'part 1 for part 2',
    'Mask Off, Pt. 2',
    ['Future'],
    204,
    '',
    ['bad|Future - Mask Off, Pt. 1|FutureVEVO|204'],
  ],
  [
    'dollar artist',
    'Praise The Lord (Da Shine) (feat. Skepta)',
    ['A$AP Rocky', 'Skepta'],
    205,
    'ok',
    ['ok|A$AP Rocky - Praise The Lord (Da Shine) (Official Video) ft. Skepta|ASAPROCKYUPTOWN|206'],
  ],
  [
    'same words different song',
    'The Nights',
    ['Avicii'],
    177,
    'top',
    [
      'bad|Avicii - Nights Like The Good Old Days Tribute|Fan|177',
      'top|The Nights|Avicii - Topic|177',
    ],
  ],
  [
    'superset title, same artist',
    'Spectre',
    ['Alan Walker'],
    227,
    'top',
    [
      'bad|Alan Walker - The Spectre (New Version)|Alan Walker|227',
      'top|Spectre|Alan Walker - Topic|228',
    ],
  ],
  [
    'cover by someone, title names artist',
    'Titanium (feat. Sia)',
    ['David Guetta', 'Sia'],
    245,
    'top',
    [
      'cov|Titanium - David Guetta ft. Sia (Covered by Madilyn)|Madilyn|245',
      'top|Titanium (feat. Sia)|David Guetta - Topic|246',
    ],
  ],
  [
    'official video longer intro',
    "Can't Hold Us (feat. Ray Dalton)",
    ['Macklemore & Ryan Lewis', 'Ray Dalton'],
    258,
    'top',
    [
      "ok|MACKLEMORE & RYAN LEWIS - CAN'T HOLD US|Macklemore|424",
      "top|Can't Hold Us (feat. Ray Dalton)|Macklemore & Ryan Lewis - Topic|259",
    ],
  ],
  [
    'apostrophe missing in upload',
    "Can't Hold Us (feat. Ray Dalton)",
    ['Macklemore & Ryan Lewis', 'Ray Dalton'],
    258,
    'ok',
    ['ok|Macklemore & Ryan Lewis - Cant Hold Us (feat. Ray Dalton)|Macklemore|259'],
  ],
  [
    'apostrophe missing, short title',
    "Don't",
    ['Ed Sheeran'],
    219,
    'ok',
    ['ok|Ed Sheeran - Dont (Official Audio)|Ed Sheeran|220'],
  ],
  [
    'live wanted',
    'Wake Me Up - Live',
    ['Avicii'],
    260,
    'ok',
    [
      'bad|Avicii - Wake Me Up (Official Video)|Avicii|262',
      'ok|Avicii - Wake Me Up (Live)|Avicii|262',
    ],
  ],
  [
    'akustisk',
    'Karantene',
    ['TIX'],
    181,
    'top',
    ['ak|TIX - Karantene (Akustisk)|P4|181', 'top|Karantene|TIX - Topic|182'],
  ],
];

function fixture(pool: string[]) {
  const store = new Store(':memory:'),
    providers = new Providers(store, {}),
    uses: unknown[] = [];
  providers.search = async (_query, _count, _music, _signal, _unverified, use) => {
    uses.push(use);
    return pool.map((value) => {
      const { key, ...track } = candidate(value);
      return { ...track, entryId: key, image: '' } as Track;
    });
  };
  return { store, providers, uses };
}

test('a catalog song finds the same recording, and nothing rather than another version', async () => {
  const wrong: string[] = [];
  for (const [label, title, artists, duration, wanted, pool] of songs) {
    const { store, providers } = fixture(pool);
    try {
      const found = await providers
        .matchSong({ title, artist: artists.join(', '), artists, duration })
        .catch((error: unknown) => {
          assert(error instanceof UserError);
        });
      const key = found
        ? candidate(pool.find((value) => candidate(value).id === found.id)!).key
        : '';
      if (!wanted.split('|').includes(key))
        wrong.push(`${label}: ${key || 'nothing'}, not ${wanted || 'nothing'}`);
    } finally {
      store.close();
    }
  }
  assert.deepEqual(wrong, []);
});

test('an upload that is declared as made by AI comes last', async () => {
  const { store, providers } = fixture([
    'made|Alan Walker - Faded|Other|212',
    'own|Faded|Alan Walker - Topic|213',
  ]);
  const search = providers.search.bind(providers);
  providers.search = async (...args) =>
    (await search(...args)).map((track, i) => (i ? track : { ...track, aiGenerated: true }));
  try {
    const found = await providers.matchSong({
      title: 'Faded',
      artist: 'Alan Walker',
      duration: 212,
    });
    assert.equal(found.artist, 'Alan Walker - Topic');
  } finally {
    store.close();
  }
});

test('a title that is spelled right wins over a neighbour that is one letter away', () => {
  const tracks = [
    candidate('near|Faded|Alan Walker - Topic|212'),
    candidate('right|Fated|Nosaj Thing - Topic|200'),
  ];
  assert.equal(rankMusicSearch('fated', tracks as never)[0].title, 'Fated');
  assert.equal(rankMusicSearch('faded', tracks as never)[0].title, 'Faded');
});

test('an outage in the middle of a list is not reported as songs without an upload', async () => {
  const store = new Store(':memory:'),
    providers = new Providers(store, {});
  try {
    let asked = 0,
      report: number[] = [];
    providers.matchSong = async (item) => {
      asked++;
      if (item.title === 't1') throw new NoMatchError('No upload.');
      if (Number(item.title.slice(1)) > 3)
        throw new UserError('YouTube search needs a break.', 503);
      return {
        ...candidate(`${item.title}|${item.title}|A|200`),
        entryId: item.title,
        image: '',
      };
    };
    const items = Array.from({ length: 50 }, (_, i) => ({
      title: 't' + i,
      artist: 'A',
      duration: 200,
    }));
    const match = (list: typeof items) =>
      (
        providers as unknown as {
          matchList: (list: typeof items, on: object) => Promise<Track[]>;
        }
      ).matchList(list, {
        skipped: (without: number, unchecked: number) => (report = [without, unchecked]),
      });
    assert.equal((await match(items)).length, 3);
    assert.deepEqual(report, [1, 46]);
    assert(asked < 15, `${asked} lookups against a source that is down`);
    await assert.rejects(match([items[1], ...items.slice(10)]), /needs a break/);
  } finally {
    store.close();
  }
});

test('one unknown song does not take a list with it, and the first song is ready early', async () => {
  const { store, providers, uses } = fixture(['a|Known|Artist - Topic|200']);
  const song = (title: string) => ({ title, artist: 'Artist', duration: 200 });
  try {
    providers.spotify = async () => [
      song('Known'),
      song('Entirely different words'),
      song('Known'),
    ];
    const link = 'https://open.spotify.com/playlist/' + 'a'.repeat(22),
      events: string[] = [];
    const tracks = await providers.resolve(link, undefined, undefined, {
      first: (track) => events.push('first ' + track.title),
      skipped: (count) => events.push('skipped ' + count),
    });
    assert.deepEqual(
      tracks.map((track) => track.title),
      ['Known', 'Known'],
    );
    assert.deepEqual(events, ['first Known', 'skipped 1']);
    assert(
      uses.every((use) => use === null),
      'a long list leaves the result page alone',
    );

    providers.spotify = async () => [song('Nothing fits'), song('Nothing here either')];
    await assert.rejects(providers.resolve(link), /reliable audio match for Artist - Nothing/);

    // One link costs no daily search as long as the result page answers.
    uses.length = 0;
    providers.spotify = async () => [song('Known, once')];
    await providers.resolve(link).catch(() => {});
    assert.deepEqual(uses, ['search']);
  } finally {
    store.close();
  }
});
