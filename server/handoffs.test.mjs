import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createRuntime } from './index.mjs';

async function fixture(t, options = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'cloudhand-handoff-'));
  let runtime;
  let url;
  let time = Date.now();
  async function close() {
    await runtime?.close();
    runtime = undefined;
  }
  async function open() {
    runtime = await createRuntime({
      dataDir,
      modelConfigured: () => true,
      model: async ({ input }) => {
        if (input === 'error') throw new Error('Test inference failure');
        return `Model report: ${input}`;
      },
      toolList: async () => [{ id: 'verify', label: 'Verify' }],
      executeTool: async () => 'Local tool report',
      draftAvailable: () => false,
      privateAvailable: () => false,
      handoffsEnabled: true,
      handoffClock: () => time,
      ...options,
    });
    const { port } = await runtime.listen(0);
    url = `http://127.0.0.1:${port}`;
  }
  t.after(async () => {
    await close();
    await rm(dataDir, { recursive: true, force: true });
  });
  await open();

  async function request(path, body, headers = {}, method = body === undefined ? 'GET' : 'POST') {
    const response = await fetch(url + path, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    return { status: response.status, data: await response.json() };
  }

  async function endpoint(body, token) {
    return request('/device/v1', body, token ? { 'X-CloudHand-Device': token } : {});
  }

  async function pair(name, openEditor = false, extra = {}) {
    const { data: { code } } = await request('/api/handoff/pair', {});
    const { status, data } = await endpoint({ op: 'exchange', code, name, folderLabel: 'Reports', openEditor, ...extra });
    assert.equal(status, 200);
    return data;
  }

  async function submit(input, delivery, overrides = {}) {
    return request('/api/runs', {
      clientRequestId: input, taskId: 'task-test', input,
      agent: { name: 'Agent', instructions: '' }, delivery, ...overrides,
    });
  }

  async function waitForRun(id, status) {
    for (let attempt = 0; attempt < 100; attempt++) {
      const { data } = await request('/api/runs/' + id);
      if (data.status === status) return data;
      await delay(5);
    }
    assert.fail(`The run did not reach ${status}`);
  }

  const inventory = async () => (await request('/api/handoff')).data;
  const control = (id, action) => request('/api/handoff/control', { id, action });
  const manageDevice = (deviceId, action) => request('/api/handoff/device', { deviceId, action });
  const poll = token => endpoint({ op: 'poll' }, token);
  const ack = (token, { id, lease }, outcome, error, engine) => endpoint({ op: 'ack', id, lease, outcome, error, engine }, token);
  return { open, close, request, endpoint, pair, submit, waitForRun, inventory, control, manageDevice, poll, ack, dataDir,
    advance: duration => { time += duration; } };
}

const deliveryFor = ({ deviceId }, filename = 'Report.txt', openEditor = false) => ({ deviceId, filename, openEditor });

test('pairs with an expiring single-use code and stores only credential hashes', async t => {
  const app = await fixture(t);
  const { data: first } = await app.request('/api/handoff/pair', {});
  assert.match(first.code, /^[\w-]{43}$/);
  assert.ok(Date.parse(first.expiresAt));
  const { data: second } = await app.request('/api/handoff/pair', {});
  const exchange = code => ({ op: 'exchange', code, name: 'Mac', folderLabel: 'Reports', openEditor: false });
  assert.equal((await app.endpoint(exchange(first.code))).status, 401);
  app.advance(10 * 60_000);
  assert.equal((await app.endpoint(exchange(second.code))).status, 401);
  const { data: third } = await app.request('/api/handoff/pair', {});
  const db = new DatabaseSync(join(app.dataDir, 'runtime.sqlite'), { readOnly: true });
  t.after(() => db.close());
  const pair = db.prepare('SELECT code_hash FROM handoff_pair').get();
  assert.match(pair.code_hash, /^[a-f0-9]{64}$/);
  assert.notEqual(pair.code_hash, third.code);
  assert.equal((await app.request('/device/v1', exchange(third.code), { Origin: 'http://127.0.0.1:5173' })).status, 403);
  const { data: device } = await app.endpoint(exchange(third.code));
  assert.ok(device.token);
  assert.equal((await app.endpoint(exchange(third.code))).status, 401);
  const saved = db.prepare('SELECT token_hash FROM handoff_devices').get();
  assert.match(saved.token_hash, /^[a-f0-9]{64}$/);
  assert.notEqual(saved.token_hash, device.token);
  for (const path of ['/api/handoff', '/api/runs', '/api/runtime']) {
    assert.equal((await app.request(path, undefined, { 'X-CloudHand-Device': device.token })).status, 403);
  }
  assert.equal((await app.poll()).status, 401);
  assert.equal((await app.endpoint({ op: 'read_file' }, device.token)).status, 400);
  assert.equal((await app.endpoint({ op: 'poll', extra: 'x'.repeat(4096) }, device.token)).status, 413);
  assert.deepEqual((await app.inventory()).devices, [
    { id: device.deviceId, name: 'Mac', folderLabel: 'Reports', online: true, openEditor: false, paused: false, revoked: false, desktopActions: false, notesActions: false },
  ]);
});

