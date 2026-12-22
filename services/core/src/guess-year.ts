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
  deck: Entry[];
  ready: { song: YearSong; at: number }[];
  flight?: Promise<void>;
};
const AT_ONCE = 3;
/** A video can be taken down, so a found one is only trusted this long. */
const FRESH_MS = 6 * 60 * 60_000;
const REST_MS = 60_000;
/** Anybody can open a game room. This is the most they can make YouTube look up together. */
const LOOKUPS_PER_HOUR = 300;
/** YouTube shows the title of the video, so a year in it is the answer. */
const NAMES_A_YEAR = /(?<!\d)(?:19|20)\d{2}(?!\d)/;

/**
 * Songs for "guess the year". The videos play in YouTube's own visible player on the website, which
 * shows the title. That is why this game never asks for the title. Nothing is downloaded here.
 */
export class YearSongs {
  private readonly match: (song: CatalogSong) => Promise<Track>;
  private readonly now: () => number;
  private readonly collections: Collection[];
  private restUntil = 0;
  private hour = { until: 0, count: 0 };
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
    const all = new Map(
      packs.flatMap((pack) => pack.songs).map((song) => [`${song.title}\n${song.artist}`, song]),
    );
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
      ready: this.fresh(collection),
    }));
  }
  has(id: string) {
    return this.collections.some((collection) => collection.id === id);
  }
  private fresh(collection: Collection) {
    const oldest = this.now() - FRESH_MS;
    collection.ready = collection.ready.filter(({ at }) => at > oldest);
    return collection.ready.length;
  }
  /** Finds songs until `count` are ready. Stops early when YouTube does not answer. */
  async prepare(id: string, count: number): Promise<void> {
    const collection = this.collections.find((item) => item.id === id);
    if (!collection) return;
    while (this.fresh(collection) < count) {
      const flight = (collection.flight ??= this.lookUp(collection)?.finally(() => {
        collection.flight = undefined;
      }));
      if (!flight) return;
      await flight;
    }
  }
  private lookUp(collection: Collection): Promise<void> | undefined {
    const now = this.now();
    if (this.hour.until <= now) this.hour = { until: now + 60 * 60_000, count: 0 };
    if (now < this.restUntil || this.hour.count + AT_ONCE > LOOKUPS_PER_HOUR) return;
    if (!collection.deck.length) {
      const waiting = new Set(collection.ready.map(({ song }) => `${song.title}\n${song.artist}`));
      const rest = collection.songs.filter((song) => !waiting.has(`${song.title}\n${song.artist}`));
      while (rest.length) collection.deck.push(...rest.splice(randomInt(rest.length), 1));
    }
    const next = collection.deck.splice(0, AT_ONCE);
    if (!next.length) return;
    this.hour.count += next.length;
    return Promise.all(next.map((song) => this.find(song))).then((found) => {
      const songs = found.filter((song) => song !== null && song !== undefined);
      collection.ready.push(...songs.map((song) => ({ song, at: this.now() })));
      // Every lookup failed, so the source is down. Leave it alone for a while.
      if (found.every((song) => song === undefined)) this.restUntil = this.now() + REST_MS;
    });
  }
  /** Null is a song without a usable video. Undefined says YouTube did not answer. */
  private async find(entry: Entry): Promise<YearSong | null | undefined> {
    try {
      const { title, artist, seconds: duration, year } = entry,
        track = await this.match({ title, artist, duration });
      if (
        !track.embeddable ||
        track.live ||
        (track.source ?? 'youtube') !== 'youtube' ||
        !/^[\w-]{11}$/.test(track.id) ||
        NAMES_A_YEAR.test(track.title)
      )
        return null;
      // Past the intro, where people start to recognise a song.
      return { title, artist, year, video: { id: track.id, start: Math.floor(duration / 4) } };
    } catch (error) {
      return error instanceof NoMatchError ? null : undefined;
    }
  }
  /** The songs of one game. They leave the pile, so the next game gets other ones. */
  take(id: string, count: number): YearSong[] {
    const collection = this.collections.find((item) => item.id === id);
    if (!collection || this.fresh(collection) < count)
      throw new UserError('Still finding the songs. Press start again in a moment.', 503);
    return collection.ready.splice(0, count).map(({ song }) => song);
  }
}
