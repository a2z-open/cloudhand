import assert from 'node:assert/strict';
import test from 'node:test';
import { canPublishPage } from './publishPage.js';

const message = { resultStatus: 'complete', cloudRunId: 'ccea13af-288f-4d51-af76-3a430f09ef5b' };
const raw = '<!DOCTYPE html>\n<html lang="en"><body><h1>Welcome</h1></body></html>';

test('allows complete HTML documents in successful server model replies', () => {
  assert.equal(canPublishPage({ ...message, text: raw }), true);
  assert.equal(canPublishPage({ ...message, text: '<html><body>Welcome</body></html>' }), true);
  const fence = '\x60\x60\x60';
  assert.equal(canPublishPage({ ...message, text: ['The page is ready.', fence + 'html', raw, fence].join('\r\n') }), true);
  assert.equal(canPublishPage({ ...message, text: [fence + 'html', '<div>Fragment</div>', fence].join('\n') }), false);
  assert.equal(canPublishPage({ ...message, text: raw + '\nOutside the page.' }), false);
  assert.equal(canPublishPage({ ...message, text: raw, resultStatus: 'error' }), false);
  assert.equal(canPublishPage({ ...message, text: raw, cloudRunId: 'browser-only' }), false);
});
