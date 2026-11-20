import { localCodexModel } from './local-codex.mjs';
import { createHash, randomBytes, randomUUID } from 'node:crypto';

const pairLifetimeMs = 10 * 60_000;
const leaseLifetimeMs = 90_000;
const onlineWindowMs = 35_000;
const heartbeatIntervalMs = 5_000;
const maxAttempts = 3;
const maxDevices = 12;
const maxPendingPerDevice = 32;
const maxInboxFilesPerDevice = 12;
const maxInboxTextBytes = 6000;
const actionLifetimeMs = 90_000;
const desktopActionProtocol = 1;
const notesActionProtocol = 2;
const maxActionsPerDevice = 5;
const notesActions = new Set(['open-notes', 'create-note']);
const notesEngines = new Set(['ocu', 'native']);
const actionNames = new Set(['open-calculator', 'open-editor', 'center-pointer', ...notesActions]);
const validNoteTitle = title => typeof title === 'string' && title.isWellFormed() &&
  Buffer.byteLength(title, 'utf8') <= 512 && title === title.trim() && !/[\p{Cc}\u2028\u2029]/u.test(title);
const notesFailures = new Map([
  ['notes_permission', 'Allow the connector’s launcher in System Settings → Privacy & Security → Accessibility on your Mac, then relaunch it.'],
  ['notes_ocu-permission', 'Allow Open Computer Use in System Settings → Privacy & Security → Accessibility on your Mac, then relaunch it.'],
  ['notes_ocu-unavailable', 'Check that the signed Open Computer Use app is installed on your Mac and can start.'],
  ['notes_ocu-target', 'Bring the intended Apple Notes window forward on your Mac before approving again.'],
  ['notes_desktop-locked', 'Wake and unlock your Mac before approving the action again.'],
  ['notes_busy', 'Wait for the current Apple Notes action to finish before approving again.'],
  ['notes_window', 'Open a regular Apple Notes window on your Mac and bring it forward before approving again.'],
  ['notes_postclick-unverified', 'New Note may have been clicked. Check for a new blank note in Apple Notes before approving another request.'],
  ['notes_typing-unverified', 'The note text may have changed. Check its title in Apple Notes before approving another request.'],
  ['desktop_session_unavailable', 'Wake and unlock your Mac before approving the action again.'],
]);
const notesUnconfirmed = 'Check Apple Notes on your Mac before approving another request.';
const unconfirmedNotesErrors = new Set([
  'notes_unverified', 'notes_postclick-unverified', 'notes_typing-unverified', 'desktop_action_unconfirmed',
]);
const historyLimit = 200;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const idPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const reservedBasename = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9]) *\./i;

const secret = () => randomBytes(32).toString('base64url');
const hash = value => createHash('sha256').update(value, 'utf8').digest('hex');
const validId = value => typeof value === 'string' && value.length === 36 && idPattern.test(value);
const validFilename = value => typeof value === 'string' &&
  /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,115}\.txt$/.test(value) && value.endsWith('.txt') &&
  !value.includes('..') && !/[. ]\.txt$/.test(value) && !reservedBasename.test(value);
const label = (value, max) => typeof value === 'string' && value.length <= max &&
  value.trim() && !/[\p{Cc}\p{Cf}]/u.test(value);

export class HandoffError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function validateDelivery(body) {
  const { deviceId, filename, openEditor } = body ?? {};
  if (!validId(deviceId) || typeof openEditor !== 'boolean' || !validFilename(filename)) {
    throw new HandoffError(400, 'Choose a paired device and a safe .txt file name.');
  }
  return { deviceId, filename, openEditor };
}

function publicDelivery(row) {
  return {
    id: row.id,
    runId: row.run_id,
    deviceId: row.device_id,
    filename: row.filename,
    state: row.state,
    ...(row.error && { error: row.error }),
  };
}

