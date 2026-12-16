import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUp, BookOpen, Cloud, FolderOpen, List, Plus, RefreshCw, Shield, Square, Terminal, X,
} from 'lucide-react';
import Markdown from 'react-markdown';
import { BrowserCodexLibrary } from './BrowserCodexLibrary.jsx';
import './browser-codex.css';

const headers = { 'Content-Type': 'application/json', 'X-CloudHand-Action': 'web-codex' };
const approvalMethods = new Set(['item/commandExecution/requestApproval', 'item/fileChange/requestApproval']);

async function request(action, params = {}) {
  const response = await fetch(`/api/codex/${action}`, {
    method: 'POST', headers, body: JSON.stringify(params),
  });
  const value = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(value.error?.message || value.message || (typeof value.error === 'string' && value.error) || 'The Mac workspace is unavailable.');
  }
  return value;
}

async function subscribe(signal, onEvent, onOpen) {
  const response = await fetch('/api/codex/events', {
    method: 'POST', headers, body: '{}', signal,
  });
  if (!response.ok || !response.body) throw new Error('Could not connect to the Mac event stream.');
  onOpen();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let boundary;
      while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
        const event = buffer.slice(0, boundary.index);
        buffer = buffer.slice(boundary.index + boundary[0].length);
        const data = event.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart()).join('\n');
        if (data) onEvent(JSON.parse(data));
      }
    }
  } finally {
    reader.releaseLock();
  }
}

const isActive = (turn) => turn?.status === 'inProgress';
const turnIsComplete = (turn) => ['completed', 'failed', 'interrupted', 'cancelled'].includes(turn?.status);
const threadTitle = (thread) => thread?.name || thread?.preview || 'New thread';

function upsert(rows, value, merge) {
  if (!value?.id) return rows;
  const index = rows.findIndex((row) => row.id === value.id);
  if (index === -1) return [...rows, value];
  return rows.map((row, position) => position === index ? merge(row, value) : row);
}

function mergeTurn(left, right) {
  const items = (right.items || []).reduce((all, next) => upsert(all, next, (current, item) => ({ ...current, ...item })), left.items || []);
  const status = turnIsComplete(left) && !turnIsComplete(right) ? left.status : right.status ?? left.status;
  return { ...left, ...right, status, items };
}

const deltaItems = {
  'item/agentMessage/delta': ['agentMessage', 'text'],
  'item/reasoning/textDelta': ['reasoning', 'body'],
  'item/reasoning/summaryTextDelta': ['reasoning', 'body'],
  'item/plan/delta': ['plan', 'text'],
  'item/commandExecution/outputDelta': ['commandExecution', 'aggregatedOutput'],
  'item/fileChange/outputDelta': ['fileChange', 'output'],
};

function applyTurnEvent(turns, { method, params }) {
  if (method === 'turn/started' || method === 'turn/completed') {
    return upsert(turns, params.turn, mergeTurn);
  }
  const delta = deltaItems[method];
  const item = params.item || (delta && { id: params.itemId, type: delta[0] });
  if (!params.turnId || !item) return turns;
  const turn = turns.find(({ id }) => id === params.turnId) || { id: params.turnId, status: 'inProgress' };
  const items = upsert(turn.items || [], delta ? { ...item, [delta[1]]: params.delta || '' } : item, (current, next) => {
    if (delta) return { ...current, [delta[1]]: (current[delta[1]] || '') + next[delta[1]] };
    if (method === 'item/started') return { ...next, ...current };
    return { ...current, ...next };
  });
  return upsert(turns, { ...turn, items }, (_, value) => value);
}

function contextPercentage(usage) {
  const used = usage?.last?.totalTokens;
  const capacity = usage?.modelContextWindow;
  if (!Number.isFinite(used) || !Number.isFinite(capacity) || capacity <= 0) return null;
  return Math.max(0, Math.min(100, Math.round(100 * used / capacity)));
}

function contentText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((part) => typeof part === 'string' ? part : part.text || '').filter(Boolean).join('\n');
}

