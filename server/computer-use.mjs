import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, promisify } from 'node:util';
import { cloudApps, computerIntent, macAppIds } from '../src/computerIntent.js';
import { clickMacPointer, macClickAvailable, macPointerAvailable, moveMacPointer } from './mac-pointer.mjs';

const execute = promisify(execFile);
const socketPath = '/run/cloudhand-desktop-chat.sock';
const expiresAfter = 15 * 60_000;
const notesHelper = fileURLToPath(new URL('../connector/notes_cursor.py', import.meta.url));

function callNotesHelper(command, payload) {
  return new Promise((resolve, reject) => {
    const child = execFile('python3', [notesHelper, command], {
      timeout: command === 'create' ? 35_000 : 15_000, killSignal: 'SIGKILL', maxBuffer: 4096,
    }, (error, stdout) => {
      if (error?.code === 'ENOENT') return reject(new ComputerError(422, 'Install Python 3 on the Mac to use CloudHand with Notes.'));
      if (error) return reject(error);
      let result;
      try { result = JSON.parse(stdout); } catch { return reject(new Error('Invalid Notes reply.')); }
      if (result?.ok === true || (result?.ok === false && typeof result.error === 'string')) return resolve(result);
      reject(new Error('Invalid Notes reply.'));
    });
    child.stdin.on('error', () => {});
    child.stdin.end(payload === undefined ? undefined : JSON.stringify(payload));
  });
}

async function createMacNote(title) {
  const result = await callNotesHelper('create', { title });
  if (!result.ok) throw new ComputerError(422, result.error, result.code);
  return result.engine;
}

export async function requestMacNotesAccess() {
  const result = await callNotesHelper('request-access');
  return result.ok ? { granted: true } : { granted: false, message: result.error, code: result.code };
}

export class ComputerError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}

function callDesktop(action) {
  return new Promise((resolve, reject) => {
    const socket = createConnection(socketPath);
    let reply = '';
    const scratchpad = action.kind === 'ocu-scratchpad';
    socket.setTimeout(scratchpad || action.kind === 'cloud-calculate' ? 25000 : 5000, () => socket.destroy(new Error('Desktop timed out.')));
    socket.setEncoding('utf8');
    socket.on('error', reject);
    socket.on('connect', () => socket.write(JSON.stringify(action) + '\n'));
    socket.on('data', part => {
      reply += part;
      if (Buffer.byteLength(reply) > (scratchpad ? 50_000 : 4096)) socket.destroy(new Error('Invalid desktop reply.'));
    });
    socket.on('end', () => {
      try {
        const result = JSON.parse(reply);
        if (result.ok === true) return resolve(result);
        if (result.error === 'outside-screen') return reject(new ComputerError(422, 'That position is outside the cloud desktop.'));
        if (result.error === 'scratchpad-changed') return reject(new ComputerError(409, 'The scratchpad changed after the last verified edit. Your current text was preserved. Start a new scratchpad to continue from chat.'));
        if (result.error === 'desktop-busy') return reject(new ComputerError(409, 'The cloud desktop is busy with another action. Ask again in a moment.'));
      } catch {
        // A missing or malformed reply means the action could not be verified.
      }
      reject(new Error('Desktop action failed.'));
    });
  });
}

