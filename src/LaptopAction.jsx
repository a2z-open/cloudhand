import { useEffect, useId, useRef, useState } from 'react';
import { Laptop } from 'lucide-react';
import { laptopActions, laptopActionLabel, laptopActionResult, laptopActionStatus, newerLaptopActionState, supportsLaptopAction, validLaptopNoteTitle } from './laptopActions.js';
import { requestId } from './useCloudRuntime.js';

export function LaptopActionPicker({ device, handoff }) {
  const fieldId = useId();
  const request = useRef(null);
  const [action, setAction] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const available = device.online && !device.paused;

  async function confirm(event) {
    event.preventDefault();
    if (!action || busy || !available) return;
    const id = request.current?.action === action ? request.current.id : requestId();
    request.current = { action, id };
    setBusy(true);
    setError('');
    try {
      await handoff.runDesktopAction(device.id, action, id);
      request.current = null;
      setAction('');
    } catch (reason) {
      setError(reason.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="laptop-action-disclosure">
      <summary>Use this laptop</summary>
      <form className="laptop-action-picker" onSubmit={confirm}>
        <label htmlFor={fieldId}>Action on {device.name}</label>
        <select id={fieldId} value={action} disabled={busy} onChange={event => { setAction(event.target.value); setError(''); }}>
          <option value="">Choose an action</option>
          {Object.entries(laptopActions).filter(([id]) => id !== 'create-note' && supportsLaptopAction(device, id))
            .map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
        <button className="plain-button" type="submit" disabled={!action || busy || !available}>{busy ? 'Confirming…' : 'Confirm action'}</button>
        {!available && <p>{device.paused ? 'Resume this laptop to approve an action.' : 'Connect this laptop to approve an action.'}</p>}
        {error && <p className="form-error" role="alert">{error}</p>}
      </form>
    </details>
  );
}

export function LaptopActionHistory({ handoff }) {
  const entries = handoff.snapshot?.actions ?? [];
  if (!entries.length) return null;
  return (
    <section aria-label="Laptop action history">
      <h3>Laptop actions</h3>
      <ul className="handoff-list">{entries.map(record => {
        const device = handoff.snapshot.devices.find(item => item.id === record.deviceId);
        const resultDetail = laptopActionResult(record);
        return (
          <li key={record.id} className="handoff-item">
            <Laptop size={17} aria-hidden="true" />
            <div>
              <strong>{laptopActionLabel(record)}</strong>
              <p role="status">{laptopActionStatus(record.state, device)}{device && ` · ${device.name}`}</p>
              {resultDetail && <p>{resultDetail}</p>}
            </div>
          </li>
        );
      })}</ul>
    </section>
  );
}

export function LaptopActionTurn({ proposal, handoff, update, onManage }) {
  const selectId = useId();
  const [selection, setSelection] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const devices = handoff.snapshot?.devices?.filter(device => supportsLaptopAction(device, proposal.action)) ?? [];
  const recorded = handoff.snapshot?.actions?.find(record => record.id === proposal.id);
  const target = handoff.snapshot?.devices?.find(device => device.id === (recorded?.deviceId ?? proposal.deviceId));
  const deviceId = proposal.deviceId ?? (devices.some(device => device.id === selection) ? selection : devices[0]?.id);
  const selected = devices.find(device => device.id === deviceId);
  const status = newerLaptopActionState(proposal.status, recorded?.state);
  const canApprove = ['pending', 'approving'].includes(status);
  const label = laptopActionLabel(proposal);
  const resultDetail = laptopActionResult({ ...proposal, ...recorded, state: status });
  const needsNotes = ['open-notes', 'create-note'].includes(proposal.action);
  const invalidTitle = proposal.action === 'create-note' && !validLaptopNoteTitle(proposal.title);
  const available = selected?.online && !selected.paused;

  useEffect(() => {
    if (recorded && status !== proposal.status) {
      update({ ...proposal, deviceId: recorded.deviceId, status });
    }
  }, [recorded, proposal, status, update]);

  async function confirm(event) {
    event.preventDefault();
    if (!selected || busy || !available || invalidTitle) return;
    const approved = { ...proposal, deviceId: selected.id, status: 'approving' };
    update(approved);
    setBusy(true);
    setError('');
    try {
      const result = await handoff.runDesktopAction(selected.id, proposal.action, proposal.id, proposal.title);
      update({ ...approved, status: result.state });
    } catch (reason) {
      setError(reason.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="chat-computer-action" aria-label="Laptop action">
      <header>
        <span className="chat-computer-host"><Laptop size={16} aria-hidden="true" /> {target?.name || 'Paired laptop'}</span>
        <span className="chat-computer-state" role="status">{laptopActionStatus(status, target)}</span>
      </header>
      <strong>{label}</strong>
      {invalidTitle && <p className="form-error">Enter a single-line note title of up to 512 UTF-8 bytes.</p>}
      {!handoff.enabled && canApprove && <p>Laptop actions are unavailable in this workspace.</p>}
      {handoff.enabled && canApprove && !invalidTitle && (!selected
        ? <div className="laptop-action-picker"><p>{!handoff.snapshot ? 'Checking paired laptops…' : needsNotes
          ? 'Pair your Mac using the latest connector and allow Apple Notes actions during setup.'
          : 'Enable desktop actions in the connector on a paired laptop.'}</p>
          <button type="button" className="text-button" onClick={onManage}>Manage laptops</button></div>
        : <form className="laptop-action-picker laptop-action-picker--chat" onSubmit={confirm}>
          <label htmlFor={selectId}>Laptop</label>
          <select id={selectId} value={deviceId} disabled={busy || Boolean(proposal.deviceId)} onChange={event => setSelection(event.target.value)}>
            {devices.map(device => <option key={device.id} value={device.id}>
              {device.name} · {device.paused ? 'Paused' : device.online ? 'Online' : 'Offline'}
            </option>)}
          </select>
          <button className="chat-confirm-action" type="submit" disabled={busy || !available}>{busy ? 'Confirming…' : status === 'approving' ? 'Retry confirmation' : 'Confirm action'}</button>
          {!available && <p>{selected.paused ? 'Resume this laptop to approve an action.' : 'Connect this laptop to approve an action.'}</p>}
        </form>)}
      {error && <p className="form-error" role="alert">{error}</p>}
      {resultDetail && <p>{resultDetail}</p>}
    </section>
  );
}
