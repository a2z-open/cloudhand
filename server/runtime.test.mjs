import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { crc32, deflateSync } from 'node:zlib';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createRuntime } from './index.mjs';

const tool = { id: 'verify', label: 'Verify workspace', description: 'Run local checks' };

async function fixture(t, options = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'cloudhand-test-'));
  const runtimes = [];
  t.after(async () => {
    await Promise.all(runtimes.map(close => close()));
    await rm(dataDir, { recursive: true, force: true });
  });
  await writeFile(join(dataDir, 'index.html'), '<title>CloudHand</title>');

  async function open(overrides = {}) {
    const runtime = await createRuntime({
      dataDir,
      dist: dataDir,
      model: async ({ input }) => `Reply to ${input}`,
      modelConfigured: () => true,
      toolList: async () => [tool],
      executeTool: async () => 'Private local tool output',
      localCodex: { available: false },
      ...options,
      ...overrides,
    });
    let closed = false;
    async function close() {
      if (closed) return;
      closed = true;
      await runtime.close();
    }
    runtimes.push(close);
    const address = await runtime.listen(0);
    assert.equal(address.address, '127.0.0.1');
    const url = `http://127.0.0.1:${address.port}`;

    function request(path, { method = 'GET', headers = {}, body } = {}) {
      return new Promise((resolve, reject) => {
        const req = http.request(url + path, { method, headers }, response => {
          const chunks = [];
          response.on('data', chunk => chunks.push(chunk));
          response.on('error', reject);
          response.on('end', () => {
            const text = Buffer.concat(chunks).toString();
            resolve({
              status: response.statusCode,
              headers: response.headers,
              data: response.headers['content-type']?.includes('application/json') ? JSON.parse(text) : text,
            });
          });
        });
        req.on('error', reject);
        req.end(body);
      });
    }

    const submit = (clientRequestId, overrides = {}, headers = {}) => request('/api/runs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({
        clientRequestId,
        taskId: 'task-1',
        input: clientRequestId,
        agent: { name: 'Atlas', instructions: 'Organize the work.' },
        ...overrides,
      }),
    });
    const control = (id, action) => request(`/api/runs/${id}/control`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action }),
    });

    async function until(id, expected) {
      for (let attempt = 0; attempt < 100; attempt++) {
        const { data } = await request(`/api/runs/${id}`);
        if (data.status === expected) return data;
        await delay(10);
      }
      assert.fail(`Run ${id} did not reach ${expected}`);
    }
    return { request, submit, control, until, close, url };
  }
  return { dataDir, open };
}

test('only the local Mac workspace serves the native Codex API', async t => {
  const { open } = await fixture(t);
  const app = await open();
  const request = { method: 'POST', headers: {
    Origin: app.url,
    'Sec-Fetch-Site': 'same-origin',
    'X-CloudHand-Action': 'web-codex',
    'Content-Type': 'application/json',
  }, body: '{}' };

  const unsigned = await app.request('/api/codex/thread/list', { method: 'POST', body: '{}' });
  assert.equal(unsigned.status, process.platform === 'darwin' ? 403 : 404);
  const unknown = await app.request('/api/codex/unknown', request);
  assert.equal(unknown.status, 404);
  if (process.platform === 'darwin') assert.equal(unknown.data.error, 'This Codex operation is unavailable.');

  const guest = await open({ guestWorkspace: true });
  const guestReply = await guest.request('/api/codex/thread/list', {
    ...request, headers: { ...request.headers, Origin: guest.url },
  });
  assert.equal(guestReply.status, 404);
});

