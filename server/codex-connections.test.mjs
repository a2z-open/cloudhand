import assert from 'node:assert/strict';
import test from 'node:test';
import { runConnectionTool } from './codex-connections.mjs';

test('only explicitly mapped action IDs reach the local plugin bridge', async () => {
  for (const id of ['__proto__', 'constructor', 'mcpServer/tool/call', 'adobe.image_list_presets', { id: 'pets' }, null]) {
    await assert.rejects(runConnectionTool(id), /Unknown connection action/);
  }
});

test('scoped reads reject broad or additional arguments before opening Codex', async () => {
  for (const [id, args] of [
    ['drive-folder', { url: 'root' }],
    ['drive-folder', { url: 'https://example.com/drive/folders/id' }],
    ['drive-file', { id: 'abc', fields: 'permissions' }],
    ['github-repo', { repository: '../../whatever' }],
    ['gamma-templates', { query: ' ' }],
    ['shopify-catalogs', { query: 'x'.repeat(101) }],
    ['pets', { limit: 100 }],
    ['site-versions', []],
  ]) await assert.rejects(runConnectionTool(id, args), /field/);
});
