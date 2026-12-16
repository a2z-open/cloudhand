import assert from 'node:assert/strict';
import test from 'node:test';
import { laptopActionIntent, laptopActionLabel, laptopActionResult, supportsLaptopAction, validLaptopNoteTitle } from './laptopActions.js';

test('recognizes Mac Notes requests and preserves the selected title in the approval', () => {
  assert.deepEqual(laptopActionIntent('open notes and create new note called this is agi in my mac'),
    { action: 'create-note', title: 'this is agi' });
  assert.deepEqual(laptopActionIntent('Please create a note titled “Plan A” on my paired Mac.'),
    { action: 'create-note', title: 'Plan A' });
  assert.deepEqual(laptopActionIntent('Create a new note in Apple Notes on my Mac'), { action: 'create-note', title: '' });
  assert.equal(laptopActionIntent('Open Apple Notes on my Mac.'), 'open-notes');
  assert.equal(laptopActionIntent('Open Notes'), 'open-notes');
  assert.deepEqual(laptopActionIntent('opens notes and create a new note'), { action: 'create-note', title: '' });
  assert.deepEqual(laptopActionIntent('Create a new note in Apple Notes named Mac Plan'),
    { action: 'create-note', title: 'Mac Plan' });
  assert.deepEqual(laptopActionIntent('Open Apple Notes on my Mac and create a note called Project ideas.'),
    { action: 'create-note', title: 'Project ideas' });
  assert.deepEqual(laptopActionIntent('Create a note in Apple Notes on my Mac called Project ideas'),
    { action: 'create-note', title: 'Project ideas' });
  assert.equal(laptopActionIntent('create a note'), null);
  assert.equal(laptopActionIntent('create a note saying hi'), null);
  assert.equal(laptopActionIntent('open Notes on my Linux desktop'), null);
  assert.equal(laptopActionIntent('open notes and create a note called Test on my Linux desktop'), null);
  assert.equal(laptopActionIntent('open cloud text editor'), null);
  assert.equal(laptopActionIntent('open Calculator on my paired laptop'), 'open-calculator');
  assert.equal(laptopActionIntent('Create a note on my iPhone'), null);
  assert.equal(laptopActionLabel({ action: 'create-note', title: 'Plan A' }), 'Create note “Plan A” in Apple Notes');
});

test('Notes approvals require their own Mac connector capability and a bounded title', () => {
  assert.equal(supportsLaptopAction({ desktopActions: true, notesActions: false }, 'open-notes'), false);
  assert.equal(supportsLaptopAction({ notesActions: true }, 'create-note'), true);
  assert.equal(supportsLaptopAction({ notesActions: true, revoked: true }, 'create-note'), false);
  for (const title of ['', '🙂'.repeat(128)]) assert.equal(validLaptopNoteTitle(title), true);
  for (const title of ['🙂'.repeat(129), 'line\nbreak', '\u2028', '\uD800']) assert.equal(validLaptopNoteTitle(title), false);
});

test('Notes receipts distinguish verified titles from uncertain outcomes', () => {
  const note = { action: 'create-note', title: 'Plan A' };
  assert.match(laptopActionResult({ ...note, state: 'done' }), /cursor clicked New Note.*verified the title/);
  assert.match(laptopActionResult({ ...note, state: 'done', engine: 'ocu' }), /Open Computer Use clicked New Note.*verified the title/);
  assert.match(laptopActionResult({ ...note, state: 'unknown' }), /Check Apple Notes.*before approving another/);
  assert.equal(laptopActionResult({ ...note, state: 'leased' }), '');
  assert.equal(laptopActionResult({ ...note, state: 'failed', error: 'Allow Accessibility.' }), 'Allow Accessibility.');
});