test('serves the app and only accepts local JSON submissions', async t => {
  const { open } = await fixture(t);
  const app = await open();
  assert.equal((await app.request('/')).data, '<title>CloudHand</title>');
  const metadata = await app.request('/api/runtime');
  assert.equal(metadata.data.provider, 'Akamai');
  assert.equal(metadata.data.configured, true);
  assert.deepEqual(metadata.data.tools, [tool]);

  assert.equal((await app.request('/api/runtime', { headers: { Host: 'example.com' } })).status, 403);
  for (const origin of ['null', 'https://example.com', 'http://127.0.0.1:7777']) {
    assert.equal((await app.submit('origin', {}, { Origin: origin })).status, 403);
  }
  assert.equal((await app.submit('text', {}, { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await app.submit('wrong-tool', { tool: 'shell' })).status, 400);
  assert.equal((await app.submit('too-large', { input: 'x'.repeat(70_000) })).status, 413);
  const accepted = await app.submit('proxy', {}, { Origin: 'http://localhost:5173' });
  assert.equal(accepted.status, 202);
  assert.equal(accepted.data.status, 'queued');
  assert.equal(accepted.headers['access-control-allow-origin'], undefined);
});

test('serializes task runs and keeps local tools and other tasks out of model history', async t => {
  let release;
  const firstModel = new Promise(resolve => { release = resolve; });
  const calls = [];
  const { open } = await fixture(t, {
    model: async args => {
      calls.push(args);
      if (args.input === 'first') await firstModel;
      return `Reply to ${args.input}`;
    },
  });
  const app = await open();
  try {
    const first = (await app.submit('first')).data;
    const local = (await app.submit('local', { tool: 'verify', input: '' })).data;
    const final = (await app.submit('final')).data;
    const unrelated = (await app.submit('unrelated', { taskId: 'task-2' })).data;

    await app.until(unrelated.id, 'complete');
    await app.until(first.id, 'working');
    assert.equal((await app.request(`/api/runs/${local.id}`)).data.status, 'queued');
    assert.equal((await app.request(`/api/runs/${final.id}`)).data.status, 'queued');
    const retry = await app.submit('first');
    assert.equal(retry.status, 200);
    assert.equal(retry.data.id, first.id);
    assert.equal((await app.submit('first', { input: 'different' })).status, 409);

    release();
    const completed = await app.until(final.id, 'complete');
    assert.equal(completed.output, 'Reply to final');
    assert.equal((await app.until(local.id, 'complete')).output, 'Private local tool output');
    assert.deepEqual(calls.map(({ input, history }) => ({ input, history })), [
      { input: 'first', history: [] },
      { input: 'unrelated', history: [] },
      { input: 'final', history: [
        { role: 'user', content: 'first' },
        { role: 'assistant', content: 'Reply to first' },
      ] },
    ]);
    assert.equal((await app.request('/api/runs')).data.runs.length, 4);
  } finally {
    release();
  }
});

test('recovers queued runs, marks interrupted work as failed, and retains request IDs', async t => {
  const { dataDir, open } = await fixture(t);
  const interruptedId = '00000000-0000-4000-8000-000000000001';
  const first = await open();
  const completed = (await first.submit('finished')).data;
  await first.until(completed.id, 'complete');
  await first.close();

  const db = new DatabaseSync(join(dataDir, 'runtime.sqlite'));
  try {
    const addRun = db.prepare(`
      INSERT INTO runs (id, task_id, client_request_id, agent_name, agent_instructions, input, status, created_at)
      VALUES (?, 'task-1', ?, 'Atlas', 'Organize the work.', ?, ?, ?)
    `);
    addRun.run(interruptedId, 'interrupted', 'interrupted', 'working', new Date().toISOString());
    addRun.run('waiting', 'waiting', 'waiting', 'queued', new Date().toISOString());
  } finally {
    db.close();
  }

  const restarted = await open();
  const interrupted = await restarted.until(interruptedId, 'error');
  assert.match(interrupted.output, /stopped/);
  assert.equal(interrupted.interrupted, true);
  assert.equal((await restarted.until('waiting', 'complete')).output, 'Reply to waiting');
  const retry = await restarted.submit('finished');
  assert.equal(retry.status, 200);
  assert.equal(retry.data.id, completed.id);
  assert.equal((await restarted.control(interruptedId, 'resume')).status, 200);
  const resumed = await restarted.until(interruptedId, 'complete');
  assert.equal(resumed.output, 'Reply to interrupted');
  assert.equal(resumed.interrupted, undefined);
});

test('persists paused runs and blocks later turns until they are resumed or cancelled', async t => {
  const { open } = await fixture(t);
  const calls = [];
  const attempts = [];
  const app = await open({ model: ({ input, signal }) => {
    calls.push(input);
    return input === 'hold' ? new Promise(resolve => attempts.push({ signal, resolve })) : 'Next answer';
  } });
  try {
    const first = (await app.submit('hold')).data;
    const followUp = (await app.submit('later')).data;
    await app.until(first.id, 'working');
    assert.equal((await app.control(first.id, 'pause')).data.status, 'paused');
    assert.equal(attempts[0].signal.aborted, true);
    assert.equal((await app.control(first.id, 'pause')).data.status, 'paused');
    assert.equal((await app.until(followUp.id, 'queued')).output, '');
    assert.equal((await app.request('/api/runs')).data.runs.find(run => run.id === first.id).status, 'paused');
    assert.deepEqual(calls, ['hold']);

    assert.equal((await app.control(first.id, 'resume')).data.status, 'queued');
    await app.until(first.id, 'working');
    assert.equal(attempts.length, 2);
    attempts[0].resolve('Late old model result');
    assert.equal((await app.until(first.id, 'working')).output, '');
    assert.equal((await app.control(first.id, 'cancel')).data.status, 'cancelled');
    assert.equal(attempts[1].signal.aborted, true);
    attempts[1].resolve('Late cancelled model result');
    assert.equal((await app.control(first.id, 'cancel')).data.status, 'cancelled');
    assert.equal((await app.control(first.id, 'resume')).status, 409);
    assert.equal((await app.until(followUp.id, 'complete')).output, 'Next answer');
    assert.equal((await app.until(first.id, 'cancelled')).output, '');

    const action = (await app.submit('tool', { input: tool.label, tool: tool.id })).data;
    assert.equal((await app.control(action.id, 'cancel')).status, 422);
    assert.equal((await app.until(action.id, 'complete')).output, 'Private local tool output');
  } finally {
    for (const { resolve } of attempts) resolve('Released test model');
  }
});

test('keeps paused runs paused after a runtime restart', async t => {
  const { open } = await fixture(t);
  const app = await open({ model: ({ signal }) => new Promise(resolve => {
    signal.addEventListener('abort', () => resolve('Late reply'), { once: true });
  }) });
  const run = (await app.submit('pause me')).data;
  await app.until(run.id, 'working');
  assert.equal((await app.control(run.id, 'pause')).data.status, 'paused');
  await app.close();

  const restarted = await open();
  assert.equal((await restarted.until(run.id, 'paused')).output, '');
  assert.equal((await restarted.submit('pause me')).data.id, run.id);
  await restarted.control(run.id, 'resume');
  assert.equal((await restarted.until(run.id, 'complete')).output, 'Reply to pause me');
});

test('keeps the local tools available without Akamai credentials', async t => {
  const { open } = await fixture(t, { modelConfigured: () => false });
  const app = await open();
  assert.equal((await app.request('/api/runtime')).data.configured, false);
  assert.equal((await app.submit('model')).status, 503);
  const local = await app.submit('local', { tool: 'verify', input: '' });
  assert.equal(local.status, 202);
  await app.until(local.data.id, 'complete');
});

test('publishes only supported browser terminal URLs', async t => {
  const previous = process.env.CLOUDHAND_TERMINAL_URL;
  t.after(() => {
    if (previous === undefined) delete process.env.CLOUDHAND_TERMINAL_URL;
    else process.env.CLOUDHAND_TERMINAL_URL = previous;
  });
  const { open } = await fixture(t);
  for (const [configured, expected] of [
    ['/terminal/', '/terminal/'],
    ['https://workspace.example/terminal/', 'https://workspace.example/terminal/'],
    ['//workspace.example/terminal/', undefined],
    ['javascript:alert(1)', undefined],
    ['https://user:secret@workspace.example/terminal/', undefined],
  ]) {
    process.env.CLOUDHAND_TERMINAL_URL = configured;
    const app = await open();
    const { data } = await app.request('/api/runtime');
    assert.equal(data.terminalUrl, expected);
    assert.equal(data.hostRole, process.platform === 'darwin' ? 'mac' : 'linux');
    await app.close();
  }
});

test('publishes a loopback peer or a trusted HTTPS peer on the Mac', async t => {
  const previous = process.env.CLOUDHAND_PEER_URL;
  t.after(() => {
    if (previous === undefined) delete process.env.CLOUDHAND_PEER_URL;
    else process.env.CLOUDHAND_PEER_URL = previous;
  });
  const { open } = await fixture(t);
  for (const [configured, expected] of [
    ['http://127.0.0.1:4327', 'http://127.0.0.1:4327/'],
    ['http://localhost:4317', 'http://localhost:4317/'],
    ['https://workspace.example/', process.platform === 'darwin' ? 'https://workspace.example/' : undefined],
    ['http://workspace.example/', undefined],
  ]) {
    process.env.CLOUDHAND_PEER_URL = configured;
    const app = await open();
    const { data } = await app.request('/api/runtime');
    assert.equal(data.peerUrl, expected);
    const label = process.platform === 'darwin' ? 'Open Akamai computer' : 'Open Mac workspace';
    assert.equal(data.peerLabel, expected ? label : undefined);
    await app.close();
  }
});

test('publishes the configured virtual desktop as an explicit HTTP(S) URL', async t => {
  const previous = process.env.CLOUDHAND_DESKTOP_URL;
  t.after(() => {
    if (previous === undefined) delete process.env.CLOUDHAND_DESKTOP_URL;
    else process.env.CLOUDHAND_DESKTOP_URL = previous;
  });
  const { open } = await fixture(t);
  for (const [configured, expected] of [
    ['https://desktop.example/desktop/', 'https://desktop.example/desktop/'],
    ['/desktop/', undefined],
    ['https://name:secret@desktop.example/', undefined],
  ]) {
    process.env.CLOUDHAND_DESKTOP_URL = configured;
    const app = await open();
    assert.equal((await app.request('/api/runtime')).data.desktopUrl, expected);
    await app.close();
  }
});

test('searches only previous model prompts and caches the latest source per task', async t => {
  const batches = [];
  const { open } = await fixture(t, {
    async embed(input) {
      batches.push(input);
      return input.map(text => text.includes('map') ? [0, 2] : [3, 0]);
    },
  });
  const app = await open();
  const search = query => app.request('/api/search-runs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query }),
  });

  assert.deepEqual((await search('map')).data, { matches: [], searched: 0 });
  assert.equal(batches.length, 0);
  assert.equal((await search('x'.repeat(401))).status, 400);
  const older = (await app.submit('old', { input: 'Old model prompt' })).data;
  const latest = (await app.submit('new', { input: 'Review src/example.ts before release.' })).data;
  const toolRun = (await app.submit('tool', { tool: 'verify', input: 'Local filename secret.ts', taskId: 'local' })).data;
  const other = (await app.submit('other', { input: 'Draw a map of the deployment.', taskId: 'other' })).data;
  await Promise.all([older, latest, toolRun, other].map(run => app.until(run.id, 'complete')));

  const result = await search('Where did I mention the map and example.ts?');
  assert.equal(result.status, 200);
  assert.equal(result.data.searched, 2);
  assert.deepEqual(result.data.matches, [
    { id: latest.id, taskId: latest.taskId, input: latest.input, score: 0 },
    { id: other.id, taskId: other.taskId, input: other.input, score: 1 },
  ]);
  assert.deepEqual(batches[0].slice(1), [other.input, latest.input]);
  assert.doesNotMatch(JSON.stringify(batches), /secret\.ts|Private local tool output|Old model prompt|Reply to/);

  await app.close();
  const reopened = await open();
  const result2 = await reopened.request('/api/search-runs', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query: 'map' }),
  });
  assert.equal(result2.data.matches[0].id, other.id);
  assert.equal(batches[1].length, 1);
});