function Item({ item }) {
  const { type } = item;
  if (type === 'userMessage' || type === 'agentMessage' || type === 'plan') {
    const body = item.text || contentText(item.content);
    if (!body) return null;
    const label = type === 'userMessage' ? 'You' : type === 'plan' ? 'Plan' : 'Codex';
    return <article className="bc-message" data-kind={type === 'userMessage' ? 'user' : 'assistant'}>
      <div className="bc-message-label">{label}</div>
      <div className="bc-markdown"><Markdown skipHtml>{body}</Markdown></div>
    </article>;
  }
  let label;
  let body;
  switch (type) {
    case 'commandExecution':
      label = item.command ? `Ran ${item.command}` : 'Command';
      body = [item.aggregatedOutput, Number.isInteger(item.exitCode) ? `Exit code ${item.exitCode}` : ''].filter(Boolean).join('\n\n');
      break;
    case 'fileChange':
      label = 'File changes';
      body = [...(item.changes || []).map((change) => [change.path, change.diff].filter(Boolean).join('\n')), item.output].filter(Boolean).join('\n\n');
      break;
    case 'mcpToolCall':
      label = [item.server, item.tool].filter(Boolean).join(' / ') || 'MCP tool';
      body = item.error?.message || (item.result ? JSON.stringify(item.result, null, 2) : '');
      break;
    case 'reasoning':
      label = 'Reasoning summary';
      body = contentText(item.summary) || item.body;
      break;
    case 'webSearch':
      label = 'Web search';
      body = item.query;
      break;
    case 'contextCompaction':
      label = 'Context compacted';
      break;
    default:
      return null;
  }
  return <details className="bc-activity">
    <summary><Terminal size={14} aria-hidden="true" /> {label}{item.status === 'inProgress' && ' · In progress'}</summary>
    {body && <pre className="bc-activity-body">{body}</pre>}
  </details>;
}

const decisionLabels = { accept: 'Allow once', decline: 'Deny', cancel: 'Cancel turn' };

function Approval({ event, pending, onDecision }) {
  const { params, method } = event;
  const available = params.availableDecisions || Object.keys(decisionLabels);
  const network = params.networkApprovalContext;
  const details = [params.command, params.cwd, params.grantRoot, network?.host && [network.protocol, network.host].filter(Boolean).join(' · ')].filter(Boolean);
  const decisions = available.filter((decision) => Object.hasOwn(decisionLabels, decision));
  return <section className="bc-approval" aria-label="Codex approval required">
    <strong><Shield size={16} aria-hidden="true" /> {method.includes('commandExecution') ? 'Approve this command?' : 'Approve these file edits?'}</strong>
    {params.reason && <p>{params.reason}</p>}
    {params.kind && <p>{params.kind}</p>}
    {details.length > 0 && <pre className="bc-activity-body">{details.join('\n')}</pre>}
    <div className="bc-approval-actions">{decisions.map((decision) =>
      <button key={decision} className={decision === 'accept' ? 'bc-primary' : 'plain-button'} disabled={pending} onClick={() => onDecision(event.id, decision)}>
        {decisionLabels[decision]}
      </button>)}</div>
  </section>;
}

