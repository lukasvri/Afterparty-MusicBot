import { anySignal, timeoutSignal } from '../../../../../lib/abort-signals.ts';
import { headers as browserHeaders } from '../../../../../lib/browser-api.ts';
import type { VoiceQuizState } from '../../../../../services/core/src/quiz-view.ts';

export type VoiceGameView = {
  /** Null until the first answer. False when nobody is signed in with Discord. */
  signedIn: boolean | null;
  state: VoiceQuizState | null;
  busy: boolean;
  /** The connection is gone. The last state may be old. */
  offline: boolean;
  error: string;
};
/** Core holds a read for ten seconds when nothing happens. */
const TIMEOUT_MS = 20000;
/** A page where nothing happens for this long asks less often. */
const QUIET_MS = 600000;
const REST_MS = 30000;

/** Guess the Song in a Discord voice channel: waits for changes and sends one action at a time. */
export function createVoiceGame(
  options: {
    fetch?: typeof fetch;
    now?: () => number;
    visible?: () => boolean;
    wait?: (ms: number, signal: AbortSignal) => Promise<void>;
  } = {},
) {
  const request = options.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args)),
    now = options.now ?? (() => performance.now()),
    visible = options.visible ?? (() => document.visibilityState !== 'hidden'),
    wait =
      options.wait ??
      ((ms: number, signal: AbortSignal) =>
        new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer);
            signal.removeEventListener('abort', done);
            resolve();
          };
          const timer = setTimeout(done, ms);
          signal.addEventListener('abort', done, { once: true });
        }));
  let view: VoiceGameView = {
    signedIn: null,
    state: null,
    busy: false,
    offline: false,
    error: '',
  };
  let loop: AbortController | null = null,
    alive = true,
    received = 0,
    active = now();
  const listeners = new Set<(view: VoiceGameView) => void>();
  const publish = (changes: Partial<VoiceGameView>) => {
    if (!alive) return;
    view = { ...view, ...changes };
    for (const listener of listeners) listener(view);
  };
  const send = async (fields: Record<string, unknown>, signal: AbortSignal) => {
    const response = await request('/api/quiz', {
      method: 'POST',
      headers: browserHeaders(),
      cache: 'no-store',
      signal: anySignal([signal, timeoutSignal(TIMEOUT_MS)]),
      body: JSON.stringify(fields),
    });
    const data = (await response.json().catch(() => ({}))) as Partial<VoiceQuizState> & {
      error?: string;
    };
    if (!response.ok)
      throw Object.assign(new Error(data.error ?? 'The game is not answering. Trying again.'), {
        refused: response.status < 500,
        busy: response.status === 429,
      });
    return data;
  };
  const accept = (data: Partial<VoiceQuizState>) => {
    if (data.signedIn !== true || typeof data.version !== 'string') {
      publish({ signedIn: false, state: null, offline: false });
      return false;
    }
    const state = data as VoiceQuizState;
    // An action can answer before a read that was sent earlier.
    if (view.state && state.serverTime < view.state.serverTime) return true;
    received = now();
    const old = view.state,
      moved =
        old?.game?.id !== state.game?.id ||
        old?.game?.round !== state.game?.round ||
        old?.game?.phase !== state.game?.phase;
    if (old?.version !== state.version) active = received;
    // What was wrong in the last round is not news in this one.
    publish({ signedIn: true, state, offline: false, ...(moved ? { error: '' } : {}) });
    return true;
  };
  const run = async () => {
    if (loop || !alive || !visible()) return;
    const mine = new AbortController();
    loop = mine;
    let failures = 0;
    while (!mine.signal.aborted) {
      const asked = now(),
        known = view.state?.version;
      try {
        const data = await send(
          { action: 'read', ...(view.state && !failures ? { version: view.state.version } : {}) },
          mine.signal,
        );
        if (mine.signal.aborted) return;
        failures = 0;
        // Signing in loads the page again, so there is nothing to wait for.
        if (!accept(data)) break;
        // A busy bot answers at once instead of holding the request.
        if (view.state?.version === known && now() - asked < 1000) await wait(1000, mine.signal);
        // A forgotten page must not ask all night.
        else if (now() - active > QUIET_MS) await wait(REST_MS, mine.signal);
      } catch {
        if (mine.signal.aborted) return;
        publish({ offline: true });
        await wait(Math.min(15000, 1000 * 2 ** failures++), mine.signal);
      }
    }
    if (loop === mine) loop = null;
  };
  const pause = () => {
    loop?.abort();
    loop = null;
  };
  const lifetime = new AbortController();
  return {
    subscribe(listener: (view: VoiceGameView) => void) {
      listeners.add(listener);
      listener(view);
      return () => void listeners.delete(listener);
    },
    start: () => void run(),
    /** The page was hidden or shown. A hidden page asks for nothing. */
    visibility() {
      if (visible()) {
        active = now();
        void run();
      } else pause();
    },
    /** Somebody is using the page after a long quiet time. */
    awake() {
      const rested = now() - active > QUIET_MS;
      active = now();
      if (!rested || view.signedIn !== true) return;
      pause();
      void run();
    },
    async signOut() {
      if (view.busy) return;
      publish({ busy: true, error: '' });
      try {
        const response = await request('/api/admin/session', {
          method: 'DELETE',
          headers: browserHeaders(),
          signal: anySignal([lifetime.signal, timeoutSignal(TIMEOUT_MS)]),
        });
        if (!response.ok) throw new Error('Sign-out failed.');
        pause();
        publish({ signedIn: false, state: null, offline: false });
      } catch {
        publish({ error: 'You could not be signed out. Try again.' });
      } finally {
        publish({ busy: false });
      }
    },
    async act(action: 'start' | 'answer' | 'stop', fields: Record<string, unknown>) {
      if (view.busy || !alive) return false;
      publish({ busy: true, error: '' });
      try {
        accept(await send({ action, ...fields }, lifetime.signal));
        return true;
      } catch (error) {
        const { refused, busy, message } = error as Error & { refused?: boolean; busy?: boolean };
        publish({
          error: busy
            ? 'That was too fast. Wait a moment and try again.'
            : refused
              ? message
              : 'The bot did not answer. Try again.',
        });
        return false;
      } finally {
        publish({ busy: false });
      }
    },
    /** The bot's clock, so that the countdown is right on a device with a wrong one. */
    clock: () => (view.state ? view.state.serverTime + Math.max(0, now() - received) : 0),
    destroy() {
      alive = false;
      pause();
      lifetime.abort();
      listeners.clear();
    },
  };
}
