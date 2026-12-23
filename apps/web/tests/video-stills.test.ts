import assert from 'node:assert/strict';
import { test } from 'node:test';
import { betweenStills, videoStills } from '../src/lib/ui/video-stills.ts';

const image = 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg';

test('only a YouTube video with a length has pictures from inside it', () => {
  assert.deepEqual(videoStills({ image, duration: 200 }), [
    image,
    ...[1, 2, 3].map((part) => `https://i.ytimg.com/vi/dQw4w9WgXcQ/mq${part}.jpg`),
  ]);
  assert.deepEqual(videoStills({ image, duration: 200, live: true }), [image]);
  assert.deepEqual(videoStills({ image, duration: 0 }), [image]);
  const other = 'https://i.ytimg.com.example.org/vi/dQw4w9WgXcQ/hqdefault.jpg';
  assert.deepEqual(videoStills({ image: other, duration: 200 }), [other]);
  assert.deepEqual(videoStills({ image: '', duration: 200 }), ['']);
});

test('the song moves through its pictures from the first to the last', () => {
  assert.deepEqual(betweenStills(0, 4), { from: 0, mix: 0 });
  assert.deepEqual(betweenStills(0.125, 4), { from: 0, mix: 0.5 });
  assert.deepEqual(betweenStills(0.5, 4), { from: 2, mix: 0 });
  // The last quarter stays on the last picture, also past the end.
  for (const share of [0.75, 1, 3]) assert.deepEqual(betweenStills(share, 4), { from: 2, mix: 1 });
  for (const share of [NaN, -1]) assert.deepEqual(betweenStills(share, 4), { from: 0, mix: 0 });
  assert.deepEqual(betweenStills(0.5, 1), { from: 0, mix: 0 });
  assert.deepEqual(betweenStills(0.5, 0), { from: 0, mix: 0 });
});
