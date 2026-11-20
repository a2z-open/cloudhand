import { useEffect, useRef, useState } from 'react';
import { ArrowDownToLine, ArrowUpRight, FileText, Laptop, X } from 'lucide-react';
import { LaptopActionHistory, LaptopActionPicker } from './LaptopAction.jsx';
import './handoff.css';

function deviceStatus(device) {
  return device.revoked ? 'Unpaired' : device.paused ? 'Paused' : device.online ? 'Online' : 'Offline';
}

const deliveryStatus = {
  waiting: 'Waiting for cloud reply',
  queued: 'Queued for laptop',
  leased: 'Saving to laptop',
  paused: 'Delivery paused',
  saved: 'Saved to laptop',
  failed: 'Delivery failed',
  cancelled: 'Delivery canceled',
  skipped: 'Delivery skipped',
};

function deliveryLabel(state, device) {
  if (state === 'queued' && device?.paused) return 'Laptop paused';
  if (state === 'queued' && device && !device.online) return 'Waiting for laptop';
  return deliveryStatus[state] || state;
}

function Delivery({ delivery, device, action, busy, conversation }) {
  const state = delivery.state;
  const inProgress = ['waiting', 'queued', 'leased'].includes(state);
  const canRetry = state === 'failed' && !device?.revoked;
  const canResume = state === 'paused' || canRetry;
  const canCancel = inProgress || state === 'paused' || state === 'failed';
  return (
    <li className="handoff-item">
      <FileText size={17} aria-hidden="true" />
      <div>
        <strong>{delivery.filename}</strong>
        <p role="status">{deliveryLabel(state, device)}{device && ` · ${device.name}`}</p>
        {delivery.error && <p className="form-error">{delivery.error}</p>}
        {conversation && <button className="file-task" type="button" onClick={conversation}>Open conversation <ArrowUpRight size={13} /></button>}
        {canCancel && <div className="handoff-actions">
          {(inProgress || canResume) && <button type="button" className="plain-button" disabled={busy}
            onClick={() => action(inProgress ? 'pause' : 'resume')}>
            {inProgress ? 'Pause delivery' : canRetry ? 'Retry delivery' : 'Resume delivery'}
          </button>}
          <button type="button" className="plain-button" disabled={busy} onClick={() => action('cancel')}>Cancel delivery</button>
        </div>}
      </div>
    </li>
  );
}

