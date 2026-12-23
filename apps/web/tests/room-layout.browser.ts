// Where the video, the queue and the buttons are on every screen a room is used on.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  assertPlayerShown,
  code,
  guildId,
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

for (const [width, height] of [
  [320, 568],
  [340, 700],
  [360, 740],
  [844, 390],
])
  test(`the player is never smaller than 200 by 200 at ${width}x${height}, also when a song starts`, async (t) => {
    const { page, errors, state } = await openRoom(t, { width, height, host: true, touch: true });
    const small: string[] = [];
    const measure = async (when: string) => {
      const box = await page.locator('.audio-stage').evaluate((stage) => {
        const frame = stage.querySelector('iframe') ?? stage;
        const { width, height } = frame.getBoundingClientRect();
        return { width, height, page: document.documentElement.scrollWidth <= innerWidth };
      });
      assert(box.page, `${when}: the page does not grow sideways`);
      if (box.width < 200 || box.height < 199.5)
        small.push(`${when}: ${Math.round(box.width)}x${Math.round(box.height)}`);
    };
    await page.locator('.audio-stage').waitFor();
    await measure('before the first song');
    await videoReady(page);
    await measure('while a song plays');
    await page.getByRole('button', { name: 'Next track' }).click();
    for (let i = 0; i < 6; i++) {
      await measure(`while the next song starts, ${i}`);
      await page.waitForTimeout(120);
    }
    assert.equal(state.current?.id, songs[1].id);
    await page.goto(new URL(`/discord?guildId=${guildId}`, page.url()).href);
    await page.locator('.audio-stage').waitFor();
    await measure('in a concert');
    assert.deepEqual(small, []);
    assert.deepEqual(errors, []);
  });
