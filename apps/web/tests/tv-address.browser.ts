import assert from 'node:assert/strict';
import { test } from 'node:test';
import { code, openRoom, origin, roomName } from './room-fixture.ts';

test('a code typed at /tv opens the room in TV mode', async (t) => {
  const { page, errors, writes, external } = await openRoom(t, {
    width: 1920,
    height: 1080,
    path: '/tv',
  });
  await page.getByRole('heading', { level: 1, name: 'Enter the room code' }).waitFor();
  const field = page.getByLabel('Room code', { exact: true });
  await page.waitForFunction(() => document.activeElement?.id === 'tv-code');
  const box = (await field.boundingBox())!;
  assert(box.height >= 140 && box.width >= 900, 'the field can be read across a room');
  // Everything works from the keyboard, as on a remote with letters.
  await page.keyboard.type('test');
  await page.keyboard.press('Enter');
  await page.getByText('A room code has 8 letters and numbers.').waitFor();
  assert.equal(await field.evaluate((node) => document.activeElement === node), true);
  await field.fill('nosuch12');
  assert.equal(await field.inputValue(), 'NOSUCH12');
  await page.keyboard.press('Enter');
  await page.getByText('There is no room with the code NOSUCH12.').waitFor();
  assert.deepEqual(external, [], 'nothing is loaded before there is a room');
  await field.fill(`${origin}/?room=${code.toLowerCase()}&remote=1`);
  assert.equal(await field.inputValue(), code, 'a pasted link is read as its code');
  await page.keyboard.press('Enter');
  await page.getByRole('heading', { level: 1, name: roomName }).waitFor();
  assert.equal(new URL(page.url()).search, `?room=${code}&tv=1`);
  await page.locator('.tv-mode').waitFor();
  await page.locator('.audio-stage iframe').waitFor();
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
});

test('/tv works before its script does, and fits every screen', async (t) => {
  for (const [width, height] of [
    [320, 568],
    [390, 844],
    [1280, 720],
    [1920, 1080],
    [3840, 2160],
  ] as const) {
    const { page, browser } = await openRoom(t, { width, height, path: '/tv' });
    await page.getByRole('button', { name: 'Open on this screen' }).waitFor();
    assert(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <= innerWidth &&
          document.documentElement.scrollHeight <= innerHeight,
      ),
      `${width}px`,
    );
    await browser.close();
  }
  const { page } = await openRoom(t, { width: 1920, height: 1080, path: '/tv' });
  const html = await (await page.request.get(`${origin}/tv`)).text();
  assert.match(html, /<form[^>]*action="\/"[^>]*method="get"/);
  assert.match(html, /name="tv" value="1"|value="1" name="tv"/);
});

test('the invitation tells where to go on a TV', async (t) => {
  const { page } = await openRoom(t, { width: 1440, height: 900, host: true });
  await page.getByRole('button', { name: /^Invite/ }).click();
  const link = page.getByRole('link', { name: `${new URL(origin).host}/tv` });
  await link.waitFor();
  assert.equal(await link.getAttribute('href'), '/tv');
});
