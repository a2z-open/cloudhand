import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { ComputerError, createComputerUse } from './computer-use.mjs';
import { computerIntent, looksLikeComputerRequest } from '../src/computerIntent.js';

test('retains exact text and requires the saved preview before dispatch', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const seen = [];
  const options = { db, hostRole: 'mac', macPointerReady: () => false, macClickReady: () => false, macDraft: true, openDraft: async text => seen.push(text) };
  const first = await createComputerUse(options);
  const text = 'Hello, “team”!\n$HOME; do not interpret <this>.';
  const saved = first.plan('Please create a TextEdit document: ' + text);
  const second = await createComputerUse(options);
  assert.deepEqual(second.get(saved.id), saved);
  await assert.rejects(second.confirm({ id: saved.id, action: { ...saved.action, text: 'other' } }), /differs/);
  await assert.rejects(second.confirm({ id: saved.id, action: { ...saved.action, extra: true } }), /differs/);
  const [a] = await Promise.all([second.confirm(saved), second.confirm(saved)]);
  assert.equal(a.status, 'complete');
  assert.deepEqual(seen, [text]);
  assert.equal((await second.confirm(saved)).status, 'complete');
});

test('routes only recognized requests to the active desktop and respects expiry', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const seen = [];
  const computer = await createComputerUse({ db, hostRole: 'linux', desktopReady: () => true, desktopAction: a => seen.push(a) });
  const note = computer.plan('Show a cloud desktop note: hello!');
  assert.equal((await computer.confirm(note)).status, 'complete');
  assert.deepEqual(seen, [{ kind: 'cloud-note', text: 'hello!' }]);
  const terminal = computer.plan('Open a cloud terminal');
  db.prepare('UPDATE computer_actions SET created=0 WHERE id=?').run(terminal.id);
  assert.equal((await computer.confirm(terminal)).status, 'expired');
  assert.throws(() => computer.plan('open xcode'), /unavailable/);
  assert.throws(() => computer.plan('Run this script'), /Try/);
  assert.deepEqual(computerIntent('Open my Downloads folder in Finder.'), { kind: 'downloads' });
  assert.equal(computerIntent('open Finder and delete files'), null);
  assert.deepEqual(computerIntent('Type “hello, world!” into TextEdit.'), { kind: 'draft', text: 'hello, world!' });
});

test('keeps unsupported computer commands in the local planner', () => {
  assert.equal(looksLikeComputerRequest('Please open Safari'), true);
  assert.equal(looksLikeComputerRequest('Create a document in TextEdit'), true);
  assert.equal(looksLikeComputerRequest('How do I open Safari?'), false);
  assert.equal(looksLikeComputerRequest('Write a short story about winter'), false);
  assert.equal(looksLikeComputerRequest('Move the mouse to somewhere'), true);
  assert.equal(looksLikeComputerRequest('Move the mouse to (10, 20) and click'), true);
  assert.equal(computerIntent('Move the mouse to (10, 20) and click', 'linux'), null);
  assert.equal(computerIntent('Click at (10, 20) twice', 'linux'), null);
  assert.equal(computerIntent('Right click at (10, 20)', 'linux'), null);
});

