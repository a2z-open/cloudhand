import assert from 'node:assert/strict';
import test from 'node:test';

import { callJudgeMcpTool, handleJudgeMcp, judgeMcpServers } from './judge-mcp.mjs';

const rpc = (method, params, id = 1) => ({ jsonrpc: '2.0', id, method, ...(params && { params }) });

test('negotiates MCP and lists the judge tools with schemas', () => {
  const protocolVersion = '2025-11-25';
  const init = handleJudgeMcp(rpc('initialize', {
    protocolVersion, clientInfo: { name: 'test', version: '1' }, capabilities: {},
  }, 'init'));
  assert.equal(init.id, 'init');
  assert.equal(init.result.protocolVersion, protocolVersion);
  assert.deepEqual(init.result.capabilities, { tools: {} });
  assert.equal(handleJudgeMcp({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  assert.deepEqual(handleJudgeMcp(rpc('ping')).result, {});
  const { tools } = handleJudgeMcp(rpc('tools/list')).result;
  assert.deepEqual(tools, judgeMcpServers[0].tools);
  assert.deepEqual(tools.map(tool => tool.name), ['convert_units', 'text_statistics']);
  assert.ok(tools.every(tool => tool.inputSchema.type === 'object' && tool.outputSchema.type === 'object'));
});

test('converts distances and temperatures with structured MCP output', () => {
  const result = handleJudgeMcp(rpc('tools/call', {
    name: 'convert_units', arguments: { value: 1, from: 'mi', to: 'km' },
  })).result;
  assert.deepEqual(result.structuredContent, { value: 1, from: 'mi', to: 'km', converted: 1.609344 });
  assert.equal(result.content[0].type, 'text');
  assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
  assert.equal(callJudgeMcpTool('convert_units', { value: 212, from: 'F', to: 'C' }).structuredContent.converted, 100);
  assert.equal(callJudgeMcpTool('convert_units', { value: 12.34, from: 'F', to: 'F' }).structuredContent.converted, 12.34);
});

test('counts Unicode code points, words and lines in bounded text', () => {
  const { structuredContent } = callJudgeMcpTool('text_statistics', { text: "Hi 👋\r\nNice day!" });
  assert.deepEqual(structuredContent, { characters: 15, words: 3, lines: 2 });
  assert.deepEqual(callJudgeMcpTool('text_statistics', { text: '' }).structuredContent, {
    characters: 0, words: 0, lines: 0,
  });
});

test('rejects malformed messages and unregistered or out-of-bounds calls', () => {
  assert.equal(handleJudgeMcp([]).error.code, -32600);
  assert.equal(handleJudgeMcp(rpc('ping', undefined, null)).error.code, -32600);
  assert.equal(handleJudgeMcp(rpc('unsupported/method')).error.code, -32601);
  assert.equal(handleJudgeMcp(rpc('tools/call', { name: '__proto__', arguments: {} })).error.code, -32602);
  assert.equal(handleJudgeMcp(rpc('tools/call', { name: 'text_statistics', arguments: [] })).error.code, -32602);
  assert.equal(callJudgeMcpTool('convert_units', { value: 1, from: 'mi', to: 'lb' }).isError, true);
  assert.equal(callJudgeMcpTool('convert_units', { value: 1e13, from: 'mi', to: 'km' }).isError, true);
  assert.equal(callJudgeMcpTool('text_statistics', { text: ' word'.repeat(900) }).isError, true);
  assert.equal(callJudgeMcpTool('text_statistics', { text: 'word', url: 'https://example.invalid' }).isError, true);
});
