// Isolated synthetic public-concert UI. No live Core, Discord account or provider requests.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { readFile } from 'node:fs/promises';

const origin = new URL(process.env.PREVIEW_URL ?? 'http://127.0.0.1:5174').origin;
assert(['127.0.0.1', 'localhost'].includes(new URL(origin).hostname));
const guildId = '123456789012345678';
const track = (id: string, title: string, concert = true) => ({
  id,
  entryId: id,
  title,
  artist: 'Synthetic artist',
  duration: 180,
  image: '',
  live: false,
  embeddable: true,
  concert,
});

for (const [width, height] of [
  [3840, 2160],
  [2560, 1440],
  [1920, 1080],
  [1440, 1000],
  [390, 1000],
]) {
  test(`public concert keeps transport and votes scoped at ${width}px`, async () => {
    const browser = await chromium.launch({
      headless: true,
      executablePath: process.env.CHROMIUM_PATH,
      args: ['--no-sandbox'],
    });
    try {
      const page = await browser.newPage({
        viewport: { width, height },
        reducedMotion: 'reduce',
      });
      const errors: string[] = [],
        external: string[] = [],
        writes: Record<string, unknown>[] = [];
      let playing = false;
      page.on('pageerror', (error) => errors.push(error.message));
      await page.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== origin) {
          external.push(url.href);
          await route.abort();
          return;
        }
        if (!url.pathname.startsWith('/api/')) {
          await route.continue();
          return;
        }
        if (url.pathname === '/api/admin/guilds') {
          await route.fulfill({ json: { authenticated: false, guilds: [] } });
          return;
        }
        if (route.request().method() === 'POST') {
          const write = route.request().postDataJSON();
          writes.push(write);
          assert.equal(write.guildId, guildId);
          if (url.pathname === '/api/discord') {
            assert.equal(write.playbackKey, 'synthetic-playback');
            assert.equal(write.queueRevision, 'synthetic-transport');
            playing = write.action === 'resume';
            await route.fulfill({ json: { id: 'public:' + write.commandId, status: 'done' } });
            return;
          }
          assert.equal(write.revision, 'synthetic-queue');
        }
        if (url.pathname === '/api/discord/queue') {
          await route.fulfill({
            json: {
              canManage: false,
              state: {
                revision: 'synthetic-queue',
                queue: [
                  track(
                    'queued00001',
                    'An especially long shared concert title that must remain usable on a phone',
                  ),
                  track('private0001', 'Private track must never appear', false),
                ],
                voteCounts: {},
                requests: [],
                skipVotes: 0,
              },
            },
          });
          return;
        }
        if (url.pathname === '/api/discord') {
          await route.fulfill({
            json: {
              state: {
                guildId,
                guildName: 'Synthetic stage',
                ready: true,
                connected: true,
                playing,
                position: 20,
                volume: 60,
                current: track('current0001', 'Together after midnight'),
                queue: [],
                queueRevision: 'synthetic-transport',
                lastSeen: Date.now(),
                online: true,
                playbackKey: 'synthetic-playback',
              },
            },
          });
          return;
        }
        await route.fulfill({ status: 404, json: { error: 'Unexpected synthetic endpoint' } });
      });
      await page.goto(`${origin}/v3/discord?guildId=${guildId}`);
      await page.getByRole('heading', { name: 'Together after midnight' }).waitFor();
      assert.equal(
        await page.getByRole('link', { name: 'DJ tools', exact: true }).getAttribute('href'),
        `/admin?guildId=${guildId}`,
      );
      assert.equal(await page.getByText('Private track must never appear').count(), 0);
      assert.equal(await page.getByRole('button', { name: /^Remove / }).count(), 0);
      assert.equal(await page.getByRole('slider', { name: 'Shared concert position' }).count(), 0);
      assert.equal(await page.getByRole('button', { name: 'Resume', exact: true }).count(), 0);
      assert.equal(await page.getByRole('button', { name: 'Pause', exact: true }).count(), 0);
      await page.getByText('Discord playback controls', { exact: true }).click();
      await page.getByRole('button', { name: 'Resume Discord concert', exact: true }).click();
      await page.getByRole('button', { name: 'Pause Discord concert', exact: true }).click();
      await page.getByRole('button', { name: 'Resume Discord concert', exact: true }).waitFor();
      await page.screenshot({
        path: `/tmp/afterparty-concert-recovery-${width}.png`,
        fullPage: true,
      });
      await page.getByRole('button', { name: 'Next track', exact: true }).click();
      await page.getByRole('button', { name: /^Vote for An especially/ }).click();
      await page
        .getByRole('button', { name: /^Vote for An especially/ })
        .waitFor({ state: 'visible' });
      await page.waitForFunction(
        () =>
          !(document.querySelector('button[aria-label^="Vote for"]') as HTMLButtonElement)
            ?.disabled,
      );
      assert.equal(writes.filter((write) => write.action === 'resume').length, 1);
      assert.equal(writes.filter((write) => write.action === 'pause').length, 1);
      assert.equal(writes.filter((write) => write.action === 'skip').length, 1);
      assert.equal(writes.filter((write) => write.action === 'vote').length, 1);
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        true,
      );
      const commandsBeforeTV = writes.length;
      const invite = page.getByRole('button', { name: 'Invite friends', exact: true });
      await invite.click();
      await page.getByAltText('QR code to join this listening room').waitFor();
      await page.evaluate(() =>
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true,
          value: { writeText: () => Promise.reject(new Error('Synthetic clipboard failure')) },
        }),
      );
      await page.getByRole('button', { name: 'Copy link', exact: true }).click();
      assert.equal(
        await page.getByRole('textbox', { name: 'Public room invitation link' }).inputValue(),
        `${origin}/discord?guildId=${guildId}`,
      );
      await invite.click();
      await page.getByAltText('QR code to join this listening room').waitFor({ state: 'hidden' });
      assert.equal(
        writes.length,
        commandsBeforeTV,
        'toolbar invitations cannot issue concert commands',
      );
      await page.getByRole('button', { name: 'TV mode', exact: true }).click();
      await page.waitForFunction(() => document.fullscreenElement === document.documentElement);
      await page.getByAltText('QR code to join this listening room').waitFor();
      // A link nobody can type from the sofa is not on a TV. The code is.
      assert.equal(
        await page.getByRole('textbox', { name: 'Public room invitation link' }).count(),
        0,
      );
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.screenshot({
        path: `/tmp/afterparty-native-concert-tv-${width}.png`,
        fullPage: true,
      });
      if (width >= 1920) {
        const stage = await page.locator('.concert-share').boundingBox();
        const content = await page.locator('.concert-content').boundingBox();
        assert(stage && stage.width >= width * 0.13, 'Concert invitation grows with the viewport');
        assert(
          content && content.width >= width * 0.9,
          'TV concert uses the available screen width',
        );
        assert(
          await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 1),
          'Concert TV controls and invitation fit the screen',
        );
      }
      await page.screenshot({
        path: `/tmp/afterparty-native-concert-tv-${width}.png`,
        fullPage: true,
      });
      // This concert has no video in the browser, so there is nothing to show alone.
      assert.equal(await page.getByRole('button', { name: 'Video only' }).count(), 0);
      await page.getByRole('button', { name: 'Exit TV mode', exact: true }).click();
      await page.waitForFunction(() => !document.fullscreenElement);
      assert.equal(writes.length, commandsBeforeTV, 'TV invitations cannot issue concert commands');
      assert.deepEqual(errors, []);
      assert.deepEqual(external, []);
    } finally {
      await browser.close();
    }
  });
}

