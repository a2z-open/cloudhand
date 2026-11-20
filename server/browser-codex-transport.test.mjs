import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { createBrowserCodexTransport } from './browser-codex-transport.mjs';

function connect(t, options) {
  const socket = new EventEmitter();
  const outgoing = [];
  socket.send = (data, callback) => { outgoing.push(JSON.parse(data)); callback?.(); };
  socket.terminate = () => { socket.terminated = true; };
  const send = message => socket.emit('message', Buffer.from(JSON.stringify(message)));
  const transport = createBrowserCodexTransport({ ...options, openSocket: () => socket });
  t.after(() => transport.close());
  return { socket, outgoing, send, transport };
}

async function initialize({ socket, outgoing, send }) {
  assert.equal(outgoing.length, 0);
  await setImmediate();
  socket.emit('open');
  await setImmediate();
  assert.equal(outgoing.length, 1);
  assert.equal(outgoing[0].method, 'initialize');
  assert.equal(outgoing[0].params.capabilities.experimentalApi, true);
  send({ id: outgoing[0].id, result: { userAgent: 'Codex' } });
  await setImmediate();
  assert.deepEqual(outgoing[1], { method: 'initialized' });
}

test('waits for the socket and initialization, then matches overlapping replies by ID', async t => {
  const connection = connect(t);
  const { transport, outgoing, send } = connection;
  const list = transport.request('thread/list', { limit: 2 });
  const read = transport.request('thread/read', { threadId: 'existing' });
  await initialize(connection);
  assert.equal(outgoing[2].method, 'thread/list');
  assert.deepEqual(outgoing[2].params, { limit: 2 });
  assert.equal(outgoing[3].method, 'thread/read');
  send({ id: outgoing[3].id, result: { thread: { id: 'existing' } } });
  send({ id: outgoing[2].id, result: { data: [] } });
  assert.deepEqual(await read, { thread: { id: 'existing' } });
  assert.deepEqual(await list, { data: [] });
});

async function ready(connection) {
  const { transport, outgoing, send } = connection;
  const request = transport.request('thread/list', {});
  await initialize(connection);
  send({ id: outgoing[2].id, result: { data: [] } });
  await request;
}

test('delivers events and preserves server request IDs in responses', async t => {
  const connection = connect(t);
  const { transport, outgoing, send } = connection;
  const events = [];
  const remove = transport.onEvent(event => events.push(event));
  await ready(connection);
  const started = { method: 'turn/started', params: {} };
  const approval = { method: 'item/commandExecution/requestApproval', params: { threadId: 'existing' }, id: 'approval' };
  const unsupported = { method: 'unrecognized', params: {}, id: 8 };
  send(started);
  send(approval);
  send(unsupported);
  await transport.reply('approval', { decision: 'decline' });
  await transport.replyError(8, -32601, 'Unsupported method');
  assert.deepEqual(events, [started, approval, unsupported]);
  assert.deepEqual(outgoing[3], { id: 'approval', result: { decision: 'decline' } });
  assert.deepEqual(outgoing[4], { id: 8, error: { code: -32601, message: 'Unsupported method' } });
  await assert.rejects(transport.reply('approval', { decision: 'accept' }), /pending/);
  remove();
  send({ method: 'turn/completed', params: {} });
  assert.equal(events.length, 3);
});

test('reports application errors while continuing to handle requests', async t => {
  const connection = connect(t);
  const { transport, outgoing, send } = connection;
  await ready(connection);
  const failed = transport.request('thread/read', {});
  const succeeded = transport.request('thread/list', {});
  await setImmediate();
  send({ id: outgoing[3].id, error: { code: -32602, message: 'Invalid thread ID' } });
  send({ id: outgoing[4].id, result: { data: [] } });
  await assert.rejects(failed, { message: 'Invalid thread ID', code: -32602 });
  assert.deepEqual(await succeeded, { data: [] });
});

test('a disconnected socket rejects pending and later calls without replay', async t => {
  const connection = connect(t);
  const { socket, transport, outgoing } = connection;
  const events = [];
  transport.onEvent(event => events.push(event));
  await ready(connection);
  const failed = transport.request('turn/start', {});
  await setImmediate();
  socket.emit('close');
  await assert.rejects(failed, /closed/);
  await assert.rejects(transport.request('turn/start', {}), /closed/);
  assert.equal(outgoing.length, 4);
  assert.deepEqual(events.map(event => event.method), ['transport/closed']);
});

test('a stalled socket closes and rejects queued requests', async t => {
  const { socket, transport, outgoing } = connect(t, { requestTimeoutMs: 20 });
  await assert.rejects(transport.request('turn/start', {}), /timed out/);
  assert.equal(socket.terminated, true);
  assert.deepEqual(outgoing, []);
});

test('closing explicitly rejects pending calls and terminates only the socket', async t => {
  const connection = connect(t);
  const { socket, transport } = connection;
  await ready(connection);
  const failed = transport.request('turn/start', {});
  transport.close();
  transport.close();
  await assert.rejects(failed, /closed/);
  assert.equal(socket.terminated, true);
});
