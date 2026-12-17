import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import ts from 'typescript';
import * as navigation from '../lib/title-navigation.ts';

const source = await readFile(new URL('../app/title/[titleId]/title-detail.tsx', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS } }).outputText;
const require = createRequire(import.meta.url);
const episode = (id, seasonNumber, episodeNumber) => ({ id, seasonNumber, episodeNumber, episodeTitle: id, fileName: `${id}.mp4`, subtitles: [], qualities: [] });
const series = { id: 'series', name: 'Сериал', kind: 'series', media: [episode('s3e2', 3, 2), episode('s1e2', 1, 2), episode('s3e1', 3, 1), episode('s1e1', 1, 1)] };

// Exercise the real component and callbacks as a unit, without a browser or DOM.
// The state hook is synchronous here; other React element creation is unchanged.
function harness(title, progress = {}) {
  let state;
  const mod = { exports: {} };
  const dependencies = (name) => {
    if (name === 'react') return { ...require('react'), useState(initial) { state ??= initial; return [state, (value) => { state = value; }]; } };
    if (name === '@/lib/title-navigation') return navigation;
    if (name.startsWith('@/app/components/')) return { default: () => null };
    return require(name);
  };
  new Function('require', 'module', 'exports', compiled)(dependencies, mod, mod.exports);
  return () => mod.exports.default({ title, progress });
}
function nodes(tree, predicate) {
  if (Array.isArray(tree)) return tree.flatMap((item) => nodes(item, predicate));
  if (!tree || typeof tree !== 'object' || !tree.props) return [];
  return [...(predicate(tree) ? [tree] : []), ...nodes(tree.props.children, predicate)];
}
const buttons = (tree) => nodes(tree, (node) => node.props.className === 'season-button');
const visibleEpisodes = (tree) => nodes(tree, (node) => Boolean(node.props['data-media-id'])).map((node) => node.props['data-media-id']);

test('one button per available season, sorted with no invented missing seasons', () => {
  const render = harness(series);
  const tree = render(), controls = buttons(tree);
  assert.equal(controls.length, 2);
  assert.deepEqual(controls.map((node) => node.props.children.join('')), ['Сезон 1', 'Сезон 3']);
  assert.deepEqual(controls.map((node) => node.props['aria-pressed']), [true, false]);
  assert.ok(controls.every((node) => node.props.type === 'button' && node.props['aria-controls'] === 'season-episodes'));
  assert.deepEqual(visibleEpisodes(tree), ['s1e1', 's1e2']);
  assert.equal(nodes(tree, (node) => node.type === 'select').length, 0);
  controls[1].props.onClick();
  assert.deepEqual(buttons(render()).map((node) => node.props['aria-pressed']), [false, true]);
  assert.deepEqual(visibleEpisodes(render()), ['s3e1', 's3e2']);
  buttons(render())[0].props.onClick();
  assert.deepEqual(visibleEpisodes(render()), ['s1e1', 's1e2']);
});

test('selected season still starts from the current viewer’s viewing progress', () => {
  const render = harness(series, { s3e1: { positionSeconds: 25, durationSeconds: 100, updatedAt: 1 } });
  assert.deepEqual(buttons(render()).map((node) => node.props['aria-pressed']), [false, true]);
  assert.deepEqual(visibleEpisodes(render()), ['s3e1', 's3e2']);
  assert.deepEqual(buttons(harness(series)()).map((node) => node.props['aria-pressed']), [true, false]);
});

test('single-season shows get one button; empty shows and films have no selector', () => {
  assert.equal(buttons(harness({ ...series, media: [episode('s2e1', 2, 1)] })()).length, 1);
  assert.equal(buttons(harness({ ...series, media: [] })()).length, 0);
  const film = harness({ ...series, kind: 'film', media: [episode('film', null, null)] })();
  assert.equal(buttons(film).length, 0); assert.deepEqual(visibleEpisodes(film), ['film']);
});

test('season controls wrap, keep labels on one line and expose focus/active states', async () => {
  const css = await readFile(new URL('../app/globals.css', import.meta.url), 'utf8');
  assert.match(css, /\.season-picker\s*\{[^}]*flex-wrap: wrap/);
  assert.match(css, /\.season-button\s*\{[^}]*min-height: 44px;[^}]*white-space: nowrap;/);
  assert.match(css, /\.season-button\[aria-pressed="true"\]/);
  assert.match(css, /\.season-button:focus-visible/);
});
