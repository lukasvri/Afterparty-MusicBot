import { spawn } from 'node:child_process';
import { constants, setPriority } from 'node:os';
import { counters } from './counters.ts';
import type { Store } from './store.ts';
import type { Track } from './types.ts';

/** What YouTube and most music services aim for. */
const TARGET_LUFS = -14;
const GAIN_MIN = -14,
  GAIN_MAX = 4;
const PEAK_LIMIT_DB = -1;
/** The windows do not hear every peak, so a song is only raised with this much more room. */
const UNHEARD_PEAK_DB = 2;
/** For a song that nobody has measured, until its own scan is done or for good if that fails. */
const TYPICAL_GAIN = -4;
const GLIDE_DB_PER_FRAME = 1.5 / 50;
const WINDOWS = 6,
  WINDOW_SECONDS = 15,
  WINDOW_TIMEOUT_MS = 20_000;
/** The song itself is fetched first. */
const SCAN_DELAY_MS = 2_000;
/** A source that refuses is left in peace for a while. */
const FAILURES = 3,
  PAUSE_MS = 10 * 60_000;
const KEPT_SONGS = 1000;
const STORE_KEY = 'song-loudness';

export type Loudness = { lufs: number; peak: number };
export type MediaSource = { url: string; headers: string };

/** One fixed gain for the whole song, so that its quiet and loud parts stay as they are. */
export function evenGain({ lufs, peak }: Loudness) {
  const wanted = Math.max(GAIN_MIN, Math.min(GAIN_MAX, TARGET_LUFS - lufs, PEAK_LIMIT_DB - peak)),
    raised = Math.min(wanted, PEAK_LIMIT_DB - UNHEARD_PEAK_DB - peak);
  return wanted > 0 ? Math.max(0, raised) : wanted;
}
/** The gain of one song in the mixer. It moves at most once, and slowly. */
export class SongLevel {
  settled = false;
  /** What earlier windows gave, so that a scan can go on after a skip. */
  readonly heard: WindowSound[] = [];
  private db: number;
  private target: number;
  private factor: number;
  private playing = false;
  constructor(db: number) {
    this.db = this.target = db;
    this.factor = 10 ** (db / 20);
  }
  settle(db: number) {
    if (this.settled) return;
    this.settled = true;
    this.target = db;
    if (this.playing) return;
    this.db = db;
    this.factor = 10 ** (db / 20);
  }
  /** Without a measurement the song stays at the gain it has: any other one could be heard. */
  hold() {
    this.settle(this.target);
  }
  /** Gains at the start and the end of the next frame. */
  next(): readonly [number, number] {
    this.playing = true;
    const before = this.factor,
      left = this.target - this.db;
    if (left) {
      this.db =
        Math.abs(left) <= GLIDE_DB_PER_FRAME
          ? this.target
          : this.db + Math.sign(left) * GLIDE_DB_PER_FRAME;
      this.factor = 10 ** (this.db / 20);
    }
    return [before, this.factor];
  }
}

export type WindowSound = { blocks: number[]; peak: number };
/** Short stretches spread evenly over the song. A short song is heard whole. */
export function scanWindows(duration: number) {
  const count = Math.min(WINDOWS, Math.ceil(duration / WINDOW_SECONDS)),
    length = Math.min(WINDOW_SECONDS, duration / count);
  return Array.from({ length: count }, (_, n) => ({
    at: Math.max(0, ((n + 0.5) * duration) / count - length / 2),
    length,
  }));
}
/**
 * Integrated loudness as ITU-R BS.1770 defines it, over all windows together: blocks more than
 * 10 LU below the average of the audible ones do not count.
 */
export function combine(windows: WindowSound[]): Loudness | null {
  const average = (blocks: number[]) =>
    10 * Math.log10(blocks.reduce((sum, block) => sum + 10 ** (block / 10), 0) / blocks.length);
  const audible = windows.flatMap((window) => window.blocks);
  if (!audible.length) return null;
  const gate = average(audible) - 10,
    lufs = average(audible.filter((block) => block > gate)),
    peak = 20 * Math.log10(Math.max(1e-5, ...windows.map((window) => window.peak)));
  return { lufs, peak };
}
/** Plays one window into FFmpeg's loudness meter. Nothing but the numbers is kept. */
function listen(
  source: MediaSource,
  { at, length }: { at: number; length: number },
  signal: AbortSignal,
): Promise<WindowSound> {
  const http = /^https?:/.test(source.url);
  const child = spawn(
    process.env.FFMPEG_PATH ?? 'ffmpeg',
    [
      ...['-hide_banner', '-loglevel', 'quiet', '-nostdin', '-threads', '1'],
      ...(http ? ['-reconnect', '1', '-reconnect_delay_max', '2'] : []),
      ...(source.headers ? ['-headers', source.headers] : []),
      ...(at > 0 ? ['-ss', at.toFixed(3)] : []),
      ...['-t', length.toFixed(3), '-i', source.url, '-vn', '-af'],
      'aformat=channel_layouts=stereo,ebur128=peak=true:metadata=1,ametadata=mode=print:file=-',
      ...['-f', 'null', '-'],
    ],
    { stdio: ['ignore', 'pipe', 'ignore'], signal, killSignal: 'SIGKILL' },
  );
  try {
    if (child.pid) setPriority(child.pid, constants.priority.PRIORITY_LOW);
  } catch {
    // It may be gone already, or the host does not allow it.
  }
  const sound: WindowSound = { blocks: [], peak: 0 };
  let rest = '',
    measured = false;
  child.stdout.setEncoding('utf8').on('data', (text: string) => {
    const lines = (rest + text).split('\n');
    rest = lines.pop()!.slice(-200);
    for (const line of lines) {
      const [name, value] = line.split('='),
        number = Number(value);
      if (!Number.isFinite(number)) continue;
      if (name === 'lavfi.r128.M') {
        measured = true;
        if (number > -70) sound.blocks.push(number);
      }
      if (name === 'lavfi.r128.true_peak') sound.peak = Math.max(sound.peak, number);
    }
  });
  return new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) =>
      code === 0 && measured ? resolve(sound) : reject(new Error('The scan stopped.')),
    );
  });
}