test('binds delivery atomically, waits for output while offline, survives restart and isolates devices', async t => {
  let finishReport;
  const app = await fixture(t, { model: () => new Promise(resolve => { finishReport = resolve; }) });
  const mac = await app.pair('Main Mac', true);
  const other = await app.pair('Other Mac');
  app.advance(36_000);
  const delivery = deliveryFor(mac, 'Trip Report.txt', true);
  const { status, data: run } = await app.submit('offline request', delivery);
  let deliveryId;
  try {
    assert.equal(status, 202);
    assert.equal((await app.submit('offline request', delivery)).status, 200);
    assert.equal((await app.submit('offline request')).status, 409);
    assert.equal((await app.submit('offline request', { ...delivery, filename: 'Different.txt' })).status, 409);
    const waiting = await app.inventory();
    assert.equal(waiting.deliveries[0].state, 'waiting');
    deliveryId = waiting.deliveries[0].id;
    assert.ok(waiting.devices.every(device => !device.online));
    assert.deepEqual((await app.poll(other.token)).data, { job: null });
    assert.deepEqual((await app.poll(mac.token)).data, { job: null });
  } finally {
    finishReport?.('Confidential report');
  }
  await app.waitForRun(run.id, 'complete');
  assert.equal((await app.inventory()).deliveries[0].state, 'queued');
  await app.close();
  await app.open();
  assert.deepEqual((await app.poll(other.token)).data, { job: null });
  const { data: { job } } = await app.poll(mac.token);
  assert.deepEqual(job, { id: deliveryId, filename: 'Trip Report.txt', text: 'Confidential report', openEditor: true, lease: job.lease });
  assert.equal((await app.ack(other.token, job, 'saved')).status, 409);
  assert.deepEqual((await app.poll(mac.token)).data, { job: null });

  // A restart keeps an outstanding reservation and accepts its acknowledgement.
  await app.close();
  await app.open();
  assert.equal((await app.inventory()).deliveries[0].state, 'leased');
  assert.equal((await app.ack(mac.token, job, 'saved')).status, 200);
  assert.equal((await app.ack(mac.token, job, 'saved')).status, 200);
  assert.equal((await app.ack(mac.token, job, 'failed')).status, 409);
  assert.equal((await app.inventory()).deliveries[0].state, 'saved');
  assert.doesNotMatch(JSON.stringify(await app.inventory()), /Confidential report|lease/);
  assert.deepEqual((await app.poll(mac.token)).data, { job: null });
  const duplicate = await app.request('/api/handoff/deliver', { runId: run.id, ...delivery });
  assert.equal(duplicate.data.id, job.id);
  assert.equal(duplicate.data.state, 'saved');
  const secondCopy = await app.request('/api/handoff/deliver', { runId: run.id, ...deliveryFor(other) });
  assert.notEqual(secondCopy.data.id, job.id);
  assert.equal((await app.poll(other.token)).data.job.id, secondCopy.data.id);
});

