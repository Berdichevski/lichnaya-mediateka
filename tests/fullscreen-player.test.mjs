import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

test('fullscreen video keeps fixed viewport geometry while controls fade over it', async () => {
  const css = await readFile(new URL('../app/globals.css', import.meta.url), 'utf8');
  const selector = String.raw`\.player-frame:is\(:fullscreen, \.player-pseudo-fullscreen\)`;
  assert.match(css, /\.player-frame:fullscreen \{[^}]*width: 100% !important;[^}]*height: 100% !important;[^}]*overflow: hidden !important;/s);
  assert.doesNotMatch(css.match(/\.player-frame:fullscreen \{([^}]*)\}/)?.[1] ?? '', /position: fixed|inset: 0|contain: strict/);
  assert.match(css, /\.player-frame\.player-pseudo-fullscreen \{[^}]*position: fixed !important;[^}]*inset: 0 !important;[^}]*overflow: hidden !important;/s);
  assert.match(css, new RegExp(`${selector} \\.video-stage \\{[^}]*position: absolute;[^}]*inset: 0;[^}]*overflow: hidden;`, 's'));
  assert.match(css, new RegExp(`${selector} \\.video-stage \\.video-element \\{[^}]*position: absolute;[^}]*object-fit: contain;[^}]*object-position: center center;`, 's'));
  assert.match(css, new RegExp(`${selector} \\.player-controls \\{[^}]*position: absolute;[^}]*inset: auto 0 0;[^}]*max-height: 100%;[^}]*overflow: hidden;[^}]*transition: opacity \\.2s ease;`, 's'));
  const hiddenRule = css.match(/\.player-frame:is\(:fullscreen, \.player-pseudo-fullscreen\)\.controls-hidden \.player-controls \{([^}]*)\}/)?.[1] ?? '';
  assert.match(hiddenRule, /opacity: 0/);
  assert.doesNotMatch(hiddenRule, /transform:/);
});

test('fullscreen prefers element fullscreen and falls back to native iPad video only when required', async () => {
  const [source, hook] = await Promise.all([
    readFile(new URL('../app/watch/[mediaId]/video-player.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../app/watch/[mediaId]/use-fullscreen-controls.ts', import.meta.url), 'utf8'),
  ]);
  assert.match(source, /frame\.requestFullscreen\(\{ navigationUI: 'hide' \}\)/);
  assert.match(source, /if \(video\?\.webkitEnterFullscreen\) video\.webkitEnterFullscreen\(\)/);
  assert.match(source, /else setPseudoFullscreen\(true\)/);
  assert.match(source, /frame\.dispatchEvent\(new Event\('renflix:fullscreenchange'\)\)/);
  assert.match(hook, /fullscreen = document\.fullscreenElement === frame \|\| managedFullscreen/);
  assert.match(hook, /classList\.toggle\('player-fullscreen-active', managedFullscreen\)/);
  assert.match(hook, /event\.key === 'Escape'/);
});

test('fullscreen mode locks page and internal player scrolling', async () => {
  const css = await readFile(new URL('../app/globals.css', import.meta.url), 'utf8');
  const hook = await readFile(new URL('../app/watch/[mediaId]/use-fullscreen-controls.ts', import.meta.url), 'utf8');
  assert.match(css, /html\.player-fullscreen-active \{[^}]*position: fixed;[^}]*overflow: hidden !important;/s);
  assert.match(css, /body\.player-fullscreen-active \{[^}]*position: fixed;[^}]*overflow: hidden !important;/s);
  assert.match(hook, /frame\.addEventListener\('scroll', onScroll\)/);
  assert.match(hook, /frame\.addEventListener\('wheel', onWheel, \{ passive: false \}\)/);
  assert.match(hook, /if \(fullscreen\) event\.preventDefault\(\)/);
  assert.match(hook, /visualViewport\?\.addEventListener\('resize', pinToFullscreenViewport\)/);
  assert.match(hook, /visualViewport\?\.addEventListener\('scroll', pinToFullscreenViewport\)/);
  assert.match(hook, /frame\.scrollTop = 0/);
  assert.match(hook, /frame\.scrollLeft = 0/);
});
