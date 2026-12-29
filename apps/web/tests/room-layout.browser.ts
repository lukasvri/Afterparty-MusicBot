// Where the video, the queue and the buttons are on every screen a room is used on.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Page } from 'playwright';
import {
  assertPlayerShown,
  code,
  guildId,
  openRoom,
  openRoomTab,
  origin,
  playerBox,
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
    await openRoomTab(page);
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
          return active?.closest('.room-heading, .room-share, .room-side, .song-line, .transport')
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
      'room',
      'the keyboard returns to the room as well',
    );
    assert.deepEqual(writes, []);
    assert.deepEqual(external, []);
    assert.deepEqual(errors, []);
  });

for (const [width, height, keyboard] of [
  [360, 740, 360],
  [320, 480, 0],
] as const)
  test(`the rooms that were found are not under the player at ${width}x${height - keyboard}`, async (t) => {
    const { page, errors } = await openRoom(t, { width, height, touch: true });
    await videoReady(page);
    await page.locator('.audio-stage iframe').evaluate((frame) => (frame.dataset.kept = 'yes'));
    const calls = await playerCalls(page);
    await openRoomTab(page);
    await page.getByRole('button', { name: 'Open rooms', exact: true }).click();
    const field = page.getByRole('searchbox', { name: 'Find an open room' });
    await field.fill('r');
    // An Android keyboard makes the window itself smaller.
    if (keyboard) {
      await assertPlayerShown(page, 'before the keyboard');
      await page.setViewportSize({ width, height: height - keyboard });
    }
    const dock = await page.locator('.now-playing').boundingBox();
    assert(dock && dock.x >= 0 && dock.x + dock.width <= width, JSON.stringify(dock));
    await field.evaluate((node) => node.scrollIntoView({ block: 'start' }));
    const covered = (name: RegExp) =>
      page.getByRole('button', { name }).evaluate((node) => {
        node.scrollIntoView({ block: 'nearest' });
        const { left, top, width, height } = node.getBoundingClientRect();
        return !node.contains(document.elementFromPoint(left + width / 2, top + height / 2));
      });
    assert.equal(await covered(/^Join Rooftop after dark/), false, 'the first room can be pressed');
    // The video waits after the list, whole, with the way back beneath it.
    await page.locator('.audio-stage').evaluate((node) => node.scrollIntoView({ block: 'start' }));
    await assertPlayerShown(page, 'after the list');
    assert.equal(await covered(/^Back to /), false);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (keyboard) {
      await page.setViewportSize({ width, height });
      await assertPlayerShown(page, 'after the keyboard');
    }
    assert.equal(await page.locator('.audio-stage iframe').getAttribute('data-kept'), 'yes');
    assert.deepEqual(await playerCalls(page), calls);
    assert.deepEqual(errors, []);
  });

