import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { Locator, Page } from 'playwright';
import { FESTIVALS, concertSets } from '../src/lib/library/set-index.ts';
import { code, guildId, openRoom, openRoomTab, origin, roomName, songs } from './room-fixture.ts';

const outside = (url: string) => new URL(url).hostname;
/** Covers are drawn here. Any other host is noted by the fixture. */
async function covers(page: Page) {
  await page.route('https://i.ytimg.com/**', (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#345"/></svg>',
    }),
  );
}
const open = (t: TestContext, path: string, more: Partial<Parameters<typeof openRoom>[1]> = {}) =>
  openRoom(t, { width: 1440, height: 900, path, before: covers, ...more });
const cards = (page: Page) => page.locator('#set-results .set-card');
const query = (page: Page) => new URL(page.url()).searchParams;
const noScroll = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

test('every festival set can be browsed by festival, year and artist', async (t) => {
  const { page, errors, external } = await open(t, '/');
  await page.getByRole('button', { name: 'Sets', exact: true }).click();
  await page.getByRole('heading', { level: 1, name: 'Festival sets' }).waitFor();
  await page.getByText(`${concertSets().length.toLocaleString('en')} full sets`).waitFor();
  for (const { name } of FESTIVALS)
    await page
      .locator('#set-results')
      .getByRole('heading', { name, exact: false })
      .first()
      .waitFor();

  const largest = FESTIVALS[0]!;
  await page
    .getByRole('button', { name: `See all ${largest.count} sets from` })
    .first()
    .click();
  const heading = page.getByRole('heading', { level: 2, name: largest.name, exact: true });
  await heading.waitFor();
  assert.equal(await heading.evaluate((node) => document.activeElement === node), true);
  assert.equal(query(page).get('festival'), largest.id);
  assert((await cards(page).count()) < largest.count, 'the whole list is not drawn at once');
  await page.getByRole('heading', { level: 3, name: String(largest.years[0]) }).waitFor();

  await page
    .getByRole('group', { name: 'Year' })
    .getByRole('button', { name: String(largest.years[1]) })
    .click();
  const year = concertSets(largest.id, largest.years[1]).length;
  await page.locator('.result-heading').getByText(`${year} sets`).waitFor();
  // Everything can be reached by scrolling.
  while ((await cards(page).count()) < year) {
    const before = await cards(page).count();
    await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
    await page.waitForFunction(
      (count) => document.querySelectorAll('#set-results .set-card').length > count,
      before,
    );
  }
  assert.equal(await cards(page).count(), year);

  // Back closes one choice after the other.
  await page.goBack();
  await page.getByText(`${largest.count} sets`, { exact: true }).waitFor();
  await page.goBack();
  await page.getByRole('heading', { name: 'Big names' }).waitFor();
  await page.goBack();
  await page.getByRole('button', { name: 'Create private room' }).waitFor();

  // Without a room, Music in the menu leads from any list to the start page.
  for (const view of ['sets', 'rooms']) {
    await page.goto(`${origin}/?view=${view}`);
    await page.getByRole('heading', { level: 1, name: /sets|rooms/ }).waitFor();
    await page.getByRole('link', { name: 'Music', exact: true }).click();
    await page.getByRole('button', { name: 'Create private room' }).waitFor();
    assert.equal(new URL(page.url()).search, '');
  }

  await page.goto(`${origin}/?view=sets`);
  await page.getByRole('button', { name: 'Artists A to Z' }).click();
  await page.getByRole('link', { name: 'M', exact: true }).click();
  await page.getByRole('button', { name: /^Martin Garrix/ }).click();
  await page.getByRole('heading', { level: 2, name: 'Martin Garrix' }).waitFor();
  assert.equal(query(page).get('artist'), 'martin-garrix');
  for (const name of await cards(page).getByRole('heading').allTextContents())
    assert.match(name, /martin garrix/i);
  assert.deepEqual(errors, []);
  assert.deepEqual(
    [...new Set(external.map(outside))].filter((host) => host !== 'i.ytimg.com'),
    [],
    'nothing but covers comes from another website',
  );
});

