// What a guest sees when opening a shared link. Synthetic rooms, no provider media.
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { chromium } from 'playwright';
import type { Room, Video } from '../../../lib/types.ts';
import { openRoomTab } from './room-fixture.ts';

const origin = new URL(process.env.PREVIEW_URL ?? 'http://127.0.0.1:5174').origin;
assert(['127.0.0.1', 'localhost'].includes(new URL(origin).hostname));
const code = 'TESTROOM';
const song = (n: number, title: string, duration: number, extra: Partial<Video> = {}): Video => ({
  id: `song${n}`.padEnd(11, '0'),
  title,
  artist: 'Synthetic artist',
  duration,
  image: `/synthetic-cover-${n}.svg`,
  live: false,
  embeddable: true,
  ...extra,
});
const long = 'A full festival set with a very long synthetic title that must stay readable';

async function open(t: TestContext, width: number, path = `/?room=${code}`) {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ['--no-sandbox'],
  });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height: 1000 } });
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  let answer: () => void = () => {};
  const held = new Promise<void>((resolve) => (answer = resolve));
  const state = {
    missing: false,
    broken: false,
    isHost: false,
    playing: true,
    position: 60,
    current: song(1, 'Opening', 240),
  };
  const openedAt = Date.now();
  const snapshot = (): Room => ({
    code,
    version: 1,
    name: 'Friday, after hours',
    current: state.current,
    queue: [song(2, 'Second', 302), song(3, long, 5400), song(4, 'No cover', 214, { image: '' })],
    playbackKey: 'synthetic-instance',
    playing: state.playing,
    // A real server's clock moves on between reads.
    position: state.position + (Date.now() - openedAt) / 1000,
    serverTime: Date.now(),
    viewers: 2,
    isHost: state.isHost,
    expiresAt: Date.now() + 3600000,
  });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname.startsWith('/synthetic-cover'))
      return route.fulfill({
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#fff"/></svg>',
      });
    if (!url.pathname.startsWith('/api/')) return route.continue();
    if (url.pathname !== `/api/rooms/${code}`)
      return route.fulfill({ status: 404, json: { error: 'Unused synthetic endpoint' } });
    await held;
    if (state.broken) return route.fulfill({ status: 503, json: { error: 'Synthetic outage.' } });
    return state.missing
      ? route.fulfill({ status: 404, json: { error: 'Synthetic room has ended.' } })
      : route.fulfill({ json: snapshot() });
  });
  await page.goto(origin + path);
  return { page, errors, answer, state };
}

for (const width of [1440, 390])
  test(`a room link never shows the welcome page first at ${width}px`, async (t) => {
    const { page, errors, answer } = await open(t, width);
    const opening = page.getByRole('heading', { level: 1, name: 'Opening the room' });
    await opening.waitFor();
    assert.equal(await page.locator('.welcome').count(), 0);
    // The first HTML already says so, before any script has run.
    const html = await (await page.request.get(`${origin}/?room=${code}`)).text();
    assert.match(html, /Opening the room/);
    assert.doesNotMatch(html, /welcome-statement/);
    answer();
    await page.getByRole('heading', { level: 1, name: 'Friday, after hours' }).waitFor();
    assert.equal(await opening.count(), 0);
    assert.deepEqual(errors, []);
  });

test('a room that has ended leads to the forms with the reason', async (t) => {
  const { page, answer, state } = await open(t, 1440);
  state.missing = true;
  await page.getByRole('heading', { name: 'Opening the room' }).waitFor();
  answer();
  await page.getByRole('alert').getByText('Synthetic room has ended.').waitFor();
  await page.getByRole('button', { name: 'Create private room' }).waitFor();
  assert.equal(await page.getByRole('heading', { name: 'Opening the room' }).count(), 0);
  assert.equal(await page.locator('#room-code').inputValue(), code, 'the code can be retried');
});

test('a room that answers on a later attempt never shows the welcome page', async (t) => {
  const { page, errors, answer, state } = await open(t, 1440, `/?room=${code}&tv=1`);
  state.broken = true;
  const opening = page.getByRole('heading', { name: 'Opening the room' });
  await opening.waitFor();
  answer();
  await page.getByRole('alert').getByText('Synthetic outage.').waitFor();
  await page.waitForTimeout(1500);
  assert.equal(await opening.count(), 1, 'still opening while it tries again');
  assert.equal(await page.locator('.welcome').count(), 0);
  assert.equal(await page.locator('.site-header').isVisible(), false);
  state.broken = false;
  await page.getByRole('heading', { level: 1, name: 'Friday, after hours' }).waitFor();
  assert.equal(await opening.count(), 0);
  assert.deepEqual(errors, []);
});