test('rejects unsafe paths and unavailable devices without creating runs, skips failed replies and excludes tools', async t => {
  const app = await fixture(t);
  const mac = await app.pair('Mac');
  const unsafeNames = ['../Report.txt', '/tmp/Report.txt', 'A\\Report.txt', 'A..B.txt', '.hidden.txt',
    'a.txt/run', 'Report.sh', 'Report.TXT', 'CON.txt', 'lpt1 .report.txt', 'Report.txt\n'];
  for (const filename of unsafeNames) {
    assert.equal((await app.submit('unsafe', deliveryFor(mac, filename))).status, 400);
  }
  assert.equal((await app.submit('editor', deliveryFor(mac, 'Report.txt', true))).status, 422);
  assert.equal((await app.submit('unpaired', { ...deliveryFor(mac), deviceId: randomUUID() })).status, 422);
  assert.equal((await app.submit('tool', deliveryFor(mac), { tool: 'verify' })).status, 422);
  assert.deepEqual((await app.request('/api/runs')).data.runs, []);
  const { data: failed } = await app.submit('error', deliveryFor(mac));
  await app.waitForRun(failed.id, 'error');
  assert.equal((await app.inventory()).deliveries[0].state, 'skipped');
  const { data: actualToolRun } = await app.submit('actual tool', undefined, { tool: 'verify' });
  await app.waitForRun(actualToolRun.id, 'complete');
  assert.equal((await app.request('/api/handoff/deliver', { runId: actualToolRun.id, ...deliveryFor(mac) })).status, 422);
  assert.equal((await app.request('/api/handoff/deliver', { runId: failed.id, ...deliveryFor(mac) })).data.state, 'skipped');
  assert.deepEqual((await app.poll(mac.token)).data, { job: null });
});

test('pauses, cancels, and revokes with immediate rejection of stale reservations', async t => {
  const app = await fixture(t);
  const mac = await app.pair('Mac');
  const { data: run } = await app.submit('controls', deliveryFor(mac));
  await app.waitForRun(run.id, 'complete');
  const [{ id }] = (await app.inventory()).deliveries;
  assert.equal((await app.control(id, 'pause')).data.state, 'paused');
  assert.deepEqual((await app.poll(mac.token)).data, { job: null });
  assert.equal((await app.control(id, 'resume')).data.state, 'queued');
  const first = (await app.poll(mac.token)).data.job;
  assert.equal((await app.manageDevice(mac.deviceId, 'pause')).status, 200);
  assert.deepEqual((await app.poll(mac.token)).data, { job: null });
  assert.equal((await app.ack(mac.token, first, 'saved')).status, 409);
  assert.equal((await app.manageDevice(mac.deviceId, 'resume')).status, 200);
  const second = (await app.poll(mac.token)).data.job;
  assert.notEqual(second.lease, first.lease);
  assert.equal((await app.control(id, 'cancel')).data.state, 'cancelled');
  assert.equal((await app.ack(mac.token, second, 'saved')).status, 409);
  assert.equal((await app.control(id, 'resume')).status, 409);
  const { data: next } = await app.submit('revoke test', deliveryFor(mac, 'Next.txt'));
  await app.waitForRun(next.id, 'complete');
  const active = (await app.poll(mac.token)).data.job;
  assert.equal((await app.manageDevice(mac.deviceId, 'revoke')).status, 200);
  assert.equal((await app.manageDevice(mac.deviceId, 'resume')).status, 409);
  assert.equal((await app.ack(mac.token, active, 'saved')).status, 401);
  assert.equal((await app.poll(mac.token)).status, 401);
  const { devices, deliveries } = await app.inventory();
  assert.equal(devices[0].revoked, true);
  assert.equal(devices[0].online, false);
  assert.equal(deliveries.find(row => row.id === active.id).state, 'cancelled');
});

