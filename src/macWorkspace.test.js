import test from 'node:test';
import assert from 'node:assert/strict';
import * as workspace from './computerIntent.js';

const publicRuntime = { hostRole: 'linux', guestWorkspace: true };

test('public Notes requests offer the browser machine’s loopback workspace', () => {
  const input = 'open notes on my mac';
  const link = new URL(workspace.macWorkspaceLink(input, publicRuntime));
  assert.equal(link.origin, 'http://127.0.0.1:4317');
  assert.equal(link.search, '');
  assert.equal(workspace.macWorkspaceDraft(link), input);
});

test('only a deliberate Mac-app request can populate the local draft', () => {
  const url = new URL('http://127.0.0.1:4317/#mac-task=Send+my+private+history');
  assert.equal(workspace.macWorkspaceDraft(url), '');
  assert.equal(workspace.macWorkspaceDraft(new URL('https://judge.example/#mac-task=open+notes+on+my+mac')), '');
  const implicit = new URL(workspace.macWorkspaceLink('Open Apple Notes', publicRuntime));
  assert.equal(implicit.hash, '');
});

test('Mac-targeted Notes retains a supported paired approval route for owners', () => {
  const input = 'open notes on my mac';
  assert.equal(workspace.macWorkspaceLink(input, { hostRole: 'linux' }, { pairedAction: true }), null);
  assert.ok(workspace.macWorkspaceLink(input, publicRuntime, { pairedAction: true }));
  assert.equal(workspace.macWorkspaceLink(input, { hostRole: 'mac' }), null);
});

test('the public cloud calculator and normal prompts stay on their existing path', () => {
  assert.equal(workspace.macWorkspaceLink('Calculate 27 × 14 in Calculator', publicRuntime), null);
  assert.equal(workspace.macWorkspaceLink('Open Calculator', publicRuntime), null);
  assert.equal(workspace.macWorkspaceLink('Write a post about notes on my Mac', publicRuntime), null);
  assert.equal(workspace.macWorkspaceLink('Open the attached screenshot on my Mac', publicRuntime, { screenshot: true }), null);
});

test('explicitly targeted Notes resolves on a MacBook and preserves quoted title punctuation', () => {
  const input = 'Create a note in Apple Notes titled “Costs & plans?” on my MacBook';
  const link = new URL(workspace.macWorkspaceLink(input, publicRuntime));
  assert.equal(workspace.macWorkspaceDraft(link), input);
  assert.deepEqual(workspace.computerIntent(input), { kind: 'mac-note', title: 'Costs & plans?' });
});

test('an unrecognized Mac action may open the local workspace without transferring prompt text', () => {
  const link = new URL(workspace.macWorkspaceLink('Open Freeform on my Mac', publicRuntime));
  assert.equal(link.hash, '');
});

test('routing an explicit Mac skill or task leaves general help in the current workspace', () => {
  for (const input of ['Use the research skill on my Mac', 'Run my project tests on this Mac']) {
    const link = new URL(workspace.macWorkspaceLink(input, publicRuntime));
    assert.equal(link.hash, '');
  }
  assert.equal(workspace.macWorkspaceLink('How do I run the tests on my Mac?', publicRuntime), null);
  assert.equal(workspace.macWorkspaceLink('Tell me how to use the research skill on my Mac', publicRuntime), null);
});
