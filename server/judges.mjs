import { execFile } from 'node:child_process';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createRuntime } from './index.mjs';
import { ComputerError } from './computer-use.mjs';
import { handleJudgeMcp, judgeMcpServers } from './judge-mcp.mjs';
import { createJudgeMemory, JudgeMemoryError } from './judge-memory.mjs';
import { judgeExtensionCatalog, judgeSkillInstructions } from './judge-skills.mjs';

const root = process.env.STATE_DIRECTORY;
const origin = process.env.CLOUDHAND_JUDGE_ORIGIN;
if (!root || !origin || new URL(origin).protocol !== 'https:') throw new Error('Set the judge state directory and HTTPS origin.');
const port = Number(process.env.PORT || 4330);
const day = 86400_000;
const runFile = promisify(execFile);
const cookieName = '__Host-cloudhand-judge';
const sessions = new Map();
const keyPath = join(root, 'cookie.key');
if (!existsSync(keyPath)) writeFileSync(keyPath, randomBytes(32), { mode: 0o600, flag: 'wx' });
const key = readFileSync(keyPath);
const guests = join(root, 'sessions');
mkdirSync(guests, { recursive: true, mode: 0o700 });
const usage = new DatabaseSync(join(root, 'limits.sqlite'));
usage.exec('CREATE TABLE IF NOT EXISTS limits (window INTEGER, category TEXT, hits INTEGER, PRIMARY KEY(window, category))');
const spend = usage.prepare('INSERT INTO limits VALUES (?,?,1) ON CONFLICT(window,category) DO UPDATE SET hits=hits+1 WHERE hits < ? RETURNING hits');
const trim = usage.prepare('DELETE FROM limits WHERE window < ?');
const memory = createJudgeMemory(guests);
const maxBodyBytes = 16_384;
let desktopBusy = false;
const script = fileURLToPath(new URL('../deploy/open_computer_use.py', import.meta.url));

async function calculate(action) {
  if (action.kind !== 'cloud-calculate') throw new ComputerError(422, 'Try a calculation in this workspace.');
  if (desktopBusy) throw new ComputerError(409, 'The calculator is busy. Try again in a moment.');
  desktopBusy = true;
  try {
    // The plan parser already validated both numbers and the operator. Each run has its own display and D-Bus session.
    const code = 'import json,sys; from open_computer_use import calculate; print(json.dumps(calculate(json.loads(sys.argv[1]))))';
    const { stdout } = await runFile('/usr/bin/xvfb-run', ['-a', '-s', '-screen 0 800x600x24 -nolisten tcp', '/usr/bin/python3', '-c', code, JSON.stringify(action)], {
      cwd: fileURLToPath(new URL('../deploy/', import.meta.url)), timeout: 23000, maxBuffer: 24000,
      env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8', HOME: '/tmp', PYTHONDONTWRITEBYTECODE: '1' },
    });
    return JSON.parse(stdout.trim());
  } finally {
    desktopBusy = false;
  }
}

