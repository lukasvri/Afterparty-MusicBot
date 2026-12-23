import { randomInt, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { BufferedTrack, Prepared } from './audio.ts';
import { cut } from './player-message.ts';
import type { Providers } from './providers.ts';
import { isRadioMusic, radioArtist, radioTitle, songIdentity } from './radio.ts';
import type { Store } from './store.ts';
import { NoMatchError, UserError, type Track } from './types.ts';

/** A song for the quiz. Finding its recording may need a search. */
export type QuizSong = { title: string; artist: string; find: () => Promise<Track> };
type Pack = {
  id: string;
  name: string;
  /** The year is when the song first came out. Songs whose sources disagree have none. */
  songs: [title: string, artist: string, seconds: number, year?: number][];
};
export const SONG_PACKS = JSON.parse(
  readFileSync(new URL('./voice-quiz-songs.json', import.meta.url), 'utf8'),
) as Pack[];
export const QUIZ_PACKS: { id: string; name: string }[] = [
  ...SONG_PACKS.map(({ id, name }) => ({ id, name })),
  { id: 'mix', name: 'A mix of everything' },
  { id: 'server', name: 'Songs this server has played' },
];
export const QUIZ_ROUNDS = { min: 3, max: 20, usual: 10 };
const CHOICES = 4;
/** With fewer songs the same ones come back all the time. */
const FEWEST_SONGS = 8;
const LABEL = 80;
/** Lookups that fail in a row before the music source is left alone. */
const FAILURES = 4;
/** Songs without a usable upload in one search for the next song. */
const TRIES = 8;
const SILENT_ROUNDS = 3;
/** Heard at the least, also when everybody answers late. */
const SNIPPET_SECONDS = 45;
const BUFFERED_FRAMES = 50;
const RECENT = 'guess-recent';

const label = ({ title, artist }: Pick<QuizSong, 'title' | 'artist'>) => {
  const text = `${title} · ${artist}`;
  return text.length > LABEL ? cut(text, LABEL - 1).trimEnd() + '…' : text;
};
function shuffled<T>(items: readonly T[]) {
  const all = [...items];
  for (let i = all.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [all[i], all[j]] = [all[j], all[i]];
  }
  return all;
}
/** What this server has heard, one entry for each song. Those need no new search. */
function playedSongs(providers: Providers): QuizSong[] {
  const songs = new Map<string, QuizSong>();
  for (const track of providers.radioHistory()) {
    const title = radioTitle(track),
      artist = radioArtist(track);
    if (track.concert || !title || !artist || !isRadioMusic(track)) continue;
    songs.set(songIdentity(track), {
      title,
      artist,
      find: async () => ({ ...track, entryId: randomUUID() }),
    });
  }
  return [...songs.values()];
}
export function quizSongs(pack: string, providers: Providers): QuizSong[] {
  if (pack === 'server') {
    const songs = playedSongs(providers);
    if (songs.length < FEWEST_SONGS)
      throw new UserError(
        `This server has not played enough different songs yet. It has ${songs.length} of the ${FEWEST_SONGS} a game needs.`,
      );
    return songs;
  }
  const chosen = SONG_PACKS.filter(({ id }) => id === pack || pack === 'mix');
  if (!chosen.length) throw new UserError('Choose one of the listed song collections.');
  const songs = new Map<string, QuizSong>();
  for (const [title, artist, duration] of chosen.flatMap((p) => p.songs)) {
    const song = { title, artist };
    songs.set(label(song), {
      ...song,
      find: () => providers.matchSong({ ...song, duration }, 'link'),
    });
  }
  return [...songs.values()];
}

/** What the game needs from Discord and the audio player. */
export type QuizHost = {
  prepare(track: Track, offset: number, signal: AbortSignal): Promise<Prepared>;
  play(song: BufferedTrack, offset: number): QuizSound;
  /** The people who can hear the game. */
  listeners(): string[];
  /** Draws the card for the present state. */
  show(): Promise<unknown>;
  /** The game is over and the music may go on. */
  over(): void;
};
export type QuizSound = { heard: Promise<boolean>; fade(): void; stop(): void };
export type QuizEnd = 'finished' | 'stopped' | 'silent' | 'source';
type Loaded = { song: QuizSong; ready: BufferedTrack; offset: number };

/**
 * One game: loading, then a question and its answer for every round, then the results.
 * The song never reaches the queue, the player message, the history or the website.
 */
export class VoiceQuiz {
  readonly id = randomUUID().slice(0, 8);
  readonly pack: string;
  readonly rounds: number;
  phase: 'loading' | 'question' | 'answer' | 'over' = 'loading';
  end: QuizEnd | null = null;
  round = 0;
  choices: string[] = [];
  right = -1;
  /** The recording of this round. Only for the answer. */
  track: Track | null = null;
  endsAt = 0;
  answers = new Map<string, { choice: number; points: number }>();
  scores = new Map<string, { points: number; right: number }>();
  private readonly songs: QuizSong[];
  private waiting: QuizSong[];
  private readonly host: QuizHost;
  private readonly store: Store;
  private readonly timing: { answerMs: number; revealMs: number };
  private readonly abort = new AbortController();
  private sound: QuizSound | null = null;
  private startedAt = 0;
  private wake: (() => void) | null = null;
  constructor(
    pack: string,
    rounds: number,
    songs: QuizSong[],
    host: QuizHost,
    store: Store,
    timing: { answerMs: number; revealMs: number },
  ) {
    this.pack = pack;
    this.songs = songs;
    this.rounds = Math.min(rounds, songs.length);
    this.host = host;
    this.store = store;
    this.timing = timing;
    // Songs from the latest games rest, but never so many that the rest is predictable.
    const resting = new Set(this.recent().slice(0, Math.floor(songs.length / 2)));
    this.waiting = [
      ...shuffled(songs.filter((song) => !resting.has(label(song)))),
      ...shuffled(songs.filter((song) => resting.has(label(song)))),
    ];
  }
  private recent() {
    return this.store.get<string[]>(RECENT, []);
  }
  /** Finds the next song that really gives sound, and holds its first second ready. */
  private async load(): Promise<Loaded | null> {
    const { signal } = this.abort;
    for (let tries = 0, failures = 0; tries < TRIES && failures < FAILURES; tries++) {
      const song = this.waiting.shift();
      if (!song || signal.aborted) return null;
      try {
        const track = await song.find();
        if (signal.aborted) return null;
        // Past the intro, where people start to recognise a song.
        const place = track.duration * (0.2 + randomInt(26) / 100),
          offset = Math.floor(Math.max(0, Math.min(place, track.duration - SNIPPET_SECONDS)));
        const prepared = await this.host.prepare(track, offset, signal),
          frames: Buffer[] = [];
        while (frames.length < BUFFERED_FRAMES) {
          const frame = await prepared.decoder.frame();
          if (!frame) break;
          frames.push(frame);
        }
        if (frames.length === BUFFERED_FRAMES)
          return { song, ready: { ...prepared, frames }, offset };
        prepared.decoder.stop();
      } catch (error) {
        // A song without a fitting upload says nothing about the source.
        if (!(error instanceof NoMatchError)) failures++;
      }
    }
    return null;
  }
  private pickChoices(song: QuizSong) {
    const own = label(song),
      others = shuffled(this.songs.filter((other) => other.title !== song.title)),
      wrong = new Map<string, QuizSong>();
    // Another artist first: two songs by the same one are for small collections only.
    for (const other of [...others.filter((o) => o.artist !== song.artist), ...others]) {
      if (wrong.size === CHOICES - 1) break;
      if (label(other) !== own) wrong.set(label(other), other);
    }
    this.choices = shuffled([own, ...wrong.keys()]);
    this.right = this.choices.indexOf(own);
  }
  /** Ends early when everybody has answered or the game stops. */
  private wait(ms: number) {
    return new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.wake = null;
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.wake = done;
      if (this.end) done();
    });
  }
  async run() {
    let silent = 0,
      mute = 0,
      next = this.load();
    while (!this.end) {
      const loaded = await next;
      if (this.end) break;
      // A small collection can run out of usable songs. That is an ordinary end.
      if (!loaded) return this.finish(this.round && !this.waiting.length ? 'finished' : 'source');
      const { song, ready, offset } = loaded;
      this.sound = this.host.play(ready, offset);
      const heard = await this.sound.heard;
      if (this.end) break;
      if (!heard) {
        this.sound.stop();
        if (++mute === SILENT_ROUNDS) return this.finish('source');
        next = this.load();
        continue;
      }
      mute = 0;
      this.round++;
      this.track = ready.track;
      this.answers = new Map();
      this.pickChoices(song);
      this.store.cache(RECENT, [label(song), ...this.recent()].slice(0, 200));
      this.phase = 'question';
      this.endsAt = Date.now() + this.timing.answerMs;
      this.startedAt = performance.now();
      const last = this.round >= this.rounds;
      if (!last) next = this.load();
      void this.host.show();
      await this.wait(this.timing.answerMs);
      if (this.end) break;
      this.phase = 'answer';
      for (const [player, { choice, points }] of this.answers) {
        const score = this.scores.get(player) ?? { points: 0, right: 0 };
        if (choice === this.right) {
          score.points += points;
          score.right++;
        }
        this.scores.set(player, score);
      }
      silent = this.answers.size ? 0 : silent + 1;
      void this.host.show();
      await this.wait(this.timing.revealMs);
      // Finding the next song can take longer than this. Music is better than silence.
      if (!last && silent < SILENT_ROUNDS) await next;
      if (this.end) break;
      this.sound.fade();
      await this.wait(400);
      this.sound.stop();
      if (this.end) break;
      if (last) return this.finish('finished');
      if (silent === SILENT_ROUNDS) return this.finish('silent');
    }
    // A song that got ready too late would keep its decoder.
    (await next)?.ready.decoder.stop();
  }
  /** Takes one answer. The clock of this process decides how fast it was. */
  answer(player: string, round: number, choice: number) {
    if (this.end) throw new UserError('This game is over. Start a new one with `/guess start`.');
    if (this.phase !== 'question' || round !== this.round)
      throw new UserError('That round is over. Wait for the next song.');
    if (!this.choices[choice]) throw new UserError('Choose one of the four songs.');
    if (this.answers.has(player)) throw new UserError('You have already answered this round.');
    const used = Math.min(1, (performance.now() - this.startedAt) / this.timing.answerMs);
    this.answers.set(player, { choice, points: Math.round(1000 - 900 * used) });
    if (this.host.listeners().every((id) => this.answers.has(id))) this.wake?.();
    return this.choices[choice];
  }
  finish(end: QuizEnd = 'stopped') {
    if (this.end) return;
    this.end = end;
    this.phase = 'over';
    this.abort.abort();
    this.sound?.stop();
    this.wake?.();
    this.host.over();
    void this.host.show();
  }
  /** The engine needs the voice channel, or has lost it. */
  stop() {
    this.finish('stopped');
  }
  /** Best first. People who only guessed wrong are listed too. */
  ranking() {
    return [...this.scores]
      .map(([player, score]) => ({ player, ...score }))
      .sort((a, b) => b.points - a.points || b.right - a.right);
  }
}
