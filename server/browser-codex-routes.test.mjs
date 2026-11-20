import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { createBrowserCodexRoutes } from './browser-codex-routes.mjs';

function fixture() {
  const transports = [];
  const sendJson = (response, status, value) => Object.assign(response, { status, value });
  const readJson = async request => request.body;
  const routes = createBrowserCodexRoutes({ sendJson, readJson, defaultCwd: '/tmp', transportFactory() {
    let listener;
    const calls = [];
    const replies = [];
    const transport = {
      calls, replies,
      onEvent(callback) { listener = callback; },
      emit(event) { listener(event); },
      request(method, params) { calls.push({ method, params }); return Promise.resolve({ data: [] }); },
      reply(...reply) { replies.push(reply); return Promise.resolve(); },
      replyError(...reply) { replies.push(reply); return Promise.resolve(); },
      close() { this.emit({ method: 'transport/closed' }); },
    };
    transports.push(transport);
    return transport;
  } });

  async function call(action, { headers = {}, body = {}, method = 'POST', address = '127.0.0.1' } = {}) {
    const request = {
      method, body,
      socket: { localPort: 4317, remoteAddress: address },
      headers: {
        host: '127.0.0.1:4317', origin: 'http://127.0.0.1:4317',
        'sec-fetch-site': 'same-origin', 'x-cloudhand-action': 'web-codex', 'content-type': 'application/json',
        ...headers,
      },
    };
    const response = Object.assign(new EventEmitter(), {
      frames: [],
      writeHead(status) { this.status = status; },
      write(frame) { this.frames.push(frame); return true; },
      end() { this.ended = true; this.emit('close'); },
      events() {
        return this.frames.filter(frame => frame.startsWith('data: '))
          .map(frame => JSON.parse(frame.slice(6)));
      },
    });
    response.handled = await routes.handle(request, response, action);
    return response;
  }
  return { call, routes, transports };
}

test('owner routes require an exact local browser origin before creating a transport', async () => {
  const { call, routes, transports } = fixture();
  try {
    assert.equal((await call('/api/other')).handled, false);
    for (const options of [
      { address: '10.0.0.1' },
      { headers: { origin: undefined } },
      { headers: { origin: 'http://localhost:4317' } },
      { headers: { origin: 'https://judge.example.com' } },
      { headers: { origin: 'http://127.0.0.1:5173', 'sec-fetch-site': 'same-site' } },
      { headers: { 'x-forwarded-for': '127.0.0.1' } },
      { headers: { forwarded: 'for=127.0.0.1' } },
      { headers: { 'x-cloudhand-action': undefined } },
      { headers: { 'x-cloudhand-device': 'device-token' } },
    ]) {
      assert.equal((await call('/api/codex/thread/list', options)).status, 403);
    }
    assert.equal((await call('/api/codex/thread/list', { method: 'GET' })).status, 405);
    assert.equal((await call('/api/codex/account/read')).status, 404);
    assert.equal(transports.length, 0);
    assert.equal((await call('/api/codex/thread/list', { headers: { origin: 'http://localhost:5173' } })).status, 200);
    assert.equal(transports[0].calls[0].params.currentAccountOnly, true);
  } finally { routes.close(); }
});

test('only typed pending approvals can be answered and a disconnected ID cannot affect the next process', async () => {
  const { call, routes, transports } = fixture();
  try {
    const events = await call('/api/codex/events');
    assert.equal(events.status, 200);
    assert.equal(transports.length, 0);
    await call('/api/codex/thread/list');
    const approval = {
      method: 'item/commandExecution/requestApproval', id: 24,
      params: { threadId: 't', turnId: 'turn', command: 'echo test', availableDecisions: ['accept', 'decline'] },
    };
    transports[0].emit({ method: 'account/updated', params: { token: 'secret' } });
    transports[0].emit({ method: 'account/chatgptAuthTokens/refresh', id: 22, params: { token: 'secret' } });
    assert.deepEqual(events.events(), []);
    assert.equal(transports[0].replies[0][0], 22);
    transports[0].emit(approval);
    const [first] = events.events();
    assert.equal(first.method, approval.method);
    assert.equal(first.params.command, 'echo test');
    assert.notEqual(first.id, 24);
    assert.equal((await call('/api/codex/approval', { body: { id: first.id, decision: 'acceptForSession' } })).status, 400);
    assert.equal((await call('/api/codex/approval', { body: { id: first.id, decision: 'cancel' } })).status, 400);
    assert.equal((await call('/api/codex/approval', { body: { id: first.id, decision: 'decline' } })).status, 200);
    assert.deepEqual(transports[0].replies[1], [24, { decision: 'decline' }]);
    assert.equal((await call('/api/codex/approval', { body: { id: first.id, decision: 'decline' } })).status, 404);

    transports[0].close();
    assert.equal(events.ended, true);
    assert.equal(events.events().at(-1).method, 'cloudhand/disconnected');
    const nextEvents = await call('/api/codex/events');
    await call('/api/codex/thread/list');
    assert.equal(transports.length, 2);
    transports[1].emit(approval);
    const [second] = nextEvents.events();
    assert.notEqual(second.id, first.id);
    assert.equal((await call('/api/codex/approval', { body: { id: first.id, decision: 'accept' } })).status, 404);
    assert.equal(transports[1].replies.length, 0);
  } finally { routes.close(); }
});
