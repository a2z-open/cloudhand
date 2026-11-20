import { createHash } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { discoverExtensions } from './extensions.mjs';

const skillName = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,150}$/;
const identifier = /^[a-zA-Z0-9_][a-zA-Z0-9_.@:-]{0,220}$/;
const credential = /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----|\b(?:sk[-_][a-z0-9_-]{18,}|gh[pousr]_[a-z0-9]{24,}|github_pat_[a-z0-9_]{20,}|xox[baprs]-[a-z0-9-]{18,}|AKIA[A-Z0-9]{16}|eyJ[a-z0-9_-]{12,}\.[a-z0-9_-]{10,}\.[a-z0-9_-]{10,}|AIza[a-z0-9_-]{35})\b|\b(?:api[-_ ]?key|access[-_ ]?token|password|client[-_ ]?secret)\s*[:=]\s*["']?[a-z0-9_+/=-]{8,}|\bBearer\s+[a-z0-9_+/=-]{12,}|https?:\/\/[^\s/]+:[^\s/]+@/i;
const scopes = new Set(['user', 'repo', 'system', 'admin']);
const authStatuses = new Set(['unknown', 'unsupported', 'notLoggedIn', 'bearerToken', 'oAuth']);
const runtimeStatuses = new Set(['notStarted', 'starting', 'connected', 'authenticationRequired', 'failed', 'cancelled', 'disabled']);
const list = value => Array.isArray(value) ? value : [];
const label = (value, max = 420) => typeof value === 'string' && !credential.test(value)
  ? value.replace(/\s+/g, ' ').trim().slice(0, max)
  : '';
const validId = (value, pattern = identifier) => typeof value === 'string' && pattern.test(value) && !credential.test(value);
const byName = (a, b) => a.name.localeCompare(b.name);

function serializeSkill(skill) {
  if (!validId(skill?.name, skillName) || typeof skill.path !== 'string' || !isAbsolute(skill.path)) return null;
  const enabled = skill.enabled === true;
  const available = enabled && !/[\p{C}<>]/u.test(skill.path);
  return {
    id: createHash('sha256').update(skill.path).digest('hex'),
    name: skill.name,
    displayName: label(skill.interface?.displayName, 120) || skill.name,
    description: label(skill.interface?.shortDescription) || label(skill.shortDescription) || label(skill.description),
    scope: scopes.has(skill.scope) ? skill.scope : null,
    pluginId: validId(skill.pluginId) ? skill.pluginId : null,
    enabled, available,
    mention: available ? '$' + skill.name : null,
  };
}

export async function browserCodexSkillInput(transport, cwd, id) {
  const catalog = await transport.request('skills/list', { cwds: [cwd] });
  for (const entry of list(catalog?.data)) {
    for (const skill of list(entry?.skills)) {
      const item = serializeSkill(skill);
      if (item?.available && item.id === id) return { type: 'skill', name: item.name, path: skill.path };
    }
  }
  return null;
}

function serializePlugin(plugin, marketplace, source) {
  if (!validId(plugin?.id)) return null;
  return {
    id: plugin.id,
    name: label(plugin.interface?.displayName, 120) || label(plugin.name, 120) || plugin.id,
    description: label(plugin.interface?.shortDescription) || label(plugin.description),
    enabled: plugin.enabled === true,
    version: label(plugin.localVersion ?? plugin.version, 80) || null,
    marketplace: validId(marketplace) ? marketplace : null,
    skillCount: 0,
    source,
  };
}

function serializeServer(server) {
  if (!validId(server?.name)) return null;
  const authStatus = authStatuses.has(server.authStatus) ? server.authStatus : 'unknown';
  const runtimeStatus = runtimeStatuses.has(server.runtimeStatus) ? server.runtimeStatus : null;
  const status = runtimeStatus ?? (authStatus === 'notLoggedIn' ? 'authenticationRequired' : server.toolsError ? 'toolsUnavailable' : 'configured');
  const tools = Object.entries(server.tools ?? {})
    .filter(([name, tool]) => validId(name) && tool && typeof tool === 'object')
    .map(([name, tool]) => ({ name, description: label(tool.description) }))
    .sort(byName);
  return {
    name: server.name,
    pluginId: validId(server.pluginId) ? server.pluginId : null,
    runtimeStatus, authStatus, status, toolCount: tools.length, tools,
  };
}

async function readServers(transport, threadId) {
  const servers = [];
  const cursors = new Set();
  const params = { detail: 'toolsAndAuthOnly', ...(threadId && { threadId }) };
  let cursor;
  do {
    try {
      const page = await transport.request('mcpServerStatus/list', cursor ? { ...params, cursor } : params);
      if (!Array.isArray(page?.data)) return { servers, status: cursor ? 'partial' : 'unavailable' };
      servers.push(...page.data.map(serializeServer).filter(Boolean));
      cursor = page.nextCursor;
    } catch {
      return { servers, status: cursor ? 'partial' : 'unavailable' };
    }
    if (cursor && (typeof cursor !== 'string' || cursors.has(cursor))) return { servers, status: 'partial' };
    cursors.add(cursor);
  } while (cursor);
  return { servers, status: 'ready' };
}

export async function browserCodexLibrary(transport, { cwd, threadId, readInstalledExtensions = discoverExtensions } = {}) {
  const scope = cwd ? { cwds: [cwd] } : {};
  const [nativeSkills, nativePlugins, hostPlugins, mcp] = await Promise.allSettled([
    transport.request('skills/list', { ...scope, forceReload: true }),
    transport.request('plugin/installed', scope),
    readInstalledExtensions(),
    readServers(transport, threadId),
  ]);

  const skills = new Map();
  const skillEntries = nativeSkills.value?.data;
  for (const entry of list(skillEntries)) {
    for (const skill of list(entry?.skills)) {
      const item = serializeSkill(skill);
      if (item) skills.set(item.id, item);
    }
  }

  const plugins = new Map();
  const marketplaces = nativePlugins.value?.marketplaces;
  for (const marketplace of list(marketplaces)) {
    for (const plugin of list(marketplace?.plugins)) {
      if (plugin?.installed !== true) continue;
      const item = serializePlugin(plugin, marketplace.name, 'codex');
      if (item) plugins.set(item.id, item);
    }
  }
  const nativePluginCount = plugins.size;
  for (const plugin of list(hostPlugins.value?.plugins)) {
    const item = serializePlugin(plugin, plugin?.marketplace, 'host');
    if (item?.version && !plugins.has(item.id)) plugins.set(item.id, item);
  }
  for (const skill of skills.values()) {
    const plugin = plugins.get(skill.pluginId);
    if (plugin) plugin.skillCount += 1;
  }

  const skillRows = [...skills.values()].sort(byName);
  const pluginRows = [...plugins.values()].sort(byName);
  const mcpServers = (mcp.value?.servers ?? []).sort(byName);
  let pluginStatus = 'unavailable';
  if (Array.isArray(marketplaces)) pluginStatus = list(nativePlugins.value.marketplaceLoadErrors).length ? 'partial' : 'ready';
  if (plugins.size > nativePluginCount) pluginStatus = nativePluginCount ? 'partial' : 'fallback';
  let skillStatus = 'unavailable';
  if (Array.isArray(skillEntries)) skillStatus = skillEntries.some(entry => list(entry?.errors).length) ? 'partial' : 'ready';

  return {
    skills: skillRows, plugins: pluginRows, mcpServers,
    counts: {
      skills: skillRows.length,
      enabledSkills: skillRows.filter(skill => skill.enabled).length,
      plugins: pluginRows.length,
      enabledPlugins: pluginRows.filter(plugin => plugin.enabled).length,
      mcpServers: mcpServers.length,
      mcpTools: mcpServers.reduce((total, server) => total + server.toolCount, 0),
    },
    status: { skills: skillStatus, plugins: pluginStatus, mcpServers: mcp.value?.status ?? 'unavailable' },
  };
}