test('a room without music shows only the way back while Open rooms is shown', async (t) => {
  const { page, errors } = await openRoom(t, { width: 390, height: 844, empty: true });
  await page.getByRole('heading', { name: roomName, exact: true }).waitFor();
  await openRoomTab(page);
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

const tab = (page: Page, name: RegExp | string) =>
  page
    .getByRole('navigation', { name: 'Music workspace', exact: true })
    .getByRole('button', { name, exact: true });

for (const [width, height] of [
  [320, 568],
  [360, 740],
  [390, 844],
  [430, 932],
  [844, 390],
  [932, 430],
])
  test(`a phone keeps the video in view while the tabs change at ${width}x${height}`, async (t) => {
    const { page, errors, writes } = await openRoom(t, { width, height, touch: true });
    await videoReady(page);
    const panels = {
      queue: page.getByRole('heading', { name: 'Up next', exact: true }),
      search: page.getByRole('textbox', { name: 'Search songs or artists' }),
      library: page.getByRole('region', { name: 'Your music library', exact: true }),
      room: page.getByRole('button', { name: /^Invite friends/ }),
    };
    const shown = async () => {
      const visible: string[] = [];
      for (const [name, panel] of Object.entries(panels))
        if (await panel.isVisible()) visible.push(name);
      return visible.join();
    };
    /** To the end and back, as a thumb would. The video and the tabs stay where they are. */
    const scrollThrough = async (when: string) => {
      const view = page.locator('.room-view');
      const before = await assertPlayerShown(page, when);
      const end = await view.evaluate((node) => {
        node.scrollTop = node.scrollHeight;
        return node.scrollTop;
      });
      const after = await assertPlayerShown(page, `${when}, scrolled`);
      assert(Math.abs(after.top - before.top) < 1, `${when}: the video does not move`);
      const bar = await page.getByRole('navigation', { name: 'Music workspace' }).boundingBox();
      assert(bar && Math.abs(bar.y + bar.height - height) < 1, `${when}: tabs at the bottom`);
      for (const button of await page.locator('.workspace-nav button').all()) {
        const box = await button.boundingBox();
        assert(box && box.width >= 44 && box.height >= 44);
      }
      return end;
    };
    assert.equal(await shown(), 'queue');
    await scrollThrough('queue');
    const kept = await page.locator('.room-view').evaluate((node) => node.scrollTop);
    // The song that plays is named on every tab.
    const song = page.locator('.playback-footer').getByText(songs[0].title, { exact: true });
    assert(await song.isVisible());

    await tab(page, 'Search').click();
    assert.equal(await shown(), 'search');
    await panels.search.fill('night');
    await page.keyboard.press('Enter');
    await page.getByRole('status').filter({ hasText: '7 results' }).waitFor();
    await scrollThrough('search');
    assert(await song.isVisible());

    await tab(page, 'Library & playlists').click();
    await panels.library.waitFor();
    assert.equal(await shown(), 'library');
    const playlist = page.getByLabel('Playlist link', { exact: true });
    await playlist.fill('https://www.youtube.com/playlist?list=PL1234567890123456789');
    await scrollThrough('library');

    await tab(page, 'Room').click();
    assert.equal(await shown(), 'room');
    await scrollThrough('room');
    assert(await page.getByRole('heading', { name: roomName, exact: true }).isVisible());
    assert(await page.getByRole('button', { name: 'Reactions', exact: true }).isVisible());
    assert(await page.getByRole('button', { name: 'Leave room', exact: true }).isVisible());

    await tab(page, /^Queue/).click();
    assert.equal(await shown(), 'queue');
    assert.equal(
      await page.locator('.room-view').evaluate((node) => node.scrollTop),
      kept,
      'each tab keeps its own place',
    );
    await tab(page, 'Search').click();
    assert.equal(await panels.search.inputValue(), 'night');
    assert.equal(
      await playlist.inputValue(),
      'https://www.youtube.com/playlist?list=PL1234567890123456789',
    );
    // The rest of the website is one tab away.
    await tab(page, 'Room').click();
    await page.getByRole('button', { name: 'Open rooms', exact: true }).click();
    await assertPlayerShown(page, 'in the directory');
    await page.getByRole('button', { name: `Back to ${roomName}` }).click();
    await assertPlayerShown(page, 'back in the room');
    assert.equal((await playerCalls(page)).filter((call) => call === 'construct').length, 1);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
  });

for (const [width, height, safari] of [
  [390, 844, true],
  [390, 844, false],
  [320, 568, true],
  [320, 568, false],
] as const)
  test(`the video stays above the ${safari ? 'Safari' : 'Android'} keyboard at ${width}x${height}`, async (t) => {
    const keyboard = height > 600 ? 336 : 250;
    const { page, errors } = await openRoom(t, {
      width,
      height,
      touch: true,
      before: async (page) => {
        // Safari keeps the window and moves the page behind its keyboard.
        if (safari)
          await page.addInitScript(() => {
            class Visible extends EventTarget {
              keyboard = 0;
              offsetTop = 0;
              scale = 1;
              get height() {
                return innerHeight - this.keyboard;
              }
            }
            Object.defineProperty(window, 'visualViewport', { value: new Visible() });
          });
      },
    });
    await videoReady(page);
    await tab(page, 'Search').click();
    const input = page.getByRole('textbox', { name: 'Search songs or artists' });
    await input.fill('night');
    await page.keyboard.press('Enter');
    await page.getByRole('status').filter({ hasText: '7 results' }).waitFor();
    const top = safari ? 120 : 0;
    if (safari)
      await page.evaluate(
        ([keyboard, offsetTop]) => {
          Object.assign(window.visualViewport!, { keyboard, offsetTop });
          window.visualViewport!.dispatchEvent(new Event('resize'));
          window.visualViewport!.dispatchEvent(new Event('scroll'));
        },
        [keyboard, top],
      );
    else await page.setViewportSize({ width, height: height - keyboard });
    await page.locator('.room-view.typing').waitFor();
    const player = await playerBox(page);
    assert(player && Math.abs(player.top - top) < 1, `the video starts at ${top}`);
    assert(player.width >= 200 && player.height >= 199.5);
    assert.equal(player.covered, 0);
    const field = await input.boundingBox();
    assert(field && field.y >= player.bottom, 'the text is below the video');
    assert(field.y + field.height <= top + height - keyboard, 'and above the keyboard');
    // The results scroll beneath the video, down to the last one.
    const last = page.getByRole('button', { name: `Add ${songs[6].title} to queue` });
    await last.evaluate((node) => node.scrollIntoView({ block: 'nearest' }));
    const box = await last.boundingBox();
    assert(box && box.y + box.height <= top + height - keyboard && box.y >= player.bottom);
    assert.equal((await playerBox(page))?.covered, 0);
    assert.deepEqual(errors, []);
  });

for (const [width, height] of [
  [3840, 2160],
  [2560, 1440],
  [1920, 1080],
  [1536, 864],
  [1280, 720],
  [960, 540],
] as const)
  for (const view of ['guest', 'host', 'concert'] as const)
    test(`the TV is readable from the sofa at ${width}x${height} for a ${view}`, async (t) => {
      const concert = view === 'concert';
      const { page, errors, external } = await openRoom(t, {
        width,
        height,
        host: view === 'host',
        path: concert ? `/discord?guildId=${guildId}` : `/?room=${code}&tv=1`,
      });
      if (concert) {
        await page.getByRole('button', { name: 'Enable room audio' }).click();
        await page.getByRole('button', { name: 'TV mode', exact: true }).click();
      }
      await page.getByRole('region', { name: 'Up next' }).waitFor();
      await page.getByAltText('QR code to join this listening room').waitFor();
      await page.locator('.audio-stage iframe').waitFor();
      await page.evaluate(() => document.fonts.ready);
      const seen = await page.evaluate(() => {
        const rect = (selector: string) => {
          const { x, y, width, height, right, bottom } = document
            .querySelector(selector)!
            .getBoundingClientRect();
          return { x, y, width, height, right, bottom };
        };
        const area = document.querySelector('.tv-next ol')!.getBoundingClientRect();
        const rows = [...document.querySelectorAll('.tv-next li')].map((row) => {
          const box = row.getBoundingClientRect();
          return { shown: box.left < area.right, whole: box.bottom <= area.bottom + 1 };
        });
        // Every piece of text somebody can see, with its size.
        const texts: { text: string; size: number }[] = [];
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const owner = node.parentElement!;
          const range = document.createRange();
          range.selectNodeContents(node);
          const box = range.getBoundingClientRect();
          if (!node.textContent!.trim() || box.width < 2 || box.height < 2) continue;
          if (owner.closest('.sr-only, .skip-link, script, style')) continue;
          if (owner.closest('.tv-next') && box.left >= area.right) continue;
          if (!owner.checkVisibility({ visibilityProperty: true })) continue;
          const outer = owner.getBoundingClientRect();
          if (outer.width < 2 || outer.right < 0 || outer.top >= innerHeight) continue;
          texts.push({
            text: node.textContent!.trim(),
            size: parseFloat(getComputedStyle(owner).fontSize),
          });
        }
        const stage = document.querySelector('.audio-stage')!;
        const video = stage.getBoundingClientRect();
        const covered: string[] = [];
        for (let column = 0; column <= 10; column++)
          for (let row = 0; row <= 10; row++) {
            const top = document.elementFromPoint(
              // Clear of the rounded corners.
              video.left + video.width * (0.02 + 0.096 * column),
              video.top + video.height * (0.02 + 0.096 * row),
            );
            if (!top || !stage.contains(top)) covered.push(top?.className ?? 'nothing');
          }
        return {
          rows,
          texts,
          covered,
          video: rect('.audio-stage'),
          qr: rect('.invitation img'),
          progress: rect('.song-progress'),
          actions: rect('.page-actions'),
          scrollWidth: document.documentElement.scrollWidth,
          scrollHeight: document.documentElement.scrollHeight,
        };
      });
      assert(seen.scrollWidth <= width && seen.scrollHeight <= height, 'nobody scrolls on a TV');
      const shown = seen.rows.filter((row) => row.shown);
      assert(shown.length >= 3, `three next songs, not ${shown.length}`);
      assert(
        shown.every((row) => row.whole),
        'no song is cut in half',
      );
      const small = seen.texts.filter(({ size }) => size < height * 0.022);
      assert.deepEqual(small, [], 'text is at least 2.2% of the height');
      assert(seen.video.width >= width * 0.7, `the video is ${seen.video.width} wide`);
      assert(seen.video.width >= 200 && seen.video.height >= 200);
      assert.deepEqual(seen.covered, [], 'nothing lies over the player');
      assert(seen.qr.height >= height * 0.2, 'the code can be scanned from the sofa');
      assert(seen.progress.bottom <= height);
      assert(
        seen.actions.y >= seen.video.bottom && seen.actions.right <= seen.qr.x,
        'the buttons stand below the video',
      );
      assert.equal(await page.getByText('DISCORD1').count(), 0);
      assert.equal(await page.getByText('Following the shared clock').isVisible(), false);
      assert.deepEqual(errors, []);
      assert.deepEqual(external, []);
    });

for (const [width, height, view] of [
  [1920, 1080, 'room'],
  [1440, 900, 'room'],
  [390, 844, 'room'],
  [320, 568, 'room'],
  [844, 390, 'room'],
  [1440, 900, 'concert'],
  [390, 844, 'concert'],
] as const)
  test(`inviting leaves the ${view}'s video where it is at ${width}x${height}`, async (t) => {
    const phone = width < 900;
    const { page, errors, external } = await openRoom(t, {
      width,
      height,
      host: true,
      touch: phone,
      path: view === 'concert' ? `/discord?guildId=${guildId}` : `/?room=${code}`,
    });
    await page.evaluate(() => {
      const shared: unknown[] = [];
      Object.assign(window, { __shared: shared });
      Object.defineProperty(navigator, 'share', {
        configurable: true,
        value: async (data: unknown) => void shared.push(data),
      });
    });
    if (view === 'room') await openRoomTab(page);
    const stage = page.locator('.audio-stage');
    await stage.waitFor();
    // Counted from the top of the page, because a concert on a phone scrolls as a page.
    const place = () =>
      stage.evaluate((node) => {
        const { x, y, width, height } = node.getBoundingClientRect();
        return [x, y + scrollY, width, height].map(Math.round);
      });
    const before = await place();
    const invite = page.getByRole('button', { name: /^Invite/ });
    await invite.click();
    const panel = page.getByRole('region', { name: 'Room invitation' });
    await panel.getByAltText('QR code to join this listening room').waitFor();
    assert.deepEqual(await place(), before, 'the video does not move');
    const overlap = await panel.evaluate((node) => {
      const a = node.getBoundingClientRect();
      const b = document.querySelector('.audio-stage')!.getBoundingClientRect();
      return (
        a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1
      );
    });
    assert.equal(overlap, false, 'the panel stands beside or below the video');
    const share = panel.getByRole('button', { name: 'Share', exact: true });
    assert(await share.evaluate((node) => node === document.activeElement), 'Share has the focus');
    const box = (await share.boundingBox())!;
    assert(box.y >= 0 && box.y + box.height <= height, 'Share is on the screen');
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await share.click();
    assert.deepEqual(
      await page.evaluate(() => (window as unknown as { __shared: unknown[] }).__shared),
      [
        {
          url:
            view === 'concert' ? `${origin}/discord?guildId=${guildId}` : `${origin}/?room=${code}`,
        },
      ],
      'only the public link is shared',
    );
    await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'hidden' });
    assert(
      await invite.evaluate((node) => node === document.activeElement),
      'Invite has the focus',
    );
    assert.deepEqual(await place(), before);
    await invite.click();
    await panel.getByRole('button', { name: 'Close invitation' }).click();
    await panel.waitFor({ state: 'hidden' });
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
  });