test('a manager can read every queued title beside its buttons, and the status tells the truth', async () => {
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_PATH,
    args: ['--no-sandbox'],
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    let playing = true,
      current: ReturnType<typeof track> | null = track('current0001', 'Together after midnight');
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith('/api/')) return route.continue();
      if (url.pathname === '/api/discord/queue')
        return route.fulfill({
          json: {
            canManage: true,
            state: {
              revision: 'synthetic-queue',
              queue: [
                track('queued00001', 'A long shared concert title that must remain readable'),
              ],
              voteCounts: { queued00001: 12 },
              requests: [],
              skipVotes: 0,
            },
          },
        });
      if (url.pathname === '/api/discord')
        return route.fulfill({
          json: {
            state: {
              guildId,
              guildName: 'Synthetic stage',
              ready: true,
              connected: true,
              playing,
              position: 20,
              volume: 60,
              current,
              queue: [],
              queueRevision: 'synthetic-transport',
              lastSeen: Date.now(),
              online: true,
              playbackKey: current ? 'synthetic-playback' : null,
            },
          },
        });
      return route.fulfill({ json: { authenticated: false, guilds: [] } });
    });
    const url = `${origin}/discord?guildId=${guildId}`;
    await page.goto(url);
    await page.getByText('Live in Discord', { exact: true }).waitFor();
    const row = page.locator('.concert-queue ol li');
    await row.getByRole('button', { name: /^Remove / }).waitFor();
    for (const width of [1440, 1280, 1000, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      const layout = await row.evaluate((item) => ({
        title: item.querySelector('.track-info')!.getBoundingClientRect().width,
        inside: item.scrollWidth <= item.clientWidth,
      }));
      assert(
        layout.title >= (width === 320 ? 120 : 150) && layout.inside,
        JSON.stringify({ width, ...layout }),
      );
    }
    playing = false;
    await page.goto(url);
    await page.getByText('Paused in Discord', { exact: true }).waitFor();
    // Private Discord music keeps the bot connected without a shared concert.
    current = null;
    await page.goto(url);
    await page.getByText('Ready in Discord', { exact: true }).waitFor();
    assert.equal(await page.getByText('Live in Discord', { exact: true }).count(), 0);
  } finally {
    await browser.close();
  }
});

