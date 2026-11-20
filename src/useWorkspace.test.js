import assert from 'node:assert/strict';
import test from 'node:test';
import { createWorkspace } from './useWorkspace.js';

test('starts clean and preserves each agent’s own selected task', async () => {
  const workspace = createWorkspace();
  assert.equal(workspace.getSnapshot().tasks.length, 0);
  await workspace.submit('First request');
  const first = workspace.getSnapshot().activeTask;
  workspace.selectAgent('scout');
  assert.equal(workspace.getSnapshot().activeTask, null);
  await workspace.submit('Second request');
  workspace.selectAgent('cloudhand');
  assert.equal(workspace.getSnapshot().activeTask.id, first.id);
});

test('creates a downloadable brief with prior user context', async () => {
  const workspace = createWorkspace();
  await workspace.submit('Launch a neighborhood newsletter');
  await workspace.submit('Create a task brief');
  const { activeTask } = workspace.getSnapshot();
  assert.equal(activeTask.status, 'complete');
  assert.match(activeTask.messages.at(-1).artifact.content, /neighborhood newsletter/);
});

test('reports when a request needs a connected runtime', async () => {
  const workspace = createWorkspace();
  await workspace.submit('Check my inbox');
  assert.equal(workspace.getSnapshot().activeTask.status, 'needs-runtime');
});

test('text attachments include a readable excerpt and singular units', async () => {
  const workspace = createWorkspace();
  await workspace.submit('', [new File(['Solar'], 'note.txt', { type: 'text/plain' })]);
  assert.match(workspace.getSnapshot().activeTask.messages.at(-1).text, /1 line · 1 word · 5 characters\n\nSolar/);
});

test('file preview handles quoted CSV fields', async () => {
  const workspace = createWorkspace();
  const csv = 'name,role\r\n"Doe, Jane",Developer\r\n';
  await workspace.submit('', [new File([csv], 'people.csv', {type:'text/csv'})]);
  const { activeTask } = workspace.getSnapshot();
  assert.equal(activeTask.status, 'complete');
  assert.match(activeTask.messages.at(-1).text, /2 columns/);
  assert.match(activeTask.messages.at(-1).text, /Doe, Jane/);
});

test('pending submissions survive navigation and deletion does not restore a task', async () => {
  const workspace = createWorkspace();
  let finishRead;
  const slowFile = {name:'notes.txt', type:'text/plain', size:4, text: () => new Promise(resolve => { finishRead = resolve; })};
  const pending = workspace.submit('', [slowFile]);
  const previous = workspace.getSnapshot().activeTask;
  workspace.newTask();
  await workspace.submit('Other task');
  const current = workspace.getSnapshot().activeTask;
  workspace.deleteTask(previous.id);
  finishRead('text');
  await pending;
  assert.equal(workspace.getSnapshot().activeTask.id, current.id);
  assert.equal(workspace.getSnapshot().tasks.length, 1);
});

test('persists custom agents and their history', async () => {
  const memory = new Map();
  const storage = { getItem: key => memory.get(key), setItem: (key, value) => memory.set(key,value) };
  const workspace = createWorkspace(storage);
  const created = workspace.createAgent({name:'Atlas',instructions:'Scope the work',accent:'#467321'});
  assert.equal(created.ok, true);
  await workspace.submit('Create a task brief');
  const restored = createWorkspace(storage).getSnapshot();
  assert.equal(restored.activeAgent.name, 'Atlas');
  assert.equal(restored.activeTask.messages.length, 2);
});

test('restoring an interrupted preview preserves the newest completed request status', async () => {
  const memory = new Map();
  const storage = { getItem: key => memory.get(key), setItem: (key, value) => memory.set(key,value) };
  const workspace = createWorkspace(storage);
  let finishRead;
  const file = {name:'notes.txt', type:'text/plain', size:4, text: () => new Promise(resolve => { finishRead = resolve; })};
  const pending = workspace.submit('', [file]);
  await workspace.submit('Check my inbox');
  const restored = createWorkspace(storage).getSnapshot().activeTask;
  assert.equal(restored.status, 'needs-runtime');
  assert.match(restored.messages[1].text, /interrupted/);
  finishRead('text');
  await pending;
});

test('a failed storage write preserves the current task and marks the workspace temporary', async () => {
  const storage = { getItem: () => null, setItem: () => { throw new Error('Quota exceeded'); } };
  const workspace = createWorkspace(storage);
  await workspace.submit('Create a task brief for the team');
  const view = workspace.getSnapshot();
  assert.equal(view.activeTask.status, 'complete');
  assert.equal(view.storageAvailable, false);
});