for (const [width, height, bars] of [
  [390, 745, 81],
  [375, 667, 114],
  [320, 568, 80],
  [844, 390, 50],
] as const)
  test(`the invitation stays on the screen above a phone's own bars at ${width}x${height - bars}`, async (t) => {
    const { page, errors } = await openRoom(t, {
      width,
      height,
      touch: true,
      before: async (page) => {
        await page.addInitScript((bars) => {
          // The bars of a phone's browser take space that 100vh still counts, while fixed
          // parts end where the bars begin. A transform makes the page do the same here.
          class Visible extends EventTarget {
            offsetTop = 0;
            scale = 1;
            get height() {
              return innerHeight - bars;
            }
          }
          Object.defineProperty(window, 'visualViewport', { value: new Visible() });
          addEventListener('DOMContentLoaded', () =>
            Object.assign(document.body.style, {
              transform: 'translateX(0)',
              height: `${innerHeight - bars}px`,
              minHeight: '0',
              overflow: 'hidden',
            }),
          );
        }, bars);
      },
    });
    await videoReady(page);
    await openRoomTab(page);
    const invite = page.getByRole('button', { name: /^Invite/ });
    await invite.click();
    const panel = page.getByRole('region', { name: 'Room invitation' });
    await panel.getByAltText('QR code to join this listening room').waitFor();
    const sheet = await page.locator('.invite-panel').boundingBox();
    const video = await playerBox(page);
    const close = panel.getByRole('button', { name: 'Close invitation' });
    const button = await close.boundingBox();
    assert(sheet && video && button);
    assert(
      Math.abs(sheet.y + sheet.height - (height - bars)) < 1,
      `ends at ${sheet.y + sheet.height}`,
    );
    assert(button.y >= 0 && button.y + button.height <= height - bars, `Close is at ${button.y}`);
    assert.equal(video.covered, 0);
    assert(sheet.y >= video.bottom || sheet.x >= video.right - 1, 'the sheet is off the video');
    await close.click();
    await panel.waitFor({ state: 'hidden' });
    assert.deepEqual(errors, []);
  });

