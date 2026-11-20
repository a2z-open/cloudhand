import { homedir } from 'node:os'
import path from 'node:path'
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises'

const maxDocument = 128 * 1024
const maxSnapshot = 20 * 1024 * 1024
const safeId = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,150}$/
const secret = /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----|\b(?:sk_aka_[A-Za-z0-9_-]{16,}|sk-(?:proj-|ant-)?[A-Za-z0-9_-]{22,}|gh[pousr]_[A-Za-z0-9]{24,}|github_pat_[A-Za-z0-9_]{25,}|xox[baprs]-[A-Za-z0-9-]{18,}|AKIA[A-Z0-9]{16}|eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|AIza[A-Za-z0-9_-]{35})\b|(?:api[_-]?key|access[_-]?token|password|client[_-]?secret)\s*[:=]\s*["']?[A-Za-z0-9_+/=-]{24,}/i
const sorted = (a, b) => a.name.localeCompare(b.name)
const clean = (s, cap) => typeof s === 'string' && !secret.test(s) ? s.replace(/\s+/g, ' ').trim().slice(0, cap) : ''

async function dirs(root) {
  const list = await readdir(root, { withFileTypes: true }).catch(() => [])
  return list.filter(e => !e.name.startsWith('.') && (e.isDirectory() || e.isSymbolicLink())).map(e => e.name).sort()
}

async function smallFile(file, cap) {
  const info = await lstat(file).catch(() => null)
  if (!info?.isFile() || info.size > cap) return null
  return readFile(file, 'utf8')
}

function settings(source) {
  const plugins = new Map()
  const disabled = new Set()
  for (const block of source.split(/^(?=[ \t]*\[)/m)) {
    const plugin = block.match(/^[ \t]*\[plugins\.(["'])([\w.-]+@[\w.-]+)\1\s*\]/)
    if (plugin) plugins.set(plugin[2], !/^[ \t]*enabled\s*=\s*false\b/m.test(block))
    if (/^[ \t]*\[\[skills\.config\]\]/.test(block) && /^[ \t]*enabled\s*=\s*false\b/m.test(block)) {
      const file = block.match(/^[ \t]*path\s*=\s*(["'])([^"'\n]+)\1/m)?.[2]
      if (file) disabled.add(file.replace(/^~(?=\/)/, homedir()))
    }
  }
  return { plugins, disabled }
}

function metadata(source) {
  const header = source.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1] || ''
  function field(key) {
    const match = header.match(new RegExp('^' + key + ': *([^\\r\\n]*(?:\\r?\\n[ \\t]+[^\\r\\n]*)*)', 'm'))
    return (match?.[1] || '').trim().replace(/^[>|][-+]?\s*/, '').replace(/^(['"])([\s\S]*)\1$/, '$2')
  }
  return { name: field('name'), description: clean(field('description'), 500) }
}

export async function discoverExtensions({ localPaths = false, codexHome = process.env.CODEX_HOME || path.join(homedir(), '.codex'), agentsHome = path.join(homedir(), '.agents') } = {}) {
  const config = settings((await smallFile(path.join(codexHome, 'config.toml'), 4 * 1024 * 1024)) || '')
  const cache = path.join(codexHome, 'plugins/cache')
  for (const market of await dirs(cache)) {
    for (const slug of await dirs(path.join(cache, market))) {
      const marker = path.join(cache, market, slug, '.codex-remote-plugin-install.json')
      const id = slug + '@' + market
      if (!config.plugins.has(id) && (await lstat(marker).catch(() => null))?.isFile()) config.plugins.set(id, true)
    }
  }
  const plugins = []
  const skills = new Map()
  const instructions = Object.create(null)
  const installed = Object.create(null)

  async function addSkill(dir, plugin, allowedRoots = []) {
    const file = path.join(dir, 'SKILL.md')
    const absolute = await realpath(file).catch(() => '')
    if (!absolute || (allowedRoots.length && !allowedRoots.some(root => absolute.startsWith(root + path.sep)))) return
    const source = await smallFile(file, maxDocument)
    if (!source) return
    const { name, description } = metadata(source)
    if (!safeId.test(name)) return
    const id = (plugin?.id || 'skill') + ':' + name
    if (skills.has(id)) return
    const enabled = (plugin?.enabled ?? true) && !config.disabled.has(file) && !config.disabled.has(absolute)
    const available = enabled && !secret.test(source)
    skills.set(id, { id, name, description, ...(plugin && {pluginId: plugin.id}), enabled, available })
    if (available) {
      instructions[id] = source.replaceAll(homedir() + '/', '~/')
      if (localPaths && !/[\r\n<>]/.test(absolute)) installed[id] = { name, path: absolute }
    }
  }
  const localHome = localPaths && await realpath(homedir())
  const cacheRoot = localPaths && await realpath(cache).catch(() => null)
  for (const root of [path.join(codexHome, 'skills'), path.join(agentsHome, 'skills'), path.join(codexHome, 'skills/.system')]) {
    const allowedRoots = localPaths ? [localHome, await realpath(root).catch(() => null)].filter(Boolean) : []
    for (const dir of await dirs(root)) await addSkill(path.join(root, dir), null, allowedRoots)
  }
  for (const [id, enabled] of config.plugins) {
    const [slug, market] = id.split('@')
    if (!safeId.test(slug) || !safeId.test(market)) continue
    const location = path.join(cache, market, slug)
    const versions = (await dirs(location)).sort((a, b) => b.localeCompare(a, 'en', {numeric: true}))
    let manifest = {}
    let root
    let version
    for (const v of versions) {
      const candidate = path.join(location, v)
      const raw = await smallFile(path.join(candidate, '.codex-plugin/plugin.json'), 128 * 1024)
        || await smallFile(path.join(candidate, 'plugin.json'), 128 * 1024)
      if (!raw) continue
      try { manifest = JSON.parse(raw) } catch { continue }
      root = await realpath(candidate)
      if (localPaths && !root.startsWith(cacheRoot + path.sep)) {
        root = undefined
        continue
      }
      version = v
      break
    }
    const details = manifest.interface || manifest.extensions?.['com.openai']?.interface
    const plugin = { id, name: clean(details?.displayName, 120) || slug, enabled,
      description: clean(details?.shortDescription || manifest.description, 450),
      version: version || null, marketplace: market, runtime: 'codex', skillCount: 0 }
    plugins.push(plugin)
    if (!root) continue
    const before = skills.size
    for (const relative of [manifest.skills || './skills'].flat()) {
      if (typeof relative !== 'string') continue
      const target = await realpath(path.resolve(root, relative)).catch(() => '')
      if (!target.startsWith(root + path.sep)) continue
      await addSkill(target, plugin, [root])
      for (const child of await dirs(target)) await addSkill(path.join(target, child), plugin, [root])
    }
    plugin.skillCount = skills.size - before
  }
  return { format: 1, plugins: plugins.sort(sorted), skills: [...skills.values()].sort(sorted), instructions, ...(localPaths && { installed }) }
}

let cached
async function current() {
  const file = process.env.CLOUDHAND_EXTENSIONS_FILE
  if (file) {
    const { mtimeMs, size } = await stat(file)
    if (size > maxSnapshot) throw new Error('Extension snapshot exceeds size limit')
    const key = file + ':' + mtimeMs
    if (cached?.key === key) return cached.value
    const value = JSON.parse(await readFile(file, 'utf8'))
    if (value.format !== 1 || !Array.isArray(value.plugins) || !Array.isArray(value.skills) || !value.instructions) throw new Error('Invalid extension snapshot')
    cached = { key, value }
    return value
  }
  if (cached?.key !== 'local' || cached.expires < Date.now()) {
    cached = { key: 'local', expires: Date.now() + 60000, value: discoverExtensions() }
  }
  return cached.value
}

export async function readExtensions() {
  const {plugins, skills} = await current()
  return {plugins, skills}
}

export async function getSkillInstructions(id) {
  const {skills, instructions} = await current()
  if (!skills.some(skill => skill.id === id && skill.available) || !Object.hasOwn(instructions, id)) return null
  return instructions[id]
}

export async function getInstalledSkill(id) {
  const { installed } = await discoverExtensions({ localPaths: true })
  return installed[id] ?? null
}