function publicAction(row) {
  return {
    id: row.id,
    deviceId: row.device_id,
    action: row.action,
    ...(row.note_title !== null && { title: row.note_title }),
    ...(row.error && { error: row.error }),
    ...(row.notes_engine && { engine: row.notes_engine }),
    state: row.state,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

export function createHandoffs(db, now = Date.now) {
  // Waiting and queued are derived from persisted run status. A delivery never holds
  // another copy of the report and can only lease a successful model reply.
  db.exec(`
    CREATE TABLE IF NOT EXISTS handoff_pair (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      code_hash TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS handoff_devices (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      folder_label TEXT NOT NULL,
      open_editor INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      last_seen INTEGER NOT NULL,
      paused INTEGER NOT NULL DEFAULT 0,
      revoked INTEGER NOT NULL DEFAULT 0,
      desktop_actions INTEGER NOT NULL DEFAULT 0,
      notes_actions INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS handoff_deliveries (
      seq INTEGER PRIMARY KEY,
      id TEXT NOT NULL UNIQUE,
      run_id TEXT NOT NULL REFERENCES runs(id),
      device_id TEXT NOT NULL REFERENCES handoff_devices(id),
      filename TEXT NOT NULL,
      open_editor INTEGER NOT NULL,
      bound INTEGER NOT NULL,
      state TEXT NOT NULL DEFAULT 'pending',
      attempts INTEGER NOT NULL DEFAULT 0,
      lease_hash TEXT,
      lease_until INTEGER,
      error TEXT,
      UNIQUE(run_id, device_id)
    );
    CREATE INDEX IF NOT EXISTS handoff_queue ON handoff_deliveries(device_id, state, seq);
    CREATE INDEX IF NOT EXISTS handoff_expiry ON handoff_deliveries(lease_until) WHERE state = 'leased';
    CREATE UNIQUE INDEX IF NOT EXISTS handoff_bound_run ON handoff_deliveries(run_id) WHERE bound = 1;
    CREATE TABLE IF NOT EXISTS handoff_files (
      id TEXT PRIMARY KEY,
      device_id TEXT NOT NULL REFERENCES handoff_devices(id),
      filename TEXT,
      text TEXT,
      bytes INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS handoff_active_files ON handoff_files(device_id, created_at) WHERE text IS NOT NULL;
    CREATE TABLE IF NOT EXISTS handoff_actions (
      id TEXT PRIMARY KEY,
      device_id TEXT NOT NULL REFERENCES handoff_devices(id),
      action TEXT NOT NULL,
      note_title TEXT,
      error TEXT,
      notes_engine TEXT,
      state TEXT NOT NULL DEFAULT 'queued',
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      lease_hash TEXT
    );
    CREATE INDEX IF NOT EXISTS handoff_action_queue ON handoff_actions(device_id, created_at)
      WHERE state IN ('queued', 'leased');
    CREATE INDEX IF NOT EXISTS handoff_action_expiry ON handoff_actions(expires_at)
      WHERE state IN ('queued', 'leased');
  `);
  if (!db.prepare('PRAGMA table_info(handoff_devices)').all().some(column => column.name === 'desktop_actions')) {
    db.exec('ALTER TABLE handoff_devices ADD COLUMN desktop_actions INTEGER NOT NULL DEFAULT 0');
  }
  if (!db.prepare('PRAGMA table_info(handoff_devices)').all().some(column => column.name === 'notes_actions')) {
    db.exec('ALTER TABLE handoff_devices ADD COLUMN notes_actions INTEGER NOT NULL DEFAULT 0');
  }
  const actionColumns = db.prepare('PRAGMA table_info(handoff_actions)').all();
  if (!actionColumns.some(column => column.name === 'note_title')) {
    db.exec('ALTER TABLE handoff_actions ADD COLUMN note_title TEXT');
  }
  if (!actionColumns.some(column => column.name === 'error')) db.exec('ALTER TABLE handoff_actions ADD COLUMN error TEXT');
  if (!actionColumns.some(column => column.name === 'notes_engine')) db.exec('ALTER TABLE handoff_actions ADD COLUMN notes_engine TEXT');
  const storePair = db.prepare('INSERT OR REPLACE INTO handoff_pair VALUES (1, ?, ?)');
  const consumePair = db.prepare('DELETE FROM handoff_pair WHERE code_hash = ? AND expires_at > ?');
  const countDevices = db.prepare('SELECT COUNT(*) AS total FROM handoff_devices WHERE revoked = 0');
  const addDevice = db.prepare(`
    INSERT INTO handoff_devices (id, token_hash, name, folder_label, open_editor, created_at, last_seen, desktop_actions, notes_actions)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const deviceByToken = db.prepare('SELECT * FROM handoff_devices WHERE token_hash = ? AND revoked = 0');
  const deviceById = db.prepare('SELECT * FROM handoff_devices WHERE id = ?');
  const listDevices = db.prepare('SELECT * FROM handoff_devices ORDER BY revoked, created_at DESC LIMIT ?');
  const touchDevice = db.prepare('UPDATE handoff_devices SET last_seen = ? WHERE id = ? AND last_seen <= ?');
  const pauseDevice = db.prepare('UPDATE handoff_devices SET paused = ? WHERE id = ?');
  const revokeDevice = db.prepare('UPDATE handoff_devices SET revoked = 1 WHERE id = ?');
  const revokeWork = db.prepare(`
    UPDATE handoff_deliveries SET state = 'cancelled', lease_hash = NULL, lease_until = NULL, error = NULL
    WHERE device_id = ? AND state IN ('pending', 'paused', 'leased')
  `);
  const releaseDeviceLease = db.prepare(`
    UPDATE handoff_deliveries SET state = 'pending', lease_hash = NULL, lease_until = NULL, attempts = attempts - 1
    WHERE device_id = ? AND state = 'leased'
  `);
  const inboxRows = db.prepare(`
    SELECT id, device_id, filename, bytes, created_at
    FROM handoff_files WHERE text IS NOT NULL ORDER BY created_at DESC, rowid DESC
  `);
  const inboxFile = db.prepare('SELECT device_id, filename, text FROM handoff_files WHERE id = ?');
  const countInbox = db.prepare('SELECT COUNT(*) AS total FROM handoff_files WHERE device_id = ? AND text IS NOT NULL');
  const saveInbox = db.prepare('INSERT INTO handoff_files (id, device_id, filename, text, bytes, created_at) VALUES (?, ?, ?, ?, ?, ?)');
  // Keep the ID and device association so a delayed retry cannot bring back a deleted upload.
  const clearInboxFile = db.prepare('UPDATE handoff_files SET filename = NULL, text = NULL, bytes = NULL WHERE id = ? AND text IS NOT NULL');
  const clearDeviceInbox = db.prepare('UPDATE handoff_files SET filename = NULL, text = NULL, bytes = NULL WHERE device_id = ? AND text IS NOT NULL');
  const actionById = db.prepare('SELECT * FROM handoff_actions WHERE id = ?');
  const actionByLease = db.prepare('SELECT * FROM handoff_actions WHERE id = ? AND device_id = ? AND lease_hash = ?');
  const activeActions = db.prepare("SELECT * FROM handoff_actions WHERE state IN ('queued', 'leased') ORDER BY created_at DESC, rowid DESC");
  const recentActions = db.prepare("SELECT * FROM handoff_actions WHERE state NOT IN ('queued', 'leased') ORDER BY created_at DESC, rowid DESC LIMIT ?");
  const countActions = db.prepare("SELECT COUNT(*) AS total FROM handoff_actions WHERE device_id = ? AND state IN ('queued', 'leased')");
  const addAction = db.prepare('INSERT INTO handoff_actions (id, device_id, action, note_title, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)');
  const expireActions = db.prepare(`
    UPDATE handoff_actions SET state = CASE state WHEN 'leased' THEN 'unknown' ELSE 'cancelled' END, lease_hash = NULL
    WHERE state IN ('leased', 'queued') AND expires_at <= ?
  `);
  const stopDeviceActions = db.prepare(`
    UPDATE handoff_actions SET state = CASE state WHEN 'leased' THEN 'unknown' ELSE 'cancelled' END, lease_hash = NULL
    WHERE device_id = ? AND state IN ('leased', 'queued')
  `);
  const nextAction = db.prepare(`SELECT * FROM handoff_actions WHERE device_id = ? AND state = 'queued'
    AND (? OR action NOT IN ('open-notes', 'create-note')) AND (? OR action IN ('open-notes', 'create-note'))
    ORDER BY created_at, rowid LIMIT 1`);
  const hasActionLease = db.prepare("SELECT 1 FROM handoff_actions WHERE device_id = ? AND state = 'leased'");
  const claimAction = db.prepare("UPDATE handoff_actions SET state = 'leased', expires_at = ?, lease_hash = ? WHERE id = ?");
  const finishAction = db.prepare('UPDATE handoff_actions SET state = ?, error = ?, notes_engine = ? WHERE id = ?');

  const runById = db.prepare('SELECT status, tool, model_id FROM runs WHERE id = ?');
  const deliveriesWithState = `
    SELECT h.id, h.run_id, h.device_id, h.filename, h.open_editor, h.error,
      CASE
        WHEN h.state IN ('pending', 'paused') AND r.status IN ('error', 'cancelled') THEN 'skipped'
        WHEN h.state = 'pending' AND r.status = 'complete' THEN 'queued'
        WHEN h.state = 'pending' THEN 'waiting'
        ELSE h.state
      END AS state
    FROM handoff_deliveries h JOIN runs r ON r.id = h.run_id
  `;
  const listActiveDeliveries = db.prepare(deliveriesWithState +
    " WHERE h.state IN ('pending', 'leased', 'paused') AND r.status NOT IN ('error', 'cancelled') ORDER BY h.seq DESC");
  const listFinishedDeliveries = db.prepare(deliveriesWithState +
    " WHERE h.state NOT IN ('pending', 'leased', 'paused') OR r.status IN ('error', 'cancelled') ORDER BY h.seq DESC LIMIT ?");
  const deliveryById = db.prepare(deliveriesWithState + ' WHERE h.id = ?');
  const deliveryByRun = db.prepare(deliveriesWithState + ' WHERE h.run_id = ? AND h.device_id = ?');
  const deliveryByBoundRun = db.prepare(deliveriesWithState + ' WHERE h.run_id = ? AND h.bound = 1');
  const countPending = db.prepare(`
    SELECT COUNT(*) AS total FROM handoff_deliveries h JOIN runs r ON r.id = h.run_id
    WHERE h.device_id = ? AND h.state IN ('pending', 'leased', 'paused') AND r.status NOT IN ('error', 'cancelled')
  `);
  const addDelivery = db.prepare(`
    INSERT INTO handoff_deliveries (id, run_id, device_id, filename, open_editor, bound)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const setDeliveryState = db.prepare(`
    UPDATE handoff_deliveries SET state = ?, lease_hash = NULL, lease_until = NULL, error = NULL,
      attempts = CASE WHEN ? THEN attempts - 1 WHEN ? THEN 0 ELSE attempts END
    WHERE id = ?
  `);
  const expireLeases = db.prepare(`
    UPDATE handoff_deliveries SET
      state = CASE WHEN attempts >= ? THEN 'failed' ELSE 'pending' END,
      error = CASE WHEN attempts >= ? THEN 'The device did not confirm receipt.' ELSE NULL END,
      lease_hash = NULL, lease_until = NULL
    WHERE state = 'leased' AND lease_until <= ?
  `);
  const hasLease = db.prepare("SELECT 1 FROM handoff_deliveries WHERE device_id = ? AND state = 'leased'");
  const nextWork = db.prepare(`
    SELECT h.id, h.filename, h.open_editor, r.output
    FROM handoff_deliveries h JOIN runs r ON r.id = h.run_id
    WHERE h.device_id = ? AND h.state = 'pending' AND r.status = 'complete' AND r.tool IS NULL
    ORDER BY h.seq LIMIT 1
  `);
  const claim = db.prepare(`
    UPDATE handoff_deliveries SET state = 'leased', attempts = attempts + 1, lease_hash = ?, lease_until = ?
    WHERE id = ?
  `);
  const ackDelivery = db.prepare('SELECT state, lease_until FROM handoff_deliveries WHERE id = ? AND device_id = ? AND lease_hash = ?');
  const finishDelivery = db.prepare('UPDATE handoff_deliveries SET state = ?, error = ?, lease_until = NULL WHERE id = ?');

  function transaction(work) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function inventory() {
    const time = now();
    expireLeases.run(maxAttempts, maxAttempts, time);
    expireActions.run(time);
    const devices = listDevices.all(historyLimit).map(row => ({
      id: row.id,
      name: row.name,
      folderLabel: row.folder_label,
      openEditor: Boolean(row.open_editor),
      online: !row.revoked && time - row.last_seen < onlineWindowMs,
      paused: Boolean(row.paused),
      revoked: Boolean(row.revoked),
      desktopActions: !row.revoked && Boolean(row.desktop_actions),
      notesActions: !row.revoked && Boolean(row.notes_actions),
    }));
    const deliveries = [...listActiveDeliveries.all(), ...listFinishedDeliveries.all(historyLimit)];
    const actions = [...activeActions.all(), ...recentActions.all(historyLimit)];
    return { devices, deliveries: deliveries.map(publicDelivery), actions: actions.map(publicAction) };
  }

  function startPair() {
    const code = secret();
    const expiresAt = now() + pairLifetimeMs;
    storePair.run(hash(code), expiresAt);
    return { code, expiresAt: new Date(expiresAt).toISOString() };
  }

  function exchange({ code, name, folderLabel, openEditor, desktopActions = false, notesActions: allowNotes = false, platform }) {
    if (typeof code !== 'string' || !tokenPattern.test(code) || !label(name, 80) ||
        !label(folderLabel, 100) || typeof openEditor !== 'boolean' || typeof desktopActions !== 'boolean' ||
        typeof allowNotes !== 'boolean' || (allowNotes && platform !== 'macos')) {
      throw new HandoffError(400, 'Enter a valid pairing code and device settings.');
    }
    return transaction(() => {
      const time = now();
      if (!consumePair.run(hash(code), time).changes) {
        throw new HandoffError(401, 'This pairing code is invalid or expired.');
      }
      if (countDevices.get().total >= maxDevices) throw new HandoffError(429, 'Revoke an older device before pairing another.');
      const deviceId = randomUUID();
      const token = secret();
      addDevice.run(deviceId, hash(token), name.trim(), folderLabel.trim(), Number(openEditor), time, time, Number(desktopActions), Number(allowNotes));
      return { deviceId, token };
    });
  }

  function manageDevice({ deviceId, action } = {}) {
    if (!validId(deviceId) || !['pause', 'resume', 'revoke'].includes(action)) {
      throw new HandoffError(400, 'Choose a device and a valid action.');
    }
    return transaction(() => {
      const device = deviceById.get(deviceId);
      if (!device) throw new HandoffError(404, 'Device not found.');
      if (device.revoked) {
        if (action === 'revoke') return { ok: true };
        throw new HandoffError(409, 'This device has been revoked.');
      }
      expireLeases.run(maxAttempts, maxAttempts, now());
      if (action === 'revoke') {
        revokeDevice.run(deviceId);
        revokeWork.run(deviceId);
        clearDeviceInbox.run(deviceId);
        stopDeviceActions.run(deviceId);
      } else {
        pauseDevice.run(Number(action === 'pause'), deviceId);
        if (action === 'pause') {
          releaseDeviceLease.run(deviceId);
          stopDeviceActions.run(deviceId);
        }
      }
      return { ok: true };
    });
  }

  function matches(row, options) {
    return row
      ? row.device_id === options?.deviceId && row.filename === options.filename && Boolean(row.open_editor) === options.openEditor
      : options === undefined;
  }

  function enqueue(runId, options, bound = false) {
    if (!validId(runId)) throw new HandoffError(400, 'Choose a model run.');
    const { deviceId, filename, openEditor } = options;
    const existing = deliveryByRun.get(runId, deviceId);
    if (existing) {
      if (!matches(existing, options)) throw new HandoffError(409, 'This report already has a delivery for this device.');
      return publicDelivery(existing);
    }
    const run = runById.get(runId);
    if (!run) throw new HandoffError(404, 'Run not found.');
    if (run.tool || run.model_id === localCodexModel.id || ['error', 'cancelled'].includes(run.status)) throw new HandoffError(422, 'Only a successful model reply can be delivered.');
    const device = deviceById.get(deviceId);
    if (!device || device.revoked) throw new HandoffError(422, 'Choose an available paired device.');
    if (openEditor && !device.open_editor) throw new HandoffError(422, 'This device allows saving only.');
    expireLeases.run(maxAttempts, maxAttempts, now());
    if (countPending.get(deviceId).total >= maxPendingPerDevice) throw new HandoffError(429, 'This device’s delivery queue is full.');
    const id = randomUUID();
    addDelivery.run(id, runId, deviceId, filename, Number(openEditor), Number(bound));
    return publicDelivery(deliveryById.get(id));
  }

  function manageDelivery({ id, action } = {}) {
    if (!validId(id) || !['pause', 'resume', 'cancel'].includes(action)) {
      throw new HandoffError(400, 'Choose a delivery and a valid action.');
    }
    return transaction(() => {
      expireLeases.run(maxAttempts, maxAttempts, now());
      const row = deliveryById.get(id);
      if (!row) throw new HandoffError(404, 'Delivery not found.');
      const target = { pause: 'paused', resume: 'pending', cancel: 'cancelled' }[action];
      if (row.state === target || (action === 'resume' && ['waiting', 'queued', 'leased'].includes(row.state))) {
        return publicDelivery(row);
      }
      const allowed = {
        pause: ['waiting', 'queued', 'leased'],
        resume: ['paused', 'failed'],
        cancel: ['waiting', 'queued', 'leased', 'paused', 'failed'],
      };
      if (!allowed[action].includes(row.state)) throw new HandoffError(409, 'This delivery is already finished.');
      if (action === 'resume' && deviceById.get(row.device_id).revoked) {
        throw new HandoffError(409, 'This device has been revoked.');
      }
      if (action === 'resume' && row.state === 'failed' && countPending.get(row.device_id).total >= maxPendingPerDevice) {
        throw new HandoffError(429, 'This device’s delivery queue is full.');
      }
      setDeliveryState.run(target, Number(row.state === 'leased' && action === 'pause'), Number(row.state === 'failed'), id);
      return publicDelivery(deliveryById.get(id));
    });
  }

  function queueAction({ deviceId, action, requestId, title } = {}) {
    if (!validId(deviceId) || !validId(requestId) || !actionNames.has(action)) {
      throw new HandoffError(400, 'Choose a paired device and a supported desktop action.');
    }
    if (action === 'create-note' ? !validNoteTitle(title) : title !== undefined) {
      throw new HandoffError(400, 'Use a single-line note title of up to 512 UTF-8 bytes.');
    }
    const noteTitle = title ?? null;
    return transaction(() => {
      const time = now();
      expireActions.run(time);
      const previous = actionById.get(requestId);
      if (previous) {
        if (previous.device_id !== deviceId || previous.action !== action || previous.note_title !== noteTitle) {
          throw new HandoffError(409, 'This request ID already belongs to a different action.');
        }
        return publicAction(previous);
      }
      const device = deviceById.get(deviceId);
      if (!device || device.revoked || device.paused || !(notesActions.has(action) ? device.notes_actions : device.desktop_actions)) {
        throw new HandoffError(422, 'This device has not enabled this action or is paused.');
      }
      if (time - device.last_seen >= onlineWindowMs) throw new HandoffError(409, 'Connect the device before approving this action.');
      if (countActions.get(deviceId).total >= maxActionsPerDevice) throw new HandoffError(429, 'This device’s desktop action queue is full.');
      addAction.run(requestId, deviceId, action, noteTitle, time, time + actionLifetimeMs);
      return publicAction(actionById.get(requestId));
    });
  }

  function poll(device, time, requestedDesktopProtocol) {
    expireLeases.run(maxAttempts, maxAttempts, time);
    expireActions.run(time);
    if (device.paused || hasLease.get(device.id) || hasActionLease.get(device.id)) return { job: null };
    const supportsNotes = requestedDesktopProtocol === notesActionProtocol && device.notes_actions;
    const supportsDesktop = (requestedDesktopProtocol === desktopActionProtocol || requestedDesktopProtocol === notesActionProtocol) && device.desktop_actions;
    if (supportsNotes || supportsDesktop) {
      const action = nextAction.get(device.id, Number(Boolean(supportsNotes)), Number(Boolean(supportsDesktop)));
      if (action) {
        const lease = secret();
        const expiresAtMs = time + actionLifetimeMs;
        claimAction.run(expiresAtMs, hash(lease), action.id);
        return { job: { kind: 'desktopAction', id: action.id, action: action.action, lease, expiresAtMs,
          ...(action.note_title !== null && { title: action.note_title }) } };
      }
    }
    const row = nextWork.get(device.id);
    if (!row) return { job: null };
    const lease = secret();
    claim.run(hash(lease), time + leaseLifetimeMs, row.id);
    return { job: { id: row.id, filename: row.filename, text: row.output, openEditor: Boolean(row.open_editor), lease } };
  }

  function acknowledge(device, body, time) {
    const { id, outcome, lease, error, engine } = body;
    if (!validId(id) || !['saved', 'failed', 'done'].includes(outcome) ||
        typeof lease !== 'string' || !tokenPattern.test(lease) ||
        (error !== undefined && (typeof error !== 'string' || error.length > 300)) ||
        (engine !== undefined && (outcome !== 'done' || !notesEngines.has(engine)))) {
      throw new HandoffError(400, 'Invalid delivery acknowledgement.');
    }
    const leaseHash = hash(lease);
    const action = actionByLease.get(id, device.id, leaseHash);
    if (action) {
      if (outcome === 'saved' || (engine !== undefined && action.action !== 'create-note')) {
        throw new HandoffError(400, 'Invalid desktop action acknowledgement.');
      }
      const state = action.action === 'create-note' && outcome === 'failed' && unconfirmedNotesErrors.has(error)
        ? 'unknown' : outcome;
      if (action.state === state) return { ok: true };
      if (action.state !== 'leased' || action.expires_at <= time || device.paused) {
        throw new HandoffError(409, 'This desktop action reservation is no longer active.');
      }
      const message = outcome === 'failed' && notesActions.has(action.action)
        ? notesFailures.get(error) ?? notesUnconfirmed : null;
      finishAction.run(state, message, engine ?? null, id);
      return { ok: true };
    }
    if (outcome === 'done') throw new HandoffError(409, 'This desktop action reservation is no longer active.');
    const row = ackDelivery.get(id, device.id, leaseHash);
    if (row?.state === outcome) return { ok: true };
    if (row?.state !== 'leased' || row.lease_until <= time || device.paused) {
      throw new HandoffError(409, 'This delivery reservation is no longer active.');
    }
    finishDelivery.run(outcome, outcome === 'failed' ? 'The device could not save this report. Check the helper and its folder access.' : null, id);
    return { ok: true };
  }

  function shareFile(device, body, time) {
    const { id, name, text } = body;
    const bytes = typeof text === 'string' ? Buffer.byteLength(text, 'utf8') : 0;
    if (Object.keys(body).length !== 4 || !validId(id) || !validFilename(name) || !bytes || bytes > maxInboxTextBytes ||
        !text.trim() || !text.isWellFormed() || text.includes('\0')) {
      throw new HandoffError(400, 'Choose a plain .txt file with up to 6,000 UTF-8 bytes.');
    }
    if (device.paused) throw new HandoffError(409, 'This device is paused.');
    const previous = inboxFile.get(id);
    if (previous) {
      if (previous.device_id !== device.id || (previous.text !== null && (previous.filename !== name || previous.text !== text))) {
        throw new HandoffError(409, 'This file request ID is already in use.');
      }
      return { ok: true, id };
    }
    if (countInbox.get(device.id).total >= maxInboxFilesPerDevice) {
      throw new HandoffError(429, 'This device’s cloud inbox is full.');
    }
    saveInbox.run(id, device.id, name, text, bytes, time);
    return { ok: true, id };
  }

  function listFiles() {
    return { files: inboxRows.all().map(row => ({
      id: row.id,
      deviceId: row.device_id,
      filename: row.filename,
      bytes: row.bytes,
      createdAt: new Date(row.created_at).toISOString(),
    })) };
  }

  function getFile(id) {
    const row = validId(id) && inboxFile.get(id);
    if (!row || row.text === null) throw new HandoffError(404, 'Shared file not found.');
    return { name: row.filename, text: row.text };
  }

  function deleteFile(id) {
    if (!validId(id) || !inboxFile.get(id)) throw new HandoffError(404, 'Shared file not found.');
    clearInboxFile.run(id);
    return { ok: true };
  }

  function authenticatedDevice(token) {
    return typeof token === 'string' && token.length === 43 && tokenPattern.test(token)
      ? deviceByToken.get(hash(token))
      : undefined;
  }

  function deviceRequest(body, token) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HandoffError(400, 'Invalid device request.');
    if (body.op === 'exchange') return exchange(body);
    return transaction(() => {
      const device = authenticatedDevice(token);
      if (!device) throw new HandoffError(401, 'Invalid device credential.');
      const time = now();
      touchDevice.run(time, device.id, time - heartbeatIntervalMs);
      if (body.op === 'poll') return poll(device, time, body.desktopActionProtocol);
      if (body.op === 'ack') return acknowledge(device, body, time);
      if (body.op === 'share') return shareFile(device, body, time);
      throw new HandoffError(400, 'Unknown device request.');
    });
  }

  return {
    inventory, startPair, manageDevice, manageDelivery, deviceRequest, transaction, enqueue,
    authenticatedDevice, listFiles, getFile, deleteFile, queueAction,
    boundDelivery: id => deliveryByBoundRun.get(id),
    matches,
    deliver: body => transaction(() => enqueue(body?.runId, validateDelivery(body))),
  };
}