for (const [width, height, host] of [
  [390, 844, false],
  [390, 844, true],
  [320, 568, true],
  [844, 390, false],
  [1440, 900, true],
] as const)
  test(`the code on a TV opens a remote without a video at ${width}x${height} for a ${host ? 'host' : 'guest'}`, async (t) => {
    const { page, errors, external, writes } = await openRoom(t, {
      width,
      height,
      host,
      live: true,
      touch: width < 900,
      path: `/?room=${code}&remote=1`,
    });
    const stream = (lead = '') => `stream?room=${code}${lead}`;
    await page.waitForFunction(() =>
      (window as unknown as { __player: string[] }).__player.some((call) => /^stream/.test(call)),
    );
    // The queue comes first, and the row about the video is small.
    await page.getByRole('heading', { name: 'Up next' }).waitFor();
    const watch = page.getByRole('button', { name: 'Watch here too', exact: true });
    const row = (await watch.boundingBox())!;
    assert(row.y >= 0 && row.y + row.height <= height && row.height >= 44, 'the button is in view');
    if (width < 900) {
      const first = (await page.locator('.queue-list li').first().boundingBox())!;
      assert(first.y + first.height <= height - 60, 'the next song is on the first screen');
    }
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.getByRole('button', { name: /^Search/ }).click();
    await page.locator('#search').fill('late hours');
    await page.locator('#search').press('Enter');
    await page
      .getByRole('button', { name: /^Add .* to queue$/ })
      .first()
      .click();
    for (let tries = 0; !writes.length && tries < 50; tries++) await page.waitForTimeout(50);
    assert.equal(writes[0].action, 'add');
    assert.equal(await page.locator('iframe').count(), 0);
    assert.deepEqual(await playerCalls(page), [stream('&lead=0')], 'nothing of the player starts');
    assert.deepEqual(external, [], 'nothing is asked of YouTube');
    const pause = page.getByRole('button', { name: 'Pause for everyone', exact: true });
    assert.equal(await pause.count(), host ? 1 : 0);
    if (host) {
      await pause.click();
      await page.getByRole('button', { name: 'Play for everyone', exact: true }).click();
      await pause.waitFor();
      assert.deepEqual(
        writes.slice(1).map(({ action }) => action),
        ['pause', 'play'],
      );
    }
    await watch.click();
    await assertPlayerShown(page, 'after the press');
    await videoReady(page);
    const calls = await playerCalls(page);
    assert.deepEqual(calls.slice(0, 3), [stream('&lead=0'), stream(), 'construct']);
    assert.equal(calls.filter((call) => call === 'construct').length, 1);
    assert.equal(new URL(page.url()).search, `?room=${code}`, 'a reload plays as usual');
    assert.equal(await watch.count(), 0);
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
  });

test('a guest sees how many skip votes the room needs', async (t) => {
  const { page, writes, errors } = await openRoom(t, { width: 1280, height: 720 });
  await page.getByRole('button', { name: 'Vote to skip (0 of 3)', exact: true }).click();
  await page.getByRole('button', { name: 'Vote to skip (1 of 2)', exact: true }).waitFor();
  assert.deepEqual(
    writes.map((body) => body.action),
    ['skip-vote'],
  );
  assert.deepEqual(errors, []);
});

test('the TV shows the code of the remote, and Invite friends the ordinary one', async (t) => {
  const { page } = await openRoom(t, { width: 1280, height: 720, path: `/?room=${code}&tv=1` });
  await page.getByAltText('QR code to join this listening room').waitFor();
  const scanned = () => page.locator('.qr').getAttribute('data-link');
  assert.equal(await scanned(), `${origin}/?room=${code}&remote=1`);
  await page.getByRole('button', { name: 'Exit TV mode' }).click();
  await page.getByRole('button', { name: /^Invite/ }).click();
  await page.getByAltText('QR code to join this listening room').waitFor();
  assert.equal(await scanned(), `${origin}/?room=${code}`);
});