test('an invitation being accepted cannot be abandoned halfway', async (t) => {
  const { page, answer } = await open(t, 1440, `/?room=${code}#host=${'a'.repeat(64)}`);
  const back = page.getByRole('button', { name: 'Back to start' });
  await back.waitFor();
  await page.waitForFunction(() => !location.hash);
  assert.equal(await back.isDisabled(), true, 'the one-time invitation is being used');
  answer();
  await page.getByRole('button', { name: 'Create private room' }).waitFor();
});

test('a slow room can be left before it opens', async (t) => {
  const { page, answer } = await open(t, 390);
  const html = await (await page.request.get(`${origin}/?room=${code}`)).text();
  assert.match(html, /<button[^>]* disabled[^>]*>Back to start/, 'no press before the page works');
  await page.getByRole('button', { name: 'Back to start' }).click();
  await page.getByRole('button', { name: 'Create private room' }).waitFor();
  answer();
  await page.waitForTimeout(300);
  assert.equal(await page.locator('.listening-grid').count(), 0, 'a late answer is ignored');
  assert.equal(new URL(page.url()).search, '');
  assert.doesNotMatch(await page.title(), /invited/i, 'the start page has its own title');
});

test('the room list does not start as the welcome page', async (t) => {
  const { page } = await open(t, 1440, '/?view=rooms');
  await page.getByRole('heading', { level: 1, name: 'Open rooms' }).waitFor();
  const html = await (await page.request.get(`${origin}/?view=rooms`)).text();
  assert.match(html, /directory-title/);
  assert.doesNotMatch(html, /welcome-statement/);
});

test('shared links have a preview that never names the room', async (t) => {
  const { page, answer } = await open(t, 1440);
  const read = async (path: string) => {
    const html = await (await page.request.get(origin + path)).text();
    const meta = (key: string) =>
      new RegExp(`<meta[^>]*(?:property|name)="${key}"[^>]*content="([^"]*)"`).exec(html)?.[1];
    return { html, meta };
  };
  const invited = await read(`/?room=${code}`);
  assert.match(invited.meta('og:title') ?? '', /invited/i);
  assert.match(invited.meta('og:description') ?? '', /no account/i);
  assert.equal(invited.meta('og:site_name'), 'Afterparty');
  assert.doesNotMatch(invited.html.split('</head>')[0], /TESTROOM/);
  // Still general once the page itself knows the room.
  answer();
  await page.getByRole('heading', { level: 1, name: 'Friday, after hours' }).waitFor();
  const tags = await page
    .locator('meta[property^="og:"], meta[name="description"]')
    .evaluateAll((all) => all.map((tag) => tag.getAttribute('content')).join(' '));
  assert.match(tags, /invited/i);
  assert.doesNotMatch(tags, /TESTROOM|Friday|Opening/);
  const home = await read('/');
  assert(home.meta('og:title') && home.meta('og:title') !== invited.meta('og:title'));
  for (const path of ['/', '/games', '/discord', '/install', '/patch-notes']) {
    const { meta } = await read(path);
    const image = meta('og:image');
    assert(image && new URL(image).protocol.startsWith('http'), `${path} has an absolute image`);
    assert.equal(meta('twitter:card'), 'summary_large_image');
  }
  const picture = await page.request.get(origin + new URL(home.meta('og:image')!).pathname);
  assert.equal(picture.status(), 200);
  assert.match(picture.headers()['content-type'], /image\/png/);
  const bytes = await picture.body();
  assert.deepEqual([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], [1200, 630]);
  assert(bytes.length < 300_000);
});