test('search forgives typing mistakes, and a shared link opens the same list', async (t) => {
  const { page, context, errors } = await open(t, '/?view=sets');
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
  const search = page.getByLabel('Find an artist, festival, stage or year');
  await search.fill('martin garix');
  await page.getByRole('heading', { level: 2, name: '“Martin Garrix”' }).waitFor();
  await page.getByText('Nothing matches “martin garix”').waitFor();
  const entries = await page.evaluate(() => history.length);
  await page.waitForFunction(() => new URL(location.href).searchParams.get('q') === 'martin garix');
  assert.equal(await page.evaluate(() => history.length), entries, 'typing adds no steps back');
  const found = await cards(page).first().getByRole('heading').textContent();

  await page.getByRole('button', { name: 'Copy link', exact: true }).click();
  await page.getByText('copied.').waitFor();
  const link = await page.evaluate(() => navigator.clipboard.readText());
  assert.equal(link, `${origin}/sets?q=martin+garix`);
  await page.goto(link);
  await cards(page).first().waitFor();
  assert.equal(await cards(page).first().getByRole('heading').textContent(), found);

  // One set, and what a chat shows for the link to it.
  const set = concertSets()[0]!;
  const html = await (await page.request.get(`${origin}/sets?set=${set.videoId}`)).text();
  assert.match(html, new RegExp(`og:title" content="${set.artist}[^"]* at ${set.eventName}`));
  await page.goto(`${origin}/sets?set=${set.videoId}`);
  await page.getByRole('heading', { level: 2, name: set.artist }).waitFor();
  await page.getByRole('button', { name: 'Play in a new room' }).waitFor();
  await page.getByRole('button', { name: 'Close' }).click();
  await page.waitForFunction(() => !new URL(location.href).searchParams.has('set'));
  // The button that was pressed is gone, so reading goes on at the list.
  const focused = () => page.evaluate(() => document.activeElement?.textContent);
  assert.equal(await focused(), 'Big names');

  await page.goto(`${origin}/sets?set=gone0000000&festival=nowhere`);
  await page.getByText('is not listed any more').waitFor();
  await page.getByRole('heading', { name: 'Big names' }).waitFor();
  await search.fill('qqqqzzzz');
  await page.getByRole('button', { name: 'Show all sets' }).click();
  await page.getByRole('heading', { name: 'Big names' }).waitFor();
  assert.equal(await focused(), 'Big names');
  assert.deepEqual(errors, []);
});

test('a set goes into the queue of the open room, which plays on', async (t) => {
  const { page, writes, errors, context } = await open(t, `/?room=${code}`, { host: true });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
  await page.getByRole('heading', { level: 1, name: roomName }).waitFor();
  await page.evaluate(() => {
    (window as { kept?: Element }).kept = document.querySelector('.audio-stage iframe')!;
  });
  await page.getByRole('button', { name: 'Sets', exact: true }).click();
  await page.getByText('This room', { exact: true }).waitFor();
  assert.equal(await page.locator('.audio-stage iframe').isVisible(), true);
  assert.equal(
    await page.evaluate(
      () => (window as { kept?: Element }).kept === document.querySelector('.audio-stage iframe'),
    ),
    true,
    'the player was not loaded again',
  );
  const first = cards(page).first();
  await first.getByRole('button', { name: /^Add / }).click();
  await page.getByText('is in the queue.').waitFor();
  assert.equal(writes.at(-1)?.action, 'add');
  await first.getByRole('button', { name: /is in the queue$/ }).waitFor();
  // A copied link never leads into the room.
  await first.getByRole('button', { name: /^Copy a link/ }).click();
  await page.getByText('copied.').waitFor();
  const link = await page.evaluate(() => navigator.clipboard.readText());
  assert.match(link, /\/sets\?set=[\w-]{11}$/);
  assert.deepEqual(errors, []);
});