test('the rows that stay keep their place and an open menu when a song leaves the queue', async (t) => {
  const { page, errors, state } = await openRoom(t, { width: 1440, height: 900, host: true });
  const rows = page.locator('.queue-list > li');
  await rows.nth(5).waitFor();
  const third = state.queue[2].title;
  await page.getByLabel(`Track options for ${third}`).click();
  await rows.evaluateAll((nodes) =>
    nodes.forEach((node, index) => ((node as HTMLElement).dataset.before = String(index))),
  );
  state.queue = state.queue.slice(1);
  state.version++;
  await page.waitForFunction(() => document.querySelectorAll('.queue-list > li').length === 5);
  assert.deepEqual(
    await rows.evaluateAll((nodes) => nodes.map((node) => (node as HTMLElement).dataset.before)),
    ['1', '2', '3', '4', '5'],
  );
  assert.equal(await page.getByRole('group', { name: `Actions for ${third}` }).isVisible(), true);
  assert.deepEqual(errors, []);
});

test('the pictures of the next songs on a TV are not drawn again when the first one starts', async (t) => {
  const { page, state } = await openRoom(t, {
    width: 1280,
    height: 720,
    path: `/?room=${code}&tv=1`,
  });
  const rows = page.locator('.tv-next li');
  await rows.nth(4).waitFor();
  await rows.evaluateAll((nodes) =>
    nodes.forEach((node, index) => ((node as HTMLElement).dataset.before = String(index))),
  );
  const next = state.queue[1].title;
  [state.current, ...state.queue] = state.queue;
  state.version++;
  await rows.first().filter({ hasText: next }).waitFor();
  assert.deepEqual(
    await rows.evaluateAll((nodes) =>
      nodes.map((node) => (node as HTMLElement).dataset.before ?? 'new'),
    ),
    ['1', '2', '3', '4', 'new'],
  );
});

test('a wide screen has the same four tabs, and each shows only its own', async (t) => {
  const { page, errors } = await openRoom(t, { width: 1440, height: 900, host: true });
  await videoReady(page);
  const panels = {
    'Queue 6': page.getByRole('heading', { name: 'Up next', exact: true }),
    Search: page.getByRole('textbox', { name: 'Search songs or artists' }),
    'Library & playlists': page.getByRole('region', { name: 'Your music library', exact: true }),
    Room: page.getByRole('heading', { name: 'This device', exact: true }),
  };
  const before = await playerBox(page);
  for (const name of Object.keys(panels)) {
    await tab(page, name).click();
    await panels[name as keyof typeof panels].waitFor();
    for (const [other, panel] of Object.entries(panels))
      assert.equal(await panel.isVisible(), other === name, `${other} while ${name} is open`);
    assert.deepEqual(await playerBox(page), before, `${name}: the video does not move`);
  }
  for (const name of ['Music', 'People', 'Shared moments', 'This device'])
    assert(await page.getByRole('heading', { name, exact: true }).isVisible(), name);
  assert.deepEqual(errors, []);
});

for (const [width, height] of [
  [1440, 900],
  [390, 844],
  [844, 340],
  [667, 331],
])
  test(`reactions fly around the video and never in front of it at ${width}x${height}`, async (t) => {
    const touch = width < 900;
    const { page, errors } = await openRoom(t, { width, height, host: true, touch });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await videoReady(page);
    // Every way a reaction can take, one after another.
    await page.evaluate(() => {
      let count = 0;
      crypto.randomUUID = () =>
        `0032000${count % 5}-0000-4000-8000-${String(count++).padStart(12, '0')}`;
    });
    if (touch) await page.getByRole('button', { name: 'Reactions', exact: true }).click();
    for (const button of await page
      .getByRole('group', { name: 'Send a reaction' })
      .getByRole('button')
      .all()) {
      const box = (await button.boundingBox())!;
      assert(box.width >= 44 && box.y + box.height <= height, 'every reaction can be pressed');
    }
    const video = (await playerBox(page))!;
    // Inside its rounded corners.
    const clip = {
      x: video.left + 16,
      y: video.top + 16,
      width: video.width - 32,
      height: Math.min(video.height, height - video.top) - 32,
    };
    const picture = await page.screenshot({ clip });
    // They pass quickly, so every frame is looked at.
    await page.evaluate((box) => {
      const seen = window as unknown as { __behind: number };
      seen.__behind = 0;
      const look = () => {
        for (const node of document.querySelectorAll('.reaction-sky span')) {
          const { left, right, top, bottom } = node.getBoundingClientRect();
          if (
            left < box.x + box.width &&
            right > box.x &&
            top < box.y + box.height &&
            bottom > box.y
          )
            seen.__behind++;
        }
        requestAnimationFrame(look);
      };
      look();
    }, clip);
    for (let i = 0; i < 14; i++) {
      if (i < 5) await page.getByRole('button', { name: 'Fire', exact: true }).click();
      // The button takes one press every 350 ms.
      await page.waitForTimeout(400);
      if (i < 5) assert.equal(await page.locator('.reaction-sky span').count(), i + 1);
      assert((await page.screenshot({ clip })).equals(picture), `the video is untouched, ${i}`);
    }
    const behind = await page.evaluate(() => (window as unknown as { __behind: number }).__behind);
    assert(behind > 0, 'some of them passed behind the video');
    assert.deepEqual(errors, []);
  });

