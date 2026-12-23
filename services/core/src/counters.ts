/** Room for every part of Core, and a stop for a caller that makes up names. */
const MAX_NAMES = 64;
export const COUNTER_LOG_INTERVAL_MS = 24 * 3600_000;
/**
 * How often rare things have happened since this process started, for all servers together.
 * A name is a fixed code such as 'voice-join-timeout'. Never an ID, a title or an address.
 */
export class Counters {
  private counts = new Map<string, number>();
  private now: () => number;
  private loggedAt: number;
  log: (line: string) => void = (line) => console.log(line);
  constructor(now = () => performance.now()) {
    this.now = now;
    this.loggedAt = now();
  }
  add(name: string, by = 1) {
    if (!/^[a-z]+(?:-[a-z]+){0,5}$/.test(name) || name.length > 40) return;
    if (!this.counts.has(name) && this.counts.size >= MAX_NAMES) return;
    this.counts.set(name, (this.counts.get(name) ?? 0) + by);
    if (this.now() - this.loggedAt < COUNTER_LOG_INTERVAL_MS) return;
    this.loggedAt = this.now();
    this.log('core-counters ' + JSON.stringify(this.snapshot()));
  }
  snapshot(): Record<string, number> {
    return Object.fromEntries([...this.counts].sort(([a], [b]) => (a < b ? -1 : 1)));
  }
}
export const counters = new Counters();