test('bounds lease retries and permits controlled retry of a failed save', async t => {
  const app = await fixture(t);
  const mac = await app.pair('Mac');
  const { data: run } = await app.submit('failed delivery', deliveryFor(mac));
  await app.waitForRun(run.id, 'complete');
  const leases = [];
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data: { job } } = await app.poll(mac.token);
    leases.push(job.lease);
    app.advance(91_000);
    assert.equal((await app.ack(mac.token, job, 'saved')).status, 409);
  }
  assert.equal(new Set(leases).size, 3);
  assert.deepEqual((await app.poll(mac.token)).data, { job: null });
  const [{ id, state, error }] = (await app.inventory()).deliveries;
  assert.equal(state, 'failed');
  assert.match(error, /confirm receipt/);
  assert.equal((await app.control(id, 'resume')).data.state, 'queued');
  const { data: { job } } = await app.poll(mac.token);
  assert.equal((await app.ack(mac.token, job, 'failed', 'Cannot write /Users/Private/Folder')).status, 200);
  assert.equal((await app.ack(mac.token, job, 'failed')).status, 200);
  assert.equal((await app.inventory()).deliveries[0].state, 'failed');
  assert.doesNotMatch(JSON.stringify(await app.inventory()), /Users\/Private/);
  assert.equal((await app.control(id, 'resume')).data.state, 'queued');
  const retried = (await app.poll(mac.token)).data.job;
  assert.equal((await app.ack(mac.token, retried, 'saved')).status, 200);
});

test('declares unconfigured handoffs unavailable', async t => {
  const app = await fixture(t, { handoffsEnabled: false });
  assert.equal((await app.request('/api/runtime')).data.handoffs, false);
  assert.equal((await app.request('/api/handoff')).status, 404);
  assert.equal((await app.request('/api/handoff/pair', {})).status, 404);
  assert.equal((await app.endpoint({ op: 'exchange' })).status, 404);
  assert.equal((await app.submit('unconfigured', deliveryFor({ deviceId: '0'.repeat(36) }))).status, 422);
});

test('keeps interrupted reports away from the device after crash recovery', async t => {
  const app = await fixture(t);
  const mac = await app.pair('Mac');
  const { data: run } = await app.submit('interrupted', deliveryFor(mac));
  await app.waitForRun(run.id, 'complete');
  await app.close();

  // Recreate the durable run record left by a stopped process before inference finalized.
  const db = new DatabaseSync(join(app.dataDir, 'runtime.sqlite'));
  db.prepare("UPDATE runs SET status = 'working', output = '' WHERE id = ?").run(run.id);
  db.close();

  await app.open();
  await app.waitForRun(run.id, 'error');
  assert.equal((await app.inventory()).deliveries[0].state, 'skipped');
  assert.deepEqual((await app.poll(mac.token)).data, { job: null });
});

test('shares only device-selected text, lists metadata, and preserves explicit attachment copies after deletion', async t => {
  const app = await fixture(t);
  const mac = await app.pair('Laptop');
  const other = await app.pair('Other');
  const id = randomUUID();
  const text = 'Project notes\n' + 'é'.repeat(2500);
  const share = { op: 'share', id, name: 'Notes.txt', text };
  const sharedPath = '/api/handoff/files/' + id;
  const deleteHeaders = { 'X-CloudHand-Action': 'delete-inbox-file' };
  assert.equal((await app.endpoint(share)).status, 413);
  assert.equal((await app.endpoint({ ...share, name: '../Notes.txt' }, mac.token)).status, 400);
  assert.equal((await app.endpoint({ ...share, id: 'not-a-uuid' }, mac.token)).status, 400);
  assert.equal((await app.endpoint({ ...share, text: 'é'.repeat(3001) }, mac.token)).status, 400);
  assert.equal((await app.endpoint({ ...share, text: 'hello\0world' }, mac.token)).status, 400);
  assert.equal((await app.endpoint({ ...share, text: '\ud800' }, mac.token)).status, 400);
  assert.equal((await app.endpoint({ op: 'share', id, path: '/private/notes.txt' }, mac.token)).status, 400);
  assert.equal((await app.endpoint({ ...share, path: '/private/notes.txt' }, mac.token)).status, 400);

  const expected = { ok: true, id };
  assert.deepEqual((await app.endpoint(share, mac.token)).data, expected);
  assert.deepEqual((await app.endpoint(share, mac.token)).data, expected);
  assert.equal((await app.endpoint({ ...share, name: 'New.txt' }, mac.token)).status, 409);
  assert.equal((await app.endpoint(share, other.token)).status, 409);
  assert.equal((await app.request(sharedPath, undefined, { 'X-CloudHand-Device': mac.token })).status, 403);
  assert.equal((await app.endpoint({ op: 'get-file', id }, mac.token)).status, 400);

  await app.close();
  await app.open();
  const { data: { files } } = await app.request('/api/handoff/files');
  assert.equal(files.length, 1);
  assert.deepEqual(files[0], { id, deviceId: mac.deviceId, filename: 'Notes.txt', bytes: Buffer.byteLength(text), createdAt: files[0].createdAt });
  assert.ok(Date.parse(files[0].createdAt));
  assert.deepEqual((await app.request('/api/runs')).data.runs, []);
  const attachment = (await app.request(sharedPath)).data;
  assert.deepEqual(attachment, { name: 'Notes.txt', text });
  const { data: run } = await app.submit('Use my approved notes', undefined, { attachments: [attachment] });
  assert.equal((await app.request(sharedPath, undefined, {}, 'DELETE')).status, 403);
  assert.equal((await app.request(sharedPath, undefined, { ...deleteHeaders, Origin: 'https://wrong.example' }, 'DELETE')).status, 403);
  assert.equal((await app.request(sharedPath, undefined, deleteHeaders, 'DELETE')).status, 200);
  assert.equal((await app.request(sharedPath)).status, 404);
  assert.deepEqual((await app.endpoint(share, mac.token)).data, expected);
  assert.deepEqual((await app.request('/api/handoff/files')).data, { files: [] });
  const finished = await app.waitForRun(run.id, 'complete');
  assert.ok(finished.output.includes(JSON.stringify([attachment])));
});