test('dispatches fixed cloud apps and positions after confirmation', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const seen = [];
  const computer = await createComputerUse({
    db, hostRole: 'linux', desktopReady: () => true,
    desktopAction: action => {
      seen.push(action);
      return action.target ? { x: 22, y: 22 } : action;
    },
  });
  assert.deepEqual(computer.capabilities.cloudApps, ['Calculator', 'Text Editor', 'Terminal', 'Web Browser']);
  assert.equal(computer.capabilities.screen, true);
  assert.equal(computer.capabilities.pointer, true);
  assert.equal(computer.capabilities.click, true);
  const app = computer.plan('Open Calculator on the cloud desktop.');
  const browser = computer.plan('Open web browser on the cloud desktop.');
  assert.equal(browser.title, 'Open Web Browser on the cloud desktop');
  assert.throws(() => computer.plan('Open web browser to https://example.com on the cloud desktop'), /Try/);
  const named = computer.plan('Move the mouse to the top left corner of the cloud desktop.');
  const point = computer.plan('Move the cursor to (100, 200).');
  assert.deepEqual(seen, []);
  await assert.rejects(computer.confirm({ ...app, action: { kind: 'cloud-app', app: 'bash' } }), /differs/);
  await assert.rejects(computer.confirm({ ...browser, action: { ...browser.action, url: 'https://example.com' } }), /differs/);
  assert.equal((await computer.confirm(app)).output, 'Opened Calculator on the cloud desktop.');
  assert.equal((await computer.confirm(browser)).output, 'Opened Web Browser on the cloud desktop.');
  assert.equal((await computer.confirm(named)).output, 'Moved the cloud pointer to (22, 22).');
  assert.equal((await computer.confirm(point)).output, 'Moved the cloud pointer to (100, 200).');
  assert.deepEqual(seen, [
    { kind: 'cloud-app', app: 'calculator' },
    { kind: 'cloud-app', app: 'web-browser' },
    { kind: 'cloud-pointer', target: 'top-left' },
    { kind: 'cloud-pointer', x: 100, y: 200 },
  ]);
});

test('requires pointer readback and routes Mac operations locally', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const seen = [];
  const computer = await createComputerUse({
    db, hostRole: 'mac', macPointerReady: () => true,
    macClickReady: () => false,
    macPointerAction: action => { seen.push(action); },
    tools: [{ id: 'open-calculator', label: 'Open Calculator' }],
    executeTool: name => { seen.push(name); return 'Opened Calculator.'; },
  });
  assert.equal(computer.capabilities.pointer, true);
  assert.equal(computer.capabilities.screen, false);
  assert.equal(computer.capabilities.click, false);
  assert.equal((await computer.confirm(computer.plan('Open Calculator'))).output, 'Opened Calculator.');
  assert.equal((await computer.confirm(computer.plan('Move the mouse to the center'))).status, 'error');
  assert.deepEqual(seen, ['open-calculator', 'center']);
  assert.throws(() => computer.plan('Open Calculator on the cloud desktop'), /unavailable/);
});

test('previews current and exact click targets and dispatches each click once', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const seen = [];
  const computer = await createComputerUse({
    db, hostRole: 'mac', macPointerReady: () => true, macClickReady: () => true,
    macClickAction: async target => {
      seen.push(target);
      return target ?? { x: 22, y: 33 };
    },
  });
  const here = computer.plan('Click here');
  assert.match(here.title, /current pointer position/);
  assert.deepEqual(here.action, { kind: 'mac-click' });
  const exact = computer.plan('Click at (17, 22) on my Mac.');
  assert.match(exact.title, /\(17, 22\)/);
  assert.deepEqual(exact.action, { kind: 'mac-click', x: 17, y: 22 });
  await assert.rejects(computer.confirm({ ...exact, action: { ...exact.action, x: 18 } }), /differs/);
  assert.deepEqual(seen, []);
  assert.equal((await computer.confirm(exact)).output, 'Clicked at (17, 22).');
  await computer.confirm(exact);
  assert.equal((await computer.confirm(here)).output, 'Clicked at (22, 33).');
  assert.deepEqual(seen, [{ x: 17, y: 22 }, undefined]);
  assert.deepEqual(computerIntent('Click at the bottom-right of the cloud desktop', 'linux'), {
    kind: 'cloud-click', target: 'bottom-right',
  });
});

test('recognizes new Mac click permission on the next chat request', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  let allowed = false;
  const computer = await createComputerUse({ db, hostRole: 'mac',
    macPointerReady: () => true, macClickReady: () => allowed,
    macClickAction: () => assert.fail('A preview must not post a click'),
  });
  await assert.rejects(computer.planForChat('Click here'), /Accessibility permission/);
  allowed = true;
  assert.equal((await computer.planForChat('Click here')).status, 'pending');
  assert.equal(computer.capabilities.click, true);
});