for (const [width, height] of [
  [1440, 900],
  [390, 844],
  [844, 390],
])
  test(`a reaction can be seen without animations at ${width}x${height}`, async (t) => {
    const touch = width < 900;
    const { page, errors } = await openRoom(t, { width, height, host: true, touch });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await videoReady(page);
    if (touch) await page.getByRole('button', { name: 'Reactions', exact: true }).click();
    await page.getByRole('button', { name: 'Fire', exact: true }).click();
    const sent = page.locator('.reaction-sky span');
    await sent.waitFor();
    const covered = await sent.evaluate((node) => {
      const a = node.getBoundingClientRect();
      if (a.top < 0 || a.bottom > innerHeight || a.left < 0 || a.right > innerWidth) return 'edge';
      return ['.audio-stage', '.playback-footer', '.workspace-nav'].find((name) => {
        const b = document.querySelector(name)!.getBoundingClientRect();
        // Only a solid surface hides what is behind it.
        if (name === '.playback-footer' && innerWidth > 900) return false;
        const across = Math.min(a.right, b.right) - Math.max(a.left, b.left),
          down = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        // In a narrow margin its edge may reach in behind the video.
        return across > a.width / 4 && down > a.height / 4;
      });
    });
    assert.equal(covered, undefined);
    assert.deepEqual(errors, []);
  });

test('joining another room from the Room tab opens it on its music', async (t) => {
  const { page } = await openRoom(t, { width: 390, height: 844, touch: true });
  await videoReady(page);
  const other = await page.evaluate(async (code) => {
    const room = (await (await fetch(`/api/rooms/${code}`)).json()) as object;
    return { ...room, code: 'ROOM0000' };
  }, code);
  await page.route('**/api/rooms/ROOM0000*', (route) => route.fulfill({ json: other }));
  await openRoomTab(page);
  await page.getByRole('button', { name: 'Open rooms', exact: true }).click();
  await page.getByRole('button', { name: /^Join Rooftop after dark/ }).click();
  await page
    .getByRole('heading', { name: 'Open rooms', exact: true })
    .waitFor({ state: 'detached' });
  assert.equal(await tab(page, 'Room').getAttribute('aria-pressed'), 'false');
});

for (const width of [1440, 1920])
  test(`the light around the video ends softly on every side at ${width}px`, async (t) => {
    const { page, errors } = await openRoom(t, { width, height: 1080, host: true });
    await videoReady(page);
    await page.waitForTimeout(1500);
    // Only the light itself: words and panels have edges of their own.
    await page.evaluate(() => {
      const others = '.page-toolbar, .playback-footer, .room-side, .site-header, .site-footer';
      for (const node of document.querySelectorAll<HTMLElement>(others)) node.style.opacity = '0';
    });
    const video = (await playerBox(page))!;
    const shot = (await page.screenshot()).toString('base64');
    const jumps = await page.evaluate(
      async ([data, { left, top, right, bottom }]) => {
        const image = new Image();
        image.src = `data:image/png;base64,${data}`;
        await image.decode();
        const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
        context.drawImage(image, 0, 0);
        const middle = { x: (left + right) / 2, y: (top + bottom) / 2 };
        const paths = {
          above: { x: middle.x, y: top - 3, dx: 0, dy: -1 },
          below: { x: middle.x, y: bottom + 3, dx: 0, dy: 1 },
          left: { x: left - 3, y: middle.y, dx: -1, dy: 0 },
          right: { x: right + 3, y: middle.y, dx: 1, dy: 0 },
        };
        return Object.entries(paths).map(([side, { x, y, dx, dy }]) => {
          const seen: number[] = [];
          for (; x >= 0 && y >= 0 && x < image.width && y < image.height; x += dx, y += dy)
            seen.push(
              Math.max(
                ...context.getImageData(Math.floor(x), Math.floor(y), 1, 1).data.slice(0, 3),
              ),
            );
          const steps = seen.slice(1).map((value, i) => Math.abs(value - seen[i]!));
          return { side, start: seen[0]!, end: seen.at(-1)!, largest: Math.max(...steps) };
        });
      },
      [shot, video] as const,
    );
    for (const { side, start, largest } of jumps) {
      assert(start > 25, `${side}: there is light at the video (${start})`);
      assert(largest <= 12, `${side}: no sharp edge (${largest})`);
    }
    assert.deepEqual(errors, []);
  });

test('what scrolls in the side panel never passes behind its tabs, and each tab keeps its place', async (t) => {
  const { page, errors } = await openRoom(t, { width: 1440, height: 900, host: true });
  await videoReady(page);
  await openRoomTab(page);
  const settings = page.locator('[data-panel="room"]');
  await page.getByRole('heading', { name: 'Music', exact: true }).hover();
  await page.mouse.wheel(0, 260);
  await page.waitForFunction(() => document.querySelector('[data-panel="room"]')!.scrollTop > 200);
  const tabs = (await page.getByRole('navigation', { name: 'Music workspace' }).boundingBox())!;
  const box = (await settings.boundingBox())!;
  assert(box.y >= tabs.y + tabs.height - 1, 'the part that scrolls begins under the tabs');
  const place = await settings.evaluate((node) => node.scrollTop);
  await tab(page, 'Queue 6').click();
  await tab(page, 'Room').click();
  assert.equal(await settings.evaluate((node) => node.scrollTop), place);
  // The last control can be scrolled clear of the soft lower edge.
  const last = page.getByText('Playback diagnostics', { exact: true });
  await settings.evaluate((node) => (node.scrollTop = node.scrollHeight));
  const end = (await last.boundingBox())!;
  const panel = (await page.locator('.side-panel').boundingBox())!;
  assert(end.y + end.height <= panel.y + panel.height - 40);
  assert.deepEqual(errors, []);
});