test('a set can be chosen for Discord', async (t) => {
  const { page, writes, errors } = await open(t, '/?view=sets');
  await page.getByRole('radio', { name: 'Discord' }).check();
  const play = cards(page)
    .first()
    .getByRole('link', { name: /^Play / });
  const id = (await play.getAttribute('href'))!.split('=')[1]!;
  await play.click();
  await page.waitForURL(/\/discord/);
  await page.goto(`${origin}/discord?guildId=${guildId}&set=${id}`);
  await page.getByRole('button', { name: 'Add to Discord queue' }).waitFor();
  assert.deepEqual(writes, [], 'opening a link changes no queue');
  const requests: unknown[] = [];
  await page.route('**/api/discord**', (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    requests.push(route.request().postDataJSON());
    return route.fulfill({ status: 503, json: { error: 'Synthetic outage.' } });
  });
  await page.getByRole('button', { name: 'Add to Discord queue' }).click();
  await page.locator('.set-for-concert').getByRole('alert').waitFor();
  assert(JSON.stringify(requests).includes(id));

  // Without a voice channel the bot is told in Discord where to come.
  const quiet = await open(t, `/discord?guildId=${guildId}&set=${id}`, {
    broken: true,
    before: async (other) => {
      await covers(other);
      await other.route('**/api/discord?**', (route) =>
        route.fulfill({
          json: {
            state: {
              guildId,
              guildName: 'Friday crew',
              ready: true,
              connected: false,
              playing: false,
              position: 0,
              volume: 60,
              current: null,
              queue: [],
              queueRevision: 'z',
              lastSeen: Date.now(),
              online: true,
            },
          },
        }),
      );
    },
  });
  const banner = quiet.page.locator('.set-for-concert');
  await banner.getByText(`/concert url:https://www.youtube.com/watch?v=${id}`).waitFor();
  await banner.getByRole('button', { name: 'Close' }).click();
  await banner.waitFor({ state: 'detached' });
  await quiet.page.waitForFunction(() => !new URL(location.href).searchParams.has('set'));
  assert.equal(query(quiet.page).get('guildId'), guildId);
  assert.deepEqual([...errors, ...quiet.errors], []);
});

test('a set that was closed on the concert page does not come back with Back', async (t) => {
  const { page, errors } = await open(t, '/?view=sets');
  await page.getByRole('radio', { name: 'Discord' }).check();
  const play = cards(page)
    .first()
    .getByRole('link', { name: /^Play / });
  const id = (await play.getAttribute('href'))!.split('=')[1]!;
  await page.goto(`${origin}/discord?guildId=${guildId}&set=${id}`);
  const banner = page.locator('.set-for-concert');
  await banner.getByRole('button', { name: 'Close' }).click();
  await banner.waitFor({ state: 'detached' });
  await page.waitForFunction(() => !new URL(location.href).searchParams.has('set'));
  await page.getByRole('link', { name: 'Games', exact: true }).click();
  await page.waitForURL((url) => url.pathname === '/games');
  await page.goBack();
  await page.waitForURL(`${origin}/discord?guildId=${guildId}`);
  await page.getByText('Friday crew').first().waitFor();
  await page.waitForTimeout(500);
  assert.equal(await banner.count(), 0);
  assert.deepEqual(errors, []);
});