for (const width of [1440, 390])
  test(`an opened concert puts the video before the server choice at ${width}px`, async () => {
    const browser = await chromium.launch({
      headless: true,
      executablePath: process.env.CHROMIUM_PATH,
      args: ['--no-sandbox'],
    });
    try {
      const page = await browser.newPage({ viewport: { width, height: 844 } });
      const other = '987654321098765432';
      let down = false;
      await page.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== origin) return route.abort();
        if (!url.pathname.startsWith('/api/')) return route.continue();
        const id = url.searchParams.get('guildId') ?? guildId;
        if (down && url.pathname.startsWith('/api/discord'))
          return route.fulfill({ status: 503, json: { error: 'Synthetic outage.' } });
        if (url.pathname === '/api/discord/queue')
          return route.fulfill({
            json: {
              canManage: false,
              state: { revision: 'q', queue: [], voteCounts: {}, requests: [], skipVotes: 0 },
            },
          });
        if (url.pathname === '/api/discord')
          return route.fulfill({
            json: {
              state: {
                guildId: id,
                guildName: id === other ? 'Second stage' : 'First stage',
                ready: true,
                connected: true,
                playing: true,
                position: 20,
                volume: 60,
                current: track('current0001', 'Together after midnight'),
                queue: [],
                queueRevision: 'q',
                lastSeen: Date.now(),
                online: true,
                playbackKey: 'k',
              },
            },
          });
        return route.fulfill({ json: { authenticated: false, guilds: [] } });
      });
      const url = `${origin}/discord?guildId=${guildId}`;
      // The first HTML already leaves the form out, so nothing jumps.
      assert.doesNotMatch(await (await page.request.get(url)).text(), /id="concert-server"/);
      await page.goto(url);
      await page.getByRole('heading', { name: 'First stage' }).waitFor();
      const field = page.getByLabel(/^Discord server ID/);
      assert.equal(await field.count(), 0);
      assert((await page.locator('.concert-art').boundingBox())!.y < 340);
      const change = page.getByRole('button', { name: 'Change server', exact: true });
      await change.click();
      await page.waitForFunction(() => document.activeElement?.id === 'concert-server');
      await field.fill('12');
      await field.evaluate((input: HTMLInputElement) => (input.form!.noValidate = true));
      await page.getByRole('button', { name: 'Open concert', exact: true }).click();
      await page.getByRole('alert').waitFor();
      assert(await field.isVisible(), 'a wrong ID can be corrected');
      await field.fill(other);
      await field.press('Enter');
      await page.getByRole('heading', { name: 'Second stage' }).waitFor();
      await field.waitFor({ state: 'detached' });
      await page.waitForFunction(
        () => document.activeElement?.textContent?.trim() === 'Change server',
      );
      assert.equal(new URL(page.url()).searchParams.get('guildId'), other);
      // An empty queue leads to the music on this page.
      await page.getByRole('button', { name: /^Find a song/ }).click();
      await page.waitForFunction(() => document.activeElement?.id === 'concert-search');
      await page.getByRole('button', { name: 'Queue 0', exact: true }).click();
      await page.getByRole('button', { name: /^Browse festival sets/ }).click();
      await page.getByRole('region', { name: 'Festival concerts', exact: true }).waitFor();
      // The link fails at first: the form helps, and never vanishes under the keyboard.
      down = true;
      await page.goto(url);
      await page.getByRole('alert').waitFor();
      await field.fill(other);
      await field.press('Enter');
      await page.getByRole('alert').waitFor();
      await page.waitForFunction(() => document.activeElement?.id === 'concert-server');
      await field.fill('9876');
      down = false;
      await page.getByRole('heading', { name: 'Second stage' }).waitFor({ timeout: 15000 });
      assert.equal(await field.inputValue(), '9876', 'the text being typed is kept');
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'concert-server');
      await change.click();
      await field.waitFor({ state: 'detached' });
      // Without a chosen server the form comes first, as before.
      await page.goto(`${origin}/discord`);
      await page.getByRole('heading', { name: 'First stage' }).waitFor();
      assert(await field.isVisible());
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    } finally {
      await browser.close();
    }
  });

