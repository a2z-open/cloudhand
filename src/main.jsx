import ExtensionLibrary from './ExtensionLibrary.jsx';
import BrowserCodex from './BrowserCodex.jsx';
import JudgeMemory from './JudgeMemory.jsx';
import { Composer } from './Composer.jsx';
import { chatBodyLimit, cloudFileError, isScreenshot, readCloudFiles, readScreenshot, screenshotChatBodyLimit } from './composerFiles.js';
import { useModelChoice } from './ModelControls.jsx';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import { createRoot } from 'react-dom/client';
import {
  ArrowDownToLine, ArrowRight, Check, ChevronDown, Ellipsis,
  File, History, House, Image, Laptop, Monitor, Notebook, PanelLeftClose, Pause, Play, Plus, Users, X,
} from 'lucide-react';
import { Bot, CloudMark } from './Bot.jsx';
import Companion from './Companion.jsx';
import SkyScene from './SkyScene.jsx';
import ComputerPanel, { downloadArtifact } from './ComputerPanel.jsx';
import { looksLikeComputerRequest, macWorkspaceDraft, macWorkspaceLink, macWorkspaceUrl } from './computerIntent.js';
import { codexModelId, codexModelLabel, previewsComputerAction, runModelAvailable } from './macCodex.js';
import { ComputerTurn, computerPost } from './ComputerTurn.jsx';
import { HandoffDestination, ReplyDeliveries, SharedLaptopFiles } from './Handoff.jsx';
import { LaptopActionTurn } from './LaptopAction.jsx';
import { laptopActionIntent, laptopActionStatus, newerLaptopActionState } from './laptopActions.js';
import { actionStatusQuestion, latestActionReceipt } from './actionReceipt.js';
import { useHandoff } from './useHandoff.js';
import { RunControls } from './RunControls.jsx';
import { useWorkspace } from './useWorkspace.js';
import { maxAgentInstructions, readSkill } from './importSkill.js';
import { ResearchArtifact } from './ResearchArtifact.jsx';
import { canPublishPage, pageFromReply } from './publishPage.js';
import { cloudConversation, recentTasks, requestId, runLabels, runPending, useCloudRuntime, useTokenUsage } from './useCloudRuntime.js';
import './style.css';

const accents = ['#7768e8', '#4f8d76', '#ba6684', '#b47c45', '#5183b4', '#8a61ad'];
const codexWorkspaceUrl = new URL('/codex-workspace', macWorkspaceUrl);
const crewRoles = {
  cloudhand: 'Plan & organize',
  scout: 'Research & review',
  pixel: 'Design & build',
};

function Avatar({ agent, variant = 0, size = 'large' }) {
  return (
    <span className={`avatar avatar--${size}`} style={{ '--agent-color': agent?.accent || accents[0] }}>
      <Bot variant={variant} size={size === 'small' ? 18 : 31} />
    </span>
  );
}

function Crew({ agents, selected, choose, openAgents }) {
  const visible = agents.slice(0, 3);
  const chosen = agents.find(agent => agent.id === selected?.id);
  if (chosen && !visible.includes(chosen)) visible[visible.length - 1] = chosen;
  return (
    <section className="crew" aria-labelledby="crew-title">
      <div className="section-head">
        <h2 id="crew-title">Your crew</h2>
        <button type="button" className="text-button" onClick={openAgents}>Manage agents <ArrowRight size={15} /></button>
      </div>
      <div className="crew-grid">
        {visible.map(agent => (
          <button className="crew-card" type="button" key={agent.id} aria-pressed={selected?.id === agent.id} onClick={() => choose(agent.id)}>
            <Avatar agent={agent} variant={agents.indexOf(agent)} />
            <span className="crew-card-text">
              <strong>{agent.name}</strong>
              <span>{crewRoles[agent.id] || agent.description}</span>
            </span>
            {selected?.id === agent.id && <Check className="crew-check" size={13} aria-hidden="true" />}
          </button>
        ))}
      </div>
    </section>
  );
}

function AgentEditor({ agent, onSave, onCancel }) {
  const [name, setName] = useState(agent?.name || '');
  const [instructions, setInstructions] = useState(agent?.instructions || '');
  const [accent, setAccent] = useState(agent?.accent || accents[0]);
  const [error, setError] = useState('');
  const [importNotice, setImportNotice] = useState('');
  const skillInput = useRef(null);

  async function importFile(event) {
    const file = event.currentTarget.files[0];
    event.currentTarget.value = '';
    if (!file) return;
    setError('');
    setImportNotice('');
    try {
      const skill = await readSkill(file);
      setName(skill.name);
      setInstructions(skill.instructions);
      setImportNotice('Instructions imported. Review them before saving.');
    } catch (error) {
      setError(error.message || 'Could not read this skill.');
    }
  }
  return (
    <form className="agent-editor" onSubmit={event => {
      event.preventDefault();
      const result = onSave({ name, instructions, accent });
      if (!result.ok) setError(result.error);
    }}>
      <h2>{agent ? `Edit ${agent.name}` : 'Create an agent'}</h2>
      <div className="skill-import">
        <button className="plain-button" type="button" onClick={() => skillInput.current?.click()}>Import skill</button>
        <input ref={skillInput} className="sr-only" type="file" accept=".md,text/markdown" tabIndex={-1} aria-label="Skill file" onChange={importFile} />
        <small>Import instructions from a SKILL.md file.</small>
      </div>
      {importNotice && <p className="skill-notice" role="status">{importNotice}</p>}
      <label htmlFor="agent-name">Name</label>
      <input id="agent-name" value={name} onChange={event => setName(event.target.value)} required maxLength={40} autoFocus />
      <label htmlFor="agent-instructions">Instructions</label>
      <textarea id="agent-instructions" value={instructions} onChange={event => setInstructions(event.target.value)} placeholder="Describe the agent’s role and how it should work." required maxLength={maxAgentInstructions} rows={5} />
      <fieldset className="accent-picker">
        <legend>Avatar color</legend>
        {accents.map(color => (
          <label key={color} style={{ '--swatch': color }}><input type="radio" name="accent" value={color} checked={accent === color} onChange={() => setAccent(color)} aria-label={color} /><span /></label>
        ))}
      </fieldset>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="editor-actions">
        <button className="plain-button" type="button" onClick={onCancel}>Cancel</button>
        <button className="primary-button" type="submit">{agent ? 'Save changes' : 'Create agent'}</button>
      </div>
    </form>
  );
}

