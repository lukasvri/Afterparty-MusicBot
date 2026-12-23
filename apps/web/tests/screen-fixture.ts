import type { Page } from 'playwright';

type Screen = Window & { screenLocks: { asked: number; held: number } };

/** A screen that notes who keeps it on. Headless Chromium has none. */
export const watchScreen = (page: Page) =>
  page.addInitScript(() => {
    const screen = { asked: 0, held: 0 };
    (window as unknown as Screen).screenLocks = screen;
    Object.defineProperty(navigator, 'wakeLock', {
      value: {
        async request() {
          screen.asked++;
          screen.held++;
          const lock = {
            released: false,
            async release() {
              if (!lock.released) screen.held--;
              lock.released = true;
            },
          };
          return lock;
        },
      },
    });
  });
export const screenHeld = (page: Page, held: number) =>
  page.waitForFunction((count) => (window as unknown as Screen).screenLocks.held === count, held);
export const screenAsked = (page: Page) =>
  page.evaluate(() => (window as unknown as Screen).screenLocks.asked);
