import assert from 'node:assert/strict';
import test from 'node:test';
import { listTools, runTool } from './tools.mjs';

test('lists named project actions as plain metadata', async () => {
  const tools = await listTools();
  assert.ok(tools.some(({ id }) => id === 'verify-project'));
  assert.ok(tools.some(({ id }) => id === 'build-project'));
  assert.equal(new Set(tools.map(({ id }) => id)).size, tools.length);
  for (const tool of tools) {
    assert.deepEqual(Object.keys(tool).sort(), ['description', 'id', 'label']);
    assert.ok(Object.values(tool).every((value) => typeof value === 'string' && value.length));
  }
  if (process.platform !== 'darwin') {
    assert.ok(tools.every(({ id }) => !id.includes('swift')));
  }
});

test('rejects arbitrary commands and identifiers inherited from Object', async () => {
  for (const id of ['verify-project; pwd', 'constructor', '__proto__', null]) {
    await assert.rejects(runTool(id), /Tool is unavailable/);
  }
});

test('runs the workspace verification suite without invoking its own tests', async () => {
  const result = await runTool('verify-project');
  assert.match(result, /Workspace verification passed/);
  assert.match(result, /# tests [1-9]\d*/);
});

test('builds the workspace with Vite', async () => {
  const result = await runTool('build-project');
  assert.match(result, /Project build succeeded/);
  assert.match(result, /index\.html/);
});

test('compiles and runs the Swift example when Xcode is available', async (context) => {
  if (!(await listTools()).some(({ id }) => id === 'run-swift-example')) {
    context.skip('Swift toolchain is unavailable');
    return;
  }
  assert.match(await runTool('run-swift-example'), /CloudHand Swift example computed 55/);
});
