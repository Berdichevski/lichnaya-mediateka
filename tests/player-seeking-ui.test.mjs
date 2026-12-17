import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('player uses double-tap seek zones and no longer renders skip buttons', async () => {
  const [source, css] = await Promise.all([
    readFile(new URL('../app/watch/[mediaId]/video-player.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../app/globals.css', import.meta.url), 'utf8'),
  ]);
  assert.match(source, /className="video-interaction-layer"/);
  assert.match(source, /previous\.direction === direction && now - previous\.at <= 320/);
  assert.doesNotMatch(source, /className="control-button skip-control"/);
  assert.match(source, /onPointerUp=.*seekTo/);
  assert.match(source, /pendingSeekTarget\.current \?\? video\.currentTime/);
  assert.match(source, /window\.setTimeout\(\(\) => \{[\s\S]*?seekTo\(pending\);[\s\S]*?\}, 280\)/);
  assert.match(source, /if \(!sliderSeeking\.current\) scheduleSeek\(value\)/);
  assert.match(css, /\.video-interaction-layer\s*\{[^}]*touch-action: manipulation;/s);
});