test('search bounds concurrent requests and surfaces embedding throttling', async t => {
  let started;
  let release;
  const ready = new Promise(resolve => { started = resolve; });
  const pending = new Promise((_, reject) => { release = reject; });
  const { EmbeddingError } = await import('./embeddings.mjs');
  const { open } = await fixture(t, {
    async embed() {
      started();
      return pending;
    },
  });
  const app = await open();
  const run = (await app.submit('previous')).data;
  await app.until(run.id, 'complete');
  const search = () => app.request('/api/search-runs', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query: 'previous' }),
  });

  const first = search();
  try {
    await ready;
    const concurrent = await search();
    assert.equal(concurrent.status, 429);
    assert.match(concurrent.data.error, /Another/);
  } finally {
    release(new EmbeddingError(429, 'Akamai is rate limiting conversation search. Try again shortly.'));
  }
  assert.equal((await first).status, 429);
});

test('private chat accepts bounded browser history without creating searchable or queued runs', async t => {
  const calls = [];
  const { open } = await fixture(t, {
    privateAvailable: async () => true,
    async chatPrivately(body) {
      calls.push(body);
      return { output: 'On-device answer.', transcriptTokens: 71 };
    },
    model: () => assert.fail('Private chat called Akamai chat.'),
    embed: () => assert.fail('Private chat called Akamai search.'),
  });
  const app = await open();
  assert.equal((await app.request('/api/runtime')).data.privateModel, true);
  const base = {
    input: 'Private message',
    agent: { name: 'Atlas', instructions: 'Give a short answer.', tool: 'ignored' },
    history: [{ role: 'user', content: 'Earlier local message', tool: 'ignored' }],
  };
  function post(body, path = '/api/private-chat') {
    return app.request(path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
  }
  for (const overrides of [
    { input: '🚀'.repeat(2001) },
    { input: ' ' },
    { history: [{ role: 'system', content: 'Invalid role' }] },
    { history: [{ role: 'assistant', content: 'x'.repeat(2001) }] },
    { history: Array.from({ length: 7 }, () => ({ role: 'user', content: 'Extra turn' })) },
    { agent: { name: 'Atlas', instructions: 'x'.repeat(4001) } },
  ]) {
    assert.equal((await post({ ...base, ...overrides })).status, 400);
  }
  assert.equal(calls.length, 0);

  const reply = await post(base);
  assert.equal(reply.status, 200);
  assert.equal(reply.headers['cache-control'], 'no-store');
  assert.deepEqual(reply.data, { output: 'On-device answer.', transcriptTokens: 71 });
  assert.deepEqual(calls, [{
    selectedSkill: null, input: base.input,
    agent: { name: 'Atlas', instructions: 'Give a short answer.' },
    history: [{ role: 'user', content: 'Earlier local message' }],
  }]);
  assert.deepEqual((await app.request('/api/runs')).data, { runs: [] });
  assert.deepEqual((await post({ query: 'private' }, '/api/search-runs')).data, { matches: [], searched: 0 });
});

test('private chat rejects unavailable hosts without cloud fallback', async t => {
  const { open } = await fixture(t, {
    privateAvailable: async () => false,
    chatPrivately: () => assert.fail('Called unavailable on-device model.'),
    model: () => assert.fail('Private chat fell back to Akamai.'),
  });
  const app = await open();
  const { data } = await app.request('/api/runtime');
  assert.equal(data.privateModel, false);
  assert.equal(data.configured, true);
  const reply = await app.request('/api/private-chat', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ input: 'Keep this private', agent: { name: 'Atlas', instructions: '' } }),
  });
  assert.equal(reply.status, 503);
  assert.match(reply.data.error, /On-device AI is unavailable/);
});

