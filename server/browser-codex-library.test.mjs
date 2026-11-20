import assert from 'node:assert/strict';
import test from 'node:test';
import { browserCodexLibrary } from './browser-codex-library.mjs';

test('lists host Codex skills, installed plugins, and paginated MCP metadata safely', async () => {
  const cwd = '/workspace';
  const calls = [];
  const secret = 'github_pat_123456789012345678901234567890';
  const request = async (method, params) => {
    calls.push([method, params]);
    switch (method) {
      case 'skills/list': return { data: [{ cwd, skills: [
        { name: 'notes', path: '/private/workspace/notes/SKILL.md', enabled: true, scope: 'repo', pluginId: 'memo@market', description: 'Take notes', interface: { displayName: 'Meeting notes' } },
        { name: 'off', path: '/private/workspace/off/SKILL.md', enabled: false, scope: 'user' },
        { name: 'safe', path: '/private/workspace/safe/SKILL.md', enabled: true, description: 'Token ' + secret },
      ], errors: [] }] };
      case 'plugin/installed': return { marketplaces: [{ name: 'market', plugins: [
        { id: 'memo@market', installed: true, enabled: false, localVersion: '1.0', interface: { displayName: 'Memo', shortDescription: 'Meeting helper', composerIcon: '/private/icon' } },
        { id: 'uninstalled@market', installed: false, enabled: true },
      ] }] };
      case 'mcpServerStatus/list': return params.cursor
        ? { data: [{ name: 'private', authStatus: 'notLoggedIn', runtimeStatus: null, toolsError: secret, tools: {} }], nextCursor: null }
        : { data: [{ name: 'memo', pluginId: 'memo@market', authStatus: 'bearerToken', runtimeStatus: 'connected',
          httpOrigin: 'https://private.example', tools: { lookup: { inputSchema: { token: secret }, description: 'Find notes' } } }], nextCursor: 'next' };
      default: throw Error('Unexpected method ' + method);
    }
  };
  const result = await browserCodexLibrary({ request }, { cwd, threadId: 'current', readInstalledExtensions: async () => ({ plugins: [] }) });
  assert.deepEqual(calls.map(([method, params]) => [method, params]), [
    ['skills/list', { cwds: [cwd], forceReload: true }],
    ['plugin/installed', { cwds: [cwd] }],
    ['mcpServerStatus/list', { detail: 'toolsAndAuthOnly', threadId: 'current' }],
    ['mcpServerStatus/list', { detail: 'toolsAndAuthOnly', threadId: 'current', cursor: 'next' }],
  ]);
  assert.deepEqual(result.status, { skills: 'ready', plugins: 'ready', mcpServers: 'ready' });
  assert.deepEqual(result.counts, { skills: 3, enabledSkills: 2, plugins: 1, enabledPlugins: 0, mcpServers: 2, mcpTools: 1 });
  assert.equal(result.skills.find(skill => skill.name === 'notes').mention, '$notes');
  assert.equal(result.skills.find(skill => skill.name === 'off').mention, null);
  assert.equal(result.plugins[0].skillCount, 1);
  assert.equal(result.plugins[0].name, 'Memo');
  assert.deepEqual(result.mcpServers[0].tools, [{ name: 'lookup', description: 'Find notes' }]);
  assert.equal(result.mcpServers[1].status, 'authenticationRequired');
  assert.doesNotMatch(JSON.stringify(result), /private\/workspace|private\/icon|private\.example|github_pat_|inputSchema|nextCursor/);
});

test('reports unavailable and partial inventories while filling missing app plugins from the host catalog', async () => {
  const request = async method => {
    if (method === 'skills/list') return { data: [{ errors: [{ message: '/private/failure' }], skills: [] }] };
    throw new Error('Raw error should never be exposed');
  };
  const result = await browserCodexLibrary({ request }, { readInstalledExtensions: async () => ({
    plugins: [
      { id: 'app@catalog', name: 'App', enabled: true, marketplace: 'catalog', version: '1.0', skillCount: 20, instruction: 'private text' },
      { id: 'configured@catalog', name: 'Configured without a package', enabled: true, marketplace: 'catalog', version: null },
    ],
  }) });
  assert.deepEqual(result.status, { skills: 'partial', plugins: 'fallback', mcpServers: 'unavailable' });
  assert.equal(result.plugins[0].source, 'host');
  assert.equal(result.counts.plugins, 1);
  assert.equal(result.plugins[0].skillCount, 0);
  assert.deepEqual(result.mcpServers, []);
  assert.doesNotMatch(JSON.stringify(result), /private|Raw error/);
});

test('retains the first page when a later MCP page fails and does not add fallback skill mentions', async () => {
  const request = async (method, params) => {
    if (method === 'plugin/installed') return { marketplaces: [] };
    if (method === 'mcpServerStatus/list' && !params.cursor) return { data: [{ name: 'configured', authStatus: 'unsupported', runtimeStatus: null, tools: {} }], nextCursor: 'more' };
    throw new Error('Catalog failure');
  };
  const result = await browserCodexLibrary({ request }, { readInstalledExtensions: async () => ({
    plugins: [], skills: [{ name: 'disk-only', enabled: true }],
  }) });
  assert.deepEqual(result.status, { skills: 'unavailable', plugins: 'ready', mcpServers: 'partial' });
  assert.deepEqual(result.skills, []);
  assert.equal(result.mcpServers[0].status, 'configured');
  assert.equal(result.counts.mcpServers, 1);
});
