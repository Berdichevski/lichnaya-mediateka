import test from 'node:test';
import assert from 'node:assert/strict';
import { seekPlayback, timeIsBuffered } from '../lib/playback-seeking.ts';

function video(ranges = []) {
  return {
    currentTime: 20,
    duration: 100,
    buffered: { length: ranges.length, start: index => ranges[index][0], end: index => ranges[index][1] },
  };
}

test('a seek inside the buffer does not restart HLS', () => {
  const target = video([[0, 40]]); let stopped = 0; let started = 0;
  const result = seekPlayback(target, { stopLoad: () => stopped++, startLoad: () => started++ }, 30);
  assert.deepEqual(result, { position: 30, buffered: true });
  assert.equal(target.currentTime, 30); assert.equal(stopped, 0); assert.equal(started, 0);
});

test('an unbuffered seek aborts the stale fragment and starts at the requested position', () => {
  const target = video([[0, 25]]); const calls = [];
  const result = seekPlayback(target, { stopLoad: () => calls.push('stop'), startLoad: value => calls.push(['start', value]) }, 80);
  assert.deepEqual(result, { position: 80, buffered: false });
  assert.deepEqual(calls, ['stop', ['start', 80]]);
});

test('seek positions are clamped and buffer tolerance avoids needless reloads', () => {
  const target = video([[0, 10]]);
  assert.equal(timeIsBuffered(target, 10.25), true);
  assert.equal(seekPlayback(target, null, 120).position, 100);
  assert.equal(seekPlayback(target, null, -10).position, 0);
});