test('opens one TextEdit draft at a time and keeps draft text out of runs and search', async t => {
  const calls = [];
  let started;
  let release;
  const ready = new Promise(resolve => { started = resolve; });
  const completion = new Promise(resolve => { release = resolve; });
  const { open } = await fixture(t, {
    draftAvailable: async () => true,
    async openDraft(text) {
      calls.push(text);
      started();
      await completion;
    },
    model: () => assert.fail('TextEdit draft called Akamai chat.'),
    embed: () => assert.fail('TextEdit draft called Akamai search.'),
  });
  const app = await open();
  assert.equal((await app.request('/api/runtime')).data.macDraft, true);
  function post(text, headers = {}) {
    return app.request('/api/mac-draft', {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ text }),
    });
  }

  assert.equal((await app.request('/api/mac-draft')).status, 404);
  assert.equal((await post('cross origin', { Origin: 'https://example.com' })).status, 403);
  assert.equal((await post('invalid host', { Host: 'example.com' })).status, 403);
  assert.equal((await post('plain text', { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await post(' ')).status, 400);
  assert.equal((await post('🚀'.repeat(4001))).status, 400);
  assert.equal(calls.length, 0);

  const draft = 'A private draft.\nKeep the second line.';
  const first = post(draft, { Origin: app.url });
  try {
    await ready;
    assert.equal((await post('Concurrent draft')).status, 429);
  } finally {
    release();
  }
  assert.deepEqual((await first).data, { opened: true });
  assert.deepEqual(calls, [draft]);
  assert.deepEqual((await app.request('/api/runs')).data, { runs: [] });
  const search = await app.request('/api/search-runs', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query: 'private draft' }),
  });
  assert.deepEqual(search.data, { matches: [], searched: 0 });
});