function signature(id) { return createHmac('sha256', key).update(id).digest('hex'); }
function getSession(req) {
  const value = (req.headers.cookie || '').split(/;\s*/).find(c => c.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
  const match = /^(\d{13}-[a-f0-9]{32})\.([a-f0-9]{64})$/.exec(value || '');
  if (!match || Number(match[1].slice(0, 13)) + day <= Date.now()) return;
  if (timingSafeEqual(Buffer.from(match[2]), Buffer.from(signature(match[1])))) return match[1];
}
function issueSession(res) {
  const id = Date.now() + '-' + randomBytes(16).toString('hex');
  res.setHeader('Set-Cookie', cookieName + '=' + id + '.' + signature(id) + '; Max-Age=86400; Path=/; HttpOnly; Secure; SameSite=Lax');
}

const options = {
  toolList: async () => [], skillInstructions: async id => judgeSkillInstructions(id),
  extensionCatalog: async () => ({ ...judgeExtensionCatalog({ mcpServers: judgeMcpServers }), mcpServers: judgeMcpServers }),
  guestWorkspace: true, privateAvailable: () => false, draftAvailable: () => false, handoffsEnabled: false,
  computerOptions: { hostRole: 'linux', desktopReady: () => false, isolatedCalculator: true,
    calculatorReady: () => existsSync(script) && existsSync('/usr/bin/xvfb-run') && existsSync('/opt/cloudhand-desktop/open-computer-use-1.1.5'),
    desktopAction: calculate },
};
const empty = await createRuntime({ ...options, dataDir: join(root, 'empty') });

function guestRuntime(id, write) {
  const cached = sessions.get(id);
  if (cached) { cached.last = Date.now(); return cached.runtime; }
  const dataDir = join(guests, id);
  if (!write && !existsSync(dataDir)) return empty;
  if (sessions.size >= 64) return null;
  const runtime = createRuntime({ ...options, dataDir }).then(runtime => { runtime.startJobs(); return runtime; })
    .catch(error => { sessions.delete(id); throw error; });
  sessions.set(id, { runtime, last: Date.now() });
  return runtime;
}

function cleanup() {
  const now = Date.now();
  trim.run(now - 2 * day);
  for (const [id, entry] of sessions) {
    if (now - entry.last < 30 * 60_000) continue;
    // Closing waits for any ongoing work. Keep the entry until the handle has actually closed.
    if (!entry.closing) {
      entry.closing = true;
      entry.runtime.then(runtime => runtime.close()).finally(() => sessions.delete(id)).catch(() => {});
    }
  }
  for (const name of readdirSync(guests)) {
    if (/^\d{13}-[a-f0-9]{32}$/.test(name) && now - Number(name.slice(0, 13)) > day && !sessions.has(name)) {
      rmSync(join(guests, name), { recursive: true, force: true });
    }
  }
}
cleanup();
setInterval(cleanup, 10 * 60_000).unref();

function reject(res, status, error) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify({ error }));
}
function sendJson(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}
async function readJson(req) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new JudgeMemoryError(415, 'Send the request as application/json.');
  }
  if (Number(req.headers['content-length']) > maxBodyBytes) throw new JudgeMemoryError(413, 'The request is too large.');
  let bytes = 0;
  const chunks = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > maxBodyBytes) throw new JudgeMemoryError(413, 'The request is too large.');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new JudgeMemoryError(400, 'The request contains invalid JSON.');
  }
}
// The guest ID always comes from the signed cookie. The body only names the change.
async function memoryRoute(req, res, id) {
  if (req.method === 'POST') {
    const change = await readJson(req);
    if (change?.action === 'create') memory.create(id, change);
    else if (change?.action === 'update') memory.update(id, change.id, change);
    else if (change?.action === 'delete') memory.remove(id, change.id);
    else if (change?.action === 'clear') memory.clear(id);
    else throw new JudgeMemoryError(400, 'Choose a memory change.');
  }
  sendJson(res, 200, memory.list(id));
}
async function mcpRoute(req, res) {
  const reply = handleJudgeMcp(await readJson(req));
  if (reply) return sendJson(res, 200, reply);
  res.writeHead(202, { 'Cache-Control': 'no-store' });
  res.end();
}
function allowed(method, path) {
  if (method === 'GET') return /^\/api\/(runtime|extensions|memory|tokens|runs|runs\/[a-f0-9-]{36}(?:\/prototype)?|computer\/actions\/[a-f0-9-]{36})$/.test(path);
  return method === 'POST' && /^\/api\/(runs|search-runs|memory|mcp|runs\/[a-f0-9-]{36}\/control|computer\/(plan|confirm))$/.test(path);
}

createServer({ requestTimeout: 15000, headersTimeout: 10000 }, async (req, res) => {
  try {
    if (req.headers.host !== '127.0.0.1:' + port) return reject(res, 403, 'Unknown host.');
    const { pathname } = new URL(req.url, 'http://localhost');
    const write = req.method === 'POST';
    if ((write || req.headers.origin !== undefined) && req.headers.origin !== origin) return reject(res, 403, 'Open the judge workspace to continue.');
    if (req.headers.origin) req.headers.origin = 'http://' + req.headers.host;
    const id = getSession(req);
    if (['GET', 'HEAD'].includes(req.method) && (pathname === '/' || pathname === '/index.html')) {
      if (!id) issueSession(res);
      return await empty.handle(req, res);
    }
    if (!allowed(req.method, pathname)) return reject(res, 404, 'Unavailable in the judge workspace.');
    if (!id) return reject(res, 401, 'Open the judge link to start a session.');
    if (write) {
      const now = Date.now();
      const minute = Math.floor(now / 60000) * 60000;
      const date = Math.floor(now / day) * day;
      const budget = (w, bucket, max) => spend.get(w, bucket, max) !== undefined;
      if (!budget(minute, 'site', 100) || !budget(minute, 'visitor-' + id, 15) ||
          !budget(date, 'visitor-' + id, 90) || !budget(date, 'site', 1600) ||
          (pathname === '/api/runs' && (!budget(date, 'model-' + id, 20) || !budget(date, 'models', 250) || !budget(minute, 'start', 8)))) {
        return reject(res, 429, 'The judge demo has reached its request limit. Please try again later.');
      }
    }
    if (pathname === '/api/memory') return await memoryRoute(req, res, id);
    if (pathname === '/api/mcp') return await mcpRoute(req, res);
    if (sessions.get(id)?.closing) return reject(res, 503, 'Reopening this session. Please try again.');
    const runtime = pathname === '/api/runtime' || pathname === '/api/extensions' ? empty : await guestRuntime(id, write);
    if (!runtime) return reject(res, 503, 'All judge workspaces are busy. Please try again shortly.');
    await runtime.handle(req, res);
  } catch (error) {
    if (error instanceof JudgeMemoryError && !res.headersSent) {
      if (error.status === 413) res.setHeader('Connection', 'close');
      reject(res, error.status, error.message);
    } else if (!res.headersSent) reject(res, 500, 'The judge workspace could not complete this request.');
    else res.destroy();
  }
}).listen(port, '127.0.0.1');
