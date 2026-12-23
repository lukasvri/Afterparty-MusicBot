// The Back button of a phone, a browser and a TV remote, and the way back into a room.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Page } from 'playwright';
import {
  code,
  guildId,
  openRoom,
  openRoomTab,
  origin,
  playerCalls,
  roomName,
  videoReady,
} from './room-fixture.ts';

const at = (page: Page) => page.url().slice(origin.length);
const mark = (page: Page) =>
  page.evaluate(() => {
    const frame = document.querySelector('.audio-stage iframe') as HTMLElement;
    frame.dataset.marked = 'yes';
  });
/** The same player element still plays, and nothing was loaded again. */
async function untouched(page: Page, calls: string[]) {
  assert.equal(await page.locator('.audio-stage iframe[data-marked="yes"]').count(), 1);
  assert.deepEqual(await playerCalls(page), calls);
}

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const) {
  test(`Back closes Open rooms and TV mode, and the music goes on, at ${width}px`, async (t) => {
    const { page, errors } = await openRoom(t, { width, height, host: true, touch: width < 900 });
    await videoReady(page);
    await mark(page);
    const calls = await playerCalls(page);
    const length = () => page.evaluate(() => history.length);
    const start = await length();

    await openRoomTab(page);
    await page.getByRole('button', { name: 'Open rooms', exact: true }).click();
    await page.getByRole('heading', { name: 'Open rooms', exact: true }).waitFor();
    await page.waitForURL((url) => url.searchParams.get('view') === 'rooms');
    await page.goBack();
    await page
      .getByRole('heading', { name: 'Open rooms', exact: true })
      .waitFor({ state: 'hidden' });
    assert.equal(at(page), `/?room=${code}`);
    await untouched(page, calls);
    await page.goForward();
    await page.getByRole('heading', { name: 'Open rooms', exact: true }).waitFor();
    await untouched(page, calls);
    // The button does the same as Back, so the entries do not pile up.
    await page.getByRole('button', { name: `Back to ${roomName}` }).click();
    await page.waitForURL(`${origin}/?room=${code}`);
    assert.equal(await length(), start + 1);

    await openRoomTab(page);
    await page.getByRole('button', { name: 'TV mode', exact: true }).click();
    await page.getByRole('button', { name: 'Exit TV mode', exact: true }).waitFor();
    await page.waitForURL((url) => url.searchParams.get('tv') === '1');
    await page.waitForFunction(() => document.fullscreenElement);
    await page.goBack();
    await page.waitForFunction(() => !document.fullscreenElement);
    await page
      .getByRole('button', { name: 'Exit TV mode', exact: true })
      .waitFor({ state: 'hidden' });
    assert.equal(at(page), `/?room=${code}`);
    await untouched(page, calls);
    await page.goForward();
    await page.getByRole('button', { name: 'Exit TV mode', exact: true }).click();
    await page.waitForURL(`${origin}/?room=${code}`);
    assert.equal(await length(), start + 1);
    await untouched(page, calls);
    assert.deepEqual(errors, []);
  });

  test(`Back from a room leads to the start page, which leads into it again, at ${width}px`, async (t) => {
    const { page, errors, writes } = await openRoom(t, {
      width,
      height,
      touch: width < 900,
      path: '/',
    });
    assert.equal(await page.getByRole('region', { name: 'Your rooms' }).count(), 0);
    const reads = await page.evaluate(() => performance.getEntriesByType('resource').length);
    assert(reads > 0);
    await page.getByLabel('Room code').fill(code);
    await page.getByRole('button', { name: 'Join room', exact: true }).click();
    await videoReady(page);
    await page.waitForURL(`${origin}/?room=${code}`);
    await page.goBack();
    const rooms = page.getByRole('region', { name: 'Your rooms' });
    await rooms.waitFor();
    assert.equal(at(page), '/');
    assert.equal(await page.locator('.audio-stage').count(), 0);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await rooms.getByRole('button', { name: `Return to ${roomName}` }).click();
    await page.locator('.audio-stage iframe').waitFor();
    await page.waitForURL(`${origin}/?room=${code}`);
    await page.goBack();
    await rooms.waitFor();
    // Forward is a way back too.
    await page.goForward();
    await page.locator('.audio-stage iframe').waitFor();
    await openRoomTab(page);
    await page.getByRole('button', { name: 'Leave room', exact: true }).click();
    await rooms.waitFor();
    await page.waitForURL(`${origin}/`);
    await rooms.getByRole('button', { name: `Remove ${roomName} from this list` }).click();
    await rooms.waitFor({ state: 'detached' });
    await page.reload();
    await page.getByRole('heading', { name: 'Start something good' }).waitFor();
    assert.equal(await rooms.count(), 0);
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
  });
}

