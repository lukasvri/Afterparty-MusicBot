import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { DiscordSink, FRAME_MS } from '../src/audio.ts';
import { AudioDiagnostics, TIMING_LOG_INTERVAL_MS } from '../src/audio-diagnostics.ts';
import { EVENT_LOOP_STALL_MS, Metrics } from '../src/metrics.ts';

type SteppedPlayer = { behaviors: { noSubscriber: string }; _stepPrepare: () => void };
const packet = () => Buffer.from([0xf8, 0xff, 0xfe]);
const turn = () => new Promise((resolve) => setImmediate(resolve));

test('the sink reports how long Discord waited when packets resume after an underrun', async () => {
  const sink = new DiscordSink(),
    stream = new Readable({ read() {} }),
    underruns: number[] = [];
  sink.onUnderrun = (durationMs) => underruns.push(durationMs);
  const player = sink.player as unknown as SteppedPlayer;
  player.behaviors.noSubscriber = 'play';
  try {
    sink.play(stream, 'synthetic');
    stream.push(packet());
    await turn();
    player._stepPrepare();
    for (let i = 0; i < 6; i++) player._stepPrepare();
    assert.deepEqual(underruns, [], 'nothing is reported while the gap is still open');
    stream.push(packet());
    await turn();
    player._stepPrepare();
    const gap = sink.diagnostics().maxConsecutiveMissedFrames;
    assert(gap > 0);
    assert.deepEqual(underruns, [gap * FRAME_MS]);
  } finally {
    sink.stop();
    stream.destroy();
  }
});

test('a deliberate pause is not reported as an underrun', async () => {
  const sink = new DiscordSink(),
    stream = new Readable({ read() {} }),
    underruns: number[] = [];
  sink.onUnderrun = (durationMs) => underruns.push(durationMs);
  const player = sink.player as unknown as SteppedPlayer;
  player.behaviors.noSubscriber = 'play';
  try {
    sink.play(stream, 'synthetic');
    sink.pause();
    for (let i = 0; i < 6; i++) player._stepPrepare();
    stream.push(packet());
    await turn();
    player._stepPrepare();
    assert.deepEqual(underruns, []);
  } finally {
    sink.stop();
    stream.destroy();
  }
});

test('timing incidents are kept as events and logged without flooding', () => {
  const diagnostics = new AudioDiagnostics(),
    lines: string[] = [];
  let now = 1_000;
  diagnostics.log = (line) => lines.push(line);
  diagnostics.now = () => now;
  diagnostics.note('event-loop-stall', 83.4);
  diagnostics.note('voice-underrun', 120);
  diagnostics.note('voice-underrun', 60);
  diagnostics.note('recovery');
  now += TIMING_LOG_INTERVAL_MS;
  diagnostics.note('voice-underrun', 40);
  assert.deepEqual(
    diagnostics.snapshot().events.map(({ reason, durationMs }) => [reason, durationMs]),
    [
      ['event-loop-stall', 83],
      ['voice-underrun', 120],
      ['voice-underrun', 60],
      ['recovery', 0],
      ['voice-underrun', 40],
    ],
  );
  assert.deepEqual(lines, [
    'core-audio-timing {"reason":"event-loop-stall","durationMs":83,"suppressed":0}',
    'core-audio-timing {"reason":"voice-underrun","durationMs":40,"suppressed":2}',
  ]);
});

test('metrics report an event-loop stall long enough to delay voice packets', async () => {
  const metrics = new Metrics(),
    stalls: number[] = [];
  metrics.onStall = (delayMs) => stalls.push(delayMs);
  try {
    await new Promise((resolve) => setTimeout(resolve, 60));
    const until = performance.now() + EVENT_LOOP_STALL_MS * 3;
    while (performance.now() < until);
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert(
      stalls.some((delay) => delay >= EVENT_LOOP_STALL_MS),
      String(stalls),
    );
  } finally {
    metrics.close();
  }
});
