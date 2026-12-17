import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

test('shared select remains a labelled native control with selected values and disabled state', async () => {
  const source = await readFile(new URL('../app/components/native-select.tsx', import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS } }).outputText;
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', compiled)(createRequire(import.meta.url), mod, mod.exports);
  const html = renderToStaticMarkup(createElement(mod.exports.default, { name: 'season', 'aria-label': 'Сезон', defaultValue: '2', disabled: true }, createElement('option', { value: '1' }, 'Сезон 1'), createElement('option', { value: '2' }, 'Сезон 2')));
  assert.match(html, /^<span class="select-wrap"><select/);
  assert.match(html, /aria-label="Сезон"/); assert.match(html, /name="season"/); assert.match(html, /disabled=""/);
  assert.match(html, /<option value="2" selected="">Сезон 2/);
});

test('every site dropdown uses the shared inset and leaves native touch/keyboard menus intact', async () => {
  const root = new URL('../app/', import.meta.url);
  const files = await readdir(root, { recursive: true });
  for (const file of files.filter((path) => path.endsWith('.tsx') && !path.endsWith('native-select.tsx'))) {
    assert.doesNotMatch(await readFile(new URL(file.replaceAll('\\', '/'), root), 'utf8'), /<select\b/, file);
  }
  const css = await readFile(new URL('../app/globals.css', import.meta.url), 'utf8');
  assert.match(css, /\.select-wrap::after\s*\{[^}]*right: 16px;[^}]*pointer-events: none;/);
  assert.match(css, /\.field select\s*\{\s*appearance: none;[^}]*padding-right: 44px;/);
  assert.doesNotMatch(css, /\.player-select::after/);
});
