import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Check, Eye, Laptop, Monitor } from 'lucide-react';
import MacLiveView from './MacLiveView.jsx';
import { request } from './useCloudRuntime.js';
import './computer-chat.css';

const watching = new Map();
let screenFrame = { url: '', status: 'Connecting' };
let previousFrameUrl;
let screenRequest;
let nextFrame;

function publishFrame(frame) {
  if (frame.url !== screenFrame.url) {
    if (previousFrameUrl) URL.revokeObjectURL(previousFrameUrl);
    previousFrameUrl = screenFrame.url;
  }
  screenFrame = frame;
  watching.forEach((_, show) => show(frame));
}

async function readScreen() {
  if (!watching.size || document.hidden || screenRequest) return;
  const request = new AbortController();
  const timeout = setTimeout(() => request.abort(), 5000);
  screenRequest = request;
  try {
    const response = await fetch('/api/computer/screen', {
      headers: { 'X-CloudHand-Screen': '1' }, cache: 'no-store', signal: request.signal,
    });
    if (!response.ok || !/^image\/(jpeg|png)(?:;|$)/.test(response.headers.get('content-type') || '')) {
      throw new Error('Screen unavailable');
    }
    const blob = await response.blob();
    if (!request.signal.aborted && watching.size && !document.hidden) {
      publishFrame({ url: URL.createObjectURL(blob), status: 'Live' });
    }
  } catch {
    if (request.signal.reason !== 'Preview inactive' && watching.size && !document.hidden) {
      publishFrame({ ...screenFrame, status: screenFrame.url ? 'Reconnecting' : 'Preview unavailable' });
    }
  } finally {
    clearTimeout(timeout);
    screenRequest = null;
    if (watching.size && !document.hidden) {
      const following = Array.from(watching.values()).some(action => action.current);
      const liveDelay = following ? 200 : 700;
      nextFrame = setTimeout(readScreen, screenFrame.status === 'Live' ? liveDelay : 2000);
    }
  }
}

export function DesktopPreview({ followingAction = false }) {
  const container = useRef(null);
  const following = useRef(followingAction);
  const [frame, setFrame] = useState({ url: '', status: 'Connecting' });
  useEffect(() => {
    let inView = false;
    function syncWatching() {
      const dialog = container.current?.closest('dialog');
      if (inView && !document.hidden && (!dialog || dialog.open)) {
        if (watching.has(setFrame)) return;
        watching.set(setFrame, following);
        setFrame(screenFrame);
        if (watching.size === 1) readScreen();
      } else {
        watching.delete(setFrame);
        if (!watching.size) {
          clearTimeout(nextFrame);
          screenRequest?.abort('Preview inactive');
          if (screenFrame.url) URL.revokeObjectURL(screenFrame.url);
          if (previousFrameUrl) URL.revokeObjectURL(previousFrameUrl);
          previousFrameUrl = undefined;
          screenFrame = { url: '', status: 'Connecting' };
          setFrame(screenFrame);
        }
      }
    }
    const observer = new IntersectionObserver(([entry]) => {
      inView = entry.isIntersecting;
      syncWatching();
    });
    observer.observe(container.current);
    const dialog = container.current.closest('dialog');
    const dialogObserver = new MutationObserver(syncWatching);
    if (dialog) dialogObserver.observe(dialog, { attributes: true, attributeFilter: ['open'] });
    document.addEventListener('visibilitychange', syncWatching);
    return () => {
      observer.disconnect();
      dialogObserver.disconnect();
      document.removeEventListener('visibilitychange', syncWatching);
      inView = false;
      syncWatching();
    };
  }, []);
  useEffect(() => {
    following.current = followingAction;
    if (followingAction && watching.has(setFrame) && !screenRequest) {
      clearTimeout(nextFrame);
      readScreen();
    }
  }, [followingAction]);
  return (
    <figure className="computer-screen" ref={container}>
      <div className="computer-screen-frame">
        {frame.url ? <img src={frame.url} alt="Current cloud desktop" /> : <Monitor size={38} strokeWidth={1.1} aria-hidden="true" />}
      </div>
      <figcaption>Cloud desktop <span data-live={frame.status === 'Live'}>{frame.status}</span></figcaption>
    </figure>
  );
}

export default function ComputerChat({ proposal, onConfirm, busy = false, error, desktopUrl, screenAvailable }) {
  const [watch, setWatch] = useState(false);
  const [checkingAccess, setCheckingAccess] = useState(false);
  const [accessMessage, setAccessMessage] = useState('');
  async function requestNotesAccess() {
    if (checkingAccess) return;
    setCheckingAccess(true);
    setAccessMessage('');
    try {
      const result = await request('/api/computer/notes-access', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CloudHand-Action': 'request-notes-access' }, body: '{}',
      });
      setAccessMessage(result.granted
        ? 'Access is ready. Send your Notes request again and confirm it to create and verify the note.'
        : (result.message || 'Review Notes access on this Mac.') + ' Then check access again.');
    } catch (reason) {
      setAccessMessage(reason.message);
    } finally {
      setCheckingAccess(false);
    }
  }
  if (!proposal) return null;
  const mac = proposal.hostRole === 'mac';
  const pending = proposal.status === 'pending';
  const running = busy || proposal.status === 'running';
  const labels = { pending: 'Ready to confirm', complete: 'Complete', expired: 'Request expired', error: 'Action failed' };
  const Icon = mac ? Laptop : Monitor;
  return (
    <section className="chat-computer-action" aria-label="Computer action">
      <header>
        <span className="chat-computer-host"><Icon size={16} aria-hidden="true" />{mac ? 'This Mac' : 'Cloud computer'}</span>
        <span className="chat-computer-state" role="status">{running ? 'Running…' : labels[proposal.status]}</span>
      </header>
      <strong>{proposal.title}</strong>
      {proposal.action?.text && <pre>{proposal.action.text}</pre>}
      {proposal.output && <p>{proposal.status === 'complete' && <Check size={15} aria-hidden="true" />}{proposal.output}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="chat-computer-controls">
        {pending && <button type="button" className="chat-confirm-action" disabled={running}
          onClick={() => onConfirm(proposal)}>{running ? 'Running…' : 'Confirm action'}</button>}
        {mac && ['127.0.0.1', 'localhost', '[::1]'].includes(window.location.hostname)
          && proposal.action?.kind === 'mac-note' && proposal.status === 'error'
          && (['permission', 'ocu-permission'].includes(proposal.errorCode) || (!proposal.errorCode && /Accessibility/i.test(proposal.output))) && (
          <button type="button" className="chat-confirm-action" onClick={requestNotesAccess} disabled={checkingAccess}>
            {checkingAccess ? 'Checking access…' : accessMessage ? 'Check Notes access again' : 'Set up Notes access'}
          </button>
        )}
        {!mac && screenAvailable && (
          <button type="button" className="chat-watch-action" aria-expanded={watch} onClick={() => setWatch(!watch)}>
            <Eye size={16} aria-hidden="true" />{watch ? 'Hide preview' : 'Watch desktop'}
          </button>
        )}
        {!mac && desktopUrl && <a href={desktopUrl} target="_blank" rel="noreferrer">Open desktop controls <ArrowUpRight size={14} /></a>}
      </div>
      {accessMessage && <p role="status">{accessMessage}</p>}
      {mac && <MacLiveView />}
      {watch && !mac && screenAvailable && <DesktopPreview followingAction={running} />}
    </section>
  );
}