for (const width of [3840, 1920, 1440, 390])
  test(`the room shows covers, progress and queue time at ${width}px`, async (t) => {
    const { page, errors, answer } = await open(t, width);
    answer();
    const queue = page.getByRole('region', { name: 'Up next' });
    await queue.waitFor();
    assert.equal(await queue.locator('.queue-list .track-thumbnail').count(), 3);
    await queue.locator('.track-thumbnail img').first().scrollIntoViewIfNeeded();
    await page.waitForFunction(
      () => document.querySelectorAll('.queue-list .track-thumbnail[data-state="image"]').length,
    );
    assert.equal(
      await queue.locator('.track-thumbnail[data-state="missing"]').count(),
      1,
      'a song without a cover keeps its place',
    );
    await queue.getByText('1 h 39 min', { exact: true }).waitFor();
    assert.deepEqual(await queue.locator('.duration').allTextContents(), [
      '5:02',
      '1:30:00',
      '3:34',
    ]);
    const layout = await queue.locator('.queue-track').evaluateAll((rows) =>
      rows.map((row) => {
        const box = (selector: string) => row.querySelector(selector)!.getBoundingClientRect();
        return {
          title: box('.track-info').width,
          apart: box('.track-info').left >= box('.track-thumbnail').right,
          inside: row.scrollWidth <= row.clientWidth,
        };
      }),
    );
    for (const row of layout) assert(row.title >= 150 && row.apart && row.inside, String(width));

    const progress = page.getByRole('progressbar', { name: 'Song progress' });
    const seconds = async () => Number(await progress.getAttribute('aria-valuenow'));
    assert.equal(await progress.getAttribute('aria-valuemax'), '240');
    const first = await seconds();
    assert(first >= 60 && first < 75, String(first));
    await page.waitForFunction(
      (from) =>
        Number(document.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')) >
        from,
      first,
    );
    await page.getByText('4:00', { exact: true }).waitFor();
    assert.equal(await page.title(), 'Opening · Friday, after hours');
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.deepEqual(errors, []);
  });

for (const [width, height, isHost] of [
  [3840, 2160, false],
  [1920, 1080, false],
  [1920, 1080, true],
  [1280, 720, false],
  [1280, 720, true],
] as const)
  test(`a TV shows whole upcoming songs at ${width}x${height} for a ${isHost ? 'host' : 'guest'}`, async (t) => {
    const { page, errors, answer, state } = await open(t, width, `/?room=${code}&tv=1`);
    state.isHost = isHost;
    await page.setViewportSize({ width, height });
    await page.getByRole('heading', { name: 'Opening the room' }).waitFor();
    assert.equal(await page.locator('.site-header').isVisible(), false, 'no menu flash');
    answer();
    const next = page.getByRole('region', { name: 'Up next' });
    await next.waitFor();
    await page.getByAltText('QR code to join this listening room').waitFor();
    await page.evaluate(() => document.fonts.ready);
    const rows = await next.locator('li').evaluateAll((items) => {
      const area = items[0].parentElement!.getBoundingClientRect();
      return items.map((item) => {
        const box = item.getBoundingClientRect();
        return { shown: box.left < area.right, whole: box.bottom <= area.bottom + 1 };
      });
    });
    assert(
      rows.some((row) => row.shown),
      'the next song is visible',
    );
    for (const row of rows) assert(!row.shown || row.whole, 'no song is cut in half');
    // The synthetic player cannot load, and its message is allowed below the fold.
    const progress = await page.getByRole('progressbar', { name: 'Song progress' }).boundingBox();
    assert(progress && progress.y + progress.height <= height, 'progress is on the first screen');
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.deepEqual(errors, []);
  });

test('TV mode fills the whole screen, and the video can fill it alone', async (t) => {
  const { page, errors, answer } = await open(t, 1920);
  answer();
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const filling = () =>
    page.evaluate(() => {
      const element = document.fullscreenElement;
      return element === document.documentElement ? 'page' : (element?.classList[0] ?? null);
    });
  const until = (value: string | null) =>
    page.waitForFunction((value) => {
      const element = document.fullscreenElement;
      return (
        (element === document.documentElement ? 'page' : (element?.classList[0] ?? null)) === value
      );
    }, value);
  await button('TV mode').click();
  await until('page');
  await page.getByAltText('QR code to join this listening room').waitFor();
  await button('Full screen').waitFor({ state: 'detached' });

  await button('Video only').click();
  await until('audio-stage');
  const focused = () => page.evaluate(() => document.activeElement?.textContent?.trim());
  assert.equal(await focused(), 'Exit fullscreen', 'the keyboard is on the visible button');
  const video = page.locator('.audio-stage .player-mount');
  const [exit, picture] = await Promise.all([
    button('Exit fullscreen').boundingBox(),
    video.boundingBox(),
  ]);
  const screen = page.viewportSize()!;
  assert.deepEqual(picture, { x: 0, y: 0, ...screen }, 'the video fills it all');
  assert(exit && exit.x + exit.width <= 1920 - 168, "YouTube's own buttons stay free");
  // After a while only the video is left. The first press only brings the button back.
  await page.locator('.audio-stage.exit-shown').waitFor({ state: 'detached' });
  await page.keyboard.press('Enter');
  await page.locator('.audio-stage.exit-shown').waitFor();
  await until('audio-stage');
  await button('Exit fullscreen').click();
  await until('page');
  assert.equal(await filling(), 'page', 'leaving the video returns to the full TV view');
  await page.waitForFunction(() => document.activeElement?.textContent?.trim() === 'Video only');

  // What Escape does in a real browser: full screen ends, the TV layout stays.
  await page.evaluate(() => document.exitFullscreen());
  await until(null);
  await button('Full screen').click();
  await until('page');
  await button('Exit TV mode').click();
  await until(null);
  assert.equal(await button('Video only').count(), 0);
  await page.locator('.site-header').waitFor();
  assert.deepEqual(errors, []);
});

test('TV mode still works when the browser refuses full screen', async (t) => {
  const { page, errors, answer } = await open(t, 1920);
  answer();
  await page.getByRole('button', { name: 'TV mode', exact: true }).waitFor();
  await page.evaluate(() => {
    document.documentElement.requestFullscreen = async () => {
      throw new TypeError('Synthetic refusal');
    };
  });
  await page.getByRole('button', { name: 'TV mode', exact: true }).click();
  await page.getByAltText('QR code to join this listening room').waitFor();
  assert.equal(await page.locator('.site-header').isVisible(), false);
  await page.getByRole('button', { name: 'Full screen', exact: true }).click();
  await page.getByRole('status').getByText('Full screen is not available').waitFor();
  await page.getByRole('button', { name: 'Exit TV mode', exact: true }).click();
  await page.locator('.site-header').waitFor();
  assert.deepEqual(errors, []);
});

test('leaving TV mode wins over a slow full screen request', async (t) => {
  const { page, errors, answer } = await open(t, 1920);
  answer();
  await page.getByRole('button', { name: 'TV mode', exact: true }).waitFor();
  await page.evaluate(() => {
    const root = document.documentElement;
    const request = root.requestFullscreen.bind(root);
    root.requestFullscreen = async () => {
      await new Promise((resolve) => setTimeout(resolve, 600));
      await request();
      document.body.dataset.answered = 'yes';
    };
  });
  await page.getByRole('button', { name: 'TV mode', exact: true }).click();
  await page.getByRole('button', { name: 'Exit TV mode', exact: true }).click();
  await page.locator('body[data-answered]').waitFor();
  await page.waitForFunction(() => !document.fullscreenElement);
  await page.locator('.site-header').waitFor();
  assert.deepEqual(errors, []);
});

test('a live stream has no invented progress', async (t) => {
  const { page, answer, state } = await open(t, 1440);
  state.current = song(1, 'Live set', 0, { live: true });
  answer();
  await page.locator('.track-meta').getByText('Live set').waitFor();
  await page.locator('.playback-footer').getByText('LIVE', { exact: true }).waitFor();
  assert.equal(await page.getByRole('progressbar', { name: 'Song progress' }).count(), 0);
});

test('patch notes start short, and links to older notes still open them', async (t) => {
  const { page } = await open(t, 390, '/patch-notes');
  const older = page.locator('details.older');
  await older.waitFor();
  assert.equal(await older.getAttribute('open'), null);
  assert(await page.evaluate(() => document.documentElement.scrollHeight < 16000));
  const oldest = page.locator('.timeline article').last();
  assert.equal(await oldest.isVisible(), false);
  const id = await oldest.getAttribute('id');
  await older.locator('summary').click();
  await oldest.waitFor();
  await page.goto(`${origin}/`);
  await page.goto(`${origin}/patch-notes#${id}`);
  await oldest.waitFor();
});

test('on a phone the buttons take one row, and every one still has its name', async (t) => {
  const { page, errors, answer } = await open(t, 390);
  answer();
  await openRoomTab(page);
  const names = ['Theater mode', 'TV mode', 'Leave room'].map((name) =>
    page.getByRole('button', { name, exact: true }),
  );
  names.push(page.getByRole('button', { name: /^Invite friends/ }));
  await names[0].waitFor();
  const boxes = await Promise.all(names.map((button) => button.boundingBox()));
  assert.equal(new Set(boxes.map((box) => Math.round(box!.y))).size, 1, JSON.stringify(boxes));
  assert(boxes.every((box) => box!.width >= 44 && box!.height >= 44));
  await page.getByRole('button', { name: `Invite friends ${code}`, exact: true }).waitFor();
  await page.setViewportSize({ width: 320, height: 700 });
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await names[1].click();
  // Alone in the TV view, the way out must be readable.
  const exit = page.getByRole('button', { name: 'Exit TV mode', exact: true });
  assert((await exit.boundingBox())!.width > 90);
  assert.deepEqual(errors, []);
});

for (const [width, height] of [
  [1920, 1080],
  [1280, 720],
])
  test(`the TV shows the artist, and a problem where people can see it, at ${width}px`, async (t) => {
    const { page, errors, answer, state } = await open(t, width);
    await page.setViewportSize({ width, height });
    state.current = song(1, long, 240);
    answer();
    await page.getByRole('button', { name: 'TV mode', exact: true }).click();
    const inside = async (locator: ReturnType<typeof page.locator>) => {
      await locator.waitFor();
      const box = (await locator.boundingBox())!;
      const seen = await locator.evaluate((element) => {
        const { x, y, width, height } = element.getBoundingClientRect();
        const top = document.elementFromPoint(x + width / 2, y + height / 2);
        return element.contains(top) || Boolean(top?.contains(element));
      });
      return seen && box.y >= 0 && box.y + box.height <= height;
    };
    const artist = page.locator('.playback-footer .track-meta p');
    assert.equal(await artist.innerText(), state.current.artist);
    assert(await inside(artist));
    assert(
      await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 1),
      'a guest sees everything without scrolling',
    );
    // YouTube is unreachable here, so the player reports that it could not load.
    assert(await inside(page.locator('.audio-message')), 'the player problem is on the screen');
    assert(await inside(page.getByRole('progressbar', { name: 'Song progress' })));
    const enable = page.locator('.audio-message').getByRole('button', { name: 'Enable audio' });
    assert.equal(await page.locator('.workspace-nav').isVisible(), false);
    await enable.click({ trial: true });
    state.broken = true;
    assert(await inside(page.locator('.error-message')), 'a lost connection is on the screen');
    const video = (await page.locator('.audio-stage').boundingBox())!;
    for (const problem of ['.audio-message', '.error-message']) {
      const box = (await page.locator(problem).boundingBox())!;
      assert(
        box.x >= video.x + video.width || box.y >= video.y + video.height,
        `${problem} stands beside the player, not on it`,
      );
    }
    await enable.click({ trial: true });
    assert.deepEqual(errors, []);
  });

