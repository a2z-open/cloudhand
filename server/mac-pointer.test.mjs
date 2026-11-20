import assert from 'node:assert/strict';
import test from 'node:test';
import { computerIntent } from '../src/computerIntent.js';
import { clickMacPointer, macClickAvailable, macPointerAvailable, moveMacPointer, readMacPointer } from './mac-pointer.mjs';

test('routes pointer movement to the active computer unless a computer is named', () => {
  assert.deepEqual(computerIntent('Move the mouse to the top-left corner of the screen', 'mac'),
    { kind: 'mac-pointer', target: 'top-left' });
  assert.deepEqual(computerIntent('Move the cursor to (120, 280) on this Mac', 'mac'),
    { kind: 'mac-pointer', x: 120, y: 280 });
  assert.deepEqual(computerIntent('Move the pointer to bottom on the cloud desktop', 'mac'),
    { kind: 'cloud-pointer', target: 'bottom' });
  assert.deepEqual(computerIntent('Move the cursor to the center', 'linux'),
    { kind: 'cloud-pointer', target: 'center' });
  assert.equal(computerIntent('Move the cursor to top-left and click', 'mac'), null);
});

test('refuses unsupported positions before native execution', async () => {
  for (const target of ['click', { x: -1, y: 0 }, { x: 0.5, y: 0 }, { x: 0, y: 100000 }]) {
    await assert.rejects(moveMacPointer(target), /Enter a screen position/);
    await assert.rejects(clickMacPointer(target), /Enter a screen position/);
  }
});

test('checks Mac click readiness without posting a mouse event', async () => {
  const ready = await macClickAvailable();
  assert.equal(typeof ready, 'boolean');
  if (process.platform !== 'darwin') {
    assert.equal(ready, false);
    await assert.rejects(clickMacPointer(), /unavailable on this host/);
  }
});

test('can read coordinates without moving the cursor when the desktop is available', async (t) => {
  if (!await macPointerAvailable()) {
    if (process.platform !== 'darwin') {
      await assert.rejects(readMacPointer(), /unavailable on this host/);
      return;
    }
    t.skip('An active, unlocked Mac desktop is required.');
    return;
  }

  const position = await readMacPointer();
  assert.ok(Number.isFinite(position.x) && Number.isFinite(position.y));
});