test('enforces inbox quota, pause, revocation cleanup and operation-specific body limits', async t => {
  const app = await fixture(t);
  const mac = await app.pair('Laptop');
  const share = { op: 'share', id: randomUUID(), name: 'Notes.txt', text: 'My notes' };
  const other = await app.pair('Other');
  assert.equal((await app.endpoint({ op: 'poll', extra: 'x'.repeat(4096) }, mac.token)).status, 413);
  assert.equal((await app.manageDevice(mac.deviceId, 'pause')).status, 200);
  assert.equal((await app.endpoint(share, mac.token)).status, 409);
  assert.equal((await app.endpoint({ ...share, text: 'a'.repeat(6000) }, mac.token)).status, 413);
  assert.equal((await app.manageDevice(mac.deviceId, 'resume')).status, 200);
  for (let index = 0; index < 12; index++) {
    assert.equal((await app.endpoint({ ...share, id: randomUUID() }, mac.token)).status, 200);
  }
  assert.equal((await app.endpoint(share, mac.token)).status, 429);
  assert.equal((await app.endpoint(share, other.token)).status, 200);
  assert.equal((await app.manageDevice(mac.deviceId, 'revoke')).status, 200);
  assert.equal((await app.endpoint(share, mac.token)).status, 401);
  const { data: { files } } = await app.request('/api/handoff/files');
  assert.equal(files.length, 1);
  assert.equal(files[0].deviceId, other.deviceId);
});

