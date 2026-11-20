import React, { useId, useState } from 'react';
import { BookOpen, Cable, Plus, Puzzle, RefreshCw, Search, X } from 'lucide-react';

const views = [
  { id: 'skills', label: 'Skills', search: 'Search skills', empty: 'No skills found on this Mac.' },
  { id: 'plugins', label: 'Plugins', search: 'Search plugins', empty: 'No plugins installed on this Mac.' },
  { id: 'mcp', label: 'MCP', search: 'Search servers and tools', empty: 'No MCP servers configured on this Mac.' },
  { id: 'memory', label: 'Memory' },
];

const mcpStatus = {
  connected: ['Connected', 'positive'],
  ready: ['Ready', 'positive'],
  running: ['Running', 'positive'],
  configured: ['Configured', 'muted'],
  disabled: ['Disabled', 'muted'],
  starting: ['Starting', 'muted'],
  stopped: ['Stopped', 'muted'],
  authenticationRequired: ['Sign-in required', 'warning'],
  disconnected: ['Disconnected', 'warning'],
  failed: ['Failed', 'warning'],
  error: ['Error', 'warning'],
  unavailable: ['Unavailable', 'warning'],
  toolsUnavailable: ['Tools unavailable', 'warning'],
};

const catalogMessage = {
  partial: 'Some entries couldn’t be loaded.',
  fallback: 'Showing the Mac’s installed plugins. Live status is unavailable.',
  unavailable: 'Codex couldn’t load this inventory.',
};

