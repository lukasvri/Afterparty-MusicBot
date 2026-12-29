// Native public routes and device-only notice preparation use fictional data.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium } from 'playwright';
import releases from '../../../lib/releases.json' with { type: 'json' };

const origin = new URL(process.env.PREVIEW_URL ?? 'http://127.0.0.1:5174').origin;
assert(['127.0.0.1', 'localhost'].includes(new URL(origin).hostname));

for (const [width, height] of [
  [3840, 2160],
  [2560, 1440],
  [1920, 1080],
  [1440, 1000],
  [390, 1000],
  [320, 900],
]) {
  test(
    `native public pages and private notice preparation at ${width}px`,
    { timeout: 45000 },
    async (context) => {
      const browser = await chromium.launch({
        headless: true,
        executablePath: process.env.CHROMIUM_PATH,
        args: ['--no-sandbox'],
      });
      context.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width, height } });
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.route('**/api/**', (route) =>
        route.fulfill({
          json: {
            authenticated: false,
            globalAdmin: false,
            guilds: [],
            rooms: [],
          },
        }),
      );
      let frame:
        | { brand: number; menu: number; headingX: number; headingY: number; titleSize: string }
        | undefined;
      for (const [path, active, title = active] of [
        ['/?view=rooms', 'Open rooms'],
        ['/?view=sets', 'Sets', 'Festival sets'],
        ['/discord', 'Concerts'],
        ['/admin', 'DJ tools'],
        ['/games', 'Games'],
      ]) {
        const response = await page.goto(`${origin}${path}`);
        const headers = response!.headers();
        assert.equal(headers['x-content-type-options'], 'nosniff');
        assert.equal(headers['x-frame-options'], 'DENY');
        assert.match(headers['content-security-policy'], /frame-ancestors 'none'/);
        assert.match(headers['content-security-policy'], /script-src[^;]*'nonce-/);
        assert.match(headers['content-security-policy'], /connect-src 'self'/);
        const navigation = page.getByRole('navigation', { name: 'Main navigation', exact: true });
        await navigation.waitFor();
        await page.getByRole('heading', { level: 1, name: title, exact: true }).waitFor();
        await page.evaluate(() => document.fonts.ready);
        const geometry = await page.evaluate(() => {
          const header = document.querySelector('.site-header')!;
          const heading = document.querySelector('.page-toolbar h1')!;
          return {
            brand: header.querySelector('.site-brand')!.getBoundingClientRect().x,
            menu: header.querySelector('nav')!.getBoundingClientRect().right,
            headingX: heading.getBoundingClientRect().x,
            headingY: heading.getBoundingClientRect().y,
            titleSize: getComputedStyle(heading).fontSize,
          };
        });
        if (!frame) frame = geometry;
        assert.deepEqual(
          geometry,
          frame,
          'all sections share the same header and page-heading geometry',
        );
        assert.equal(await page.locator('.site-header').count(), 1);
        assert.equal(await page.locator('.site-footer').count(), 1);
        assert.equal(await page.getByRole('heading', { level: 1 }).count(), 1);

        assert.deepEqual(
          (await navigation.locator('.nav-link').allTextContents()).map((text) => text.trim()),
          ['Music', 'Open rooms', 'Sets', 'Concerts', 'DJ tools', 'Games'],
        );
        assert.equal(
          (await navigation.locator('[aria-current="page"]').innerText()).trim(),
          active,
        );
        assert(
          await navigation.locator('.nav-link').evaluateAll((items) =>
            items.every((item) => {
              const rect = item.getBoundingClientRect();
              return rect.height >= 44 && rect.left >= 0 && rect.right <= innerWidth;
            }),
          ),
          'consistent navigation keeps readable touch targets within the viewport',
        );
        await navigation.locator('a').first().focus();
        assert(
          await navigation
            .locator('a')
            .first()
            .evaluate((item) => item === document.activeElement),
        );
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      }
      await page.goto(origin);
      // The start page says one thing: its slogan is the heading, without a toolbar above.
      await page
        .getByRole('heading', { level: 1, name: 'Good music needs good company.' })
        .waitFor();
      assert.equal(await page.getByRole('heading', { level: 1 }).count(), 1);
      assert.equal(await page.locator('.page-toolbar').count(), 0);
      assert.equal(await page.locator('.site-header [aria-current="page"]').innerText(), 'Music');
      assert.equal(await page.locator('main a[href="/install"]').count(), 1);
      assert.equal(await page.locator('.site-footer a[href="/install"]').count(), 1);
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      for (const name of ['Create private room', 'Join room']) {
        const button = (await page.getByRole('button', { name, exact: true }).boundingBox())!;
        // A common phone shows 844 pixels. A smaller one may scroll.
        if (width >= 390)
          assert(button.y + button.height <= 844 || width > 1440, `${name} is on the first screen`);
      }
      // Both forms are on the page itself, so no shortcut has to lead to them.
      for (const [field, action] of [
        ['Room name', 'Create private room'],
        ['Room code', 'Join room'],
      ]) {
        const form = page.locator('.room-forms > form', {
          has: page.getByRole('button', { name: action, exact: true }),
        });
        await form.getByLabel(field, { exact: true }).focus();
        await page.keyboard.type('testroom');
        assert.match(await form.getByLabel(field, { exact: true }).inputValue(), /^testroom$/i);
        const box = (await form.getByRole('button', { name: action, exact: true }).boundingBox())!;
        assert(box.height >= 44);
      }
      if (width <= 650) {
        assert(
          await page.evaluate(() => {
            const forms = document.querySelector('.room-forms')!.getBoundingClientRect();
            const art = document.querySelector('.welcome-stage')!.getBoundingClientRect();
            return forms.bottom <= art.top;
          }),
          'room actions precede decorative artwork on phones',
        );
      }
      const routes = {
        '/support': 'Support and privacy requests',
        '/install': 'Add Afterparty to your server',
        '/privacy': 'Privacy Policy',
        '/terms': 'Terms of Service',
        '/patch-notes': 'Patch notes',
        '/copyright': 'Copyright and removal requests',
      };
      for (const [path, heading] of Object.entries(routes)) {
        const response = await page.goto(`${origin}${path}`);
        assert.equal(response?.status(), 200, path);
        await page.getByRole('heading', { level: 1, name: heading, exact: true }).waitFor();
        assert(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          `${path} fits ${width}px`,
        );
        const place = await page.evaluate(() => {
          const box = (one: string) => document.querySelector(one)!.getBoundingClientRect();
          return [box('.site-brand').x, box('.site-header nav').right, box('h1').x, box('h1').y];
        });
        assert.deepEqual(
          place,
          [frame!.brand, frame!.menu, frame!.headingX, frame!.headingY],
          `${path} looks like the rest of the site`,
        );
        assert.equal(
          await page.getByRole('link', { name: 'Afterparty home' }).getAttribute('href'),
          '/',
        );
      }
      const writes: string[] = [];
      page.on('request', (request) => {
        if (!['GET', 'HEAD'].includes(request.method())) writes.push(request.url());
      });
      await page.getByRole('button', { name: 'Prepare notice', exact: true }).click();
      assert.equal(await page.getByRole('heading', { name: 'Review your notice' }).count(), 0);
      await page.locator('#copyright-name').fill('Synthetic Rights Holder');
      await page.locator('#copyright-email').fill('synthetic@example.com');
      await page.locator('#copyright-works').fill('Fictional recording for a local test');
      await page.locator('#copyright-locations').fill('https://example.com/fictional-track');
      await page.locator('#copyright-good-faith').check();
      await page.locator('#copyright-accuracy').check();
      for (const id of ['#copyright-good-faith', '#copyright-accuracy']) {
        const box = (await page.locator(id).boundingBox())!;
        assert.deepEqual([box.width, box.height], [22, 22], 'checkboxes keep one square shape');
      }
      await page.locator('#copyright-signature').fill('Synthetic Rights Holder');
      await page.getByRole('button', { name: 'Prepare notice', exact: true }).click();
      const preview = page.getByLabel('Prepared copyright notice', { exact: true });
      await preview.waitFor();
      assert.match(await preview.inputValue(), /Full name: Synthetic Rights Holder/);
      assert.match(await preview.inputValue(), /Fictional recording for a local test/);
      assert.equal(
        await page.locator('form [name]').count(),
        0,
        'private fields cannot be serialized by native form submission',
      );
      const draft = await page.getByRole('link', { name: 'Open email draft' }).getAttribute('href');
      assert(draft?.startsWith('mailto:'));
      assert.match(decodeURIComponent(draft!), /Synthetic Rights Holder/);
      await page.getByRole('button', { name: 'Clear form and preview' }).click();
      assert.equal(await preview.count(), 0);
      assert.equal(await page.locator('#copyright-email').inputValue(), '');
      assert.deepEqual(writes, [], 'preparing and clearing a notice makes no server mutation');
      await page.goto(`${origin}/patch-notes`);
      await page.getByRole('heading', { name: releases[0].title, exact: true }).waitFor();
      assert.equal(
        await page.locator('.timeline article').first().locator('.stamp > span').textContent(),
        `v${releases[0].version}`,
      );
      assert.deepEqual(errors, []);
    },
  );
}