test('desktop actions require explicit permission and approval, and lease only to a helper that still opts in', async t => {
  const app = await fixture(t);
  const laptop = await app.pair('Laptop', false, { desktopActions: true });
  const other = await app.pair('Other');
  const headers = { 'X-CloudHand-Action': 'run-desktop-action' };
  const payload = { deviceId: laptop.deviceId, requestId: randomUUID(), action: 'open-calculator' };
  const approve = (body = payload, requestHeaders = headers) => app.request('/api/handoff/action', body, requestHeaders);
  assert.equal((await approve(payload, {})).status, 403);
  assert.equal((await approve({ ...payload, deviceId: other.deviceId })).status, 422);
  assert.equal((await approve({ ...payload, action: 'open-terminal' })).status, 400);
  assert.equal((await approve(payload, { ...headers, Origin: 'https://wrong.example' })).status, 403);
  assert.equal((await approve(payload, { ...headers, 'X-CloudHand-Device': laptop.token })).status, 403);
  const approved = await approve();
  assert.equal(approved.status, 200);
  assert.equal(approved.data.id, payload.requestId);
  assert.equal(approved.data.state, 'queued');
  assert.deepEqual((await approve()).data, approved.data);
  assert.equal((await approve({ ...payload, action: 'open-editor' })).status, 409);
  assert.deepEqual((await app.poll(laptop.token)).data, { job: null });
  // Older helpers cannot enforce a local deadline. They may still poll for reports.
  assert.deepEqual((await app.endpoint({ op: 'poll', desktopActions: true }, laptop.token)).data, { job: null });
  const poll = { op: 'poll', desktopActionProtocol: 1 };
  assert.deepEqual((await app.endpoint(poll, other.token)).data, { job: null });
  const { data: { job } } = await app.endpoint(poll, laptop.token);
  assert.deepEqual(job, {
    kind: 'desktopAction', id: payload.requestId, action: payload.action, lease: job.lease,
    expiresAtMs: Date.parse(approved.data.createdAt) + 90_000,
  });
  assert.equal((await app.ack(other.token, job, 'done')).status, 409);
  assert.equal((await app.ack(laptop.token, job, 'saved')).status, 400);
  assert.equal((await approve()).data.state, 'leased');
  assert.equal((await app.ack(laptop.token, job, 'done')).status, 200);
  assert.equal((await app.ack(laptop.token, job, 'saved')).status, 400);
  assert.equal((await app.ack(laptop.token, job, 'done')).status, 200);
  assert.equal((await approve()).data.state, 'done');
  const { actions, devices } = await app.inventory();
  assert.equal(actions.length, 1);
  assert.deepEqual(Object.keys(actions[0]).sort(), ['action', 'createdAt', 'deviceId', 'id', 'state']);
  assert.equal(devices.find(device => device.id === laptop.deviceId).desktopActions, true);
  assert.equal(devices.find(device => device.id === other.deviceId).desktopActions, false);
});

test('desktop actions expire without retry and pause or revoke invalidates approvals', async t => {
  const app = await fixture(t);
  const laptop = await app.pair('Laptop', false, { desktopActions: true });
  const approve = (requestId = randomUUID()) => app.request('/api/handoff/action',
    { deviceId: laptop.deviceId, requestId, action: 'center-pointer' }, { 'X-CloudHand-Action': 'run-desktop-action' });
  const poll = () => app.endpoint({ op: 'poll', desktopActionProtocol: 1 }, laptop.token);
  const pending = (await approve()).data;
  app.advance(91_000);
  assert.equal((await approve()).status, 409);
  assert.deepEqual((await poll()).data, { job: null });
  assert.equal((await approve(pending.id)).data.state, 'cancelled');
  const first = (await approve()).data;
  const job = (await poll()).data.job;
  assert.equal(job.id, first.id);
  app.advance(91_000);
  await app.close();
  await app.open();
  assert.equal((await app.ack(laptop.token, job, 'done')).status, 409);
  assert.deepEqual((await poll()).data, { job: null });
  assert.equal((await approve(first.id)).data.state, 'unknown');

  const active = (await approve()).data;
  const activeJob = (await poll()).data.job;
  assert.equal(activeJob.id, active.id);
  const waiting = (await approve()).data;
  assert.equal((await app.manageDevice(laptop.deviceId, 'pause')).status, 200);
  assert.equal((await app.ack(laptop.token, activeJob, 'done')).status, 409);
  assert.equal((await approve()).status, 422);
  assert.equal((await app.manageDevice(laptop.deviceId, 'resume')).status, 200);
  assert.deepEqual((await poll()).data, { job: null });
  assert.equal((await approve(active.id)).data.state, 'unknown');
  assert.equal((await approve(waiting.id)).data.state, 'cancelled');

  const jobs = await Promise.all(Array.from({ length: 5 }, () => approve()));
  assert.ok(jobs.every(entry => entry.status === 200));
  assert.equal((await approve()).status, 429);
  assert.equal((await app.manageDevice(laptop.deviceId, 'revoke')).status, 200);
  assert.equal((await poll()).status, 401);
  assert.equal((await approve(jobs[0].data.id)).data.state, 'cancelled');
});

