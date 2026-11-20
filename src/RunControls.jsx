import React, { useState } from 'react';
import { Pause, Play, RotateCcw, Square } from 'lucide-react';
import './RunControls.css';

export function RunControls({ runId, status, interrupted, codex, onControl }) {
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');
  const stoppable = ['queued', 'working', 'paused'].includes(status);
  if (!runId || (!stoppable && !interrupted && !error && !(codex && status === 'cancelled'))) return null;

  async function change(action) {
    if (pending) return;
    setPending(action);
    setError('');
    try {
      await onControl(runId, action);
    } catch (err) {
      setError(err.message);
    } finally {
      setPending('');
    }
  }

  const resume = status === 'paused' || interrupted;
  const Icon = interrupted ? RotateCcw : resume ? Play : Pause;
  const label = interrupted ? 'Retry run' : resume ? 'Resume run' : 'Pause run';
  return (
    <div className="model-run-controls">
      {(stoppable || (interrupted && !codex)) && <div className="model-run-buttons" role="group" aria-label="Run controls">
        {!codex && <button type="button" className="plain-button" disabled={Boolean(pending)} onClick={() => change(resume ? 'resume' : 'pause')}>
          <Icon size={14} aria-hidden="true" />{pending && pending !== 'cancel' ? 'Updating…' : label}
        </button>}
        {stoppable && <button type="button" className="plain-button" disabled={Boolean(pending)} onClick={() => change('cancel')}>
          <Square size={12} aria-hidden="true" />{pending === 'cancel' ? 'Cancelling…' : 'Cancel run'}
        </button>}
      </div>}
      {status === 'paused' && <p>Resuming starts a fresh model request. Earlier requests may still count toward usage.</p>}
      {codex && status === 'cancelled' && <p>Changes made before cancellation may still be in the workspace.</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
    </div>
  );
}
