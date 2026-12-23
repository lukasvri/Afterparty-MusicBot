import { Readable } from 'node:stream';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import prism from 'prism-media';
import {
  createAudioPlayer,
  createAudioResource,
  AudioPlayerStatus,
  NoSubscriberBehavior,
  StreamType,
  type AudioResource,
  type AudioPlayer,
} from '@discordjs/voice';
import type { MediaSource, SongLevel } from './song-loudness.ts';
import type { Track } from './types.ts';
export const DECODER_TIMEOUT_MS = 6000;
export const FRAME_MS = 20,
  FRAME_BYTES = 3840;
/** Decoded music kept ready before the volume is applied, to outlast a network interruption. */
export const READ_AHEAD_SECONDS = 20;
/** Finished music on its way to Discord. Short, because a new volume is heard only after it. */
export const MIX_AHEAD_FRAMES = 15;
/** Silence that every new encoder hears first. Its packets are never sent. */
export const ENCODER_LEAD_FRAMES = 1;
/** After a real interruption, one longer wait sounds better than a row of short gaps. */
const REBUFFER_FRAMES = 50;
/** Percentage points per frame: from full volume to silence in a fifth of a second. */
const VOLUME_STEP = 10;
const SAMPLES = FRAME_BYTES / 2;
const powerAt = (db: number) => 32768 ** 2 * 10 ** (db / 10);
/** Below this, the start and end of a song count as silence and are left out. */
const SILENT = powerAt(-50);
/** Below this, listeners would call it a gap between two songs. */
const QUIET = powerAt(-45);
const QUIET_TRANSITION_FRAMES = 50;
/** Most silence that is left out before and after a song. More may be there on purpose. */
const TRIM_START_FRAMES = 10 * 50,
  TRIM_END_FRAMES = 15 * 50;