for (const width of [1440, 390])
  test(`concert search and lazy library additions without duplicate transport at ${width}px`, async () => {
    const manifest = JSON.parse(
      await readFile(
        new URL('../.svelte-kit/output/client/.vite/manifest.json', import.meta.url),
        'utf8',
      ),
    ) as Record<string, { file: string; src?: string }>;
    const library = Object.values(manifest).find(
      (entry) => entry.src === 'src/lib/library/MusicLibrary.svelte',
    );
    assert(library);
    const browser = await chromium.launch({
      headless: true,
      executablePath: process.env.CHROMIUM_PATH,
      args: ['--no-sandbox'],
    });
    try {
      const page = await browser.newPage({
        viewport: { width, height: 1000 },
        reducedMotion: 'reduce',
      });
      const errors: string[] = [],
        scripts: string[] = [],
        writes: Array<{ path: string; body: Record<string, unknown> }> = [];
      const favorite = track('favorite001', 'Saved concert favorite');
      const found = {
        ...track('append00001', 'Website search result'),
        image: '/afterparty-mark.svg',
      };
      const queued: ReturnType<typeof track>[] = [];
      let revision = 0,
        position = 20;
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('request', (request) => {
        if (request.resourceType() === 'script') scripts.push(new URL(request.url()).pathname);
      });
      await page.addInitScript(
        (favorite) =>
          localStorage.setItem(
            'afterparty-library-v1',
            JSON.stringify({ version: 1, evenings: [], favorites: [favorite] }),
          ),
        favorite,
      );
      await page.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== origin) return route.abort();
        if (!url.pathname.startsWith('/api/')) return route.continue();
        if (url.pathname === '/api/admin/guilds')
          return route.fulfill({
            json: {
              authenticated: true,
              guilds: [{ id: guildId, name: 'Synthetic stage', installed: true }],
            },
          });
        if (url.pathname === '/api/search') {
          assert.equal(url.searchParams.get('q'), 'festival');
          return route.fulfill({ json: { videos: [found] } });
        }
        if (route.request().method() === 'POST') {
          const input = route.request().postDataJSON();
          writes.push({ path: url.pathname, body: input });
          assert.equal(input.guildId, guildId);
          if (url.pathname === '/api/discord') {
            assert.equal(input.action, 'enqueue');
            assert.equal(input.queueRevision, `transport-${revision}`);
            queued.push(input.videoId === favorite.id ? favorite : found);
            revision++;
            return route.fulfill({ json: { id: `public:${input.commandId}`, status: 'done' } });
          }
          assert.equal(url.pathname, '/api/admin/control');
          assert.equal(input.operation, 'command');
          assert.deepEqual(input.command, {
            action: 'seek',
            seconds: 42,
            queueRevision: `transport-${revision}`,
            playbackKey: 'synthetic-playback',
          });
          position = 42;
          return route.fulfill({ json: { id: input.commandId, status: 'done' } });
        }
        if (url.pathname === '/api/discord/queue')
          return route.fulfill({
            json: {
              canManage: true,
              state: { revision: `queue-${revision}`, queue: queued, requests: [], voteCounts: {} },
            },
          });
        if (url.pathname === '/api/discord')
          return route.fulfill({
            json: {
              state: {
                guildId,
                guildName: 'Synthetic stage',
                ready: true,
                connected: true,
                playing: false,
                position,
                volume: 60,
                current: track('current0001', 'Current public concert'),
                queue: queued,
                queueRevision: `transport-${revision}`,
                lastSeen: Date.now(),
                online: true,
                playbackKey: 'synthetic-playback',
              },
            },
          });
        return route.fulfill({ status: 404, json: { error: 'Unused synthetic endpoint' } });
      });
      await page.goto(`${origin}/discord?guildId=${guildId}`);
      await page.getByRole('heading', { name: 'Current public concert', exact: true }).waitFor();
      assert.equal(
        scripts.includes(`/${library.file}`),
        false,
        'library remains lazy on concert startup',
      );
      await page.getByRole('button', { name: 'Search', exact: true }).click();
      await page.getByRole('textbox', { name: 'Search songs or artists' }).fill('festival');
      await page.getByRole('button', { name: 'Search music', exact: true }).click();
      await page.waitForFunction(() => {
        const image = document.querySelector<HTMLImageElement>(
          '.concert-search .track-thumbnail img',
        );
        return image?.complete && image.naturalWidth > 0;
      });

      await page
        .getByRole('button', { name: 'Add Website search result to queue', exact: true })
        .click();
      await page.waitForFunction(
        () => document.querySelectorAll('.concert-queue .queue-list li').length === 1,
      );
      await page.getByRole('button', { name: 'Library & playlists', exact: true }).click();
      await page.getByRole('heading', { name: 'Your collection', exact: true }).waitFor();
      assert(scripts.includes(`/${library.file}`));
      await page.getByLabel('Name this evening', { exact: true }).fill('Concert plans');
      await page.getByRole('button', { name: 'Search', exact: true }).click();
      assert.equal(
        await page.getByRole('region', { name: 'Your music library', exact: true }).count(),
        0,
      );
      await page.getByRole('button', { name: 'Library & playlists', exact: true }).click();
      assert.equal(
        await page.getByLabel('Name this evening', { exact: true }).inputValue(),
        'Concert plans',
      );
      await page
        .getByRole('button', { name: 'Add Saved concert favorite to queue', exact: true })
        .click();
      await page.waitForFunction(
        () => document.querySelectorAll('.concert-queue .queue-list li').length === 2,
      );
      assert.equal(await page.getByRole('slider', { name: 'Shared concert position' }).count(), 0);
      assert.deepEqual(
        writes.map((write) => write.path),
        ['/api/discord', '/api/discord'],
      );
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        true,
      );
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });

