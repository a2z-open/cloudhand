import { constants, accessSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

const actions = new Map([
  ['adobe-presets', { label: 'Adobe photo presets', tool: 'adobe.image_list_presets', args: {},
    rows: data => data?.results?.[0]?.metadata?.presets }],
  ['pets', { label: 'ChatGPT pets', tool: 'pets.list_pets', args: { limit: 20 },
    rows: data => data?.pets ?? JSON.parse(data?.content?.find(item => item.type === 'text')?.text || '{}').pets }],
  ['voices', { label: 'Higgsfield voices', tool: 'higgsfield.list_voices', args: { size: 20 },
    rows: data => data?.voices }],
]);

const searchField = { key: 'query', label: 'Search terms', maxLength: 100, pattern: /^[^\p{C}]{1,100}$/u };
const idField = { key: 'id', label: 'Project ID', maxLength: 160, pattern: /^[A-Za-z0-9_-]{1,160}$/ };
const titleRows = rows => rows?.map(row => ({ name: row.title, description: row.description }));

actions.set('drive-folder', { label: 'Google Drive folder contents', tool: 'google_drive.list_folder_page',
  field: { key: 'url', label: 'Google Drive folder URL', maxLength: 235, pattern: /^https:\/\/drive\.google\.com\/drive\/folders\/[A-Za-z0-9_-]{1,180}\/?$/ },
  bind: url => ({ url, page_size: 20 }), rows: data => data.files ?? data.items });
actions.set('drive-file', { label: 'Google Drive file details', tool: 'google_drive.get_file_metadata',
  field: { ...idField, label: 'Drive file ID' }, bind: fileId => ({ fileId, fields: 'name,mimeType' }),
  rows: data => { const file = data.file || data; return typeof file.name === 'string' ? [{ name: file.name, description: file.mimeType }] : undefined; } });
actions.set('github-repo', { label: 'GitHub repository details', tool: 'github.get_repo',
  field: { key: 'repository', label: 'Repository (owner/name)', maxLength: 140, pattern: /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_-][A-Za-z0-9_.-]{0,99}$/ },
  bind: repository_full_name => ({ repository_full_name }),
  rows: data => { const repo = data.repository || data.repo || data; return typeof (repo.full_name || repo.name) === 'string' ? [{ name: repo.full_name || repo.name, description: repo.description }] : undefined; } });
actions.set('gamma-templates', { label: 'Gamma design templates', tool: 'gamma.search_templates', field: searchField,
  bind: q => ({ q, limit: 8 }), rows: data => titleRows(data.exploreTemplates) });
actions.set('space-templates', { label: 'Pages templates', tool: 'chatgpt_space.search_templates', field: searchField,
  bind: query => ({ query, limit: 8 }), rows: data => titleRows(data.items) });
actions.set('shopify-catalogs', { label: 'Shopify sample catalogs', tool: 'shopify.find-mock-shop-catalogs', field: searchField,
  bind: query => ({ query, limit: 3 }), rows: data => data.catalogs?.map(row => ({ name: row.name, description: row.shortDescription })) });
actions.set('site-versions', { label: 'Site version history', tool: 'sites.list_site_versions', field: idField,
  bind: project_id => ({ project_id, limit: 10 }), rows: data => data.items?.map(row => ({ name: 'Version ' + row.version_number })) });
actions.set('invideo-agents', { label: 'InVideo project agents', tool: 'invideo.list_agents', field: idField,
  bind: project_id => ({ project_id }), rows: data => data.agents });
actions.set('calendar-colors', { label: 'Google Calendar color palette', tool: 'google_calendar.get_colors', args: {},
  rows: data => data.event && Object.entries(data.event).map(([key, color]) => ({ name: 'Event color ' + key, description: color.background })) });
actions.set('provider-directory', { label: 'Firecrawl provider directory', tool: 'firecrawl.firecrawl_recommended_providers',
  args: {}, rows: data => data.items });
actions.set('website-categories', { label: 'Higgsfield website categories', tool: 'higgsfield.list_website_categories',
  args: {}, rows: data => data.categories?.map(row => ({ name: row.label, description: row.description })) });

actions.set('zoom-search-fields', { label: 'Zoom search field reference', tool: 'zoom.search_describe_capabilities',
  args: { tool: 'search', datasources: ['calendar'] },
  rows: data => data.data?.calendar?.map(row => ({ name: row.field_name, description: row.description })) });