test('reports TextEdit unavailable on unsupported hosts and validates the preview link', async t => {
  const previous = process.env.CLOUDHAND_PREVIEW_URL;
  t.after(() => {
    if (previous === undefined) delete process.env.CLOUDHAND_PREVIEW_URL;
    else process.env.CLOUDHAND_PREVIEW_URL = previous;
  });
  const { open } = await fixture(t, {
    draftAvailable: async () => false,
    openDraft: () => assert.fail('Called unavailable TextEdit.'),
  });
  for (const [configured, expected] of [
    ['https://cloud.example/preview/', 'https://cloud.example/preview/'],
    ['./preview/', undefined],
    ['https://name:secret@cloud.example/', undefined],
  ]) {
    process.env.CLOUDHAND_PREVIEW_URL = configured;
    const app = await open();
    const { data } = await app.request('/api/runtime');
    assert.equal(data.previewUrl, expected);
    assert.equal(data.macDraft, false);
    const draft = await app.request('/api/mac-draft', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'Private draft' }),
    });
    assert.equal(draft.status, 503);
    await app.close();
  }
});


test('publishes only an approved model page on a separate preview origin, including simultaneous retries', async t => {
  const previous = process.env.CLOUDHAND_PREVIEW_URL;
  process.env.CLOUDHAND_PREVIEW_URL = 'https://preview.example.test/';
  t.after(() => {
    if (previous === undefined) delete process.env.CLOUDHAND_PREVIEW_URL;
    else process.env.CLOUDHAND_PREVIEW_URL = previous;
  });
  const html = '<!doctype html><html><body>A published site</body></html>';
  const { dataDir, open } = await fixture(t, {
    model: async ({ input }) => input === 'site' ? ['Here is the site.', '```html', html, '```'].join('\n') : 'Ordinary chat.',
    executeTool: async () => html,
  });
  const pagesDir = join(dataDir, 'pages');
  await mkdir(pagesDir);
  const app = await open({ pagesDir });
  assert.equal((await app.request('/api/runtime')).data.publishPages, true);
  const publish = (id, overrides) => app.request('/api/runs/' + id + '/publish', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', ...overrides,
  });
  for (const overrides of [{input:'just chat'}, {tool:'verify'}]) {
    const { data } = await app.submit('skip-' + (overrides.tool ?? 'chat'), overrides);
    await app.until(data.id, 'complete');
    assert.equal((await publish(data.id)).status, 422);
  }
  const { data } = await app.submit('site');
  await app.until(data.id, 'complete');
  assert.deepEqual(await readdir(pagesDir), []);
  assert.equal((await publish(data.id, {body:'{"html":"other"}'})).status, 400);
  const snapshot = await app.request('/api/runs');
  const conditional = { headers: { 'If-None-Match': snapshot.headers.etag } };
  const unchanged = await app.request('/api/runs', conditional);
  assert.equal(unchanged.status, 304);
  assert.equal(unchanged.data, '');
  const retry = await Promise.all([publish(data.id), publish(data.id)]);
  const updated = await app.request('/api/runs', conditional);
  assert.equal(updated.status, 200);
  assert.notEqual(updated.headers.etag, snapshot.headers.etag);
  assert.equal(updated.data.runs.find(run => run.id === data.id).publishedUrl, retry[0].data.url);
  for (const request of retry) {
    assert.equal(request.status, 200);
    assert.equal(request.data.url, 'https://preview.example.test/pages/' + data.id + '/');
  }
  assert.deepEqual(await readdir(join(pagesDir, data.id)), ['index.html']);
  assert.equal(await readFile(join(pagesDir, data.id, 'index.html'), 'utf8'), html);
  const restored = await open({ pagesDir });
  const runs = (await restored.request('/api/runs')).data.runs;
  assert.equal(runs.find(run => run.id === data.id).publishedUrl, retry[0].data.url);
});

test('persists provider usage, model choices, and unknown legacy chat usage across restarts', async t => {
  const calls = [];
  const usage = { input: 12, output: 7, total: 19 };
  const { dataDir, open } = await fixture(t, {
    model: async ({ modelId, effort, input }) => {
      calls.push([modelId, effort]);
      return { output: input === 'empty' ? '' : 'answer', usage };
    },
  });
  const old = new DatabaseSync(join(dataDir, 'runtime.sqlite'));
  old.exec(`CREATE TABLE runs (
    seq INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, task_id TEXT NOT NULL, client_request_id TEXT UNIQUE NOT NULL,
    agent_name TEXT NOT NULL, agent_instructions TEXT NOT NULL, input TEXT NOT NULL, tool TEXT,
    status TEXT NOT NULL, output TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL);
    INSERT INTO runs VALUES (1, 'legacy', 'task-1', 'legacy', 'Atlas', '', 'old', NULL, 'complete', 'done', '2025');
  `);
  old.close();
  const app = await open();
  const choices = { modelId: 'gemma-4-26b-a4b-it', effort: 'on' };
  const info = (await app.request('/api/runtime')).data;
  assert.ok(info.models.some(m => m.id === choices.modelId && m.efforts.includes('on')));
  assert.equal((await app.submit('bad', { effort: 'imaginary' })).status, 400);
  assert.equal((await app.submit('bad2', { modelId: 'unknown' })).status, 400);
  const added = (await app.submit('answer', choices)).data;
  const done = await app.until(added.id, 'complete');
  assert.equal(done.modelId, choices.modelId);
  assert.equal(done.effort, 'on');
  assert.deepEqual(done.usage, usage);
  assert.equal((await app.submit('answer', choices)).status, 200);
  assert.equal((await app.submit('answer', { ...choices, effort: 'off' })).status, 409);
  const toolJob = (await app.submit('tool', { tool: 'verify' })).data;
  await app.until(toolJob.id, 'complete');
  const empty = (await app.submit('empty', { taskId: 'task-2' })).data;
  assert.deepEqual((await app.until(empty.id, 'error')).usage, usage);
  assert.deepEqual(calls, [[choices.modelId, 'on'], [info.defaultModel, 'off']]);
  await app.close();
  const restarted = await open();
  const summary = (await restarted.request('/api/tokens?taskId=task-1')).data;
  assert.deepEqual(summary.session, { ...usage, reported: 1, unreported: 1 });
  assert.deepEqual(summary.overall, { input: 24, output: 14, total: 38, reported: 2, unreported: 1 });
  assert.equal((await restarted.request('/api/runs/legacy')).data.usage, null);
});

