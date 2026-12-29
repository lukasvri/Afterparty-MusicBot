// One synthetic room and one synthetic concert for the layout tests. No provider media.
import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { chromium, type Page } from 'playwright';
import type { Room, Video } from '../../../lib/types.ts';

export const origin = new URL(process.env.PREVIEW_URL ?? 'http://127.0.0.1:5174').origin;
assert(['127.0.0.1', 'localhost'].includes(new URL(origin).hostname));
export const code = 'TESTROOM',
  guildId = '123456789012345678',
  roomName = 'Friday, after hours';
const song = (id: string, title: string, artist: string, duration: number): Video => ({
  id: id.padEnd(11, '0'),
  entryId: id,
  title,
  artist,
  duration,
  image: `/synthetic-cover-${id}.svg`,
  live: false,
  embeddable: true,
  concert: true,
});
export const songs = [
  song('current', 'Opening the night (Official Video)', 'Synthetic Signals', 543),
  song('first', 'Afterglow', 'Neon Coast', 634),
  song(
    'second',
    'The Late Hours LIVE @ Synthetic Festival 2026 Mainstage (Full Set)',
    'The Late Hours',
    3720,
  ),
  song('third', 'Soft lights', 'Common Ground', 578),
  song('fourth', 'City after dark (Original Mix)', 'Night Bus', 367),
  song('fifth', 'Undertow', 'Glass Harbour & Northern', 224),
  song('sixth', 'Titan (feat. Aurora)', 'Dayfall', 245),
];
/** Bright and colourful, as covers are, so text beside them is judged fairly. */
function cover(seed: string) {
  const hue = [...seed].reduce((sum, letter) => sum + letter.charCodeAt(0) * 7, 0) % 360;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><defs><radialGradient id="a" cx="50%" cy="80%" r="80%"><stop offset="0" stop-color="hsl(${hue},85%,62%)"/><stop offset="1" stop-color="hsl(${(hue + 60) % 360},60%,12%)"/></radialGradient></defs><rect width="320" height="180" fill="url(#a)"/></svg>`;
}

export async function openRoom(
  t: TestContext | null,
  options: {
    width: number;
    height: number;
    path?: string;
    host?: boolean;
    touch?: boolean;
    empty?: boolean;
    /** The live stream never answers, so a concert has no player of its own. */
    broken?: boolean;
    /** The room has a live stream. Opening it is noted between the player's calls. */
    live?: boolean;
    /** Runs in the page before anything else. */
    before?: (page: Page) => Promise<void>;
  },
) {
  const { width, height, host = false, touch = false } = options;
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ['--no-sandbox'],
  });
  t?.after(() => browser.close());
  const context = await browser.newContext({
    viewport: { width, height },
    hasTouch: touch,
    isMobile: touch,
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const errors: string[] = [],
    external: string[] = [],
    writes: Record<string, unknown>[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(
    ({ code, host, broken, live, concert }) => {
      if (window !== window.top) return;
      if (host) localStorage.setItem(`afterparty-host:${code}`, 'b'.repeat(64));
      const calls: string[] = [];
      (window as unknown as { __player: string[] }).__player = calls;
      // A concert's live stream ticks once a second. A room falls back to reading its state.
      const streams: { path: string; emit: (value: unknown) => void }[] = [];
      (window as unknown as { __streams: typeof streams }).__streams = streams;
      class Stream {
        static CLOSED = 2;
        readyState = 0;
        sequence = 0;
        onopen: (() => void) | null = null;
        onmessage: ((event: { data: string }) => void) | null = null;
        onerror: (() => void) | null = null;
        timer: ReturnType<typeof setInterval> | undefined;
        constructor(path: string) {
          const emit = (value: unknown) => this.onmessage?.({ data: JSON.stringify(value) });
          streams.push({ path, emit });
          if (live) calls.push(`stream${new URL(path, location.origin).search}`);
          const tick = () =>
            emit({
              type: 'state',
              state: {
                ...concert,
                sequence: ++this.sequence,
                serverTime: Date.now(),
                lastSeen: Date.now(),
              },
            });
          setTimeout(() => {
            if (this.readyState === 2) return;
            if (live) {
              this.readyState = 1;
              return this.onopen?.();
            }
            if (broken || !path.includes('guildId=')) {
              this.readyState = 2;
              this.onerror?.();
              return;
            }
            this.readyState = 1;
            this.onopen?.();
            tick();
            this.timer = setInterval(tick, 1000);
          }, 0);
        }
        addEventListener() {}
        removeEventListener() {}
        close() {
          this.readyState = 2;
          clearInterval(this.timer);
        }
      }
      Object.defineProperty(window, 'EventSource', { value: Stream });
      class Player {
        base = 0;
        at = performance.now();
        state = 2;
        iframe = document.createElement('iframe');
        events: Record<string, (event: unknown) => void>;
        constructor(
          container: HTMLElement,
          { events }: { events: Record<string, (event: unknown) => void> },
        ) {
          calls.push('construct');
          (window as unknown as { __playing: Player }).__playing = this;
          this.events = events;
          this.iframe.title = 'YouTube video player';
          const nonce = document.querySelector<HTMLScriptElement>('script[nonce]')?.nonce ?? '';
          this.iframe.srcdoc = `<style nonce="${nonce}">html,body{margin:0;height:100%;background:radial-gradient(ellipse at 50% 80%,#7a3df0,#1b1140 55%,#07060d);color:#fffb;font:600 3vw sans-serif}body{display:grid;place-items:center}</style>synthetic player`;
          container.replaceWith(this.iframe);
          setTimeout(() => events.onReady?.({ target: this }), 0);
        }
        getCurrentTime() {
          return this.base + (this.state === 1 ? (performance.now() - this.at) / 1000 : 0);
        }
        set(position: number, state?: number) {
          this.base = position;
          this.at = performance.now();
          if (state === undefined) return;
          this.state = state;
          queueMicrotask(() => this.events.onStateChange?.({ data: state }));
        }
        loadVideoById({ startSeconds = 0 }) {
          calls.push('load');
          this.set(startSeconds, 1);
        }
        cueVideoById({ startSeconds = 0 }) {
          this.set(startSeconds, 5);
        }
        playVideo() {
          this.set(this.getCurrentTime(), 1);
        }
        pauseVideo() {
          this.set(this.getCurrentTime());
          this.state = 2;
          // The answer of a real player comes from another page, after the press is over.
          setTimeout(() => this.events.onStateChange?.({ data: 2 }), 100);
        }
        seekTo(position: number) {
          this.set(position);
        }
        stopVideo() {
          this.set(0, 5);
        }
        getDuration = () => 543;
        getPlayerState = () => this.state;
        getIframe = () => this.iframe;
        getVideoUrl = () => 'https://www.youtube.com/watch?v=current0000';
        getVolume = () => 60;
        isMuted = () => false;
        getPlaybackRate = () => 1;
        getVideoLoadedFraction = () => 1;
        destroy() {
          calls.push('destroy');
        }
        setVolume() {}
        mute() {}
        unMute() {}
        setPlaybackRate() {}
        setSize() {}
      }
      (window as unknown as { YT: unknown }).YT = {
        PlayerState: { ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 },
        Player,
      };
    },
    {
      code,
      host,
      broken: Boolean(options.broken),
      live: Boolean(options.live),
      concert: {
        engine: 'gutta-krutt-core',
        epoch: 'synthetic-epoch',
        guildId,
        guildName: 'Friday crew',
        roomCode: 'DISCORD1',
        ready: true,
        connected: true,
        online: true,
        playing: true,
        buffering: false,
        position: 200,
        volume: 60,
        current: songs[2],
        queue: [],
        queueRevision: 't',
        playbackKey: 'p',
      },
    },
  );
  const openedAt = Date.now();
  const state = {
    current: options.empty ? null : (songs[0] as Video | null),
    queue: options.empty ? [] : songs.slice(1),
    version: 3,
    playing: !options.empty,
    gone: false,
    /** An older Core says nothing about the number needed. */
    skip: { skipVotes: 0 } as Pick<Room, 'skipVotes' | 'skipVotesNeeded'>,
    /** What guests add waits here for the host, when there is such a list. */
    requests: undefined as Video[] | undefined,
    /** Nothing can be added, for this reason. */
    refusal: '',
    reads: 0,
  };
  const snapshot = (): Room => ({
    code,
    version: state.version,
    name: roomName,
    current: state.current,
    queue: state.queue,
    playing: state.playing,
    position: 132 + (Date.now() - openedAt) / 1000,
    serverTime: Date.now(),
    viewers: 4,
    isHost: host,
    isOwner: host,
    isPublic: false,
    playbackKey: 'synthetic-instance',
    ...(options.live && {
      syncSource: 'live' as const,
      syncEpoch: 'synthetic-room',
      syncValidForMs: 5000,
    }),
    voteOrder: true,
    voteCounts: { [songs[2].id]: 2 },
    history: [],
    ...state.skip,
    ...(state.requests && { approvalRequired: true, requests: state.requests }),
    expiresAt: Date.now() + 3600000,
  });
  await page.route('**/*', async (route) => {
    const request = route.request(),
      url = new URL(request.url()),
      path = url.pathname,
      post = request.method() === 'POST';
    if (url.origin !== origin) {
      external.push(url.href);
      return route.abort();
    }
    if (path.startsWith('/synthetic-cover'))
      return route.fulfill({ contentType: 'image/svg+xml', body: cover(path) });
    if (!path.startsWith('/api/')) return route.continue();
    if (path === `/api/rooms/${code}`) {
      state.reads++;
      if (state.gone) return route.fulfill({ status: 404, json: { error: 'The room has ended.' } });
      if (!post) return route.fulfill({ json: snapshot() });
      const body = request.postDataJSON() as Record<string, unknown>;
      writes.push(body);
      if (body.action === 'add') {
        if (state.refusal) return route.fulfill({ status: 503, json: { error: state.refusal } });
        const id = String(body.videoId);
        assert.match(id, /^[\w-]{11}$/);
        const added = songs.find((item) => item.id === id) ?? { ...songs[0]!, id };
        const entry = { ...added, entryId: `added-${state.version}` };
        if (state.requests && !host) state.requests = [...state.requests, entry];
        else state.queue = [...state.queue, entry];
      }
      if (body.action === 'skip-vote') state.skip = { skipVotes: 1, skipVotesNeeded: 2 };
      if (body.action === 'pause') state.playing = false;
      if (body.action === 'play') state.playing = true;
      if (body.action === 'next') {
        state.current = state.queue[0];
        state.queue = state.queue.slice(1);
      }
      state.version++;
      return route.fulfill({ json: { room: snapshot() } });
    }
    if (path === '/api/realtime/clock') return route.fulfill({ json: { serverTime: Date.now() } });
    if (path === '/api/rooms' && post)
      return route.fulfill({ json: { room: snapshot(), token: 'd'.repeat(64) } });
    if (path === '/api/rooms')
      return route.fulfill({
        json: {
          rooms: ['Rooftop after dark', 'Sunday records', 'The kitchen disco'].map(
            (name, index) => ({
              code: `ROOM000${index}`,
              name,
              viewers: index + 1,
              expiresAt: Date.now() + 3600000,
            }),
          ),
        },
      });
    if (path === '/api/search') return route.fulfill({ json: { videos: songs } });
    if (path === '/api/admin/guilds')
      return route.fulfill({ json: { authenticated: false, guilds: [] } });
    if (path === '/api/discord/queue')
      return route.fulfill({
        json: {
          canManage: false,
          state: {
            revision: 'q',
            queue: songs.slice(1, 6),
            voteCounts: {},
            requests: [],
            skipVotes: 0,
          },
        },
      });
    if (path === '/api/discord')
      return route.fulfill({
        json: {
          state: {
            guildId,
            guildName: 'Friday crew',
            ready: true,
            connected: true,
            playing: true,
            position: 200 + (Date.now() - openedAt) / 1000,
            volume: 60,
            current: songs[2],
            queue: [],
            queueRevision: 't',
            lastSeen: Date.now(),
            online: true,
            playbackKey: 'p',
          },
        },
      });
    return route.fulfill({ status: 404, json: { error: 'Unused synthetic endpoint' } });
  });
  await options.before?.(page);
  await page.goto(origin + (options.path ?? `/?room=${code}`));
  return { browser, context, page, errors, external, writes, state };
}

