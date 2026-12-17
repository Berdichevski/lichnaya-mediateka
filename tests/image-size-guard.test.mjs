import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';

test('build image parsers reject vulnerable formats in ESM and CJS', () => {
  // The child timeout also bounds a regression that would re-enable a loop.
  const script = `
    import './scripts/image-size-guard.mjs';
    import assert from 'node:assert/strict';
    import { imageSize } from 'image-size';
    import { createRequire } from 'node:module';
    const cjs = createRequire(import.meta.url)('image-size').imageSize;
    const heif = Buffer.alloc(32); heif.writeUInt32BE(24); heif.write('ftypheic', 4);
    const fixtures = [Buffer.from('icns00000000'), heif, Buffer.from('0000000c4a584c200d0a870a00000010667479706a786c2000000000', 'hex'), Buffer.from('ff0a00000000', 'hex')];
    for (const read of [imageSize, cjs]) {
      for (const bytes of fixtures) assert.throws(() => read(bytes), /disabled file type/);
      assert.equal(read(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"></svg>')).width, 16);
    }
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { timeout: 5000, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || String(result.error ?? 'parser guard failed'));
});