type Scan = {
  duration: number;
  source: MediaSource;
  level: SongLevel;
  current: boolean;
  abort: AbortController;
  done: (loudness: Loudness | null) => void;
};
/** All servers share one place in line, so that a scan never competes with another. */
export class ScanLine {
  private waiting: Scan[] = [];
  private running: Scan | null = null;
  private failures = 0;
  private pausedUntil = -Infinity;
  delayMs = SCAN_DELAY_MS;
  listen = listen;
  now: () => number = () => performance.now();
  get paused() {
    return this.now() < this.pausedUntil;
  }
  add(scan: Scan) {
    this.waiting.push(scan);
    if (!this.running) void this.run();
  }
  cancel(scan: Scan) {
    scan.abort.abort();
    this.waiting = this.waiting.filter((other) => other !== scan);
  }
  private async run() {
    for (;;) {
      // A song that is heard now needs its gain more than one that comes later.
      const scan = this.waiting.find((other) => other.current) ?? this.waiting[0];
      if (!scan) return;
      this.waiting = this.waiting.filter((other) => other !== scan);
      if (this.paused) {
        this.finish(scan, null);
        continue;
      }
      this.running = scan;
      const loudness = await this.scan(scan);
      this.running = null;
      if (scan.abort.signal.aborted) continue;
      counters.add(loudness ? 'loudness-scan-done' : 'loudness-scan-failed');
      this.failures = loudness ? 0 : this.failures + 1;
      if (this.failures >= FAILURES) {
        this.failures = 0;
        this.pausedUntil = this.now() + PAUSE_MS;
      }
      this.finish(scan, loudness);
    }
  }
  /** Nobody waits for this line, so a fault in one server may not end it for all of them. */
  private finish(scan: Scan, loudness: Loudness | null) {
    try {
      scan.done(loudness);
    } catch {
      console.warn('The loudness of a song could not be used.');
    }
  }
  private async scan({ duration, source, level, abort: { signal } }: Scan) {
    try {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, this.delayMs);
        timer.unref();
        signal.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true });
      });
      for (const window of scanWindows(duration).slice(level.heard.length)) {
        if (signal.aborted) return null;
        const limit = AbortSignal.any([signal, AbortSignal.timeout(WINDOW_TIMEOUT_MS)]);
        level.heard.push(await this.listen(source, window, limit));
      }
      return combine(level.heard);
    } catch {
      return null;
    }
  }
}
const sharedLine = new ScanLine();

/** What one server knows about how loud songs are. */
export class SongLoudness {
  private store: Store;
  private line: ScanLine;
  private known: Map<string, Loudness>;
  private scans = new Map<string, Scan>();
  constructor(store: Store, line = sharedLine) {
    this.store = store;
    this.line = line;
    this.known = new Map(
      Object.entries(store.get<Record<string, [number, number]>>(STORE_KEY, {})).map(
        ([key, [lufs, peak]]) => [key, { lufs, peak }],
      ),
    );
  }
  /** Half of the measured songs need more than this. The best guess, but never louder than now. */
  private typicalGain() {
    const gains = [...this.known.values()].map(evenGain).sort((a, b) => a - b);
    return gains.length ? Math.min(0, gains[gains.length >> 1]) : TYPICAL_GAIN;
  }
  /**
   * The gain for a song that is about to play. An unknown song is measured in the background, from
   * the address that the player uses. Without a level the song plays as it is.
   */
  level(
    track: Track,
    source: MediaSource | undefined,
    { before, current = false }: { before?: SongLevel | undefined; current?: boolean } = {},
  ): SongLevel | undefined {
    if (before?.settled || track.live || !(track.duration > 0)) return before;
    const key = `${track.source ?? 'youtube'}:${track.id}`,
      known = this.known.get(key);
    if (known) {
      const level = before ?? new SongLevel(evenGain(known));
      level.settle(evenGain(known));
      return level;
    }
    const running = this.scans.get(track.entryId);
    if (running) {
      running.current ||= current;
      return running.level;
    }
    if (!source) return before;
    const level = before ?? new SongLevel(this.typicalGain());
    if (this.line.paused) {
      level.hold();
      return level;
    }
    const scan: Scan = {
      duration: track.duration,
      source,
      level,
      current,
      abort: new AbortController(),
      done: (loudness) => {
        this.scans.delete(track.entryId);
        if (!loudness) return level.hold();
        level.settle(evenGain(loudness));
        this.remember(key, loudness);
      },
    };
    this.scans.set(track.entryId, scan);
    this.line.add(scan);
    return level;
  }
  private remember(key: string, { lufs, peak }: Loudness) {
    this.known.set(key, { lufs: Math.round(lufs * 10) / 10, peak: Math.round(peak * 10) / 10 });
    while (this.known.size > KEPT_SONGS) this.known.delete(this.known.keys().next().value!);
    this.store.trySave(() =>
      this.store.set(
        STORE_KEY,
        Object.fromEntries([...this.known].map(([id, song]) => [id, [song.lufs, song.peak]])),
      ),
    );
  }
  /** Ends every scan except those for these queue entries. */
  keep(...entries: string[]) {
    for (const [entry, scan] of this.scans)
      if (!entries.includes(entry)) {
        this.scans.delete(entry);
        this.line.cancel(scan);
      }
  }
}