test('a page whose files are missing during an update loads again, but not forever', async (context) => {
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_PATH,
    args: ['--no-sandbox'],
  });
  context.after(() => browser.close());
  for (const missing of [2, Infinity]) {
    const page = await (await browser.newContext()).newPage();
    let loads = 0;
    await page.clock.install();
    await page.route('**/api/**', (route) => route.fulfill({ json: {} }));
    await page.route('**/afterparty-app/**', (route) =>
      loads <= missing ? route.fulfill({ status: 404, body: '' }) : route.fallback(),
    );
    page.on('request', (request) => {
      if (request.isNavigationRequest()) loads++;
    });
    await page.goto(`${origin}/games`);
    for (let i = 0; i < 12 && loads <= missing; i++) {
      await page.waitForLoadState('load');
      await page.clock.runFor(41_000);
      await page.waitForTimeout(150);
    }
    if (missing === 2) {
      await page.locator('html[data-motion]').waitFor({ state: 'attached' });
      await page.clock.runFor(120_000);
      await page.waitForTimeout(150);
      assert.equal(loads, 3, 'a page that works stays where it is');
      assert(await page.evaluate(() => document.styleSheets.length > 0));
    } else assert.equal(loads, 6, 'a lasting fault does not reload the page without end');
    await page.context().close();
  }
});

