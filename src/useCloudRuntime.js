import { useCallback, useEffect, useRef, useState } from 'react';
import { codexModelId } from './macCodex.js';

export const runLabels = { queued: 'Queued', working: 'Running', paused: 'Paused', cancelled: 'Cancelled', complete: 'Complete', error: 'Error' };
export const requestId = () => crypto.randomUUID?.()
  ?? Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
export const runPending = run => ['queued', 'working', 'paused'].includes(run.status);

function runHeaders(modelId) {
  return { 'Content-Type': 'application/json', ...(modelId === codexModelId && { 'x-cloudhand-action': 'run-local-codex' }) };
}

export async function request(path, options) {
  const response = await fetch(path, { cache: 'no-store', signal: AbortSignal.timeout(12000), ...options });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    throw new Error(typeof data?.error === 'string' ? data.error : 'The cloud runtime is unavailable.');
  }
  return data;
}

export function useCloudRuntime() {
  const [runtime, setRuntime] = useState(null);
  const [runs, setRuns] = useState([]);
  const [error, setError] = useState('');
  const wake = useRef(null);
  const mutation = useRef(0);
  const channel = useRef(null);
  const refresh = useCallback(() => wake.current?.(true), []);

  useEffect(() => {
    let stopped = false;
    let busy = false;
    let queued = false;
    let forceMetadata = false;
    let timer;
    let etag;
    let metadataDue = 0;
    const probeUntil = Date.now() + 60000;
    let pending = false;
    let idleDelay = 2000;
    const visible = () => document.visibilityState !== 'hidden';

    async function poll(force = false) {
      forceMetadata ||= force;
      clearTimeout(timer);
      if (stopped || !visible()) return;
      if (busy) { queued = true; return; }
      busy = true;
      const generation = mutation.current;
      const readMetadata = forceMetadata || Date.now() >= metadataDue;
      forceMetadata = false;
      const history = async () => {
        const response = await fetch('/api/runs', {
          cache: 'no-store', signal: AbortSignal.timeout(12000),
          headers: etag ? { 'If-None-Match': etag } : {},
        });
        if (response.status === 304) return;
        if (!response.ok) throw new Error('Could not read run history.');
        const data = await response.json();
        if (!Array.isArray(data.runs)) throw new Error('Invalid run history.');
        if (stopped || generation !== mutation.current) return;
        etag = response.headers.get('etag');
        setRuns(data.runs);
        pending = data.runs.some(run => run.status === 'queued' || run.status === 'working');
        idleDelay = 2000;
      };
      const metadata = async () => {
        const value = await request('/api/runtime');
        if (stopped) return;
        setRuntime(value);
        const checkingMac = value.hostRole === 'mac' && !value.privateModel && Date.now() < probeUntil;
        metadataDue = Date.now() + (checkingMac ? 5000 : 60000);
      };
      const results = await Promise.allSettled([history(), ...(readMetadata ? [metadata()] : [])]);
      if (stopped) return;
      const failed = results.some(result => result.status === 'rejected');
      setError(failed ? 'Could not refresh computer status. CloudHand will try again.' : '');
      busy = false;
      if (queued) { queued = false; return poll(); }
      if (visible()) {
        idleDelay = Math.min(idleDelay * 2, 30000);
        const delay = failed ? 5000 : pending ? 1200 : idleDelay;
        timer = setTimeout(poll, failed ? delay : Math.min(delay, Math.max(1000, metadataDue - Date.now())));
      }
    }
    const resumed = () => { if (visible()) poll(true); else clearTimeout(timer); };
    wake.current = poll;
    const updates = typeof BroadcastChannel === 'function' ? new BroadcastChannel('cloudhand-run-updates') : null;
    channel.current = updates;
    if (updates) updates.onmessage = () => { mutation.current++; poll(); };
    poll();
    window.addEventListener('online', resumed);
    window.addEventListener('pageshow', resumed);
    document.addEventListener('visibilitychange', resumed);
    return () => {
      stopped = true;
      wake.current = null;
      channel.current = null;
      updates?.close();
      clearTimeout(timer);
      window.removeEventListener('online', resumed);
      window.removeEventListener('pageshow', resumed);
      document.removeEventListener('visibilitychange', resumed);
    };
  }, []);

  function historyChanged() {
    mutation.current++;
    channel.current?.postMessage('changed');
    wake.current?.();
  }

  async function submit(payload) {
    try {
      const run = await request('/api/runs', {
        method: 'POST', headers: runHeaders(payload.modelId), body: JSON.stringify(payload),
      });
      setRuns(previous => [run, ...previous.filter(item => item.id !== run.id)]);
      historyChanged();
      return { ok: true, run };
    } catch (error) {
      return { ok: false, error: error instanceof TypeError || error.name === 'TimeoutError' ? 'Could not reach the connected computer. Try again.' : error.message };
    }
  }

  async function search(query) {
    return request('/api/search-runs', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query }), signal: AbortSignal.timeout(25000),
    });
  }

  async function controlRun(id, action, modelId) {
    try {
      const run = await request(`/api/runs/${id}/control`, {
        method: 'POST', headers: runHeaders(modelId), body: JSON.stringify({ action }),
      });
      setRuns(previous => previous.map(item => item.id === id ? run : item));
    } catch (error) {
      throw new Error(error instanceof TypeError || error.name === 'TimeoutError'
        ? 'Could not confirm the change. Check the run status before trying again.' : error.message);
    } finally {
      historyChanged();
    }
  }

  async function privateReply(payload) {
    try {
      return await request('/api/private-chat', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload), signal: AbortSignal.timeout(130000),
      });
    } catch (error) {
      if (error.name === 'TimeoutError') throw new Error('The on-device model timed out. Send the prompt again to retry.');
      if (error instanceof TypeError) throw new Error('Could not reach the on-device model on this Mac.');
      throw error;
    }
  }

  async function openDraft(text) {
    const result = await request('/api/mac-draft', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }),
    });
    if (result.opened !== true) throw new Error('TextEdit could not open this reply.');
  }

  async function publishPage(runId) {
    const result = await request(`/api/runs/${runId}/publish`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    });
    if (typeof result.url !== 'string' || !/^https?:\/\//i.test(result.url)) {
      throw new Error('The computer did not return a published page address.');
    }
    historyChanged();
    return result.url;
  }

  return { runtime, runs, error, refresh, submit, search, privateReply, openDraft, publishPage, controlRun };
}

