import assert from 'node:assert/strict';
import test from 'node:test';
import { macAppTools, maxTextEditDraftBytes, openTextEditDraft, textEditDraftAvailable } from './mac-apps.mjs';
import { listTools } from './tools.mjs';

test('only advertises native apps on macOS and opens a fixed app path', async () => {
  const commands = [];
  const tools = await macAppTools(async (...command) => commands.push(command));
  const catalog = await listTools();
  if (process.platform !== 'darwin') {
    assert.deepEqual(tools, []);
    assert.ok(!catalog.some(({ id }) => id === 'open-textedit'));
    return;
  }
  const textEdit = tools.find(({ id }) => id === 'open-textedit');
  assert.ok(textEdit);
  assert.ok(catalog.some(({ id }) => id === textEdit.id));
  assert.equal(await textEdit.run('ignored input'), 'Opened TextEdit on this Mac.');
  assert.deepEqual(commands, [[
    '/usr/bin/open', ['-a', '/System/Applications/TextEdit.app'], 10_000,
  ]]);
});

test('requires explicit and bounded plain text before opening a draft', async () => {
  for (const draft of [undefined, {}, '  ', '🙂'.repeat(maxTextEditDraftBytes / 4 + 1)]) {
    await assert.rejects(openTextEditDraft(draft), /Enter draft text|draft is too long/);
  }
  if (process.platform !== 'darwin') {
    assert.equal(await textEditDraftAvailable(), false);
    await assert.rejects(openTextEditDraft('Test draft'), /TextEdit is unavailable/);
  }
});