export function HandoffPanel({ handoff, runs, onOpenTask }) {
  const [pairing, setPairing] = useState(null);
  const [busy, setBusy] = useState('');
  const [confirm, setConfirm] = useState(null);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const [expired, setExpired] = useState(false);
  const devices = handoff.snapshot?.devices ?? [];
  const deliveries = handoff.snapshot?.deliveries ?? [];
  const paired = devices.filter(device => !device.revoked);

  useEffect(() => {
    if (!pairing) return;
    const timer = setTimeout(() => setExpired(true), Math.max(0, Date.parse(pairing.expiresAt) - Date.now()));
    return () => clearTimeout(timer);
  }, [pairing]);

  async function perform(key, action) {
    if (busy) return;
    setBusy(key);
    setError('');
    try { await action(); }
    catch (reason) { setError(reason instanceof TypeError ? 'Could not reach the workspace. Try again.' : reason.message); }
    finally { setBusy(''); }
  }

  return (
    <section className="handoff-panel" aria-labelledby="handoff-title">
      <div>
        <h3 id="handoff-title">Connected laptops</h3>
        <p>Cloud runs can continue on Akamai while your laptop sleeps. The connector saves queued replies to your chosen folder when the laptop is awake and the connector is running.</p>
      </div>
      <details className="handoff-setup" open={!paired.length || Boolean(pairing) || undefined}>
        <summary>Pair a laptop</summary>
        <ol>
          <li><a href="/downloads/cloudhand-connector.zip" download>Download the connector <ArrowDownToLine size={13} aria-hidden="true" /></a> on your laptop.</li>
          <li>Unzip it and open the setup launcher for Mac or Windows. Choose the folder where CloudHand can save replies.</li>
          <li>Generate a pairing code below and enter it during setup.</li>
        </ol>
        <button className="plain-button" type="button" disabled={Boolean(busy)} onClick={() => perform('pair', async () => {
          const next = await handoff.pair();
          setExpired(false);
          setCopied(false);
          setPairing(next);
        })}>{busy === 'pair' ? 'Creating code…' : pairing ? 'Generate a new code' : 'Generate pairing code'}</button>
        {pairing && <div className="handoff-code" role="status">
          {expired ? <p>Code expired. Generate a new code to pair a laptop.</p> : <>
            <code>{pairing.code}</code>
            {navigator.clipboard && <button className="plain-button" type="button" onClick={async () => {
              try { await navigator.clipboard.writeText(pairing.code); setCopied(true); }
              catch { setError('Clipboard unavailable. Select the pairing code to copy it.'); }
            }}>{copied ? 'Code copied' : 'Copy code'}</button>}
            <p>Expires at {new Date(pairing.expiresAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.</p>
          </>}
        </div>}
      </details>
      {handoff.error && <p role="status">{handoff.error}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {paired.length > 0 && <ul className="handoff-list" aria-label="Paired laptops">{paired.map(device => (
        <li key={device.id} className="handoff-item">
          <Laptop size={18} aria-hidden="true" />
          <div>
            <strong>{device.name}</strong>
            <p>{deviceStatus(device)} · {device.folderLabel}{device.openEditor && ' · Can open replies'}</p>
            <div className="handoff-actions">
              <button type="button" className="plain-button" disabled={Boolean(busy)} onClick={() => perform(device.id, () => handoff.deviceAction(device.id, device.paused ? 'resume' : 'pause'))}>{device.paused ? 'Resume laptop' : 'Pause laptop'}</button>
              <button type="button" className="plain-button" disabled={Boolean(busy)} onClick={() => setConfirm(device.id)}>Unpair</button>
            </div>
            {(device.desktopActions || device.notesActions) && <LaptopActionPicker device={device} handoff={handoff} />}
            {confirm === device.id && <div className="handoff-confirm">
              <p>Unpair {device.name}? Pending deliveries to this laptop will be canceled.</p>
              <div className="handoff-actions">
                <button type="button" className="plain-button" disabled={Boolean(busy)} onClick={() => perform(device.id, async () => {
                  await handoff.deviceAction(device.id, 'revoke');
                  setConfirm(null);
                })}>Unpair laptop</button>
                <button type="button" className="plain-button" onClick={() => setConfirm(null)}>Keep paired</button>
              </div>
            </div>}
          </div>
        </li>
      ))}</ul>}
      <div>
        <h3>Deliveries</h3>
        {deliveries.length ? <ul className="handoff-list">{deliveries.map(delivery => {
          const taskId = runs.find(run => run.id === delivery.runId)?.taskId;
          return <Delivery key={delivery.id} delivery={delivery} device={devices.find(device => device.id === delivery.deviceId)}
            action={action => perform(delivery.id, () => handoff.deliveryAction(delivery.id, action))} busy={Boolean(busy)}
            conversation={taskId ? () => onOpenTask(taskId) : null} />;
        })}</ul> : <p>{handoff.snapshot ? 'No replies queued for delivery yet.' : 'Checking deliveries…'}</p>}
      </div>
      <LaptopActionHistory handoff={handoff} />
    </section>
  );
}

export function ReplyDeliveries({ handoff, runId, onManage }) {
  const deliveries = handoff.snapshot?.deliveries?.filter(delivery => delivery.runId === runId) ?? [];
  if (!deliveries.length) return null;
  return (
    <div className="reply-deliveries">
      <ul aria-label="Reply deliveries">{deliveries.map(delivery => {
        const device = handoff.snapshot.devices.find(item => item.id === delivery.deviceId);
        return <li key={delivery.id}><Laptop size={14} aria-hidden="true" /> <span role="status">{deliveryLabel(delivery.state, device)} · {delivery.filename}</span></li>;
      })}</ul>
      <button className="text-button" type="button" onClick={onManage}>Manage deliveries</button>
    </div>
  );
}

export function HandoffDestination({ handoff, destination, runId, onSave, onClose, onManage }) {
  const dialog = useRef(null);
  const [deviceId, setDeviceId] = useState(destination?.deviceId ?? '');
  const [filename, setFilename] = useState(destination?.filename ?? 'cloudhand-reply.txt');
  const [openEditor, setOpenEditor] = useState(destination?.openEditor ?? false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const paired = handoff.snapshot?.devices?.filter(device => !device.revoked) ?? [];
  const existing = handoff.snapshot?.deliveries?.filter(delivery => delivery.runId === runId) ?? [];
  const devices = paired.filter(device => !existing.some(delivery => delivery.deviceId === device.id));
  const device = devices.find(item => item.id === deviceId);
  const name = filename.trim();
  const validFilename = /^[a-z0-9][a-z0-9 ._-]{0,115}\.txt$/i.test(name)
    && !name.includes('..') && !/[. ]\.txt$/i.test(name);

  useEffect(() => { dialog.current?.showModal(); }, []);

  async function submit(event) {
    event.preventDefault();
    if (pending) return;
    const next = device ? { deviceId, filename: name, openEditor: openEditor && Boolean(device.openEditor) } : null;
    if (!runId) { onSave(next); dialog.current.close(); return; }
    if (!next) return;
    setPending(true);
    setError('');
    try {
      await handoff.deliver(runId, next);
      dialog.current.close();
    } catch (reason) {
      setError(reason instanceof TypeError ? 'Could not reach the workspace. Try again.' : reason.message);
    } finally {
      setPending(false);
    }
  }

  return (
    <dialog ref={dialog} className="handoff-destination" aria-labelledby="destination-title" onClose={onClose}
      onCancel={event => { if (pending) event.preventDefault(); }}
      onClick={event => { if (event.target === dialog.current && !pending) dialog.current.close(); }}>
      <form onSubmit={submit}>
        <header>
          <h2 id="destination-title">{runId ? 'Send reply to laptop' : 'Result destination'}</h2>
          <button type="button" className="icon-button" aria-label="Close result destination" disabled={pending}
            onClick={() => dialog.current.close()}><X size={19} /></button>
        </header>
        <label htmlFor="handoff-device">Where to keep this reply</label>
        <select id="handoff-device" autoFocus value={deviceId} disabled={pending} onChange={event => {
          setDeviceId(event.target.value);
          setOpenEditor(false);
        }}>
          <option value="" disabled={Boolean(runId)}>{runId ? 'Choose a paired laptop' : 'Cloud only'}</option>
          {deviceId && !device && <option value={deviceId} disabled>Laptop unavailable</option>}
          {devices.map(item => <option key={item.id} value={item.id}>{item.name} · {deviceStatus(item)}</option>)}
        </select>
        {device ? <>
          <p>Keep the reply in cloud history and save a text file in <strong>{device.folderLabel}</strong> on {device.name}. Offline deliveries wait for the connector.</p>
          <label htmlFor="handoff-filename">File name</label>
          <input id="handoff-filename" value={filename} maxLength={120} required disabled={pending} onChange={event => setFilename(event.target.value)} aria-describedby="handoff-filename-hint" />
          <small id="handoff-filename-hint">Use letters, numbers, spaces, periods, hyphens or underscores, then .txt.</small>
          {device.openEditor && <label className="handoff-check">
            <input type="checkbox" checked={openEditor} disabled={pending} onChange={event => setOpenEditor(event.target.checked)} />
            Open in the laptop’s editor after saving
          </label>}
        </> : <p>{devices.length ? 'Cloud replies are available under Recent tasks.' : paired.length ? 'This reply already has a delivery for each paired laptop.' : 'Pair a laptop to save replies into a folder you choose.'}</p>}
        <div className="handoff-destination-actions">
          <button className="text-button" type="button" disabled={pending} onClick={onManage}>Manage laptops</button>
          <button type="submit" className="primary-button" disabled={pending || ((Boolean(runId) || Boolean(deviceId)) && (!device || !validFilename))}>
            {pending ? 'Queuing…' : runId ? 'Queue delivery' : 'Use destination'}
          </button>
        </div>
        {error && <p className="form-error" role="alert">{error}</p>}
      </form>
    </dialog>
  );
}

export function SharedLaptopFiles({ handoff, onAttach, onClose }) {
  const dialog = useRef(null);
  const listFiles = useRef(handoff.files);
  const [files, setFiles] = useState(null);
  const [busy, setBusy] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    dialog.current?.showModal();
    listFiles.current().then(result => {
      if (!Array.isArray(result.files)) throw new Error('Could not load shared files.');
      if (active) setFiles(result.files);
    }).catch(reason => {
      if (active) {
        setFiles([]);
        setError(reason.message || 'Could not load shared files.');
      }
    });
    return () => { active = false; };
  }, []);

  async function perform(id, action) {
    if (busy) return;
    setBusy(id);
    setError('');
    try {
      if (action === 'delete') {
        await handoff.deleteFile(id);
        setFiles(previous => previous.filter(item => item.id !== id));
        setConfirm('');
      } else {
        const result = await handoff.readFile(id);
        if (typeof result.name !== 'string' || typeof result.text !== 'string') throw new Error('This file could not be read as plain text.');
        const problem = onAttach(new File([result.text], result.name, { type: 'text/plain' }));
        if (problem) throw new Error(problem);
        dialog.current?.close();
      }
    } catch (reason) {
      setError(reason instanceof TypeError ? 'Could not reach the workspace. Try again.' : reason.message);
    } finally {
      setBusy('');
    }
  }

  return (
    <dialog ref={dialog} className="handoff-destination" aria-labelledby="shared-files-title" onClose={onClose}
      onCancel={event => { if (busy) event.preventDefault(); }}
      onClick={event => { if (event.target === dialog.current && !busy) dialog.current.close(); }}>
      <div className="handoff-file-picker">
        <header>
          <h2 id="shared-files-title">Shared laptop files</h2>
          <button type="button" className="icon-button" aria-label="Close shared laptop files" disabled={Boolean(busy)}
            onClick={() => dialog.current.close()}><X size={19} /></button>
        </header>
        <p>Share a text file from the connector on your laptop. An attached file is sent to Akamai when you send your next message.</p>
        {files === null ? <p role="status">Loading shared files…</p> : !files.length && !error
          ? <p role="status">You haven’t shared any files yet.</p> : null}
        {files?.length > 0 && <ul className="handoff-list">{files.map(file => {
          const device = handoff.snapshot?.devices.find(item => item.id === file.deviceId);
          return (
            <li key={file.id} className="handoff-item">
              <FileText size={17} aria-hidden="true" />
              <div>
                <strong>{file.filename}</strong>
                <p>{device?.name || 'Laptop'} · {new Intl.NumberFormat().format(file.bytes)} bytes</p>
                {confirm === file.id ? <div className="handoff-confirm">
                  <p>Delete the shared copy of {file.filename} from your workspace? Copies already attached to chats stay in those chats.</p>
                  <div className="handoff-actions">
                    <button type="button" className="plain-button" disabled={Boolean(busy)} onClick={() => perform(file.id, 'delete')}>Delete shared copy</button>
                    <button type="button" className="plain-button" disabled={Boolean(busy)} onClick={() => setConfirm('')}>Keep shared copy</button>
                  </div>
                </div> : <div className="handoff-actions">
                  <button type="button" className="plain-button" aria-label={`Attach ${file.filename}`} disabled={Boolean(busy)} onClick={() => perform(file.id, 'attach')}>{busy === file.id ? 'Attaching…' : 'Attach'}</button>
                  <button type="button" className="text-button" aria-label={`Delete shared copy of ${file.filename}`} disabled={Boolean(busy)} onClick={() => setConfirm(file.id)}>Delete shared copy</button>
                </div>}
              </div>
            </li>
          );
        })}</ul>}
        {error && <p className="form-error" role="alert">{error}</p>}
      </div>
    </dialog>
  );
}
