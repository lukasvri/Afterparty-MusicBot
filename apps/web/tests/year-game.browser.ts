import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium, type Page } from 'playwright';
import { ROOM, yearGame } from '../../../services/core/tests/year-game-fixture.ts';
import { screenHeld, watchScreen } from './screen-fixture.ts';
const origin = new URL(process.env.PREVIEW_URL ?? 'http://127.0.0.1:5174').origin;
assert(['127.0.0.1', 'localhost'].includes(new URL(origin).hostname));
type Played = { videoId: string; startSeconds: number };
type Fake = Window & {
  played: Played[];
  gone: number;
  events: Record<string, (e: object) => void>;
};

/** Stands in for YouTube's script, and notes what the page asks the player to do. */
const YOUTUBE = `
  window.played = []; window.gone = 0;
  window.YT = { Player: function (element, options) {
    const box = document.createElement('div');
    box.id = 'fake-video'; box.style.cssText = 'height:100%;background:#234'; box.textContent = 'Video';
    element.replaceWith(box);
    window.events = options.events;
    this.loadVideoById = (video) => window.played.push(video);
    this.destroy = () => { window.gone++; box.remove(); };
    setTimeout(() => options.events.onReady({}), 20);
  } };
  window.onYouTubeIframeAPIReady && window.onYouTubeIframeAPIReady();`;