test('computer previews require exact confirmation and survive runtime reload without a second execution', async t => {
  const notes = [];
  const { open } = await fixture(t, {
    draftAvailable: () => true, openDraft: async text => { notes.push(text); },
    computerOptions: { hostRole: 'mac' }, privateAvailable: () => false,
  });
  let app = await open();
  const post = (path, body) => app.request('/api/computer/' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const input = 'Create a TextEdit document: Private line one\nline two';
  assert.equal((await app.submit('personal', { input })).status, 422);
  const preview = await post('plan', { input });
  assert.equal(preview.status, 200);
  assert.deepEqual(notes, []);
  assert.equal((await post('confirm', { ...preview.data, action: { kind: 'draft', text: 'replacement' } })).status, 409);
  await app.close();
  app = await open();
  assert.equal((await app.request('/api/computer/actions/' + preview.data.id)).data.status, 'pending');
  assert.equal((await post('confirm', preview.data)).data.status, 'complete');
  assert.equal((await post('confirm', preview.data)).data.status, 'complete');
  assert.deepEqual(notes, ['Private line one\nline two']);
  assert.equal((await app.request('/api/runs')).data.runs.length, 0);
});

test('restricts hosted chat choices to currently listed verified models and coalesces concurrent discovery', async t => {
  let discovers = 0;
  const { open } = await fixture(t, {
    discoverModels: async () => {
      discovers++;
      await delay(20);
      return ['gemma-4-26b-a4b-it', 'qwen3-embedding-8b', 'new-model'];
    },
  });
  const app = await open();
  assert.equal(discovers, 0);
  const [info, first, retry] = await Promise.all([
    app.request('/api/runtime'), app.submit('same'), app.submit('same'),
  ]);
  assert.equal(discovers, 1);
  assert.deepEqual(info.data.models.map(m => m.id), ['gemma-4-26b-a4b-it']);
  assert.equal(info.data.defaultModel, 'gemma-4-26b-a4b-it');
  assert.equal(first.data.id, retry.data.id);
  assert.deepEqual([first.status, retry.status].sort(), [200, 202]);
  assert.equal(first.data.modelId, info.data.defaultModel);
  assert.equal((await app.submit('missing-model', { modelId: 'qwen3-8-27b' })).status, 400);
  assert.equal(discovers, 1);
});

test('loads only the selected skill, keeps its guide out of history, and replays the same selection once', async t => {
  const { open } = await fixture(t);
  const seen = [];
  const id = 'skill:writing';
  const sample = 'Start with the requested decision.';
  const app = await open({
    skillInstructions: async selected => selected === id ? sample : null,
    extensionCatalog: async () => ({ plugins: [], skills: [{ id, name: 'writing', available: true, enabled: true }] }),
    model: async ({ agent }) => { seen.push(agent.instructions); return 'The decision is ready.'; },
  });
  assert.equal((await app.request('/api/extensions')).data.skills[0].id, id);
  const result = await app.submit('with-skill', { skillId: id });
  assert.equal(result.status, 202);
  const run = await app.until(result.data.id, 'complete');
  assert.equal(run.skillId, id);
  assert.ok(seen[0].endsWith(sample));
  assert.ok(!JSON.stringify(run).includes(sample));
  assert.equal((await app.submit('with-skill', { skillId: id })).status, 200);
  assert.equal((await app.submit('with-skill')).status, 409);
  assert.equal((await app.submit('missing-skill', { skillId: 'skill:missing' })).status, 422);
  assert.equal(seen.length, 1);
});

test('cloud text attachments stay with their run across a restart and replay', async t => {
  const calls = [];
  const { open } = await fixture(t, { model: async args => { calls.push(args); return 'Saved.'; } });
  const first = await open();
  const files = [{ name: 'handoff.md', text: 'The measurement is 46 cm.' }];
  const accepted = await first.submit('attach', { input: 'Read the attachment.', attachments: files });
  assert.equal(accepted.status, 202);
  assert.deepEqual(accepted.data.attachments, [{ name: 'handoff.md' }]);
  await first.until(accepted.data.id, 'complete');
  assert.ok(calls[0].input.includes(files[0].text));
  await first.close();
  const app = await open();
  const replay = await app.submit('attach', { input: 'Read the attachment.', attachments: files });
  assert.equal(replay.status, 200);
  assert.equal(replay.data.id, accepted.data.id);
  const list = await app.request('/api/runs');
  assert.ok(!JSON.stringify(list.data).includes(files[0].text));
  assert.equal((await app.submit('attach', { input: 'Read the attachment.', attachments: [] })).status, 409);
  const next = await app.submit('follow up');
  await app.until(next.data.id, 'complete');
  assert.equal(calls[1].history[0].content, calls[0].input);
  for (const attachments of [null, [null], Array(5).fill(files[0]), [{ name: 'bad\nname', text: 'x' }], [{ name: 'x', text: '  ' }]]) {
    assert.equal((await app.submit('invalid', { attachments })).status, 400);
  }
  assert.equal((await app.submit('invalid', { attachments: [{ name: 'x', text: 'é'.repeat(4000) }] })).status, 413);
  assert.equal((await app.submit('invalid', { tool: 'verify', attachments: files })).status, 400);
});

test('screenshot runs send the image once and retain only its receipt', async t => {
  const calls = [];
  const { dataDir, open } = await fixture(t, { model: async args => {
    calls.push(args);
    return 'A gray image.\n[[tool:verify]]';
  } });
  const app = await open();

  function png(width, height) {
    const chunk = (type, data) => {
      const buffer = Buffer.alloc(12 + data.length);
      buffer.writeUInt32BE(data.length);
      buffer.write(type, 4);
      data.copy(buffer, 8);
      buffer.writeUInt32BE(crc32(buffer.subarray(4, -4)), buffer.length - 4);
      return buffer;
    };
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width);
    header.writeUInt32BE(height, 4);
    header[8] = 8;
    const pixels = Buffer.alloc((width + 1) * height, 127);
    for (let y = 0; y < height; y++) pixels[y * (width + 1)] = 0;
    return Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk('IHDR', header),
      chunk('IDAT', deflateSync(pixels, { level: 0 })),
      chunk('IEND', Buffer.alloc(0)),
    ]).toString('base64');
  }

  const image = { name: 'Screenshot.png', mediaType: 'image/png', base64: png(320, 240) };
  assert.ok(image.base64.length > 64 * 1024);
  const accepted = await app.submit('screenshot', { input: '', image });
  assert.equal(accepted.status, 202);
  assert.deepEqual(accepted.data.attachments, [{ name: image.name, kind: 'image' }]);
  assert.equal((await app.until(accepted.data.id, 'complete')).output, 'A gray image.');
  assert.equal(calls[0].input, 'Describe the attached screenshot.');
  assert.deepEqual(calls[0].tools, []);
  assert.deepEqual(calls[0].image, { mediaType: image.mediaType, base64: image.base64 });
  const db = new DatabaseSync(join(dataDir, 'runtime.sqlite'));
  assert.equal(db.prepare('SELECT count(*) AS count FROM run_screenshots').get().count, 0);
  db.close();
  await app.close();
  const reopened = await open();
  assert.equal((await reopened.submit('screenshot', { input: '', image })).status, 200);
  assert.equal((await reopened.submit('screenshot', { input: '', image: { ...image, base64: png(16, 16) } })).status, 409);
  const next = await reopened.submit('follow up');
  await reopened.until(next.data.id, 'complete');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].image, undefined);
  assert.ok(!JSON.stringify(calls[1].history).includes(image.base64));
  const listed = await reopened.request('/api/runs');
  assert.ok(!JSON.stringify(listed.data).includes(image.base64));
  assert.equal((await reopened.submit('type', { image: { ...image, mediaType: 'image/jpeg' } })).status, 400);
  assert.equal((await reopened.submit('corrupt', { image: { ...image, base64: 'ZHVtbXk=' } })).status, 400);
  assert.equal((await reopened.submit('big', { image: { ...image, base64: png(1921, 1) } })).status, 413);
  assert.equal((await reopened.submit('big-binary', { image: { ...image, base64: Buffer.alloc(1024 * 1024 + 1).toString('base64') } })).status, 413);
  assert.equal((await reopened.submit('tool', { tool: 'verify', image })).status, 400);
});

