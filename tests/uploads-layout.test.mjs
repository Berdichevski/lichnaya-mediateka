import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import ts from 'typescript';
import * as processing from '../lib/processing.ts';
import * as formats from '../lib/video-formats.ts';

const require = createRequire(import.meta.url);
const sources = await Promise.all(['app/uploads/uploads-client.tsx', 'app/components/queue-dock.tsx'].map(async (path) => {
  const source = await readFile(new URL(`../${path}`, import.meta.url), 'utf8');
  return ts.transpileModule(source, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS } }).outputText;
}));
const job = (id, state) => ({ id, titleId: id, name: `Сериал ${id}`, state, percent: 24, fileIndex: 0, fileCount: 2, updatedAt: 1, files: [{ name: 'one.avi', size: 123 }, { name: 'two.avi', size: 456 }], uploadIds: [null, null] });

// Test the real component trees without navigating or interrupting a live upload.
function component(index, { pathname = '/', local = [] } = {}) {
  const mod = { exports: {} };
  const dependencies = (name) => {
    if (name === 'react') return { ...require('react'), useEffect() {}, useState: (initial) => [initial, () => {}], useSyncExternalStore: (_, snapshot) => snapshot() };
    if (name === 'next/navigation') return { usePathname: () => pathname };
    if (name === 'next/link') return { default: 'a' };
    if (name === '@/lib/processing') return processing;
    if (name === '@/lib/video-formats') return formats;
    if (name === '@/lib/processing-queue') return { queueSnapshot: () => local, serverQueueSnapshot: () => [], subscribeQueue() {}, hasLocalFiles: () => false };
    if (name.endsWith('processing-status')) return { default: 'processing-badge' };
    return require(name);
  };
  new Function('require', 'module', 'exports', sources[index])(dependencies, mod, mod.exports);
  return mod.exports.default;
}
function nodes(tree, predicate) {
  if (Array.isArray(tree)) return tree.flatMap((item) => nodes(item, predicate));
  if (!tree?.props) return [];
  return [...(predicate(tree) ? [tree] : []), ...nodes(tree.props.children, predicate)];
}
const byClass = (tree, name) => nodes(tree, (node) => node.props.className?.split(' ').includes(name));

test('uploads header, notice, empty state and jobs are inside the padded content column', () => {
  const render = component(0);
  const empty = render({ initialJobs: [] });
  assert.equal(byClass(empty, 'uploads-topbar-inner').length, 1);
  const content = byClass(empty, 'uploads-content')[0];
  assert.ok(content);
  for (const name of ['uploads-heading', 'uploads-notice', 'empty-state']) assert.equal(byClass(content, name).length, 1);
  assert.equal(byClass(content, 'section-heading').length, 0, 'must not inherit the mobile rule that hides section heading links');
  assert.equal(byClass(content, 'uploads-add')[0].props.href, '/studio');

  const populated = render({ initialJobs: [job('one', 'converting'), job('two', 'queued'), job('three', 'done')] });
  const cards = byClass(byClass(populated, 'uploads-content')[0], 'processing-task');
  assert.equal(cards.length, 3);
  assert.equal(nodes(cards[0], (node) => node.type === 'processing-badge')[0].props.job.percent, 24);
  assert.equal(nodes(cards[0], (node) => node.type === 'button' && node.props.children === 'Отменить').length, 1);
  assert.equal(nodes(cards[2], (node) => node.props.children === 'Смотреть →')[0].props.href, '/title/three');
});

test('full queue replaces the floating dock only on the uploads route', () => {
  const local = [job('queued', 'queued'), job('active', 'converting')];
  for (const pathname of ['/uploads', '/uploads/']) assert.equal(component(1, { pathname, local })(), null);
  for (const pathname of ['/', '/profile', '/studio', '/title/one', '/watch/one']) {
    const dock = component(1, { pathname, local })();
    assert.equal(dock.props.className, 'queue-dock');
    assert.equal(nodes(dock, (node) => node.type === 'processing-badge')[0].props.job.id, 'active');
    assert.equal(nodes(dock, (node) => node.props.href === '/uploads').length, 1);
  }
  assert.equal(local.length, 2);
  assert.equal(local[1].state, 'converting', 'hiding the dock must not cancel processing');
  assert.equal(component(1, { local: [job('done', 'done')] })(), null);
});

test('uploads layout constrains width, wraps long titles and keeps touch actions usable', async () => {
  const css = await readFile(new URL('../app/globals.css', import.meta.url), 'utf8');
  assert.match(css, /\.uploads-topbar-inner, \.uploads-content\s*\{[^}]*width: min\(1120px, calc\(100% - 48px\)\);[^}]*margin-inline: auto;/);
  assert.match(css, /\.uploads-heading\s*\{[^}]*flex-wrap: wrap;/);
  assert.match(css, /\.processing-list\s*\{[^}]*grid-template-columns: minmax\(0, 1fr\);/);
  assert.match(css, /\.processing-task-heading h2\s*\{[^}]*overflow-wrap: anywhere;/);
  assert.match(css, /\.processing-actions > button, \.processing-actions > a\s*\{[^}]*min-height: 44px;/);
  assert.match(css, /@media \(max-width: 600px\)\s*\{\s*\.queue-dock[^}]*\}\s*\.uploads-topbar-inner, \.uploads-content\s*\{ width: calc\(100% - 32px\);/);
});
