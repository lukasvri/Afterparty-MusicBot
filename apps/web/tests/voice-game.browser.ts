import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium, type Page } from 'playwright';
import { setup, until, website } from '../../../services/core/tests/voice-quiz-fixture.ts';
import { screenHeld, watchScreen } from './screen-fixture.ts';
const origin = new URL(process.env.PREVIEW_URL ?? 'http://127.0.0.1:5174').origin;
assert(['127.0.0.1', 'localhost'].includes(new URL(origin).hostname));
const ANN = '200000000000000001',
  BOB = '200000000000000002';

/** The real page and the real game in Core. Only Discord, the sign-in and the songs are synthetic. */
test('two people play a whole game on the website, one on a phone', async (t) => {
  // The browser closes first. A page that is still open would ask a server that is gone.
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_PATH,
    args: ['--no-sandbox'],
  });
  t.after(() => browser.close());
  const g = setup(t, [ANN, BOB], { answerMs: 60000, revealMs: 1200 }),
    site = await website(t, g);
  g.seats.delete(BOB);
  const errors: string[] = [],
    seen: string[] = [];
  const open = async (user: string, width: number) => {
    const page = await (await browser.newContext({ viewport: { width, height: 900 } })).newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', (error) => errors.push(error.message));
    await watchScreen(page);
    await page.route(/^https:/, (route) => route.abort());
    await page.route('**/api/**', async (route) => {
      assert.equal(new URL(route.request().url()).pathname, '/api/quiz');
      const { action, ...fields } = route.request().postDataJSON();
      const { status, ...data } = await site.send(user, action, fields);
      // What a curious player could read while the question is open.
      if (data.game?.phase === 'question')
        seen.push(JSON.stringify({ right: data.game.right, song: data.game.song }));
      await route.fulfill({ status, json: data }).catch(() => {});
    });
    await page.goto(`${origin}/games`);
    return page;
  };
  const fits = async (page: Page) =>
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
    );
  const picture = async (page: Page, name: string) => {
    if (process.env.QUIZ_SCREENSHOT_DIR)
      await page.screenshot({
        path: `${process.env.QUIZ_SCREENSHOT_DIR}/voice-${name}.png`,
        fullPage: true,
      });
  };
  const [ann, bob] = await Promise.all([open(ANN, 1440), open(BOB, 390)]);
  // Bob joins the voice channel later. The page notices by itself.
  await bob.getByRole('heading', { name: 'Join a voice channel in Discord.' }).waitFor();
  await picture(bob, 'away');
  g.seats.set(BOB, g.seats.get(ANN)!);
  await ann.getByRole('heading', { name: 'You are in. Pick the songs.' }).waitFor();
  await ann.getByText('Pop and rock hits', { exact: true }).click();
  await ann.getByText('5', { exact: true }).click();
  await picture(ann, 'setup');
  await ann.getByRole('button', { name: 'Start the game' }).click();
  for (let round = 1; round <= 5; round++) {
    const title = async (page: Page) =>
      page.getByText(`Round ${round} of 5`, { exact: true }).waitFor();
    await Promise.all([ann, bob].map(title));
    await Promise.all(
      [ann, bob].map((page) =>
        page.getByRole('heading', { name: 'Which song is this?' }).waitFor(),
      ),
    );
    await Promise.all([ann, bob].map(fits));
    // The rest of the page steps aside during a game.
    assert.equal(await ann.getByLabel('Nickname', { exact: true }).count(), 0);
    const names = await ann.locator('.choices strong').allTextContents(),
      right = names.indexOf(g.bot.quiz.playing!);
    assert(right >= 0);
    await screenHeld(bob, 1);
    if (round === 1) {
      await picture(ann, 'question');
      await picture(bob, 'question-phone');
    }
    // Ann uses the keyboard and is right. Bob presses a wrong one.
    await ann
      .getByRole('status')
      .filter({ hasText: `Round ${round} of 5. Which song is this?` })
      .waitFor({ state: 'attached' });
    if (round === 2)
      assert.equal(
        await ann.evaluate(() => document.activeElement?.id),
        'voice-game-title',
        'the place of a keyboard player is kept',
      );
    if (round === 1) {
      await ann.locator('.choices button').nth(right).focus();
      await ann.keyboard.press('Enter');
    } else await ann.keyboard.press(String(right + 1));
    await ann.locator('.choices button.mine').waitFor();
    assert.equal(await ann.locator('.choices button:enabled').count(), 0);
    await bob
      .locator('.choices button')
      .nth((right + 1) % 4)
      .click();
    await ann.getByText(/^Right! \+\d+ points$/).waitFor();
    await bob.getByText('Not this time.', { exact: true }).waitFor();
    assert.equal(await bob.locator('.choices button.right strong').textContent(), names[right]);
    if (round === 1) {
      await picture(ann, 'answer');
      await picture(bob, 'answer-phone');
    }
  }
  await until(() => !g.bot.quiz.running);
  await Promise.all(
    [ann, bob].map((page) => page.getByRole('heading', { name: `${ANN} wins!` }).waitFor()),
  );
  for (const page of [ann, bob]) await screenHeld(page, 0);
  await picture(ann, 'over');
  await Promise.all([ann, bob].map(fits));
  await bob.getByText(/points behind/).waitFor();
  assert(seen.length > 0);
  assert.deepEqual([...new Set(seen)], ['{"right":null,"song":null}']);
  // Again, and End game asks first.
  await bob.getByRole('button', { name: 'Play again' }).click();
  await ann.getByText('Round 1 of 10', { exact: true }).waitFor();
  ann.once('dialog', (dialog) => void dialog.accept());
  await ann.getByRole('button', { name: 'End game' }).click();
  await bob.getByText('The game was stopped.').waitFor();
  assert.deepEqual(errors, []);
});

test('a visitor without a sign-in gets the way in, also when it failed', async (t) => {
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_PATH,
    args: ['--no-sandbox'],
  });
  t.after(() => browser.close());
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    let asked = 0;
    await page.route('**/api/**', (route) => {
      asked++;
      return route.fulfill({ json: { signedIn: false } });
    });
    await page.goto(`${origin}/games?login=failed`);
    const link = page.getByRole('link', { name: 'Sign in with Discord' });
    await link.waitFor();
    assert.equal(await link.getAttribute('href'), '/api/auth/discord?to=games');
    await page.getByText('The Discord sign-in did not work. Try again.').waitFor();
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
    );
    if (process.env.QUIZ_SCREENSHOT_DIR)
      await page.screenshot({
        path: `${process.env.QUIZ_SCREENSHOT_DIR}/voice-signed-out-${width}.png`,
        fullPage: true,
      });
    assert.equal(asked, 1);
    await page.close();
  }
});
