import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPlayerLead, MAX_TRIM_SECONDS, trimAfterStart } from '../lib/player-lead.ts';
import { createPlaybackCorrection, playbackTarget } from '../lib/playback-sync.ts';
import type { Room } from '../lib/types.ts';

test('a slow device needs one late start to be in time for the next', () => {
  const lead = createPlayerLead();
  const delay = 3.4;
  const start = () => lead.seconds('seek') - delay;
  assert(start() < -3);
  lead.learn('seek', start());
  assert(Math.abs(start()) < 0.001);
  // Later starts vary, so they move the estimate only halfway.
  lead.learn('seek', -0.2);
  assert(Math.abs(start() - 0.1) < 0.001);
  assert.equal(createPlayerLead().seconds('seek') < 1, true, 'devices do not share a value');
});

test('advertisements, stalls and damaged storage teach nothing', () => {
  const lead = createPlayerLead('{"load":1.5,"seek":-1,"far":"2","play":99}'),
    fresh = createPlayerLead();
  assert.equal(lead.seconds('load'), 1.5);
  for (const kind of ['seek', 'far', 'play'] as const)
    assert.equal(lead.seconds(kind), fresh.seconds(kind));
  for (const ahead of [-15, 9, NaN, Infinity]) lead.learn('load', ahead);
  assert.equal(lead.seconds('load'), 1.5);
  for (const saved of ['{', 'null', '7', '[]', ''])
    assert.equal(createPlayerLead(saved).seconds('load'), fresh.seconds('load'));
});

test('what was measured survives a reload, and only that', () => {
  const lead = createPlayerLead();
  assert.equal(String(lead), '{}');
  lead.learn('load', -0.7);
  assert.equal(createPlayerLead(String(lead)).seconds('load'), lead.seconds('load'));
  assert.deepEqual(Object.keys(JSON.parse(String(lead))), ['load']);
  for (let i = 0; i < 50; i++) lead.learn('load', -4);
  assert.equal(lead.seconds('load'), 5);
  for (let i = 0; i < 50; i++) lead.learn('load', 4);
  assert.equal(lead.seconds('load'), 0);
  assert.equal(lead.seekKind(-300), 'far');
  assert.equal(lead.seekKind(3), 'seek');
});

test('a trim closes a small rest exactly and is always short', () => {
  for (const ahead of [0.3, 0.1, -0.05, -0.29]) {
    const plan = trimAfterStart(ahead)!;
    assert(plan.ms <= 1200);
    assert(Math.abs(ahead + ((plan.rate - 1) * plan.ms) / 1000) < 0.001);
  }
  for (const ahead of [0, 0.03, -0.03, MAX_TRIM_SECONDS + 0.01, -2, NaN])
    assert.equal(trimAfterStart(ahead), null);
});

test('the shared start is announced before it comes, and never for a stopped or stale room', () => {
  const room = { playing: true, position: 0, serverTime: 1000, startsAt: 2500 } as Room;
  assert.deepEqual(playbackTarget(room, 0, 500), {
    position: 0,
    playing: false,
    stale: false,
    startsIn: 1000,
  });
  assert.equal(playbackTarget(room, 0, 1500).startsIn, 0);
  assert.equal(playbackTarget(room, 0, 1500).playing, true);
  assert.equal(playbackTarget({ ...room, playing: false }, 0, 500).startsIn, 0);
  const live = { ...room, syncSource: 'live', syncValidForMs: 400 } as Room;
  assert.equal(playbackTarget(live, 0, 500).startsIn, 0);
});

test('separate stalls are each corrected at once when the seek before them worked', () => {
  const correction = createPlaybackCorrection();
  let drift = 0,
    last = -Infinity,
    behindSince = 0;
  const waits: number[] = [];
  for (let now = 0; now < 15 * 60000; now += 250) {
    if (now && now % 25000 === 0) {
      drift = 3;
      behindSince = now;
    }
    correction.observe(drift, now);
    if (!correction.shouldCorrect(100, 100 - drift, now, last)) continue;
    waits.push(now - behindSince);
    drift = 0;
    last = now;
  }
  assert(waits.length >= 35);
  assert(Math.max(...waits) <= 1000, `waited ${Math.max(...waits)} ms`);
});

test('a device that is far behind after every seek is not sought forever', () => {
  const correction = createPlaybackCorrection();
  let seeks = 0,
    last = -Infinity;
  for (let now = 0; now < 90000; now += 250) {
    // Each seek lands about 3.4 seconds late, a little more or less each time.
    const lag = 3.4 + (seeks % 3) * 0.3;
    correction.observe(lag, now);
    if (!correction.shouldCorrect(100, 100 - lag, now, last)) continue;
    seeks++;
    last = now;
  }
  assert(seeks >= 2 && seeks <= 6, `${seeks} seeks`);
});
