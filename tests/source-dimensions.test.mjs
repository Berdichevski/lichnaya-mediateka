import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('source dimensions are durable and protected by title ownership', async () => {
  const [schema, route, queue] = await Promise.all([
    readFile(new URL('../db/schema.ts', import.meta.url), 'utf8'),
    readFile(new URL('../app/api/media/[mediaId]/route.ts', import.meta.url), 'utf8'),
    readFile(new URL('../lib/quality-queue.ts', import.meta.url), 'utf8'),
  ]);
  assert.match(schema, /source_width: integer\('source_width'\)/);
  assert.match(schema, /source_height: integer\('source_height'\)/);
  assert.match(route, /canManageTitle\(user, media\.owner_id\)/);
  assert.match(route, /UPDATE media SET source_width = \?, source_height = \?/);
  assert.match(queue, /rememberSourceDimensions\(task, error, signal\)/);
  assert.match(queue, /rememberSourceDimensions\(task, prepared, signal\)/);
});
