// A television keeps its screen on while nothing plays, and only then.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Page } from 'playwright';
import { code, openRoom, roomName } from './room-fixture.ts';
import { screenAsked, screenHeld, watchScreen } from './screen-fixture.ts';

const before = async (page: Page) => {
  await watchScreen(page);
};
const open = (t: Parameters<typeof openRoom>[0], path: string, empty = false) =>
  openRoom(t, { width: 1920, height: 1080, host: true, path, empty, before });

test('TV mode keeps an empty room on the screen until it is left', async (t) => {
  const { page, state, errors } = await open(t, `/?room=${code}&tv=1`, true);
  await page.getByRole('heading', { level: 1, name: roomName }).waitFor();
  await screenHeld(page, 1);
  // Every answer from the server is a new room. That must not start the time again.
  const reads = state.reads;
  await page.waitForTimeout(3500);
  assert(state.reads > reads, 'the room was read again');
  assert.equal(await screenAsked(page), 1);
  await page.getByRole('button', { name: 'Exit TV mode' }).click();
  await screenHeld(page, 0);
  assert.deepEqual(errors, []);
});

test('TV mode leaves the screen to the video while music plays', async (t) => {
  const { page, state } = await open(t, `/?room=${code}&tv=1`);
  await page.getByRole('heading', { level: 1, name: roomName }).waitFor();
  await page.waitForTimeout(500);
  assert.equal(await screenAsked(page), 0);
  state.playing = false;
  state.version++;
  await screenHeld(page, 1);
  state.playing = true;
  state.version++;
  await screenHeld(page, 0);
});

test('a room outside TV mode and a remote ask for nothing', async (t) => {
  for (const path of [`/?room=${code}`, `/?room=${code}&remote=1`]) {
    const { page, browser } = await open(t, path, true);
    await page.getByRole('heading', { level: 1, name: roomName }).waitFor({ state: 'attached' });
    await page.waitForTimeout(500);
    assert.equal(await screenAsked(page), 0, path);
    await browser.close();
  }
});