test('recognizes Notes requests and sends the exact title only after approval', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const seen = [];
  const computer = await createComputerUse({
    db, hostRole: 'mac', macPointerReady: () => false, macClickReady: () => false,
    macNotesAction: async title => { seen.push(title); },
  });
  const named = computer.plan('open notes and create new note called this is agi in my mac');
  assert.deepEqual(named.action, { kind: 'mac-note', title: 'this is agi' });
  assert.match(named.title, /this is agi/);
  assert.deepEqual(computerIntent('opens notes and create a new note'), { kind: 'mac-note', title: '' });
  assert.deepEqual(computerIntent('Create a note in Notes titled "Hello, Mac!"', 'linux'), { kind: 'mac-note', title: 'Hello, Mac!' });
  assert.equal(looksLikeComputerRequest('Opens Notes then delete everything'), true);
  assert.equal(computerIntent('Open Notes and delete everything'), null);
  assert.deepEqual(seen, []);
  await assert.rejects(computer.confirm({ ...named, action: { ...named.action, title: 'Changed' } }), /differs/);
  assert.equal((await computer.confirm(named)).status, 'complete');
  await computer.confirm(named);
  assert.deepEqual(seen, ['this is agi']);
});

test('shows a Notes permission failure without replaying the approved action', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  let attempts = 0;
  const computer = await createComputerUse({
    db, hostRole: 'mac', macPointerReady: () => false, macClickReady: () => false,
    macNotesAction: async () => { attempts++; throw new ComputerError(422, 'Allow Accessibility.', 'permission'); },
  });
  assert.throws(() => computer.plan('Open Notes and create a note called ' + '🐈'.repeat(129)), /single-line note title/);
  assert.throws(() => computer.plan('Open Notes and create a note called embedded\0control'), /single-line note title/);
  const proposal = computer.plan('Open Notes and create a note');
  const result = await computer.confirm(proposal);
  assert.equal(result.status, 'error');
  assert.equal(result.errorCode, 'permission');
  assert.equal(result.output, 'Allow Accessibility.');
  assert.deepEqual(await computer.confirm(proposal), result);
  assert.equal(attempts, 1);
});

test('cloud calculator phrasing produces a single exact bounded operation', () => {
  const actions = [
    ['Calculate 27 × 14 in Calculator', 27, '*', 14],
    ['Use Open Computer Use to calculate 27 × 14 in Calculator', 27, '*', 14],
    ['Please use Open Computer Use to open Calculator and calculate 45 plus 3.', 45, '+', 3],
    ['Please use the cloud calculator to divide 8 by 4.', 8, '/', 4],
    ['Open Calculator and calculate 45 plus 3', 45, '+', 3],
    ['What is 3 multiplied by 6 in Calculator?', 3, '*', 6],
    ['Subtract 7 from 4 using the calculator.', 4, '-', 7],
    ['Add 8 and 11 in Calculator', 8, '+', 11],
    ['2+3 in Calculator', 2, '+', 3],
  ];
  for (const [phrase, left, operator, right] of actions) {
    assert.deepEqual(computerIntent(phrase, 'linux'), { kind: 'cloud-calculate', left, operator, right }, phrase);
    assert.equal(looksLikeComputerRequest(phrase, 'linux'), true);
  }
  for (const phrase of ['What is 1+2?', 'What is 3 multiplied by 6?', '2+3', 'Calculate 27 × 14', 'Add 8 and 11']) {
    assert.equal(computerIntent(phrase, 'linux'), null);
    assert.equal(looksLikeComputerRequest(phrase, 'linux'), false);
  }
  for (const phrase of ['Use Calculator to multiply 2 by 3 on my laptop', 'Calculate 2+3 in Calculator on my MacBook', 'Use the paired laptop Calculator to divide 8 by 4']) {
    assert.equal(computerIntent(phrase, 'linux'), null);
  }
  for (const phrase of ['Calculate 8 / 0 in Calculator', 'Calculate 10000 × 1 in Calculator', 'Use Calculator to calculate 7 + 3 and open Terminal', 'Use Open Computer Use to calculate 2+3 in Calculator and open Terminal']) {
    assert.equal(computerIntent(phrase, 'linux'), null);
    assert.equal(looksLikeComputerRequest(phrase, 'linux'), true);
  }
});

