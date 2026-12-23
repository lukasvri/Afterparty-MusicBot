import { randomUUID } from 'node:crypto';
import { ConcertQueue } from './concert-queue.ts';
import { Engine, playAgain } from './engine.ts';
import { startTime } from './places.ts';
import { MUSIC_LINES } from './music-links.ts';
import { youtubeId, type ListProgress } from './providers.ts';
import { UserError, type Track, type Settings, type SavedQueue } from './types.ts';
import { validSettingValue } from './settings.ts';

const REVISION_ACTIONS = new Set([
  'pause',
  'resume',
  'skip',
  'next',
  'seek',
  'seek-relative',
  'replay',
  'unskip',
  'remove',
  'move',
  'jump',
  'clear',
  'shuffle',
  'cleanup-duplicates',
  'snapshot-restore',
  'snapshot-load',
]);

/** These act on music that is silent while a game has the voice channel. */
const PLAYBACK_ACTIONS = new Set([
  'pause',
  'resume',
  'skip',
  'next',
  'jump',
  'unskip',
  'seek',
  'seek-relative',
  'replay',
]);

function replayTrack(track: Track): Track {
  // Restoring history or a saved queue is an explicit selection, so automatic
  // radio exclusions must not discard the chosen recording later in the queue.
  const selected = { ...playAgain(track), radio: false };
  delete selected.radioRelatedTo;
  return selected;
}

type AddOptions = {
  next?: boolean;
  immediate?: boolean;
  shuffle?: boolean;
  concert?: boolean;
  moderated?: boolean;
};
type Find = (
  offerStartupSource: ((prime: () => void) => void) | undefined,
  signal: AbortSignal | undefined,
  progress: ListProgress,
) => Promise<Track[]>;

