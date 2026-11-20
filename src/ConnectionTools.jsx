import { useState } from 'react';
import LocalLoginButton from './LocalLoginButton.jsx';
import './ConnectionTools.css';

async function request(path, body) {
  const response = await fetch('/api/connections/' + path, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'The local Codex connection is unavailable.');
  return data;
}

export default function ConnectionTools({ localLogin }) {
  const [catalog, setCatalog] = useState(null);
  const [result, setResult] = useState(null);
  const [selected, setSelected] = useState('');
  const [value, setValue] = useState('');
  const action = catalog?.actions.find(entry => entry.id === selected);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function load(id, args = {}) {
    if (busy) return;
    setBusy(true);
    setError('');
    setResult(null);
    try {
      if (id) setResult(await request('run', { id, args }));
      else {
        const data = await request('list', {});
        setCatalog(data);
        setSelected(data.actions[0]?.id || '');
        setValue('');
      }
    } catch (issue) { setError(issue.message); }
    finally { setBusy(false); }
  }
  return <section className="connection-tools" aria-label="Local Codex connections">
    <h3>Codex connections</h3>
    <p>Use plugins through Codex on this Mac.</p>
    {localLogin ? <LocalLoginButton target="codex">Open interactive Codex</LocalLoginButton>
      : <a href="http://127.0.0.1:4318/codex/" target="_blank" rel="noreferrer">Open interactive Codex ↗</a>}
    <p>Full plugin access uses your existing Codex account. Its token usage is separate from CloudHand chat.</p>
    <button disabled={busy} onClick={() => load()}>{catalog ? 'Refresh connections' : 'Show connections'}</button>
    {busy && <p role="status">Connecting to Codex…</p>}
    {error && <p role="alert">{error}</p>}
    {catalog && <>
      {catalog.actions.length > 0 && <form className="connection-actions" onSubmit={event => {
        event.preventDefault();
        if (action) load(action.id, action.field ? { [action.field.key]: value } : {});
      }}>
        <label>Available actions ({catalog.actions.length})
          <select value={selected} disabled={busy} onChange={event => {
            setSelected(event.target.value); setValue(''); setResult(null); setError('');
          }}>{catalog.actions.map(entry => <option key={entry.id} value={entry.id}>{entry.label}</option>)}</select>
        </label>
        {action?.requirement && <p>{action.requirement}</p>}
        {action?.field && <label>{action.field.label}
          <input required disabled={busy} maxLength={action.field.maxLength} value={value}
            onChange={event => setValue(event.target.value)} autoComplete="off" /></label>}
        <button type="submit" disabled={busy || !action || (action.field && !value.trim())}>Run action</button>
      </form>}
      {!catalog.actions.length && <p>No supported actions are available through this connection.</p>}
      <details><summary>Installed plugins ({catalog.plugins.length})</summary>
        <p>Open Codex for additional plugin actions.</p><ul>{catalog.plugins.map(name => <li key={name}>{name}</li>)}</ul></details>
    </>}
    {result && <div role="status"><h4>{result.label}</h4>
      {result.items.length ? <ul>{result.items.map((item, i) => <li key={i}>{item.link ? <a href={item.link} target="_blank" rel="noreferrer">{item.name}</a> : <strong>{item.name}</strong>}{item.description && ' — ' + item.description}</li>)}</ul> : <p>No items found.</p>}
    </div>}
  </section>;
}
