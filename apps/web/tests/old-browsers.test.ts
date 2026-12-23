// Televisions and old phones keep the browser they came with. The floor is Chromium 94 and
// Safari 15.4, see docs/TOOLCHAIN.md. These tests hold it without starting an old browser.
import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { anySignal, throwIfAborted, timeoutSignal } from '../../../lib/abort-signals.ts';

const repository = fileURLToPath(new URL('../../../', import.meta.url));

/** Missing in at least one browser on the floor, with what to use instead. */
const MISSING: [RegExp, string][] = [
  [/\bAbortSignal\s*\.\s*(?:any|timeout)\b/, 'lib/abort-signals.ts'],
  [/\.\s*throwIfAborted\b/, 'throwIfAborted(signal) from lib/abort-signals.ts'],
  [/\.\s*to(?:Sorted|Reversed|Spliced)\b/, 'a copy: [...list].sort()'],
  [/\b(?:Object|Map)\s*\.\s*groupBy\b/, 'a Map filled in a loop'],
  [/\bPromise\s*\.\s*(?:withResolvers|try)\b/, 'new Promise()'],
  [/\bURL\s*\.\s*(?:parse|canParse)\b/, 'new URL() in a try block'],
  [/\bArray\s*\.\s*fromAsync\b/, 'a loop'],
  [/\bstructuredClone\b/, 'a spread copy'],
  [/\.\s*(?:values|keys|entries)\(\)\s*\.\s*(?:map|filter|toArray|find|some|every)\b/, '[...x]'],
  [/\.\s*(?:isSubsetOf|isSupersetOf|isDisjointFrom|symmetricDifference)\b/, 'a filter'],
  [/\(\?<[=!]/, 'a captured group'],
];

/** The helpers, and a Core file of which the website only reads the shape of a link. */
const EXEMPT = ['lib/abort-signals.ts', 'services/core/src/apple-music.ts'];

/** Everything the browser can load: the website and what it imports from the rest. */
function browserSources() {
  const found = new Map<string, string>(),
    waiting = globSync('apps/web/src/**/*.{ts,svelte}', { cwd: repository })
      .map((file) => resolve(repository, file))
      .filter((file) => !/[\\/]lib[\\/]server[\\/]|server\.ts$|\.d\.ts$/.test(file));
  for (let file = waiting.pop(); file; file = waiting.pop()) {
    if (found.has(file)) continue;
    const source = readFileSync(file, 'utf8');
    found.set(file, source);
    for (const [, kind, path] of source.matchAll(
      /\b(?:import|export)\s+(type\s)?(?:[^'";]*?\bfrom\s+)?['"](\.{1,2}\/[^'"]+)['"]/g,
    )) {
      if (kind || /\.(?:json|css)$/.test(path)) continue;
      waiting.push(
        resolve(
          dirname(file),
          path.endsWith('.ts') || path.includes('.svelte') ? path : `${path}.ts`,
        ),
      );
    }
  }
  return found;
}

test('no browser code calls what a 2023 television does not have', () => {
  const sources = browserSources(),
    names = [...sources.keys()].map((file) => relative(repository, file).replaceAll('\\', '/'));
  for (const expected of [
    'lib/live-clock.ts',
    'lib/browser-storage.ts',
    'services/core/src/matching.ts',
    'services/core/src/guess-audio-format.ts',
    'apps/web/src/lib/rooms/RoomDirectory.svelte',
  ])
    assert(names.includes(expected), `${expected} is checked`);
  const faults: string[] = [];
  for (const [file, source] of sources) {
    const name = relative(repository, file).replaceAll('\\', '/');
    if (EXEMPT.includes(name)) continue;
    source.split('\n').forEach((line, index) => {
      if (/^\s*(?:\/\/|\*|\/\*)/.test(line)) return;
      for (const [pattern, instead] of MISSING)
        if (pattern.test(line)) faults.push(`${name}:${index + 1} use ${instead}`);
    });
  }
  assert.deepEqual(faults, []);
});

/** Runs as the browsers without these methods do. */
async function without(methods: readonly string[], run: () => Promise<void> | void) {
  const kept = methods.map(
    (name) =>
      [
        name === 'throwIfAborted' ? AbortSignal.prototype : AbortSignal,
        name,
        Object.getOwnPropertyDescriptor(
          name === 'throwIfAborted' ? AbortSignal.prototype : AbortSignal,
          name,
        )!,
      ] as const,
  );
  for (const [owner, name] of kept) delete (owner as unknown as Record<string, unknown>)[name];
  try {
    await run();
  } finally {
    for (const [owner, name, descriptor] of kept) Object.defineProperty(owner, name, descriptor);
  }
}

for (const methods of [[], ['any', 'timeout', 'throwIfAborted']] as const) {
  const engine = methods.length ? 'an old engine' : 'a new engine';
  test(`a time limit ends a request with the reason, in ${engine}`, () =>
    without(methods, async () => {
      const user = new AbortController(),
        limited = anySignal([user.signal, timeoutSignal(20)]);
      assert.equal(limited.aborted, false);
      assert.doesNotThrow(() => throwIfAborted(limited));
      await new Promise((resolve) => limited.addEventListener('abort', resolve));
      assert.equal(limited.reason.name, 'TimeoutError');
      assert.throws(() => throwIfAborted(limited), { name: 'TimeoutError' });
      assert.equal(user.signal.aborted, false);
    }));
  test(`the first abort decides, also one from before, in ${engine}`, () =>
    without(methods, () => {
      const [first, second] = [new AbortController(), new AbortController()],
        both = anySignal([first.signal, second.signal]);
      second.abort('left the room');
      first.abort('too late');
      assert.equal(both.reason, 'left the room');
      const already = anySignal([new AbortController().signal, first.signal]);
      assert.equal(already.aborted, true);
      assert.equal(already.reason, 'too late');
    }));
}

test('an old engine lets go of a long-lived signal when the request is over', () =>
  without(['any', 'timeout'], async () => {
    const room = new AbortController();
    let listeners = 0;
    const { addEventListener, removeEventListener } = room.signal;
    room.signal.addEventListener = (...args: Parameters<typeof addEventListener>) => {
      listeners++;
      return addEventListener.apply(room.signal, args);
    };
    room.signal.removeEventListener = (...args: Parameters<typeof removeEventListener>) => {
      listeners--;
      return removeEventListener.apply(room.signal, args);
    };
    const requests = Array.from({ length: 50 }, () => anySignal([room.signal, timeoutSignal(5)]));
    assert.equal(listeners, 50);
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert(requests.every((signal) => signal.aborted));
    assert.equal(listeners, 0);
  }));

test('an engine that keeps no reason still says why', () =>
  without(['any', 'timeout'], async () => {
    const abort = AbortController.prototype.abort,
      reason = Object.getOwnPropertyDescriptor(AbortSignal.prototype, 'reason')!;
    // Chromium 94 has neither the argument nor the property.
    AbortController.prototype.abort = function () {
      abort.call(this);
    };
    delete (AbortSignal.prototype as unknown as Record<string, unknown>).reason;
    try {
      const user = new AbortController(),
        both = anySignal([user.signal]);
      user.abort();
      assert.equal(both.reason.name, 'AbortError');
      assert.throws(() => throwIfAborted(user.signal), { name: 'AbortError' });
      // The request reads the reason while the abort event runs, not after it.
      const limited = anySignal([new AbortController().signal, timeoutSignal(20)]);
      const heard = await new Promise((resolve) =>
        limited.addEventListener('abort', () => resolve(limited.reason?.name)),
      );
      assert.equal(heard, 'TimeoutError');
      assert.equal(limited.reason.name, 'TimeoutError');
    } finally {
      AbortController.prototype.abort = abort;
      Object.defineProperty(AbortSignal.prototype, 'reason', reason);
    }
  }));
