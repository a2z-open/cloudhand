export const maxAgentInstructions = 4000;
export const maxSkillFileBytes = 64 * 1024;

export function parseSkill(source) {
  const text = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  let name = 'Imported skill';
  let instructions = text;
  if (text.startsWith('---\n')) {
    const lines = text.split('\n');
    const end = lines.findIndex((line, index) => index > 0 && line.trimEnd() === '---');
    if (end < 0) throw new Error('The skill header needs a closing line containing three dashes.');
    const header = lines.slice(1, end).join('\n');
    const metadataName = header.match(/^name:[ \t]*(.+)$/m)?.[1].trim();
    if (metadataName) {
      name = metadataName.replace(/^(['"])(.*)\1$/, '$2').trim() || name;
    }
    instructions = lines.slice(end + 1).join('\n').trim();
  }
  if (!instructions) throw new Error('The skill file has no instructions.');
  if (instructions.length > maxAgentInstructions) {
    throw new Error('This skill has more than 4,000 characters of instructions. Choose a shorter SKILL.md file.');
  }
  if (name.length > 40) throw new Error('Use a skill name of 40 characters or fewer in the SKILL.md header.');
  return { name, instructions };
}

export async function readSkill(file) {
  if (!/^skill\.md$/i.test(file.name)) throw new Error('Choose a file named SKILL.md.');
  if (file.size > maxSkillFileBytes) throw new Error('The SKILL.md file is larger than 64 KB.');
  const source = await file.text();
  if (source.includes('\u0000')) throw new Error('Choose a plain-text SKILL.md file.');
  return parseSkill(source);
}