function Sidebar({ agents, tasks, activeTask, page, show, onClose, openWorkspace, openAgents, start, choose, motion }) {
  return (
    <>
      {show && <button type="button" className="sidebar-backdrop" aria-label="Close navigation" onClick={onClose} />}
      <aside className={`sidebar ${show ? 'sidebar--open' : ''}`} role={show ? "dialog" : undefined} aria-modal={show || undefined} aria-label="Workspace navigation and history" id="navigation" hidden={!show}>
        <div className="wordmark"><span className="brand-icon"><CloudMark /></span> CloudHand
          <button className="icon-button sidebar-close" type="button" aria-label="Close navigation" onClick={onClose}><PanelLeftClose size={19} /></button>
        </div>
        <button className="new-task" type="button" onClick={start}><Plus size={17} /> New task</button>
        <nav aria-label="Workspace">
          <button type="button" aria-current={page === 'workspace' ? 'page' : undefined} onClick={openWorkspace}><House size={17} /> Workspace</button>
          <button type="button" aria-current={page === 'agents' ? 'page' : undefined} onClick={openAgents}><Users size={17} /> Agents</button>
        </nav>
        <div className="history">
          <h2>Recent tasks</h2>
          {tasks.length ? tasks.map(task => {
            const index = agents.findIndex(agent => agent.id === task.agentId || agent.name === task.agent?.name);
            const agent = agents[index] || task.agent;
            return (
              <button type="button" title={task.title} className={task.id === activeTask?.id && page === 'workspace' ? 'current-task' : ''} key={task.id} onClick={() => choose(task.id)}>
                <Avatar agent={agent} variant={Math.max(0, index)} size="small" />
                <span className="history-label"><span>{task.title}</span><small>{agent?.name || 'Agent'}{task.mode === 'private' && ' · Private AI'}{task.mode === 'cloud' && task.modelId && ` · ${task.modelId === codexModelId ? 'Mac Codex' : 'Akamai'}`}</small></span>
              </button>
            );
          }) : <p>Tasks you start will appear here.</p>}
        </div>
        <button type="button" className="sidebar-motion" onClick={motion.toggle}>
          {motion.paused ? <Play size={15} /> : <Pause size={15} />}
          {motion.paused ? 'Resume scene motion' : 'Pause scene motion'}
        </button>
      </aside>
    </>
  );
}

function TextEditAction({ text, openDraft }) {
  const [state, setState] = useState('idle');
  const [error, setError] = useState('');

  async function open() {
    if (state === 'working') return;
    setState('working');
    setError('');
    try {
      await openDraft(text);
      setState('complete');
    } catch (error) {
      setState('error');
      setError(error instanceof TypeError || error.name === 'TimeoutError'
        ? 'Could not reach TextEdit on this Mac. Try again.'
        : error.message);
    }
  }

  return (
    <div className="message-action">
      <button type="button" className="text-button" disabled={state === 'working'} onClick={open}>
        {state === 'working' ? 'Opening TextEdit…' : 'Open in TextEdit'}
      </button>
      {state === 'complete' && <span role="status">Opened in TextEdit.</span>}
      {error && <span className="form-error" role="alert">{error}</span>}
    </div>
  );
}

