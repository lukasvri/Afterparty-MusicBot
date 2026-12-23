/** How long a screen stays on when nobody touches it. */
export const AWAKE = {
  /** A round and its answer. Every round starts again. */
  round: 10 * 60_000,
  lobby: 5 * 60_000,
  /** A television that shows an empty or paused room. A playing video keeps it on by itself. */
  television: 20 * 60_000,
};

/**
 * Keeps the screen on for at most this long, and returns what lets it rest before that. A browser
 * takes the lock back while the page is hidden, so it is asked for again when the page returns.
 * That never adds time. Without the feature, or when a battery is low, nothing happens.
 */
export function keepAwake(limit: number): () => void {
  const { wakeLock } = navigator;
  if (!wakeLock) return () => {};
  const until = Date.now() + limit;
  let lock: WakeLockSentinel | undefined,
    asking = false,
    missed = false,
    ended = false;
  const visible = () => document.visibilityState === 'visible';
  async function ask() {
    if (ended || !visible() || (lock && !lock.released)) return;
    // Set aside while the browser was suspended, where no timer runs.
    if (Date.now() >= until) return rest();
    if (asking) {
      missed = true;
      return;
    }
    asking = true;
    try {
      const given = await wakeLock.request('screen');
      // The answer can come after the round or TV mode was left.
      if (ended) await given.release();
      else lock = given;
    } catch {
      // Some browsers only agree right after a press.
      if (!ended) document.addEventListener('click', ask, { once: true });
    } finally {
      asking = false;
    }
    if (missed) {
      missed = false;
      void ask();
    }
  }
  function rest() {
    ended = true;
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', ask);
    document.removeEventListener('click', ask);
    lock?.release().catch(() => {});
    lock = undefined;
  }
  const timer = setTimeout(rest, limit);
  document.addEventListener('visibilitychange', ask);
  void ask();
  return rest;
}