/** The player's box, and what covers it. Every point asked must show the player itself. */
export async function playerBox(page: Page) {
  return page.evaluate(() => {
    const frame = document.querySelector('.audio-stage iframe');
    if (!frame) return null;
    const { left, top, right, bottom, width, height } = frame.getBoundingClientRect();
    const covered = [
      [0.5, 0.5],
      [0.05, 0.08],
      [0.95, 0.08],
      [0.05, 0.92],
      [0.95, 0.92],
    ].filter(
      ([x, y]) => document.elementFromPoint(left + width * x, top + height * y) !== frame,
    ).length;
    return { left, top, right, bottom, width, height, covered };
  });
}

/** YouTube asks for at least 200 by 200, in view and with nothing over it. */
export async function assertPlayerShown(page: Page, when: string) {
  const box = await playerBox(page);
  const view = page.viewportSize();
  assert(box && view, `${when}: the player exists`);
  assert(
    box.width >= 200 && box.height >= 199.5,
    `${when}: ${Math.round(box.width)}x${Math.round(box.height)}`,
  );
  assert(
    box.left >= -0.5 &&
      box.top >= -0.5 &&
      box.right <= view.width + 0.5 &&
      box.bottom <= view.height + 0.5,
    `${when}: inside the screen, ${JSON.stringify(box)}`,
  );
  assert.equal(box.covered, 0, `${when}: nothing covers the player`);
  return box;
}

export const playerCalls = (page: Page) =>
  page.evaluate(() => (window as unknown as { __player: string[] }).__player);

export const videoReady = (page: Page) =>
  page.waitForFunction(() =>
    (window as unknown as { __player: string[] }).__player.includes('load'),
  );

/** On a phone the room's name, buttons and settings wait on a tab beside the music. */
export async function openRoomTab(page: Page) {
  await page
    .getByRole('navigation', { name: 'Music workspace', exact: true })
    .getByRole('button', { name: 'Room', exact: true })
    .click();
}
