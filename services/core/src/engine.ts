import { AudioDiagnostics, type StartupPhase } from './audio-diagnostics.ts';
import { EventEmitter } from 'node:events';
import { randomUUID, createHash } from 'node:crypto';
import { Store } from './store.ts';
import { Providers, type PlaybackSourceMode } from './providers.ts';
import { RADIO_CONTENT_VERSION } from './protocol.ts';
import { canPlayRadioTrack, rankRadio, sameRadioSong, type RadioTrack } from './radio.ts';
import {
  Mixer,
  PcmDecoder,
  encodeOpus,
  audioBitrate,
  type BufferedTrack,
  type Sink,
  type Prepared,
} from './audio.ts';
import {
  publicTrack,
  UserError,
  type Track,
  type PublicState,
  type PublicTrack,
  type Settings,
} from './types.ts';
import { Places } from './places.ts';
import { counters } from './counters.ts';
import { SongLoudness } from './song-loudness.ts';
export type Segment = { track: Track; startFrame: number; offset: number };
/** The same song, starting where it was left. */
function resumeAt(track: Track, position: number): Track {
  const reached = Number.isFinite(position) ? Math.max(0, position) : 0;
  return {
    ...track,
    offset: track.live ? 0 : Math.min(reached, Math.max(0, track.duration - 1)),
  };
}
export function positionFromSegments(segments: Segment[], duration: number) {
  const frame = Math.floor(duration / 20);
  const active = segments.findLast((s) => s.startFrame <= frame) ?? segments[0];
  return active
    ? {
        track: active.track,
        position: Math.max(0, active.offset + (frame - active.startFrame) / 50),
      }
    : { track: null, position: 0 };
}
/** A game that plays in the voice channel instead of the music. */
type Guest = { stop(): void };
type Recovery = { track: Track; position: number; paused: boolean };
/** How the interrupted song was heard. Records from before 3.0 have none of this. */
type Sound = { volume: number; loop: boolean; loopQueue: boolean };
const validVolume = (level: unknown): level is number =>
  Number.isFinite(level) && Number(level) >= 0 && Number(level) <= 100;