test('Apple Notes requests preserve bounded titles and lease only to a Mac helper with Notes consent', async t => {
  const app = await fixture(t);
  const oldMac = await app.pair('Older Mac', false, { desktopActions: true });
  const mac = await app.pair('Mac', false, { platform: 'macos', notesActions: true, desktopActions: true });
  const { data: { code } } = await app.request('/api/handoff/pair', {});
  const unsupported = await app.endpoint({ op: 'exchange', code, name: 'Windows', folderLabel: 'Reports',
    openEditor: false, platform: 'windows', notesActions: true });
  assert.equal(unsupported.status, 400);
  const title = 'this is agi';
  const payload = { deviceId: mac.deviceId, requestId: randomUUID(), action: 'create-note', title };
  const approve = (changes = {}) => app.request('/api/handoff/action', { ...payload, ...changes },
    { 'X-CloudHand-Action': 'run-desktop-action' });
  assert.equal((await approve({ deviceId: oldMac.deviceId })).status, 422);
  for (const bad of [undefined, null, ' padded ', 'new\nline', '\uD800', '🙂'.repeat(129)]) {
    assert.equal((await approve({ title: bad })).status, 400);
  }
  assert.equal((await approve({ action: 'open-notes' })).status, 400);
  const result = await approve();
  assert.equal(result.status, 200);
  assert.equal(result.data.title, title);
  assert.deepEqual(await approve(), result);
  assert.equal((await approve({ title: 'Different' })).status, 409);
  const openId = randomUUID();
  assert.equal((await approve({ requestId: openId, action: 'open-notes', title: undefined })).status, 200);
  const calculatorId = randomUUID();
  assert.equal((await approve({ requestId: calculatorId, action: 'open-calculator', title: undefined })).status, 200);
  const poll = async protocol => (await app.endpoint({ op: 'poll', desktopActionProtocol: protocol }, mac.token)).data.job;
  const calculator = await poll(1);
  assert.equal(calculator.id, calculatorId);
  assert.equal((await app.ack(mac.token, calculator, 'done')).status, 200);
  assert.equal(await poll(1), null);
  const note = await poll(2);
  assert.equal(note.id, payload.requestId);
  assert.equal(note.title, title);
  assert.equal((await app.ack(mac.token, note, 'done', undefined, 'arbitrary')).status, 400);
  assert.equal((await app.ack(mac.token, note, 'done', undefined, 'ocu')).status, 200);
  assert.equal((await approve()).data.engine, 'ocu');
  const open = await poll(2);
  assert.equal(open.id, openId);
  assert.equal(Object.hasOwn(open, 'title'), false);
  assert.equal((await app.ack(mac.token, open, 'done', undefined, 'ocu')).status, 400);
  assert.equal((await app.ack(mac.token, open, 'done')).status, 200);
  const blank = await approve({ requestId: randomUUID(), title: '' });
  assert.equal(blank.status, 200);
  const blankJob = await poll(2);
  assert.equal(blankJob.title, '');
  assert.equal((await app.ack(mac.token, blankJob, 'failed', 'notes_permission')).status, 200);
  assert.match((await app.inventory()).actions.find(record => record.id === blankJob.id).error, /Accessibility/);
  const awaitingPermission = await approve({ requestId: randomUUID() });
  const permissionJob = await poll(2);
  assert.equal(permissionJob.id, awaitingPermission.data.id);
  assert.equal((await app.ack(mac.token, permissionJob, 'failed', 'notes_ocu-permission')).status, 200);
  const permission = (await app.inventory()).actions.find(record => record.id === permissionJob.id);
  assert.equal(permission.state, 'failed');
  assert.match(permission.error, /Open Computer Use.*Accessibility/);
  for (const [error, guidance] of [
    ['notes_unverified', /Check Apple Notes/],
    ['notes_postclick-unverified', /Check for a new blank note/],
    ['notes_typing-unverified', /Check its title in Apple Notes/],
  ]) {
    const unverified = await approve({ requestId: randomUUID() });
    const unverifiedJob = await poll(2);
    assert.equal(unverifiedJob.id, unverified.data.id);
    assert.equal((await app.ack(mac.token, unverifiedJob, 'failed', error)).status, 200);
    assert.equal((await app.ack(mac.token, unverifiedJob, 'failed', error)).status, 200);
    const uncertain = (await app.inventory()).actions.find(record => record.id === unverifiedJob.id);
    assert.equal(uncertain.state, 'unknown');
    assert.match(uncertain.error, guidance);
  }
  assert.equal(await poll(2), null);
});
