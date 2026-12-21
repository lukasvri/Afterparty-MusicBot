import assert from 'node:assert/strict';
import { test } from 'node:test';
import { playbackShare, queueTime } from '../src/lib/rooms/queue-time.ts';

const song = (duration: number, live = false) => ({ duration, live });

test('the queue time is rounded to what a person would say', () => {
  assert.equal(queueTime([]), '');
  assert.equal(queueTime([song(20)]), '1 min');
  assert.equal(queueTime([song(302), song(214)]), '9 min');
  assert.equal(queueTime([song(3600)]), '1 h');
  assert.equal(queueTime([song(5400), song(302), song(214)]), '1 h 39 min');
  // Rounding must never read "60 min" or "1 h 60 min".
  assert.equal(queueTime([song(3590)]), '1 h');
  assert.equal(queueTime([song(7190)]), '2 h');
});

test('live and unknown lengths are left out and marked as a lower bound', () => {
  assert.equal(queueTime([song(0, true)]), '');
  assert.equal(queueTime([song(600), song(0, true)]), '10 min +');
  assert.equal(queueTime([song(600), song(Number.NaN)]), '10 min +');
  assert.equal(queueTime([song(600), song(3600, true)]), '10 min +');
});

test('the playback share stays inside the song', () => {
  assert.equal(playbackShare(60, 240), 0.25);
  assert.equal(playbackShare(-4, 240), 0);
  assert.equal(playbackShare(500, 240), 1);
  assert.equal(playbackShare(10, 0), 0);
  assert.equal(playbackShare(Number.NaN, 240), 0);
});
