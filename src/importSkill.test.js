import assert from 'node:assert/strict';
import test from 'node:test';
import { maxAgentInstructions, maxSkillFileBytes, parseSkill, readSkill } from './importSkill.js';

test('uses the skill name and body, preserving headings and internal newlines', () => {
  assert.deepEqual(parseSkill('\uFEFF---\r\nname: "project-review"\r\ndescription: A description\r\n---\r\n# Checklist\r\n\r\nRead the project.'), {
    name: 'project-review',
    instructions: '# Checklist\n\nRead the project.',
  });
  assert.deepEqual(parseSkill('# Start here'), { name: 'Imported skill', instructions: '# Start here' });
  assert.deepEqual(parseSkill('---\n---\nFollow the instructions.'), { name: 'Imported skill', instructions: 'Follow the instructions.' });
});

test('rejects unsupported or oversized skills without reading or truncating them', async () => {
  const unread = () => assert.fail('Invalid file was read');
  await assert.rejects(readSkill({ name: 'plugin.zip', size: 1, text: unread }), /SKILL\.md/);
  await assert.rejects(readSkill({ name: 'SKILL.md', size: maxSkillFileBytes + 1, text: unread }), /64 KB/);
  assert.throws(() => parseSkill('a'.repeat(maxAgentInstructions + 1)), /4,000/);
  assert.throws(() => parseSkill('---\nname: bad\nNo close'), /closing line/);
  assert.throws(() => parseSkill(''), /no instructions/);
  assert.throws(() => parseSkill('---\nname: empty\n---'), /no instructions/);
});
