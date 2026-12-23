import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COUNTER_LOG_INTERVAL_MS, Counters } from '../src/counters.ts';

function fixture() {
  const clock = { now: 1_000 },
    lines: string[] = [];
  const counters = new Counters(() => clock.now);
  counters.log = (line) => lines.push(line);
  return { clock, lines, counters };
}

test('counts are kept per name and copied out', () => {
  const { counters } = fixture();
  counters.add('voice-join-timeout');
  counters.add('voice-join-timeout');
  counters.add('loudness-scan-done', 3);
  const seen = counters.snapshot();
  assert.deepEqual(seen, { 'loudness-scan-done': 3, 'voice-join-timeout': 2 });
  seen['voice-join-timeout'] = 99;
  assert.equal(counters.snapshot()['voice-join-timeout'], 2);
});

test('only short fixed codes are kept, and never more than the limit', () => {
  const { counters } = fixture();
  for (const name of [
    'https://media.example/secret',
    '123456789012345678',
    'Some Song',
    'a'.repeat(60),
    '',
    '__proto__',
  ])
    counters.add(name);
  assert.deepEqual(counters.snapshot(), {});
  const letters = [...'abcdefghijklmnopqrstuvwxyz'];
  for (const a of letters) for (const b of letters) counters.add(`event-${a}${b}`);
  assert.equal(Object.keys(counters.snapshot()).length, 64);
  counters.add('event-aa');
  assert.equal(counters.snapshot()['event-aa'], 2, 'known names still count when the list is full');
});

test('the counts are logged at most once a day', () => {
  const { clock, lines, counters } = fixture();
  counters.add('voice-join-rescued');
  assert.deepEqual(lines, []);
  clock.now += COUNTER_LOG_INTERVAL_MS;
  for (let n = 0; n < 5; n++) counters.add('voice-join-rescued');
  assert.deepEqual(lines, ['core-counters {"voice-join-rescued":2}']);
  clock.now += COUNTER_LOG_INTERVAL_MS - 1;
  counters.add('voice-join-rescued');
  assert.equal(lines.length, 1);
  clock.now += 1;
  counters.add('voice-join-rescued');
  assert.equal(lines[1], 'core-counters {"voice-join-rescued":8}');
});