test('local Codex is a Mac-only model that requires the local action proof', async t => {
  const { open } = await fixture(t, {
    modelConfigured: () => false,
    localCodex: {
      available: true,
      skillPath: async id => id === 'skill:format' ? { name: 'format', path: '/installed/format/SKILL.md' } : null,
      run: async ({ input, skill }) => `${skill?.path}: ${input}`,
    },
  });
  const app = await open();
  const selection = { modelId: 'codex-local', skillId: 'skill:format' };
  const proof = { Origin: app.url, 'Sec-Fetch-Site': 'same-origin', 'X-CloudHand-Action': 'run-local-codex' };
  const runtime = (await app.request('/api/runtime')).data;
  assert.equal(runtime.configured, false);
  assert.equal(runtime.codexLocal, process.platform === 'darwin');
  assert.equal(runtime.models.some(model => model.id === 'codex-local'), process.platform === 'darwin');
  assert.equal((await app.submit('without-proof', selection)).status, 403);
  assert.equal((await app.submit('through-proxy', selection, { ...proof, 'X-Forwarded-Proto': 'https' })).status, 403);
  if (process.platform !== 'darwin') {
    assert.equal((await app.submit('linux-proof', selection, proof)).status, 403);
    return;
  }
  assert.equal((await app.submit('cloud-unconfigured')).status, 503);
  assert.equal((await app.submit('invalid-skill', { ...selection, skillId: 'skill:disabled' }, proof)).status, 422);
  for (const input of ['Create a note in Apple Notes called Local Mode', 'Open Notes on my Mac', 'Create a TextEdit draft: Hello']) {
    const preview = await app.submit('native-action', { ...selection, input }, proof);
    assert.equal(preview.status, 422);
    assert.match(preview.data.error, /Preview this computer action/);
  }
  const result = await app.submit('codex', { ...selection, attachments: [{ name: '../text.txt', text: 'File content' }] }, proof);
  assert.equal(result.status, 202);
  assert.equal(result.data.effort, 'off');
  assert.match((await app.until(result.data.id, 'complete')).output, /^\/installed\/format\/SKILL\.md: codex[\s\S]*File content/);
  assert.equal((await app.submit('codex', selection)).status, 403);
  assert.equal((await app.submit('codex', { ...selection, modelId: undefined })).status, 403);
  assert.equal((await app.request('/')).headers['x-frame-options'], 'DENY');
  const proxy = { 'X-Forwarded-Host': 'remote.example' };
  assert.equal((await app.request('/api/runtime', { headers: proxy })).data.codexLocal, false);
  assert.deepEqual((await app.request('/api/runs', { headers: proxy })).data.runs, []);
  assert.equal((await app.request('/api/runs/' + result.data.id, { headers: proxy })).status, 404);
  const judge = await open({ guestWorkspace: true });
  assert.equal((await judge.request('/api/runtime')).data.codexLocal, false);
  assert.equal((await judge.request('/api/runtime')).data.hostRole, 'linux');
  assert.equal((await judge.submit('judge', selection, { ...proof, Origin: judge.url })).status, 403);
});