function PublishPageAction({ runId, publishPage, publishedUrl }) {
  const [pending, setPending] = useState(false);
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');

  async function publish() {
    if (pending) return;
    setPending(true);
    setError('');
    try {
      setUrl(await publishPage(runId));
    } catch (error) {
      setError(error instanceof TypeError || error.name === 'TimeoutError'
        ? 'Could not reach the workspace to publish this page. Try again.'
        : error.message);
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="message-action">
      {publishedUrl || url ? (
        <a className="text-button" href={publishedUrl || url} target="_blank" rel="noreferrer">Open published page</a>
      ) : (
        <button type="button" className="text-button" disabled={pending} onClick={publish}>
          {pending ? 'Publishing page…' : 'Publish page'}
        </button>
      )}
      <span className="message-action-note">Workspace login required.</span>
      {error && <span className="form-error" role="alert">{error}</span>}
    </div>
  );
}

function WebsiteReply({ text }) {
  const html = pageFromReply(text);
  const title = html?.match(/<title>\s*([^<]{1,120})\s*<\/title>/i)?.[1]?.trim() || 'Website';
  return (
    <div className="website-reply">
      <strong>{title}</strong>
      <details><summary>View HTML</summary><pre>{html}</pre></details>
    </div>
  );
}

const markdownParts = {
  img: ({ alt }) => alt || null,
  a: ({ href, children }) => /^(https?:\/\/|mailto:)/i.test(href || '')
    ? <a href={href} target="_blank" rel="noreferrer">{children}</a> : <span>{children}</span>,
};

function TaskFeed({ task, agent, variant, onNewTask, cloudHost, onApprove, onControlRun, openDraft, publishPage, updateComputer, desktopUrl, screenAvailable, handoff, onDestination, onManageHandoff }) {
  const end = useRef(null);
  const [approval, setApproval] = useState(null);
  const [approvalError, setApprovalError] = useState(null);

  async function approve(proposal) {
    if (approval) return;
    setApproval(proposal.clientRequestId);
    setApprovalError(null);
    const result = await onApprove(proposal);
    setApproval(null);
    if (!result.ok) setApprovalError({ id: proposal.clientRequestId, text: result.error });
  }
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'nearest' });
  }, [task.id, task.messages.length, task.status]);

  const latestProposal = task.messages.at(-1)?.computerProposal;
  const laptopTask = latestProposal?.type === 'laptop-action';
  const actionRecord = laptopTask && handoff.snapshot?.actions?.find(record => record.id === latestProposal.id);
  const actionDevice = laptopTask && handoff.snapshot?.devices?.find(device => device.id === (actionRecord?.deviceId ?? latestProposal.deviceId));
  const status = laptopTask ? laptopActionStatus(newerLaptopActionState(latestProposal.status, actionRecord?.state), actionDevice)
    : task.status === 'needs-runtime' ? 'Needs a live runtime' : runLabels[task.status];
  const taskRunner = laptopTask ? 'Paired laptop' : task.modelId === codexModelId ? codexModelLabel
    : task.mode === 'cloud' ? task.modelId ? 'Akamai model' : cloudHost
      : task.mode === 'private' ? 'Apple on-device · This Mac' : 'Browser helper';
  return (
    <section aria-label="Task conversation" className="task-feed">
      <div className="task-heading">
        <div className="task-title">
          <h1>{task.title}</h1>
        </div>
        <div className="task-heading-controls">
          <button type="button" className="plain-button thread-new-task" onClick={onNewTask}><Plus size={15} /> New task</button>
          {status && <details className="task-activity">
            <summary>Run details <ChevronDown size={14} /></summary>
            <p><strong>{status}</strong><span>{agent?.name} · {taskRunner}</span></p>
          </details>}
        </div>
      </div>
      <div className="messages" aria-live="polite">
        {task.messages.map(message => message.role === 'user' ? (
          <div className="user-message" key={message.id}>
            {message.text && <p>{message.text}</p>}
            {message.attachments?.map((file, index) => <span className="attachment" key={`${file.name}-${index}`}>
              {file.kind === 'image' ? <Image size={14} aria-hidden="true" /> : <File size={14} aria-hidden="true" />}{file.name}
            </span>)}
          </div>
        ) : message.role === 'tool' ? (
          <article className="agent-message conversation-tool" key={message.id}>
            <div className="message-byline"><Monitor size={18} /><strong>{message.name}</strong><span>{runLabels[message.resultStatus]} · {cloudHost}</span></div>
            <pre>{message.text}</pre>
          </article>
        ) : (
          <article className="agent-message" key={message.id}>
            <div className="message-byline"><Avatar agent={agent} variant={variant} size="small" /><strong>{agent?.name || 'Agent'}</strong></div>
            {task.mode === 'cloud' && publishPage && canPublishPage(message)
              ? <WebsiteReply text={message.text} />
              : message.text && <div className="reply-body"><Markdown components={markdownParts}>{message.text}</Markdown></div>}
            {message.research && <ResearchArtifact message={message} />}
            {message.cloudRunId && <RunControls runId={message.cloudRunId} status={message.resultStatus} interrupted={message.interrupted}
              codex={message.modelId === codexModelId} onControl={(id, action) => onControlRun(id, action, message.modelId)} />}
            {message.computerProposal && (message.computerProposal.type === 'laptop-action'
              ? <LaptopActionTurn proposal={message.computerProposal} handoff={handoff} update={value => updateComputer(task.id, value)} onManage={onManageHandoff} />
              : <ComputerTurn proposal={message.computerProposal} update={value => updateComputer(task.id, value)} desktopUrl={desktopUrl} screenAvailable={screenAvailable} />)}
            {message.proposal && (
              <div className="conversation-proposal">
                <button type="button" className="plain-button" disabled={Boolean(approval) || runPending(task)} onClick={() => approve(message.proposal)}>
                  {approval === message.proposal.clientRequestId ? 'Starting…' : `Run ${message.proposal.input} on ${cloudHost}`}
                </button>
                {approvalError?.id === message.proposal.clientRequestId && <p className="form-error" role="alert">{approvalError.text}</p>}
              </div>
            )}
            {message.artifact && (
              <div className="artifact">
                <div><File size={17} /><span>{message.artifact.name}</span><button type="button" className="icon-button" title="Download result" aria-label="Download result" onClick={() => downloadArtifact(message.artifact)}><ArrowDownToLine size={18} /></button></div>
                <pre aria-label="Result preview">{message.artifact.content}</pre>
              </div>
            )}
            {message.resultStatus === 'complete' && message.text?.trim() && (openDraft || (handoff.enabled && message.cloudRunId)) &&
              <details className="reply-actions"><summary aria-label="Reply actions" title="Reply actions"><Ellipsis size={17} /></summary>
                {handoff.enabled && message.cloudRunId && <button type="button" className="text-button" onClick={() => onDestination(message.cloudRunId)}>Send to laptop</button>}
                {openDraft && <TextEditAction text={message.text} openDraft={openDraft} />}
              </details>}
            {handoff.enabled && message.cloudRunId && <ReplyDeliveries handoff={handoff} runId={message.cloudRunId} onManage={onManageHandoff} />}
            {task.mode === 'cloud' && publishPage && canPublishPage(message)
              && <PublishPageAction runId={message.cloudRunId} publishPage={publishPage} publishedUrl={message.publishedUrl} />}
          </article>
        ))}
        <div ref={end} />
      </div>
    </section>
  );
}

