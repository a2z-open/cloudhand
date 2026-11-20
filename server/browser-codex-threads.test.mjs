import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { browserCodexThreadRequest } from './browser-codex-threads.mjs';

const threadId = '12345678-1234-7123-8123-123456789abc';

test('new browser conversations use the selected Mac workspace and native defaults', async t => {
  const selected = await mkdtemp(join(tmpdir(), 'cloudhand-thread-test-'));
  t.after(() => rm(selected, { recursive: true }));
  const cwd = await realpath(selected);
  const transport = { request(method, params) {
    assert.equal(method, 'thread/start');
    assert.deepEqual(params, { cwd, historyMode: 'paginated' });
    return { thread: { id: threadId, cwd, turns: [], path: '/private/rollout.jsonl' }, model: 'native-default' };
  } };
  const result = await browserCodexThreadRequest(transport, 'start', {
    cwd: selected, approvalPolicy: 'never', model: 'override', sandbox: 'danger-full-access',
  });
  assert.equal(result.thread.cwd, cwd);
  assert.equal(result.model, 'native-default');
  assert.equal(result.thread.path, undefined);
});

test('resume returns a chronological transcript and its older-page cursor', async () => {
  const transport = { request(method, params) {
    assert.equal(params.threadId ?? params.includedThreadIds[0], threadId);
    if (method === 'thread/list') {
      assert.equal(params.currentAccountOnly, true);
      return { data: [{ id: threadId }] };
    }
    assert.equal(method, 'thread/resume');
    assert.equal(params.excludeTurns, true);
    assert.equal(params.initialTurnsPage.sortDirection, 'desc');
    return {
      thread: { id: threadId },
      initialTurnsPage: {
        nextCursor: 'older',
        data: [
          { id: 'latest', items: [{ id: 'reply', type: 'agentMessage', text: 'Reply' }] },
          { id: 'older', items: [{ id: 'prompt', type: 'userMessage', content: [{ type: 'text', text: 'Prompt' }] }] },
        ],
      },
    };
  } };
  const result = await browserCodexThreadRequest(transport, 'resume', { threadId });
  assert.equal(result.nextCursor, 'older');
  assert.deepEqual(result.thread.turns.map(turn => turn.id), ['older', 'latest']);
  assert.equal(result.thread.turns[0].items[0].content[0].text, 'Prompt');
});

test('a thread ID outside the current account never reaches a direct read', async () => {
  const transport = { request(method, params) {
    assert.equal(method, 'thread/list');
    assert.equal(params.currentAccountOnly, true);
    return { data: [] };
  } };
  await assert.rejects(browserCodexThreadRequest(transport, 'read', { threadId }), { status: 404 });
});