/** Frames before the first sound that stay, so that its attack is whole. */
const LEAD_IN_FRAMES = 2;
/** Frames searched at a time. Every server's voice packets wait for this thread. */
const SEARCH_FRAMES = 100;
/** Respect the voice channel ceiling without forcing every server down to 96 kbit/s. */
export function audioBitrate(channel: number, requestedKbps: number) {
  const ceiling = Number.isFinite(channel) && channel >= 8000 ? channel : 64000;
  const requested =
    Number.isFinite(requestedKbps) && requestedKbps >= 64 ? requestedKbps * 1000 : 192000;
  return Math.max(8000, Math.min(384000, ceiling, requested));
}
export function ffmpegReason(chunk: Buffer | string) {
  const text = String(chunk).slice(0, 4096).toLowerCase();
  return /timed out|connection|network|http error|failed too many times/.test(text)
    ? 'network'
    : /invalid data|invalid argument|codec|decoder/.test(text)
      ? 'format'
      : /no such file|not found/.test(text)
        ? 'unavailable'
        : 'unknown';
}
export class PcmDecoder {
  private startedAt = performance.now();
  private onFirstFrame: ((durationMs: number) => void) | undefined;
  stderrReason = 'unknown';
  child: ChildProcessWithoutNullStreams;
  ended = false;
  error: Error | null = null;
  disposed = false;
  private chunks: Buffer[] = [];
  private queued = 0;
  private filling = false;
  private started = false;
  private wake: (() => void) | null = null;
  private iterator: AsyncIterator<Buffer>;
  closed: Promise<void>;
  constructor(
    source: { url: string; headers: string; duration?: number | undefined },
    offset: number,
    signal: AbortSignal | undefined,
    ffmpeg = process.env.FFMPEG_PATH ?? 'ffmpeg',
    onFirstFrame?: (durationMs: number) => void,
  ) {
    this.onFirstFrame = onFirstFrame;
    const segments = /^https?:[^?#]*\.m3u8(?:[?#]|$)/i.test(source.url);
    const args = [
      '-hide_banner',
      '-loglevel',
      segments ? 'warning' : 'error',
      '-nostdin',
      // Never add reconnect_streamed: FFmpeg 9 then requests a response without a known
      // length again after its normal end, and the same music repeats forever.
      ...(/^https?:/.test(source.url) ? ['-reconnect', '1', '-reconnect_delay_max', '2'] : []),
      // Without this FFmpeg silently drops a whole segment, about five seconds of
      // music, after one failed request. The position would then run behind the sound.
      // The retries come at once, so a longer outage is handled below.
      ...(segments ? ['-seg_max_retry', '5'] : []),
      ...(source.headers ? ['-headers', source.headers] : []),
      ...(offset > 0 ? ['-ss', String(offset)] : []),
      '-i',
      source.url,
      '-vn',
      '-ac',
      '2',
      '-ar',
      '48000',
      '-f',
      's16le',
      'pipe:1',
    ];
    this.child = spawn(ffmpeg, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      signal,
    });
    this.iterator = this.child.stdout[Symbol.asyncIterator]();
    this.child.stdin.end();
    this.child.stderr.on('data', (chunk) => {
      const reason = ffmpegReason(chunk);
      if (reason !== 'unknown' || !segments) this.stderrReason = reason;
      // FFmpeg would go on without the segment and still report success. Recovery
      // reopens a recording where it was; a live stream simply moves on.
      if (segments && source.duration && /failed too many times, skipping/.test(String(chunk)))
        this.error ??= new Error('A part of the audio is missing.');
    });
    this.child.on('error', (e) => {
      this.error = e;
      this.child.stdout.destroy(e);
    });
    this.closed = new Promise((resolve) =>
      this.child.once('close', (code) => {
        if (code !== 0 && !this.disposed)
          this.error ??= new Error('Audio decoding stopped (' + this.stderrReason + ').');
        resolve();
      }),
    );
    this.child.stdout.on('error', () => {});
  }
  /** Reads ahead in the background. Errors wait until the music before them has been used. */
  private async fill() {
    if (this.filling) return;
    this.filling = true;
    try {
      while (
        !this.ended &&
        !this.error &&
        !this.disposed &&
        this.queued < READ_AHEAD_SECONDS * 50 * FRAME_BYTES
      ) {
        const next = await this.iterator.next();
        if (next.done) {
          // EOF alone cannot distinguish a successful decode from a subprocess crash.
          await this.closed;
          if (!this.error) this.ended = true;
        } else if (!this.error) {
          this.chunks.push(next.value);
          this.queued += next.value.length;
        }
        this.wake?.();
      }
    } catch (error) {
      this.error ??= error instanceof Error ? error : new Error('Audio decoding stopped.');
    } finally {
      this.filling = false;
      this.wake?.();
    }
  }
  /** Waits for this much music, the end of the source, or the time limit. */
  private async waitFor(bytes: number, limitMs: number) {
    let expired = false;
    const timer = setTimeout(() => {
      expired = true;
      this.wake?.();
    }, limitMs);
    while (this.queued < bytes && !this.ended && !this.error && !expired) {
      const news = new Promise<void>((resolve) => {
        this.wake = resolve;
      });
      void this.fill();
      await news;
    }
    this.wake = null;
    clearTimeout(timer);
  }
  /** A whole frame can be read without waiting. */
  get ready() {
    return this.queued >= FRAME_BYTES;
  }
  get framesLeft() {
    return Math.ceil(this.queued / FRAME_BYTES);
  }
  /** A frame that waits here, counted from the end. Of use once the source has ended. */
  fromEnd(index: number): Buffer | null {
    let after = index * FRAME_BYTES,
      missing = FRAME_BYTES;
    if (this.queued < after + missing) return null;
    const parts: Buffer[] = [];
    for (let i = this.chunks.length - 1; missing > 0; i--) {
      const chunk = this.chunks[i],
        end = chunk.length - after;
      after = Math.max(0, -end);
      if (end <= 0) continue;
      parts.unshift(chunk.subarray(Math.max(0, end - missing), end));
      missing -= parts[0].length;
    }
    return parts.length === 1 ? parts[0] : Buffer.concat(parts);
  }
  private take(): Buffer {
    const parts: Buffer[] = [];
    let missing = Math.min(FRAME_BYTES, this.queued);
    this.queued -= missing;
    while (missing > 0) {
      const chunk = this.chunks[0];
      if (chunk.length <= missing) this.chunks.shift();
      else this.chunks[0] = chunk.subarray(missing);
      parts.push(chunk.subarray(0, missing));
      missing -= parts.at(-1)!.length;
    }
    return parts.length === 1 ? parts[0] : Buffer.concat(parts);
  }
  async frame(): Promise<Buffer | null> {
    if (this.queued < FRAME_BYTES && !this.ended) {
      const asked = performance.now();
      await this.waitFor(FRAME_BYTES, DECODER_TIMEOUT_MS);
      const waited = performance.now() - asked;
      // The finished music has run out by now, so listeners already hear the gap.
      if (this.started && waited > MIX_AHEAD_FRAMES * FRAME_MS)
        await this.waitFor(REBUFFER_FRAMES * FRAME_BYTES, Math.max(0, DECODER_TIMEOUT_MS - waited));
      if (this.queued < FRAME_BYTES && !this.ended) {
        const error = this.error ?? new Error('The audio stream stopped delivering data.');
        this.stop();
        throw error;
      }
    }
    if (!this.queued) return null;
    const frame = this.take();
    this.started = true;
    void this.fill();
    // Observe the normal decoder read without adding another reader or changing
    // stream flow. Later frames and retired decoders cannot repeat readiness.
    const ready = this.onFirstFrame;
    this.onFirstFrame = undefined;
    if (!this.disposed) ready?.(performance.now() - this.startedAt);
    return frame.length === FRAME_BYTES ? frame : pad(frame);
  }
  stop() {
    this.disposed = true;
    this.onFirstFrame = undefined;
    this.chunks = [];
    this.queued = 0;
    // A later read must fail at once instead of waiting for data that never comes.
    this.error ??= new Error('Audio decoding stopped.');
    this.wake?.();
    this.child.stdout.destroy();
    this.child.kill('SIGKILL');
  }
}
function pad(data: Buffer) {
  const b = Buffer.alloc(FRAME_BYTES);
  data.copy(b, 0, 0, FRAME_BYTES);
  return b;
}
/** FFmpeg's chunks may be cut at an odd address, where an Int16Array cannot start. */
function samples(frame: Buffer) {
  const { buffer, byteOffset } = frame.byteOffset % 2 ? Buffer.from(frame) : frame;
  return new Int16Array(buffer, byteOffset, SAMPLES);
}
function power(frame: Buffer) {
  const data = samples(frame);
  let sum = 0;
  for (let i = 0; i < SAMPLES; i++) sum += data[i] * data[i];
  return sum / SAMPLES;
}
/** A gain that moves evenly through one frame, so that no step can be heard. */
type Ramp = readonly [start: number, end: number];
const UNITY: Ramp = [1, 1];
const product = (a: Ramp, b: Ramp): Ramp => [a[0] * b[0], a[1] * b[1]];
/** Frames are immutable downstream. Unity gain needs neither a copy nor a sample loop. */
function blend(a: Buffer, gainA: Ramp, b: Buffer | null, gainB: Ramp) {
  if (!b && gainA[0] === 1 && gainA[1] === 1) return a;
  const out = Buffer.alloc(FRAME_BYTES);
  if (!gainA[0] && !gainA[1] && !gainB[0] && !gainB[1]) return out;
  const sum = samples(out),
    x = samples(a),
    y = b && samples(b),
    stepA = ((gainA[1] - gainA[0]) * 2) / SAMPLES,
    stepB = ((gainB[1] - gainB[0]) * 2) / SAMPLES;
  let [forA] = gainA,
    [forB] = gainB;
  for (let i = 0; i < SAMPLES; i += 2) {
    forA += stepA;
    forB += stepB;
    for (let j = i; j < i + 2; j++) {
      const sample = x[j] * forA + (y ? y[j] * forB : 0);
      sum[j] = sample > 32767 ? 32767 : sample < -32768 ? -32768 : Math.round(sample);
    }
  }
  return out;
}
/** The highest sample that the same blend would give without a limit. */
function peak(a: Buffer, gainA: Ramp, b: Buffer, gainB: Ramp) {
  const x = samples(a),
    y = samples(b),
    forA = Math.max(...gainA),
    forB = Math.max(...gainB);
  let highest = 0;
  for (let i = 0; i < SAMPLES; i++) {
    const sample = Math.abs(x[i] * forA + y[i] * forB);
    if (sample > highest) highest = sample;
  }
  return highest;
}
/**
 * Two songs share the power, so the energy holds through the fade. In the middle their peaks can
 * add up to 3 dB too much. Full restraint takes exactly that back: the gains then sum to one.
 */