test('local Codex cancels a running attempt without permitting it to be replayed', { skip: process.platform !== 'darwin' }, async t => {
  let observed;
  const { open } = await fixture(t, {
    localCodex: { available: true, run: ({ signal }) => new Promise((resolve, reject) => {
      observed = signal;
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }) },
  });
  const app = await open();
  const proof = { Origin: app.url, 'Sec-Fetch-Site': 'same-origin', 'X-CloudHand-Action': 'run-local-codex' };
  const { data } = await app.submit('cancel-local', { modelId: 'codex-local' }, proof);
  await app.until(data.id, 'working');
  const control = action => app.request(`/api/runs/${data.id}/control`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...proof }, body: JSON.stringify({ action }),
  });
  assert.equal((await control('pause')).status, 409);
  assert.equal((await app.control(data.id, 'cancel')).status, 403);
  assert.equal((await control('cancel')).data.status, 'cancelled');
  assert.equal(observed.aborted, true);
  assert.equal((await control('resume')).status, 409);
});

test('local Codex history remains out of Akamai context, search and delivery', { skip: process.platform !== 'darwin' }, async t => {
  let sentHistory;
  let embedded;
  const { open } = await fixture(t, {
    handoffsEnabled: true,
    model: async ({ history }) => { sentHistory = history; return 'cloud reply'; },
    embed: async prompts => { embedded = prompts; return prompts.map(() => [1, 0]); },
    localCodex: { available: true, run: async () => 'local reply' },
  });
  const app = await open();
  const proof = { Origin: app.url, 'Sec-Fetch-Site': 'same-origin', 'X-CloudHand-Action': 'run-local-codex' };
  const local = await app.submit('private-local-prompt', { modelId: 'codex-local' }, proof);
  assert.equal(local.status, 202);
  await app.until(local.data.id, 'complete');
  const delivery = await app.request('/api/handoff/deliver', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ runId: local.data.id, deviceId: '123e4567-e89b-12d3-a456-426614174000', filename: 'local.txt', openEditor: false }),
  });
  assert.equal(delivery.status, 422);
  const cloud = await app.submit('cloud-prompt');
  await app.until(cloud.data.id, 'complete');
  assert.deepEqual(sentHistory, []);
  const search = await app.request('/api/search-runs', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query: 'search' }),
  });
  assert.equal(search.status, 200);
  assert.ok(embedded.some(item => item.includes('cloud-prompt')));
  assert.ok(embedded.every(item => !item.includes('private-local-prompt')));
});

test('starting a runtime never replays an interrupted Codex write', { skip: process.platform !== 'darwin' }, async t => {
  const { dataDir, open } = await fixture(t, {
    localCodex: { available: true, run: async () => 'unexpected replay' },
  });
  const initial = await open();
  await initial.close();
  const db = new DatabaseSync(join(dataDir, 'runtime.sqlite'));
  const ids = ['80000000-0000-4000-8000-000000000001', '80000000-0000-4000-8000-000000000002'];
  try {
    const insert = db.prepare(`INSERT INTO runs
      (id, task_id, client_request_id, agent_name, agent_instructions, model_id, effort, input, status, created_at)
      VALUES (?, 'task-1', ?, 'Atlas', 'Organize the work.', 'codex-local', 'off', ?, ?, ?)`);
    insert.run(ids[0], 'partial local write', 'partial local write', 'working', new Date().toISOString());
    insert.run(ids[1], 'queued local write', 'queued local write', 'queued', new Date().toISOString());
  } finally {
    db.close();
  }

  const app = await open();
  const proof = { Origin: app.url, 'Sec-Fetch-Site': 'same-origin', 'X-CloudHand-Action': 'run-local-codex' };
  for (const id of ids) {
    const run = await app.until(id, 'error');
    assert.match(run.output, /runtime stopped/);
    assert.equal(run.interrupted, undefined);
  }
  const replay = await app.submit('partial local write', { modelId: 'codex-local' }, proof);
  assert.equal(replay.status, 200);
  assert.equal(replay.data.id, ids[0]);
  assert.equal(replay.data.status, 'error');
});