test('the buttons and the pointer leave a full TV picture until they are needed', async (t) => {
  const { page, errors, answer } = await open(t, 1920);
  answer();
  const exit = page.getByRole('button', { name: 'Exit TV mode', exact: true });
  const opacity = (value: string) =>
    page.waitForFunction(
      (value) => getComputedStyle(document.querySelector('.page-actions')!).opacity === value,
      value,
    );
  await page.getByRole('button', { name: 'TV mode', exact: true }).click();
  await exit.waitFor();
  assert.equal(await page.getByRole('button', { name: /^Invite/ }).count(), 0, 'the QR code is up');
  await opacity('0');
  await page.mouse.move(400, 400);
  await opacity('1');
  await exit.click();
  await page.getByRole('button', { name: 'TV mode', exact: true }).waitFor();
  assert.equal(await page.evaluate(() => 'tvIdle' in document.documentElement.dataset), false);
  assert.deepEqual(errors, []);
});

for (const [width, height] of [
  [1440, 900],
  [1920, 1080],
  [2560, 1440],
])
  test(`text beside the player stays readable on the light of a white cover at ${width}px`, async (t) => {
    const { page, answer } = await open(t, width);
    await page.setViewportSize({ width, height });
    answer();
    await page.locator('.ambience canvas').first().waitFor({ state: 'attached' });
    await page.waitForTimeout(1500);
    const lightest = async (clip: { x: number; y: number; width: number; height: number }) => {
      const shot = await page.screenshot({ clip });
      return page.evaluate(async (data) => {
        const image = new Image();
        image.src = `data:image/png;base64,${data}`;
        await image.decode();
        const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
        context.drawImage(image, 0, 0);
        const { data: pixels } = context.getImageData(0, 0, image.width, image.height);
        return Math.max(...pixels.filter((_, i) => i % 4 !== 3));
      }, shot.toString('base64'));
    };
    // Beside the muted text above and below the video there is only the page and its light.
    for (const text of [
      '.page-note > span:last-child',
      '.playback-footer .track-meta p',
      '.queue-panel .track-info > :last-child',
    ]) {
      const line = page.locator(text).first();
      await line.scrollIntoViewIfNeeded();
      const end = await line.evaluate((node) => {
        const words = document.createRange();
        words.selectNodeContents(node);
        const { right, top, height } = words.getBoundingClientRect();
        return { x: right + 12, y: top, width: 60, height };
      });
      const light = await lightest(end);
      assert(light > 20, `${text}: the cover lights the page (${light})`);
      // #a6a8b7, the muted text, needs a background darker than #464646 for 4.5:1.
      assert(light <= 70, `${text}: the page stays dark enough (${light})`);
    }
  });