test('the sets fit on small screens, and every press is large enough', async (t) => {
  for (const width of [320, 390, 768]) {
    const { page, browser } = await open(t, '/?view=sets&festival=ultra-miami', {
      width,
      height: 844,
      touch: true,
    });
    await cards(page).first().waitFor();
    assert(await noScroll(page), `${width}px`);
    const chosen = page.getByRole('button', { name: 'Ultra Miami', exact: true });
    const chip = (await chosen.boundingBox())!;
    assert(chip.x >= 0 && chip.x + chip.width <= width, 'the festival of a link is in view');
    const nav = page.getByRole('navigation', { name: 'Main navigation' });
    assert((await nav.boundingBox())!.height < 60, `the menu is one row at ${width}px`);
    const small = await page
      .locator('.sets :is(button, a, .places label):visible')
      .evaluateAll((nodes) =>
        nodes
          .filter((node) => !node.classList.contains('artist'))
          .filter((node) => node.getBoundingClientRect().height < 43.5)
          .map((node) => node.outerHTML.slice(0, 80)),
      );
    assert.deepEqual(small, [], `${width}px`);
    await page.goto(`${origin}/?view=sets&by=artist`);
    await page.getByRole('heading', { name: 'Artists' }).waitFor();
    assert(await noScroll(page), `${width}px, artists`);
    await browser.close();
  }
});

