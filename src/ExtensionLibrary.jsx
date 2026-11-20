import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, BookOpen, Laptop, Plus, Puzzle, Search, Server, X } from 'lucide-react';
import ConnectionTools from './ConnectionTools.jsx';
import { codexModelId, codexModelLabel, runModelAvailable } from './macCodex.js';
import './extension-library.css';

function McpTool({ tool }) {
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState('');
  const [error, setError] = useState('');
  const fields = Object.entries(tool.inputSchema?.properties ?? {});
  const required = tool.inputSchema?.required ?? [];

  async function callTool(event) {
    event.preventDefault();
    if (pending) return;
    const form = new FormData(event.currentTarget);
    const values = Object.fromEntries(fields.map(([name, field]) => [
      name, field.type === 'number' ? Number(form.get(name)) : form.get(name),
    ]));
    setPending(true);
    setResult('');
    setError('');
    try {
      const response = await fetch('/api/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool.name, arguments: values } }),
        signal: AbortSignal.timeout(15000),
      });
      const data = await response.json();
      const output = data.result?.content?.filter(item => item.type === 'text').map(item => item.text).join('\n');
      if (!response.ok || data.error || data.result?.isError || !data.result) {
        throw new Error(data.error?.message || data.error || output || 'The tool could not finish. Try again.');
      }
      setResult(JSON.stringify(data.result.structuredContent, null, 2) || output || 'Finished.');
    } catch (error) {
      setError(error instanceof TypeError || error.name === 'TimeoutError' || error.name === 'SyntaxError'
        ? 'Could not reach this MCP tool. Try again.' : error.message);
    } finally {
      setPending(false);
    }
  }

  return <details className="ext-mcp-tool">
    <summary>{tool.title || tool.name}</summary>
    <p>{tool.description}</p>
    <form onSubmit={callTool}>
      {fields.map(([name, field]) => <label key={name}>{field.title || name}
        {Array.isArray(field.enum) ? <select name={name} required={required.includes(name)} defaultValue="">
          <option value="" disabled>Choose a unit</option>
          {field.enum.map(value => <option key={value} value={value}>{value}</option>)}
        </select> : field.type === 'number'
          ? <input name={name} type="number" step="any" min={field.minimum} max={field.maximum} required={required.includes(name)} />
          : <textarea name={name} rows={3} minLength={field.minLength} maxLength={field.maxLength} required={required.includes(name) && field.minLength > 0} />}
      </label>)}
      <button type="submit" className="plain-button" disabled={pending}>{pending ? 'Running…' : 'Run tool'}</button>
    </form>
    {error && <p className="form-error" role="alert">{error}</p>}
    {result && <output className="ext-mcp-result" aria-label="Tool result">{result}</output>}
  </details>;
}

function McpServers({ servers, error, retry, loading }) {
  return <div className="ext-actions ext-mcp">
    <p>Run a tool in this guest workspace. The result appears below the tool.</p>
    {error && <p role="alert">{error} <button type="button" className="text-button" onClick={retry}>Try again</button></p>}
    {loading && <p role="status">Loading MCP servers…</p>}
    {!loading && !error && !servers.length && <p>No MCP servers are available for this session.</p>}
    {servers.map(server => <section key={server.id}>
      <h3><Server size={16} aria-hidden="true" />{server.name}</h3>
      {server.status === 'connected' ? server.tools.map(tool => <McpTool key={tool.name} tool={tool} />) : <p>Connection unavailable.</p>}
    </section>)}
  </div>;
}

