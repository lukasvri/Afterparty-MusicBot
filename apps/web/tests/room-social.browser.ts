// Synthetic grants and an isolated SSE boundary; no live Discord or provider requests.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium } from 'playwright';
import type { SocialState } from '../../../services/core/src/social.ts';
import { openRoomTab } from './room-fixture.ts';
const origin = new URL(process.env.PREVIEW_URL ?? 'http://127.0.0.1:5174').origin;
assert(['localhost', '127.0.0.1'].includes(new URL(origin).hostname));
const code = 'TESTROOM',
  playbackKey = 'synthetic-playback';
for (const width of [1440, 390])
  test(`native room keeps reactions, moments and Games without player games at ${width}px`, async () => {
    const browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH,
      headless: true,
      args: ['--no-sandbox'],
    });
    const page = await browser.newPage({
      viewport: { width, height: 1000 },
      reducedMotion: 'reduce',
    });
    page.setDefaultTimeout(12000);
    const errors: string[] = [],
      writes: Array<Record<string, unknown>> = [];
    let joins = 0;
    const social: SocialState = {
      scope: 'room',
      scopeId: code,
      playbackKey,
      revision: 5,
      enabled: true,
      reactions: [],
      highlights: [],
      bingo: null,
    };
    page.on('pageerror', (error) => errors.push(error.message));
    await page.addInitScript(
      ({ code }) => {
        localStorage.setItem(`afterparty-host:${code}`, 'a'.repeat(64));
        const original = window.fetch;
        window.fetch = async (input, init) => {
          const value =
            typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
          if (!value.endsWith('/api/social/stream')) return original(input, init);
          return new Response(
            new ReadableStream({
              start(controller) {
                init?.signal?.addEventListener(
                  'abort',
                  () => {
                    try {
                      controller.close();
                    } catch {
                      /* retired */
                    }
                  },
                  { once: true },
                );
              },
            }),
            { headers: { 'Content-Type': 'text/event-stream' } },
          );
        };
      },
      { code },
    );
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      const path = url.pathname;
      if (!path.startsWith('/api/')) return route.continue();
      if (path === `/api/rooms/${code}`)
        return route.fulfill({
          json: {
            code,
            playbackKey,
            name: 'Synthetic social room',
            current: {
              id: 'synthetic01',
              title: 'Synthetic soundtrack',
              artist: 'Test artist',
              duration: 240,
              live: false,
              image: '',
              embeddable: true,
            },
            queue: [],
            playing: false,
            position: 32,
            version: 1,
            serverTime: Date.now(),
            viewers: 3,
            isHost: true,
            isOwner: true,
            expiresAt: Date.now() + 3600000,
          },
        });
      if (path === '/api/social') {
        const body = route.request().postDataJSON() as Record<string, unknown>;
        assert.equal(body.scopeId, code);
        assert.equal(body.scope, 'room');
        assert.equal(body.playbackKey, playbackKey);
        assert.equal(route.request().headers().authorization, `Bearer ${'a'.repeat(64)}`);
        if (body.action === 'join') {
          joins++;
          return route.fulfill({
            json: { social, token: 'synthetic.scoped-grant', canManage: true },
          });
        }
        if (body.action === 'read') return route.fulfill({ json: { social, canManage: true } });
        writes.push(body);
        assert.equal(body.token, 'synthetic.scoped-grant');
        if (body.action !== 'reaction') assert.equal(body.revision, social.revision);
        if (body.action === 'reaction')
          social.reactions.push({
            id: String(body.eventId),
            emoji: String(body.emoji),
            at: Date.now(),
          });
        else if (body.action === 'highlight') {
          social.highlights.push({
            id: String(body.eventId),
            text: String(body.text),
            videoId: 'synthetic01',
            position: 32,
            at: Date.now(),
          });
          social.revision++;
        }
        return route.fulfill({ json: { social, canManage: true } });
      }
      if (path === '/api/history' || path === '/api/videos')
        return route.fulfill({ json: { videos: [] } });
      return route.fulfill({
        status: 503,
        json: { error: 'Synthetic unavailable optional endpoint' },
      });
    });
    try {
      await page.goto(`${origin}/?room=${code}`);
      await page.getByText('Synthetic soundtrack', { exact: true }).first().waitFor();
      await openRoomTab(page);
      const games = page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', {
        name: 'Games',
        exact: true,
      });
      assert.equal(await games.getAttribute('href'), `/games?room=${code}`);
      assert.equal(await page.getByRole('link', { name: 'Play Guess the Song' }).count(), 0);
      assert.equal(joins, 0, 'listening alone must not request a grant');
      const bar = page.getByRole('region', { name: 'Reactions' });
      const accepted = page.waitForResponse(
        (response) =>
          response.url().endsWith('/api/social') &&
          response.request().postDataJSON().action === 'reaction',
      );
      await bar.getByRole('button', { name: 'Fire', exact: true }).click();
      const floating = bar.locator('.stage span');
      await floating.waitFor();
      assert.equal((await accepted).status(), 200);
      assert.equal(await floating.count(), 1, 'a press shows once');
      // YouTube's player must never be covered.
      const [stage, video] = await Promise.all([
        bar.locator('.stage').boundingBox(),
        page.locator('.audio-stage').boundingBox(),
      ]);
      assert(stage && video && stage.y >= video.y + video.height);
      const section = page.getByRole('region', { name: 'Shared moments' });
      await section.getByRole('button', { name: 'Open moments' }).click();
      await section.getByLabel('What made this moment?').fill('The synthetic chorus');
      await section.getByRole('button', { name: 'Save this moment' }).click();
      const moment = section.getByRole('link', { name: /The synthetic chorus/ });
      await moment.waitFor();
      assert.equal(
        await moment.getAttribute('href'),
        'https://www.youtube.com/watch?v=synthetic01&t=32s',
      );
      assert.equal(await section.getByRole('button', { name: 'Concert bingo' }).count(), 0);
      await page.waitForTimeout(1200);
      assert.equal(joins, 2, 'the bar and the panel each join once, and polling never again');
      assert.deepEqual(
        writes.map((write) => write.action),
        ['reaction', 'highlight'],
      );
      assert.equal(new Set(writes.map((write) => write.eventId)).size, 2);
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      assert.deepEqual(errors, []);
      await section.getByRole('button', { name: 'Close moments' }).click();
      assert.equal(await section.getByLabel('What made this moment?').count(), 0);
    } finally {
      await browser.close();
    }
  });