function fadeGains(progress: number, restraint = 0) {
  const out = Math.cos((progress * Math.PI) / 2),
    into = Math.sin((progress * Math.PI) / 2),
    share = 1 / (1 + restraint * (out + into - 1));
  return { out: out * share, into: into * share };
}
export function mixPcm(a: Buffer, b: Buffer | null, progress: number, volume: number) {
  const gain = Math.max(0, Math.min(1, volume / 100)),
    fade = fadeGains(b ? Math.max(0, Math.min(1, progress)) : 0),
    out = fade.out * gain,
    into = fade.into * gain;
  return blend(a, [out, out], b, [into, into]);
}
/** The next song may need a slow lookup, so it starts well before its first note. */
const PREPARE_NEXT_SECONDS = 35;
export type Prepared = {
  track: Track;
  decoder: PcmDecoder;
  /** Where in the song the first kept frame is, when silence before it was left out. */
  start?: number;
  /** The gain that makes this song as loud as the others. Without it the song plays as it is. */
  level?: SongLevel | undefined;
  /** Where the sound comes from. Private: it may hold a signed address. */
  source?: MediaSource;
};
/** Public concerts play the whole video on the website, so their sound keeps every second. */
const mayTrim = (track: Track) => !track.live && !track.concert;
export type BufferedTrack = Prepared & { frames: Buffer[] };
type MixerOptions = {
  first: Prepared;
  initialFrames?: Buffer[];
  offset: number;
  volume: () => number;
  crossfade: () => number;
  next: (from: Track) => Promise<Prepared | null>;
  /** Whether the song being prepared is still the one that plays next. */
  nextUnchanged?: () => boolean;
  onSegment: (track: Track, startFrame: number, offset: number) => void;
  bitrate: number;
  onDiagnostic?: (reason: 'crossfade-unavailable' | 'quiet-transition') => void;
};
export class Mixer extends Readable {
  mainFrames: Buffer[] = [];
  nextFrames: Buffer[] = [];
  nextRead: Promise<void> | null = null;
  private nextReady: Promise<void> | null = null;
  private nextReadError: Error | null = null;
  private mainRead: Promise<void> | null = null;
  private mainReadError: Error | null = null;
  nextFailed = false;
  options: MixerOptions;
  main: Prepared;
  offset: number;
  frameIndex = 0;
  trackFrame = 0;
  nextPrepared: Prepared | null = null;
  preparing: Promise<void> | null = null;
  endedPreparation = false;
  preparationGeneration = 0;
  fadeFrame = 0;
  fadeLength = 0;
  /** Grows when the fade would clip and never shrinks within it, so the level cannot pump. */
  private restraint = 0;
  private foreseen = false;
  /** Silent frames at the end of the main song, and whether all of them are found. */
  private silentEnd = 0;
  private endFound = false;
  /** The first sound of the next song is still being looked for. */
  private searching = false;
  /** The next song has begun, but it has not been heard yet. */
  private joining = false;
  private quietFrames = 0;
  private volume: number | undefined;
  /** The song is over and the next one is still being looked up. */
  awaitingNext = false;
  reading = false;
  disposed = false;
  lastError: Error | null = null;
  constructor(options: MixerOptions) {
    super({ highWaterMark: FRAME_BYTES * 2 });
    this.options = options;
    this.main = options.first;
    this.mainFrames = options.initialFrames ?? [];
    this.offset = options.offset;
    options.onSegment(this.main.track, 0, this.offset);
  }
  prepare() {
    if (this.disposed || this.preparing || this.nextPrepared || this.endedPreparation) return;
    const generation = this.preparationGeneration;
    this.preparing = this.options
      .next(this.main.track)
      .then((p) => {
        if (this.disposed || generation !== this.preparationGeneration) {
          p?.decoder.stop();
          return;
        }
        this.nextPrepared = p;
        this.endedPreparation = !p;
        if (p) this.bufferNext();
      })
      .catch(() => {
        if (generation === this.preparationGeneration) this.endedPreparation = true;
      })
      .finally(() => {
        this.preparing = null;
      });
  }
  /**
   * Seconds of music left in the main song. Until the source has ended only its stated length
   * tells. Then the rest is decoded, and silence at its end does not count.
   */
  private remaining() {
    const { track, decoder } = this.main;
    if (!mayTrim(track) || !decoder.ended)
      return track.duration - this.offset - this.trackFrame / 50;
    const waiting = decoder.framesLeft;
    for (let n = 0; n < SEARCH_FRAMES && !this.endFound; n++) {
      const frame =
        decoder.fromEnd(this.silentEnd) ?? this.mainFrames.at(waiting - this.silentEnd - 1);
      if (frame && this.silentEnd < TRIM_END_FRAMES && power(frame) < SILENT) this.silentEnd++;
      else this.endFound = true;
    }
    if (!this.endFound) return Infinity;
    return (this.mainFrames.length + waiting - this.silentEnd) / 50;
  }
  private fadeSeconds(remaining: number) {
    if (this.main.track.live) return 0;
    const configured = this.options.crossfade(),
      length = this.endFound
        ? this.offset + this.trackFrame / 50 + remaining
        : this.main.track.duration,
      available = Math.max(0, length - this.offset);
    // Honor the configured overlap whenever the remaining source can cover it.
    // Preserve the conservative short-tail fallback when it cannot.
    return available >= configured ? configured : available / 4;
  }
  bufferNext() {
    if (this.disposed || !this.nextPrepared || this.nextRead || this.nextFailed) return;
    const prepared = this.nextPrepared,
      generation = this.preparationGeneration,
      buffered = this.nextFrames;
    // Keep the original bounded reservoir after fade readiness. Short tails may
    // start fading as soon as enough frames are ready without losing jitter cover.
    const frames = Math.min(600, Math.max(1, Math.round(this.options.crossfade() * 50)));
    // Somebody who chose a start position wants to hear the song from there.
    let seeking = mayTrim(prepared.track) && !((prepared.track.offset ?? 0) > 0);
    this.searching = seeking;
    let ready!: () => void;
    this.nextReady = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const owned = () =>
      !this.disposed &&
      (this.main === prepared ||
        (generation === this.preparationGeneration && this.nextPrepared === prepared));
    const task = (async () => {
      try {
        while (
          this.nextPrepared === prepared &&
          generation === this.preparationGeneration &&
          (buffered.length < frames || seeking)
        ) {
          const frame = await prepared.decoder.frame();
          if (!owned()) return;
          if (!frame) break;
          // Capture the queue: promotion transfers this same array to mainFrames.
          // An in-flight read then appends exactly once before this pump retires.
          buffered.push(frame);
          ready();
          if (!seeking) continue;
          const sound = power(frame) >= SILENT;
          seeking = !sound && !this.fadeFrame && buffered.length < TRIM_START_FRAMES;
          if (this.nextPrepared === prepared) this.searching = seeking;
          const silent = buffered.length - 1 - LEAD_IN_FRAMES;
          if (sound && silent > 0 && this.nextPrepared === prepared && !this.fadeFrame) {
            buffered.splice(0, silent);
            prepared.start = silent / 50;
          } else if (seeking && buffered.length % SEARCH_FRAMES === 0)
            await new Promise((resolve) => setImmediate(resolve));
        }
      } catch (cause) {
        if (owned()) {
          const error = cause instanceof Error ? cause : new Error('Audio decoding stopped.');
          prepared.decoder.stop();
          if (this.main === prepared) this.mainReadError = error;
          else {
            this.nextFailed = true;
            this.nextReadError = error;
            this.options.onDiagnostic?.('crossfade-unavailable');
          }
        }
      }
    })().finally(() => {
      ready();
      if (this.nextRead === task) {
        this.nextRead = null;
        this.searching = false;
      }
      if (this.mainRead === task) this.mainRead = null;
    });
    this.nextRead = task;
  }
  private async readMainFrame(): Promise<Buffer | null> {
    if (this.disposed) return null;
    const buffered = this.mainFrames.shift();
    if (buffered) return buffered;
    // A promoted source can still have one prefetch read in flight. Never race
    // that read with a second decoder.frame() call or discard its resulting frame.
    if (this.mainRead) await this.mainRead;
    if (this.disposed) return null;
    if (this.mainReadError) throw this.mainReadError;
    return this.mainFrames.shift() ?? (await this.main.decoder.frame());
  }
  /** The frame after the current one, if it is there already. */
  private async upcoming(): Promise<Buffer | undefined> {
    if (!this.mainFrames.length && !this.mainRead && this.main.decoder.ready) {
      const frame = await this.main.decoder.frame();
      if (frame) this.mainFrames.push(frame);
    }
    return this.mainFrames[0];
  }
  private restraintFor(frame: number, a: Buffer, b: Buffer, gainA: Ramp, gainB: Ramp) {
    const from = fadeGains((frame - 1) / this.fadeLength),
      to = fadeGains(frame / this.fadeLength),
      highest = peak(
        a,
        product([from.out, to.out], gainA),
        b,
        product([from.into, to.into], gainB),
      );
    if (highest <= 32767) return 0;
    return Math.min(1, (highest / 32767 - 1) / Math.max(1e-9, to.out + to.into - 1));
  }
  private async fade(a: Buffer, b: Buffer, gainA: Ramp, gainB: Ramp) {
    const { fadeFrame, fadeLength } = this;
    // At the very start restraint changes nothing yet, so it can begin with what this frame needs.
    if (fadeFrame === 1) this.restraint = this.restraintFor(1, a, b, gainA, gainB);
    const from = fadeGains((fadeFrame - 1) / fadeLength, this.restraint);
    if (!this.foreseen)
      this.restraint = Math.max(this.restraint, this.restraintFor(fadeFrame, a, b, gainA, gainB));
    const later = await this.upcoming(),
      nextLater = this.nextFrames[0];
    this.foreseen = Boolean(later && nextLater && fadeFrame < fadeLength);
    if (this.foreseen)
      this.restraint = Math.max(
        this.restraint,
        this.restraintFor(fadeFrame + 1, later!, nextLater, gainA, gainB),
      );
    const to = fadeGains(fadeFrame / fadeLength, this.restraint);
    return blend(a, product([from.out, to.out], gainA), b, product([from.into, to.into], gainB));
  }
  /** Notices when a change of song still leaves a gap. */
  private watchQuiet(a: Buffer, b: Buffer | null) {
    if (!this.joining && !this.main.decoder.ended) return;
    const heard = power(b ?? a) >= QUIET;
    if (!heard && (!b || power(a) < QUIET)) {
      this.quietFrames++;
      return;
    }
    if (this.joining && this.quietFrames > QUIET_TRANSITION_FRAMES) {
      this.options.onDiagnostic?.('quiet-transition');
      this.joining = false;
    }
    this.quietFrames = 0;
    if (heard) this.joining = false;
  }
  private promoteNext(consumedFrames: number) {
    this.main.decoder.stop();
    this.main = this.nextPrepared!;
    this.mainFrames = this.nextFrames;
    this.mainRead = this.nextRead;
    this.mainReadError = this.nextReadError;
    this.nextPrepared = null;
    this.nextFrames = [];
    this.nextRead = null;
    this.nextReady = null;
    this.nextReadError = null;
    this.nextFailed = false;
    this.offset = this.main.start ?? this.main.track.offset ?? 0;
    this.trackFrame = consumedFrames;
    this.fadeFrame = 0;
    this.restraint = 0;
    this.foreseen = false;
    this.silentEnd = 0;
    this.endFound = false;
    this.endedPreparation = false;
  }
  takePrefetched(track: Track): BufferedTrack | undefined {
    const prepared = this.nextPrepared;
    if (
      this.disposed ||
      this.fadeFrame ||
      this.nextRead ||
      this.nextFailed ||
      !this.nextFrames.length ||
      !prepared ||
      prepared.decoder.disposed ||
      prepared.decoder.error ||
      prepared.track.entryId !== track.entryId ||
      prepared.track.id !== track.id ||
      (prepared.track.source ?? 'youtube') !== (track.source ?? 'youtube') ||
      prepared.track.url !== track.url ||
      (prepared.track.offset ?? 0) !== (track.offset ?? 0)
    )
      return;
    const frames = this.nextFrames;
    this.nextPrepared = null;
    this.nextFrames = [];
    return { ...prepared, frames };
  }
  /** Call after a queue change. A next song that is still next keeps its preparation. */
  invalidateNext(force = false) {
    if (this.fadeFrame) return;
    if (
      !force &&
      (this.nextPrepared || this.preparing) &&
      !this.nextFailed &&
      this.options.nextUnchanged?.()
    )
      return;
    this.preparationGeneration++;
    this.nextPrepared?.decoder.stop();
    this.nextPrepared = null;
    this.nextFrames = [];
    this.nextRead = null;
    this.nextReady = null;
    this.nextReadError = null;
    this.nextFailed = false;
    this.endedPreparation = false;
  }
  _read() {
    if (this.reading || this.disposed) return;
    this.reading = true;
    void this.produce()
      .then((packet) => {
        this.reading = false;
        if (!this.disposed) this.push(packet);
      })
      .catch((error) => {
        this.reading = false;
        this.destroy(error);
      });
  }
  async produce(): Promise<Buffer | null> {
    if (this.disposed) return null;
    const remaining = this.remaining();
    const fadeSeconds = this.fadeSeconds(remaining);
    // A source can end before its stated duration. Its reserve tells well in advance.
    if (
      !this.main.track.live &&
      (this.main.decoder.ended || remaining < fadeSeconds + PREPARE_NEXT_SECONDS)
    )
      this.prepare();
    // Only silence is left, and the next song can take over from it.
    const over =
      this.endFound &&
      remaining <= 0 &&
      !this.fadeFrame &&
      !this.nextFailed &&
      !this.searching &&
      this.nextFrames.length > 0;
    let a = over ? null : await this.readMainFrame();
    if (this.disposed) return null;
    if (!a) {
      this.awaitingNext = true;
      if (this.preparing) await this.preparing;
      if (!this.nextPrepared) {
        this.prepare();
        if (this.preparing) await this.preparing;
      }
      if (!this.nextFrames.length && this.nextReady) await this.nextReady;
      this.awaitingNext = false;
      if (this.disposed || !this.nextPrepared || this.nextFailed) return null;
      const consumed = this.fadeFrame ? this.fadeFrame - 1 : 0;
      this.promoteNext(consumed);
      // An early outgoing EOF can interrupt an announced fade. Keep the
      // incoming frames already heard and its original clock segment.
      if (!consumed) {
        this.joining = true;
        this.options.onSegment(this.main.track, this.frameIndex, this.offset);
      }
      a = await this.readMainFrame();
      if (this.disposed || !a) return null;
    }
    let b: Buffer | null = null;
    // When the end was found late, the fade is as long as the music that is left. With none
    // left there is nothing to fade, and the next song takes over once it can be heard.
    const fadeLength = Math.round(
      (this.endFound ? Math.min(fadeSeconds, remaining) : fadeSeconds) * 50,
    );
    if (
      !this.fadeFrame &&
      this.nextPrepared &&
      !this.nextFailed &&
      !(this.endFound && this.searching) &&
      fadeLength > 0 &&
      this.nextFrames.length >= fadeLength &&
      remaining <= fadeSeconds &&
      !this.nextPrepared.track.live &&
      this.nextPrepared.track.duration > fadeSeconds * 3
    ) {
      this.fadeFrame = 1;
      this.fadeLength = fadeLength;
      this.joining = true;
      this.options.onSegment(
        this.nextPrepared.track,
        this.frameIndex,
        this.nextPrepared.start ?? this.nextPrepared.track.offset ?? 0,
      );
    }
    if (this.fadeFrame && this.nextPrepared) {
      b = this.nextFrames.shift()!;
    }
    // A sudden jump clicks, so a new volume glides in over a few frames.
    const target = this.options.volume();
    this.volume ??= target;
    this.volume += Math.max(-VOLUME_STEP, Math.min(VOLUME_STEP, target - this.volume));
    const volume = Math.max(0, Math.min(1, this.volume / 100)),
      gain = (song: Prepared | null) => product([volume, volume], song?.level?.next() ?? UNITY),
      gainA = gain(this.main);
    this.watchQuiet(a, b);
    const packet = b
      ? await this.fade(a, b, gainA, gain(this.nextPrepared))
      : blend(a, gainA, null, [0, 0]);
    if (this.disposed) return null;
    this.frameIndex++;
    this.trackFrame++;
    if (this.fadeFrame) {
      this.fadeFrame++;
      if (this.fadeFrame > this.fadeLength) {
        this.promoteNext(this.fadeLength);
      }
    }
    return packet;
  }
  _destroy(error: Error | null, callback: (error?: Error | null) => void) {
    this.disposed = true;
    this.preparationGeneration++;
    this.main.decoder.stop();
    this.nextPrepared?.decoder.stop();
    callback(error);
  }
}
/** A cut into the middle of a sound clicks, so the first 10 ms rise from silence. */
function fadeIn(frame: Buffer) {
  const out = Buffer.from(frame),
    samples = FRAME_BYTES / 8;
  for (let i = 0; i < samples * 4; i += 2)
    out.writeInt16LE(Math.round((out.readInt16LE(i) * (i >> 2)) / samples), i);
  return out;
}
/**
 * Opus packets for one mixer. Every packet builds on the ones before it, and Discord hears
 * silent packets at each break. An encoder that did not hear that silence is out of step with
 * the listener, who then gets about 100 ms of nearly silent music. After a break the encoder
 * therefore starts over with silence, followed by everything that was not sent yet.
 *
 * FFmpeg keeps the last few frames until more sound arrives. When the source runs dry, those
 * frames wait too, so that they are heard together with what follows them.
 */
