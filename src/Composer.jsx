import React, { useEffect, useRef, useState } from 'react';
import { ArrowUp, ArrowUpRight, BookOpen, File as FileIcon, Laptop, Paperclip, Plus, Puzzle, Wrench, X } from 'lucide-react';
import { laptopActionIntent } from './laptopActions.js';
import { codexModelId, previewsComputerAction, runModelAvailable } from './macCodex.js';
import { ModelControls, TokenUsage } from './ModelControls.jsx';
import { isScreenshot, screenshotTypes } from './composerFiles.js';
import './Composer.css';

function ScreenshotPreview({ file }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const preview = URL.createObjectURL(file);
    setUrl(preview);
    return () => URL.revokeObjectURL(preview);
  }, [file]);
  return url ? <img className="attachment-preview" src={url} alt="" /> : null;
}

export function Composer({ model, tokens, selectedSkill, onRemoveSkill, onLibrary, onRecent, draft, setDraft, files, setFiles, onAddFiles, pending, error, focusRef, followUp, mode, onMode, locked, runtime, cloudError, destination, openDestination, openSharedFiles, macWorkspaceHref, submit }) {
  const tools = useRef(null);
  const fileInput = useRef(null);
  const [open, setOpen] = useState(false);
  const codex = mode === 'cloud' && model.choice.model?.id === codexModelId;
  const modelReady = runModelAvailable(runtime, model.choice.model?.id);
  const hasScreenshot = files.some(({ file }) => isScreenshot(file));
  const computerAction = (mode === 'cloud' && runtime?.handoffs === true && laptopActionIntent(draft))
    || previewsComputerAction(draft, runtime?.hostRole, { codex, screenshot: mode === 'cloud' && hasScreenshot });
  const canAttach = !pending && (mode === 'local' || (mode === 'cloud' && modelReady));
  const mixedFiles = files.some(item => item.mode !== mode || Boolean(item.codex) !== codex);
  const blocked = pending || mixedFiles || Boolean(macWorkspaceHref) || (computerAction ? !runtime || !draft.trim() || files.length > 0
    : mode === 'local' ? !draft.trim() && !files.length
      : mode === 'private' ? !draft.trim() || !runtime?.privateModel || files.length > 0
        : (!draft.trim() && !hasScreenshot) || !modelReady || (codex && hasScreenshot));
  const sendLabel = codex && !computerAction ? 'Run with Codex' : 'Send task';

  useEffect(() => {
    if (!open) return;
    function outside(event) {
      if (!tools.current?.contains(event.target)) setOpen(false);
    }
    function escape(event) {
      if (event.key !== 'Escape') return;
      setOpen(false);
      tools.current?.querySelector('button')?.focus();
    }
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  function selectTool(action) {
    setOpen(false);
    tools.current?.querySelector('button')?.focus();
    action();
  }

  return (
    <form className="composer workspace-composer" onSubmit={submit}>
      <label className="sr-only" htmlFor="task-prompt">Task prompt</label>
      <textarea id="task-prompt" ref={focusRef} value={draft} maxLength={10000}
        placeholder={followUp ? 'Add to this task…' : mode === 'local' ? 'Draft a brief or checklist…' : mode === 'cloud' && openDestination ? 'Try “Compare 10 GitHub repositories for AI agents”' : 'Give your agent a task…'}
        onChange={event => setDraft(event.target.value)}
        onPaste={event => {
          if (pending || mode !== 'cloud' || codex || !modelReady) return;
          const imageType = item => item.type.startsWith('image/');
          const files = Array.from(event.clipboardData.files).filter(imageType);
          const images = files.length ? files : Array.from(event.clipboardData.items)
            .filter(item => item.kind === 'file' && imageType(item))
            .map(item => item.getAsFile()).filter(Boolean);
          // Cells or slides copied from an office app carry a bitmap next to their text: let the text paste.
          const richText = event.clipboardData.getData('text/plain').trim() && Array.from(event.clipboardData.types).includes('text/html');
          if (!images.length || richText) return;
          event.preventDefault();
          onAddFiles(images.map(file => new File([file], file.type === 'image/png' ? 'Screenshot.png' :
            file.type === 'image/jpeg' ? 'Screenshot.jpg' : file.name, { type: file.type })));
        }}
        onKeyDown={event => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            if (!blocked || /^\/(?:plugins|skills)$/i.test(draft.trim())) event.currentTarget.form.requestSubmit();
          }
        }} />
      {files.length > 0 && (
        <div className="attachments">
          {files.map(({ file, mode: fileMode, codex: codexFile }, index) => (
            <span className="attachment" key={`${file.name}-${index}`}>
              {isScreenshot(file) ? <ScreenshotPreview file={file} /> : <FileIcon size={14} />}<span>{file.name}</span>
              <small>{codexFile ? 'Codex' : fileMode === 'cloud' ? 'Akamai' : 'Browser only'}</small>
              <button type="button" aria-label={`Remove ${file.name}`} onClick={() => setFiles(files.filter((_, offset) => offset !== index))}><X size={14} /></button>
            </span>
          ))}
        </div>
      )}
      {macWorkspaceHref && (
        <div className="composer-disclosure mac-workspace-link">
          <a href={macWorkspaceHref} target="_blank" rel="noreferrer">Open Mac workspace <ArrowUpRight size={14} aria-hidden="true" /></a>
          <span>Start CloudHand locally and open this link from your Mac.</span>
        </div>
      )}
      {!macWorkspaceHref && !codex && mode === 'cloud' && (hasScreenshot || files.some(item => item.shared)) && <p className="composer-disclosure">Attachments are sent to Akamai when you send this message.</p>}
      {codex && modelReady && !computerAction && <p className="composer-disclosure">Codex processes the task using your account. Tools run on this Mac.</p>}
      {selectedSkill && <div className="skill-chip"><BookOpen size={14} /><span>{selectedSkill.name}</span>
        <button type="button" onClick={onRemoveSkill} aria-label="Remove selected skill"><X size={13} /></button>
      </div>}
      {codex && computerAction && selectedSkill && <p className="composer-disclosure">Your selected skill stays attached for the next Codex task.</p>}
      {destination && mode === 'cloud' && !computerAction && <div className="skill-chip handoff-chip">
        <Laptop size={14} aria-hidden="true" /><button type="button" disabled={pending} onClick={openDestination}>
          Save reply to {destination.name}
        </button>
      </div>}
      <div className="composer-controls">
        <ModelControls {...model} mode={mode} disabled={pending} locked={locked} runtime={runtime} onMode={onMode} />
        <div className="composer-tools" ref={tools}>
          <button type="button" className="composer-utility" aria-label="Add to task" title="Add to task"
            aria-expanded={open} aria-controls={open ? 'composer-tools' : undefined} onClick={() => setOpen(!open)}><Plus size={20} /></button>
          <input hidden type="file" ref={fileInput} multiple
            accept={mode === 'cloud' ? ['.txt,.md,.markdown,.csv,.tsv,.json,.yaml,.yml,.xml,.log,.html,.css,.js,.py,.toml,text/*,application/json', ...(codex ? [] : screenshotTypes)].join(',') : undefined}
            onChange={event => {
              onAddFiles(Array.from(event.target.files));
              event.target.value = '';
            }} />
          {open && <div id="composer-tools" className="composer-popover composer-tool-list">
            <button type="button" disabled={!canAttach} onClick={() => selectTool(() => fileInput.current?.click())}>
              <Paperclip size={17} />
              <span><strong>{codex ? 'Attach text files' : mode === 'cloud' ? 'Attach screenshot or text files' : 'Attach files'}</strong>
                <small>{codex ? 'Up to 4 text files, 8 KB total.' : mode === 'cloud' ? 'Paste or choose one PNG or JPEG. Up to 4 text files, 8 KB total.' : mode === 'private' ? 'Available with other models or browser-only tools.' : 'Files stay in this browser.'}</small></span>
            </button>
            {openSharedFiles && mode === 'cloud' && !computerAction && <button type="button" disabled={!canAttach} onClick={() => selectTool(openSharedFiles)}>
              <Laptop size={17} aria-hidden="true" /><span><strong>Attach from laptop</strong><small>Choose a text file you shared from the connector.</small></span>
            </button>}
            {openDestination && mode === 'cloud' && !computerAction && <button type="button" disabled={pending} onClick={() => selectTool(openDestination)}>
              <Laptop size={17} aria-hidden="true" /><span><strong>Result destination</strong><small>{destination ? `Cloud and ${destination.name}` : 'Cloud only or save to a paired laptop.'}</small></span>
            </button>}
            <button type="button" onClick={() => selectTool(onLibrary)}><Puzzle size={17} /><span><strong>Plugins and skills</strong></span></button>
            <button type="button" onClick={() => selectTool(() => onRecent(tools.current?.querySelector('button')))}><BookOpen size={17} /><span><strong>Recent tasks</strong></span></button>
            <button type="button" disabled={Boolean(locked || pending)} onClick={() => selectTool(() => onMode('local'))}>
              <Wrench size={17} /><span><strong>Browser-only tools</strong><small>Draft a brief, checklist or file preview.</small></span>
            </button>
          </div>}
        </div>
        {!codex && <TokenUsage {...tokens} mode={mode} />}
        <button type="submit" className="send-button" aria-label={sendLabel} title={sendLabel} disabled={blocked}><ArrowUp size={20} /></button>
      </div>
      {(mixedFiles || (computerAction && files.length > 0)) && <p className="composer-disclosure" role="status">
        {mixedFiles ? 'Remove attachments added with another model, or switch back before sending.' : 'Remove the attachments to preview this computer action.'}
      </p>}
      {mode === 'cloud' && !modelReady && <p className="composer-disclosure">
        {cloudError ? 'Could not reach the connected computer.' : codex ? 'Codex is currently unavailable on this Mac.' : runtime ? 'Akamai models are unavailable.' : 'Checking model availability…'}
      </p>}
      {mode === 'private' && !runtime?.privateModel && <p className="composer-disclosure">
        {runtime || cloudError ? 'Apple on-device is currently unavailable.' : 'Checking model availability…'}
      </p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {mode === 'cloud' && modelReady && cloudError && cloudError !== error && <p className="form-error" role="status">{cloudError}</p>}
    </form>
  );
}