test('requires an available calculator engine and matching verified display receipt', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const seen = [];
  let receipt = { ok: true, result: '378', engine: 'open-computer-use' };
  const options = { db, hostRole: 'linux', desktopReady: () => true, desktopAction: action => { seen.push(action); return receipt; } };
  const unavailable = await createComputerUse({ ...options, calculatorReady: () => false });
  assert.equal(unavailable.capabilities.cloudCalculator, false);
  assert.throws(() => unavailable.plan('Calculate 27 × 14 in Calculator'), /unavailable/);
  const computer = await createComputerUse({ ...options, calculatorReady: () => true });
  assert.equal(computer.capabilities.cloudCalculator, true);
  const preview = computer.plan('Calculate 27 × 14 in Calculator');
  assert.match(preview.title, /27 × 14/);
  assert.equal(seen.length, 0);
  await assert.rejects(computer.confirm({ ...preview, action: { ...preview.action, operator: '+' } }), /differs/);
  assert.match((await computer.confirm(preview)).output, /displayed 378/);
  assert.equal((await computer.confirm(preview)).status, 'complete');
  assert.equal(seen.length, 1);
  for (const invalid of [{ ok: true }, { ...receipt, result: '380' }, { ...receipt, result: 'Infinity' }, { ...receipt, engine: 'other' }]) {
    receipt = invalid;
    assert.equal((await computer.confirm(computer.plan('Calculate 27 × 14 in Calculator'))).status, 'error');
  }
});

test('reports Open Computer Use for an explicitly verified local Notes receipt', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  let engine = 'native';
  const computer = await createComputerUse({ db, hostRole: 'mac', macPointerReady: () => false,
    macClickReady: () => false, macNotesAction: async () => engine });
  const create = () => computer.confirm(computer.plan('Open Notes and create a new note'));
  assert.doesNotMatch((await create()).output, /Open Computer Use/);
  engine = 'ocu';
  assert.match((await create()).output, /Open Computer Use/);
});

test('cloud scratchpad binds edits to verified documents from earlier turns', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  let text = '';
  let writes = 0;
  const documentId = 'deadcafe'.repeat(4);
  const computer = await createComputerUse({
    db, hostRole: 'linux', desktopReady: () => true, scratchpadReady: () => true,
    desktopAction(action) {
      writes++;
      if (action.operation !== 'create') assert.equal(action.scratchpadId, documentId);
      text = action.operation === 'append' ? text + action.text : action.text;
      return { ok: true, engine: 'open-computer-use', scratchpadId: documentId, text };
    },
  });
  const create = computer.plan('Create a scratchpad: Hello');
  assert.equal(writes, 0);
  assert.throws(() => computer.plan('Append to the scratchpad: 🌤', create.id), /first/);
  assert.equal((await computer.confirm(create)).status, 'complete');
  const append = await computer.planForChat('Append to the scratchpad: 🌤', create.id);
  assert.match(append.action.previousTextHash, /^[0-9a-f]{64}$/);
  assert.equal((await computer.confirm(append)).status, 'complete');
  assert.equal(text, 'Hello🌤');
  const replace = computer.plan('Replace the text in the scratchpad: Goodbye.', append.id);
  assert.equal((await computer.confirm(replace)).status, 'complete');
  assert.equal(text, 'Goodbye.');
  await computer.confirm(replace);
  assert.equal(writes, 3);
});

test('unverified scratchpad writes never become the basis for another edit', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const computer = await createComputerUse({
    db, hostRole: 'linux', desktopReady: () => true, scratchpadReady: () => true,
    desktopAction: () => ({ ok: true, engine: 'open-computer-use', scratchpadId: 'a'.repeat(32), text: 'different' }),
  });
  const create = computer.plan('Create a scratchpad: Hello');
  assert.equal((await computer.confirm(create)).status, 'error');
  assert.throws(() => computer.plan('Append to the scratchpad: Goodbye', create.id), /first/);
  assert.throws(() => computer.plan('Create a scratchpad: ' + '🙂'.repeat(2100)), /8,000/);
});
