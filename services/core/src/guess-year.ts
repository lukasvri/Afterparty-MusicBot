import { randomInt } from 'node:crypto';
import type { GuessCategorySummary, YearSong } from './guess-catalog.ts';
import type { CatalogSong } from './matching.ts';
import { NoMatchError, UserError, type Track } from './types.ts';
import { SONG_PACKS } from './voice-quiz.ts';

type Entry = { title: string; artist: string; seconds: number; year: number };
type Collection = {
  id: string;
  name: string;
  songs: Entry[];
  /** Not drawn yet, in random order. A song comes back only when all of them have been drawn. */
  deck: Entry[];
  ready: Entry[];
  flight?: Promise<void>;
};
const AT_ONCE = 3;
/** A video can be taken down and a new one can appear, so an answer is only trusted this long. */
const FRESH_MS = 6 * 60 * 60_000;
const REST_MS = 60_000;
/** YouTube shows the title of the video, so a year in it is the answer. */
const NAMES_A_YEAR = /(?<!\d)(?:19|20)\d{2}(?!\d)/;
const key = ({ title, artist }: Pick<Entry, 'title' | 'artist'>) => `${title}\n${artist}`;

/**
 * Songs for "guess the year". The videos play in YouTube's own visible player on the website, which
 * shows the title. That is why this game never asks for the title. Nothing is downloaded here.
 *
 * Anybody can open a game room. All rooms share what is found, also that a song has no video, so
 * together they can never look up more than the songs in the file every six hours.
 */
export class YearSongs {
  private readonly match: (song: CatalogSong) => Promise<Track>;
  private readonly now: () => number;
  private readonly collections: Collection[];
  /** Null is a song without a usable video. */
  private readonly videos = new Map<string, { video: YearSong['video'] | null; until: number }>();
  private restUntil = 0;
  constructor(match: (song: CatalogSong) => Promise<Track>, now: () => number = Date.now) {
    this.match = match;
    this.now = now;
    const packs = SONG_PACKS.map(({ id, name, songs }) => ({
      id: `year-${id}`,
      name,
      songs: songs.flatMap(([title, artist, seconds, year]) =>
        year ? [{ title, artist, seconds, year }] : [],
      ),
    }));
    const all = new Map(packs.flatMap((pack) => pack.songs).map((song) => [key(song), song]));
    this.collections = [
      { id: 'year-mix', name: 'A mix of everything', songs: [...all.values()] },
      ...packs,
    ].map((pack) => ({ ...pack, deck: [], ready: [] }));
  }
  categories(): GuessCategorySummary[] {
    return this.collections.map((collection) => ({
      id: collection.id,
      name: collection.name,
      available: collection.songs.length > 0,
      count: collection.songs.length,
      asks: 'year',
      ready: this.usable(collection),
    }));
  }
  has(id: string) {
    return this.collections.some((collection) => collection.id === id);
  }
  /** Undefined is a song nobody has asked YouTube about lately. */
  private known(song: Entry) {
    const found = this.videos.get(key(song));
    return found && found.until > this.now() ? found.video : undefined;
  }
  private usable(collection: Collection) {
    collection.ready = collection.ready.filter((song) => this.known(song));
    return collection.ready.length;
  }
  /** Finds songs until `count` are ready, or until there is nobody left to ask. */
  async prepare(id: string, count: number): Promise<void> {
    const collection = this.collections.find((item) => item.id === id);
    if (!collection) return;
    while (this.usable(collection) < count) {
      const flight = (collection.flight ??= this.lookUp(collection)?.finally(() => {
        collection.flight = undefined;
      }));
      if (!flight) return;
      await flight;
    }
  }
  private draw(collection: Collection): Entry[] {
    const resting = this.now() < this.restUntil;
    for (let refilled = false; ; refilled = true) {
      const next = collection.deck
        .filter((song) => this.known(song) || (this.known(song) === undefined && !resting))
        .slice(0, AT_ONCE);
      if (next.length || refilled) {
        collection.deck = collection.deck.filter((song) => !next.includes(song));
        return next;
      }
      const rest = collection.songs.filter((song) => !collection.ready.includes(song));
      collection.deck = [];
      while (rest.length) collection.deck.push(...rest.splice(randomInt(rest.length), 1));
    }
  }
  private lookUp(collection: Collection): Promise<void> | undefined {
    const next = this.draw(collection);
    if (!next.length) return;
    const unknown = next.filter((song) => this.known(song) === undefined);
    return Promise.all(unknown.map((song) => this.find(song))).then((answers) => {
      // Every lookup failed, so the source is down. Leave it alone for a while.
      if (unknown.length && answers.every((answered) => !answered))
        this.restUntil = this.now() + REST_MS;
      collection.ready.push(...next.filter((song) => this.known(song)));
    });
  }
  /** False when YouTube did not answer. */
  private async find(entry: Entry) {
    let video: YearSong['video'] | null = null,
      answered = true;
    try {
      const { title, artist, seconds: duration } = entry,
        track = await this.match({ title, artist, duration });
      if (
        track.embeddable &&
        !track.live &&
        (track.source ?? 'youtube') === 'youtube' &&
        /^[\w-]{11}$/.test(track.id) &&
        !NAMES_A_YEAR.test(track.title)
      )
        // Past the intro, where people start to recognise a song.
        video = { id: track.id, start: Math.floor(duration / 4) };
    } catch (error) {
      answered = error instanceof NoMatchError;
    }
    const until = this.now() + (answered ? FRESH_MS : REST_MS);
    this.videos.set(key(entry), { video, until });
    return answered;
  }
  /** The songs of one game. The next game gets other ones, as long as there are any. */
  take(id: string, count: number): YearSong[] {
    const collection = this.collections.find((item) => item.id === id);
    if (!collection || this.usable(collection) < count)
      throw new UserError('Still finding the songs. Press start again in a moment.', 503);
    return collection.ready.splice(0, count).map((song) => ({
      title: song.title,
      artist: song.artist,
      year: song.year,
      video: this.known(song)!,
    }));
  }
}