function runMessage(run, tools, thread) {
  const text = run.output || (['queued', 'working'].includes(run.status) ? runLabels[run.status] + '…' : runLabels[run.status]);
  if (run.tool) {
    return {
      id: run.id, role: 'tool', name: run.input, text, resultStatus: run.status,
    };
  }

  const match = run.modelId !== codexModelId && run.status === 'complete' && text.match(/(?:^|\n)[ \t]*\[\[tool:([a-z0-9-]+)\]\]\s*$/);
  const tool = match && tools.find(candidate => candidate.id === match[1]);
  const approvalId = 'proposal-' + run.id;
  return {
    id: run.id,
    role: 'assistant',
    resultStatus: run.status,
    cloudRunId: run.id,
    modelId: run.modelId,
    interrupted: run.interrupted,
    publishedUrl: run.publishedUrl,
    research: run.research,
    text: tool ? text.slice(0, match.index).trimEnd() : text,
    proposal: tool && !thread.some(candidate => candidate.clientRequestId === approvalId) ? {
      agent: run.agent, clientRequestId: approvalId, input: tool.label, taskId: run.taskId, tool: tool.id,
    } : null,
  };
}

export function cloudConversation(runs, id, tools = []) {
  if (!id) return null;
  const thread = runs.filter(run => run.taskId === id).reverse()
    .sort((first, second) => first.createdAt.localeCompare(second.createdAt));
  const firstPrompt = thread.find(run => !run.tool);
  if (!firstPrompt) return null;
  const latest = thread.at(-1);
  const title = firstPrompt.input.replace(/\s+/g, ' ').trim();
  return {
    id, title: title.length > 70 ? title.slice(0, 69) + '…' : title,
    agent: firstPrompt.agent, status: thread.find(runPending)?.status ?? latest.status, mode: 'cloud', modelId: firstPrompt.modelId,
    messages: thread.flatMap(run => {
      const reply = runMessage(run, tools, thread);
      reply.createdAt = run.createdAt;
      return run.tool ? [reply] : [
        { id: run.id + '-request', role: 'user', text: run.input, createdAt: run.createdAt, ...(run.attachments && { attachments: run.attachments }) },
        reply,
      ];
    }),
  };
}

export function recentTasks(tasks, runs) {
  const byId = new Map(tasks.map(task => [task.id, task]));
  // Runs arrive newest first. Keep the opening prompt and the latest activity.
  for (const run of [...runs].reverse()) {
    const prior = byId.get(run.taskId);
    if (!prior && run.tool) continue;
    const task = prior || { id: run.taskId, mode: 'cloud', agent: run.agent, title: run.input.slice(0, 70) };
    if (!task.updatedAt || task.updatedAt < run.createdAt) {
      byId.set(run.taskId, { ...task, updatedAt: run.createdAt, modelId: run.modelId || task.modelId });
    }
  }
  return [...byId.values()].sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
}

// Refresh accounting when a run settles, including runs from other sessions.
export function useTokenUsage(runs, taskId, online) {
  const [snapshot, setSnapshot] = useState(null);
  const revision = runs.filter(run => !runPending(run))
    .map(run => [run.id, run.status, run.usage?.total].join('/')).join(',');
  useEffect(() => {
    if (!online) return;
    let active = true;
    let retry;
    async function load() {
      try {
        const result = await request('/api/tokens' + (taskId ? '?taskId=' + encodeURIComponent(taskId) : ''));
        if (active) setSnapshot({ taskId, revision, result });
      } catch {
        if (active) {
          setSnapshot({ taskId, revision, result: null });
          retry = setTimeout(load, 15000);
        }
      }
    }
    load();
    return () => { active = false; clearTimeout(retry); };
  }, [revision, taskId, online]);
  return online && snapshot?.taskId === taskId && snapshot?.revision === revision ? snapshot.result : null;
}
