export type StartupPhase = 'extractor-wait' | 'extractor-run' | 'source-ready' | 'decoder-ready';
export type AudioReason =
  | 'buffer-start'
  | 'buffer-end'
  | StartupPhase
  | 'decoder-failure'
  | 'encoder-failure'
  | 'stream-stall'
  | 'stream-error'
  | 'recovery'
  | 'recovery-exhausted'
  | 'network-wait'
  | 'crossfade-unavailable'
  | 'quiet-transition'
  | 'voice-disconnected'
  | 'voice-error'
  | 'voice-reconnected'
  | 'voice-join-rescued'
  | 'voice-underrun'
  | 'event-loop-stall'
  | 'save-failed';
/** Timing reasons that may explain audible speed changes in Discord. */
const TIMING_REASONS: ReadonlySet<AudioReason> = new Set(['voice-underrun', 'event-loop-stall']);
/** Log at most one timing line per interval so a stalled host cannot flood the log. */
export const TIMING_LOG_INTERVAL_MS = 10_000;
/** Only fixed reason codes and durations. Never provider stderr, URLs or IDs. */
export class AudioDiagnostics {
  events: {
    at: number;
    reason: AudioReason;
    durationMs: number;
  }[] = [];
  interruptions = 0;
  maxInterruptionMs = 0;
  bufferSince: number | null = null;
  private timingLoggedAt = -Infinity;
  private timingSuppressed = 0;
  log: (line: string) => void = (line) => console.warn(line);
  now: () => number = () => performance.now();
  note(reason: AudioReason, durationMs = 0) {
    const duration = Math.max(0, Math.round(durationMs));
    this.events.push({ at: Date.now(), reason, durationMs: duration });
    this.events = this.events.slice(-50);
    if (TIMING_REASONS.has(reason)) this.logTiming(reason, duration);
  }
  /** Timing incidents are otherwise only visible in a rolling admin window. */
  private logTiming(reason: AudioReason, durationMs: number) {
    const now = this.now();
    if (now - this.timingLoggedAt < TIMING_LOG_INTERVAL_MS) {
      this.timingSuppressed++;
      return;
    }
    this.timingLoggedAt = now;
    const suppressed = this.timingSuppressed;
    this.timingSuppressed = 0;
    this.log('core-audio-timing ' + JSON.stringify({ reason, durationMs, suppressed }));
  }
  buffer(active: boolean) {
    if (active && this.bufferSince === null) {
      this.bufferSince = performance.now();
      this.interruptions++;
      this.note('buffer-start');
    } else if (!active && this.bufferSince !== null) {
      const elapsed = performance.now() - this.bufferSince;
      this.maxInterruptionMs = Math.max(this.maxInterruptionMs, elapsed);
      this.note('buffer-end', elapsed);
      this.bufferSince = null;
    }
  }
  snapshot() {
    return {
      interruptions: this.interruptions,
      maxInterruptionMs: Math.round(
        Math.max(
          this.maxInterruptionMs,
          this.bufferSince === null ? 0 : performance.now() - this.bufferSince,
        ),
      ),
      buffering: this.bufferSince !== null,
      events: [...this.events],
    };
  }
}