test('builds a moving checklist around the date supplied in an ordinary request', async () => {
  const workspace = createWorkspace();
  await workspace.submit('Make a checklist for moving to a new apartment next Friday');
  const { artifact } = workspace.getSnapshot().activeTask.messages.at(-1);
  assert.match(artifact.content, /Before next Friday/);
  assert.match(artifact.content, /reserve.*van or movers/i);
  assert.match(artifact.content, /keys/i);
});

test('applies explicit Spanish output and van priorities to a moving checklist', async () => {
  const workspace = createWorkspace();
  workspace.createAgent({ name: 'Mudanza', instructions: 'Respond in Spanish and prioritize booking a van.' });
  await workspace.submit('Make a checklist for moving to a new apartment');
  const { artifact } = workspace.getSnapshot().activeTask.messages.at(-1);
  assert.match(artifact.content, /^# Lista de mudanza/);
  assert.match(artifact.content, /- \[ \] Reservar una furgoneta/);
});

test('shortens long task titles at a word boundary', async () => {
  const workspace = createWorkspace();
  await workspace.submit('Build a thorough and practical guide for preparing the apartment before moving everything during the busy holiday weekend.');
  const { title } = workspace.getSnapshot().activeTask;
  assert.equal(title, 'Build a thorough and practical guide for preparing the apartment…');
  assert.ok(title.length <= 70);
});

test('private conversations send bounded context and stay separate from local templates', async () => {
  const workspace = createWorkspace();
  const requests = [];
  const reply = async payload => {
    requests.push(payload);
    return { output: 'A private reply', transcriptTokens: 71 };
  };
  await workspace.submit('Make a checklist for a local event');
  const localId = workspace.getSnapshot().activeTask.id;
  await workspace.submitPrivate('x'.repeat(2001), reply);
  const { id, mode } = workspace.getSnapshot().activeTask;
  assert.equal(mode, 'private');
  assert.equal(workspace.getSnapshot().activeTask.messages.at(-1).transcriptTokens, 71);
  assert.notEqual(localId, id);
  assert.deepEqual(requests[0].history, []);
  for (let turn = 2; turn <= 5; turn++) await workspace.submitPrivate('Turn ' + turn, reply);
  assert.equal(workspace.getSnapshot().activeTask.id, id);
  assert.equal(requests[1].history[0].content.length, 2000);
  assert.equal(requests[4].history.length, 6);
  assert.equal(requests[4].history[0].content, 'Turn 2');
  assert.equal(requests[4].agent.name, 'CloudHand');
  await workspace.submit('Make a task brief for another event');
  assert.notEqual(workspace.getSnapshot().activeTask.id, id);
  assert.equal(workspace.getSnapshot().activeTask.messages.length, 2);
});

test('private pending work restores as interrupted and private errors can be retried', async () => {
  let contents;
  const storage = {
    getItem: () => contents,
    setItem: (key, value) => { contents = value; },
  };
  const workspace = createWorkspace(storage);
  let complete;
  const job = workspace.submitPrivate('Keep this private', () => new Promise(resolve => { complete = resolve; }));
  const restored = createWorkspace(storage);
  assert.equal(restored.getSnapshot().activeTask.mode, 'private');
  assert.equal(restored.getSnapshot().activeTask.status, 'error');
  assert.match(restored.getSnapshot().activeTask.messages.at(-1).text, /on-device request was interrupted/);

  await restored.submitPrivate('Try again', async ({ history }) => {
    assert.deepEqual(history, []);
    throw new Error('On-device model unavailable');
  });
  assert.equal(restored.getSnapshot().activeTask.status, 'error');
  assert.equal(restored.getSnapshot().activeTask.messages.at(-1).text, 'On-device model unavailable');
  const rejected = await restored.submitPrivate('🙂'.repeat(2100), () => assert.fail('private reply called'));
  assert.equal(rejected.ok, false);
  complete({ output: 'Finished locally' });
  await job;
});

test('computer turns persist across reload and stay out of private inference history', async () => {
  const data = new Map();
  const storage = { getItem: key => data.get(key), setItem: (key, value) => data.set(key, value) };
  let workspace = createWorkspace(storage);
  const proposal = { id: 'preview', status: 'pending', action: { kind: 'draft', text: 'personal' } };
  const id = workspace.addComputerTurn({ mode: 'private', input: 'Create a TextEdit document: personal', proposal });
  workspace = createWorkspace(storage);
  assert.deepEqual(workspace.getSnapshot().activeTask.messages.at(-1).computerProposal, proposal);
  workspace.updateComputerProposal(id, { ...proposal, status: 'complete', output: 'Document opened.' });
  workspace = createWorkspace(storage);
  let request;
  await workspace.submitPrivate('Tell me about apples', async payload => { request = payload; return 'A fruit.'; });
  assert.deepEqual(request.history, []);
  assert.equal(workspace.getSnapshot().activeTask.id, id);
  assert.equal(workspace.getSnapshot().activeTask.messages[1].computerProposal.output, 'Document opened.');
});