for (const [width, height] of [
  [390, 844],
  [320, 568],
  [844, 340],
  [667, 331],
  [1024, 768],
])
  test(`on a touch screen the way out of theater mode stands beside the video at ${width}x${height}`, async (t) => {
    const { page, errors } = await openRoom(t, { width, height, host: true, touch: true });
    await videoReady(page);
    await openRoomTab(page);
    await page.getByRole('button', { name: 'Theater mode', exact: true }).click();
    const video = (await page.locator('.audio-stage iframe').boundingBox())!;
    const exit = (await page
      .getByRole('button', { name: 'Exit theater mode', exact: true })
      .boundingBox())!;
    assert(exit.width >= 44 && exit.height >= 44, 'a finger can press it');
    assert(exit.x + exit.width <= width && exit.y >= 0);
    assert(
      exit.y + exit.height <= video.y || exit.x >= video.x + video.width,
      'it covers nothing of the video',
    );
    assert(video.x >= 0 && video.x + video.width <= width + 1);
    assert(video.y >= 0 && video.y + video.height <= height + 1 && video.height >= 200);
    assert(video.width >= Math.min(width, (height * 16) / 9) - 52, 'the video fills the window');
    assert.deepEqual(errors, []);
  });

for (const [width, height, touch] of [
  [1440, 900, false],
  [400, 700, false],
  [390, 844, true],
  [320, 568, true],
  [667, 331, true],
  [844, 390, true],
  [1024, 768, true],
  [1366, 768, true],
] as const)
  test(`theater mode has the reactions on the video at ${width}x${height}${touch ? ' by touch' : ''}`, async (t) => {
    const { page, errors } = await openRoom(t, { width, height, host: true, touch });
    await videoReady(page);
    if (width < 900) await openRoomTab(page);
    await page.getByRole('button', { name: 'Theater mode', exact: true }).click();
    const mount = page.locator('.audio-stage .player-mount');
    const video = (await mount.boundingBox())!;
    const before = await page.screenshot({ clip: video });
    const open = page.getByRole('button', { name: 'Reactions', exact: true });
    const [toggle, exit] = [
      (await open.boundingBox())!,
      (await page.getByRole('button', { name: 'Exit theater mode' }).boundingBox())!,
    ];
    const beside = toggle.x + toggle.width <= exit.x && toggle.y === exit.y;
    assert(
      beside || (toggle.y >= exit.y + exit.height && toggle.x === exit.x),
      'they stand together',
    );
    if (touch)
      assert(
        toggle.y + toggle.height <= video.y || toggle.x >= video.x + video.width,
        'a finger still reaches every button of YouTube',
      );
    // The keyboard goes round between the two.
    const focused = () =>
      page.evaluate(() => {
        const node = document.activeElement!;
        return node.getAttribute('aria-label') ?? node.textContent!.trim();
      });
    assert.equal(await focused(), 'Exit theater mode');
    await page.keyboard.press('Tab');
    assert.equal(await focused(), 'Reactions');
    await open.click();
    const names = ['Fire', 'Love', 'Applause', 'Rock on', 'Sparkle', 'Celebrate'];
    for (const name of names) {
      const button = page.getByRole('button', { name, exact: true });
      const box = (await button.boundingBox())!;
      assert(box.x >= 0 && box.x + box.width <= width, `${name} is on the screen`);
      await button.click({ trial: true });
    }
    await page.getByRole('button', { name: 'Fire', exact: true }).click();
    const sent = page.locator('.reaction-sky span');
    await sent.waitFor();
    await open.click();
    const box = (await sent.boundingBox())!;
    assert(box.x >= video.x && box.x + box.width <= video.x + video.width);
    assert(box.y >= video.y && box.y + box.height <= video.y + video.height);
    assert(!(await page.screenshot({ clip: video })).equals(before), 'it is seen on the video');
    const hit = await page.evaluate(
      ([x, y]) => document.elementFromPoint(x!, y!)?.tagName,
      [box.x + box.width / 2, box.y + box.height / 2],
    );
    assert.equal(hit, 'IFRAME', 'the player still gets every click');
    assert.deepEqual(errors, []);
  });

for (const own of [true, false])
  test(`a reaction is seen over a video in full screen from ${own ? 'our' : "YouTube's"} button, and in the background again after`, async (t) => {
    const { page, errors } = await openRoom(t, { width: 1440, height: 900, host: true });
    await videoReady(page);
    if (own) await page.keyboard.press('f');
    else await page.locator('.audio-stage iframe').evaluate((node) => node.requestFullscreen());
    await page.waitForFunction(() => document.fullscreenElement?.closest('.audio-stage'));
    const sky = page.locator('.reaction-sky');
    const inFront = () => sky.evaluate((node) => node.matches(':popover-open'));
    const fire = page.getByRole('button', { name: 'Fire', exact: true, includeHidden: true });
    await fire.evaluate((node: HTMLElement) => node.click());
    const sent = page.locator('.reaction-sky span');
    await sent.waitFor();
    assert.equal(await inFront(), true);
    const box = (await sent.boundingBox())!;
    assert(box.x >= 0 && box.x + box.width <= 1440 && box.y >= 0 && box.y + box.height <= 900);
    await page.evaluate(() => document.exitFullscreen());
    // Sooner than the timer that also looks once a second.
    await page.waitForFunction(
      () => !document.querySelector('.reaction-sky')!.matches(':popover-open'),
      undefined,
      { timeout: 500 },
    );
    assert.equal(await sky.evaluate((node) => getComputedStyle(node).zIndex), '-1');
    assert.deepEqual(errors, []);
  });