test('a page that works after all, or has no network, is not loaded again', async (context) => {
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_PATH,
    args: ['--no-sandbox'],
  });
  context.after(() => browser.close());
  for (const offline of [false, true]) {
    const page = await (await browser.newContext()).newPage();
    let loads = 0,
      failed = 0;
    await page.clock.install();
    await page.route('**/api/**', (route) => route.fulfill({ json: {} }));
    // Either one preload fails and the import that follows works, or nothing arrives.
    await page.route('**/afterparty-app/**/*.js', (route) =>
      loads === 1 && (offline || !failed++) ? route.abort() : route.fallback(),
    );
    page.on('request', (request) => {
      if (request.isNavigationRequest()) loads++;
    });
    await page.goto(`${origin}/games`);
    if (offline) {
      await page.context().setOffline(true);
      await page.clock.runFor(120_000);
      await page.waitForTimeout(150);
      assert.equal(loads, 1);
      await page.getByRole('heading', { level: 1 }).waitFor();
      await page.context().setOffline(false);
      await page.locator('html[data-motion]').waitFor({ state: 'attached' });
      assert.equal(loads, 2, 'the page loads again when the network is back');
    } else {
      await page.locator('html[data-motion]').waitFor({ state: 'attached' });
      assert.equal(failed > 0, true);
      assert(await page.evaluate(() => sessionStorage.getItem('afterparty:reloads')));
      await page.clock.runFor(120_000);
      await page.waitForTimeout(150);
      assert.equal(loads, 1, 'somebody may already be using it');
    }
    await page.context().close();
  }
});

test('the site can be installed with the logo as its icon', async (t) => {
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_PATH,
    args: ['--no-sandbox'],
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const violations: string[] = [];
  page.on('console', (message) => {
    if (/Content Security Policy/i.test(message.text())) violations.push(message.text());
  });
  await page.goto(`${origin}/tv`);
  const session = await page.context().newCDPSession(page);
  // The browser's own reading of it, under the policy of the page.
  const read = await session.send('Page.getAppManifest');
  assert.equal(read.url, `${origin}/manifest.webmanifest`);
  assert.deepEqual(read.errors, []);
  assert.deepEqual(violations, []);
  const response = await page.request.get(read.url);
  assert.match(response.headers()['content-type'], /^application\/(manifest\+)?json/);
  const manifest = await response.json();
  assert.equal(manifest.name, 'Afterparty');
  assert.equal(manifest.display, 'standalone');
  for (const field of ['id', 'start_url', 'scope']) assert.equal(manifest[field], '/');
  assert.equal('share_target' in manifest, false);
  const touch = await page.locator('link[rel="apple-touch-icon"]').getAttribute('href');
  for (const { src, sizes } of [...manifest.icons, { src: touch, sizes: '180x180' }]) {
    const icon = await page.request.get(new URL(src!, origin).href);
    assert.equal(icon.headers()['content-type'], 'image/png', src);
    const png = await icon.body();
    assert.equal(png.subarray(1, 4).toString(), 'PNG');
    assert.equal(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`, sizes, src);
  }
  assert.equal(await page.evaluate(() => navigator.serviceWorker?.controller ?? null), null);
});