for (const width of [1440, 390])
  test(`a festival set on the front page opens a room and plays at ${width}px`, async (t) => {
    const browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH,
      args: ['--no-sandbox'],
    });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.setDefaultTimeout(8000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const added: string[] = [];
    let name = '',
      refuse = true,
      version = 1;
    await page.route('**/*', async (route) => {
      const request = route.request(),
        url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith('/api/')) return route.continue();
      const snapshot = (): Room => ({
        code,
        version,
        name,
        current: added[0] ? { ...song(1, 'The full set', 3600), id: added[0] } : null,
        queue: [],
        playing: Boolean(added[0]),
        position: 0,
        serverTime: Date.now(),
        viewers: 1,
        isHost: true,
        isOwner: true,
        expiresAt: Date.now() + 3600000,
      });
      if (url.pathname === '/api/rooms' && request.method() === 'POST') {
        const body = request.postDataJSON();
        assert.equal(body.isPublic, false, 'the room is private');
        name = body.name;
        return route.fulfill({ json: { room: snapshot(), token: 'a'.repeat(64) } });
      }
      if (url.pathname !== `/api/rooms/${code}`)
        return route.fulfill({ status: 404, json: { error: 'Unused synthetic endpoint' } });
      if (request.method() === 'POST') {
        if (refuse) {
          refuse = false;
          return route.fulfill({ status: 503, json: { error: 'Synthetic outage.' } });
        }
        added.push(request.postDataJSON().videoId);
        version++;
        return route.fulfill({ json: { room: snapshot() } });
      }
      return route.fulfill({ json: snapshot() });
    });
    await page.goto(origin);
    const shelf = page.getByRole('region', { name: 'Start with a festival set' });
    const sets = shelf.getByRole('listitem');
    await sets.first().waitFor();
    assert.equal(await sets.count(), 8);
    const label = () => sets.first().getByRole('button').getAttribute('aria-label');
    const before = await label();
    await shelf.getByRole('button', { name: 'Show others' }).click();
    assert.notEqual(await label(), before);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const chosen = (await label())!;
    await sets.first().getByRole('button').click();
    await page.getByRole('heading', { level: 1, name }).waitFor();
    assert(chosen.startsWith(`Play ${name.split(' · ')[0]}`), `${chosen} opens ${name}`);
    assert.equal(new URL(page.url()).searchParams.get('room'), code);
    // The first try fails. The room is there, so only the set is tried again.
    await page.getByRole('button', { name: 'Add the set again' }).click();
    await page.getByRole('heading', { name: 'The full set' }).waitFor();
    assert.equal(added.length, 1);
    await page.getByRole('button', { name: 'Add the set again' }).waitFor({ state: 'detached' });
    assert.deepEqual(errors, []);
  });
