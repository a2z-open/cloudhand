import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Eye, Square } from 'lucide-react';
import './mac-live-view.css';

export default function MacLiveView() {
  const container = useRef(null);
  const video = useRef(null);
  const active = useRef(null);
  const generation = useRef(0);
  const [phase, setPhase] = useState('idle');
  const [message, setMessage] = useState('');
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);
  const stop = useCallback(() => {
    generation.current++;
    const stream = active.current;
    active.current = null;
    if (stream) stream.getTracks().forEach(track => track.stop());
    if (video.current) video.current.srcObject = null;
    setPhase('idle');
  }, []);

  useEffect(() => {
    const dialog = container.current?.closest('dialog');
    const onHide = () => { if (document.hidden) stop(); };
    dialog?.addEventListener('close', stop);
    window.addEventListener('pagehide', stop);
    document.addEventListener('visibilitychange', onHide);
    return () => {
      dialog?.removeEventListener('close', stop);
      window.removeEventListener('pagehide', stop);
      document.removeEventListener('visibilitychange', onHide);
      stop();
    };
  }, [stop]);

  async function start() {
    const attempt = ++generation.current;
    setMessage('');
    if (!navigator.mediaDevices?.getDisplayMedia) {
      setMessage('Open this Mac workspace in a browser that supports window sharing, such as Chrome.');
      return;
    }
    setPhase('choosing');
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: { cursor: 'always' }, audio: false });
      if (attempt !== generation.current || !video.current || document.hidden) {
        stream.getTracks().forEach(track => track.stop());
        if (attempt === generation.current) setPhase('idle');
        return;
      }
      active.current = stream;
      stream.getVideoTracks()[0].addEventListener('ended', stop, { once: true });
      video.current.srcObject = stream;
      await video.current.play();
      if (attempt === generation.current) setPhase('watching');
    } catch (error) {
      if (attempt !== generation.current) return;
      stop();
      setMessage(error.name === 'NotAllowedError' ? 'Window sharing was canceled or permission was declined. Choose a window to try again.' : 'Couldn’t show this window. Check your browser’s screen recording permission and try again.');
    }
  }

  if (!local) return null;
  return <div className="mac-live-view" ref={container}>
    {phase === 'watching'
      ? <button type="button" onClick={stop}><Square size={14} aria-hidden="true" />Stop watching</button>
      : <button type="button" disabled={phase === 'choosing'} onClick={start}>
        <Eye size={16} aria-hidden="true" />{phase === 'choosing' ? 'Choose a window…' : 'Watch this Mac'}
      </button>}
    <video ref={video} muted playsInline hidden={phase !== 'watching'} aria-label="Live preview of your selected Mac window" />
    {phase === 'watching' && <small>Live · Visible only in this tab</small>}
    {message && <small role="status">{message}</small>}
  </div>;
}
