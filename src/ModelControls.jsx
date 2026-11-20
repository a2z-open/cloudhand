import React, { useEffect, useRef, useState } from 'react';
import { ChartNoAxesColumn, ChevronDown } from 'lucide-react';
import { codexModelId, codexModelLabel, runModelAvailable } from './macCodex.js';
import './ModelControls.css';

const preferencesKey = 'cloudhand.model-preferences.v1';
const number = new Intl.NumberFormat();

export function useModelChoice(runtime, taskId, runs) {
  const [preferences, setPreferences] = useState(() => {
    try { return JSON.parse(localStorage.getItem(preferencesKey)) || {}; }
    catch { return {}; }
  });
  const scope = taskId || 'workspace';
  const previous = taskId && runs.find(run => run.taskId === taskId && !run.tool && run.modelId);
  const models = (runtime?.models ?? []).filter(item => !previous || (item.id === codexModelId) === (previous.modelId === codexModelId));
  if (!models.length && previous?.modelId === codexModelId) models.push({ id: codexModelId, label: codexModelLabel });
  const saved = preferences[scope] || previous || preferences.workspace;
  const model = models.find(item => item.id === saved?.modelId)
    || models.find(item => item.id === codexModelId && runModelAvailable(runtime, item.id))
    || models.find(item => item.id === runtime?.defaultModel) || models[0];
  const efforts = model?.efforts ?? [];
  const effort = efforts.includes(saved?.effort) ? saved.effort : model?.defaultEffort || efforts[0];
  function choose(modelId, nextEffort) {
    const next = { ...preferences, [scope]: { modelId, effort: nextEffort } };
    setPreferences(next);
    try { localStorage.setItem(preferencesKey, JSON.stringify(next)); }
    catch { /* Retain the selection in memory. */ }
  }
  return { models, model, efforts, effort, choose };
}

function counter(value) {
  if (!value || !Number.isFinite(value.total) || (value.unreported > 0 && !value.reported)) return 'Unavailable';
  return number.format(value.total) + (value.unreported > 0 ? '+' : '');
}

function privateTokens(tasks, activeTaskId) {
  const totals = { session: { total: 0, reported: 0, unreported: 0 }, overall: { total: 0, reported: 0, unreported: 0 } };
  for (const task of tasks) {
    if (task.mode !== 'private') continue;
    for (const message of task.messages) {
      if (message.role !== 'assistant' || message.computerRequest || message.resultStatus !== 'complete') continue;
      for (const bucket of task.id === activeTaskId ? [totals.overall, totals.session] : [totals.overall]) {
        if (Number.isSafeInteger(message.transcriptTokens) && message.transcriptTokens >= 0) {
          bucket.reported++;
          bucket.total += message.transcriptTokens;
        } else bucket.unreported++;
      }
    }
  }
  return totals;
}

