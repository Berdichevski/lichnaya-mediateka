import test from 'node:test';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { playbackSnapshot, replaceVideoSource } from '../lib/playback-source.ts';

class FakeVideo extends EventTarget {
  paused = false; ended = false; playbackRate = 1.5; volume = .35; muted = true; duration = 180;
  textTracks = [{ mode: 'disabled' }, { mode: 'showing' }]; src = '/original'; time = 83; calls = []; failLoad = false; blockPlay = false;
  get currentTime() { return this.time; }
  set currentTime(value) { this.calls.push(['seek', value]); this.time = value; queueMicrotask(() => this.dispatchEvent(new Event('seeked'))); }
  pause() { this.paused = true; this.dispatchEvent(new Event('pause')); }
  load() { this.calls.push(['load', this.src]); this.time = 0; this.playbackRate = 1; this.volume = 1; this.muted = false; this.textTracks.forEach((track) => track.mode = 'disabled'); queueMicrotask(() => this.dispatchEvent(new Event(this.failLoad ? 'error' : 'loadedmetadata'))); }
  async play() { this.calls.push(['play', this.time]); if (this.blockPlay) throw new Error('NotAllowedError'); this.paused = false; }
}

test('quality switching waits for new metadata, seeks, then restores playback settings', async () => {
  const video = new FakeVideo();
  const before = playbackSnapshot(video);
  assert.deepEqual(await replaceVideoSource(video, '/720p'), { playBlocked: false });
  assert.deepEqual(playbackSnapshot(video), before);
  assert.deepEqual(video.calls, [['load', '/720p'], ['seek', 83], ['play', 83]]);
  assert.equal(getEventListeners(video, 'loadedmetadata').length, 0);
  assert.equal(getEventListeners(video, 'error').length, 0);
});

test('a paused video stays paused, including at time zero', async () => {
  const video = new FakeVideo(); video.paused = true; video.time = 0;
  await replaceVideoSource(video, '/480p');
  assert.equal(video.paused, true);
  assert.deepEqual(video.calls, [['load', '/480p']]);
});

test('failed quality can roll back using the original snapshot, not zero', async () => {
  const video = new FakeVideo(); const before = playbackSnapshot(video); video.failLoad = true;
  await assert.rejects(replaceVideoSource(video, '/broken', { state: before }));
  video.failLoad = false;
  await replaceVideoSource(video, '/original', { state: before });
  assert.equal(video.currentTime, 83); assert.equal(video.paused, false);
});

test('Safari autoplay rejection is recoverable; cancellation never changes the source', async () => {
  const video = new FakeVideo(); video.blockPlay = true;
  assert.equal((await replaceVideoSource(video, '/720p')).playBlocked, true);
  assert.equal(video.currentTime, 83);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(replaceVideoSource(video, '/480p', { signal: controller.signal }), { name: 'AbortError' });
  assert.equal(video.src, '/720p');
});
