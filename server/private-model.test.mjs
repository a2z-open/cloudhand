import assert from 'node:assert/strict';
import test from 'node:test';
import { maxPrivateInputBytes, privateChat, privateModelAvailable, PrivateModelError } from './private-model.mjs';

test('rejects oversized private prompts before invoking the system model', async () => {
  await assert.rejects(
    privateChat({ input: '🙂'.repeat(maxPrivateInputBytes / 4 + 1) }),
    error => error instanceof PrivateModelError && /shorter/i.test(error.message),
  );
});

test('reports no private model on Linux', { skip: process.platform === 'darwin' }, async () => {
  assert.equal(await privateModelAvailable(), false);
  await assert.rejects(privateChat({ input: 'Hi' }), /Apple Intelligence is unavailable/);
});