export async function createComputerUse({
  db, tools = [], macDraft = false, executeTool, openDraft,
  hostRole = process.platform === 'darwin' ? 'mac' : 'linux',
  desktopReady = async () => (await stat(socketPath)).isSocket(),
  isolatedCalculator = false,
  calculatorReady = async () => (await callDesktop({ kind: 'capabilities' })).openComputerUse === true,
  scratchpadReady = async () => (await callDesktop({ kind: 'capabilities' })).scratchpad === true,
  macPointerReady = macPointerAvailable, macPointerAction = moveMacPointer,
  macClickReady = macClickAvailable, macClickAction = clickMacPointer,
  macNotesAction = createMacNote,
  desktopAction = callDesktop, openDownloads = () => execute('/usr/bin/open', ['-a', 'Finder', join(homedir(), 'Downloads')], { timeout: 10000 }),
}) {
  const cloud = hostRole === 'linux' && await Promise.resolve().then(desktopReady).catch(() => false);
  const [macPointer, macClick] = hostRole === 'mac' ? await Promise.all([
    Promise.resolve().then(macPointerReady).catch(() => false),
    Promise.resolve().then(macClickReady).catch(() => false),
  ]) : [false, false];
  const appLabels = new Map(tools.filter(t => t.id.startsWith('open-') && macAppIds.has(t.id.slice(5)))
    .map(t => [t.id.slice(5), t.label.replace(/^Open /, '')]));
  const capabilities = { hostRole, apps: [...appLabels.values()], downloads: hostRole === 'mac', draft: macDraft, cloudDesktop: cloud, macNotes: hostRole === 'mac' };
  capabilities.cloudCalculator = (isolatedCalculator || cloud) && await Promise.resolve().then(calculatorReady).catch(() => false) === true;
  capabilities.scratchpad = cloud && await Promise.resolve().then(scratchpadReady).catch(() => false) === true;
  capabilities.cloudApps = cloud ? Object.values(cloudApps) : [];
  capabilities.pointer = cloud || macPointer;
  capabilities.click = cloud || macClick;
  capabilities.screen = cloud;
  db.exec(`CREATE TABLE IF NOT EXISTS computer_actions (
    id TEXT PRIMARY KEY, action TEXT NOT NULL, title TEXT NOT NULL, status TEXT NOT NULL,
    created INTEGER NOT NULL, output TEXT NOT NULL DEFAULT '', error_code TEXT
  )`);
  if (!db.prepare("SELECT 1 FROM pragma_table_info('computer_actions') WHERE name='error_code'").get()) {
    db.exec('ALTER TABLE computer_actions ADD COLUMN error_code TEXT');
  }
  const lookup = db.prepare('SELECT * FROM computer_actions WHERE id=?');
  db.exec('CREATE TABLE IF NOT EXISTS scratchpad_receipts (action_id TEXT PRIMARY KEY, document_id TEXT NOT NULL, text TEXT NOT NULL, digest TEXT NOT NULL)');
  const scratchpadParent = db.prepare("SELECT r.* FROM scratchpad_receipts r JOIN computer_actions a ON a.id=r.action_id WHERE a.status='complete' AND r.action_id=?");
  const scratchpadVersion = db.prepare('SELECT text FROM scratchpad_receipts WHERE document_id=? AND digest=? LIMIT 1');
  const saveScratchpad = db.prepare('INSERT INTO scratchpad_receipts(action_id, document_id, text, digest) VALUES(?,?,?,?)');
  const insert = db.prepare("INSERT INTO computer_actions(id,action,title,status,created) VALUES(?,?,?,'pending',?)");
  const claim = db.prepare("UPDATE computer_actions SET status='running' WHERE id=? AND status='pending'");
  const finish = db.prepare('UPDATE computer_actions SET status=?,output=?,error_code=? WHERE id=?');
  db.prepare("UPDATE computer_actions SET status='error',output='The workspace restarted before it could verify this action.' WHERE status='running'").run();
  function describe(action) {
    if (action.kind === 'ocu-scratchpad' && capabilities.scratchpad) {
      return { create: 'Create a cloud scratchpad', replace: 'Replace the text in your cloud scratchpad', append: 'Append to your cloud scratchpad' }[action.operation];
    }
    if (action.kind === 'app' && hostRole === 'mac' && appLabels.has(action.app)) return 'Open ' + appLabels.get(action.app);
    if (action.kind === 'downloads' && capabilities.downloads) return 'Open Downloads in Finder';
    if (action.kind === 'draft' && macDraft) return 'Create a TextEdit document';
    if (action.kind === 'mac-note' && capabilities.macNotes) {
      return action.title ? 'Create “' + action.title + '” in Apple Notes' : 'Create a new note in Apple Notes';
    }
    if (action.kind === 'cloud-calculate') {
      if (!capabilities.cloudCalculator) throw new ComputerError(422, 'Calculator control is unavailable on this computer.');
      return 'Calculate ' + action.left + ' ' + ({ '*': '×', '/': '÷' }[action.operator] ?? action.operator) + ' ' + action.right + ' in the cloud Calculator';
    }
    if (action.kind === 'cloud-note' && cloud) return 'Display a note on the cloud desktop';
    if (action.kind === 'cloud-terminal' && cloud) return 'Open a cloud terminal window';
    if (action.kind === 'cloud-app' && cloud && Object.hasOwn(cloudApps, action.app)) return 'Open ' + cloudApps[action.app] + ' on the cloud desktop';
    if ((action.kind === 'cloud-pointer' && cloud) || (action.kind === 'mac-pointer' && hostRole === 'mac' && capabilities.pointer)) {
      const destination = action.target ? 'the ' + action.target : '(' + action.x + ', ' + action.y + ')';
      return (cloud ? 'Move the cloud pointer to ' : 'Move the Mac pointer to ') + destination;
    }
    if (action.kind === 'mac-click' && hostRole === 'mac' && !capabilities.click) {
      throw new ComputerError(422, 'Mac clicks need an unlocked desktop and Accessibility permission for the CloudHand workspace process in System Settings. Once enabled, send the request again.');
    }
    if ((action.kind === 'cloud-click' && cloud) || (action.kind === 'mac-click' && hostRole === 'mac' && capabilities.click)) {
      const target = action.target ? 'the ' + action.target : 'x' in action ? '(' + action.x + ', ' + action.y + ')' : 'the current pointer position';
      return 'Click at ' + target + (cloud ? ' on the cloud desktop' : ' on the Mac');
    }
    throw new ComputerError(422, 'This action is unavailable on the connected computer.');
  }
  function get(id) {
    const row = typeof id === 'string' && lookup.get(id);
    if (!row) throw new ComputerError(404, 'Computer action not found.');
    if (row.status === 'pending' && Date.now() - row.created >= expiresAfter) {
      row.status = 'expired';
      row.output = 'This request expired. Ask again to run it.';
      finish.run(row.status, row.output, null, id);
    }
    return { id, action: JSON.parse(row.action), title: row.title, hostRole, status: row.status, output: row.output,
      ...(row.error_code && { errorCode: row.error_code }) };
  }
  function plan(input, previousActionId) {
    if (typeof input !== 'string' || Buffer.byteLength(input) > 20_000) throw new ComputerError(400, 'Enter a computer request under 20,000 bytes.');
    const action = computerIntent(input, hostRole);
    if (!action) {
      if (/\b(?:calculator|xcalc|calculate|multiply|divide|subtract)\b/i.test(input)) throw new ComputerError(422, 'The cloud Calculator supports two whole numbers from 0 to 9999 with +, −, × or ÷. Division needs a nonzero divisor.');
      const examples = cloud ? '“Open Calculator” or “Move the mouse to the center”' : '“Open Downloads in Finder” or “Create a TextEdit document: Hello”';
      throw new ComputerError(422, 'Try ' + examples + '.');
    }
    if ('text' in action && (!action.text.trim() || action.text.includes('\0') || Buffer.byteLength(action.text) > 16000)) {
      throw new ComputerError(400, 'Enter between 1 and 16,000 bytes of note text.');
    }
    if (action.kind === 'mac-note' && (Buffer.byteLength(action.title) > 512 || /[\u0000-\u001F\u007F-\u009F\u2028\u2029\uD800-\uDFFF]/u.test(action.title))) {
      throw new ComputerError(400, 'Enter a single-line note title up to 512 UTF-8 bytes.');
    }
    if (action.kind === 'ocu-scratchpad') {
      if (Buffer.byteLength(action.text) > 8000 || /[\uD800-\uDFFF]/u.test(action.text)) throw new ComputerError(400, 'A scratchpad can hold up to 8,000 UTF-8 bytes.');
      if (action.operation !== 'create') {
        const parent = typeof previousActionId === 'string' && scratchpadParent.get(previousActionId);
        if (!parent) throw new ComputerError(422, 'Create a scratchpad in this chat first.');
        if (action.operation === 'append' && Buffer.byteLength(parent.text + action.text) > 8000) throw new ComputerError(400, 'This edit exceeds the 8,000-byte scratchpad limit.');
        action.scratchpadId = parent.document_id;
        action.previousTextHash = parent.digest;
      }
    }
    const title = describe(action);
    const id = randomUUID();
    insert.run(id, JSON.stringify(action), title, Date.now());
    return get(id);
  }
  async function confirm(body) {
    const proposal = get(body?.id);
    if (!isDeepStrictEqual(proposal.action, body?.action)) throw new ComputerError(409, 'The action differs from its preview.');
    if (proposal.status !== 'pending') return proposal;
    const { action, id } = proposal;
    describe(action);
    if (!claim.run(id).changes) return get(id);
    try {
      let output;
      switch (action.kind) {
        case 'ocu-scratchpad': {
          const previous = action.operation === 'append' ? scratchpadVersion.get(action.scratchpadId, action.previousTextHash)?.text : '';
          if (previous === undefined) throw new ComputerError(409, 'The previous scratchpad edit is unavailable.');
          const receipt = await desktopAction(action);
          if (receipt?.ok !== true || receipt.engine !== 'open-computer-use' || typeof receipt.scratchpadId !== 'string' ||
              !/^[0-9a-f]{32}$/.test(receipt.scratchpadId) || (action.scratchpadId && receipt.scratchpadId !== action.scratchpadId) ||
              receipt.text !== previous + action.text) {
            throw new ComputerError(422, 'CloudHand could not verify the text in the scratchpad. Check the desktop before trying again.');
          }
          const digest = createHash('sha256').update(receipt.text).digest('hex');
          saveScratchpad.run(id, receipt.scratchpadId, receipt.text, digest);
          output = 'Open Computer Use edited the scratchpad and verified its text on the cloud desktop.';
          break;
        }
        case 'app': output = await executeTool('open-' + action.app); break;
        case 'downloads': await openDownloads(); output = 'Opened Downloads in Finder.'; break;
        case 'draft': await openDraft(action.text); output = 'Created the document and opened it in TextEdit.'; break;
        case 'mac-note': {
          const engine = await macNotesAction(action.title);
          output = engine === 'ocu' ? 'Open Computer Use clicked New Note and CloudHand verified the new note in Apple Notes.'
            : 'Created and verified the new note in Apple Notes.';
          break;
        }
        case 'cloud-note': await desktopAction(action); output = 'Displayed the note on the cloud desktop.'; break;
        case 'cloud-terminal': await desktopAction(action); output = 'Opened a terminal window on the cloud desktop.'; break;
        case 'cloud-calculate': {
          const receipt = await desktopAction(action);
          const value = receipt?.result;
          const expected = ({ '+': () => action.left + action.right, '-': () => action.left - action.right,
            '*': () => action.left * action.right, '/': () => action.left / action.right })[action.operator]();
          if (receipt?.ok !== true || receipt.engine !== 'open-computer-use' || typeof value !== 'string' ||
              !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value) ||
              Math.abs(Number(value) - expected) > (Number.isInteger(expected) ? 0 : Math.abs(expected) * 1e-7)) {
            throw new ComputerError(422, 'The cloud Calculator display could not be verified. Check the desktop before trying again.');
          }
          output = 'The cloud Calculator displayed ' + value + '.';
          break;
        }
        case 'cloud-app': await desktopAction(action); output = 'Opened ' + cloudApps[action.app] + ' on the cloud desktop.'; break;
        case 'cloud-pointer':
        case 'cloud-click':
        case 'mac-click':
        case 'mac-pointer': {
          const clicking = action.kind.endsWith('-click');
          const target = action.target ?? ('x' in action ? { x: action.x, y: action.y } : undefined);
          const macAction = clicking ? macClickAction : macPointerAction;
          const point = cloud ? await desktopAction(action) : await macAction(target);
          if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y)) throw new Error('Pointer position was not verified.');
          const location = '(' + point.x + ', ' + point.y + ').';
          output = clicking ? 'Clicked at ' + location : 'Moved the ' + (cloud ? 'cloud' : 'Mac') + ' pointer to ' + location;
          break;
        }
      }
      finish.run('complete', output, null, id);
    } catch (error) {
      finish.run('error', error instanceof ComputerError ? error.message : 'The computer could not verify this action. Check the desktop before trying again.',
        error instanceof ComputerError ? error.code ?? null : null, id);
    }
    return get(id);
  }
  async function planForChat(input, previousActionId) {
    if (hostRole === 'mac' && (!capabilities.pointer || !capabilities.click) && typeof input === 'string' && Buffer.byteLength(input) <= 20_000) {
      const kind = computerIntent(input, hostRole)?.kind;
      if (kind === 'mac-click' && !capabilities.click) capabilities.click = await Promise.resolve().then(macClickReady).catch(() => false);
      if (kind === 'mac-pointer' && !capabilities.pointer) capabilities.pointer = await Promise.resolve().then(macPointerReady).catch(() => false);
    }
    return plan(input, previousActionId);
  }
  return { capabilities, plan, planForChat, get, confirm };
}