const motionPreference = 'cloudhand.scene.paused';

function useSceneMotion() {
  const [paused, setPaused] = useState(() => {
    try { return localStorage.getItem(motionPreference) === 'true'; }
    catch { return false; }
  });
  const [reduced, setReduced] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => setReduced(media.matches);
    sync();
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, []);
  function toggle() {
    const next = !paused;
    setPaused(next);
    try { localStorage.setItem(motionPreference, String(next)); }
    catch { /* The preference still applies for this session. */ }
  }
  return { paused: paused || reduced, toggle };
}

function App({ initialMacDraft }) {
  const store = useWorkspace();
  const motion = useSceneMotion();
  const cloud = useCloudRuntime();
  const handoff = useHandoff(cloud.runtime?.handoffs === true);
  const [computerView, setComputerView] = useState('computer');
  const [destination, setDestination] = useState(null);
  const [destinationDialog, setDestinationDialog] = useState(null);
  const [sharedFilesOpen, setSharedFilesOpen] = useState(false);
  const laptopFilesEnabled = handoff.enabled && cloud.runtime?.hostRole === 'linux' && cloud.runtime?.configured;
  const { agents, activeAgent: localAgent, tasks } = store;
  const [cloudTaskId, setCloudTaskId] = useState(() => {
    if (initialMacDraft) return null;
    try {
      const saved = sessionStorage.getItem('cloudhand.active-cloud-task');
      if (saved) return saved;
    } catch { /* Storage is optional. */ }
    return store.activeTask?.mode === 'cloud' ? store.activeTask.id : null;
  });
  const [mode, setMode] = useState(() => initialMacDraft || cloudTaskId || !store.activeTask ? 'cloud' : store.activeTask.mode ?? 'local');
  const preferredMode = useRef(mode);
  const defaultModePending = useRef(Boolean(initialMacDraft) || (!store.activeTask && !cloudTaskId));
  const historyTasks = useMemo(() => recentTasks(tasks, cloud.runs), [tasks, cloud.runs]);
  useEffect(() => {
    try {
      if (mode === 'cloud' && cloudTaskId) sessionStorage.setItem('cloudhand.active-cloud-task', cloudTaskId);
      else sessionStorage.removeItem('cloudhand.active-cloud-task');
    } catch { /* Refresh can still restore conversations through Recent tasks. */ }
  }, [cloudTaskId, mode]);
  const computerBusy = useRef(false);
  const [planning, setPlanning] = useState(false);
  const modelChoice = useModelChoice(cloud.runtime, cloudTaskId, cloud.runs);
  const cloudModelId = modelChoice.model?.id;
  const codex = mode === 'cloud' && cloudModelId === codexModelId;
  const modelReady = runModelAvailable(cloud.runtime, cloudModelId);
  const tokenUsage = useTokenUsage(cloud.runs, cloudTaskId, Boolean(!codex && cloud.runtime && !cloud.error));
  const [sendingCloud, setSendingCloud] = useState(false);
  const postingCloud = useRef(false);
  const cloudAttempt = useRef(null);
  const modelTask = cloudConversation(cloud.runs, cloudTaskId, cloud.runtime?.tools);
  const computerThread = tasks.find(task => task.mode === 'cloud' && task.id === cloudTaskId);
  const cloudTask = modelTask && computerThread ? { ...modelTask,
    messages: [...modelTask.messages, ...computerThread.messages].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  } : modelTask || computerThread;
  const cloudHost = cloud.runtime?.host || 'the connected computer';
  const savedTask = store.activeTask;
  const localTask = savedTask && (savedTask.mode ?? 'local') === mode ? savedTask : null;
  const activeTask = mode === 'cloud' ? cloudTask : localTask;
  const taskAgentIndex = activeTask ? agents.findIndex(agent => agent.id === activeTask.agentId || agent.name === activeTask.agent?.name) : -1;
  const activeAgent = cloudTask?.agent ?? localAgent;
  const [selectedSkill, setSelectedSkill] = useState(null);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const memoryDialog = useRef(null);
  const [page, setPage] = useState('workspace');
  const [sidebar, setSidebar] = useState(false);
  const [editor, setEditor] = useState(null);
  const [draft, setDraft] = useState(initialMacDraft);
  const [files, setFiles] = useState([]);
  const [error, setError] = useState('');
  const focusRef = useRef(null);
  const computer = useRef(null);
  const sidebarOpener = useRef(null);
  const draftVersion = useRef(0);
  const pairedLaptopAction = mode === 'cloud' && cloud.runtime?.hostRole === 'linux' && handoff.enabled && !cloud.runtime.guestWorkspace
    ? laptopActionIntent(draft) : null;
  const macWorkspaceHref = macWorkspaceLink(draft, cloud.runtime, {
    pairedAction: Boolean(pairedLaptopAction),
    screenshot: mode === 'cloud' && files.some(item => isScreenshot(item.file)),
  });

  useEffect(() => {
    if (initialMacDraft) {
      store.newTask();
      focusRef.current?.focus();
    }
  }, [initialMacDraft]);

  useEffect(() => {
    if (!sidebar) return;
    document.querySelector('.sidebar-close')?.focus();
    function escape(event) {
      if (event.key === 'Escape') closeSidebar();
    }
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [sidebar]);

  useEffect(() => {
    const runtime = cloud.runtime;
    if (!defaultModePending.current || activeTask || files.length || (!runtime && !cloud.error)) return;
    const defaultMode = runtime?.configured || runtime?.codexLocal ? 'cloud' : runtime?.privateModel ? 'private' : 'local';
    if (defaultMode === 'local' && draft && !runtime) return;
    if (defaultMode !== 'local' || draft) defaultModePending.current = false;
    preferredMode.current = defaultMode;
    setMode(defaultMode);
  }, [activeTask, draft, files.length, cloud.runtime, cloud.error]);

  function keepCurrentMode() {
    defaultModePending.current = false;
  }

  function openSidebar(event) {
    sidebarOpener.current = event.currentTarget;
    setSidebar(true);
  }

  function closeSidebar() {
    setSidebar(false);
    requestAnimationFrame(() => sidebarOpener.current?.focus());
  }

  function changeDraft(next) {
    if (mode !== 'cloud' || modelReady) keepCurrentMode();
    draftVersion.current++;
    cloudAttempt.current = null;
    setDraft(next);
    setError('');
  }

  function changeFiles(next) {
    keepCurrentMode();
    draftVersion.current++;
    cloudAttempt.current = null;
    setFiles(next);
    setError('');
  }

  function addFiles(selected, shared = false) {
    if (!selected.length || mode === 'private') return;
    if (files.some(item => item.mode !== mode || Boolean(item.codex) !== codex)) {
      const problem = 'Remove attachments from the previous model before adding files.';
      setError(problem);
      return problem;
    }
    if (mode === 'cloud') {
      const problem = cloudFileError([...files.map(item => item.file), ...selected], { textOnly: codex });
      if (problem) {
        setError(problem);
        return problem;
      }
    }
    changeFiles([...files, ...selected.map(file => ({ file, mode, shared, codex }))]);
  }

  function go(nextPage) {
    setPage(nextPage);
    if (sidebar) closeSidebar();
    setEditor(null);
  }
  function clearDraft({ keepSkill = false } = {}) {
    if (!keepSkill) setSelectedSkill(null);
    draftVersion.current++;
    cloudAttempt.current = null;
    setDraft('');
    setFiles([]);
    setDestination(null);
    setError('');
  }
  function start() {
    store.newTask();
    setMode(preferredMode.current);
    setCloudTaskId(null);
    clearDraft();
    go('workspace');
    requestAnimationFrame(() => focusRef.current?.focus());
  }
  function showTask(id) {
    keepCurrentMode();
    store.selectTask(id);
    const taskMode = historyTasks.find(task => task.id === id)?.mode ?? 'local';
    setCloudTaskId(taskMode === 'cloud' ? id : null);
    setMode(taskMode);
    clearDraft();
    go('workspace');
  }
  function showCloudTask(id) {
    keepCurrentMode();
    setCloudTaskId(id);
    setMode('cloud');
    clearDraft();
    go('workspace');
  }

  function changeMode(next) {
    keepCurrentMode();
    if (next === mode) return;
    draftVersion.current++;
    if (activeTask) store.newTask();
    if (next === 'local') setSelectedSkill(null);
    preferredMode.current = next;
    setMode(next);
    setCloudTaskId(null);
    cloudAttempt.current = null;
    setError('');
  }

  function chooseAgent(id) {
    if (id === activeAgent?.id) return;
    setCloudTaskId(null);
    cloudAttempt.current = null;
    store.selectAgent(id);
    if (!activeTask) store.newTask();
    else clearDraft();
  }

  function showComputer(view) {
    if (view) setComputerView(view);
    cloud.refresh();
    handoff.refresh();
    computer.current?.showModal();
  }

  function openLaptopPanel() {
    setDestinationDialog(null);
    requestAnimationFrame(() => showComputer('laptop'));
  }

  function changeDestination(next) {
    setDestination(next);
    cloudAttempt.current = null;
    draftVersion.current++;
    setError('');
  }

  async function submit(event) {
    event.preventDefault();
    if (macWorkspaceHref) return;
    if (/^\/(?:plugins|skills)$/i.test(draft.trim())) { changeDraft(''); setLibraryOpen(true); return; }
    if (computerBusy.current || postingCloud.current || (activeTask && runPending(activeTask))) return;
    const selectedFiles = files.map(item => item.file);
    const screenshot = mode === 'cloud' ? selectedFiles.find(isScreenshot) : undefined;
    if (!cloud.runtime && (looksLikeComputerRequest(draft) || laptopActionIntent(draft))) return;
    if (files.some(item => item.mode !== mode || Boolean(item.codex) !== codex)) {
      setError('Remove attachments added with another model, or switch back before sending.');
      return;
    }
    if (!selectedSkill && !files.length && activeTask && actionStatusQuestion(draft)) {
      const receipt = latestActionReceipt(activeTask.messages, handoff.snapshot);
      if (receipt) {
        store.addComputerTurn({ mode, input: draft, taskId: activeTask.id, reply: receipt });
        clearDraft();
        return;
      }
    }
    const laptopAction = pairedLaptopAction;
    if (laptopAction) {
      if (files.length) { setError('Remove the attachments to preview this laptop action.'); return; }
      const id = store.addComputerTurn({ mode, input: draft, taskId: activeTask?.id,
        proposal: { id: requestId(), type: 'laptop-action', ...(typeof laptopAction === 'string' ? { action: laptopAction } : laptopAction), status: 'pending' } });
      setCloudTaskId(id);
      clearDraft();
      return;
    }
    if (previewsComputerAction(draft, cloud.runtime?.hostRole, { codex, screenshot: Boolean(screenshot) })) {
      if (files.length) { setError('Remove the attachments to preview this computer action.'); return; }
      const input = draft;
      const currentVersion = draftVersion.current;
      computerBusy.current = true;
      setPlanning(true);
      let proposal;
      let issue;
      try {
        const previous = activeTask?.messages.findLast(message =>
          message.computerProposal?.action?.kind === 'ocu-scratchpad' && message.computerProposal.status === 'complete');
        proposal = await computerPost('plan', { input, previousActionId: previous?.computerProposal.id });
      } catch (reason) {
        issue = reason.message;
      } finally {
        computerBusy.current = false;
        setPlanning(false);
      }
      if (currentVersion !== draftVersion.current) return;
      const id = store.addComputerTurn({ mode, input, taskId: activeTask?.id, proposal, error: issue });
      if (mode === 'cloud') setCloudTaskId(id);
      clearDraft({ keepSkill: codex });
      return;
    }
    if (mode === 'cloud') {
      if (postingCloud.current || (cloudTask && runPending(cloudTask)) || (!draft.trim() && !screenshot) || !modelReady || (codex && screenshot)) return;
      if (!codex && destination && handoff.enabled && !handoff.snapshot?.devices?.some(device => device.id === destination.deviceId && !device.revoked && (!destination.openEditor || device.openEditor))) {
        setError('The selected laptop is unavailable. Choose a new result destination before sending.');
        return;
      }
      const version = draftVersion.current;
      postingCloud.current = true;
      setSendingCloud(true);
      setError('');
      let payload = cloudAttempt.current;
      let result;
      try {
        if (!payload) {
          const attachments = await readCloudFiles(selectedFiles);
          const image = screenshot ? await readScreenshot(screenshot) : undefined;
          if (version !== draftVersion.current) return;
          payload = {
            modelId: cloudModelId, effort: modelChoice.effort, skillId: selectedSkill?.id,
            clientRequestId: requestId(), taskId: cloudTaskId ?? requestId(),
            agent: { name: activeAgent.name, instructions: activeAgent.instructions }, input: draft.trim(),
            ...(attachments.length ? { attachments } : {}),
            ...(image && { image }),
            ...(!codex && handoff.enabled && destination ? { delivery: destination } : {}),
          };
          if (new TextEncoder().encode(JSON.stringify(payload)).length > (image ? screenshotChatBodyLimit : chatBodyLimit)) {
            throw new Error('Shorten the prompt or remove an attachment and try again.');
          }
          cloudAttempt.current = payload;
        }
        result = await cloud.submit(payload);
      } catch (reason) {
        if (version === draftVersion.current) setError(reason.message);
        return;
      } finally {
        postingCloud.current = false;
        setSendingCloud(false);
      }
      if (cloudAttempt.current !== payload) return;
      if (result.ok) {
        setCloudTaskId(result.run.taskId);
        if (payload.delivery) handoff.refresh();
        clearDraft();
        requestAnimationFrame(() => focusRef.current?.focus());
      } else {
        setError(result.error);
      }
      return;
    }
    if (mode === 'private' && (!cloud.runtime?.privateModel || !draft.trim() || files.length)) return;
    const current = store.getSnapshot().activeTask;
    if (((current?.mode ?? 'local') === mode && current?.status === 'working') || (!draft.trim() && !files.length)) return;
    clearDraft();
    const submittedVersion = draftVersion.current;
    const shouldRestoreFocus = !activeTask && document.activeElement === focusRef.current;
    const submission = mode === 'private' ? store.submitPrivate(draft, payload => cloud.privateReply({ ...payload, skillId: selectedSkill?.id })) : store.submit(draft, files.map(item => item.file));
    if (shouldRestoreFocus) requestAnimationFrame(() => focusRef.current?.focus());
    const result = await submission;
    if (!result.ok && submittedVersion === draftVersion.current) {
      setDraft(draft);
      setFiles(files);
      setError(result.error);
    }
  }
  const attention = files.length ? 'file' : draft.trim() ? 'writing' : 'idle';
  const destinationDevice = handoff.snapshot?.devices?.find(device => device.id === destination?.deviceId);
  const composer = <Composer
    destination={!codex && handoff.enabled && destination ? { name: destinationDevice?.name || 'laptop' } : null}
    openSharedFiles={!codex && laptopFilesEnabled ? () => setSharedFilesOpen(true) : undefined}
    openDestination={!codex && handoff.enabled ? () => setDestinationDialog({}) : undefined} selectedSkill={selectedSkill} onRemoveSkill={() => { setSelectedSkill(null); cloudAttempt.current = null; draftVersion.current++; }}
    onLibrary={() => setLibraryOpen(true)} onRecent={trigger => { sidebarOpener.current = trigger; setSidebar(true); }}
    model={{ choice: modelChoice, onChange: (modelId, effort) => {
      draftVersion.current++;
      cloudAttempt.current = null;
      if ((modelId === codexModelId) !== (cloudModelId === codexModelId)) setSelectedSkill(null);
      modelChoice.choose(modelId, effort);
      setError('');
    } }}
    tokens={{ tasks, activeTaskId: activeTask?.id, usage: tokenUsage }}
    draft={draft} setDraft={changeDraft} files={files} setFiles={changeFiles} onAddFiles={addFiles} macWorkspaceHref={macWorkspaceHref}
    pending={planning || (mode === 'cloud' ? sendingCloud || Boolean(cloudTask && runPending(cloudTask)) : activeTask?.status === 'working')}
    mode={mode} onMode={changeMode} locked={Boolean(cloudTask) || localTask?.mode === 'private'} runtime={cloud.runtime} cloudError={cloud.error}
    followUp={Boolean(activeTask)} error={error} focusRef={focusRef} submit={submit} />;

  return (
    <div className="app" data-motion={motion.paused ? 'off' : 'on'}>
      <SkyScene paused={motion.paused} />
      <Sidebar agents={agents} tasks={historyTasks} activeTask={activeTask} page={page} show={sidebar} onClose={closeSidebar} openWorkspace={() => go('workspace')} openAgents={() => go('agents')} start={start} choose={showTask} motion={motion} />
      <div className={`app-body app-body--${page === 'agents' ? 'agents' : activeTask ? 'conversation' : 'landing'}`} inert={sidebar}>
        <header className="topbar">
          <div className="header-start">
            <button type="button" className="header-brand" aria-label="CloudHand, start a new task" onClick={start}>
              <span className="brand-icon"><CloudMark /></span><span>CloudHand</span>
            </button>
          </div>
          <nav className="header-nav" aria-label="Main navigation">
            <button type="button" aria-current={page === 'workspace' ? 'page' : undefined} onClick={() => go('workspace')}>Workspace</button>
            <button type="button" aria-current={page === 'agents' ? 'page' : undefined} onClick={() => go('agents')}>Agents</button>
          </nav>
          <div className="header-end">
            <button type="button" className="details-button motion-toggle" aria-label={motion.paused ? 'Resume scene motion' : 'Pause scene motion'} onClick={motion.toggle}>
              {motion.paused ? <Play size={15} /> : <Pause size={15} />}
            </button>
            <button type="button" className="details-button computer-switch" aria-label={
              cloud.runtime?.hostRole === 'linux' ? 'Akamai computer settings' : cloud.runtime?.hostRole === 'mac' ? 'This Mac computer settings' : 'Computer settings'
            } aria-haspopup="dialog" onClick={() => showComputer()}>
              <Monitor size={16} /><span>{cloud.runtime?.hostRole === 'linux' ? <>Akamai<span className="computer-label-long"> computer</span></> : cloud.runtime?.hostRole === 'mac' ? 'This Mac' : 'Computer'}</span><ChevronDown size={14} />
            </button>
            <button type="button" className="details-button history-toggle" aria-label="Task history" aria-expanded={sidebar} aria-controls="navigation" onClick={openSidebar}>
              <History size={16} /><span>History</span>
            </button>
          </div>
        </header>
        {(cloud.runtime?.guestWorkspace || cloud.runtime?.hostRole === 'mac') && (
          <div className="workspace-scopes">
            <a className="plain-button" href={codexWorkspaceUrl.href} rel="noreferrer" aria-describedby="codex-workspace-availability">
              <Laptop size={16} aria-hidden="true" /> Codex on your Mac <ArrowRight size={14} aria-hidden="true" />
            </a>
            {cloud.runtime?.guestWorkspace && (
              <button className="plain-button" type="button" aria-haspopup="dialog" onClick={() => memoryDialog.current?.showModal()}>
                <Notebook size={16} aria-hidden="true" /> Context &amp; memory
              </button>
            )}
            <span id="codex-workspace-availability">Requires CloudHand running on this Mac.</span>
          </div>
        )}
        <main className={`main ${page === 'workspace' && activeTask ? 'main--task' : ''}`}>
          {!store.storageAvailable && <p className="storage-note" role="status">Storage unavailable. Changes are kept in this tab only.</p>}
          {page === 'agents' ? (
            <section className="agents-page" aria-labelledby="agents-title">
              <div className="agents-header"><div><h1 id="agents-title">Your agents</h1><p>Choose who to work with or create an agent for a task you do often.</p></div>
                {!editor && <button className="primary-button" type="button" onClick={() => setEditor('new')}><Plus size={17} /> New agent</button>}
              </div>
              {editor && <AgentEditor key={editor} agent={editor === 'new' ? null : agents.find(agent => agent.id === editor)} onCancel={() => setEditor(null)} onSave={data => {
                const result = editor === 'new' ? store.createAgent(data) : store.editAgent(editor, data);
                if (result.ok) setEditor(null);
                return result;
              }} />}
              <div className="agents-list">
                {agents.map((agent, index) => (
                  <article key={agent.id} className="agent-row">
                    <Avatar agent={agent} variant={index} />
                    <div><h2>{agent.name}</h2><p>{agent.description}</p></div>
                    <div className="agent-actions">
                      {!agent.builtIn && <button className="plain-button" type="button" onClick={() => setEditor(agent.id)}>Edit</button>}
                      <button className="text-button" type="button" onClick={() => {
                        store.selectAgent(agent.id);
                        store.newTask();
                        setMode(preferredMode.current);
                        setCloudTaskId(null);
                        clearDraft();
                        go('workspace');
                      }}>Start task <ArrowRight size={15} /></button>
                    </div>
                  </article>
                ))}
              </div>
              <p className="runtime-note">Agent settings are stored in this browser. Live model and tool execution require a connected runtime.</p>
            </section>
          ) : activeTask ? (
            <><TaskFeed key={activeTask.id} task={activeTask} agent={agents[taskAgentIndex] ?? activeTask.agent} variant={Math.max(0, taskAgentIndex)} onNewTask={start} cloudHost={cloudHost} onApprove={cloud.submit} updateComputer={store.updateComputerProposal} desktopUrl={cloud.runtime?.desktopUrl} screenAvailable={cloud.runtime?.computer?.screen} openDraft={cloud.runtime?.macDraft ? cloud.openDraft : null} publishPage={cloud.runtime?.publishPages ? cloud.publishPage : null}
              onControlRun={(id, action, modelId) => cloud.controlRun(id, action, modelId).finally(handoff.refresh)} handoff={handoff} onDestination={runId => setDestinationDialog({ runId })} onManageHandoff={() => showComputer('laptop')} />{composer}</>
          ) : (
            <>
              <section className="hero" aria-label="Start a new task">
                <Companion
                  key={activeAgent?.id}
                  agent={activeAgent}
                  variant={Math.max(0, agents.indexOf(activeAgent))}
                  attention={attention}
                  paused={motion.paused}
                />
                <h1>What shall we <em>work on?</em></h1>
              </section>
              {composer}
              {activeAgent?.templates?.length > 0 && (
                <section className="templates" aria-label={`${activeAgent.name} task ideas`}>
                  {cloud.runtime?.guestWorkspace && cloud.runtime.computer?.cloudCalculator && activeAgent.id === 'cloudhand' && (
                    <button type="button" className="plain-button" onClick={() => {
                      changeDraft('Calculate 27 × 14 in Calculator');
                      requestAnimationFrame(() => focusRef.current?.focus());
                    }}>Try the cloud calculator<ArrowRight size={13} aria-hidden="true" /></button>
                  )}
                  {activeAgent.templates.map(({ label, prompt }) => (
                    <button type="button" className="plain-button" key={label} onClick={() => {
                      changeDraft(prompt);
                      requestAnimationFrame(() => {
                        const field = focusRef.current;
                        field?.focus();
                        field?.setSelectionRange(prompt.length, prompt.length);
                      });
                    }}>{label}<ArrowRight size={13} aria-hidden="true" /></button>
                  ))}
                </section>
              )}
              <Crew agents={agents} selected={activeAgent} choose={chooseAgent} openAgents={() => go('agents')} />
            </>
          )}
        </main>
      </div>
      <ExtensionLibrary open={libraryOpen} onClose={() => setLibraryOpen(false)} mode={mode} runtime={cloud.runtime} modelId={cloudModelId}
        onExample={example => { setLibraryOpen(false); go('workspace'); changeDraft(example); requestAnimationFrame(() => focusRef.current?.focus()); }}
        onSkill={(skill, nextMode) => {
          if (mode !== nextMode) changeMode(nextMode);
          setSelectedSkill(skill); setLibraryOpen(false); go('workspace');
          draftVersion.current++;
          cloudAttempt.current = null;
          requestAnimationFrame(() => focusRef.current?.focus());
        }} />
      {cloud.runtime?.guestWorkspace && <JudgeMemory dialogRef={memoryDialog} context={{ title: activeTask?.title, messages: modelTask?.messages ?? [] }} />}
      {sharedFilesOpen && laptopFilesEnabled && mode === 'cloud' && <SharedLaptopFiles handoff={handoff}
        onAttach={file => addFiles([file], true)} onClose={() => setSharedFilesOpen(false)} />}
      {destinationDialog && handoff.enabled && <HandoffDestination handoff={handoff} destination={destinationDialog.runId ? null : destination}
        runId={destinationDialog.runId} onSave={changeDestination} onClose={() => setDestinationDialog(null)} onManage={openLaptopPanel} />}
      <ComputerPanel dialogRef={computer} view={computerView} setView={setComputerView} handoff={handoff} tasks={tasks} onOpenTask={showTask} cloud={cloud} onOpenCloudTask={showCloudTask}
        onPrompt={input => { go('workspace'); changeDraft(input); requestAnimationFrame(() => focusRef.current?.focus()); }} />
    </div>
  );
}

const workspaceLocation = new URL(window.location.href);
const initialMacDraft = macWorkspaceDraft(workspaceLocation);
if (workspaceLocation.origin === 'http://127.0.0.1:4317' && workspaceLocation.hash.startsWith('#mac-task=')) {
  window.history.replaceState(window.history.state, '', workspaceLocation.pathname + workspaceLocation.search);
}
const localCodexWorkspace = workspaceLocation.origin === codexWorkspaceUrl.origin &&
  workspaceLocation.pathname === codexWorkspaceUrl.pathname;
createRoot(document.getElementById('root')).render(localCodexWorkspace ? <BrowserCodex /> : <App initialMacDraft={initialMacDraft} />);
