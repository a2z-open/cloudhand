import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createLocalCodex } from './local-codex.mjs';

async function fixture(t, script, timeoutMs) {
  const root = await mkdtemp(join(tmpdir(), 'cloudhand-codex-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = join(root, 'workspace');
  await mkdir(workspace);
  const binary = join(root, 'codex');
  await writeFile(binary, '#!/usr/bin/env node\n' + script, { mode: 0o700 });
  return { workspace, codex: createLocalCodex({ dataDir: root, workspace, binary, timeoutMs }) };
}

test('runs Codex in a bounded workspace and sends the correct selected skill in stdin', async t => {
  const { codex, workspace } = await fixture(t, `
    const fs = require('node:fs');
    const args = process.argv.slice(2);
    const has = value => args.includes(value);
    if (args[0] !== '--no-daemon' || args[1] !== 'exec' || !has('--ephemeral') || !has('--ignore-user-config') || !has('--ignore-rules') ||
        !has('workspace-write') || !has('approval_policy="never"') ||
        process.env.AKAMAI_INFERENCE_API_KEY || args.some(arg => arg.includes('Please use this skill'))) process.exit(1);
    fs.writeFileSync('used-workspace', process.cwd());
    const input = fs.readFileSync(0, 'utf8');
    fs.writeFileSync(args[args.indexOf('--output-last-message') + 1], input);
  `);
  const result = await codex.run({
    agent: { name: 'Atlas', instructions: 'Format files' },
    input: 'Please use this skill',
    history: [{ role: 'user', content: 'Initial message' }],
    skill: { name: 'sample', path: '/trusted/skill folder/SKILL.md' },
  });
  assert.match(result, /\[\$sample\]\(<\/trusted\/skill folder\/SKILL.md>\)/);
  assert.match(result, /Initial message[\s\S]+Please use this skill/);
  assert.match(await readFile(join(workspace, 'used-workspace'), 'utf8'), /\/workspace$/);
});

test('times out a running CLI without returning private diagnostic output', async t => {
  const { codex } = await fixture(t, `
    console.error('private diagnostics');
    setInterval(() => {}, 20);
  `, 100);
  await assert.rejects(codex.run({ input: 'prompt', agent: { name: 'Atlas', instructions: '' }, history: [] }),
    { message: 'Codex reached its time limit. Check the workspace for changes before sending another request.' });
});