actions.set('mobbin-screens', { label: 'Mobbin web screen examples', tool: 'mobbin.search_screens', field: searchField, requirement: 'Requires a paid Mobbin plan.',
  bind: query => ({ query, platform: 'web', mode: 'standard', limit: 3,
    task_intent: 'Find web screen design references.', output_destination: 'chat' }),
  rows: data => data.screens?.map(screen => ({ name: screen.app_name,
    link: typeof screen.mobbin_url === 'string' && /^https:\/\/(?:www\.)?mobbin\.com\//.test(screen.mobbin_url) ? screen.mobbin_url : undefined })) });
export function findCodexBinary() {
  for (const path of [join(homedir(), '.local/bin/codex'), '/opt/homebrew/bin/codex', '/usr/local/bin/codex', '/Applications/Codex.app/Contents/Resources/codex',
    ...(process.env.PATH || '').split(':').filter(isAbsolute).map(dir => join(dir, 'codex'))]) {
    try { if (statSync(path).isFile()) { accessSync(path, constants.X_OK); return path; } } catch { /* try the next installation */ }
  }
  return null;
}

function bindArgs(action, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Invalid action fields.');
  if (!action.field) {
    if (Object.keys(args).length) throw new Error('This action takes no fields.');
    return action.args;
  }
  const { key, label, maxLength, pattern } = action.field;
  const value = args[key];
  if (Object.keys(args).length !== 1 || !Object.hasOwn(args, key) || typeof value !== 'string' ||
    !value.trim() || value.length > maxLength || !pattern.test(value.trim())) throw new Error('Check the ' + label + ' field.');
  return action.bind(value.trim());
}

function decodeResult(result) {
  let data = result.structuredContent;
  if (data?.isError || data?.is_error) throw new Error('The plugin declined this request.');
  const content = data?.content ?? result.content;
  if ((!data || Array.isArray(data.content)) && Array.isArray(content)) {
    for (const item of content) {
      if (item.type !== 'text') continue;
      try { return JSON.parse(item.text); } catch { /* another item may contain the data */ }
    }
  }
  return data;
}

// A dedicated stdio transport never accepts arbitrary requests from an HTTP caller.
async function withConnection(callback) {
  if (process.platform !== 'darwin') throw new Error('Open CloudHand on your Mac to use Codex connections.');
  const child = spawn(findCodexBinary() ?? 'codex', ['app-server', '--stdio'], { stdio: ['pipe', 'pipe', 'ignore'] });
  const lines = createInterface({ input: child.stdout });
  const pending = new Map();
  let sequence = 0;
  let closed;
  function stop(message) {
    closed = new Error(message);
    for (const waiter of pending.values()) waiter.reject(closed);
    pending.clear();
  }
  child.on('error', () => stop('The Codex CLI is unavailable on this Mac.'));
  child.on('exit', () => stop('The Codex connection closed.'));
  child.stdin.on('error', () => stop('The Codex connection closed.'));
  function send(body) { child.stdin.write(JSON.stringify(body) + '\n'); }
  lines.on('line', line => {
    let reply;
    try { reply = JSON.parse(line); } catch { return; }
    if (reply.method && reply.id !== undefined) {
      send({ id: reply.id, error: { code: -32601, message: 'Interactive requests are unsupported.' } });
      return;
    }
    const waiter = pending.get(reply.id);
    if (!waiter) return;
    pending.delete(reply.id);
    if (reply.error) waiter.reject(new Error('Codex could not complete this request. Check the plugin connection in Codex.'));
    else waiter.resolve(reply.result);
  });
  function call(method, params) {
    if (closed) return Promise.reject(closed);
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      pending.set(id, { resolve, reject });
      send({ id, method, params });
    });
  }
  const deadline = setTimeout(() => stop('Codex timed out. Try the connection again.'), 60000);
  try {
    await call('initialize', { clientInfo: { name: 'cloudhand', title: 'CloudHand', version: '0.1.0' }, capabilities: { experimentalApi: true } });
    send({ method: 'initialized' });
    const { thread } = await call('thread/start', { ephemeral: true, sandbox: 'read-only', approvalPolicy: 'never' });
    return await callback(call, thread.id);
  } finally {
    clearTimeout(deadline);
    lines.close();
    child.stdin.end();
    child.kill();
  }
}

export async function listConnectionTools() {
  return withConnection(async (call, threadId) => {
    const [catalog, installed] = await Promise.all([
      call('mcpServerStatus/list', { threadId, serverName: 'codex_apps', detail: 'toolsAndAuthOnly' }),
      call('plugin/installed', {}),
    ]);
    const tools = catalog.data.find(server => server.name === 'codex_apps')?.tools || {};
    const available = [...actions].filter(([, action]) => Object.hasOwn(tools, action.tool));
    const plugins = new Map();
    for (const market of installed.marketplaces) {
      for (const plugin of market.plugins) {
        if (plugin.installed) plugins.set(plugin.id, plugin.interface?.displayName || plugin.name);
      }
    }
    return { actions: available.map(([id, { label, field, requirement }]) => ({
      id, label, ...(requirement && { requirement }), ...(field && { field: { key: field.key, label: field.label, maxLength: field.maxLength } }),
    })), plugins: [...plugins.values()].sort() };
  });
}

export async function runConnectionTool(id, args = {}) {
  const action = actions.get(id);
  if (!action) throw new Error('Unknown connection action.');
  const values = bindArgs(action, args);
  return withConnection(async (call, threadId) => {
    const result = await call('mcpServer/tool/call', { threadId, server: 'codex_apps', tool: action.tool, arguments: values });
    if (result.isError) throw new Error(action.requirement || 'The plugin could not complete this request. Check its connection in Codex.');
    let rows;
    try { rows = action.rows(decodeResult(result)); } catch { /* unexpected connector response */ }
    if (!Array.isArray(rows)) throw new Error('CloudHand could not read the plugin response.');
    return { label: action.label, items: rows.slice(0, 100).filter(row => typeof row?.name === 'string').map(row => ({
      name: row.name.slice(0, 180), ...(id === 'mobbin-screens' && row.link && { link: row.link }), description: typeof row.description === 'string' ? row.description.slice(0, 350) : '',
    })) };
  });
}
