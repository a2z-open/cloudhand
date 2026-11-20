import { useRef, useState } from 'react';
import { ArrowDownToLine, ArrowRight, ArrowUpRight, Calculator, ChevronDown, FileText, FolderOpen, History, Laptop, Monitor, MousePointer2, Search, SquareTerminal, X } from 'lucide-react';
import { HandoffPanel } from './Handoff.jsx';
import { DesktopPreview } from './ComputerChat.jsx';
import LocalLoginButton from './LocalLoginButton.jsx';
import MacLiveView from './MacLiveView.jsx';
import { requestId, runLabels, runPending } from './useCloudRuntime.js';
import { macWorkspaceUrl } from './computerIntent.js';
import { codexModelId } from './macCodex.js';
import './computer.css';

const judgeWorkspaceUrl = 'https://cloudhand-judges.66-175-217-106.sslip.io/';

export function downloadArtifact(artifact) {
  const url = URL.createObjectURL(new Blob([artifact.content], { type: artifact.type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = artifact.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function ComputerPanel({ dialogRef, tasks, onOpenTask, cloud, onOpenCloudTask, onPrompt, handoff, view, setView }) {
  const panelView = view === 'laptop' && !handoff.enabled ? 'computer' : view;
  const [toolQuery, setToolQuery] = useState('');
  const [showAllTools, setShowAllTools] = useState(false);
  const [toolRequest, setToolRequest] = useState(null);
  const [toolError, setToolError] = useState('');
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [matches, setMatches] = useState(null);
  const [searchError, setSearchError] = useState('');
  const toolAttempt = useRef(null);
  const { runtime, runs, error } = cloud;
  const loopback = /^(?:https?:\/\/)?(?:localhost|127\.0\.0\.1)(?=[:/]|$)/;
  const needsTunnel = loopback.test(runtime?.terminalUrl || '') && !loopback.test(window.location.hostname);
  const sortedRuns = [...runs].sort((first, second) => second.createdAt.localeCompare(first.createdAt));

  const mac = runtime?.hostRole === 'mac';
  const HostIcon = mac ? Laptop : Monitor;
  const capabilities = runtime?.computer;
  const tools = runtime?.tools ?? [];
  const toolFilter = toolQuery.trim().toLowerCase();
  const visibleTools = toolFilter
    ? tools.filter(tool => `${tool.label} ${tool.description}`.toLowerCase().includes(toolFilter))
    : tools.slice(0, showAllTools ? tools.length : 2);
  const quickActions = mac
    ? [
        capabilities?.downloads && { label: 'Open Downloads', icon: FolderOpen },
        capabilities?.apps?.includes('Notes') && { label: 'Open Notes', icon: FileText },
      ]
    : [
        capabilities?.cloudCalculator ? { label: 'Calculate 27 × 14 in Calculator', icon: Calculator }
          : capabilities?.cloudApps?.includes('Calculator') && { label: 'Open Calculator', icon: Calculator },
        capabilities?.scratchpad && { label: 'Create a scratchpad: Meeting notes', icon: FileText },
        capabilities?.pointer && { label: 'Move cursor to center', icon: MousePointer2 },
        capabilities?.cloudDesktop && { label: 'Open cloud terminal', labelText: 'Open Terminal on Desktop', icon: SquareTerminal },
      ];

  function prompt(input) {
    dialogRef.current.close();
    onPrompt(input);
  }

  function openCloudTask(id) {
    dialogRef.current.close();
    onOpenCloudTask(id);
  }

  async function search(event) {
    event.preventDefault();
    if (searching || !query.trim()) return;
    setSearching(true);
    setMatches(null);
    setSearchError('');
    try {
      const result = await cloud.search(query.trim());
      setMatches(result.matches);
    } catch (error) {
      setSearchError(error.message || 'Search could not complete.');
    } finally {
      setSearching(false);
    }
  }

  async function runTool(tool) {
    if (toolRequest) return;
    const payload = toolAttempt.current?.tool === tool.id ? toolAttempt.current : {
      clientRequestId: requestId(), taskId: requestId(),
      agent: { name: 'Workspace computer', instructions: '' }, input: tool.label, tool: tool.id,
    };
    toolAttempt.current = payload;
    setToolRequest(tool.id);
    setToolError('');
    const result = await cloud.submit(payload);
    setToolRequest(null);
    if (result.ok) {
      toolAttempt.current = null;
      setView('runs');
    } else {
      setToolError(result.error);
    }
  }
  const files = tasks.flatMap(task => task.messages.filter(message => message.artifact)
    .map(message => ({ id: message.id, artifact: message.artifact, task })));

  return (
    <dialog ref={dialogRef} className="computer-panel" aria-labelledby="computer-title"
      onClick={event => { if (event.target === event.currentTarget) dialogRef.current.close(); }}>
      <div className="computer-inner">
        <header className="computer-header">
          <span className="computer-host-icon"><HostIcon size={23} strokeWidth={1.65} aria-hidden="true" /></span>
          <div>
            <h2 id="computer-title">{runtime ? mac ? 'This Mac' : 'Cloud computer' : 'Computer'}</h2>
            <p>{runtime ? mac ? 'Mac apps & files' : 'Akamai workspace' : 'Checking workspace'}</p>
          </div>
          <button className="icon-button" type="button" aria-label="Close computer" onClick={() => dialogRef.current.close()}><X size={19} /></button>
        </header>
        <div className="computer-tabs" role="group" aria-label="Computer view">
          <button type="button" aria-pressed={panelView === 'computer'} onClick={() => setView('computer')}><HostIcon size={15} /> Workspace</button>
          <button type="button" aria-pressed={panelView === 'files'} onClick={() => setView('files')}><FolderOpen size={15} /> Files{files.length ? ` (${files.length})` : ''}</button>
          <button type="button" aria-pressed={panelView === 'runs'} onClick={() => setView('runs')}><History size={15} /> Runs</button>
          {handoff.enabled && <button type="button" aria-pressed={panelView === 'laptop'} onClick={() => setView('laptop')}><Laptop size={15} /> Laptops</button>}
        </div>
        {panelView === 'computer' ? (
          <div className="computer-workspace">
            {error && <p className="form-error" role="status">{error}</p>}
            {runtime && (
              <section className="computer-overview" aria-label={mac ? 'Mac availability' : 'Cloud desktop'}>
                {mac ? (
                  <>
                    <h3>Connected to this Mac</h3>
                    <p>Local actions run while your Mac is awake. The judge workspace runs on Akamai and opens without signing in.</p>
                    <a className="computer-primary" href={judgeWorkspaceUrl} target="_blank" rel="noreferrer">
                      Open Akamai judge workspace <ArrowUpRight size={15} aria-hidden="true" />
                    </a>
                    <MacLiveView />
                  </>
                ) : runtime.guestWorkspace ? (
                  <>
                    <h3>Your judge workspace</h3>
                    <p>Try a real calculator on Akamai or start a chat and return to see the result. This browser has its own 24-hour session.</p>
                  </>
                ) : (
                  <>
                    {capabilities?.screen ? <DesktopPreview /> : (
                      <div>
                        <h3>Cloud desktop</h3>
                        <p>{capabilities?.cloudDesktop ? 'Open the desktop to watch or control this session.' : 'Desktop actions are currently unavailable.'}</p>
                      </div>
                    )}
                    <p>Your desktop and jobs keep running on Akamai when your Mac sleeps.</p>
                    {runtime.desktopUrl && (
                      <>
                        <a className="computer-primary" href={runtime.desktopUrl} target="_blank" rel="noreferrer">Open desktop controls <ArrowUpRight size={15} /></a>
                        {runtime.peerUrl && <small>For help signing in from your Mac, open its workspace and choose Akamai desktop under Terminal and remote access.</small>}
                      </>
                    )}
                    {handoff.enabled && (
                      <button type="button" className="plain-button" onClick={() => setView('laptop')}>
                        <Laptop size={15} aria-hidden="true" /> View or pair laptops
                      </button>
                    )}
                  </>
                )}
              </section>
            )}
            {onPrompt && quickActions.some(Boolean) && (
              <section className="computer-actions" aria-label="Suggested actions">
                <h3>Ask the agent</h3>
                {quickActions.filter(Boolean).map(({ label, labelText, icon: Icon }) => (
                  <button type="button" key={label} onClick={() => prompt(label)}>
                    <Icon size={16} aria-hidden="true" /><span>{labelText || label}</span><ArrowRight size={15} aria-hidden="true" />
                  </button>
                ))}
              </section>
            )}
            {runtime?.hostRole === 'linux' && (
              <section className="computer-overview" aria-label="Mac workspace">
                <h3>Work on your Mac</h3>
                <p>Start CloudHand locally, then open this link from your Mac.</p>
                <a className="computer-primary" href={macWorkspaceUrl} target="_blank" rel="noreferrer">
                  Open Mac workspace <ArrowUpRight size={15} aria-hidden="true" />
                </a>
              </section>
            )}
            {tools.length > 0 && (
              <details className="computer-tools">
                <summary>Workspace tools <ChevronDown size={15} aria-hidden="true" /></summary>
                <label className="computer-tool-search">
                  <Search size={15} aria-hidden="true" />
                  <input type="search" placeholder="Find a tool" aria-label="Find a workspace tool" value={toolQuery} onChange={event => setToolQuery(event.target.value)} />
                </label>
                {visibleTools.map(tool => (
                  <div key={tool.id} className="computer-tool">
                    <div><strong>{tool.label}</strong><p>{tool.description}</p></div>
                    <button type="button" className="plain-button" aria-label={`Run ${tool.label}`} disabled={Boolean(toolRequest) || runs.some(run => run.tool === tool.id && runPending(run))} onClick={() => runTool(tool)}>
                      {toolRequest === tool.id ? 'Starting…' : 'Run'}
                    </button>
                  </div>
                ))}
                {!visibleTools.length && <p>No tools match this search.</p>}
                {!toolFilter && tools.length > 2 && (
                  <button type="button" className="file-task" aria-expanded={showAllTools} onClick={() => setShowAllTools(!showAllTools)}>
                    {showAllTools ? 'Show fewer tools' : `Show all ${tools.length} tools`}
                  </button>
                )}
                {toolError && <p className="form-error" role="alert">{toolError}</p>}
              </details>
            )}
            {runtime && !runtime.guestWorkspace && (
              <details className="computer-access">
                <summary>Terminal and remote access <ChevronDown size={15} aria-hidden="true" /></summary>
                <nav className="computer-connections" aria-label="Remote access">
                  {mac && runtime.localLogin ? (
                    <>
                      <LocalLoginButton target="workspace">Sign in to private Akamai workspace</LocalLoginButton>
                      <LocalLoginButton target="mac-terminal">Open Mac terminal</LocalLoginButton>
                      <LocalLoginButton target="terminal">Open Akamai terminal</LocalLoginButton>
                      <LocalLoginButton target="desktop">Open Akamai desktop</LocalLoginButton>
                    </>
                  ) : runtime.terminalUrl && (needsTunnel
                    ? <small>Open the workspace through your SSH tunnel to use the terminal.</small>
                    : <a href={runtime.terminalUrl} target="_blank" rel="noreferrer">Open terminal <ArrowUpRight size={13} /></a>)}
                  {mac && !runtime.localLogin && runtime.peerUrl && (
                    <a href={runtime.peerUrl} target="_blank" rel="noreferrer">Sign in to private Akamai workspace <ArrowUpRight size={13} aria-hidden="true" /></a>
                  )}
                  {runtime.previewUrl && (
                    <>
                      <a href={runtime.previewUrl} target="_blank" rel="noreferrer">Open deployed site <ArrowUpRight size={13} /></a>
                      <small>Publish a static site from the cloud terminal with <code>cloudhand-publish ./dist</code>.</small>
                    </>
                  )}
                  {!mac && <a href="https://cloud.linode.com/" target="_blank" rel="noreferrer">Akamai Cloud Manager <ArrowUpRight size={13} /></a>}
                </nav>
              </details>
            )}
          </div>
        ) : panelView === 'laptop' ? (
          <HandoffPanel handoff={handoff} runs={runs} onOpenTask={openCloudTask} />
        ) : panelView === 'files' ? (
          <>
          {runtime?.codexWorkspace && <section className="computer-workspace" aria-label="Codex files">
            <div className="computer-overview">
              <h3>Codex workspace folder</h3>
              <p>Paste this path in Finder’s Go to Folder to find files created by Codex.</p>
              <code className="codex-workspace-path">{runtime.codexWorkspace}</code>
            </div>
          </section>}
          {files.length ? <ul className="computer-files">{files.map(({ id, artifact, task }) => (
            <li key={id}>
              <FileText size={19} />
              <div><strong>{artifact.name}</strong>
                <button className="file-task" type="button" onClick={() => { dialogRef.current.close(); onOpenTask(task.id); }}>
                  <span>{task.title}</span><ArrowUpRight size={13} />
                </button>
              </div>
              <button type="button" className="icon-button" aria-label={'Download ' + artifact.name} onClick={() => downloadArtifact(artifact)}><ArrowDownToLine size={17} /></button>
            </li>
          ))}</ul> : !runtime?.codexWorkspace && <div className="computer-empty">
            <span className="folder-tile"><FolderOpen size={28} strokeWidth={1.4} /></span>
            <h3>No files yet</h3>
            <p>Ask an agent to make a checklist or draft a brief. Its downloadable files will appear here.</p>
          </div>}
          </>
        ) : (
          <section aria-label="Computer runs" className="computer-runs">
            {error && <p className="form-error" role="status">{error}</p>}
            <p>{runtime?.host ? `Runs stay on ${runtime.host} when you close this tab.` : 'Runs stay on the connected computer when you close this tab.'}</p>
            <form className="computer-search" onSubmit={search}>
              <label htmlFor="computer-search">Find a conversation</label>
              <input id="computer-search" type="search" value={query} maxLength={400} disabled={searching} onChange={event => {
                setQuery(event.target.value);
                setMatches(null);
                setSearchError('');
              }} />
              <p>Akamai compares your search with cloud prompts from this computer.{runtime && !runtime.configured && ' Search is unavailable until Akamai is connected.'}</p>
              <button className="plain-button" type="submit" disabled={searching || !query.trim() || !runtime?.configured}><Search size={15} /> Search by meaning</button>
            </form>
            {searching && <p role="status">Searching cloud prompts…</p>}
            {searchError && <p className="form-error" role="alert">{searchError}</p>}
            {matches !== null && (
              <section aria-label="Conversation matches">
                <div className="computer-search-header">
                  <p role="status">{matches.length ? `${matches.length} matching ${matches.length === 1 ? 'prompt' : 'prompts'}` : 'No conversations matched.'}</p>
                  <button type="button" className="file-task" onClick={() => { setQuery(''); setMatches(null); }}>Clear search</button>
                </div>
                <ul>{matches.map(match => (
                  <li key={match.id}><button type="button" className="file-task computer-search-match" onClick={() => openCloudTask(match.taskId)}>
                    {match.input} <ArrowUpRight size={13} />
                  </button></li>
                ))}</ul>
              </section>
            )}
            {matches === null && !searching && (sortedRuns.length ? <ul>{sortedRuns.map(run => (
              <li key={run.id}>
                <div className="computer-run-header">
                  <strong>{run.input}</strong>
                  <span className="computer-run-status">{runLabels[run.status]}</span>
                </div>
                <small>{run.agent.name}{run.modelId === codexModelId && ' · Mac Codex'} · {new Date(run.createdAt).toLocaleString()}</small>
                {run.tool && run.output && <pre>{run.output}</pre>}
                {!run.tool || sortedRuns.some(candidate => candidate.taskId === run.taskId && !candidate.tool) ? (
                  <button className="file-task" type="button" onClick={() => openCloudTask(run.taskId)}>Open conversation <ArrowUpRight size={13} /></button>
                ) : null}
              </li>
            ))}</ul> : <p>{runtime ? 'No cloud runs yet.' : 'Waiting for cloud runs…'}</p>)}
          </section>
        )}
      </div>
    </dialog>
  );
}