export class OpusStream extends Readable {
  process!: ChildProcessWithoutNullStreams;
  private mixer: Mixer;
  private bitrate: number;
  private packets: Buffer[] = [];
  /** Mixed frames that the player has not read. A new encoder needs them again. */
  private unsent: Buffer[] = [];
  private wanted = false;
  private finished = false;
  private ended = false;
  /** Nothing from this encoder has been sent. */
  private fresh = true;
  /** This encoder has been given music. */
  private begun = false;
  /** The unsent frames wait for the source to go on. */
  private held = false;
  constructor(mixer: Mixer, bitrate: number) {
    super({ objectMode: true, highWaterMark: 1 });
    this.mixer = mixer;
    this.bitrate = bitrate;
    this.start();
    mixer.on('error', (error) => this.destroy(error));
    mixer.once('close', () => {
      if (!mixer.readableEnded) this.destroy();
    });
    mixer.on('readable', () => this.feed());
    mixer.once('end', () => {
      this.release();
      this.process.stdin.end();
    });
  }
  private start() {
    const process = spawnEncoder(this.bitrate),
      demuxer = new prism.opus.OggDemuxer(),
      current = () => this.process === process && !this.destroyed;
    this.process = process;
    this.fresh = true;
    this.begun = false;
    let silent = ENCODER_LEAD_FRAMES,
      stderrReason = 'unknown';
    demuxer.on('data', (packet: Buffer) => {
      if (!current() || silent-- > 0) return;
      this.packets.push(packet);
      this.deliver();
    });
    demuxer.once('end', () => {
      if (!current()) return;
      this.finished = true;
      this.deliver();
    });
    const fail = (error: Error) => {
      if (current()) this.destroy(error);
    };
    demuxer.on('error', fail);
    process.stderr.on('data', (chunk) => {
      stderrReason = ffmpegReason(chunk);
    });
    process.on('error', () => fail(new Error('Audio encoding could not start.')));
    // stdout can end before the exit status arrives. Only a successful exit is EOF.
    process.on('close', (code) => {
      if (code === 0) demuxer.end();
      else fail(new Error('Audio encoding stopped (' + stderrReason + ').'));
    });
    process.stdin.on('error', () => {});
    process.stdout.on('error', fail);
    process.stdout.pipe(demuxer, { end: false });
    process.stdin.write(Buffer.alloc(FRAME_BYTES * ENCODER_LEAD_FRAMES));
  }
  private write(frame: Buffer) {
    this.process.stdin.write(this.begun ? frame : fadeIn(frame));
    this.begun = true;
  }
  private release() {
    if (!this.held) return;
    this.held = false;
    for (const frame of this.unsent) this.write(frame);
  }
  /**
   * Encode only what is about to be sent. The network reserve stays in front of the mixer,
   * where a new volume still reaches it.
   */
  private feed() {
    while (!this.destroyed && !this.mixer.destroyed && this.unsent.length < MIX_AHEAD_FRAMES) {
      const frame: Buffer | null = this.mixer.read(FRAME_BYTES);
      if (!frame) return;
      this.release();
      this.unsent.push(frame);
      this.write(frame);
    }
  }
  private deliver() {
    while (this.wanted && this.packets.length) this.wanted = this.push(this.packets.shift());
    if (this.wanted && this.finished && !this.ended) {
      this.ended = true;
      this.push(null);
    }
  }
  private startOver() {
    const before = this.process;
    this.packets = [];
    this.finished = false;
    while (this.readableLength) super.read();
    this.start();
    retire(before);
  }
  /** Call when the listener hears silence instead of the next packet. */
  restart() {
    const over = this.mixer.readableEnded;
    if (this.destroyed || this.fresh || this.ended || (over && !this.unsent.length)) return;
    this.startOver();
    this.unsent.forEach((frame) => this.write(frame));
    if (over) this.process.stdin.end();
  }
  /** Call when no packet was ready in time. An encoder that is only slow is left alone. */
  missed() {
    this.feed();
    const slow = this.unsent.length >= MIX_AHEAD_FRAMES || this.packets.length > 0;
    if (this.destroyed || this.fresh || this.mixer.readableEnded || slow) return;
    this.startOver();
    this.held = true;
  }
  override read(size?: number) {
    const packet: Buffer | null = super.read(size);
    if (packet) {
      this.fresh = false;
      this.unsent.shift();
      this.feed();
    }
    return packet;
  }
  override _read() {
    this.wanted = true;
    this.deliver();
  }
  override _destroy(error: Error | null, callback: (error?: Error | null) => void) {
    this.mixer.destroy();
    retire(this.process);
    callback(error);
  }
}
function retire(process: ChildProcessWithoutNullStreams) {
  process.stdin.destroy();
  process.stdout.destroy();
  process.kill('SIGKILL');
}
export function encodeOpus(mixer: Mixer, bitrate: number) {
  const stream = new OpusStream(mixer, bitrate);
  return { stream, process: stream.process };
}
function spawnEncoder(bitrate: number) {
  return spawn(
    processEnvFfmpeg(),
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-nostdin',
      '-probesize',
      '32',
      '-analyzeduration',
      '0',
      '-f',
      's16le',
      '-ar',
      '48000',
      '-ac',
      '2',
      '-i',
      'pipe:0',
      '-c:a',
      'libopus',
      '-b:a',
      String(bitrate),
      '-application',
      'audio',
      '-compression_level',
      '10',
      '-vbr',
      'on',
      // Frames then lean less on the ones before them, so a lost packet is heard for about half
      // as long. At 5 the recovery is quicker still, but the noise rises all the time.
      '-packet_loss',
      '2',
      '-frame_duration',
      '20',
      '-page_duration',
      '20000',
      '-flush_packets',
      '1',
      '-f',
      'opus',
      'pipe:1',
    ],
    { stdio: ['pipe', 'pipe', 'pipe'] },
  );
}
function processEnvFfmpeg() {
  return process.env.FFMPEG_PATH ?? 'ffmpeg';
}
export interface Sink {
  diagnostics?(): { missedFrames: number; maxConsecutiveMissedFrames: number };
  /** While waiting is true, silence is expected and never counts as a broken source. */
  play(stream: Readable, id: string, waiting?: () => boolean): void;
  pause(): void;
  resume(): void;
  stop(): void;
  duration(): number;
  advancing(): boolean;
  buffering(): boolean;
  onIdle: ((id: string) => void) | null;
  onError: ((error: Error, id: string) => void) | null;
  /** Reports how long Discord received no packet while audio was expected. */
  onUnderrun?: ((durationMs: number) => void) | null;
}
const SILENT_PACKET = Buffer.from([0xf8, 0xff, 0xfe]);
/** Discord asks for these at every break. Without them the listener's app invents sound. */
const SILENT_PACKETS = 5;
export class DiscordSink implements Sink {
  missedFrames = 0;
  maxConsecutiveMissedFrames = 0;
  lastMissing = 0;
  stopping = false;
  sourceEnded = false;
  wantedPause = false;
  lastDuration = 0;
  lastAdvance = performance.now();
  player: AudioPlayer;
  resource: AudioResource<{ id: string }> | null = null;
  /** The silent packets after a song that was cut off. */
  private tail: AudioResource | null = null;
  private tailSent = false;
  private startAfterTail: (() => void) | null = null;
  onIdle: ((id: string) => void) | null = null;
  onError: ((error: Error, id: string) => void) | null = null;
  onUnderrun: ((durationMs: number) => void) | null = null;
  constructor() {
    this.player = createAudioPlayer({
      behaviors: {
        noSubscriber: NoSubscriberBehavior.Pause,
        maxMissedFrames: Math.ceil((DECODER_TIMEOUT_MS + 1000) / FRAME_MS),
      },
    });
    this.player.on('stateChange', (before, after) => {
      if ('resource' in before && before.resource === this.tail) {
        // Nobody is connected to hear the rest of the silence, or somebody paused it.
        if (after.status !== AudioPlayerStatus.Playing) this.finishTail();
        return;
      }
      if (
        before.status === AudioPlayerStatus.Playing &&
        (after.status === AudioPlayerStatus.Paused || after.status === AudioPlayerStatus.AutoPaused)
      )
        this.restartEncoder();
      if (after.status === AudioPlayerStatus.Playing && this.wantedPause) this.player.pause(true);
      if (
        after.status === AudioPlayerStatus.Idle &&
        before.status !== AudioPlayerStatus.Idle &&
        'resource' in before &&
        before.resource === this.resource
      ) {
        const id = (before.resource.metadata as { id: string }).id;
        if (!this.stopping) {
          if (this.sourceEnded) this.onIdle?.(id);
          else this.onError?.(new Error('stream-stall'), id);
        }
      }
    });
    this.player.on('error', (error) =>
      this.onError?.(error, (error.resource.metadata as { id: string }).id),
    );
  }
  diagnostics() {
    return {
      missedFrames: this.missedFrames,
      maxConsecutiveMissedFrames: this.maxConsecutiveMissedFrames,
    };
  }

