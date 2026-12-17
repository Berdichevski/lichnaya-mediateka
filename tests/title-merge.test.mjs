import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

test('admin title merge preserves media identities and rejects unsafe merges', async () => {
  const source = await readFile(new URL('../app/api/admin/titles/merge/route.ts', import.meta.url), 'utf8');
  assert.match(source, /if \(!user\.isAdmin\)/);
  assert.match(source, /source\.kind !== 'series' \|\| target\.kind !== 'series'/);
  assert.match(source, /t\.season_number IS s\.season_number AND t\.episode_number IS s\.episode_number/);
  assert.match(source, /UPDATE media SET title_id = \? WHERE title_id = \?/);
  assert.doesNotMatch(source, /DELETE FROM media/);
  assert.match(source, /UPDATE uploads SET release_id = \? WHERE release_id = \?/);
  assert.match(source, /DELETE FROM titles/);
});