test('a room that has ended leaves the list, and the start page asks no server about it', async (t) => {
  const { page, state } = await openRoom(t, { width: 1440, height: 900 });
  await videoReady(page);
  await page.getByRole('button', { name: 'Leave room', exact: true }).click();
  const back = page.getByRole('button', { name: `Return to ${roomName}` });
  await back.waitFor();
  const reads = state.reads;
  await page.waitForTimeout(1500);
  assert.equal(state.reads, reads, 'nothing is asked before the press');
  state.gone = true;
  await back.click();
  await page.getByText('The room has ended.').waitFor();
  await page.waitForFunction(() => localStorage.getItem('afterparty-recent-rooms') === '[]');
});

test('a private key never reaches an entry of the history, and a reload keeps TV mode', async (t) => {
  const key = 'c'.repeat(64);
  const seen: string[] = [];
  const { page, errors } = await openRoom(t, {
    width: 1280,
    height: 720,
    path: `/?room=${code}#access=${key}`,
    before: async (page) => {
      await page.exposeFunction('noteAddress', (address: string) => void seen.push(address));
      await page.addInitScript(() => {
        if (window !== window.top) return;
        for (const name of ['pushState', 'replaceState'] as const) {
          const write = history[name];
          history[name] = function (state, unused, url) {
            const note = (window as unknown as { noteAddress: (value: string) => void })
              .noteAddress;
            note(`${JSON.stringify(state)} ${String(url)}`);
            return write.call(this, state, unused, url);
          };
        }
      });
    },
  });
  await videoReady(page);
  await page.getByRole('button', { name: 'TV mode', exact: true }).click();
  await page.waitForURL((url) => url.searchParams.get('tv') === '1');
  await page.reload();
  await page.getByRole('button', { name: 'Exit TV mode', exact: true }).waitFor();
  await page.goBack();
  await page.getByRole('button', { name: 'TV mode', exact: true }).waitFor();
  await page.locator('.audio-stage iframe').waitFor();
  assert.equal(at(page), `/?room=${code}`);
  assert(seen.length >= 2);
  assert.deepEqual(
    seen.filter((address) => address.includes(key)),
    [],
  );
  assert.deepEqual(errors, []);
});

test('opening a link straight into TV mode adds nothing to the history', async (t) => {
  const { page } = await openRoom(t, { width: 1280, height: 720, path: `/?room=${code}&tv=1` });
  const length = await page.evaluate(() => history.length);
  await page.getByRole('button', { name: 'Exit TV mode', exact: true }).click();
  await page.waitForURL(`${origin}/?room=${code}`);
  assert.equal(await page.evaluate(() => history.length), length);
});

test('Back closes the TV view of a concert too', async (t) => {
  const path = `/discord?guildId=${guildId}`;
  const { page, errors } = await openRoom(t, { width: 1280, height: 720, path });
  await page.getByRole('button', { name: 'Enable room audio' }).click();
  await page.locator('.audio-stage iframe').waitFor();
  await mark(page);
  await page.getByRole('button', { name: 'TV mode', exact: true }).click();
  await page.waitForURL((url) => url.searchParams.get('tv') === '1');
  await page.goBack();
  await page.getByRole('button', { name: 'TV mode', exact: true }).waitFor();
  assert.equal(at(page), path);
  assert.equal(await page.locator('.audio-stage iframe[data-marked="yes"]').count(), 1);
  assert.deepEqual(errors, []);
});

const heading = (page: Page) => page.getByRole('heading', { name: 'Open rooms', exact: true });
const startPage = (page: Page) => page.getByRole('button', { name: 'Create private room' });

