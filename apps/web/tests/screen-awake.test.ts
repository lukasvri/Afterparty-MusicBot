import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { keepAwake } from '../src/lib/ui/screen-awake.ts';

/** A page, and a screen that notes every lock it is asked for. */
function screen(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const state = { asked: 0, held: 0, refuse: false, slow: undefined as Promise<void> | undefined };
  const locks: { released: boolean; release: () => Promise<void> }[] = [];
  const wakeLock = {
    async request() {
      state.asked++;
      await state.slow;
      if (state.refuse || page.visibilityState !== 'visible') throw new Error('NotAllowedError');
      state.held++;
      const lock = {
        released: false,
        async release() {
          if (!lock.released) state.held--;
          lock.released = true;
        },
      };
      locks.push(lock);
      return lock;
    },
  };
  for (const [name, value] of Object.entries({ document: page, navigator: { wakeLock } })) {
    const before = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() =>
      before
        ? Object.defineProperty(globalThis, name, before)
        : Reflect.deleteProperty(globalThis, name),
    );
  }
  return {
    state,
    show(visible: boolean) {
      page.visibilityState = visible ? 'visible' : 'hidden';
      // The browser takes every lock back from a hidden page.
      if (!visible) for (const lock of locks) void lock.release();
      page.dispatchEvent(new Event('visibilitychange'));
    },
    press: () => page.dispatchEvent(new Event('click')),
    settled: async () => {
      for (let turn = 0; turn < 10; turn++) await Promise.resolve();
    },
  };
}

test('the screen stays on until it is let go', async (t) => {
  const { state, settled, show } = screen(t);
  const rest = keepAwake(60_000);
  await settled();
  assert.deepEqual([state.asked, state.held], [1, 1]);
  rest();
  await settled();
  assert.equal(state.held, 0);
  show(false);
  show(true);
  await settled();
  assert.equal(state.asked, 1, 'nothing is asked for afterwards');
});

test('a hidden page lets go, and asks again without getting more time', async (t) => {
  const { state, settled, show } = screen(t);
  keepAwake(60_000);
  await settled();
  t.mock.timers.tick(40_000);
  show(false);
  await settled();
  assert.equal(state.held, 0);
  show(true);
  await settled();
  assert.deepEqual([state.asked, state.held], [2, 1]);
  t.mock.timers.tick(19_000);
  await settled();
  assert.equal(state.held, 1);
  t.mock.timers.tick(1_000);
  await settled();
  assert.equal(state.held, 0, 'the limit counts from the start');
  show(false);
  show(true);
  await settled();
  assert.equal(state.asked, 2);
});

test('an answer that comes after leaving is given back', async (t) => {
  const { state, settled } = screen(t);
  let answer = () => {};
  state.slow = new Promise((resolve) => (answer = resolve));
  const rest = keepAwake(60_000);
  rest();
  answer();
  await settled();
  assert.deepEqual([state.asked, state.held], [1, 0]);
});

test('a page that returns before the first answer still gets its lock', async (t) => {
  const { state, settled, show } = screen(t);
  let answer = () => {};
  state.slow = new Promise((resolve) => (answer = resolve));
  const rest = keepAwake(60_000);
  show(false);
  answer();
  state.slow = undefined;
  show(true);
  await settled();
  assert.equal(state.held, 1);
  rest();
});

test('a refusal is quiet, and the next press asks again', async (t) => {
  const { state, settled, press } = screen(t);
  state.refuse = true;
  const rest = keepAwake(60_000);
  await settled();
  assert.deepEqual([state.asked, state.held], [1, 0]);
  state.refuse = false;
  press();
  await settled();
  assert.deepEqual([state.asked, state.held], [2, 1]);
  press();
  await settled();
  assert.equal(state.asked, 2);
  rest();
});

test('a browser without the feature is left alone', (t) => {
  screen(t);
  Reflect.deleteProperty(navigator, 'wakeLock');
  keepAwake(60_000)();
});