/** The real page and the real game in Core. Only YouTube and the room itself are synthetic. */
test('two people guess the year while the songs play on the page', async (t) => {
  // The browser closes first. A page that is still open would ask a server that is gone.
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_PATH,
    args: ['--no-sandbox'],
  });
  t.after(() => browser.close());
  let release = () => {};
  const found = new Promise<void>((resolve) => (release = resolve));
  const site = await yearGame(t, async () => {
    await found;
    return {};
  });
  const errors: string[] = [];
  const open = async (host: boolean, width: number) => {
    const page = await (await browser.newContext({ viewport: { width, height: 844 } })).newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', (error) => errors.push(error.message));
    await watchScreen(page);
    await page.route(/^https:/, (route) =>
      route.request().url() === 'https://www.youtube.com/iframe_api'
        ? route.fulfill({ contentType: 'text/javascript', body: YOUTUBE })
        : route.abort(),
    );
    await page.route(/^http:.*\/api\//, async (route) => {
      assert.equal(new URL(route.request().url()).pathname, '/api/guess');
      const { status, data } = await site.send(host, route.request().postDataJSON());
      await route.fulfill({ status, json: data }).catch(() => {});
    });
    await page.goto(`${origin}/games?room=${ROOM}`);
    await page.getByLabel('Nickname', { exact: true }).fill(host ? 'Ann' : 'Bob');
    await page.getByRole('button', { name: 'Join lobby', exact: true }).click();
    return page;
  };
  const picture = async (page: Page, name: string) => {
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name);
    if (process.env.QUIZ_SCREENSHOT_DIR)
      await page.screenshot({
        path: `${process.env.QUIZ_SCREENSHOT_DIR}/year-${name}.png`,
        fullPage: true,
      });
  };
  const played = (page: Page) => page.evaluate(() => (window as unknown as Fake).played);
  const ann = await open(true, 1440);
  await ann.getByRole('heading', { name: 'Set the mood.', exact: true }).waitFor();
  const bob = await open(false, 390);
  await bob.getByRole('heading', { name: 'Get comfortable.', exact: true }).waitFor();
  assert.equal(await ann.getByLabel('Your soundtrack').inputValue(), 'year-mix');
  await ann.getByLabel('Your soundtrack').selectOption({ label: 'Pop and rock hits' });
  // The choice is saved at once, and the page counts the songs as they are found.
  await ann.getByRole('button', { name: 'Finding songs 0/5', exact: true }).waitFor();
  assert(await ann.getByRole('button', { name: /^Finding songs/ }).isDisabled());
  release();
  await ann.getByRole('button', { name: 'Start game', exact: true }).waitFor();
  await ann.getByRole('button', { name: /Quickfire/ }).click();
  await picture(ann, 'lobby');
  await ann.getByRole('button', { name: 'Start game', exact: true }).click();

  for (const page of [ann, bob]) {
    await page.getByRole('heading', { name: 'When did this come out?', exact: true }).waitFor();
    await page.waitForFunction(() => (window as unknown as Fake).played?.length === 1);
    const box = (await page.locator('#fake-video').boundingBox())!;
    assert(box.width >= 200 && box.height >= 200, 'YouTube asks for at least 200 by 200 pixels');
    assert(box.y >= 0 && box.y + box.height / 2 <= 844, 'It starts only where it can be seen');
    assert.equal(
      await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.id, {
        x: box.x + box.width / 2,
        y: box.y + box.height / 2,
      }),
      'fake-video',
      'Nothing covers the video',
    );
  }
  const [first] = await played(ann);
  assert.equal((await played(bob))[0].videoId, first.videoId, 'Everybody hears the same song');
  assert(first.startSeconds > 20, 'Past the intro');
  await picture(bob, 'round-phone');
  await picture(ann, 'round');

  // Ann uses the keyboard, Bob the buttons.
  const year = ann.getByRole('slider', { name: 'Year', exact: true });
  // The answer opens when the countdown is over.
  await ann.locator('#year:enabled').waitFor();
  await year.focus();
  await ann.keyboard.press('ArrowRight');
  await ann.getByRole('button', { name: 'Lock in 1996', exact: true }).click();
  await ann.getByText('Locked in. The answer comes when everybody is ready.').waitFor();
  assert.equal(
    await ann.evaluate(() => document.activeElement?.textContent?.trim().slice(0, 4)),
    '1996',
    'The keyboard stays in the game',
  );
  // Bob looks at the scores. The next answers from the server leave him there.
  const scroll = await bob.evaluate(() => {
    scrollTo(0, document.body.scrollHeight);
    return scrollY;
  });
  for (let n = 0; n < 2; n++) await bob.waitForResponse('**/api/guess');
  await bob.waitForTimeout(100);
  assert.equal(await bob.evaluate(() => scrollY), scroll);
  assert.equal(await bob.getByText('1996', { exact: true }).count(), 0);
  await bob.getByRole('button', { name: 'One year earlier', exact: true }).click();
  await bob.getByRole('button', { name: 'Lock in 1994', exact: true }).click();
  for (const [page, said] of [
    [ann, 1996],
    [bob, 1994],
  ] as const) {
    await page.getByText('IT CAME OUT IN', { exact: true }).waitFor();
    await page.getByText(`You said ${said}.`, { exact: false }).waitFor();
    // Everybody's answer is on the board now.
    await page.getByText(/^Said 1996 · \+\d+$/).waitFor();
    await page.getByText(/^Said 1994 · \+\d+$/).waitFor();
  }
  assert.equal((await played(ann)).length, 1, 'The song goes on during the answer');
  await picture(ann, 'reveal');
  await picture(bob, 'reveal-phone');

  // Bob is in the same room as Ann, so his phone keeps quiet.
  await bob.getByRole('button', { name: 'We listen on another screen', exact: true }).click();
  assert.equal(await bob.evaluate(() => (window as unknown as Fake).gone), 1);
  await ann.getByRole('button', { name: 'Next round', exact: true }).click();
  await ann.waitForFunction(() => (window as unknown as Fake).played.length === 2);
  assert.notEqual((await played(ann))[1].videoId, first.videoId);
  await bob.getByText('Now playing:', { exact: false }).waitFor();
  // Without a video of its own, only this keeps his phone from locking during a round.
  await screenHeld(bob, 1);
  assert.equal((await played(bob)).length, 1);
  await ann.evaluate(() => (window as unknown as Fake).events.onError({ data: 150 }));
  await ann.getByText('This video does not play here.', { exact: false }).waitFor();

  ann.on('dialog', (dialog) => void dialog.accept());
  await ann.getByText('Host controls', { exact: true }).click();
  await ann.getByRole('button', { name: 'End game', exact: true }).click();
  await ann.getByText('THE BRAGGING RIGHTS GO TO', { exact: true }).waitFor();
  assert.equal(await ann.evaluate(() => (window as unknown as Fake).gone), 1, 'The video stops');
  for (const page of [ann, bob]) await screenHeld(page, 0);
  await picture(ann, 'over');
  assert.deepEqual(errors, []);
});

test('a video player that did not load can be tried again', async (t) => {
  // The browser closes first. A page that is still open would ask a server that is gone.
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_PATH,
    args: ['--no-sandbox'],
  });
  t.after(() => browser.close());
  const site = await yearGame(t);
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  let blocked = true;
  await page.route(/^https:/, (route) =>
    blocked ? route.abort() : route.fulfill({ contentType: 'text/javascript', body: YOUTUBE }),
  );
  await page.route(/^http:.*\/api\//, async (route) => {
    const { status, data } = await site.send(true, route.request().postDataJSON());
    await route.fulfill({ status, json: data }).catch(() => {});
  });
  await page.goto(`${origin}/games?room=${ROOM}`);
  await page.getByRole('button', { name: 'Join lobby', exact: true }).click();
  await page.getByRole('button', { name: 'Start game', exact: true }).click();
  await page.getByText('YouTube did not load.', { exact: false }).waitFor();
  blocked = false;
  await page.getByRole('button', { name: 'Try the video again', exact: true }).click();
  await page.waitForFunction(() => (window as unknown as Fake).played?.length === 1);
  assert.equal(await page.getByText('YouTube did not load.', { exact: false }).count(), 0);
});