function statusLabel(value) {
  if (!value) return 'Unknown';
  const words = String(value).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function Status({ label, tone }) {
  return <span className="browser-codex-library-status" data-tone={tone}>{label}</span>;
}

function SkillRow({ skill, pluginName, onSelectSkill }) {
  const descriptionId = useId();
  const selectable = skill.enabled && skill.available && skill.mention;
  const title = skill.displayName || skill.name;
  return <li>
    <button type="button" className="browser-codex-library-row" disabled={!selectable || !onSelectSkill}
      onClick={() => onSelectSkill(skill)} aria-label={selectable ? 'Add skill ' + title + ' to prompt' : undefined}
      aria-describedby={selectable && skill.description ? descriptionId : undefined}>
      <span className="browser-codex-library-icon"><BookOpen size={16} aria-hidden="true" /></span>
      <span className="browser-codex-library-details">
        <strong>{title}</strong>
        {skill.description && <span id={descriptionId}>{skill.description}</span>}
        {(skill.mention || pluginName) && <small>{[skill.mention, pluginName].filter(Boolean).join(' · ')}</small>}
      </span>
      {selectable
        ? <Plus size={16} aria-hidden="true" />
        : <Status label={!skill.enabled ? 'Disabled' : 'Unavailable'} tone="muted" />}
    </button>
  </li>;
}

function PluginRow({ plugin }) {
  const details = [
    plugin.marketplace,
    plugin.version && 'v' + plugin.version,
    plugin.skillCount > 0 && plugin.skillCount + (plugin.skillCount === 1 ? ' skill' : ' skills'),
  ].filter(Boolean);
  return <li className="browser-codex-library-row">
    <span className="browser-codex-library-icon"><Puzzle size={16} aria-hidden="true" /></span>
    <span className="browser-codex-library-details">
      <strong>{plugin.name}</strong>
      {plugin.description && <span>{plugin.description}</span>}
      {details.length > 0 && <small>{details.join(' · ')}</small>}
    </span>
    <Status label={plugin.enabled ? 'Enabled' : 'Disabled'} tone={plugin.enabled ? 'positive' : 'muted'} />
  </li>;
}

function McpRow({ server, pluginName }) {
  const [label, tone] = mcpStatus[server.status] || [statusLabel(server.status), 'muted'];
  const tools = server.tools || [];
  return <li>
    <div className="browser-codex-library-row">
      <span className="browser-codex-library-icon"><Cable size={16} aria-hidden="true" /></span>
      <span className="browser-codex-library-details">
        <strong>{server.name}</strong>
        {pluginName && <small>{pluginName}</small>}
      </span>
      <Status label={label} tone={tone} />
    </div>
    {tools.length > 0 && <details className="browser-codex-library-tools">
      <summary>{server.toolCount} {server.toolCount === 1 ? 'tool' : 'tools'}</summary>
      <ul>{tools.map(tool => <li key={tool.name}>
        <strong>{tool.name}</strong>
        {tool.description && <span>{tool.description}</span>}
      </li>)}</ul>
    </details>}
  </li>;
}

function MemoryView({ memory }) {
  if (typeof memory?.enabled !== 'boolean' || memory.status === 'unavailable') {
    return <p className="browser-codex-library-empty">Codex memory status is unavailable on this Mac.</p>;
  }
  const setting = value => typeof value === 'boolean' ? (value ? 'On' : 'Off') : null;
  const entries = [
    ['Memory', memory.enabled ? 'Enabled' : 'Disabled'],
    ['Read saved memories', setting(memory.readEnabled)],
    ['Generate memories', setting(memory.writeEnabled)],
    ['Memory mode', memory.pathway && statusLabel(memory.pathway)],
  ].filter(([, value]) => value);
  return <dl className="browser-codex-library-memory">{entries.map(([label, value]) =>
    <React.Fragment key={label}><dt>{label}</dt><dd>{value}</dd></React.Fragment>)}</dl>;
}

export function BrowserCodexLibrary({
  library, loading, error, onRefresh, onSelectSkill, onClose, tab, onTabChange,
  memory, memoryLoading, memoryError, onRefreshMemory,
}) {
  const headingId = useId();
  const [selectedTab, setSelectedTab] = useState('skills');
  const [query, setQuery] = useState('');
  const view = views.find(item => item.id === (tab ?? selectedTab)) || views[0];
  const collection = view.id === 'mcp' ? 'mcpServers' : view.id;
  const plugins = new Map((library?.plugins || []).map(plugin => [plugin.id, plugin.name]));
  const term = query.trim().toLowerCase();
  const items = (view.id === 'memory' ? [] : library?.[collection] || []).filter(item => {
    const values = [item.id, item.name, item.displayName, item.mention, item.description, item.marketplace,
      item.scope, plugins.get(item.pluginId), item.pluginId,
      ...(item.tools || []).flatMap(tool => [tool.name, tool.description])];
    return !term || values.some(value => value?.toLowerCase().includes(term));
  });
  const catalogStatus = library?.status?.[collection];
  const message = catalogMessage[catalogStatus];
  const memoryView = view.id === 'memory';
  const viewLoading = memoryView ? (memoryLoading ?? loading) : loading;
  const viewError = memoryView ? memoryError : error;
  const refresh = memoryView ? (onRefreshMemory || onRefresh) : onRefresh;
  const refreshLabel = memoryView ? 'Refresh Codex memory' : 'Refresh Codex library';

  function selectView(next) {
    if (view.id === next) return;
    setQuery('');
    setSelectedTab(next);
    onTabChange?.(next);
  }

  return <section className="browser-codex-library" aria-labelledby={headingId}>
    <header className="browser-codex-library-header">
      <h2 id={headingId}>Codex library</h2>
      <div className="browser-codex-library-actions">
        {refresh && <button type="button" className="icon-button" aria-label={refreshLabel}
          title={refreshLabel} onClick={refresh} disabled={viewLoading}>
          <RefreshCw size={16} aria-hidden="true" />
        </button>}
        {onClose && <button type="button" className="icon-button" aria-label="Close Codex library"
          title="Close Codex library" onClick={onClose}><X size={18} aria-hidden="true" /></button>}
      </div>
    </header>
    <nav className="browser-codex-library-tabs" aria-label="Codex library views">
      {views.map(item => <button type="button" key={item.id} aria-pressed={view.id === item.id}
        onClick={() => selectView(item.id)}>{item.label}</button>)}
    </nav>
    {view.search && <label className="browser-codex-library-search">
      <Search size={15} aria-hidden="true" />
      <input type="search" aria-label={view.search} placeholder={view.search} value={query}
        onChange={event => setQuery(event.target.value)} />
    </label>}
    <div className="browser-codex-library-body" aria-busy={Boolean(viewLoading)}>
      {viewError && <p className="browser-codex-library-error" role="alert">
        {typeof viewError === 'string' ? viewError : memoryView ? 'Couldn’t load Codex memory.' : 'Couldn’t load the Codex library.'}
      </p>}
      {memoryView && (memory || library?.memory
        ? <MemoryView memory={memory ?? library.memory} />
        : !viewError && (viewLoading
          ? <p className="browser-codex-library-empty" role="status">Loading Codex memory…</p>
          : <MemoryView />))}
      {!memoryView && !library && !error && <p className="browser-codex-library-empty" role="status">
        {loading ? 'Loading Codex library…' : 'Codex library is unavailable.'}
      </p>}
      {library && !memoryView && <>
        {message && <p className="browser-codex-library-empty" role="status">{message}</p>}
        {!items.length && catalogStatus !== 'unavailable' && <p className="browser-codex-library-empty" role="status">
          {term ? 'No matches.' : view.empty}
        </p>}
        {items.length > 0 && <ul className="browser-codex-library-list">
          {items.map(item => {
            if (view.id === 'skills') return <SkillRow key={item.id} skill={item}
              pluginName={plugins.get(item.pluginId)} onSelectSkill={onSelectSkill} />;
            if (view.id === 'plugins') return <PluginRow key={item.id} plugin={item} />;
            return <McpRow key={item.name} server={item} pluginName={plugins.get(item.pluginId)} />;
          })}
        </ul>}
      </>}
    </div>
  </section>;
}