  private restartEncoder() {
    const stream = this.resource?.playStream;
    if (stream instanceof OpusStream) stream.restart();
  }
  private playTail() {
    const tail = createAudioResource(
        Readable.from(Array.from({ length: SILENT_PACKETS }, () => SILENT_PACKET)),
        { inputType: StreamType.Opus, silencePaddingFrames: 0 },
      ),
      read = tail.read.bind(tail);
    let left = SILENT_PACKETS;
    tail.read = () => {
      const packet = read();
      if (packet && --left === 0) {
        this.tailSent = true;
        // The library is in the middle of a step of the timer that every server shares. A player
        // that goes idle there and starts again gets a second timer, and other servers lose
        // sound. The next song therefore takes over right after the step, without going idle.
        queueMicrotask(() => {
          if (this.tail === tail && this.startAfterTail) this.finishTail();
        });
      }
      return packet;
    };
    this.tail = tail;
    this.tailSent = false;
    this.player.play(tail);
  }
  private finishTail() {
    const start = this.startAfterTail;
    this.tail = null;
    this.startAfterTail = null;
    if (start) start();
    else this.player.stop(true);
  }
  play(stream: Readable, id: string, waiting?: () => boolean) {
    this.sourceEnded = false;
    this.lastDuration = 0;
    this.lastAdvance = performance.now();
    const resource = createAudioResource(stream, {
        inputType: StreamType.Opus,
        metadata: { id },
        silencePaddingFrames: 0,
      }),
      read = resource.read.bind(resource);
    this.resource = resource;
    stream.once('end', () => {
      if (this.resource?.metadata.id === id) this.sourceEnded = true;
      // Only a song that ends needs them. After a stall there has been silence for seconds.
      Object.assign(resource, { silencePaddingFrames: SILENT_PACKETS });
    });
    this.lastMissing = 0;
    resource.read = () => {
      const packet = read();
      if (packet) {
        if (this.lastMissing && !this.wantedPause) this.onUnderrun?.(this.lastMissing * FRAME_MS);
        this.lastMissing = 0;
      } else if (!this.sourceEnded && !this.wantedPause) {
        if (stream instanceof OpusStream) stream.missed();
        if (waiting?.()) return SILENT_PACKET;
        this.missedFrames++;
        this.lastMissing++;
        this.maxConsecutiveMissedFrames = Math.max(
          this.maxConsecutiveMissedFrames,
          this.lastMissing,
        );
      }
      return packet;
    };
    if (!this.tail) {
      this.player.play(resource);
      return;
    }
    // The player listens for errors only once it has the stream, so do that until then.
    const start = () => {
      if (resource.ended) this.onError?.(new Error('stream-stall'), id);
      else this.player.play(resource);
    };
    this.startAfterTail = start;
    if (this.tailSent) {
      this.finishTail();
      return;
    }
    stream.once('error', (error) => {
      if (this.startAfterTail !== start) return;
      this.startAfterTail = null;
      this.onError?.(error, id);
    });
  }
  pause() {
    this.wantedPause = true;
    this.player.pause(true);
  }
  resume() {
    this.wantedPause = false;
    this.player.unpause();
  }
  stop() {
    this.wantedPause = false;
    this.startAfterTail = null;
    if (!this.tail) {
      this.stopping = true;
      if (this.player.state.status === AudioPlayerStatus.Playing) this.playTail();
      else this.player.stop(true);
      this.stopping = false;
    }
    this.resource = null;
    this.lastDuration = 0;
  }
  duration() {
    const duration = this.resource?.playbackDuration ?? 0;
    if (duration !== this.lastDuration) {
      this.lastDuration = duration;
      this.lastAdvance = performance.now();
    }
    return duration;
  }
  advancing() {
    this.duration();
    return (
      this.resource !== null &&
      !this.tail &&
      this.player.state.status === AudioPlayerStatus.Playing &&
      performance.now() - this.lastAdvance < 120
    );
  }
  buffering() {
    return (
      this.resource !== null &&
      !this.wantedPause &&
      (this.tail !== null ||
        this.player.state.status === AudioPlayerStatus.Buffering ||
        this.player.state.status === AudioPlayerStatus.AutoPaused ||
        (this.player.state.status === AudioPlayerStatus.Playing && !this.advancing()))
    );
  }
}
