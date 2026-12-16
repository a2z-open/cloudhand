import test from 'node:test';
import assert from 'node:assert/strict';
import { actionStatusQuestion, latestActionReceipt } from './actionReceipt.js';

test('answers the reported status question with the last executed action, without rerunning it', () => {
  assert.equal(actionStatusQuestion('have you opened it?'), true);
  assert.equal(actionStatusQuestion('Open Notes and create a new note'), false);
  assert.equal(latestActionReceipt([
    { proposal: { input: 'Open Notes' } }, { role: 'tool', name: 'Open Notes', text: 'Opened Notes on this Mac.' },
  ]), 'Open Notes · Opened Notes on this Mac.');
  assert.match(latestActionReceipt([{ computerProposal: { title: 'Create a note', status: 'pending' } }]), /waiting for you/);
});

test('answers a hosted Notes follow-up from the paired Mac’s receipt', () => {
  const proposal = { type: 'laptop-action', id: 'first-note', action: 'create-note', title: 'this is agi', status: 'queued' };
  const messages = [{ computerProposal: proposal }];
  const snapshot = state => ({ devices: [], actions: [{ id: proposal.id, deviceId: 'mac', state }] });
  assert.match(latestActionReceipt(messages, snapshot('done')), /verified the title in Apple Notes/);
  assert.match(latestActionReceipt(messages, snapshot('unknown')), /Check Apple Notes/);
  const driven = { devices: [], actions: [{ id: proposal.id, deviceId: 'mac', state: 'done', engine: 'ocu' }] };
  assert.match(latestActionReceipt(messages, driven), /Open Computer Use clicked New Note/);
});
