import test from 'node:test';
import assert from 'node:assert/strict';
import { createIdleControls, CONTROLS_IDLE_MS } from '../lib/idle-controls.ts';

function fixture() {
  const timers = new Map();
  const changes = [];
  let nextId = 0, now = 0, blocked = false;
  const idle = createIdleControls({
    onVisible: (value) => changes.push(value), canHide: () => !blocked,
    schedule: (callback, delay) => { const id = ++nextId; timers.set(id, { callback, at: now + delay }); return id; },
    cancel: (id) => timers.delete(id),
  });
  return { idle, changes, timers, block(value) { blocked = value; }, tick(ms) {
    now += ms;
    for (const [id, timer] of [...timers]) if (timer.at <= now) { timers.delete(id); timer.callback(); }
  } };
}

test('controls stay visible outside fullscreen and hide after three idle seconds inside it', () => {
  assert.equal(CONTROLS_IDLE_MS, 3000);
  const f = fixture(); f.idle.activity(); f.tick(10000);
  assert.equal(f.changes.at(-1), true); assert.equal(f.timers.size, 0);
  f.idle.setEnabled(true); f.tick(2999); assert.equal(f.changes.at(-1), true);
  f.tick(1); assert.equal(f.changes.at(-1), false);
});

test('movement reveals controls and resets the entire idle delay', () => {
  const f = fixture(); f.idle.setEnabled(true); f.tick(2500); f.idle.activity();
  f.tick(2500); assert.equal(f.changes.at(-1), true);
  f.tick(500); assert.equal(f.changes.at(-1), false);
  f.idle.activity(); assert.equal(f.changes.at(-1), true);
  assert.equal(f.timers.size, 1);
});

test('dragging and keyboard focus prevent hiding until interaction ends', () => {
  const f = fixture(); f.idle.setEnabled(true); f.block(true); f.tick(3000);
  assert.equal(f.changes.at(-1), true); f.tick(3000); assert.equal(f.changes.at(-1), true);
  f.block(false); f.idle.activity(); f.tick(3000); assert.equal(f.changes.at(-1), false);
});

test('exit fullscreen and unmount cancel timers; no stale callback can hide controls', () => {
  const f = fixture(); f.idle.setEnabled(true); f.tick(3000);
  f.idle.setEnabled(false); assert.equal(f.changes.at(-1), true); f.tick(3000);
  assert.equal(f.changes.at(-1), true); assert.equal(f.timers.size, 0);
  f.idle.setEnabled(true); f.idle.dispose(); const count = f.changes.length;
  f.tick(3000); f.idle.activity(); assert.equal(f.changes.length, count); assert.equal(f.timers.size, 0);
});