for (const name of ['Music', 'Afterparty home'])
  test(`${name} leads from Open rooms to the start page, or for Music to the room`, async (t) => {
    const { page, errors } = await openRoom(t, { width: 1440, height: 900, path: '/' });
    const link = page.getByRole('link', { name, exact: true });
    await startPage(page).waitFor();
    await page.getByRole('button', { name: 'Open rooms', exact: true }).click();
    await heading(page).waitFor();
    await page.waitForURL((url) => url.searchParams.get('view') === 'rooms');
    await link.click();
    await startPage(page).waitFor();
    await page.waitForURL(`${origin}/`);
    assert.equal(await heading(page).count(), 0);

    await page.getByLabel('Room code').fill(code);
    await page.getByRole('button', { name: 'Join room', exact: true }).click();
    await videoReady(page);
    await page.waitForURL(`${origin}/?room=${code}`);
    await mark(page);
    const calls = await playerCalls(page);
    await page.getByRole('button', { name: 'Open rooms', exact: true }).click();
    await heading(page).waitFor();
    await page.waitForURL((url) => url.searchParams.get('view') === 'rooms');
    await link.click();
    await heading(page).waitFor({ state: 'detached' });
    if (name === 'Music') {
      await page.waitForURL(`${origin}/?room=${code}`);
      await untouched(page, calls);
    } else {
      await startPage(page).waitFor();
      await page.waitForURL(`${origin}/`);
      assert.equal(await page.locator('.audio-stage').count(), 0);
    }
    assert.deepEqual(errors, []);
  });

test('Back closes a video that fills the page where the browser has no full screen', async (t) => {
  const { page, errors } = await openRoom(t, {
    width: 390,
    height: 844,
    touch: true,
    before: async (page) => {
      await page.addInitScript(() => {
        for (const name of ['requestFullscreen', 'webkitRequestFullscreen'])
          Reflect.deleteProperty(Element.prototype, name);
      });
    },
  });
  await videoReady(page);
  await mark(page);
  const calls = await playerCalls(page);
  await openRoomTab(page);
  await page.getByRole('button', { name: 'TV mode', exact: true }).click();
  await page.waitForURL((url) => url.searchParams.get('tv') === '1');
  await page.getByRole('button', { name: 'Video only', exact: true }).click();
  await page.locator('.audio-stage.fullscreen-fallback').waitFor();
  await page.goBack();
  await page
    .getByRole('button', { name: 'Exit TV mode', exact: true })
    .waitFor({ state: 'hidden' });
  assert.equal(at(page), `/?room=${code}`);
  await page.locator('.audio-stage.fullscreen-fallback').waitFor({ state: 'detached' });
  assert.equal(await page.getByRole('button', { name: 'Exit fullscreen' }).count(), 0);
  await untouched(page, calls);
  assert.deepEqual(errors, []);
});

for (const path of ['/', `/?room=${code}`])
  test(`Back from another page opens Open rooms again, as the address says, from ${path}`, async (t) => {
    const { page, errors } = await openRoom(t, { width: 1440, height: 900, path });
    const inRoom = path !== '/';
    if (inRoom) await videoReady(page);
    else await startPage(page).waitFor();
    await page.getByRole('button', { name: 'Open rooms', exact: true }).click();
    await heading(page).waitFor();
    await page.waitForURL((url) => url.searchParams.get('view') === 'rooms');
    const listed = at(page);
    await page.getByRole('link', { name: 'Games', exact: true }).click();
    await page.waitForURL((url) => url.pathname === '/games');
    await heading(page).waitFor({ state: 'detached' });
    await page.goBack();
    await page.waitForURL(origin + listed);
    await heading(page).waitFor();
    if (inRoom) await page.getByRole('button', { name: `Back to ${roomName}` }).waitFor();
    assert.equal(await startPage(page).count(), 0);
    // The next Back closes the list.
    await page.goBack();
    await page.waitForURL(origin + path);
    await heading(page).waitFor({ state: 'detached' });
    if (inRoom) await page.locator('.audio-stage iframe').waitFor();
    else await startPage(page).waitFor();
    assert.deepEqual(errors, []);
  });
