// The website in a browser without the methods that 2023 and 2024 televisions lack. The real old
// engines are not part of the suite: see docs/TOOLCHAIN.md for how to try one.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Page } from 'playwright';
import { code, openRoom, roomName, songs } from './room-fixture.ts';

const forget = async (page: Page) => {
  await page.addInitScript(() => {
    for (const name of ['any', 'timeout']) delete (AbortSignal as never)[name];
    delete (AbortSignal.prototype as never)['throwIfAborted'];
    for (const name of ['toSorted', 'toReversed', 'toSpliced', 'findLast'])
      delete (Array.prototype as never)[name];
    delete (window as never)['structuredClone'];
    for (const [owner, name] of [
      [Object, 'groupBy'],
      [Promise, 'withResolvers'],
      [URL, 'parse'],
      [URL, 'canParse'],
    ] as const)
      delete (owner as never)[name];
  });
};

test('an old television opens a shared room, and an old phone joins and searches', async (t) => {
  const tv = await openRoom(t, {
    width: 1920,
    height: 1080,
    path: `/?room=${code}&tv=1`,
    before: forget,
  });
  await tv.page.getByRole('heading', { level: 1, name: roomName }).waitFor();
  assert.equal(await tv.page.locator('.audio-stage iframe').count(), 1);
  assert.equal(await tv.page.getByRole('alert').count(), 0);
  assert.deepEqual(tv.errors, []);

  const phone = await openRoom(t, {
    width: 390,
    height: 844,
    touch: true,
    path: '/',
    before: forget,
  });
  const { page } = phone;
  assert.equal(await page.evaluate(() => 'any' in AbortSignal || 'timeout' in AbortSignal), false);
  await page.getByLabel('Room code', { exact: true }).fill(code);
  await page.getByRole('button', { name: 'Join room', exact: true }).click();
  await page.getByRole('heading', { level: 1, name: roomName }).waitFor({ state: 'attached' });
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await page.locator('#search').fill('afterglow');
  await page.locator('#search').press('Enter');
  await page.locator('.search-results li').first().waitFor();
  assert.equal(await page.locator('.search-results li').count(), songs.length);
  assert.deepEqual(phone.errors, []);
});

test('Open rooms, Concerts and Games open in an old browser', async (t) => {
  for (const [path, ready] of [
    ['/?view=rooms', '3 open rooms'],
    ['/discord?guildId=123456789012345678', 'Friday crew'],
    ['/games', 'Make it a game night.'],
  ]) {
    const { page, errors, browser } = await openRoom(t, {
      width: 1440,
      height: 900,
      path,
      before: forget,
    });
    await page.getByText(ready, { exact: true }).first().waitFor();
    assert.deepEqual(errors, [], path);
    await browser.close();
  }
});