export default function ExtensionLibrary({ open, onClose, onSkill, onExample, runtime, mode, modelId }) {
  const dialog = useRef(null);
  const search = useRef(null);
  const [catalog, setCatalog] = useState(null);
  const [error, setError] = useState('');
  const [view, setView] = useState('Skills');
  const [query, setQuery] = useState('');
  const [plugin, setPlugin] = useState(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setError('');
    fetch('/api/extensions', { signal: controller.signal, cache: 'no-store' })
      .then(async response => {
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (!Array.isArray(data.skills) || !Array.isArray(data.plugins)) throw new Error();
        setCatalog(data);
      }).catch(() => { if (!controller.signal.aborted) setError('Could not load the library.'); });
    return () => controller.abort();
  }, [open, attempt]);
  useEffect(() => {
    if (open) { dialog.current?.showModal(); search.current?.focus(); }
    else if (dialog.current?.open) dialog.current.close();
  }, [open]);
  const plugins = catalog?.plugins || [];
  const skills = catalog?.skills || [];
  const mcpServers = catalog?.mcpServers || [];
  const searchTerm = query.trim().toLowerCase();
  const lookup = new Map(plugins.map(item => [item.id, item.name]));
  const rows = (view === 'Plugins' ? plugins : skills)
    .filter(item => (!plugin || item.pluginId === plugin.id) && [item.name, item.description, lookup.get(item.pluginId)]
      .some(value => value?.toLowerCase().includes(searchTerm)));
  function switchView(value) { setPlugin(null); setQuery(''); setView(value); }
  const mac = runtime?.hostRole === 'mac';
  const guest = runtime?.guestWorkspace;
  const tabs = { Skills: skills.length, Plugins: plugins.length, ...(guest && { MCP: mcpServers.length }), Actions: null };
  const nextMode = mode !== 'local' ? mode : runModelAvailable(runtime, modelId) ? 'cloud' : runtime?.privateModel ? 'private' : null;
  const codex = nextMode === 'cloud' && modelId === codexModelId;
  const canAttach = nextMode === 'private' ? runtime?.privateModel : nextMode === 'cloud' && runModelAvailable(runtime, modelId);
  const destination = nextMode === 'private' ? 'Apple on-device' : codex ? codexModelLabel : 'Akamai';
  return <dialog className="ext-library" ref={dialog} aria-labelledby="extensions-heading"
    onClose={onClose} onClick={event => { if (event.target === dialog.current) onClose(); }}>
    <div className="ext-shell">
      <header><div><Puzzle size={20} aria-hidden="true" /><h2 id="extensions-heading">Plugins &amp; skills</h2></div>
        <button type="button" className="icon-button" aria-label="Close library" onClick={onClose}><X size={19} /></button></header>
      <nav className="ext-tabs" aria-label="Library views">
        {Object.entries(tabs).map(([tab, count]) => <button type="button" key={tab} aria-pressed={view === tab} onClick={() => switchView(tab)}>
          {tab}{catalog && count !== null && <small>{count}</small>}</button>)}
      </nav>
      {view === 'MCP' ? <McpServers servers={mcpServers} error={error} retry={() => setAttempt(value => value + 1)} loading={!catalog && !error} />
      : view === 'Actions' ? <div className="ext-actions">
        <section><h3><Laptop size={18} /> Computer Use</h3><p>Choose a request to put it in chat. You can edit it before sending.</p>
          {(runtime?.guestWorkspace ? ['Calculate 27 × 14 in Calculator'] : mac ? ['Open Downloads in Finder', 'Create a TextEdit note: Ready for the demo'] : ['Open a cloud terminal', 'Show a cloud note: Ready for the demo']).map(example =>
            <button type="button" className="plain-button" key={example} onClick={() => onExample(example)}>{example}<ArrowRight size={14} /></button>)}
        </section>
        {runtime?.guestWorkspace ? null : mac ? <ConnectionTools localLogin={runtime?.localLogin} /> : <section><h3>Mac plugin connections</h3><p>Account-connected plugins run through Codex on your awake Mac.</p>
          {runtime?.peerUrl && <a href={runtime.peerUrl} target="_blank" rel="noreferrer">Open Mac workspace <ArrowRight size={13}/></a>}</section>}
      </div> : <>
        {plugin && <button className="ext-back" type="button" onClick={() => switchView('Plugins')}><ArrowLeft size={14}/> {plugin.name}</button>}
        <label className="ext-search"><Search size={16}/><input type="search" ref={search} aria-label="Search the library" placeholder={view === 'Skills' ? 'Find a skill…' : 'Find a plugin…'} value={query} onChange={e => setQuery(e.target.value)}/></label>
        <p className="ext-help">{view === 'Skills'
          ? (canAttach ? 'Choose instructions for your next message with ' + destination + '.' : 'Connect a model to use skill instructions in chat.')
          : guest ? 'Browse plugins available in this guest workspace.' : 'Browse your Codex plugins. Open Actions for connected tools.'}</p>
        <div className="ext-list">
          {error && <p role="alert">{error} <button className="text-button" onClick={() => setAttempt(attempt + 1)}>Try again</button></p>}
          {!catalog && !error && <p role="status">Loading library…</p>}
          {catalog && !rows.length && <p>{plugin && !query ? 'This plugin supplies native tools. Supported connections appear under Actions.' : 'No matches. Try a different name.'}</p>}
          {rows.map(item => <button type="button" key={item.id} className="ext-row"
            disabled={view === 'Skills' && (!item.available || !canAttach || (codex && !item.enabled))}
            onClick={() => {
              if (view === 'Skills') onSkill(item, nextMode);
              else if (item.mcpServerId) switchView('MCP');
              else if (/^(?:unified-)?computer-use@/.test(item.id)) switchView('Actions');
              else { setPlugin(item); setQuery(''); setView('Skills'); }
            }}>
            <span className="ext-symbol">{view === 'Skills' ? <BookOpen size={16}/> : <Puzzle size={16}/>}</span>
            <span className="ext-detail"><strong>{item.name}</strong><span>{item.description}</span>
              <small>{!item.enabled ? 'Disabled in Codex' : view === 'Plugins'
                ? item.toolCount ? `${item.toolCount} MCP tools` : item.skillCount ? `${item.skillCount} ${item.skillCount === 1 ? 'skill' : 'skills'}` : guest ? 'Computer use' : 'Native connection'
                : !item.available ? 'Instructions unavailable' : lookup.get(item.pluginId) || (guest ? 'Guest skill' : 'Personal skill')}</small></span>
            {view === 'Skills' ? <Plus size={16}/> : <ArrowRight size={16}/>}</button>)}
        </div>
      </>}
    </div>
  </dialog>;
}