for (const [width, height, touch] of [
  [1500, 820, false],
  [1920, 945, false],
  [1280, 900, false],
  [390, 844, true],
] as const)
  test(`theater mode is black around the video at ${width}x${height}`, async (t) => {
    const { page, errors } = await openRoom(t, { width, height, host: true, touch });
    await videoReady(page);
    if (touch) await openRoomTab(page);
    await page.getByRole('button', { name: 'Theater mode', exact: true }).click();
    await page.waitForTimeout(1500);
    const video = (await page.locator('.audio-stage .player-mount').boundingBox())!;
    const shot = (await page.screenshot()).toString('base64');
    const brightest = await page.evaluate(
      async ([data, box]) => {
        const image = new Image();
        image.src = `data:image/png;base64,${data}`;
        await image.decode();
        const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
        context.drawImage(image, 0, 0);
        // The space before the video, and the space after it.
        const parts =
          box.x > 1
            ? [
                [0, 0, box.x - 1, image.height],
                [box.x + box.width + 1, 0, box.x - 1, image.height],
              ]
            : [[0, box.y + box.height + 1, image.width, image.height - box.y - box.height - 1]];
        return parts.map(([x, y, w, h]) =>
          context
            .getImageData(Math.ceil(x!), Math.ceil(y!), Math.floor(w!), Math.floor(h!))
            .data.reduce((most, value, i) => (i % 4 === 3 ? most : Math.max(most, value)), 0),
        );
      },
      [shot, video] as const,
    );
    assert(
      brightest.every((value) => value === 0),
      `only black beside the video (${brightest})`,
    );
    assert.deepEqual(errors, []);
  });

test('the buttons on the video leave with a still mouse and come back when it moves', async (t) => {
  const { page, errors, writes } = await openRoom(t, { width: 1440, height: 900, host: true });
  await videoReady(page);
  await page.getByRole('button', { name: 'Theater mode', exact: true }).click();
  const exit = page.getByRole('button', { name: 'Exit theater mode', exact: true }),
    reactions = page.getByRole('button', { name: 'Reactions', exact: true });
  const opacity = () =>
    Promise.all(
      [exit, reactions].map((one) => one.evaluate((node) => getComputedStyle(node).opacity)),
    );
  const becomes = async (value: string) => {
    for (let tries = 0; tries < 60; tries++) {
      if ((await opacity()).every((one) => one === value)) return;
      await page.waitForTimeout(100);
    }
    assert.deepEqual(await opacity(), [value, value]);
  };
  const over = () =>
    page.evaluate(() => document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.tagName);
  await page.mouse.move(700, 450);
  await becomes('1');
  assert.equal(await over(), 'IFRAME', 'the video itself gets the mouse while it is in use');
  await becomes('0');
  await page.mouse.move(712, 460);
  await becomes('1');
  assert.equal(await over(), 'IFRAME');

  // An open row of reactions stays, and so does what the keyboard is on.
  await reactions.click();
  await page.mouse.move(700, 450);
  await page.waitForTimeout(3600);
  assert.equal((await opacity())[1], '1');
  await reactions.click();
  await page.mouse.move(700, 450);
  await becomes('0');
  // A press without moving first is still a press on the video. One that is still loading may stop
  // without a word, and the room pauses all the same.
  await page.evaluate(() => {
    const { __playing: player } = window as unknown as {
      __playing: { state: number; pauseVideo: () => void };
    };
    player.pauseVideo = () => {
      player.state = 2;
    };
  });
  await page.mouse.down();
  await page.mouse.up();
  for (let tries = 0; tries < 40 && !writes.length; tries++) await page.waitForTimeout(50);
  assert.equal(writes[0]?.action, 'pause');
  await becomes('1');
  await page.waitForTimeout(3600);
  assert.deepEqual(await opacity(), ['1', '1'], 'nothing leaves while the video stands still');
  assert.deepEqual(errors, []);
});

test('the resting buttons follow a pause by others, a finger and the keyboard', async (t) => {
  const { page, errors, writes } = await openRoom(t, { width: 1440, height: 900, host: true });
  await videoReady(page);
  const theater = page.getByRole('button', { name: 'Theater mode', exact: true }),
    exit = page.getByRole('button', { name: 'Exit theater mode', exact: true });
  const rests = (idle: boolean) =>
    page.waitForFunction(
      (wanted) => {
        const node = document.querySelector('.theater-mode .on-video.expanded');
        return node && getComputedStyle(node).opacity === (wanted ? '0' : '1');
      },
      idle,
      { timeout: 8000 },
    );
  const layer = page.locator('.audio-stage .layer');
  await theater.click();
  await page.mouse.move(700, 450);
  await rests(true);

  // The first Enter shows the button that has the focus, and the next one presses it.
  assert.equal(await exit.evaluate((node) => node === document.activeElement), true);
  await page.keyboard.press('Enter');
  await rests(false);
  await exit.waitFor();
  // A finger on a computer with a touch screen only brings them back.
  await layer.waitFor({ timeout: 8000 });
  await layer.dispatchEvent('pointerdown', { pointerType: 'touch', button: 0, isPrimary: true });
  await layer.waitFor({ state: 'detached' });
  assert.deepEqual(writes, []);

  // The video stops without this mouse: the next press has to reach the video itself.
  await layer.waitFor({ timeout: 8000 });
  await page.evaluate(() =>
    (window as unknown as { __playing: { pauseVideo(): void } }).__playing.pauseVideo(),
  );
  await layer.waitFor({ state: 'detached', timeout: 3000 });
  await rests(false);
  assert.deepEqual(errors, []);
});
