import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createRuntime } from './index.mjs';
import { researchRepositories } from './repository-research.mjs';

const prompt = 'Research the best open-source AI agents on GitHub, compare 30 repositories, build a working prototype using the best architecture, test it, and save a report to my Documents folder.';

async function openRuntime(t, options) {
  const dataDir = await mkdtemp(join(tmpdir(), 'cloudhand-research-'));
  const runtime = await createRuntime({
    dataDir, dist: dataDir,
    modelConfigured: () => true,
    toolList: async () => [{ id: 'some-tool', label: 'Some local tool' }],
    draftAvailable: () => false,
    ...options,
  });
  t.after(async () => {
    await runtime.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  const { port } = await runtime.listen(0);
  const request = (path, options) => fetch('http://127.0.0.1:' + port + path, {
    signal: AbortSignal.timeout(5_000),
    ...options,
  });
  const post = (path, payload) => request(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const submit = (overrides = {}) => post('/api/runs', {
    clientRequestId: 'repo-research',
    taskId: 'task-1',
    input: prompt,
    agent: { name: 'Researcher', instructions: 'Compare public source projects.' },
    ...overrides,
  });
  async function status(id, expected) {
    for (let retry = 0; retry < 100; retry++) {
      const response = await request('/api/runs/' + id);
      assert.equal(response.status, 200);
      const run = await response.json();
      if (run.status === expected) return run;
      await delay(10);
    }
    assert.fail('Run did not reach status ' + expected);
  }
  return { request, submit, post, status };
}

test('research run persists one evidence snapshot across pause, resume and duplicate submission', async (t) => {
  const githubRequests = [];
  const modelInputs = [];
  let lookups = 0;
  const firstModelCall = Promise.withResolvers();
  const brief = { attachments: [{ name: 'trail-mapper.md', text: 'Trail Mapper needs local-only tool execution.' }] };
  const runtime = await openRuntime(t, {
    lookupRepositories(request, { signal }) {
      lookups++;
      assert.doesNotMatch(request.query, /Trail Mapper|Documents/);
      return researchRepositories(request, {
        signal,
        fetchImpl: async (url) => {
          githubRequests.push(url.pathname);
          if (url.pathname === '/search/repositories') {
            return Response.json({ items: [{
              full_name: 'example/agent', private: false, description: '<script>alert("untrusted");</script>',
              stargazers_count: 42, license: { spdx_id: 'MIT' },
            }] });
          }
          return new Response('const agent = new ToolLoopAgent({ tools: { lookup } });', {
            headers: { 'Content-Type': 'application/vnd.github.raw+json' },
          });
        },
      });
    },
    async model({ input, tools, signal, publishPages, researchReport }) {
      modelInputs.push(input);
      assert.deepEqual(tools, []);
      assert.equal(publishPages, false);
      assert.equal(researchReport, true);
      assert.match(input, /example\/agent/);
      assert.match(input, /ToolLoopAgent/);
      if (modelInputs.length === 1) {
        firstModelCall.resolve();
        await delay(2_500, null, { signal });
      }
      return JSON.stringify({ project: 'Trail Mapper', primary: 1, alternative: null, basis: 'tool-loop' });
    },
  });

  const accepted = await runtime.submit(brief);
  assert.equal(accepted.status, 202);
  const { id } = await accepted.json();
  await Promise.race([firstModelCall.promise, delay(5_000, null, { ref: false }).then(() => assert.fail('Research did not reach the model'))]);
  const pendingArtifact = await runtime.request('/api/runs/' + id + '/prototype');
  assert.equal(pendingArtifact.status, 404);
  await pendingArtifact.json();

  const paused = await runtime.post('/api/runs/' + id + '/control', { action: 'pause' });
  assert.equal(paused.status, 200);
  assert.equal((await paused.json()).status, 'paused');
  const resumed = await runtime.post('/api/runs/' + id + '/control', { action: 'resume' });
  assert.equal(resumed.status, 200);
  await resumed.json();

  const complete = await runtime.status(id, 'complete');
  assert.equal(lookups, 1);
  assert.equal(modelInputs.length, 2);
  assert.equal(modelInputs[0], modelInputs[1]);
  assert.match(modelInputs[0], /README evidence[\s\S]+ToolLoopAgent[\s\S]+Requested task and user-selected brief:\nResearch[\s\S]+Attached text files[\s\S]+Trail Mapper needs local-only tool execution\./);
  assert.deepEqual(githubRequests, ['/search/repositories', '/repos/example/agent/readme']);
  assert.equal(complete.research.count, 1);
  assert.equal(complete.research.prototype, true);
  assert.equal(complete.research.prototypeKind, 'documented-tool-loop');
  assert.match(complete.output.split('Offline tool-loop prototype')[0], /Trail Mapper/);
  assert.doesNotMatch(complete.output, /"primary":/);
  assert.match(complete.output, /1 of 30 requested/);
  assert.match(complete.output, /1\. \[example\/agent\]\(https:\/\/github\.com\/example\/agent\)/);
  assert.match(complete.output, /example\/agent README excerpt/);
  assert.match(complete.output, /stop limit/);
  assert.doesNotMatch(complete.output, /<script>alert/);

  const duplicate = await runtime.submit(brief);
  assert.equal(duplicate.status, 200);
  assert.equal((await duplicate.json()).id, id);
  const listRuns = await runtime.request('/api/runs');
  const { runs } = await listRuns.json();
  assert.equal(runs.length, 1);
  assert.equal(runs[0].id, id);

  const artifact = await runtime.request('/api/runs/' + id + '/prototype');
  assert.equal(artifact.status, 200);
  assert.match(artifact.headers.get('content-type'), /text\/html/);
  assert.match(artifact.headers.get('content-disposition'), /^attachment;/);
  const html = await artifact.text();
  assert.match(html, /Tool-loop architecture demo/);
  assert.match(html, /Run workflow/);
  assert.doesNotMatch(html, /<script>alert/);
});

test('truncated research discards the unfinished recommendation and preserves citations and test results', async (t) => {
  const runtime = await openRuntime(t, {
    lookupRepositories: (request, { signal }) => researchRepositories(request, {
      signal,
      fetchImpl: async (url) => url.pathname === '/search/repositories'
        ? Response.json({ items: [{ full_name: 'example/agent', private: false }] })
        : new Response(null, { status: 404 }),
    }),
    model: async () => ({
      output: 'My unfinished recommendation begins here [999]',
      finishReason: 'length',
      usage: { input: 95, output: 130, total: 225 },
    }),
  });
  const accepted = await runtime.submit();
  assert.equal(accepted.status, 202);
  const { id } = await accepted.json();
  const complete = await runtime.status(id, 'complete');
  assert.match(complete.output, /^The model reached its output limit before completing the recommendation\./);
  assert.doesNotMatch(complete.output, /unfinished recommendation begins|\[999\]/);
  assert.match(complete.output, /Offline comparison prototype: Validated 1 repository/);
  assert.match(complete.output, /GitHub search sources[\s\S]+1\. \[example\/agent\]\(https:\/\/github\.com\/example\/agent\)/);
  assert.deepEqual(complete.usage, { input: 95, output: 130, total: 225 });
});

test('unavailable GitHub evidence produces a visible run error and no model report or artifact', async (t) => {
  let modelCalls = 0;
  const runtime = await openRuntime(t, {
    lookupRepositories: (request, { signal }) => researchRepositories(request, {
      signal, fetchImpl: async () => new Response(null, { status: 429 }),
    }),
    model: async () => { modelCalls++; return 'Unverified output'; },
  });

  const accepted = await runtime.submit();
  assert.equal(accepted.status, 202);
  const { id } = await accepted.json();
  const failure = await runtime.status(id, 'error');
  assert.match(failure.output, /GitHub rate-limited this search/);
  assert.doesNotMatch(failure.output, /Unverified output/);
  assert.equal(modelCalls, 0);
  const artifact = await runtime.request('/api/runs/' + id + '/prototype');
  assert.equal(artifact.status, 404);
  await artifact.json();
});
