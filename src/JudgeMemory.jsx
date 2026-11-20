import { ChevronDown, Plus, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import './judge-memory.css';

const memoryTextLimit = 500;

async function memoryRequest(change, signal) {
  const response = await fetch('/api/memory', {
    signal,
    cache: 'no-store',
    ...(change && {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(change),
    }),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !Array.isArray(data?.memories)) {
    throw new Error(data?.error || 'Could not reach workspace memory. Try again.');
  }
  return data;
}

function ConversationContext({ context }) {
  const messages = (context?.messages ?? []).flatMap(message => {
    const text = message.text ?? message.content;
    return typeof text === 'string' && text.trim() ? [{ ...message, text }] : [];
  });
  return (
    <details className="judge-memory-context">
      <summary><span>Current conversation</span><ChevronDown size={17} aria-hidden="true" /></summary>
      {messages.length ? (
        <>
          {context?.title && <p className="judge-memory-thread-title">{context.title}</p>}
          <ol className="judge-memory-transcript" aria-label="Messages in the current conversation">
            {messages.map((message, index) => (
              <li key={message.id ?? index}>
                <strong>{message.role === 'user' ? 'You' : 'Assistant'}</strong>
                <p>{message.text}</p>
              </li>
            ))}
          </ol>
        </>
      ) : <p className="judge-memory-muted">Start a conversation to see its messages here.</p>}
    </details>
  );
}

export default function JudgeMemory({ dialogRef, context }) {
  const titleId = useId();
  const expiryId = useId();
  const memoryId = useId();
  const textId = useId();
  const closeButton = useRef(null);
  const clearButton = useRef(null);
  const nextFocus = useRef(null);
  const addButton = useRef(null);
  const textarea = useRef(null);
  const editOpener = useRef(null);
  const savePending = useRef(false);
  const [snapshot, setSnapshot] = useState(null);
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);
  const [saving, setSaving] = useState(false);
  const [editor, setEditor] = useState(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    const dialog = dialogRef.current;
    let request;
    function sync() {
      request?.abort();
      if (!dialog.open || savePending.current) return;
      const incoming = new AbortController();
      request = incoming;
      setLoading(true);
      setError('');
      setNotice('');
      memoryRequest(null, incoming.signal).then(setSnapshot).catch(error => {
        if (!incoming.signal.aborted) {
          setSnapshot(null);
          setError(error instanceof TypeError ? 'Could not reach workspace memory. Try again.' : error.message);
        }
      }).finally(() => {
        if (!incoming.signal.aborted) setLoading(false);
      });
    }
    const observer = new MutationObserver(sync);
    observer.observe(dialog, { attributes: true, attributeFilter: ['open'] });
    sync();
    return () => {
      observer.disconnect();
      request?.abort();
    };
  }, [dialogRef, retry]);

  function openEditor(entry, opener) {
    editOpener.current = opener;
    setError('');
    setNotice('');
    setEditor({ id: entry?.id, text: entry?.text ?? '' });
  }

  const editorOpen = Boolean(editor);
  const selectedMemory = editor?.id;
  useEffect(() => {
    if (editorOpen) textarea.current?.focus();
  }, [selectedMemory, editorOpen]);

  useEffect(() => {
    if (!saving && dialogRef.current?.open && nextFocus.current) {
      const target = nextFocus.current();
      nextFocus.current = null;
      (target?.isConnected && !target.disabled ? target : closeButton.current)?.focus();
    }
  }, [confirmClear, dialogRef, editorOpen, saving]);

  useEffect(() => {
    if (confirmClear) {
      dialogRef.current.querySelector('[data-memory-cancel-clear]')?.focus();
    }
  }, [confirmClear, dialogRef]);

  function cancelEditor() {
    setEditor(null);
    setError('');
    nextFocus.current = () => editOpener.current;
  }

  function onClose() {
    setEditor(null);
    setConfirmClear(false);
    nextFocus.current = null;
    const contextDetails = dialogRef.current?.querySelector('.judge-memory-context');
    if (contextDetails) contextDetails.open = false;
  }

  async function changeMemory(change, message) {
    if (savePending.current) return;
    savePending.current = true;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      setSnapshot(await memoryRequest(change));
      setEditor(null);
      setConfirmClear(false);
      setNotice(message);
      if (dialogRef.current?.open) nextFocus.current = () => addButton.current;
    } catch (error) {
      setError(error instanceof TypeError ? 'Could not save the change. Try again.' : error.message);
    } finally {
      savePending.current = false;
      setSaving(false);
    }
  }

  const atLimit = snapshot?.memories.length >= snapshot?.limits?.maxMemories;
  const expiresAt = snapshot?.expiresAt ? new Date(snapshot.expiresAt) : null;
  const expiry = expiresAt && Number.isFinite(expiresAt.getTime())
    ? new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(expiresAt)
    : '';

  return (
    <dialog ref={dialogRef} className="judge-memory" aria-labelledby={titleId} aria-describedby={expiryId} onClose={onClose}>
      <header className="judge-memory-heading">
        <div>
          <h2 id={titleId}>Context and memory</h2>
          <p id={expiryId} className="judge-memory-muted">
            This guest workspace lasts 24 hours in this browser.
            {expiry && <> Expires <time dateTime={expiresAt.toISOString()}>{expiry}</time>.</>}
          </p>
        </div>
        <button ref={closeButton} type="button" className="icon-button" autoFocus aria-label="Close context and memory" onClick={() => dialogRef.current.close()}>
          <X size={19} aria-hidden="true" />
        </button>
      </header>
      <section className="judge-memory-section" aria-labelledby={memoryId}>
        <div className="judge-memory-section-heading">
          <h3 id={memoryId}>Saved memory</h3>
          <button ref={addButton} type="button" className="primary-button" disabled={!snapshot || loading || saving || editorOpen || confirmClear || atLimit} onClick={event => openEditor(null, event.currentTarget)}>
            <Plus size={15} aria-hidden="true" /> Add memory
          </button>
        </div>
        <p className="judge-memory-muted">Save a preference or detail for future chats in this workspace.</p>
        {atLimit && <p className="judge-memory-limit">Memory is full. Edit or delete a saved memory to make room.</p>}
        {loading ? <p role="status" className="judge-memory-muted">Loading saved memory…</p> : snapshot && (
          snapshot.memories.length ? (
            <ol className="judge-memory-entries">
              {snapshot.memories.map((entry, index) => (
                <li key={entry.id}>
                  <p>{entry.text}</p>
                  <div className="judge-memory-entry-actions">
                    <button type="button" className="plain-button" aria-label={`Edit memory ${index + 1}`} disabled={saving || editorOpen || confirmClear} onClick={event => openEditor(entry, event.currentTarget)}>Edit</button>
                    <button type="button" className="plain-button judge-memory-danger" aria-label={`Delete memory ${index + 1}`} disabled={saving || Boolean(editor) || confirmClear} onClick={() => changeMemory({ action: 'delete', id: entry.id }, 'Memory deleted.')}>Delete</button>
                  </div>
                </li>
              ))}
            </ol>
          ) : !editor && <p className="judge-memory-empty">No saved memories yet.</p>
        )}
        {editor && (
          <form className="judge-memory-editor" onSubmit={event => {
            event.preventDefault();
            const text = editor.text.trim();
            if (!text) return;
            changeMemory(editor.id ? { action: 'update', id: editor.id, text } : { action: 'create', text }, editor.id ? 'Memory updated.' : 'Memory saved.');
          }}>
            <label htmlFor={textId}>{editor.id ? 'Edit memory' : 'New memory'}</label>
            <textarea ref={textarea} id={textId} required rows={3} maxLength={snapshot?.limits?.maxTextLength ?? memoryTextLimit} value={editor.text} disabled={saving} onChange={event => setEditor({ ...editor, text: event.target.value })} />
            <div className="judge-memory-actions">
              <button type="button" className="plain-button" disabled={saving} onClick={cancelEditor}>Cancel</button>
              <button type="submit" className="primary-button" disabled={saving || !editor.text.trim()}>{saving ? 'Saving…' : 'Save memory'}</button>
            </div>
          </form>
        )}
        {Boolean(!loading && snapshot?.memories.length && !editor) && (
          <div className="judge-memory-clear">
            {confirmClear ? (
              <>
                <p>Delete every saved memory in this workspace?</p>
                <div className="judge-memory-actions">
                  <button type="button" className="plain-button" data-memory-cancel-clear disabled={saving} onClick={() => {
                    nextFocus.current = () => clearButton.current;
                    setConfirmClear(false);
                  }}>Cancel</button>
                  <button type="button" className="primary-button judge-memory-confirm-delete" disabled={saving} onClick={() => changeMemory({ action: 'clear' }, 'Saved memories cleared.')}>{saving ? 'Clearing…' : 'Delete all'}</button>
                </div>
              </>
            ) : <button ref={clearButton} type="button" className="plain-button judge-memory-danger" disabled={saving} onClick={() => {
              setError('');
              setNotice('');
              setConfirmClear(true);
            }}>Clear all memories</button>}
          </div>
        )}
        {error && (
          <div className="judge-memory-error">
            <p className="form-error" role="alert">{error}</p>
            {!snapshot && !loading && <button type="button" className="plain-button" onClick={() => setRetry(value => value + 1)}>Retry</button>}
          </div>
        )}
        <div role="status" className="judge-memory-notice">{notice}</div>
      </section>
      <ConversationContext context={context} />
    </dialog>
  );
}