for (const canManage of [false, true])
  test(`concert audio follows fresh Core SSE and native ${canManage ? 'manager' : 'listener'} controls retain scoped authority`, async () => {
    const browser = await chromium.launch({
      headless: true,
      executablePath: process.env.CHROMIUM_PATH,
      args: ['--no-sandbox'],
    });
    try {
      const page = await browser.newPage({
        viewport: { width: 390, height: 1000 },
        reducedMotion: 'reduce',
      });
      const errors: string[] = [],
        writes: Record<string, unknown>[] = [],
        external: string[] = [];
      let allowCommands = false;
      let delayedSeekRead: Promise<void> | null = null;
      let delayedSeekResponse: Promise<void> | null = null;
      let holdAfterSeek = false;
      page.on('pageerror', (error) => errors.push(error.message));
      await page.addInitScript(() => {
        if (window !== window.top) return;
        type Calls = Array<{ action: string; position?: number }>;
        const scope = window as unknown as {
          __calls: Calls;
          __emit?: (state: unknown) => void;
          __disconnect?: () => void;
          __streamPath?: string;
          __closedStreams: number;
          __playerError?: () => void;
          __failPlayerSetup?: boolean;
        };
        scope.__calls = [];
        scope.__closedStreams = 0;
        Object.defineProperty(window, 'EventSource', {
          value: class {
            static CLOSED = 2;
            readyState = 1;
            onopen: (() => void) | null = null;
            onmessage: ((event: { data: string }) => void) | null = null;
            onerror: (() => void) | null = null;
            constructor(path: string) {
              scope.__streamPath = path;
              scope.__emit = (state) =>
                this.onmessage?.({ data: JSON.stringify({ type: 'state', state }) });
              scope.__disconnect = () => this.onerror?.();
              setTimeout(() => this.onopen?.(), 0);
            }
            close() {
              this.readyState = 2;
              scope.__closedStreams++;
            }
          },
        });
        Object.defineProperty(window, 'YT', {
          value: {
            Player: class {
              position = 0;
              state = 2;
              iframe: HTMLIFrameElement;
              receive: (event: MessageEvent) => void;
              constructor(
                container: HTMLElement,
                options: {
                  events: {
                    onReady: () => void;
                    onStateChange?: (event: { data: number }) => void;
                    onError?: (event: { data: number }) => void;
                  };
                },
              ) {
                if (scope.__failPlayerSetup) throw new Error('Synthetic player setup failure');
                scope.__playerError = () => options.events.onError?.({ data: 150 });
                this.iframe = document.createElement('iframe');
                this.iframe.title = 'Synthetic YouTube player';
                this.iframe.sandbox.add('allow-scripts');
                this.receive = (event) => {
                  if (
                    event.source !== this.iframe.contentWindow ||
                    event.data?.type !== 'native-concert'
                  )
                    return;
                  if (event.data.action === 'seek') this.position = event.data.position ?? 60;
                  else {
                    this.state = event.data.action === 'play' ? 1 : 2;
                    options.events.onStateChange?.({ data: this.state });
                  }
                };
                window.addEventListener('message', this.receive);
                const fixtureNonce =
                  document.querySelector<HTMLScriptElement>('script[nonce]')?.nonce ?? '';
                this.iframe.srcdoc = `<button data-action="play">Play video</button><button data-action="pause">Pause video</button><button data-action="seek">Seek video</button><script nonce="${fixtureNonce}">document.querySelectorAll('button').forEach(button=>button.addEventListener('click',()=>parent.postMessage({type:'native-concert',action:button.dataset.action,position:Number(button.dataset.position??60)},'*')));</script>`;
                container.replaceWith(this.iframe);
                scope.__calls.push({ action: 'construct' });
                setTimeout(() => options.events.onReady(), 0);
              }
              loadVideoById(value: { startSeconds: number }) {
                this.position = value.startSeconds;
                this.state = 1;
                scope.__calls.push({ action: 'load', position: this.position });
              }
              cueVideoById(value: { startSeconds: number }) {
                this.position = value.startSeconds;
                this.state = 2;
                scope.__calls.push({ action: 'cue', position: this.position });
              }
              playVideo() {
                this.state = 1;
                scope.__calls.push({ action: 'play' });
              }
              pauseVideo() {
                this.state = 2;
                scope.__calls.push({ action: 'pause' });
              }
              seekTo(position: number) {
                this.position = position;
                scope.__calls.push({ action: 'seek', position });
              }
              getCurrentTime() {
                return this.position;
              }
              getIframe() {
                return this.iframe;
              }
              getVideoUrl() {
                return 'https://www.youtube.com/watch?v=concert0001';
              }
              getPlayerState() {
                return this.state;
              }
              level = 100;
              muted = false;
              setVolume(level: number) {
                this.level = level;
              }
              mute() {
                this.muted = true;
              }
              unMute() {
                this.muted = false;
              }
              getVolume() {
                return this.level;
              }
              isMuted() {
                return this.muted;
              }
              destroy() {
                window.removeEventListener('message', this.receive);
                this.iframe.remove();
                scope.__calls.push({ action: 'destroy' });
              }
            },
          },
        });
      });
      const snapshot = {
        guildId,
        guildName: 'Synthetic stage',
        roomCode: 'DISCORD1',
        ready: true,
        connected: true,
        playing: false,
        position: 20,
        volume: 50,
        current: track('concert0001', 'Synchronized concert'),
        queue: [],
        queueRevision: 'queue-1',
        lastSeen: Date.now(),
        online: true,
        playbackKey: 'playback-1',
      };
      await page.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== origin) {
          external.push(url.href);
          await route.abort();
          return;
        }
        if (!url.pathname.startsWith('/api/')) {
          await route.continue();
          return;
        }
        if (route.request().method() === 'POST') {
          const input = route.request().postDataJSON();
          writes.push(input);
          assert(allowCommands, 'clock recovery never sends commands');
          if (url.pathname === '/api/admin/control') {
            assert(canManage);
            assert.equal(input.guildId, guildId);
            assert.equal(input.command.action, 'seek');
            assert.equal(input.command.playbackKey, snapshot.playbackKey);
            assert.equal(input.command.queueRevision, snapshot.queueRevision);
            snapshot.position = input.command.seconds;
            if (delayedSeekResponse) {
              const held = delayedSeekResponse;
              delayedSeekResponse = null;
              await page.evaluate(() =>
                (window as unknown as { __calls: { action: string }[] }).__calls.push({
                  action: 'held-seek-response',
                }),
              );
              await held;
            }
            if (delayedSeekRead) holdAfterSeek = true;
            return route.fulfill({ json: { id: input.commandId, status: 'done' } });
          }
          assert.equal(url.pathname, '/api/discord');
          assert.equal(input.guildId, guildId);
          assert.equal(input.playbackKey, snapshot.playbackKey);
          assert.equal(input.queueRevision, snapshot.queueRevision);
          assert(['resume', 'pause'].includes(input.action));
          snapshot.playing = input.action === 'resume';
          await route.fulfill({ json: { id: `public:${input.commandId}`, status: 'done' } });
          return;
        }
        if (url.pathname === '/api/realtime/clock') {
          await route.fulfill({ json: { serverTime: Date.now() } });
          return;
        }
        if (url.pathname === '/api/discord/queue') {
          if (holdAfterSeek && delayedSeekRead) {
            holdAfterSeek = false;
            const held = delayedSeekRead;
            delayedSeekRead = null;
            await page.evaluate(() =>
              (window as unknown as { __calls: { action: string }[] }).__calls.push({
                action: 'held-seek-read',
              }),
            );
            await held;
          }
          await route.fulfill({
            json: { canManage, state: { revision: 'queue-1', queue: [] } },
          });
          return;
        }
        if (url.pathname === '/api/discord') {
          await route.fulfill({ json: { state: snapshot } });
          return;
        }
        if (url.pathname === '/api/admin/guilds') {
          await route.fulfill({ json: { guilds: [] } });
          return;
        }
        await route.fulfill({ status: 404, json: { error: 'Unexpected endpoint' } });
      });
      await page.goto(`${origin}/v3/discord?guildId=${guildId}`);
      await page.getByRole('heading', { name: 'Synchronized concert' }).waitFor();
      await page.waitForFunction(() => Boolean((window as unknown as { __emit?: unknown }).__emit));
      assert.equal(await page.getByRole('button', { name: 'Enable room audio' }).count(), 0);
      const emit = async (
        sequence: number,
        playing: boolean,
        position: number,
        buffering = false,
      ) =>
        page.evaluate(
          ({ snapshot, sequence, playing, position, buffering }) => {
            (window as unknown as { __emit: (state: unknown) => void }).__emit({
              ...snapshot,
              engine: 'gutta-krutt-core',
              epoch: 'epoch-1',
              sequence,
              playing,
              position,
              serverTime: Date.now(),
              buffering,
            });
          },
          { snapshot, sequence, playing, position, buffering },
        );
      await emit(1, true, 25);
      await page.getByRole('button', { name: 'Enable room audio' }).waitFor();
      assert.deepEqual(
        await page.evaluate(() => (window as unknown as { __calls: unknown[] }).__calls),
        [],
      );
      await page.getByRole('button', { name: 'Enable room audio' }).click();
      await page.waitForFunction(() =>
        (window as unknown as { __calls: Array<{ action: string }> }).__calls.some(
          (call) => call.action === 'load',
        ),
      );
      const started = await page.evaluate(
        () =>
          (
            window as unknown as { __calls: Array<{ action: string; position?: number }> }
          ).__calls.find((call) => call.action === 'load')?.position,
      );
      assert(started !== undefined && started >= 25 && started < 27);
      await page.getByRole('button', { name: 'Theater mode', exact: true }).click();
      await page.locator('.concert-shell.theater-mode').waitFor();
      for (const [width, height] of [
        [3840, 2160],
        [2560, 1440],
        [1920, 1080],
        [390, 1000],
      ]) {
        await page.setViewportSize({ width, height });
        const surface = await page.locator('.audio-stage').boundingBox();
        assert(
          surface &&
            Math.abs(surface.x) <= 1 &&
            Math.abs(surface.y) <= 1 &&
            Math.abs(surface.width - width) <= 1 &&
            Math.abs(surface.height - height) <= 1,
          'concert theater fills the browser tab',
        );
        const covered = await page.evaluate(() => {
          const surface = document.querySelector('.audio-stage')!;
          return [0.1, 0.5, 0.9].every((x) =>
            [0.25, 0.5, 0.75].every((y) =>
              surface.contains(document.elementFromPoint(innerWidth * x, innerHeight * y)),
            ),
          );
        });
        assert(covered, `theater video stays above sibling panels at ${width}px`);
        await page.screenshot({
          path: `/tmp/afterparty-concert-theater-${canManage ? 'manager' : 'listener'}-${width}.png`,
        });
      }
      await page.setViewportSize({ width: 390, height: 1000 });
      assert.equal(
        await page.evaluate(
          () =>
            (window as unknown as { __calls: { action: string }[] }).__calls.filter(
              (call) => call.action === 'construct',
            ).length,
        ),
        1,
      );
      assert.equal(writes.length, 0, 'concert theater mode remains device-local');
      await page.getByRole('button', { name: 'Exit theater mode', exact: true }).click();

      await emit(2, false, 30);
      await page.waitForFunction(() =>
        (window as unknown as { __calls: Array<{ action: string }> }).__calls.some(
          (call) => call.action === 'pause',
        ),
      );
      await emit(3, true, 31);
      await page.waitForFunction(() =>
        (window as unknown as { __calls: Array<{ action: string }> }).__calls.some(
          (call) => call.action === 'play',
        ),
      );
      await page.evaluate(() => (window as unknown as { __disconnect: () => void }).__disconnect());
      await page.waitForFunction(() =>
        (window as unknown as { __calls: Array<{ action: string }> }).__calls.some(
          (call) => call.action === 'destroy',
        ),
      );
      assert.equal(await page.getByRole('button', { name: 'Enable room audio' }).count(), 0);
      await emit(4, false, 40);
      await page.getByRole('button', { name: 'Enable room audio' }).waitFor();
      await page.getByRole('button', { name: 'Enable room audio' }).click();
      await page.waitForFunction(() =>
        (window as unknown as { __calls: Array<{ action: string }> }).__calls.some(
          (call) => call.action === 'cue',
        ),
      );
      assert.equal(
        await page.evaluate(() => (window as unknown as { __streamPath: string }).__streamPath),
        '/api/realtime/stream?guildId=' + guildId,
      );
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        true,
      );
      assert.equal(writes.length, 0);
      allowCommands = true;
      const native = page.frameLocator('.audio-stage iframe');
      const resumed = page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          response.request().postDataJSON()?.action === 'resume',
      );
      await native.getByRole('button', { name: 'Play video', exact: true }).click();
      await resumed;
      await emit(5, true, 40);
      await page
        .locator('.player-status')
        .filter({ hasText: 'Following the shared clock' })
        .waitFor();
      const paused = page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          response.request().postDataJSON()?.action === 'pause',
      );
      await native.getByRole('button', { name: 'Pause video', exact: true }).click();
      await paused;
      await emit(6, false, 40);
      await page
        .locator('.player-status')
        .filter({ hasText: 'Shared playback is paused' })
        .waitFor();
      assert.deepEqual(
        writes.map((write) => write.action),
        ['resume', 'pause'],
      );
      await page.evaluate(() => {
        localStorage.setItem('afterparty-sync-offset', '2');
        window.dispatchEvent(
          new StorageEvent('storage', { key: 'afterparty-sync-offset', storageArea: localStorage }),
        );
      });
      await page.waitForTimeout(1100);
      if (canManage) {
        const sought = page.waitForResponse(
          (response) =>
            response.request().method() === 'POST' &&
            new URL(response.url()).pathname === '/api/admin/control',
        );
        await native.getByRole('button', { name: 'Seek video', exact: true }).click();
        await sought;
        assert.equal(
          (writes.at(-1)!.command as { seconds: number }).seconds,
          58,
          'local calibration is removed from the shared seek',
        );
        await emit(7, false, 58);
        await page
          .locator('.player-status')
          .filter({ hasText: 'Shared playback is paused' })
          .waitFor();
        let sequence = 8;
        for (const [offset, local, shared] of [
          [5, 0, 0],
          [-5, 179, 179.9],
        ]) {
          await page.evaluate((offset) => {
            localStorage.setItem('afterparty-sync-offset', String(offset));
            window.dispatchEvent(
              new StorageEvent('storage', {
                key: 'afterparty-sync-offset',
                storageArea: localStorage,
              }),
            );
          }, offset);
          await emit(sequence++, false, snapshot.position);
          await page.waitForTimeout(1100);
          await native.getByRole('button', { name: 'Seek video', exact: true }).evaluate(
            (button, position) =>
              Object.assign((button as HTMLElement).dataset, {
                action: 'seek',
                position: String(position),
              }),
            local,
          );
          const confirmed = page.waitForResponse(
            (response) =>
              response.request().method() === 'POST' &&
              new URL(response.url()).pathname === '/api/admin/control',
          );
          await native.getByRole('button', { name: 'Seek video', exact: true }).click();
          await confirmed;
          assert.equal((writes.at(-1)!.command as { seconds: number }).seconds, shared);
          await emit(sequence++, false, shared);
          await page
            .locator('.player-status')
            .filter({ hasText: 'Shared playback is paused' })
            .waitFor({ timeout: 5000 });
          const resumedAfterSeek = page.waitForResponse(
            (response) =>
              response.request().method() === 'POST' &&
              response.request().postDataJSON()?.action === 'resume',
          );
          await native.getByRole('button', { name: 'Play video', exact: true }).click();
          await resumedAfterSeek;
          await emit(sequence++, true, shared);
          await page
            .locator('.player-status')
            .filter({ hasText: 'Following the shared clock' })
            .waitFor();
          const pausedAgain = page.waitForResponse(
            (response) =>
              response.request().method() === 'POST' &&
              response.request().postDataJSON()?.action === 'pause',
          );
          await native.getByRole('button', { name: 'Pause video', exact: true }).click();
          await pausedAgain;
          await emit(sequence++, false, shared);
          await page
            .locator('.player-status')
            .filter({ hasText: 'Shared playback is paused' })
            .waitFor();
        }
        // Hold the final read after the seek command is confirmed. The client
        // is no longer busy, but RoomAudio still awaits its boolean receipt.
        await page.evaluate(() => {
          localStorage.setItem('afterparty-sync-offset', '0');
          window.dispatchEvent(
            new StorageEvent('storage', {
              key: 'afterparty-sync-offset',
              storageArea: localStorage,
            }),
          );
        });
        snapshot.playing = true;
        snapshot.position = 40;
        await emit(sequence++, true, 40);
        await page.waitForTimeout(1100);
        // Acknowledge the synthetic API resume before later deliberate gestures.
        await native.getByRole('button', { name: 'Play video', exact: true }).click();
        const overlap = Promise.withResolvers<void>();
        delayedSeekResponse = overlap.promise;
        const beforeOverlap = writes.length;
        try {
          const seek = native.getByRole('button', { name: 'Seek video', exact: true });
          await seek.evaluate((node) => {
            (node as HTMLElement).dataset.position = '70';
          });
          await seek.click();
          await page.waitForFunction(() =>
            (window as unknown as { __calls: { action: string }[] }).__calls.some(
              (call) => call.action === 'held-seek-response',
            ),
          );
          await emit(sequence++, true, 70, true);
          const latestSeek = page.waitForResponse(
            (response) =>
              response.request().method() === 'POST' &&
              response.request().postDataJSON()?.command?.seconds === 20,
            { timeout: 5000 },
          );
          await seek.evaluate((node) => {
            (node as HTMLElement).dataset.position = '20';
          });
          await seek.click();
          await page.waitForTimeout(350);
          assert.equal(writes.length, beforeOverlap + 1, 'only one seek is in flight');
          const callsBeforeReceipt = await page.evaluate(
            () => (window as unknown as { __calls: unknown[] }).__calls.length,
          );
          overlap.resolve();
          await emit(sequence++, true, 70);
          await latestSeek;
          await emit(sequence++, true, 20);
          await page
            .locator('.player-status')
            .filter({ hasText: 'Following the shared clock' })
            .waitFor();
          assert.deepEqual(
            writes
              .slice(beforeOverlap)
              .map((write) => (write.command as { seconds: number }).seconds),
            [70, 20],
            'a busy concert retains the latest native seek',
          );
          const afterReceipt = await page.evaluate(
            (start) =>
              (
                window as unknown as { __calls: { action: string; position?: number }[] }
              ).__calls.slice(start),
            callsBeforeReceipt,
          );
          assert(
            !afterReceipt.some(
              (call) => call.action === 'seek' && Math.abs((call.position ?? 0) - 70) < 4,
            ),
            'the first receipt cannot seek back to 70 while the native player already holds the queued target',
          );
        } finally {
          overlap.resolve();
        }
        const gate = Promise.withResolvers<void>();
        delayedSeekRead = gate.promise;
        const beforePendingSeek = writes.length;
        try {
          await native.getByRole('button', { name: 'Seek video', exact: true }).evaluate((node) =>
            Object.assign((node as HTMLElement).dataset, {
              action: 'seek',
              position: String(60),
            }),
          );
          await native.getByRole('button', { name: 'Seek video', exact: true }).click();
          await page.waitForFunction(
            () =>
              (window as unknown as { __calls: { action: string }[] }).__calls.some(
                (call) => call.action === 'held-seek-read',
              ),
            undefined,
            { timeout: 8000 },
          );
          await native.getByRole('button', { name: 'Pause video', exact: true }).click();
          await native.getByRole('button', { name: 'Play video', exact: true }).click();
          assert.equal(writes.length, beforePendingSeek + 1);
          snapshot.playing = false;
          await emit(sequence++, false, 60);
          gate.resolve();
          await page.waitForTimeout(350);
          assert.deepEqual(
            writes
              .slice(beforePendingSeek)
              .map((write) =>
                write.command ? (write.command as { action: string }).action : write.action,
              ),
            ['seek'],
            'a queued native resume cannot override a newer concert pause',
          );
          await page
            .locator('.player-status')
            .filter({ hasText: 'Shared playback is paused' })
            .waitFor({ timeout: 5000 });
          for (let heartbeat = 0; heartbeat < 2; heartbeat++) {
            await emit(sequence++, false, 60);
            await page.waitForTimeout(150);
          }
          assert.equal(
            writes.length,
            beforePendingSeek + 1,
            'later paused heartbeats cannot release the retired resume',
          );
          // A new explicit gesture after retirement can still control playback.
          await native.getByRole('button', { name: 'Pause video', exact: true }).click();
          const freshResume = page.waitForResponse(
            (response) =>
              response.request().method() === 'POST' &&
              response.request().postDataJSON()?.action === 'resume',
          );
          await native.getByRole('button', { name: 'Play video', exact: true }).click();
          await freshResume;
          await emit(sequence++, true, 60);
          await page
            .locator('.player-status')
            .filter({ hasText: 'Following the shared clock' })
            .waitFor();
          const freshPause = page.waitForResponse(
            (response) =>
              response.request().method() === 'POST' &&
              response.request().postDataJSON()?.action === 'pause',
          );
          await native.getByRole('button', { name: 'Pause video', exact: true }).click();
          await freshPause;
          await emit(sequence++, false, 60);
          await page
            .locator('.player-status')
            .filter({ hasText: 'Shared playback is paused' })
            .waitFor();
        } finally {
          delayedSeekRead = null;
          gate.resolve();
        }
      } else {
        await native.getByRole('button', { name: 'Seek video', exact: true }).click();
        await page.waitForTimeout(500);
        assert.equal(writes.length, 2, 'listeners cannot send administrator seeks');
      }
      assert.equal(await page.getByText('Discord playback controls', { exact: true }).count(), 0);
      await page.evaluate(() =>
        (window as unknown as { __playerError: () => void }).__playerError(),
      );
      await page.getByText('Discord playback controls', { exact: true }).waitFor();
      await page.getByText('Discord playback controls', { exact: true }).click();
      await page.getByRole('button', { name: 'Resume Discord concert', exact: true }).waitFor();
      assert.equal(
        await page.getByRole('link', { name: 'Open DJ controls', exact: true }).count(),
        canManage ? 1 : 0,
      );
      await page.evaluate(() => {
        (window as unknown as { __failPlayerSetup: boolean }).__failPlayerSetup = true;
      });
      await page.getByRole('button', { name: 'Concert', exact: true }).click();
      await page.getByRole('button', { name: 'Reload video', exact: true }).click();
      await page
        .locator('.audio-message')
        .filter({ hasText: 'The audio source could not load' })
        .waitFor();
      await page.getByText('Discord playback controls', { exact: true }).waitFor();
      assert.deepEqual(errors, []);
      assert.deepEqual(external, []);
    } finally {
      await browser.close();
    }
  });