export class Commands {
  engine: Engine;
  concertQueue: ConcertQueue;
  activity: {
    at: string;
    text: string;
  }[] = [];
  sleep: ReturnType<typeof setTimeout> | null = null;
  sleepUntil: number | null = null;
  enqueueTail: Promise<unknown> = Promise.resolve();
  private pendingAdds = 0;
  disconnect: (() => void) | null = null;
  diagnostic: (() => Promise<string>) | null = null;
  constructor(engine: Engine) {
    this.engine = engine;
    this.concertQueue = new ConcertQueue(engine);
  }
  note(text: string) {
    this.activity.unshift({ at: new Date().toISOString(), text });
    this.activity = this.activity.slice(0, 20);
  }
  /** The songs of one search or link. A link to a moment in one video starts there. */
  private async find(query: string, ...how: Parameters<Find>) {
    const tracks = await this.engine.providers.resolve(query, ...how);
    const start = tracks.length === 1 && youtubeId(query.trim()) ? startTime(query.trim()) : 0;
    return start && !tracks[0].live && start < tracks[0].duration
      ? [{ ...tracks[0], offset: start }]
      : tracks;
  }
  async add(query: string, author = 'website', options: AddOptions = {}) {
    return this.addFound(
      (...how) => this.find(query, ...how),
      author,
      options,
      Boolean(youtubeId(query.trim())),
    );
  }
  /**
   * Several searches or links, looked up one after another and queued together in that order. So
   * `next` puts all of them after this song, and `immediate` interrupts only once.
   */
  async addMany(queries: string[], author = 'website', options: AddOptions = {}) {
    const e = this.engine,
      epoch = e.queueGeneration,
      failed: string[] = [];
    const count = await this.addFound(
      async (_prime, _signal, progress) => {
        const found: Track[] = [];
        let missing = 0,
          unchecked = 0,
          reason: unknown;
        for (const query of queries.slice(0, MUSIC_LINES)) {
          if (epoch !== e.queueGeneration || !e.connected) break;
          try {
            const tracks = await this.find(query, undefined, undefined, {
              skipped: (without, untried) => {
                missing += without;
                unchecked += untried;
              },
            });
            // An idle bot plays the first one while it looks for the rest.
            if (!found.length && tracks.length) progress.first?.(tracks[0]);
            found.push(...tracks);
          } catch (error) {
            reason ??= error;
            failed.push(query);
          }
        }
        if (!found.length && reason) throw reason;
        progress.skipped?.(missing, unchecked);
        return found.slice(0, e.settings.playlistLimit);
      },
      author,
      options,
    );
    return { count, failed: [...failed, ...queries.slice(MUSIC_LINES)] };
  }
  private async addFound(find: Find, author: string, options: AddOptions, oneVideo = false) {
    const e = this.engine,
      epoch = e.queueGeneration;
    const coldStart =
      this.pendingAdds === 0 &&
      e.connected &&
      !e.current &&
      !e.queue.length &&
      !options.immediate &&
      !options.moderated &&
      oneVideo;
    const startup = coldStart ? new AbortController() : undefined;
    const abortStopped = () => {
      if (epoch !== e.queueGeneration || !e.connected)
        startup?.abort(new UserError('Playback stopped before the search finished.'));
    };
    if (startup) e.on('state', abortStopped);
    let prime: (() => void) | undefined;
    let missing = 0,
      unchecked = 0;
    let open!: (first?: Track) => void;
    const opening = new Promise<Track | undefined>((resolve) => (open = resolve));
    const found = find(
      startup
        ? (source) => {
            prime = source;
          }
        : undefined,
      startup?.signal,
      {
        first: open,
        skipped: (without, untried) => {
          missing = without;
          unchecked = untried;
        },
      },
    )
      .finally(() => open())
      .then(
        (tracks) => ({ tracks }),
        (error) => ({ error }),
      );
    e.addsOnTheirWay = ++this.pendingAdds;
    const result = this.enqueueTail
      .catch(() => {})
      .then(async () => {
        const own = (t: Track): Track => ({
          ...t,
          requestedBy: author,
          concert: options.concert === true,
        });
        // Matching a long list takes a while. Its first song can already play meanwhile.
        const first = await opening;
        let started = false;
        if (
          first &&
          !options.shuffle &&
          !options.moderated &&
          !options.concert &&
          epoch === e.queueGeneration &&
          e.connected &&
          !e.current &&
          !e.queue.length
        )
          started = e.enqueue([own(first)]) > 0;
        e.listOnItsWay = started;
        const outcome = await found.finally(() => (e.listOnItsWay = false));
        if ('error' in outcome) throw outcome.error;
        const tracks = outcome.tracks.slice(started ? 1 : 0).map(own);
        if (
          options.concert &&
          (!tracks.length || tracks.some((t) => t.source !== 'youtube' || !t.embeddable))
        )
          throw new UserError(
            'This video cannot be shown in Afterparty. Choose another YouTube video.',
          );
        if (epoch !== e.queueGeneration || !e.connected)
          throw new UserError('Playback stopped before the search finished.');
        if (options.shuffle)
          for (let i = tracks.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [tracks[i], tracks[j]] = [tracks[j], tracks[i]];
          }
        let count: number;
        if (started) {
          // Every other song can be the first one again, under another link.
          const others = tracks.filter((t) => t.id !== first!.id);
          count = 1 + (others.length ? e.enqueue(others) : 0);
        } else
          count =
            options.moderated && this.concertQueue.request(tracks)
              ? tracks.length
              : e.enqueue(tracks, options.next, options.immediate, prime);
        e.lastMissing = missing;
        e.lastUnchecked = unchecked;
        this.note(
          options.concert ? 'Added a concert to Discord and Afterparty' : 'Added music to Discord',
        );
        return count;
      });
    this.enqueueTail = result;
    try {
      return await result;
    } finally {
      if (startup) e.off('state', abortStopped);
      e.addsOnTheirWay = --this.pendingAdds;
    }
  }
  /** Stops the music at a moment that also holds when the bot restarts before it. */
  private sleepAt(until: number) {
    this.engine.store.set('sleep-until', until);
    this.sleepTimer(until);
  }
  private sleepTimer(until: number) {
    if (this.sleep) clearTimeout(this.sleep);
    this.sleepUntil = until;
    this.sleep = setTimeout(
      () => {
        this.cancelSleep();
        this.engine.stop();
      },
      Math.max(0, until - Date.now()),
    );
  }
  cancelSleep() {
    if (this.sleep) clearTimeout(this.sleep);
    this.sleep = null;
    if (this.sleepUntil === null) return;
    this.sleepUntil = null;
    // The music has to stop at this moment, whether or not the disk takes the note.
    this.engine.store.trySave(() => this.engine.store.set('sleep-until', null));
  }
  /** Call before saved playback continues. A moment that has passed stops it here. */
  restoreSleep() {
    const until = this.engine.store.get<number | null>('sleep-until', null);
    if (until === null) return;
    if (until > Date.now()) return this.sleepTimer(until);
    // A full disk must not keep the server from starting.
    this.engine.store.cache('sleep-until', null);
    this.engine.stop();
  }
  async execute(
    input: Record<string, unknown>,
    scope: 'public' | 'admin' | 'discord' = 'admin',
    author = 'website',
  ) {
    const e = this.engine,
      action = String(input.action);
    if (
      scope === 'public' &&
      ['pause', 'resume', 'skip'].includes(action) &&
      (!e.current?.concert || input.playbackKey !== 'core:' + e.current.entryId)
    )
      throw new UserError('The concert has changed. Refresh the page and try again.', 409);
    if (scope === 'public' && !['pause', 'resume', 'skip', 'enqueue'].includes(action))
      throw new UserError('This action requires administrator access.', 403);
    if (
      REVISION_ACTIONS.has(action) &&
      typeof input.queueRevision === 'string' &&
      input.queueRevision !== e.revision()
    )
      throw new UserError('The queue has changed. Refresh and try again.', 409);
    if (
      ['pause', 'resume', 'skip', 'next', 'jump', 'unskip', 'enqueue', 'seek'].includes(action) &&
      !e.connected
    )
      throw new UserError('Start the bot in a Discord voice channel first.', 409);
    if (e.lent && PLAYBACK_ACTIONS.has(action))
      throw new UserError(
        'Guess the Song is playing. The music continues after the game, or when you use `/guess stop`.',
        409,
      );
    switch (action) {
      case 'enqueue': {
        if (
          scope === 'public' &&
          (typeof input.videoId !== 'string' || !/^[\w-]{11}$/.test(input.videoId))
        )
          throw new UserError('Choose a YouTube video.');
        await this.add(String(input.query ?? input.videoId ?? ''), author, {
          next: Boolean(input.next),
          immediate: Boolean(input.immediate),
          shuffle: Boolean(input.shuffle),
          moderated: scope === 'public',
          concert: scope === 'public' || input.concert === true,
        });
        break;
      }
      case 'pause':
        if (!e.current) throw new UserError('No song is playing.');
        if (!e.paused) e.pause();
        break;
      case 'resume':
        e.resume();
        break;
      case 'skip':
      case 'next':
        await e.skip(Number(input.number ?? 1));
        break;
      case 'stop':
        // The game first. Whoever wants silence stops the music that comes back.
        if (e.lent) {
          e.guest?.stop();
          break;
        }
        this.cancelSleep();
        e.stop();
        break;
      case 'restore-cleared':
        if (!e.cleared.length) throw new UserError('There is no stopped queue to bring back.');
        e.enqueue(
          // Undoing a stop returns to the same place in the song.
          e.cleared
            .slice(0, e.settings.playlistLimit)
            .map((track) => ({ ...replayTrack(track), offset: track.offset })),
        );
        break;
      case 'disconnect':
        this.cancelSleep();
        e.stop();
        this.disconnect?.();
        break;
      case 'seek':
        await e.seek(Number(input.seconds ?? input.position));
        break;
      case 'seek-relative':
        await e.seek(Math.max(0, e.snapshot().position + Number(input.seconds)));
        break;
      case 'diagnostic':
        if (scope !== 'admin' || !this.diagnostic) throw new UserError('Access denied.', 403);
        return this.diagnostic();
      case 'replay':
        await e.seek(0);
        break;
      case 'unskip': {
        const previous = e.stepBack();
        if (!previous) throw new UserError('There is no previous song to return to.');
        if (e.current) e.queue.unshift(replayTrack(e.current));
        await e.startTrack(replayTrack(previous));
        break;
      }
      case 'remove':
        e.remove(
          Number(input.position ?? input.index) - Number(input.position !== undefined),
          Number(input.range ?? 1),
        );
        break;
      case 'move':
        e.move(Number(input.from) - 1, Number(input.to) - 1);
        break;
      case 'jump':
        await e.skip(Number(input.position));
        break;
      case 'clear':
        e.clear();
        break;
      case 'shuffle':
        e.shuffle();
        break;
      case 'volume':
        e.setVolume(Number(input.value ?? input.level));
        break;
      case 'loop-sang':
      case 'loop':
        e.loop = typeof input.value === 'boolean' ? input.value : !e.loop;
        e.saveSound();
        e.mixer?.invalidateNext();
        e.changed();
        break;
      case 'loop-queue':
        e.loopQueue = typeof input.value === 'boolean' ? input.value : !e.loopQueue;
        e.saveSound();
        e.changed();
        break;
      case 'sleep-timer':
      case 'sleep': {
        const minutes = Number(input.minutes);
        if (!Number.isFinite(minutes) || minutes < 1 || minutes > 1440)
          throw new UserError('Choose a stop timer from 1 to 1440 minutes.');
        this.sleepAt(Date.now() + minutes * 60000);
        break;
      }
      case 'cancel-sleep-timer':
      case 'sleep-cancel':
        this.cancelSleep();
        break;
      case 'snapshot-save': {
        const snapshots = e.store.get<SavedQueue[]>('snapshots', []);
        snapshots.unshift({
          id: randomUUID(),
          name: String(input.name ?? 'Saved queue').slice(0, 80),
          createdAt: new Date().toISOString(),
          tracks: [e.current ?? e.heldTrack, ...e.queue].filter((track) => track !== null),
        });
        e.store.set('snapshots', snapshots.slice(0, 100));
        break;
      }
      case 'snapshot-restore':
      case 'snapshot-load': {
        const s = e.store.get<SavedQueue[]>('snapshots', []).find((s) => s.id === input.id);
        if (!s) throw new UserError('Playlist not found.');
        if (input.replace) e.clear();
        e.enqueue(s.tracks.map(replayTrack));
        break;
      }
      case 'snapshot-delete':
        e.store.set(
          'snapshots',
          e.store.get<SavedQueue[]>('snapshots', []).filter((s) => s.id !== input.id),
        );
        break;
      case 'cleanup-duplicates': {
        const key = (track: Track) => JSON.stringify([track.concert === true, track.id]);
        const seen = new Set(e.current ? [key(e.current)] : []);
        e.queue = e.queue.filter((t) => {
          const id = key(t);
          if (seen.has(id)) return false;
          seen.add(id);
          return true;
        });
        e.mixer?.invalidateNext();
        e.persist();
        e.changed();
        break;
      }
      default:
        throw new UserError('Unknown player action.');
    }
    this.note(
      action === 'pause'
        ? 'Playback paused'
        : action === 'resume'
          ? 'Playback resumed'
          : action === 'skip'
            ? 'Skipped to the next song'
            : 'Performed ' + action,
    );
    return 'Done by the Afterparty bot.';
  }
  updateSettings(input: Record<string, unknown>) {
    const next: Partial<Settings> = {};
    for (const key of Object.keys(this.engine.settings)) {
      if (!(key in input)) continue;
      const value = input[key];
      if (!validSettingValue(key, value)) throw new UserError('Invalid value for ' + key);
      (next as Record<string, unknown>)[key] = value;
    }
    this.engine.setSettings(next);
    return { ...this.engine.settings, updatedAt: new Date().toISOString() };
  }
  close() {
    if (this.sleep) clearTimeout(this.sleep);
  }
}