/** The same song again. A start position counts once, so this begins at the beginning. */
export function playAgain(track: Track): Track {
  const again = { ...track, entryId: randomUUID() };
  delete again.offset;
  return again;
}
const RECOVERED_AFTER_SECONDS = 120;
const NETWORK_POLL_MS = 5000;
const NETWORK_WAIT_MS = 600000;
const START_RETRIES = 3;
/** Lookups for one song. The waits between them add up to about twenty minutes. */
const RADIO_ATTEMPTS = 8;
export class Engine extends EventEmitter {
  diagnostics = new AudioDiagnostics();
  recoveryEntry = '';
  recoveryAttempts = 0;
  recoveryPosition = 0;
  store: Store;
  providers: Providers;
  places: Places;
  loudness: SongLoudness;
  sink: Sink;
  settings: Settings;
  queue: Track[];
  current: Track | null = null;
  segments: Segment[] = [];
  volume: number;
  ducking = false;
  ready = false;
  connected = false;
  generation = 0;
  queueGeneration = 0;
  runId: string | null = null;
  mixer: Mixer | null = null;
  abort: AbortController | null = null;
  loading = false;
  private loadingOffset = 0;
  paused = false;
  /** The bot paused by itself. Nobody chose it, so it is never saved or carried over. */
  autoPaused = false;
  epoch = randomUUID();
  sequence = 0;
  historyEntries: Track[] = [];
  loop = false;
  loopQueue = false;
  lastError = '';
  timer: ReturnType<typeof setInterval>;
  lastEntry = '';
  lastSecond = -1;
  bitrate = 96000;
  channelBitrate = 96000;
  mutationTail: Promise<unknown> = Promise.resolve();
  radioTask: Promise<void> | null = null;
  radioAttempt = '';
  radioError = '';
  radioAttempts = 0;
  radioRetryAt = 0;
  radioGeneration = 0;
  /** The music stopped only because radio had no song ready. The next pick starts by itself. */
  radioWaiting = false;
  /** The voice channel is empty for now. Radio must not start music for nobody. */
  nobodyListening = false;
  /** Radio picks in a row that never gave sound. */
  private brokenPicks = 0;
  private brokenPickRetryAt = 0;
  radioSeed: Track | null;
  /** Tells an outage from a broken song. Production checks the music source itself. */
  online: () => Promise<boolean> = async () => true;
  networkPollMs = NETWORK_POLL_MS;
  networkWaitMs = NETWORK_WAIT_MS;
  waitingForNetwork = false;
  /** A song that was playing, or that an outage stopped from starting. */
  private heldEntry = '';
  private startFailures = 0;
  private restoringEntry: string | null = null;
  /** Set from the moment a game is announced. Ending playback or leaving the channel ends it. */
  guest: Guest | null = null;
  /** The game has the voice channel. The music keeps its place and nothing may start it. */
  lent = false;
  private radioWasWaiting = false;
  /** What waited in the queue when the game began, without anybody having started it. */
  private idleQueue = new Set<string>();
  /** Playback that lost its voice connection. The next start continues it. */
  private suspension: Recovery | null = null;
  /** What a full disk refused. It is saved again until it succeeds, so a restart finds it. */
  private queueUnsaved = false;
  private recoveryUnsaved: { value: (Recovery & Sound) | null } | null = null;
  private ticksToRetry = 0;
  constructor(store: Store, providers: Providers, sink: Sink) {
    super();
    this.store = store;
    this.providers = providers;
    this.sink = sink;
    this.places = new Places(store);
    this.loudness = new SongLoudness(store);
    this.settings = store.settings();
    this.volume = this.settings.defaultVolume;
    this.queue = store.get<Track[]>('queue', []);
    this.radioSeed = store.get<Track | null>('radio-seed', null);
    store.onSaveFailed = () => this.diagnostics.note('save-failed');
    const recovery = store.get<(Recovery & Partial<Sound>) | null>('recovery', null);
    if (recovery?.track) {
      this.requeue(recovery);
      // The same song goes on, so it must not come back louder than it was.
      if (validVolume(recovery.volume)) this.volume = recovery.volume;
      this.loop = recovery.loop === true;
      this.loopQueue = recovery.loopQueue === true;
    }
    sink.onUnderrun = (durationMs) => this.diagnostics.note('voice-underrun', durationMs);
    sink.onIdle = (id) => {
      if (id === this.runId) {
        this.runId = null;
        void this.naturalNext();
      }
    };
    sink.onError = (error, id) => {
      if (id !== this.runId) return;
      this.lastError = 'The audio stream stopped.';
      this.emit('audioError', error);
      this.diagnostics.note(
        error.message === 'stream-stall'
          ? 'stream-stall'
          : error.message.includes('decoding')
            ? 'decoder-failure'
            : error.message.includes('encoding')
              ? 'encoder-failure'
              : 'stream-error',
      );
      void this.recoverAudio();
    };
    this.timer = setInterval(() => this.tick(), 100);
  }
  private requeue({ track, position }: Recovery) {
    this.restoringEntry = track.entryId ?? null;
    // A crossfade's consumed entry can still be in the persisted queue.
    // Recovery owns its exact offset and must precede ordinary queued music.
    this.queue = this.queue.filter((t) => t.entryId !== track.entryId);
    this.queue.unshift(resumeAt(track, position));
  }
  serialize<T>(fn: () => Promise<T> | T): Promise<T> {
    const job = this.mutationTail.catch(() => {}).then(fn);
    this.mutationTail = job;
    return job;
  }
  tick() {
    if (this.queueUnsaved || this.recoveryUnsaved) this.retrySaving();
    // Keep the audible segment and any prepared future segment, even during pause.
    // A single crossfading mixer can otherwise retain every track for days.
    const duration = this.sink.duration(),
      active = this.segments.findLastIndex((s) => s.startFrame <= Math.floor(duration / 20));
    if (active > 0)
      this.segments.splice(0, active).forEach(({ track, offset, startFrame }, index, passed) => {
        // Usually the end. A source can also give up long before it.
        const next = passed[index + 1] ?? this.segments[0];
        this.places.leave(track, offset + (next.startFrame - startFrame) / 50);
      });
    this.diagnostics.buffer(
      this.connected &&
        !this.paused &&
        Boolean(this.current) &&
        (this.loading || this.sink.buffering()),
    );
    const { track, position } = this.playbackClock(duration);
    if (track) this.adoptTrack(track);
    if (
      track &&
      this.sink.advancing() &&
      this.sink.duration() > 0 &&
      track.entryId !== this.lastEntry
    ) {
      this.lastEntry = track.entryId;
      // Sound is out, so an earlier failure no longer describes the player.
      this.lastError = '';
      this.brokenPicks = 0;
      // The same entry can start again after a lost voice connection.
      if (this.historyEntries.at(-1)?.entryId !== track.entryId) this.historyEntries.push(track);
      this.historyEntries = this.historyEntries.slice(-50);
      const video = publicTrack(track);
      if (video)
        this.store.trySave(() =>
          this.store.transaction(() => {
            this.store.record('core:' + track.entryId, video);
            this.providers.rememberRadioTrack(track);
          }),
        );
      this.changed();
    }
    const second = Math.floor(position);
    if (second !== this.lastSecond && this.current) {
      this.lastSecond = second;
      this.checkpoint();
    }
    // Radio cannot follow these, so nobody should be told that it is looking.
    if (this.radioWaiting && !this.canWaitForRadio()) {
      this.radioWaiting = false;
      this.changed();
    }
    // Discovery needs no audible frames. Use source startup/buffering time to
    // fill the queue too; decoding and the transition remain mixer-owned.
    if (
      (this.current || (this.radioWaiting && !this.nobodyListening)) &&
      this.connected &&
      !this.paused &&
      !this.waitingForNetwork &&
      !(this.listOnItsWay && this.current && this.current.duration - position > 45)
    )
      void this.ensureRadio();
    this.emit('clock');
  }
  // Reconcile the consumed segment before restarting or advancing playback.
  adoptTrack(track: Track) {
    if (
      track.entryId === this.current?.entryId &&
      !this.queue.some((t) => t.entryId === track.entryId)
    )
      return;
    this.current = track;
    this.anchorRadio(track);
    this.queue = this.queue.filter((t) => t.entryId !== track.entryId);
    this.persist();
    this.changed();
  }
  snapshot(): PublicState {
    const clock = this.playbackClock();
    const current = clock.track ?? this.current;
    const now = Date.now();
    return {
      ready: this.ready,
      connected: this.connected,
      playing: this.connected && !this.paused && Boolean(current),
      position: clock.position,
      volume: this.volume,
      current: publicTrack(current),
      queue: this.queue
        .filter((t) => t.entryId !== current?.entryId)
        .slice(0, 40)
        .map((t) => publicTrack(t)!),
      queueRevision: this.revision(),
      playbackKey: current ? 'core:' + current.entryId : null,
      lastSeen: now,
      online: true,
      engine: 'gutta-krutt-core',
      epoch: this.epoch,
      sequence: this.sequence,
      serverTime: now,
      buffering: this.loading || (Boolean(current) && this.sink.buffering()),
    };
  }
  websiteSnapshot(): PublicState {
    const state = this.snapshot(),
      blocked = this.store.get('bridge-reconciliation-block', false),
      current = state.current?.concert ? state.current : null;
    return {
      ...state,
      ready: !blocked && state.ready,
      online: !blocked && state.online,
      current,
      queue: state.queue.filter((t) => t.concert),
      playing: !blocked && Boolean(current) && state.playing,
      position: current ? state.position : 0,
      playbackKey: current ? state.playbackKey : null,
    };
  }
  revisionInput = '';
  revisionValue = '';
  revision() {
    const input = JSON.stringify([this.current?.entryId, this.queue.map((t) => t.entryId)]);
    if (input !== this.revisionInput) {
      this.revisionInput = input;
      this.revisionValue = createHash('sha256').update(input).digest('hex');
    }
    return this.revisionValue;
  }
  changed() {
    this.sequence++;
    this.emit('state', this.snapshot());
  }
  checkpoint() {
    const clock = this.playbackClock(),
      track = clock.track ?? this.current;
    if (!track && this.suspension) return;
    // An empty voice channel can leave recovery queued across multiple restarts.
    if (
      !track &&
      this.restoringEntry &&
      this.queue.some((entry) => entry.entryId === this.restoringEntry)
    )
      return;
    this.saveRecovery(
      track
        ? {
            track,
            position: clock.position,
            paused: this.paused && !this.autoPaused,
          }
        : null,
    );
  }
  private saveRecovery(recovery: Recovery | null) {
    const { volume, loop, loopQueue } = this,
      sound: Sound = { volume, loop, loopQueue };
    this.writeRecovery(recovery && { ...recovery, ...sound });
  }
  private writeRecovery(value: (Recovery & Sound) | null) {
    this.recoveryUnsaved = this.store.trySave(() => this.store.set('recovery', value))
      ? null
      : { value };
  }
  /** Once a second, also when nothing plays. */
  private retrySaving() {
    if (this.ticksToRetry-- > 0) return;
    this.ticksToRetry = 9;
    if (this.queueUnsaved) this.persist();
    if (this.recoveryUnsaved) this.writeRecovery(this.recoveryUnsaved.value);
  }
  /** A new volume or repeat, also for a song that is paused or held for a voice channel. */
  saveSound() {
    const recovery = this.recoveryUnsaved
      ? this.recoveryUnsaved.value
      : this.store.get<Recovery | null>('recovery', null);
    if (recovery?.track) this.saveRecovery(recovery);
  }
  private playbackClock(duration?: number) {
    // Extraction can take seconds after a seek. Its intended offset is already
    // authoritative, but must not advance until an audible segment exists.
    return this.loading && !this.segments.length
      ? { track: this.current, position: this.loadingOffset }
      : positionFromSegments(this.segments, duration ?? this.sink.duration());
  }
  persist() {
    this.queueUnsaved = !this.store.trySave(() =>
      this.store.setMany({
        queue: this.queue,
        current: this.current,
        'radio-seed': this.radioSeed,
      }),
    );
  }
  private anchorRadio(track: Track) {
    if (
      !this.radioSeed ||
      (!track.radio && this.radioSeed.entryId !== track.entryId) ||
      Boolean(this.radioSeed.concert) !== Boolean(track.concert)
    ) {
      this.radioSeed = structuredClone(track);
    }
    return this.radioSeed;
  }
  setConnection(connected: boolean) {
    this.connected = connected;
    if (!connected) {
      this.queueGeneration++;
      // The bot was sent away. The music a game had interrupted ends like any other.
      if (this.lent) this.suspension = null;
      this.stop(false);
    }
    this.changed();
  }
  /** Silences the music for a game and keeps it for afterwards. */
  lend(guest: Guest) {
    const { position, track } = this.playbackClock(),
      playing = track ?? this.current,
      paused = this.paused && !this.autoPaused;
    this.radioWasWaiting = this.radioWaiting;
    this.idleQueue = new Set(playing ? [] : this.queue.map((entry) => entry.entryId));
    if (playing) {
      this.adoptTrack(playing);
      this.checkpoint();
    }
    this.stop(false);
    if (playing) this.suspension = { track: playing, position, paused };
    this.bitrate = audioBitrate(this.channelBitrate, this.settings.audioBitrateKbps);
    this.guest = guest;
    this.lent = true;
    this.changed();
  }
  /** The game is over, so the music goes on. Does nothing once the engine has ended the game. */
  takeBack(guest: Guest) {
    if (this.guest !== guest) return;
    const { lent } = this;
    this.guest = null;
    this.lent = false;
    if (!lent || !this.connected) return;
    if (this.suspension || this.queue.some((entry) => !this.idleQueue.has(entry.entryId))) {
      const paused = this.suspension?.paused === true;
      // With an empty channel the music waits, and starts when somebody returns.
      this.autoPaused = this.nobodyListening && !paused;
      void this.startNext(paused || this.nobodyListening);
    } else if (this.radioWasWaiting) this.waitForRadio();
    else this.changed();
  }
  /** Goes on with a song that was held for a voice connection, once there is one again. */
  continueHeld() {
    if (this.suspension && !this.current) void this.startNext(this.suspension.paused);
  }
  /** The song a game or a lost connection has interrupted. */
  get heldTrack() {
    return this.suspension?.track ?? null;
  }
  private endGuest() {
    const { guest } = this;
    this.guest = null;
    this.lent = false;
    guest?.stop();
  }
  /** The volume now, lower while people speak if that is chosen. */
  level() {
    return this.ducking
      ? Math.min(this.volume, this.settings.turnDownVolumeWhenPeopleSpeakTarget)
      : this.volume;
  }
  /** Voice was lost, not stopped. Keep the song at its position for a later return. */
  suspend() {
    const clock = this.playbackClock(),
      track = clock.track ?? this.current;
    if (track) {
      this.adoptTrack(track);
      this.checkpoint();
      this.suspension = {
        track,
        position: clock.position,
        paused: this.paused && !this.autoPaused,
      };
    }
    this.endGuest();
    this.setConnection(false);
  }
  /** False once the suspended song was stopped or something else started. */
  get suspended() {
    return this.suspension !== null;
  }
  setSettings(change: Partial<Settings>) {
    if (change.radio !== undefined && change.radio !== this.settings.radio) {
      this.radioGeneration++;
      this.radioAttempt = '';
      this.radioAttempts = 0;
      this.radioRetryAt = 0;
      this.radioError = '';
    }
    const { crossfade, evenLoudness } = this.settings;
    this.settings = { ...this.settings, ...change };
    this.store.set('settings', this.settings);
    if (change.radio === false) this.queue = this.queue.filter((t) => !t.radio);
    this.persist();
    if (!this.settings.evenLoudness) this.loudness.keep();
    // The prepared song has the reserve and the gain of the settings it was made for.
    this.mixer?.invalidateNext(
      crossfade !== this.settings.crossfade || evenLoudness !== this.settings.evenLoudness,
    );
    this.changed();
  }
  /** The song from the latest addition, or null when several were added together. */
  lastAdded: Track | null = null;
  /** Songs of the latest list that no upload fits. */
  lastMissing = 0;
  /** Songs of the latest list that could not be looked up, for example during an outage. */
  lastUnchecked = 0;
  /** The rest of a playing list is still being matched. Radio only helps when it comes too late. */
  listOnItsWay = false;
  /** Songs somebody asked for that are still being found. Radio does not start music before them. */
  addsOnTheirWay = 0;
  enqueue(tracks: Track[], next = false, immediate = false, primeStartupSource?: () => void) {
    if (!tracks.length) throw new UserError('No songs found.');
    const key = (t: Track) => JSON.stringify([t.concert === true, t.id]);
    if (tracks.length === 1 && !this.current && this.connected && this.goOnWith(tracks[0], key))
      return 1;
    const requested = new Set(tracks.map(key));
    const queued = this.queue.filter((t) => !t.radio || !requested.has(key(t)));
    const seen = new Set([...(this.current ? [key(this.current)] : []), ...queued.map(key)]);
    const fresh = tracks.filter((t) => {
      const id = key(t);
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    if (!fresh.length) throw new UserError('This song is already in the queue.');
    if (queued.length + fresh.length > this.settings.playlistLimit)
      throw new UserError('The queue is full.');
    this.queue = next ? [...fresh, ...queued] : [...queued, ...fresh];
    this.lastAdded = fresh.length === 1 ? fresh[0] : null;
    this.lastMissing = 0;
    this.lastUnchecked = 0;
    this.cleared = [];
    this.mixer?.invalidateNext();
    this.persist();
    this.changed();
    if (this.lent) return fresh.length;
    if (immediate) void this.skip();
    else if (!this.current && this.connected) {
      if (this.queue[0] === tracks[0]) primeStartupSource?.();
      void this.startNext();
    }
    return fresh.length;
  }
  /** While nothing plays, asking for a song that already waits means going on with it. */
  private goOnWith(asked: Track, key: (track: Track) => string) {
    const held = this.suspension;
    if (held && key(held.track) === key(asked)) {
      this.suspension = { ...held, position: asked.offset ?? held.position };
      this.lastAdded = held.track;
    } else {
      const waiting = this.queue.find((t) => !t.radio && key(t) === key(asked));
      if (held || !waiting) return false;
      this.lastAdded = { ...waiting, offset: asked.offset ?? waiting.offset };
      this.queue = [this.lastAdded, ...this.queue.filter((t) => t !== waiting)];
    }
    void this.startNext();
    return true;
  }
  async prepare(
    track: Track,
    offset: number,
    signal: AbortSignal,
    onTiming?: (reason: StartupPhase, durationMs: number) => void,
    sourceMode: PlaybackSourceMode = 'standard',
    decoderSignal: AbortSignal | null = signal,
  ): Promise<Prepared> {
    const startedAt = performance.now();
    const source = await this.providers.stream(
      track,
      signal,
      sourceMode,
      onTiming
        ? ({ waitMs, runMs }) => {
            if (signal.aborted) return;
            onTiming('extractor-wait', waitMs);
            onTiming('extractor-run', runMs);
          }
        : undefined,
    );
    if (signal.aborted) throw new Error('Playback cancelled.');
    onTiming?.('source-ready', performance.now() - startedAt);
    return {
      track: { ...track, duration: source.duration || track.duration },
      source,
      decoder: new PcmDecoder(
        source,
        offset,
        decoderSignal ?? undefined,
        undefined,
        onTiming
          ? (durationMs) => {
              if (!signal.aborted) onTiming('decoder-ready', durationMs);
            }
          : undefined,
      ),
    };
  }
  /** Select one track early; decoding still starts near the end of the current song. */
  ensureRadio(): Promise<void> {
    if (this.radioTask) return this.radioTask;
    const waitingSeed = () =>
      this.radioWaiting && !this.nobodyListening && !this.addsOnTheirWay ? this.radioSeed : null;
    const seed = this.current ?? waitingSeed();
    if (
      !seed ||
      !this.connected ||
      !this.settings.radio ||
      this.loop ||
      this.loopQueue ||
      seed.live ||
      this.queue.length ||
      // After a broken pick, the next one is found only when this one is heard.
      (this.brokenPicks && this.current?.radio && this.current.entryId !== this.lastEntry)
    )
      return Promise.resolve();
    if (this.radioAttempt !== seed.entryId) {
      this.radioAttempt = seed.entryId;
      this.radioAttempts = 0;
      this.radioRetryAt = 0;
      this.radioError = '';
    }
    // Retry transient failures without issuing an unbounded lookup every clock tick.
    if (
      this.radioAttempts >= RADIO_ATTEMPTS ||
      Date.now() < Math.max(this.radioRetryAt, this.current ? 0 : this.brokenPickRetryAt)
    )
      return Promise.resolve();
    this.radioAttempts++;
    const original = this.anchorRadio(seed);
    this.persist();
    const generation = this.generation,
      radioGeneration = this.radioGeneration;
    const valid = () =>
      generation === this.generation &&
      radioGeneration === this.radioGeneration &&
      (this.current ?? waitingSeed())?.entryId === seed.entryId &&
      this.connected &&
      this.settings.radio &&
      !this.loop &&
      !this.loopQueue &&
      !this.queue.length;
    this.radioTask = (async () => {
      try {
        // tick records a consumed entry before discovery. Only supply extra
        // current context while that exact entry is not yet in played history.
        const next = await this.providers.radio(
          original,
          [original.id, seed.id],
          seed.entryId === this.lastEntry ? [] : [seed],
        );
        if (!valid()) return;
        if (next && this.validRadioTrack(original, next)) {
          this.radioError = '';
          this.radioRetryAt = Infinity;
          this.queue.push({
            ...next,
            radio: true,
            radioContentChecked: RADIO_CONTENT_VERSION,
            concert: seed.concert === true,
          });
          this.mixer?.invalidateNext();
          this.persist();
          this.changed();
          if (!this.current) void this.startNext();
        } else {
          this.radioError = 'Radio found no new songs. Try another song.';
          this.retryRadioLater();
        }
      } catch {
        if (valid()) {
          this.radioError = 'Radio could not find the next song. Try /play.';
          this.retryRadioLater();
        }
      }
    })().finally(() => {
      this.radioTask = null;
    });
    return this.radioTask;
  }
  /** Two quick tries, then ever longer waits: an outage passes, a long set leaves time. */
  private radioRetryDelay() {
    return this.radioAttempts < 3 ? 15000 : Math.min(300000, 60000 * 2 ** (this.radioAttempts - 3));
  }
  private retryRadioLater() {
    this.radioRetryAt = Date.now() + this.radioRetryDelay();
    if (this.current || this.radioAttempts < RADIO_ATTEMPTS) return;
    this.radioWaiting = false;
    this.changed();
  }
  private canWaitForRadio() {
    return Boolean(
      this.radioSeed &&
      !this.radioSeed.live &&
      this.settings.radio &&
      this.connected &&
      !this.loop &&
      !this.loopQueue,
    );
  }
  /** Silence is another situation than a long song, so the lookups start over. */
  private waitForRadio() {
    this.radioWaiting = this.canWaitForRadio();
    this.radioAttempts = 0;
    this.radioRetryAt =
      this.radioRetryAt === Infinity ? 0 : Math.min(this.radioRetryAt, Date.now() + 15000);
    this.changed();
  }
  private plannedNext = '';
  private nextEntry(from: Track) {
    if (this.loop) return 'loop';
    return this.queue.find((t) => t.entryId !== from.entryId)?.entryId ?? '';
  }
  async preparedNext(from: Track, signal: AbortSignal) {
    const generation = this.generation;
    this.dropUnsafeRadio(from.radio ? (this.radioSeed ?? from) : from);
    const next = this.loop ? playAgain(from) : this.queue.find((t) => t.entryId !== from.entryId);
    this.plannedNext = this.nextEntry(from);
    this.loudness.keep(from.entryId, next?.entryId ?? '');
    if (!next) return null;
    // Extraction belongs to this run. The mixer owns the decoded next source
    // and can hand it off intact when a skip starts a new run.
    const result = await this.prepare(next, next.offset ?? 0, signal, undefined, 'standard', null);
    if (
      signal.aborted ||
      generation !== this.generation ||
      (!this.loop && this.queue.find((t) => t.entryId !== from.entryId)?.entryId !== next.entryId)
    ) {
      result.decoder.stop();
      return null;
    }
    // Measured while the current song plays, so the next one usually starts at its own gain.
    if (this.settings.evenLoudness) result.level = this.loudness.level(result.track, result.source);
    return result;
  }
  async recoverAudio() {
    const clock = this.playbackClock(),
      track = clock.track ?? this.current;
    if (!track || !this.connected) return;
    this.adoptTrack(track);
    // A long concert may meet several short outages. Only failures close together
    // mean that the source itself does not work. The position alone cannot tell:
    // it goes back after a seek, and a live broadcast starts again from zero.
    if (
      this.recoveryEntry !== track.entryId ||
      clock.position - this.recoveryPosition >= RECOVERED_AFTER_SECONDS ||
      this.sink.duration() >= RECOVERED_AFTER_SECONDS * 1000
    ) {
      this.recoveryEntry = track.entryId;
      this.recoveryAttempts = 0;
    }
    this.recoveryPosition = clock.position;
    const position = clock.position;
    if (this.recoveryAttempts++ >= 2) {
      const generation = this.generation;
      const online = await this.online();
      if (generation !== this.generation) return;
      if (online) {
        this.diagnostics.note('recovery-exhausted');
        this.emit('playbackFailure', track);
        if (!track.radio) return await this.skip();
        // Nobody disliked this pick. It only had no sound.
        const { paused, autoPaused } = this;
        this.stop(false);
        this.skipBrokenPick(track);
        if (this.queue.length) await this.startNext(paused);
        else if (!paused || autoPaused) this.waitForRadio();
        return;
      }
      this.recoveryAttempts = 1;
    }
    this.diagnostics.note('recovery');
    this.hold(track);
    await this.startTrack(
      track,
      track.live ? 0 : Math.min(position, Math.max(0, track.duration - 1)),
      this.paused,
      'standard',
    );
  }
  /**
   * Decides what a failed start means. An outage holds the song, because a short one would
   * otherwise use up the whole queue. A song that was already playing gets a few more tries.
   */
  private async holdAfterFailure(track: Track, offset: number, generation: number, error: unknown) {
    const online = await this.online();
    if (generation !== this.generation) return true;
    const timedOut = error instanceof UserError && error.status === 504;
    if (this.heldEntry !== track.entryId) {
      if (online && !timedOut) return false;
      this.hold(track);
    }
    if (online && ++this.startFailures > START_RETRIES) return false;
    // Callers such as a skip or the start of Core must not wait for the network.
    void this.retryWhenOnline(track, offset, generation, online);
    return true;
  }
  private async retryWhenOnline(track: Track, offset: number, generation: number, online: boolean) {
    if (!online) {
      this.waitingForNetwork = true;
      this.lastError = 'The network connection was lost. The music continues when it returns.';
      this.diagnostics.note('network-wait');
      this.changed();
    }
    const deadline = performance.now() + this.networkWaitMs;
    do {
      await new Promise<void>((resolve) => setTimeout(resolve, this.networkPollMs).unref());
      if (generation !== this.generation) return;
      online ||= await this.online();
      if (generation !== this.generation) return;
    } while (!online && performance.now() < deadline);
    if (!online) return this.dropCurrent();
    if (this.waitingForNetwork) {
      // Radio lookups that failed during the outage must not end the music later.
      this.lastError = '';
      this.radioAttempts = 0;
      this.radioRetryAt = 0;
    }
    await this.startTrack(track, offset, this.paused, 'standard');
  }
  private hold(track: Track) {
    if (this.heldEntry !== track.entryId) this.startFailures = 0;
    this.heldEntry = track.entryId;
  }
  private dropCurrent() {
    const dropped = this.current;
    this.leaveCurrent();
    this.waitingForNetwork = false;
    this.loading = false;
    this.current = null;
    this.segments = [];
    this.emit('playbackFailure', dropped);
    this.persist();
    this.checkpoint();
    this.changed();
    if (dropped?.radio) this.skipBrokenPick(dropped);
    if (this.queue.length) void this.startNext(this.paused);
    else {
      // After a pause by a person, nothing may start by itself.
      const wait = !this.paused || this.autoPaused;
      this.paused = false;
      this.autoPaused = false;
      if (wait) this.waitForRadio();
      else this.changed();
    }
  }
  async startTrack(
    track: Track,
    offset = 0,
    paused = false,
    sourceMode: PlaybackSourceMode = 'startup',
    buffered?: BufferedTrack,
  ) {
    this.bitrate = audioBitrate(this.channelBitrate, this.settings.audioBitrateKbps);
    this.leaveCurrent(track);
    // After a seek or an interruption the same song goes on at the gain that was heard.
    const heard = [this.mixer?.main, this.mixer?.nextPrepared].find(
      (song) => song?.track.entryId === track.entryId,
    )?.level;
    this.loudness.keep(track.entryId);
    const generation = ++this.generation;
    this.suspension = null;
    this.waitingForNetwork = false;
    this.runId = null;
    this.abort?.abort();
    this.mixer?.destroy();
    this.sink.stop();
    this.abort = new AbortController();
    const signal = this.abort.signal;
    this.current = track;
    this.radioWaiting = false;
    this.anchorRadio(track);
    if (!track.radio) this.dropUnsafeRadio(this.radioSeed);
    this.segments = [];
    this.loading = true;
    this.loadingOffset = offset;
    this.paused = paused;
    if (!paused) this.autoPaused = false;
    this.persist();
    this.checkpoint();
    this.changed();
    let activatedMixer: Mixer | undefined;
    try {
      const prepared =
        buffered ??
        (await this.prepare(
          track,
          offset,
          signal,
          (reason, durationMs) => {
            // Only current playback reports startup phases. Background prefetch and
            // stale/cancelled preparations must not contaminate this diagnostic.
            if (generation === this.generation && !signal.aborted)
              this.diagnostics.note(reason, durationMs);
          },
          sourceMode,
        ));
      if (generation !== this.generation) {
        prepared.decoder.stop();
        return;
      }
      prepared.level = this.settings.evenLoudness
        ? this.loudness.level(prepared.track, prepared.source, {
            before: heard ?? prepared.level,
            current: true,
          })
        : undefined;
      const mixer: Mixer = new Mixer({
        onDiagnostic: (reason) => {
          this.diagnostics.note(reason);
          if (reason === 'quiet-transition') counters.add(reason);
        },
        first: prepared,
        initialFrames: buffered?.frames,
        offset,
        bitrate: this.bitrate,
        volume: () => this.level(),
        crossfade: () => this.settings.crossfade,
        next: (from) => this.preparedNext(from, signal),
        nextUnchanged: () => this.plannedNext === this.nextEntry(mixer.main.track),
        onSegment: (t, startFrame, initial) => {
          this.segments.push({ track: t, startFrame, offset: initial });
        },
      });
      activatedMixer = mixer;
      this.mixer = mixer;
      this.runId = randomUUID();
      mixer.on('error', () => {});
      this.sink.play(encodeOpus(mixer, this.bitrate).stream, this.runId, () => mixer.awaitingNext);
      this.loading = false;
      this.startFailures = 0;
      if (this.paused) this.sink.pause();
      this.changed();
    } catch (error) {
      if (activatedMixer) {
        activatedMixer.destroy();
        if (this.mixer === activatedMixer) {
          this.mixer = null;
          this.runId = null;
        }
      } else buffered?.decoder.stop();
      if (generation !== this.generation || signal.aborted) return;
      if (await this.holdAfterFailure(track, offset, generation, error)) return;
      this.lastError = error instanceof Error ? error.message : 'Could not start the song.';
      this.dropCurrent();
    }
  }
  async startNext(paused = false) {
    if (!this.connected || this.lent) return;
    if (this.suspension) {
      this.hold(this.suspension.track);
      this.requeue(this.suspension);
    }
    this.dropUnsafeRadio(this.radioSeed ?? this.current);
    const next = this.queue.shift();
    if (!next) {
      this.stop(false);
      this.waitForRadio();
      return;
    }
    this.restoringEntry = null;
    await this.startTrack(next, next.offset ?? 0, paused);
  }
  /** A pick without sound says nothing about taste, and a source that refuses everything needs rest. */
  private skipBrokenPick(track: Track) {
    this.rejectRadio([track], false);
    if (++this.brokenPicks > 1)
      this.brokenPickRetryAt = Date.now() + Math.min(300000, 15000 * 2 ** (this.brokenPicks - 2));
  }
  private dropUnsafeRadio(seed: Track | null) {
    if (!this.queue.some((track) => track.radio)) return;
    const recent = [
      ...this.providers.radioHistory(),
      ...(this.current ? [this.current] : []),
      ...this.queue.filter((track) => !track.radio),
    ];
    const queue = this.queue.filter((track) => {
      if (!track.radio) return true;
      // A checkpoint resumes this exact queue entry. It is not a new radio
      // selection, so its already-played recording must remain recoverable.
      if (!this.current && track.entryId === this.restoringEntry) {
        return canPlayRadioTrack(seed ?? track, track);
      }
      if (track.radioContentChecked !== RADIO_CONTENT_VERSION) return false;
      if (!seed || !this.validRadioTrack(seed, track, recent)) return false;
      recent.push(track);
      return true;
    });
    if (queue.length !== this.queue.length) {
      this.queue = queue;
      this.persist();
      this.changed();
    }
  }
  private validRadioTrack(seed: Track, track: Track, recent?: PublicTrack[]) {
    return (
      canPlayRadioTrack(seed, track) &&
      rankRadio(
        seed,
        [{ ...track, concert: false }],
        recent ?? [...this.providers.radioHistory(), ...(this.current ? [this.current] : [])],
        [],
        track.radioRelatedTo === seed.id,
      ).length > 0
    );
  }
  rejectRadio(tracks: Track[], disliked = true) {
    const rejected = tracks.filter((track) => track.radio);
    if (!rejected.length) return;
    // A skip must work although the list of skipped songs cannot be saved.
    this.store.trySave(() => this.rememberRejected(rejected, disliked));
    this.radioGeneration++;
    this.radioAttempts = 0;
    this.radioRetryAt = 0;
  }
  private rememberRejected(rejected: Track[], disliked: boolean) {
    const now = Date.now();
    const skipped = this.store.get<Record<string, number>>('radio-skips', {});
    for (const track of rejected) skipped[track.id] = now;
    this.store.set(
      'radio-skips',
      Object.fromEntries(
        Object.entries(skipped)
          .filter(([, at]) => now - at < 7 * 86400000)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 200),
      ),
    );
    if (disliked) {
      const songs = this.store.get<{ track: RadioTrack; at: number }[]>('radio-skipped-tracks', []);
      this.store.set(
        'radio-skipped-tracks',
        [
          ...songs.filter((entry) => now - entry.at < 7 * 86400000),
          ...rejected.map((track) => ({
            track: { ...publicTrack(track)!, ...(track.catalog ? { catalog: track.catalog } : {}) },
            at: now,
          })),
        ].slice(-200),
      );
    }
  }
  restoreRadio(tracks: Track[]) {
    const restored = tracks.filter((track) => track.radio);
    if (!restored.length) return;
    const songs = this.store.get<{ track: RadioTrack; at: number }[]>('radio-skipped-tracks', []);
    const restoredIds = new Set([
      ...restored.map((track) => track.id),
      ...songs
        .filter((entry) => restored.some((track) => sameRadioSong(track, entry.track)))
        .map((entry) => entry.track.id),
    ]);
    this.store.set(
      'radio-skipped-tracks',
      songs.filter((entry) => !restoredIds.has(entry.track.id)),
    );
    this.store.set(
      'radio-skips',
      Object.fromEntries(
        Object.entries(this.store.get<Record<string, number>>('radio-skips', {})).filter(
          ([id]) => !restoredIds.has(id),
        ),
      ),
    );
    this.radioGeneration++;
    this.radioAttempts = 0;
    this.radioRetryAt = 0;
  }
  async naturalNext() {
    // Also when the same song follows, which otherwise counts as staying in it.
    this.leaveCurrent();
    if (this.loop && this.current) return this.startTrack(playAgain(this.current), 0, this.paused);
    if (this.loopQueue && this.current)
      this.queue.push({
        ...playAgain(this.current),
        radio: false,
        radioRelatedTo: undefined,
      });
    this.dropUnsafeRadio(this.radioSeed ?? this.current);
    const generation = this.generation;
    if (!this.queue.length) {
      // The song is over: one more try, whatever the earlier ones gave.
      this.radioRetryAt = 0;
      this.radioAttempts = Math.min(this.radioAttempts, RADIO_ATTEMPTS - 1);
      await this.ensureRadio();
    }
    if (generation !== this.generation || !this.connected) return;
    await this.startNext(this.paused);
  }
  pause(automatic = false) {
    if (!this.current) throw new UserError('No song is playing.');
    this.paused = true;
    this.autoPaused = automatic;
    this.sink.pause();
    // A crash before the next consumed-position tick must retain explicit pause.
    this.checkpoint();
    this.changed();
  }
  resume() {
    if (!this.connected) throw new UserError('Start the bot in a voice channel first.');
    if (this.current) {
      this.paused = false;
      this.autoPaused = false;
      this.sink.resume();
      this.checkpoint();
      this.changed();
    } else if (this.suspension || this.queue.length) void this.startNext();
    else throw new UserError('There is no song to resume.');
  }
  async skip(count = 1) {
    const audible = this.playbackClock().track;
    const queued = audible
      ? this.queue.filter((track) => track.entryId !== audible.entryId).length
      : this.queue.length;
    if (!Number.isInteger(count) || count < 1) throw new UserError('Invalid number of songs.');
    if (count > queued + 1)
      throw new UserError(
        queued
          ? `Invalid number of songs. You can skip at most ${queued + 1}, because ${queued} ${queued === 1 ? 'is' : 'are'} waiting.`
          : 'Invalid number of songs. Only the current one is left to skip.',
      );
    if (audible) this.adoptTrack(audible);
    // Capture the user's requested target before removing old unsafe entries.
    // Filtering must never shift a numbered skip onto a later manual song.
    const requested = this.queue.slice(0, count);
    const target = this.queue[count - 1];
    const later = this.queue.slice(count);
    this.dropUnsafeRadio(this.radioSeed ?? this.current);
    const retained = new Set(this.queue.map((track) => track.entryId));
    const next =
      target &&
      (retained.has(target.entryId) ? target : later.find((track) => retained.has(track.entryId)));
    this.rejectRadio([
      ...(this.current?.radio && this.snapshot().position < 60 ? [this.current] : []),
      ...requested.filter((track) => track.entryId !== next?.entryId),
    ]);
    const mixer = this.mixer;
    // Reuse the exact next source only once its prefetch has delivered audio.
    const prefetched =
      next &&
      mixer?.nextPrepared?.track.entryId === next.entryId &&
      mixer.nextFrames.length > 0 &&
      !mixer.nextFailed;
    const buffered =
      prefetched && this.providers.hasReusableStreamSource(next)
        ? mixer.takePrefetched(next)
        : undefined;
    try {
      this.stop(false);
      const consumed = new Set([
        ...requested.map((track) => track.entryId),
        ...(next ? [next.entryId] : []),
      ]);
      this.queue = this.queue.filter((track) => !consumed.has(track.entryId));
      this.persist();
      if (next)
        await this.startTrack(
          next,
          buffered?.start ?? next.offset ?? 0,
          false,
          prefetched ? 'skip' : 'startup',
          buffered,
        );
      else this.waitForRadio();
    } catch (error) {
      buffered?.decoder.stop();
      throw error;
    }
  }
  /** Everything the latest stop threw away, so a slip can be undone until new music starts. */
  cleared: Track[] = [];
  private interrupted(): Recovery | null {
    const { track, position } = this.playbackClock(),
      playing = track ?? this.current;
    return (
      this.suspension ??
      (playing && { track: playing, position, paused: this.paused && !this.autoPaused })
    );
  }
  /** Keeps the interrupted song for a later return, without letting it delay other music. */
  setAside() {
    const held = this.interrupted();
    if (this.queue.some((t) => !t.radio)) {
      if (held && !held.track.radio) this.requeue(held);
      else this.saveRecovery(null);
    } else {
      this.rememberCleared();
      this.queue = [];
      this.saveRecovery(null);
    }
    this.suspension = null;
  }
  private rememberCleared() {
    const held = this.interrupted();
    const left = [
      ...(held ? [resumeAt(held.track, held.position)] : []),
      ...this.queue.filter((t) => t.entryId !== held?.track.entryId),
    ].filter((t) => !t.radio);
    if (left.length) this.cleared = left;
  }
  private previousIndex() {
    return this.historyEntries.findLastIndex(
      // Repeating a song adds it again. Going back means another recording.
      (track) => track.entryId !== this.current?.entryId && track.id !== this.current?.id,
    );
  }
  get canStepBack() {
    return this.previousIndex() >= 0;
  }
  /** Seconds until a queued song is heard. Null when nobody can know. */
  secondsUntil(entryId: string): number | null {
    const at = this.queue.findIndex((track) => track.entryId === entryId),
      { current, position } = this.snapshot();
    if (at < 0 || !current || this.paused || this.loop) return null;
    const before = this.queue.slice(0, at);
    if ([current, ...before].some((track) => track.live || !(track.duration > 0))) return null;
    return before.reduce(
      (sum, track) => sum + track.duration - (track.offset ?? 0),
      Math.max(0, current.duration - position),
    );
  }
  /** Takes the song before the current one, and forgets it so the next step goes further back. */
  stepBack() {
    const at = this.previousIndex();
    if (at < 0) return null;
    const previous = this.historyEntries[at];
    this.historyEntries = this.historyEntries.slice(0, at);
    return previous;
  }
  private leaveCurrent(next?: Track) {
    const { track, position } = this.playbackClock();
    if (track && track.id !== next?.id) this.places.leave(track, position);
  }
  stop(clear = true) {
    if (clear) this.rememberCleared();
    // An ordinary change of song does not end a game that is still finding its first one.
    if (clear || !this.connected) this.endGuest();
    this.leaveCurrent();
    this.loudness.keep();
    this.generation++;
    if (clear) this.queueGeneration++;
    this.runId = null;
    this.abort?.abort();
    this.abort = null;
    this.mixer?.destroy();
    this.mixer = null;
    this.sink.stop();
    this.current = null;
    this.segments = [];
    this.loading = false;
    this.paused = false;
    this.autoPaused = false;
    this.lastEntry = '';
    this.waitingForNetwork = false;
    this.radioWaiting = false;
    if (clear) {
      this.suspension = null;
      this.restoringEntry = null;
      this.radioSeed = null;
      this.queue = [];
      this.historyEntries = [];
      this.saveRecovery(null);
    }
    this.persist();
    this.changed();
  }
  async seek(seconds: number) {
    const track = this.playbackClock().track ?? this.current;
    if (!track || track.live || !Number.isFinite(seconds) || seconds < 0)
      throw new UserError('Invalid position.');
    if (seconds >= track.duration)
      throw new UserError('That is past the end of the song. Choose an earlier time.');
    this.adoptTrack(track);
    await this.startTrack(track, seconds, this.paused, 'seek');
  }
  clear() {
    this.rejectRadio(this.queue);
    this.queue = [];
    this.mixer?.invalidateNext();
    this.persist();
    this.changed();
  }
  remove(index: number, count = 1) {
    if (!Number.isInteger(index) || index < 0 || index >= this.queue.length)
      throw new UserError('The queue has changed. Refresh and try again.');
    if (!Number.isInteger(count) || count < 1 || count > this.queue.length - index)
      throw new UserError('Invalid number of songs.');
    this.rejectRadio(this.queue.splice(index, count));
    this.mixer?.invalidateNext();
    this.persist();
    this.changed();
  }
  move(from: number, to: number) {
    if (
      !Number.isInteger(from) ||
      !Number.isInteger(to) ||
      from < 0 ||
      from >= this.queue.length ||
      to < 0 ||
      to >= this.queue.length
    )
      throw new UserError('Invalid queue position.');
    this.queue.splice(to, 0, this.queue.splice(from, 1)[0]);
    this.mixer?.invalidateNext();
    this.persist();
    this.changed();
  }
  shuffle() {
    for (let i = this.queue.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [this.queue[i], this.queue[j]] = [this.queue[j], this.queue[i]];
    }
    this.mixer?.invalidateNext();
    this.persist();
    this.changed();
  }
  setVolume(level: number) {
    if (!validVolume(level)) throw new UserError('Volume must be between 0 and 100.');
    this.volume = level;
    this.saveSound();
    this.changed();
  }
  close() {
    clearInterval(this.timer);
    this.connected = false;
    this.queueGeneration++;
    this.stop(false);
  }
}
