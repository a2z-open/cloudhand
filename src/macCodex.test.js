import assert from 'node:assert/strict';
import test from 'node:test';
import { codexModelId, previewsComputerAction, runModelAvailable } from './macCodex.js';

test('Mac Codex is available independently of the Akamai models', () => {
  const runtime = { hostRole: 'mac', codexLocal: true, configured: false };
  assert.equal(runModelAvailable(runtime, codexModelId), true);
  assert.equal(runModelAvailable(runtime, 'akamai-model'), false);
  assert.equal(runModelAvailable({ ...runtime, hostRole: 'linux' }, codexModelId), false);
});

test('a plain request to open Notes keeps the native confirmation', () => {
  assert.equal(previewsComputerAction('Open Notes on my Mac', 'mac', { codex: true }), true);
});

test('Codex gets open-ended tasks including requests to use a skill', () => {
  assert.equal(previewsComputerAction('Open the project and update its README', 'mac', { codex: true }), false);
  assert.equal(previewsComputerAction('Use the selected skill to write a research brief', 'mac', { codex: true }), false);
});

test('Akamai keeps its computer request handling', () => {
  assert.equal(previewsComputerAction('Calculate 27 × 14 in Calculator', 'linux'), true);
  assert.equal(previewsComputerAction('Open this screenshot', 'linux', { screenshot: true }), false);
});
