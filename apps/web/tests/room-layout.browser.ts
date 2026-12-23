// Where the video, the queue and the buttons are on every screen a room is used on.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  assertPlayerShown,
  code,
  openRoom,
  playerCalls,
  roomName,
  songs,
  videoReady,
} from './room-fixture.ts';

for (const [width, height] of [
  [1440, 900],
  [844, 390],
  [390, 844],
  [320, 568],
])
  test(`the music stays in view while Open rooms is shown at ${width}x${height}`, async (t) => {
    const { page, errors, external, writes } = await openRoom(t, { width, height, host: true });
    await videoReady(page);
    await page.locator('.audio-stage iframe').evaluate((frame) => (frame.dataset.kept = 'yes'));
    await page.getByRole('button', { name: 'Open rooms', exact: true }).click();
    await page.getByRole('heading', { name: 'Open rooms', exact: true }).waitFor();
    await assertPlayerShown(page, 'in the directory');
    // The room waits behind the list. Nothing of it can be pressed or reached by keyboard.
    for (const name of ['Next track', 'TV mode', 'Leave room', 'Queue 6', 'Send a reaction'])
      assert.equal(await page.getByRole('button', { name, exact: true }).count(), 0, name);
    const reached = new Set<string>();
    for (let i = 0; i < 40; i++) {
      await page.keyboard.press('Tab');
      reached.add(
        await page.evaluate(() => {
          const active = document.activeElement as HTMLElement | null;
          return active?.closest('.room-heading, .room-share, .room-side, .local-sync, .transport')
            ? (active.textContent ?? '').trim()
            : '';
        }),
      );
    }
    assert.deepEqual([...reached], ['']);
    // The last room of the list can be scrolled clear of the player.
    const last = page.getByRole('button', { name: /^Join The kitchen disco/ });
    await last.focus();
    await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
    await assertPlayerShown(page, 'after scrolling');
    const link = await page.getByRole('link', { name: 'Discord & concerts' }).boundingBox();
    const dock = await page.locator('.now-playing').boundingBox();
    assert(link && dock);
    assert(
      link.y + link.height <= dock.y || link.x + link.width <= dock.x,
      'the end of the list is not under the player',
    );
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

    await page.getByRole('button', { name: `Back to ${roomName}`, exact: true }).click();
    await page.getByRole('heading', { name: roomName, exact: true }).waitFor();
    assert.equal(new URL(page.url()).searchParams.has('view'), false);
    assert.equal(new URL(page.url()).searchParams.get('room'), code);
    assert.equal(await page.locator('.audio-stage iframe').getAttribute('data-kept'), 'yes');
    assert.equal((await playerCalls(page)).filter((call) => call === 'construct').length, 1);
    assert.equal(
      await page.evaluate(() => document.activeElement?.id),
      'room-player',
      'the keyboard returns to the room as well',
    );
    assert.deepEqual(writes, []);
    assert.deepEqual(external, []);
    assert.deepEqual(errors, []);
  });

test('a room without music shows only the way back while Open rooms is shown', async (t) => {
  const { page, errors } = await openRoom(t, { width: 390, height: 844, empty: true });
  await page.getByRole('heading', { name: roomName, exact: true }).waitFor();
  await page.getByRole('button', { name: 'Open rooms', exact: true }).click();
  await page.getByRole('button', { name: `Back to ${roomName}`, exact: true }).waitFor();
  assert.equal(await page.locator('.empty-stage').isVisible(), false);
  assert.equal(await page.locator('.audio-stage').count(), 0);
  assert.equal(await page.getByText(songs[0].title).count(), 0);
  assert.deepEqual(errors, []);
});
