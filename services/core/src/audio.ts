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
/** Frames are immutable downstream. Unity gain needs neither a copy nor a sample loop. */
export function mixPcm(a: Buffer, b: Buffer | null, progress: number, volume: number) {
  const gain = Math.max(0, Math.min(1, volume / 100)),
    fade = Math.max(0, Math.min(1, progress));
  if (!b && gain === 1) return a;
  if (gain === 0) return Buffer.alloc(FRAME_BYTES);
  const out = Buffer.allocUnsafe(FRAME_BYTES);
  for (let i = 0; i < FRAME_BYTES; i += 2) {
    const sample =
      (a.readInt16LE(i) * (b ? 1 - fade : 1) + (b ? b.readInt16LE(i) * fade : 0)) * gain;
    out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(sample))), i);
  }
  return out;
}
/** The next song may need a slow lookup, so it starts well before its first note. */
const PREPARE_NEXT_SECONDS = 35;
export type Prepared = { track: Track; decoder: PcmDecoder };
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
  onDiagnostic?: (reason: 'crossfade-unavailable') => void;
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
  private fadeSeconds() {
    if (this.main.track.live) return 0;
    const configured = this.options.crossfade(),
      available = Math.max(0, this.main.track.duration - this.offset);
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
          buffered.length < frames
        ) {
          const frame = await prepared.decoder.frame();
          if (!owned()) return;
          if (!frame) break;
          // Capture the queue: promotion transfers this same array to mainFrames.
          // An in-flight read then appends exactly once before this pump retires.
          buffered.push(frame);
          ready();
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
      if (this.nextRead === task) this.nextRead = null;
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
    this.offset = this.main.track.offset ?? 0;
    this.trackFrame = consumedFrames;
    this.fadeFrame = 0;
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
      (track.source === 'soundcloud' && prepared.track.url !== track.url) ||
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
    const remaining = this.main.track.duration - this.offset - this.trackFrame / 50;
    const fadeSeconds = this.fadeSeconds();
    // A source can end before its stated duration. Its reserve tells well in advance.
    if (
      !this.main.track.live &&
      (this.main.decoder.ended || remaining < fadeSeconds + PREPARE_NEXT_SECONDS)
    )
      this.prepare();
    let a = await this.readMainFrame();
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
      if (!consumed) this.options.onSegment(this.main.track, this.frameIndex, this.offset);
      a = await this.readMainFrame();
      if (this.disposed || !a) return null;
    }
    let b: Buffer | null = null;
    if (
      !this.fadeFrame &&
      this.nextPrepared &&
      !this.nextFailed &&
      this.nextFrames.length >= Math.round(fadeSeconds * 50) &&
      fadeSeconds > 0 &&
      remaining <= fadeSeconds &&
      !this.nextPrepared.track.live &&
      this.nextPrepared.track.duration > fadeSeconds * 3
    ) {
      this.fadeFrame = 1;
      this.fadeLength = Math.max(1, Math.round(fadeSeconds * 50));
      this.options.onSegment(
        this.nextPrepared.track,
        this.frameIndex,
        this.nextPrepared.track.offset ?? 0,
      );
    }
    const progress = this.fadeFrame ? this.fadeFrame / this.fadeLength : 0;
    if (this.fadeFrame && this.nextPrepared) {
      b = this.nextFrames.shift()!;
    }
    // A sudden jump clicks, so a new volume glides in over a few frames.
    const target = this.options.volume();
    this.volume ??= target;
    this.volume += Math.max(-VOLUME_STEP, Math.min(VOLUME_STEP, target - this.volume));
    const packet = mixPcm(a, b, progress, this.volume);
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