export function ModelControls({ choice, mode, disabled, locked, runtime, onMode, onChange }) {
  const { models, model, efforts, effort } = choice;
  const hosted = mode === 'cloud';
  const cloudOptions = hosted || !locked;
  const privateOptions = mode === 'private' || (!locked && runtime?.privateModel);
  const value = hosted ? model?.id ?? '' : mode;
  const hasModel = (cloudOptions && models.length > 0) || privateOptions;
  const codex = hosted && model?.id === codexModelId;
  const macCodex = models.find(item => item.id === codexModelId);
  const akamaiModels = models.filter(item => item.id !== codexModelId);
  return <div className="model-fields">
    <label className="model-field model-field--model"><span id="composer-model-label">Model</span><ChevronDown size={12} aria-hidden="true" />
      <select aria-labelledby="composer-model-label" value={value} disabled={disabled || !hasModel || (locked && mode === 'private')} onChange={event => {
        const selection = event.target.value;
        if (selection === 'private') {
          onMode('private');
          return;
        }
        const next = models.find(item => item.id === selection);
        if (!next) return;
        onChange(next.id, next.efforts?.includes(effort) ? effort : next.defaultEffort || next.efforts?.[0]);
        if (!hosted) onMode('cloud');
      }}>
        {mode === 'local' && <option value="local" disabled hidden>Browser-only tools</option>}
        {hosted && !model && <option value="" disabled>Akamai</option>}
        {cloudOptions && macCodex && <optgroup label="Codex"><option value={macCodex.id} disabled={!runModelAvailable(runtime, macCodex.id)}>{macCodex.label}</option></optgroup>}
        {cloudOptions && akamaiModels.length > 0 && <optgroup label="Akamai">
          {akamaiModels.map(item => <option key={item.id} value={item.id} disabled={!runtime?.configured}>{item.label}</option>)}
        </optgroup>}
        {privateOptions && <optgroup label="Apple on this Mac"><option value="private" disabled={!runtime?.privateModel}>Apple on-device</option></optgroup>}
      </select>
    </label>
    <label className="model-field model-field--reasoning"><span id="composer-reasoning-label">Reasoning</span><ChevronDown size={12} aria-hidden="true" />
      <select aria-labelledby="composer-reasoning-label" value={hosted ? effort || '' : ''} disabled={disabled || !runModelAvailable(runtime, model?.id) || !hosted || efforts.length < 2}
        onChange={event => onChange(model.id, event.target.value)}>
        {(!hosted || !efforts.length) && <option value="">{mode === 'private' ? 'Automatic' : '—'}</option>}
        {hosted && efforts.map(value => <option key={value} value={value}>
          {codex ? 'Automatic' : value === 'on' ? 'Think first' : value === 'off' ? 'Quick reply' : value.charAt(0).toUpperCase() + value.slice(1)}
        </option>)}
      </select>
    </label>
  </div>;
}

const emptyUsage = { total: 0, input: 0, output: 0, reported: 0, unreported: 0 };

export function TokenUsage({ usage, mode, tasks, activeTaskId }) {
  const wrapper = useRef(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    function outside(event) {
      if (!wrapper.current?.contains(event.target)) setOpen(false);
    }
    function escape(event) {
      if (event.key !== 'Escape') return;
      setOpen(false);
      wrapper.current?.querySelector('button')?.focus();
    }
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);
  const totals = mode === 'private' ? privateTokens(tasks, activeTaskId)
    : mode === 'cloud' ? { session: activeTaskId ? usage?.session : emptyUsage, overall: usage?.overall }
      : { session: emptyUsage, overall: emptyUsage };
  const hosted = mode === 'cloud';
  return <div className="token-meter" ref={wrapper}>
    <button type="button" className="composer-utility" aria-label="Token usage" title="Token usage"
      aria-expanded={open} aria-controls={open ? 'composer-token-usage' : undefined} onClick={() => setOpen(!open)}>
      <ChartNoAxesColumn size={17} /><span>Tokens</span>
    </button>
    {open && <section className="composer-popover token-popover" id="composer-token-usage" aria-label="Token usage details">
      <h2>{hosted ? 'Akamai token usage' : mode === 'private' ? 'Apple on-device tokens' : 'Browser-only tools'}</h2>
      <dl>{[['This chat', totals.session], ['Overall', totals.overall]].map(([label, item]) => <div key={label}>
        <dt>{label}</dt><dd>{counter(item)}</dd>
        {item?.reported > 0 && hosted && <dd className="token-breakdown">{number.format(item.input)} input · {number.format(item.output)} output</dd>}
        {item?.unreported > 0 && <dd className="token-breakdown">{number.format(item.unreported)} {hosted ? 'runs' : 'replies'} without usage</dd>}
      </div>)}</dl>
      {mode === 'private' && <p>Apple counts the transcript for each completed turn. Overall covers private chats saved in this browser.</p>}
      {mode === 'local' && <p>Browser-only tools use no model tokens.</p>}
    </section>}
  </div>;
}
