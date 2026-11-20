import assert from 'node:assert/strict';
import test from 'node:test';
import { cloudConversation, recentTasks, runPending } from './useCloudRuntime.js';

const request = {
  id: 'reply', taskId: 'task', agent: { name: 'Scout', instructions: 'Check the evidence' },
  status: 'complete', input: 'Check the project', createdAt: '2026-11-20T10:00:00.000Z',
};
const tools = [{ id: 'verify-project', label: 'Verify project' }];

test('recent tasks merge model and desktop turns and preserve the first chat prompt', () => {
  const local = { id: 'local', mode: 'private', title: 'Private draft', updatedAt: '2026-11-19' };
  const next = { ...request, input: 'Follow up', createdAt: '2026-11-21' };
  assert.deepEqual(recentTasks([local], [next, request]).map(task => [task.title, task.updatedAt]),
    [[request.input, next.createdAt], [local.title, local.updatedAt]]);
  assert.equal(recentTasks([{ ...local, id: request.taskId, mode: 'cloud' }], [next, request]).length, 1);
});

test('proposes a listed tool only from the last line of a completed model reply', () => {
  const output = 'I can check that.\n[[tool:verify-project]]';
  const thread = cloudConversation([{ ...request, output }], request.taskId, tools);
  assert.equal(thread.messages[1].text, 'I can check that.');
  assert.deepEqual(thread.messages[1].proposal, {
    agent: request.agent, clientRequestId: 'proposal-reply', input: 'Verify project',
    taskId: request.taskId, tool: 'verify-project',
  });

  for (const invalid of ['[[tool:unknown]]', 'Inline [[tool:verify-project]]', '[[tool:verify-project]]\nMore text']) {
    const conversation = cloudConversation([{ ...request, output: invalid }], request.taskId, tools);
    assert.equal(conversation.messages[1].proposal, null);
    assert.equal(conversation.messages[1].text, invalid);
  }
  const failed = cloudConversation([{ ...request, status: 'error', output }], request.taskId, tools);
  assert.equal(failed.messages[1].proposal, null);
});

test('shows the accepted run in the same task and removes the approval button', () => {
  const approved = {
    ...request, id: 'job', clientRequestId: 'proposal-reply', status: 'working', input: 'Verify project',
    tool: 'verify-project', createdAt: request.createdAt,
  };
  const reply = { ...request, output: 'I can check that.\n[[tool:verify-project]]' };
  const thread = cloudConversation([approved, reply], request.taskId, tools);
  assert.equal(thread.status, 'working');
  assert.equal(thread.messages[1].proposal, null);
  assert.equal(thread.messages[2].role, 'tool');
  assert.equal(thread.messages[2].resultStatus, 'working');
});

test('restores model control states when a cloud conversation is reopened', () => {
  const paused = cloudConversation([{ ...request, status: 'paused' }], request.taskId, tools);
  assert.equal(paused.status, 'paused');
  assert.equal(runPending(paused), true);
  assert.equal(paused.messages[1].text, 'Paused');
  assert.equal(paused.messages[1].cloudRunId, request.id);

  const cancelled = cloudConversation([{ ...request, status: 'cancelled' }], request.taskId, tools);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(runPending(cancelled), false);
  assert.equal(cancelled.messages[1].text, 'Cancelled');

  const interruption = { ...request, status: 'error', interrupted: true, output: 'The runtime stopped before this run finished.' };
  assert.equal(cloudConversation([interruption], request.taskId, tools).messages[1].interrupted, true);
});