export default function BrowserCodex() {
  const [threads, setThreads] = useState([]);
  const [listCursor, setListCursor] = useState(null);
  const [thread, setThread] = useState(null);
  const [turns, setTurns] = useState([]);
  const [historyCursor, setHistoryCursor] = useState(null);
  const [usage, setUsage] = useState(null);
  const [draft, setDraft] = useState('');
  const [skill, setSkill] = useState(null);
  const [error, setError] = useState('');
  const [streamError, setStreamError] = useState('');
  const [connected, setConnected] = useState(false);
  const [pending, setPending] = useState('');
  const [approvals, setApprovals] = useState([]);
  const [responding, setResponding] = useState([]);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [library, setLibrary] = useState(null);
  const [libraryLoading, setLibraryLoading] = useState(false);
  const [libraryError, setLibraryError] = useState('');
  const [memory, setMemory] = useState(null);
  const [memoryLoading, setMemoryLoading] = useState(false);
  const [memoryError, setMemoryError] = useState('');
  const [reconnect, setReconnect] = useState(0);
  const threadId = useRef(null);
  const transcript = useRef(null);
  const textarea = useRef(null);
  const follow = useRef(true);
  const submitting = useRef(false);
  const needsResume = useRef(false);

  const activeTurn = turns.findLast(isActive);
  const context = contextPercentage(usage);

  const refreshThreads = useCallback(async (cursor) => {
    const result = await request('thread/list', cursor ? { cursor } : {});
    setThreads((current) => (result.data || []).reduce(
      (all, next) => upsert(all, next, (_, value) => value), cursor ? current : [],
    ));
    setListCursor(result.nextCursor || null);
  }, []);

  const installThread = useCallback((result) => {
    const { thread: selected, model, nextCursor, tokenUsage } = result;
    if (!selected?.id) throw new Error('Codex did not return a thread.');
    const changed = threadId.current !== selected.id;
    threadId.current = selected.id;
    follow.current = true;
    setThread({ ...selected, model: model || selected.model });
    setTurns((current) => {
      const page = selected.turns || [];
      // On a reconnect the resumed page is newer than local state: keep local order, let the server's fields win.
      return changed ? page : page.reduce((all, next) => upsert(all, next, mergeTurn), current);
    });
    setHistoryCursor(nextCursor || null);
    setUsage((current) => tokenUsage || (changed ? null : current));
    return selected.id;
  }, []);

  const handleEvent = useCallback((event) => {
    const { method, params = {} } = event;
    if (method === 'cloudhand/disconnected') return;
    if (approvalMethods.has(method) && event.id != null) {
      setApprovals((current) => upsert(current, { ...event, params }, (_, value) => value));
      return;
    }
    if (method === 'serverRequest/resolved' && params.requestId != null) {
      setApprovals((current) => current.filter((approval) => approval.id !== params.requestId));
      return;
    }
    if (method === 'thread/name/updated') {
      setThreads((current) => current.map((row) => row.id === params.threadId ? { ...row, name: params.threadName } : row));
      if (params.threadId === threadId.current) setThread((current) => ({ ...current, name: params.threadName }));
    }
    if (!params.threadId || params.threadId !== threadId.current) return;
    if (method === 'thread/tokenUsage/updated') setUsage(params.tokenUsage);
    if (method === 'turn/completed' && params.turn?.id) {
      setApprovals((current) => current.filter(({ params: approval }) => approval.turnId !== params.turn.id));
      const selected = params.threadId;
      void request('thread/read', { threadId: selected }).then(({ thread: latest }) => {
        if (selected !== threadId.current || !latest) return;
        setThread((current) => ({ ...current, name: latest.name, preview: latest.preview }));
        setTurns((current) => (latest.turns || []).reduce((all, next) => upsert(all, next, mergeTurn), current));
      }).catch((failure) => {
        if (selected === threadId.current) setError(failure.message);
      });
    }
    setTurns((current) => applyTurnEvent(current, { ...event, params }));
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const onOpen = () => {
      setConnected(true);
      setStreamError('');
      void refreshThreads().catch((failure) => {
        if (!controller.signal.aborted) setError(failure.message);
      });
      if (needsResume.current && threadId.current) {
        const selected = threadId.current;
        void request('thread/resume', { threadId: selected }).then((result) => {
          if (!controller.signal.aborted && selected === threadId.current) {
            installThread(result);
            needsResume.current = false;
          }
        }).catch((failure) => {
          if (!controller.signal.aborted) setError(failure.message);
        });
      }
    };
    subscribe(controller.signal, handleEvent, onOpen)
      .then(() => { throw new Error('The Mac connection closed.'); })
      .catch((failure) => {
        if (controller.signal.aborted) return;
        needsResume.current = true;
        setConnected(false);
        setApprovals([]);
        setStreamError(failure.message);
      });
    return () => controller.abort();
  }, [reconnect, refreshThreads, handleEvent, installThread]);

  useEffect(() => {
    if (follow.current && transcript.current) transcript.current.scrollTop = transcript.current.scrollHeight;
  }, [turns, approvals, pending]);

  async function selectThread(id) {
    if (submitting.current || pending || id === threadId.current) return;
    setPending('opening');
    setError('');
    try {
      installThread(await request('thread/resume', { threadId: id }));
      setSidebarOpen(false);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setPending('');
    }
  }

  function newThread() {
    if (submitting.current || pending) return;
    threadId.current = null;
    setThread(null);
    setTurns([]);
    setHistoryCursor(null);
    setUsage(null);
    setDraft('');
    setSkill(null);
    setError('');
    setSidebarOpen(false);
    textarea.current?.focus();
  }

  async function loadHistory() {
    if (pending || !historyCursor || !threadId.current) return;
    follow.current = false;
    setPending('history');
    setError('');
    const pane = transcript.current;
    const height = pane?.scrollHeight;
    const offset = pane?.scrollTop;
    try {
      const result = await request('thread/read', { threadId: threadId.current, cursor: historyCursor });
      const page = result.thread?.turns || [];
      setTurns((current) => current.reduce((all, next) => upsert(all, next, mergeTurn), page));
      setHistoryCursor(result.nextCursor || null);
      if (pane) requestAnimationFrame(() => { pane.scrollTop = offset + pane.scrollHeight - height; });
    } catch (failure) {
      setError(failure.message);
    } finally {
      setPending('');
    }
  }

  async function send(event) {
    event.preventDefault();
    const message = draft.trim();
    if (!message || !connected || submitting.current || pending || activeTurn) return;
    submitting.current = true;
    setPending('sending');
    setError('');
    follow.current = true;
    try {
      const id = threadId.current || installThread(await request('thread/start'));
      const result = await request('turn/start', {
        threadId: id,
        message,
        ...(skill && { selectedSkillIds: [skill.id] }),
      });
      setTurns((current) => upsert(current, result.turn, (existing, incoming) => mergeTurn(incoming, existing)));
      setDraft('');
      setSkill(null);
      void refreshThreads().catch((failure) => setError(failure.message));
    } catch (failure) {
      setError(failure.message);
    } finally {
      setPending('');
      submitting.current = false;
    }
  }

  async function stopTurn() {
    if (!activeTurn || pending) return;
    setPending('stopping');
    setError('');
    try {
      await request('turn/interrupt', { threadId: thread.id, turnId: activeTurn.id });
    } catch (failure) {
      setError(failure.message);
    } finally {
      setPending('');
    }
  }

  async function answerApproval(id, decision) {
    setResponding((current) => [...current, id]);
    setError('');
    try {
      await request('approval', { id, decision });
      setApprovals((current) => current.filter((approval) => approval.id !== id));
    } catch (failure) {
      setError(failure.message);
    } finally {
      setResponding((current) => current.filter((value) => value !== id));
    }
  }

  async function refreshLibrary() {
    setLibraryLoading(true);
    setLibraryError('');
    try {
      setLibrary(await request('library', threadId.current ? { threadId: threadId.current } : {}));
    } catch (failure) {
      setLibraryError(failure.message);
    } finally {
      setLibraryLoading(false);
    }
  }

  async function refreshMemory() {
    setMemoryLoading(true);
    setMemoryError('');
    try {
      setMemory(await request('memory'));
    } catch (failure) {
      setMemoryError(failure.message);
    } finally {
      setMemoryLoading(false);
    }
  }

  function toggleLibrary() {
    if (!libraryOpen && !library && !libraryLoading) void refreshLibrary();
    if (!libraryOpen && !memory && !memoryLoading) void refreshMemory();
    setLibraryOpen(!libraryOpen);
  }

  function selectSkill(selected) {
    setSkill(selected);
    setLibraryOpen(false);
    textarea.current?.focus();
  }

  const threadApprovals = approvals.filter(({ params }) => params.threadId === thread?.id);
  const unreadApprovals = approvals.length - threadApprovals.length;

  return <div className="browser-codex">
    <header className="bc-topbar">
      <button className="bc-icon-button bc-mobile-only" aria-label="Toggle threads" aria-expanded={sidebarOpen} aria-controls="bc-sidebar" onClick={() => setSidebarOpen(!sidebarOpen)}><List size={19} /></button>
      <div className="bc-brand"><Cloud size={23} aria-hidden="true" /><span>CloudHand</span><span>Codex</span></div>
      <div className="bc-top-actions">
        <span className="bc-connection" role="status" data-connected={connected}>{connected ? 'Mac connected' : streamError ? 'Disconnected' : 'Connecting to Mac'}</span>
        <button className="bc-icon-button" onClick={toggleLibrary} aria-expanded={libraryOpen} aria-controls="bc-library" title="Open library">
          <BookOpen size={17} aria-hidden="true" /> <span>Library</span>
        </button>
      </div>
    </header>

    <div className="bc-layout" data-library-open={libraryOpen}>
      <aside className="bc-sidebar" id="bc-sidebar" data-open={sidebarOpen} aria-label="Codex threads">
        <div className="bc-sidebar-header">
          <h2>Threads{unreadApprovals > 0 && <span className="bc-sr-only">, approvals waiting</span>}</h2>
          <button className="bc-icon-button" aria-label="Refresh threads" title="Refresh threads" disabled={!connected} onClick={() => void refreshThreads().catch((failure) => setError(failure.message))}>
            <RefreshCw size={15} />
          </button>
        </div>
        <button className="bc-new-thread" onClick={newThread} disabled={Boolean(pending)}><Plus size={17} aria-hidden="true" /> New thread</button>
        <nav className="bc-thread-list" aria-label="Thread history">
          {!threads.length && <p>{connected ? 'No threads yet.' : 'Thread history loads from your Mac.'}</p>}
          {threads.map((row) => <button
            key={row.id} className="bc-thread-button" aria-current={thread?.id === row.id ? 'page' : undefined}
            onClick={() => void selectThread(row.id)} disabled={!connected || Boolean(pending)}
          >
            <span className="bc-thread-title">{threadTitle(row)}</span>
            {(row.cwd || approvals.some(({ params }) => params.threadId === row.id)) &&
              <span className="bc-thread-meta">{approvals.some(({ params }) => params.threadId === row.id) ? 'Approval needed' : row.cwd.split('/').filter(Boolean).at(-1)}</span>}
          </button>)}
          {listCursor && <button className="plain-button" disabled={!connected} onClick={() => void refreshThreads(listCursor).catch((failure) => setError(failure.message))}>More threads</button>}
        </nav>
      </aside>

      <main className="bc-main">
        <header className="bc-conversation-header">
          <div className="bc-heading"><h1>{threadTitle(thread)}</h1>
            {thread?.cwd && <span className="bc-meta" title={thread.cwd}><FolderOpen size={15} aria-hidden="true" /><span>{thread.cwd}</span></span>}
          </div>
          {context != null && <div className="bc-context" title="Context window used"><meter min={0} max={100} value={context} aria-label="Context window used" /> {context}% context</div>}
        </header>

        <div className="bc-transcript" ref={transcript} onScroll={(event) => {
          const pane = event.currentTarget;
          follow.current = pane.scrollHeight - pane.clientHeight - pane.scrollTop < 140;
        }}>
          {historyCursor && <button className="plain-button" onClick={loadHistory} disabled={Boolean(pending) || !connected}>{pending === 'history' ? 'Loading…' : 'Load earlier messages'}</button>}
          {!turns.length && !threadApprovals.length && pending !== 'sending' && <div className="bc-empty">
            <span className="bc-empty-icon"><Terminal size={25} aria-hidden="true" /></span>
            <h2>{pending === 'opening' ? 'Opening thread…' : 'Work with Codex'}</h2>
            <p>{thread ? 'Send a message to continue this thread.' : 'Start a task on your Mac, or pick up a thread from history.'}</p>
          </div>}
          {turns.map((turn) => <div key={turn.id} className="bc-turn">
            {(turn.items || []).map((item) => <Item key={item.id} item={item} />)}
            {turn.status === 'failed' && <p className="bc-notice">{turn.error?.message || 'This turn failed.'}</p>}
            {turn.status === 'interrupted' && <p className="bc-notice">Turn stopped.</p>}
          </div>)}
          {threadApprovals.map((event) => <Approval key={event.id} event={event} pending={responding.includes(event.id)} onDecision={answerApproval} />)}
          {(activeTurn || pending === 'sending') && <p className="bc-notice" role="status">{threadApprovals.length ? 'Waiting for approval' : 'Codex is working…'}</p>}
        </div>

        <div className="bc-composer-wrap">
          {streamError && <div className="bc-notice" role="alert">{streamError} <button className="plain-button" onClick={() => { setStreamError(''); setReconnect((count) => count + 1); }}>Reconnect</button></div>}
          {error && <div className="bc-notice" role="alert">{error} <button className="bc-icon-button" aria-label="Dismiss error" onClick={() => setError('')}><X size={15} /></button></div>}
          <form className="bc-composer" onSubmit={send}>
            <label htmlFor="bc-draft" className="bc-sr-only">Message Codex on your Mac</label>
            <textarea ref={textarea} id="bc-draft" value={draft} onChange={(event) => setDraft(event.target.value)} rows={3}
              placeholder="Message Codex"
              readOnly={pending === 'sending'}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) event.currentTarget.form.requestSubmit();
              }}
            />
            <div className="bc-composer-actions">
              <div className="bc-composer-meta">
                {thread?.model && <span>{thread.model}</span>}
                {skill && <button type="button" className="plain-button" aria-label={`Remove skill ${skill.name}`} onClick={() => setSkill(null)}>
                  <BookOpen size={14} aria-hidden="true" /> {skill.name} <X size={13} aria-hidden="true" />
                </button>}
              </div>
              {activeTurn
                ? <button type="button" className="bc-primary" disabled={Boolean(pending) || !connected} onClick={stopTurn} aria-label="Stop turn" title="Stop turn"><Square size={15} /></button>
                : <button type="submit" className="bc-primary" disabled={!draft.trim() || !connected || Boolean(pending)} aria-label="Send message" title="Send message (⌘/Ctrl + Enter)"><ArrowUp size={19} /></button>}
            </div>
          </form>
        </div>
      </main>
      {libraryOpen && <aside className="bc-library-panel" id="bc-library" aria-label="Mac Codex library">
        <div className="bc-library-heading"><h2>Library</h2><button className="bc-icon-button" onClick={toggleLibrary} aria-label="Close library"><X size={17} /></button></div>
        <BrowserCodexLibrary library={library} loading={libraryLoading} error={libraryError}
          onRefresh={refreshLibrary} onSelectSkill={selectSkill}
          memory={memory} memoryLoading={memoryLoading} memoryError={memoryError} onRefreshMemory={refreshMemory} />
      </aside>}
    </div>
  </div>;
}
