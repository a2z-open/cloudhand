import assert from 'node:assert/strict';
import test from 'node:test';
import { judgeExtensionCatalog, judgeSkillInstructions } from './judge-skills.mjs';

test('public skills have distinct attachable instructions and omit instruction text from the catalog', () => {
  const { skills, plugins } = judgeExtensionCatalog();
  const ids = skills.map(skill => skill.id);
  assert.ok(ids.length >= 4);
  assert.ok(ids.includes('judge-research-brief'));
  assert.equal(new Set(ids).size, ids.length);
  const guides = skills.map(skill => {
    assert.equal(skill.source, 'built-in');
    assert.ok(skill.enabled && skill.available);
    assert.equal(Object.hasOwn(skill, 'instructions'), false);
    const instructions = judgeSkillInstructions(skill.id);
    assert.ok(instructions.length > 0 && instructions.length < 1000);
    return instructions;
  });
  assert.equal(new Set(guides).size, guides.length);
  assert.deepEqual(plugins.map(plugin => plugin.id), ['computer-use@cloudhand']);
  for (const invalid of [null, {}, '__proto__', 'skill:personal', 'judge-unknown']) {
    assert.equal(judgeSkillInstructions(invalid), null);
  }
});

test('only connected public utility tools produce a guest MCP plugin', () => {
  const server = {
    id: 'cloudhand-utilities',
    name: 'CloudHand Utilities',
    status: 'connected',
    tools: [{ name: 'convert_units' }, { name: 'text_statistics' }],
  };
  const privateServer = {
    ...server, id: 'private-tools', name: 'Private connector',
  };
  assert.equal(judgeExtensionCatalog({ mcpServers: [privateServer, { ...server, status: 'offline' }] }).plugins.length, 1);
  assert.equal(judgeExtensionCatalog({ mcpServers: [{ ...server, tools: [] }] }).plugins.length, 1);
  const { plugins } = judgeExtensionCatalog({ mcpServers: [privateServer, server] });
  assert.deepEqual(plugins.map(plugin => plugin.id), ['computer-use@cloudhand', 'cloudhand-utilities@cloudhand']);
  assert.equal(plugins[1].mcpServerId, server.id);
  assert.equal(plugins[1].toolCount, server.tools.length);
});
