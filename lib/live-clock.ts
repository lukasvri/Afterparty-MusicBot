import { anySignal, timeoutSignal } from "./abort-signals.ts";
/** Monotonic client time keeps wall-clock adjustments out of playback estimates. */
export class LiveClock {
  private readonly origin: number;
  private offset: number | null = null;
  private samples: { trip: number; at: number; offset: number }[] = [];
  private generation = 0;
  private sampling: AbortController | null = null;
  readonly now: () => number;
  constructor(monotonic = () => performance.now(), wallTime = Date.now()) {
    this.origin = wallTime - monotonic();
    this.now = () => this.origin + monotonic();
  }
  record(sent: number, serverTime: number, received = this.now()) {
    const trip = received - sent;
    if (
      !Number.isFinite(sent) ||
      !Number.isFinite(received) ||
      !Number.isFinite(serverTime) ||
      !Number.isFinite(trip) ||
      trip < 0 ||
      trip > 5000
    )
      return null;
    // The fastest reply is the most exact one. Old samples expire, so that the
    // estimate follows a network change and the slow drift between two clocks.
    this.samples = [
      ...this.samples.filter((sample) => received - sample.at < 60000),
      { trip, at: received, offset: serverTime - (sent + trip / 2) },
    ].slice(-8);
    this.offset = this.samples.reduce((best, next) => (next.trip <= best.trip ? next : best)).offset;
    return Math.round(trip);
  }
  reset() {
    this.offset = null;
    this.samples = [];
    this.generation++;
    this.sampling?.abort();
    this.sampling = null;
  }
  age(serverTime: number, maximum = 1500) {
    return this.offset === null || !Number.isFinite(serverTime)
      ? 0
      : Math.max(0, Math.min(maximum, this.now() + this.offset - serverTime));
  }
  async sample(signal: AbortSignal, request: typeof fetch = fetch) {
    if (this.sampling || signal.aborted) return null;
    const sampling = new AbortController();
    this.sampling = sampling;
    const sent = this.now(), generation = this.generation;
    const requestSignal = anySignal([signal, sampling.signal, timeoutSignal(5000)]);
    try {
      const response = await request("/api/realtime/clock", {
        cache: "no-store",
        signal: requestSignal,
      });
      if (!response.ok || requestSignal.aborted) return null;
      const data: unknown = await response.json();
      return requestSignal.aborted || generation !== this.generation || !data || typeof data !== "object" || !("serverTime" in data) || typeof data.serverTime !== "number"
        ? null
        : this.record(sent, data.serverTime);
    } catch {
      return null;
    } finally {
      if (this.sampling === sampling) this.sampling = null;
    }
  }
}