const phone = { width: 390, height: 844, touch: true };
/** Opens the sets from the menu, which waits on the Room tab on a phone. */
async function openSets(page: Page) {
  await openRoomTab(page);
  await page.getByRole('button', { name: 'Sets', exact: true }).click();
  await page.getByRole('heading', { level: 1, name: 'Festival sets' }).waitFor();
}
test('a press on the menu counts before the code of the page has arrived', async (t) => {
  const { page } = await open(t, '/');
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/*.js', async (route) => {
    await held;
    await route.continue().catch(() => {});
  });
  await page.reload({ waitUntil: 'commit' });
  await page.getByRole('button', { name: 'Sets', exact: true }).click({ noWaitAfter: true });
  await page.waitForURL((url) => url.searchParams.get('view') === 'sets', { waitUntil: 'commit' });
  release();
  await page.getByRole('heading', { level: 1, name: 'Festival sets' }).waitFor();
});
/** Scrolls until this many sets are drawn, as somebody looking through a festival does. */
async function browseTo(page: Page, count: number) {
  await page.evaluate(async (wanted) => {
    const drawn = () => document.querySelectorAll('#set-results .set-card').length;
    for (let tries = 0; drawn() < wanted && tries < 100; tries++) {
      scrollTo(0, document.body.scrollHeight);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }, count);
  assert((await cards(page).count()) >= count, `${count} sets are drawn`);
}
/** In view, and with nothing over it. */
const inView = (locator: Locator) =>
  locator.evaluate((node) => {
    const { left, right, top, bottom } = node.getBoundingClientRect();
    return (
      [
        [left + 8, top + 8],
        [right - 8, bottom - 8],
      ] as const
    ).every(([x, y]) => {
      const seen = document.elementFromPoint(x, y);
      return seen !== null && (node === seen || node.contains(seen));
    });
  });

test('a set that cannot be added says so where the person stands', async (t) => {
  const { page, state, errors } = await open(t, `/?room=${code}`, { ...phone, host: true });
  await openSets(page);
  await page.getByRole('button', { name: 'Tomorrowland Belgium', exact: true }).click();
  await browseTo(page, 170);
  const far = cards(page).nth(150);
  await far.scrollIntoViewIfNeeded();
  const add = far.getByRole('button', { name: /^Add / });
  state.refusal = 'The room is restarting.';
  await add.click();
  const alert = page.locator('.sets').getByRole('alert');
  await alert.getByText('The room is restarting.').waitFor();
  assert(await inView(alert), 'the reason is on the screen');
  assert.match(
    await alert.evaluate((node) => getComputedStyle(node.closest('.toast')!).backgroundColor),
    /^rgb\(/,
    'the list does not show through it',
  );
  const player = (await page.locator('.now-playing').boundingBox())!;
  const box = (await alert.boundingBox())!;
  assert(box.y + box.height <= player.y, 'the player is free');
  assert(box.x >= 0 && box.x + box.width <= phone.width);
  await alert.getByRole('button', { name: 'Close message' }).click();
  await alert.waitFor({ state: 'detached' });
  assert.equal(
    await far.evaluate((node) => node.contains(document.activeElement)),
    true,
    'and the keyboard stays at the set',
  );

  // A full queue explains itself on every set.
  state.refusal = '';
  state.queue = Array.from({ length: 50 }, (_, index) => ({
    ...songs[1]!,
    id: `full${index}`.padEnd(11, '0'),
    entryId: `full${index}`,
  }));
  state.version++;
  await page.getByText('Remove a song to make room for a set.').waitFor({ state: 'attached' });
  await add.click();
  await alert.getByText('The queue in this room is full.').waitFor();
  assert(await inView(alert));

  // The link can still be copied by hand when the browser refuses to.
  await page.evaluate(() => {
    navigator.clipboard.writeText = () => Promise.reject(new Error('Refused'));
  });
  await far.getByRole('button', { name: /^Copy a link/ }).click();
  await alert.getByText('/sets?set=').waitFor();
  assert(await inView(alert));
  assert.notEqual(await alert.evaluate((node) => getComputedStyle(node).userSelect), 'none');
  assert.deepEqual(errors, []);
});

for (const [name, size] of [
  ['a phone', phone],
  ['a computer', { width: 1440, height: 900 }],
] as const)
  test(`Back from a set or an artist returns to the same place in the list, on ${name}`, async (t) => {
    const { page, errors } = await open(t, '/?view=sets&festival=tomorrowland-belgium', size);
    await cards(page).first().waitFor();
    await browseTo(page, 170);
    // An artist with several sets has a button.
    const buttons = page.locator('#set-results .set-card button.artist');
    const index = await buttons.evaluateAll((nodes) =>
      nodes.findIndex((node) => {
        const all = [...document.querySelectorAll('#set-results .set-card')];
        return all.indexOf(node.closest('.set-card')!) >= 150;
      }),
    );
    const link = await buttons
      .nth(index)
      .evaluate((node) =>
        node.closest('.set-card')!.querySelector('.cover')!.getAttribute('aria-label'),
      );
    const same = page.locator('#set-results .set-card', {
      has: page.getByRole('button', { name: link!, exact: true }),
    });
    const artistOf = same.locator('button.artist');
    /** Nothing moves any more, and the set is in the middle of what is free. */
    const returned = async (locator: Locator, when: string) => {
      await locator.waitFor();
      await page.waitForTimeout(600);
      assert(await inView(locator), when);
      assert.equal(
        await locator.evaluate((node) => node.contains(document.activeElement)),
        true,
        `${when}: the keyboard goes on from there`,
      );
    };
    await artistOf.click();
    await page.waitForURL((url) => url.searchParams.has('artist'));
    await page.goBack();
    await page.waitForURL((url) => !url.searchParams.has('artist'));
    await returned(same.locator('.cover'), 'Back from an artist');
    // Forward and Back again.
    await page.goForward();
    await page.waitForURL((url) => url.searchParams.has('artist'));
    await page.goBack();
    await returned(same.locator('.cover'), 'Back a second time');

    // The set opens a room of its own, and Back closes that.
    await same.locator('.cover').click();
    await page.locator('.audio-stage iframe').waitFor();
    await page.waitForURL((url) => url.searchParams.has('room'));
    await page.goBack();
    await returned(same.locator('.cover'), 'Back from a new room');

    // Or it leads to the page for Discord.
    await page.getByRole('radio', { name: 'Discord' }).check();
    const discord = page
      .locator('#set-results .set-card', {
        has: page.getByRole('link', { name: link!, exact: true }),
      })
      .locator('.cover');
    await discord.click();
    await page.waitForURL(/\/discord/);
    await page.goBack();
    await returned(same.locator('.cover'), 'Back from Discord');

    // Somebody who left the list at its top finds the top again.
    await page.evaluate(() => scrollTo(0, 0));
    await page.getByRole('button', { name: 'EDC Las Vegas', exact: true }).click();
    await page.waitForURL((url) => url.searchParams.get('festival') === 'edc-las-vegas');
    await page.goBack();
    await page.getByRole('heading', { level: 2, name: 'Tomorrowland Belgium' }).waitFor();
    await page.waitForTimeout(400);
    assert.equal(await page.evaluate(() => scrollY), 0);

    await page.getByRole('button', { name: 'Artists A to Z' }).click();
    await page.getByRole('link', { name: 'S', exact: true }).click();
    const letter = page.locator('.letter', { has: page.locator('#artists-S') });
    const person = letter.getByRole('button').nth(15);
    const text = (await person.locator('span').first().textContent())!;
    await person.click();
    await page.getByRole('heading', { level: 2, name: text, exact: true }).waitFor();
    await page.goBack();
    await returned(person, 'Back to the letter S');

    // Opened again from the menu it starts from the beginning.
    await page.goto(`${origin}/`);
    await page.getByRole('button', { name: 'Sets', exact: true }).click();
    await page.getByRole('heading', { name: 'Big names' }).waitFor();
    assert.equal(await page.evaluate(() => scrollY), 0);
    assert.deepEqual(errors, []);
  });

for (const height of [844, 700])
  test(`the first covers are above the player on a phone, at 390x${height}`, async (t) => {
    const { page, errors } = await open(t, `/?room=${code}`, { ...phone, height });
    await openSets(page);
    await cards(page).first().waitFor();
    await page.waitForTimeout(300);
    const cover = (await cards(page).first().locator('.cover').boundingBox())!;
    const player = (await page.locator('.now-playing').boundingBox())!;
    assert(cover.y >= 0 && cover.y + cover.height <= player.y, JSON.stringify({ cover, player }));
    const search = page.getByLabel('Find an artist, festival, stage or year');
    assert(await inView(search), 'the search is there too');
    assert.deepEqual(errors, []);
  });

test('a guest hears that the host has to approve a set first', async (t) => {
  const { page, state, writes, errors } = await open(t, `/?room=${code}`);
  state.requests = [];
  state.version++;
  await openSets(page);
  const first = cards(page).first();
  await first.getByRole('button', { name: /^Add / }).click();
  await page.getByText('was sent to the host for approval.').waitFor();
  assert.equal(writes.at(-1)?.action, 'add');
  assert.equal(await page.getByText('is in the queue.').count(), 0);
  const waiting = first.getByRole('button', { name: /is waiting for the host$/ });
  await waiting.waitFor();
  assert.equal(await waiting.isDisabled(), true);
  assert.equal(await first.locator('.cover.queued').count(), 0, 'no check mark');
  await first.getByText('Waiting for the host').waitFor();
  const id = state.requests![0]!.id;
  await page.goto(`${origin}/?room=${code}&view=sets&set=${id}`);
  await page.getByRole('button', { name: 'Waiting for the host', exact: true }).waitFor();
  // The bot's queue is another one.
  await page.getByRole('radio', { name: 'Discord' }).check();
  await first.getByRole('link', { name: /^Play / }).waitFor();
  assert.equal(await first.getByText('Waiting for the host').count(), 0);
  await page.getByRole('radio', { name: 'This room' }).check();
  // The host said yes.
  state.queue = [...state.queue, ...state.requests!];
  state.requests = [];
  state.version++;
  await page.getByRole('button', { name: 'In the queue', exact: true }).waitFor();
  assert.deepEqual(errors, []);
});

test('the title of the page names what it shows', async (t) => {
  const set = concertSets()[0]!;
  const { page, errors } = await open(t, `/sets?set=${set.videoId}`);
  const title = (name: string) =>
    page.waitForFunction((wanted) => document.title === `${wanted} · Afterparty`, name);
  await title(`${set.artist} at ${set.eventName} ${set.year} · Festival sets`);
  await page.getByRole('button', { name: 'EDC Las Vegas', exact: true }).click();
  await title('EDC Las Vegas · Festival sets');
  await page.getByRole('button', { name: '2025', exact: true }).click();
  await title('EDC Las Vegas 2025 · Festival sets');
  await page.getByLabel('Find an artist, festival, stage or year').fill('hardwell');
  await title('“Hardwell” · Festival sets');
  await page.goBack();
  await title('EDC Las Vegas · Festival sets');
  await page.getByRole('button', { name: 'All festivals', exact: true }).click();
  await title('Festival sets');
  assert.deepEqual(errors, []);
});

test('Back from another page shows the festival that was chosen', async (t) => {
  const { page, errors } = await open(t, '/?view=sets');
  await page.getByRole('button', { name: 'EDC Las Vegas', exact: true }).click();
  const heading = page.getByRole('heading', { level: 2, name: 'EDC Las Vegas', exact: true });
  await page.waitForURL((url) => url.searchParams.get('festival') === 'edc-las-vegas');
  const address = page.url();
  for (const [name, path] of [
    ['Games', '/games'],
    ['Concerts', '/discord'],
  ] as const) {
    await page.getByRole('link', { name, exact: true }).click();
    await page.waitForURL((url) => url.pathname === path);
    await heading.waitFor({ state: 'detached' });
    await page.goBack();
    await page.waitForURL(address);
    await heading.waitFor();
    assert.equal(
      await page
        .getByRole('button', { name: 'EDC Las Vegas', exact: true })
        .getAttribute('aria-pressed'),
      'true',
    );
    assert.equal(await page.getByRole('button', { name: 'Create private room' }).count(), 0);
  }
  assert.deepEqual(errors, []);
});

test('a card says only what its heading does not, and all text grows with the screen', async (t) => {
  const { page, errors } = await open(t, '/?view=sets', { width: 3840, height: 2160 });
  await cards(page).first().waitFor();
  const row = (name: string) =>
    page.locator('.row', { has: page.getByRole('heading', { level: 2, name }) });
  for (const { name, years } of FESTIVALS)
    for (const line of await row(name).locator('.set-card p').allTextContents())
      assert(!line.includes(name) && !line.includes(String(years[0])), `${name}: ${line}`);
  // A row that is filled with older sets says so on them.
  const older = await row('Red Rocks Amphitheatre').locator('.set-card p').allTextContents();
  assert(older.some((line) => line.includes('2025')));
  const size = (selector: string) =>
    page
      .locator(selector)
      .first()
      .evaluate((node) => parseFloat(getComputedStyle(node).fontSize));
  assert((await size('.places legend')) >= 17);
  assert((await size('.fine-print')) >= 16);
  await page.getByRole('button', { name: 'Artists A to Z' }).click();
  await page.locator('.letters a').first().waitFor();
  assert((await size('.letters a')) >= 17);
  assert((await page.locator('.letters a').first().boundingBox())!.height >= 70);
  await page.goto(`${origin}/?view=sets&festival=amsterdam-rai`);
  await cards(page).first().waitFor();
  for (const line of await cards(page).locator('p').allTextContents())
    assert(!line.includes('Amsterdam RAI'), line);
  assert.deepEqual(errors, []);
});

for (const [width, height] of [
  [320, 640],
  [600, 900],
  [768, 1024],
  [667, 375],
  [932, 430],
  [1440, 900],
] as const)
  test(`a message about a set is free of the player, at ${width}x${height}`, async (t) => {
    const { page, state, errors } = await open(t, `/?room=${code}&view=sets`, {
      width,
      height,
      touch: width < 1000,
    });
    await page.locator('.audio-stage iframe').waitFor();
    state.refusal = 'The room is restarting. Try again in a moment.';
    await cards(page).first().locator('.cover').click();
    const alert = page.locator('.sets').getByRole('alert');
    await alert.waitFor();
    assert(await inView(alert), 'the whole message is in view');
    const box = (await alert.boundingBox())!,
      player = (await page.locator('.now-playing').boundingBox())!;
    assert(
      box.y + box.height <= player.y || box.x + box.width <= player.x,
      JSON.stringify({ box, player }),
    );
    assert(await noScroll(page));
    assert.deepEqual(errors, []);
  });
