import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import os from 'node:os'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { discoverExtensions, readExtensions, getSkillInstructions } from './extensions.mjs'

test('discovers configured plugins and marked installs, excludes old caches, respects settings and limits private exports', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cloudhand-extensions-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  async function put(file, data) {
    await mkdir(path.dirname(file), {recursive: true})
    await writeFile(file, data)
  }
  function skill(directory, name, body) {
    return put(path.join(directory, 'SKILL.md'), '---\nname: ' + name + '\ndescription: Example\n---\n' + body)
  }
  const local = path.join(root, 'skills/local')
  await skill(local, 'local', 'Review the request.')
  const agents = path.join(root, 'agents')
  await mkdir(path.join(agents, 'skills'), {recursive: true})
  await symlink(local, path.join(agents, 'skills/alias'))
  const disabled = path.join(root, 'skills/unavailable')
  await skill(disabled, 'unavailable', 'Disabled content.')
  await skill(path.join(root, 'skills/sensitive'), 'sensitive', 'api_key="' + 'X'.repeat(40) + '"')
  await put(path.join(root, 'config.toml'), '[plugins."demo@local"]\nenabled = false\n[[skills.config]]\npath = ' + JSON.stringify(path.join(disabled, 'SKILL.md')) + '\nenabled = false')
  const cache = path.join(root, 'plugins/cache')
  for (const [plugin, version] of [['demo', '0.9'], ['demo', '0.10'], ['cached-only', '1'], ['remote', '2']]) {
    const location = path.join(cache, 'local', plugin, version)
    await put(path.join(location, 'plugin.json'), JSON.stringify({name: plugin, skills: './skills',
      ...(plugin === 'remote' && {extensions: {'com.openai': {interface: {displayName: 'Remote tools'}}}})}))
    await skill(path.join(location, 'skills/guide'), 'guide', version)
  }
  await put(path.join(cache, 'local/remote/.codex-remote-plugin-install.json'), '{}')
  const snapshot = await discoverExtensions({codexHome: root, agentsHome: agents})
  assert.deepEqual(snapshot.plugins.map(x => [x.id,x.enabled,x.version]), [['demo@local',false,'0.10'],['remote@local',true,'2']])
  assert.equal(snapshot.plugins.find(x => x.id === 'remote@local').name, 'Remote tools')
  assert.equal(snapshot.skills.length, 5)
  assert.deepEqual(Object.keys(snapshot.instructions).sort(), ['remote@local:guide','skill:local'])
  const localPaths = await discoverExtensions({codexHome: root, agentsHome: agents, localPaths: true})
  assert.deepEqual(Object.keys(localPaths.installed).sort(), ['remote@local:guide','skill:local'])
  assert.match(localPaths.installed['remote@local:guide'].path, /plugins\/cache\/local\/remote\/2\/skills\/guide\/SKILL\.md$/)
  assert.equal(Object.hasOwn(snapshot, 'installed'), false)
  const target = path.join(root, 'snapshot.json')
  await put(target, JSON.stringify(snapshot))
  const previous = process.env.CLOUDHAND_EXTENSIONS_FILE
  t.after(() => {
    if (previous === undefined) delete process.env.CLOUDHAND_EXTENSIONS_FILE
    else process.env.CLOUDHAND_EXTENSIONS_FILE = previous
  })
  process.env.CLOUDHAND_EXTENSIONS_FILE = target
  assert.deepEqual(Object.keys(await readExtensions()).sort(), ['plugins','skills'])
  assert.match(await getSkillInstructions('skill:local'), /Review the request/)
  assert.equal(await getSkillInstructions('demo@local:guide'), null)
  assert.equal(await getSkillInstructions('__proto__'), null)
})
