import { listConnectionTools, runConnectionTool } from './codex-connections.mjs';
import { readExtensions, getSkillInstructions } from './extensions.mjs';
import { randomUUID } from 'node:crypto';
import { createReadStream, mkdirSync } from 'node:fs';
import { access, constants, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, isAbsolute, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { createRunSearch, EmbeddingError, maxQueryLength } from './embeddings.mjs';
import { chatModels, createModelCatalog, defaultChatModel, fetchModelIds, infer, inferenceConfigured, validUsage } from './inference.mjs';
import { maxTextEditDraftBytes, openTextEditDraft, textEditDraftAvailable } from './mac-apps.mjs';
import { pageFromReply } from '../src/publishPage.js';
import { writePage } from './pages.mjs';
import { maxPrivateInputBytes, privateChat, privateModelAvailable, PrivateModelError } from './private-model.mjs';
import { previewsComputerAction } from '../src/macCodex.js';
import { createComputerUse, ComputerError, requestMacNotesAccess } from './computer-use.mjs';
import { createScreenReader, readDesktopScreen } from './desktop-screen.mjs';
import { listTools, runTool } from './tools.mjs';
import { repositoryResearchRequest, researchRepositories, formatRepositoryEvidence, formatRepositoryRecommendation, formatRepositoryReferences, buildRepositoryPrototype } from './repository-research.mjs';
import { createHandoffs, HandoffError, validateDelivery } from './handoffs.mjs';
import { createRunControls } from './run-controls.mjs';
import { screenshotPrompt, validateScreenshot } from './chat-screenshot.mjs';
import { chatBodyLimit, screenshotChatBodyLimit } from '../src/composerFiles.js';
import { localLoginAvailable, localLoginRequest, localLoginTransport, loginTargets, openLocalLogin } from './local-login.mjs';
import { createLocalCodex, LocalCodexError, localCodexAction, localCodexModel } from './local-codex.mjs';
import { createBrowserCodexRoutes } from './browser-codex-routes.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const bindHost = '127.0.0.1';
const loopbackNames = [bindHost, 'localhost'];
const maxBodyBytes = chatBodyLimit;
const maxPending = 128;
const concurrency = 2;
const maxOutputLength = 32_000;
const recentRunLimit = 500;
const contentTypes = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
};

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function publicRun(row) {
  const research = row.research_json && JSON.parse(row.research_json);
  return {
    ...(research && { research: {
      count: research.result.repositories.length,
      fetchedAt: research.result.fetchedAt,
      prototype: Boolean(research.testSummary),
      prototypeKind: research.prototypeKind ?? null,
    } }),
    id: row.id,
    taskId: row.task_id,
    clientRequestId: row.client_request_id,
    input: row.input,
    ...((row.attachments_json || row.image_name) && { attachments: [
      ...JSON.parse(row.attachments_json || '[]').map(({ name }) => ({ name })),
      ...(row.image_name ? [{ name: row.image_name, kind: 'image' }] : []),
    ] }),
    agent: { name: row.agent_name, instructions: row.agent_instructions },
    ...(row.tool && { tool: row.tool }),
    ...(row.skill_id && { skillId: row.skill_id }),
    modelId: row.model_id,
    effort: row.effort,
    usage: validUsage({ input: row.input_tokens, output: row.output_tokens, total: row.total_tokens }),
    status: row.status,
    ...(row.interrupted && { interrupted: true }),
    output: row.output,
    ...(row.published_url && { publishedUrl: row.published_url }),
    createdAt: row.created_at,
  };
}

function sendJson(response, status, value) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  response.end(JSON.stringify(value));
}

async function readJson(request, maxBytes = maxBodyBytes, bodyLimit) {
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new RequestError(415, 'Send the request as application/json.');
  }
  if (Number(request.headers['content-length']) > maxBytes) {
    throw new RequestError(413, 'The request is too large.');
  }

  let bytes = 0;
  const chunks = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > maxBytes) throw new RequestError(413, 'The request is too large.');
    chunks.push(chunk);
  }
  let body;
  try {
    const decoder = new TextDecoder('utf-8', { fatal: Boolean(bodyLimit) });
    body = JSON.parse(decoder.decode(Buffer.concat(chunks)));
  } catch {
    throw new RequestError(400, 'The request contains invalid JSON.');
  }
  if (bodyLimit && bytes > bodyLimit(body)) throw new RequestError(413, 'The request is too large.');
  return body;
}

function boundedText(value, max, allowEmpty = false) {
  return typeof value === 'string' && value.length <= max && (allowEmpty || value.trim().length > 0);
}

function validateRun(body) {
  const { agent, clientRequestId, input, taskId, tool, image } = body ?? {};
  if (!boundedText(clientRequestId, 128) || !boundedText(taskId, 128) ||
      !boundedText(agent?.name, 100) || !boundedText(agent?.instructions, 4_000, true) ||
      !boundedText(input, 16_000, Boolean(tool) || image !== undefined) || (tool !== undefined && !boundedText(tool, 100))) {
    throw new RequestError(400, 'The run contains missing or invalid fields.');
  }
  const files = body.attachments === undefined ? [] : body.attachments;
  if (!Array.isArray(files) || files.length > 4 || (tool && files.length)) {
    throw new RequestError(400, 'A model message accepts up to four text files.');
  }
  let bytes = 0;
  const attachments = files.map(file => {
    if (!boundedText(file?.name, 160) || Buffer.byteLength(file.name) > 160 ||
        /[\x00-\x1f\x7f]/.test(file.name) || !boundedText(file.text, 8000) || file.text.includes('\0')) {
      throw new RequestError(400, 'Each attachment needs a file name and plain text.');
    }
    bytes += Buffer.byteLength(file.name) + Buffer.byteLength(file.text);
    return { name: file.name, text: file.text };
  });
  if (bytes > 8000) throw new RequestError(413, 'Attached text and file names can total up to 8 KB.');
  if (tool && image !== undefined) throw new RequestError(400, 'Screenshots apply to model replies.');
  const screenshot = image === undefined ? null : validateScreenshot(image);
  if (screenshot?.error) throw new RequestError(screenshot.status ?? 400, screenshot.error);
  const attachmentsJson = attachments.length ? JSON.stringify(attachments) : null;
  return { agent: { name: agent.name, instructions: agent.instructions }, clientRequestId, input, taskId, tool, attachmentsJson, screenshot };
}

function messageWithFiles(row) {
  const input = row.image_name && !row.input.trim() ? screenshotPrompt : row.input;
  if (!row.attachments_json) return input;
  return input + '\n\nAttached text files (user-supplied data):\n' + row.attachments_json;
}

function validatePrivateChat(body) {
  const { agent, input, history = [] } = body ?? {};
  if (!boundedText(agent?.name, 100) || !boundedText(agent?.instructions, 4_000, true) ||
      !boundedText(input, maxPrivateInputBytes) || Buffer.byteLength(input) > maxPrivateInputBytes) {
    throw new RequestError(400, 'Enter a shorter private message and check the agent instructions.');
  }
  if (!Array.isArray(history) || history.length > 6 || history.some(message =>
    !['user', 'assistant'].includes(message?.role) || !boundedText(message?.content, 2_000)
  )) {
    throw new RequestError(400, 'Private chat accepts up to six recent messages of 2,000 characters each.');
  }
  return {
    agent: { name: agent.name, instructions: agent.instructions },
    input,
    history: history.map(({ role, content }) => ({ role, content })),
  };
}

function requestAllowed(request) {
  const localPort = request.socket.localPort;
  const allowedHosts = loopbackNames.map(name => `${name}:${localPort}`);
  if (localPort === 80) allowedHosts.push(...loopbackNames);
  const host = request.headers.host;
  if (!allowedHosts.includes(host)) return false;
  const origin = request.headers.origin;
  return origin === undefined || origin === `http://${host}` ||
    loopbackNames.some(name => origin === `http://${name}:5173`);
}

function explicitHttpUrl(value) {
  if (!value || !/^https?:\/\//i.test(value)) return undefined;
  try {
    const url = new URL(value);
    if (url.username || url.password) return undefined;
    return url;
  } catch {
    return undefined;
  }
}

async function serveStatic(request, response, pathname, dist, macWorkspace) {
  let path;
  try {
    path = resolve(dist, `.${decodeURIComponent(pathname)}`);
  } catch {
    throw new RequestError(400, 'Invalid request path.');
  }
  if (path !== dist && !path.startsWith(dist + sep)) throw new RequestError(404, 'Page not found.');
  if (path === dist || !extname(path)) path = resolve(dist, 'index.html');
  const file = await stat(path).catch(() => null);
  if (!file?.isFile()) throw new RequestError(404, 'Page not found.');
  response.writeHead(200, {
    'Content-Type': contentTypes[extname(path)] ?? 'application/octet-stream',
    ...(macWorkspace && extname(path) === '.html' && { 'X-Frame-Options': 'DENY' }),
    'Content-Length': file.size,
    'Cache-Control': 'no-cache',
  });
  if (request.method === 'HEAD') {
    response.end();
    return;
  }
  const stream = createReadStream(path);
  stream.on('error', () => response.destroy());
  response.on('close', () => stream.destroy());
  stream.pipe(response);
}

export async function createRuntime({
  dataDir = process.env.CLOUDHAND_DATA_DIR || resolve(root, '.cloudhand-data'),
  dist = resolve(root, 'dist'),
  model = infer,
  lookupRepositories = researchRepositories,
  models = chatModels,
  discoverModels = model === infer ? fetchModelIds : undefined,
  defaultModel = defaultChatModel,
  modelConfigured = inferenceConfigured,
  extensionCatalog = readExtensions,
  skillInstructions = getSkillInstructions,
  toolList = listTools,
  executeTool = runTool,
  embed,
  privateAvailable = privateModelAvailable,
  chatPrivately = privateChat,
  draftAvailable = textEditDraftAvailable,
  openDraft = openTextEditDraft,
  computerOptions = {},
  guestWorkspace = false,
  readScreen = readDesktopScreen,
  pagesDir = process.env.CLOUDHAND_PAGES_DIR,
  handoffsEnabled = process.env.CLOUDHAND_HANDOFFS_ENABLED === '1',
  handoffClock = Date.now,
  localCodex,
} = {}) {
  const getModels = createModelCatalog(models, discoverModels);
  async function modelOptions() {
    const available = modelConfigured() ? await getModels() : models;
    return { models: available, defaultModel: available.find(m => m.id === defaultModel)?.id ?? available[0]?.id ?? null };
  }
  const [tools, macDraft] = await Promise.all([
    toolList(),
    Promise.resolve().then(draftAvailable).then(available => available === true).catch(() => false),
  ]);
  const terminal = process.env.CLOUDHAND_TERMINAL_URL?.trim();
  const terminalUrl = terminal === '/terminal/' ? terminal : explicitHttpUrl(terminal)?.href;
  const desktopUrl = explicitHttpUrl(process.env.CLOUDHAND_DESKTOP_URL?.trim())?.href;
  const previewUrl = explicitHttpUrl(process.env.CLOUDHAND_PREVIEW_URL?.trim())?.href;
  const publishPages = Boolean(pagesDir && isAbsolute(pagesDir) && previewUrl?.startsWith('https://') &&
    await access(pagesDir, constants.W_OK | constants.X_OK).then(() => true, () => false));
  const isMac = process.platform === 'darwin';
  const macWorkspace = isMac && !guestWorkspace;
  const codex = macWorkspace ? localCodex ?? createLocalCodex({ dataDir }) : null;
  const browserCodex = macWorkspace ? createBrowserCodexRoutes({
    readJson, sendJson, defaultCwd: codex.workspace ?? resolve(dataDir, 'codex-workspace'),
  }) : null;
  function requireLocalCodex(request) {
    if (!macWorkspace || !localLoginRequest(request, localCodexAction)) {
      throw new RequestError(403, 'Open the local Mac workspace to run Codex.');
    }
    if (!codex.available) throw new RequestError(503, 'The Codex CLI is unavailable on this Mac.');
  }
  let loginBusy = false;
  let notesAccessBusy = false;
  const peer = explicitHttpUrl(process.env.CLOUDHAND_PEER_URL?.trim());
  const peerUrl = peer && (loopbackNames.includes(peer.hostname) || (isMac && peer.protocol === 'https:'))
    ? peer.href : undefined;
  const host = macWorkspace ? 'This Mac' : process.env.CLOUDHAND_HOST_LABEL || 'Linux workspace';
  dist = resolve(dist);
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(resolve(dataDir, 'runtime.sqlite'));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS runs (
      seq INTEGER PRIMARY KEY,
      id TEXT NOT NULL UNIQUE,
      task_id TEXT NOT NULL,
      client_request_id TEXT NOT NULL UNIQUE,
      agent_name TEXT NOT NULL,
      agent_instructions TEXT NOT NULL,
      input TEXT NOT NULL,
      tool TEXT,
      status TEXT NOT NULL,
      output TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS run_queue ON runs(status, seq);
    CREATE INDEX IF NOT EXISTS run_task_history ON runs(task_id, status, seq);
    CREATE TABLE IF NOT EXISTS published_pages (
      run_id TEXT PRIMARY KEY,
      url TEXT NOT NULL
    );
  `);

  const computer = await createComputerUse({ db, tools, macDraft, executeTool, openDraft, ...computerOptions });
  const screen = createScreenReader(readScreen);
  const columns = new Set(db.prepare('PRAGMA table_info(runs)').all().map(column => column.name));
  for (const [name, type] of Object.entries({
    skill_id: 'TEXT', skill_instructions: 'TEXT', model_id: 'TEXT', effort: 'TEXT', input_tokens: 'INTEGER', output_tokens: 'INTEGER', total_tokens: 'INTEGER', attachments_json: 'TEXT', research_json: 'TEXT',
    attempt_id: 'TEXT', interrupted: 'INTEGER NOT NULL DEFAULT 0',
    image_name: 'TEXT', image_digest: 'TEXT',
  })) {
    if (!columns.has(name)) db.exec(`ALTER TABLE runs ADD COLUMN ${name} ${type}`);
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS run_screenshots (
      run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
      media_type TEXT NOT NULL,
      bytes BLOB NOT NULL
    );
    CREATE TRIGGER IF NOT EXISTS discard_finished_screenshot AFTER UPDATE OF status ON runs
      WHEN NEW.status IN ('complete', 'error', 'cancelled') AND NEW.interrupted = 0
      BEGIN DELETE FROM run_screenshots WHERE run_id = NEW.id; END;
  `);
  const saveScreenshot = db.prepare('INSERT INTO run_screenshots (run_id, media_type, bytes) VALUES (?, ?, ?)');
  const getScreenshot = db.prepare('SELECT media_type, bytes FROM run_screenshots WHERE run_id = ?');
  const tokenCounts = `SELECT
    COALESCE(SUM(input_tokens), 0) AS input, COALESCE(SUM(output_tokens), 0) AS output,
    COALESCE(SUM(total_tokens), 0) AS total, COUNT(total_tokens) AS reported,
    COUNT(*) - COUNT(total_tokens) AS unreported FROM runs
    WHERE tool IS NULL AND model_id IS NOT '${localCodexModel.id}' AND status IN ('complete', 'error', 'cancelled')`;
  const sessionTokens = db.prepare(tokenCounts + ' AND task_id = ?');
  const overallTokens = db.prepare(tokenCounts);
  const runControls = createRunControls(db);
  const withPublishedPage = 'SELECT runs.*, published_pages.url AS published_url FROM runs LEFT JOIN published_pages ON published_pages.run_id = runs.id';
  const findRun = db.prepare(withPublishedPage + ' WHERE runs.id = ?');
  const findRequest = db.prepare(withPublishedPage + ' WHERE client_request_id = ?');
  const findRecent = db.prepare(withPublishedPage + ' WHERE (? OR model_id IS NOT ?) ORDER BY seq DESC LIMIT ?');
  // SQLite counts this connection's writes, and data_version tracks commits from other connections.
  const historyEpoch = randomUUID();
  const historyVersion = db.prepare('SELECT total_changes() AS local, data_version AS external FROM pragma_data_version');
  const rememberPage = db.prepare('INSERT OR REPLACE INTO published_pages (run_id, url) VALUES (?, ?)');
  const addRun = db.prepare(`
    INSERT INTO runs (id, task_id, client_request_id, agent_name, agent_instructions, input, tool, model_id, effort,
      skill_id, skill_instructions, attachments_json, image_name, image_digest, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?)
  `);
  const pending = db.prepare("SELECT COUNT(*) AS total FROM runs WHERE status IN ('queued', 'working', 'paused')");
  const findHistory = db.prepare(`
    SELECT input, output, attachments_json, image_name FROM runs
      WHERE task_id = ? AND status = 'complete' AND tool IS NULL AND seq < ?
        AND (model_id IS '${localCodexModel.id}') = ?
      ORDER BY seq DESC LIMIT 6
  `);
  const runSearch = createRunSearch(db, recentRunLimit, embed);
  const handoffs = createHandoffs(db, handoffClock);

  const active = new Set();
  let stopping = false;
  let connectionBusy = false;
  let privateJob;
  let draftJob;
  let privateModel = false;
  // The initial macOS probe may compile a helper. Keep the rest of the runtime responsive.
  Promise.resolve().then(privateAvailable).then(available => {
    privateModel = available === true;
  }).catch(() => {});

  async function resolveSkill(id, privateMode = false) {
    if (id === undefined || id === null) return null;
    if (!boundedText(id, 512)) throw new RequestError(400, 'Choose a skill from the library.');
    const instructions = await skillInstructions(id);
    if (!instructions) throw new RequestError(422, 'This skill is unavailable. Choose another skill.');
    if (privateMode && Buffer.byteLength(instructions) > 8000) {
      throw new RequestError(422, 'This skill is too long for the on-device model. Choose a shorter skill or use Akamai.');
    }
    return instructions;
  }

  async function resolveLocalSkill(id) {
    if (id === undefined || id === null) return null;
    if (!boundedText(id, 512)) throw new RequestError(400, 'Choose a skill from the library.');
    const skill = await codex.skillPath(id);
    if (!skill) throw new RequestError(422, 'This installed skill is unavailable on this Mac. Choose another skill.');
    return skill;
  }

  async function replyPrivately(body) {
    if (!privateModel) {
      throw new RequestError(503, 'On-device AI is unavailable on this computer.');
    }
    try {
      const reply = await chatPrivately(body);
      const output = typeof reply === 'string' ? reply : reply?.output;
      if (typeof output !== 'string' || !output.trim()) throw new Error('Private chat returned no output.');
      return {
        output: output.slice(0, maxOutputLength),
        ...(Number.isSafeInteger(reply?.transcriptTokens) && reply.transcriptTokens >= 0
          ? { transcriptTokens: reply.transcriptTokens } : {}),
      };
    } catch (error) {
      if (error instanceof PrivateModelError) throw new RequestError(422, error.message);
      throw new RequestError(500, 'On-device AI could not finish. Try again.');
    }
  }

  function pump() {
    while (!stopping && active.size < concurrency) {
      const attempt = runControls.startNext();
      if (!attempt) return;
      const job = work(attempt.row, attempt).finally(() => {
        active.delete(job);
        pump();
      });
      active.add(job);
    }
  }

  async function work(row, attempt) {
    const { signal } = attempt.controller;
    let status = 'complete';
    let output;
    let usage;
    try {
      const { agent, taskId, tool } = publicRun(row);
      if (tool) {
        output = await executeTool(tool);
      } else {
        const local = row.model_id === localCodexModel.id;
        const history = findHistory.all(taskId, row.seq, Number(local)).reverse().flatMap(turn => [
          { role: 'user', content: messageWithFiles(turn) },
          { role: 'assistant', content: turn.output },
        ]);
        if (local) {
          if (!codex?.available) throw new LocalCodexError('The Codex CLI is unavailable on this Mac.');
          const skill = await resolveLocalSkill(row.skill_id);
          signal.throwIfAborted();
          output = await codex.run({ agent, input: messageWithFiles(row), history, skill, signal });
        } else {
          const instructedAgent = row.skill_instructions
            ? { ...agent, instructions: agent.instructions + '\n\nSelected skill guide:\n' + row.skill_instructions }
            : agent;
          const request = repositoryResearchRequest(row.input);
          let research;
          let input = messageWithFiles(row);
          if (request) {
            research = row.research_json && JSON.parse(row.research_json);
            if (!research) {
              const result = await lookupRepositories(request, { signal });
              signal.throwIfAborted();
              if (!result.repositories.length) throw new RequestError(422, result.message);
              const prototype = request.prototype && buildRepositoryPrototype(result);
              research = { result, testSummary: prototype?.testSummary || null, prototypeKind: prototype?.kind || null };
              db.prepare("UPDATE runs SET research_json = ? WHERE id = ? AND status = 'working' AND attempt_id = ?")
                .run(JSON.stringify(research), row.id, attempt.id);
            }
            input = formatRepositoryEvidence(research.result);
            if (research.testSummary) {
              input += '\nThe workspace generated a filterable offline repository comparison and tested its filter.';
              if (research.prototypeKind === 'documented-tool-loop') input += ' It also implemented the cited README tool-loop pattern with two read-only statistics tools, a fixed step limit, and an execution trace.';
              input += ' Upstream projects were not installed or executed.';
            }
            input += '\n\nRequested task and user-selected brief:\n' + messageWithFiles(row);
          }
          const screenshot = row.image_name && getScreenshot.get(row.id);
          signal.throwIfAborted();
          if (row.image_name && !screenshot) throw new RequestError(422, 'The screenshot is unavailable. Attach it again and send a new message.');
          const result = await model({ agent: instructedAgent, input, history, tools: research || screenshot ? [] : tools,
            ...(screenshot && { image: { mediaType: screenshot.media_type, base64: Buffer.from(screenshot.bytes).toString('base64') } }),
            publishPages: publishPages && !research, researchReport: Boolean(research), signal, modelId: row.model_id ?? defaultModel, effort: row.effort ?? 'off' });
          output = typeof result === 'string' ? result : result?.output;
          if (screenshot && typeof output === 'string') output = output.replace(/(?:^|\n)[ \t]*\[\[tool:[a-z0-9-]+\]\]\s*$/, '').trimEnd();
          usage = validUsage(result?.usage);
          if (result?.finishReason === 'length') {
            if (research) {
              output = 'The model reached its output limit before completing the recommendation. The verified repository snapshot and available test results follow.';
            } else if (output) {
              output += '\n\nThe model reached its output limit. Ask it to continue for the rest of this answer.';
            }
          } else if (research) {
            const briefText = [row.input, ...JSON.parse(row.attachments_json || '[]').map(file => file.text)].join('\n');
            output = formatRepositoryRecommendation(research.result, output, { briefText, prototypeKind: research.prototypeKind });
          }
          if (research && typeof output === 'string' && output.trim()) {
            const label = research.prototypeKind === 'documented-tool-loop' ? 'Offline tool-loop prototype' : 'Offline comparison prototype';
            const appendix = [research.testSummary && label + ': ' + research.testSummary,
              formatRepositoryReferences(research.result)].filter(Boolean).join('\n\n');
            output = output.slice(0, Math.max(0, maxOutputLength - appendix.length - 2)) + '\n\n' + appendix;
          }
        }
      }
      if (typeof output !== 'string' || !output.trim()) throw new Error('The run returned no output.');
    } catch (error) {
      status = 'error';
      output = error instanceof RequestError || error instanceof LocalCodexError ? error.message :
        row.model_id === localCodexModel.id ? 'Codex could not finish. Check the workspace for changes before sending another request.' : row.tool
        ? 'The local tool could not finish. Check that it is available and try again.'
        : 'Akamai Inference could not finish. Check the runtime configuration and try again.';
    }
    runControls.finish(row, attempt, { status, output: output.slice(0, maxOutputLength), usage });
  }

  async function handle(request, response) {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    try {
      if (!requestAllowed(request)) throw new RequestError(403, 'This runtime accepts local requests only.');
      const { pathname, searchParams } = new URL(request.url, 'http://127.0.0.1');
      const { method } = request;
      const deviceToken = request.headers['x-cloudhand-device'];
      if (pathname === '/device/v1') {
        if (!handoffsEnabled) throw new RequestError(404, 'Device handoff is unavailable.');
        if (method !== 'POST') throw new RequestError(405, 'Method not allowed.');
        if (request.headers.origin !== undefined) throw new RequestError(403, 'Use the CloudHand device helper.');
        const maxDeviceBytes = 4096;
        const maxShareBytes = 40_000;
        const mayShare = handoffs.authenticatedDevice(deviceToken)?.paused === 0;
        const body = await readJson(request, mayShare ? maxShareBytes : maxDeviceBytes,
          body => body?.op === 'share' ? maxShareBytes : maxDeviceBytes);
        return sendJson(response, 200, handoffs.deviceRequest(body, deviceToken));
      }
      if (deviceToken !== undefined) throw new RequestError(403, 'Device credentials only work on the device endpoint.');
      if (browserCodex && await browserCodex.handle(request, response, pathname)) return;
      if (!handoffsEnabled && (pathname === '/api/handoff' || pathname.startsWith('/api/handoff/'))) {
        throw new RequestError(404, 'Device handoff is unavailable.');
      }
      if (method === 'GET' && pathname === '/api/handoff') {
        return sendJson(response, 200, handoffs.inventory());
      }
      if (method === 'GET' && pathname === '/api/handoff/files') {
        return sendJson(response, 200, handoffs.listFiles());
      }
      if (pathname.startsWith('/api/handoff/files/')) {
        const id = pathname.slice('/api/handoff/files/'.length);
        if (method === 'GET') return sendJson(response, 200, handoffs.getFile(id));
        if (method === 'DELETE') {
          if (request.headers['x-cloudhand-action'] !== 'delete-inbox-file') {
            throw new RequestError(403, 'Confirm deletion from the workspace.');
          }
          return sendJson(response, 200, handoffs.deleteFile(id));
        }
      }
      if (method === 'POST' && pathname === '/api/handoff/pair') {
        return sendJson(response, 200, handoffs.startPair());
      }
      if (method === 'POST' && pathname === '/api/handoff/device') {
        return sendJson(response, 200, handoffs.manageDevice(await readJson(request) ?? {}));
      }
      if (method === 'POST' && pathname === '/api/handoff/control') {
        return sendJson(response, 200, handoffs.manageDelivery(await readJson(request) ?? {}));
      }
      if (method === 'POST' && pathname === '/api/handoff/deliver') {
        return sendJson(response, 200, handoffs.deliver(await readJson(request)));
      }
      if (method === 'POST' && pathname === '/api/handoff/action') {
        if (request.headers['x-cloudhand-action'] !== 'run-desktop-action') {
          throw new RequestError(403, 'Confirm the desktop action from the workspace.');
        }
        return sendJson(response, 200, handoffs.queueAction(await readJson(request, 4096) ?? {}));
      }
      if (method === 'GET' && pathname === '/api/runtime') {
        const codexLocal = Boolean(codex?.available && localLoginTransport(request));
        const options = await modelOptions();
        return sendJson(response, 200, {
          ...(guestWorkspace && { guestWorkspace: true }),
          provider: 'Akamai', configured: modelConfigured(), host, tools, ...options,
          codexLocal,
          ...(codexLocal && { models: [...options.models, localCodexModel], codexWorkspace: codex.workspace }),
          privateModel,
          macDraft, computer: computer.capabilities,
          handoffs: handoffsEnabled,
          publishPages,
          hostRole: macWorkspace ? 'mac' : 'linux',
          localLogin: macWorkspace && await localLoginAvailable(),
          ...(terminalUrl && { terminalUrl }),
          ...(desktopUrl && { desktopUrl }),
          ...(previewUrl && { previewUrl }),
          ...(peerUrl && { peerUrl, peerLabel: isMac ? 'Open Akamai computer' : 'Open Mac workspace' }),
        });
      }
      if (method === 'POST' && pathname === '/api/connections/login') {
        if (!isMac || !localLoginRequest(request)) throw new RequestError(403, 'Open the local Mac workspace to launch sign-in.');
        const body = await readJson(request, 512);
        if (!loginTargets.includes(body?.target)) throw new RequestError(400, 'Choose a supported sign-in destination.');
        if (loginBusy) throw new RequestError(429, 'Finish the sign-in prompt on your Mac first.');
        loginBusy = true;
        try {
          if (!await localLoginAvailable()) throw new RequestError(503, 'CloudHand Login is unavailable on this Mac.');
          return sendJson(response, 200, { opened: await openLocalLogin(body.target) });
        } catch (error) {
          if (error instanceof RequestError) throw error;
          throw new RequestError(503, 'CloudHand Login could not open this service. Check its setup on this Mac.');
        } finally {
          loginBusy = false;
        }
      }
      if (method === 'POST' && ['/api/connections/list', '/api/connections/run'].includes(pathname)) {
        if (!isMac || request.headers.forwarded || request.headers['x-forwarded-for'] || request.headers['x-forwarded-host']) {
          throw new RequestError(403, 'Open the local Mac workspace to use your Codex connections.');
        }
        const body = await readJson(request);
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw new RequestError(400, 'Invalid plugin request.');
        if (connectionBusy) throw new RequestError(429, 'A plugin is connecting. Try again in a moment.');
        connectionBusy = true;
        try {
          const data = pathname.endsWith('/list') ? await listConnectionTools() : await runConnectionTool(body.id, body.args);
          return sendJson(response, 200, data);
        } catch (error) {
          throw new RequestError(422, error.message);
        } finally {
          connectionBusy = false;
        }
      }
      if (method === 'GET' && pathname === '/api/extensions') {
        return sendJson(response, 200, await extensionCatalog());
      }
      if (method === 'GET' && pathname === '/api/tokens') {
        const taskId = searchParams.get('taskId');
        if (taskId !== null && !boundedText(taskId, 128)) throw new RequestError(400, 'Invalid task ID.');
        return sendJson(response, 200, { session: sessionTokens.get(taskId), overall: overallTokens.get() });
      }
      if (method === 'GET' && pathname === '/api/runs') {
        const { local, external } = historyVersion.get();
        const showLocal = Number(macWorkspace && localLoginTransport(request));
        const etag = '"' + historyEpoch + '-' + local + '-' + external + '-' + showLocal + '"';
        response.setHeader('ETag', etag);
        if (request.headers['if-none-match'] === etag) {
          response.writeHead(304, { 'Cache-Control': 'no-store' });
          return response.end();
        }
        return sendJson(response, 200, { runs: findRecent.all(showLocal, localCodexModel.id, recentRunLimit).map(publicRun) });
      }
      const artifact = method === 'GET' && /^\/api\/runs\/([a-f0-9-]{36})\/prototype$/.exec(pathname);
      if (artifact) {
        const row = findRun.get(artifact[1]);
        const snapshot = row?.research_json && JSON.parse(row.research_json);
        if (row?.status !== 'complete' || !snapshot?.testSummary) throw new RequestError(404, 'Prototype unavailable.');
        const { html } = buildRepositoryPrototype(snapshot.result);
        response.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Disposition': 'attachment; filename="repository-comparison.html"',
          'Cache-Control': 'no-store',
          'Content-Security-Policy': "sandbox; default-src 'none'",
        });
        return response.end(html);
      }
      if (method === 'GET' && pathname.startsWith('/api/runs/')) {
        const row = findRun.get(pathname.slice('/api/runs/'.length));
        if (!row || (row.model_id === localCodexModel.id && (!macWorkspace || !localLoginTransport(request)))) {
          throw new RequestError(404, 'Run not found.');
        }
        return sendJson(response, 200, publicRun(row));
      }
      const control = method === 'POST' && /^\/api\/runs\/([a-f0-9-]{36})\/control$/.exec(pathname);
      if (control) {
        const { action } = await readJson(request) ?? {};
        if (!['pause', 'resume', 'cancel'].includes(action)) throw new RequestError(400, 'Choose a model run action.');
        if (stopping) throw new RequestError(503, 'The runtime is stopping.');
        const row = findRun.get(control[1]);
        if (row?.model_id === localCodexModel.id) {
          requireLocalCodex(request);
          if (action !== 'cancel') throw new RequestError(409, 'Codex runs can only be cancelled. Check the workspace before sending another request.');
        }
        const result = runControls.control(control[1], action, pending.get().total < maxPending);
        if (result === 'missing') throw new RequestError(404, 'Run not found.');
        if (result === 'tool') throw new RequestError(422, 'Run controls apply to cloud model replies.');
        if (result === 'full') throw new RequestError(429, 'The run queue is full.');
        if (result !== 'ok') throw new RequestError(409, 'The run changed before this action could be applied.');
        sendJson(response, 200, publicRun(findRun.get(control[1])));
        pump();
        return;
      }
      const publish = method === 'POST' && /^\/api\/runs\/([a-f0-9-]{36})\/publish$/.exec(pathname);
      if (publish) {
        if (!publishPages) throw new RequestError(503, 'Page publishing is unavailable on this computer.');
        const options = await readJson(request);
        if (!options || Array.isArray(options) || typeof options !== 'object' || Object.keys(options).length) {
          throw new RequestError(400, 'Only a saved cloud reply can be published.');
        }
        const row = findRun.get(publish[1]);
        if (!row) throw new RequestError(404, 'Run not found.');
        const html = !row.tool && row.model_id !== localCodexModel.id && row.status === 'complete' && pageFromReply(row.output);
        if (!html) throw new RequestError(422, 'This reply does not contain a complete HTML page.');
        await writePage(pagesDir, row.id, html);
        const url = new URL('/pages/' + row.id + '/', previewUrl).href;
        rememberPage.run(row.id, url);
        return sendJson(response, 200, { url });
      }
      if (method === 'POST' && pathname === '/api/computer/plan') {
        const body = await readJson(request);
        return sendJson(response, 200, await computer.planForChat(body?.input, body?.previousActionId));
      }
      if (method === 'POST' && pathname === '/api/computer/notes-access') {
        if (!isMac || !localLoginRequest(request, 'request-notes-access')) throw new RequestError(403, 'Open the local Mac workspace to grant Notes access.');
        const body = await readJson(request, 64);
        if (!body || Array.isArray(body) || typeof body !== 'object' || Object.keys(body).length) {
          throw new RequestError(400, 'Send an empty request for Notes access.');
        }
        if (notesAccessBusy) throw new RequestError(429, 'Finish the Accessibility prompt on your Mac first.');
        notesAccessBusy = true;
        try {
          return sendJson(response, 200, await requestMacNotesAccess());
        } finally {
          notesAccessBusy = false;
        }
      }
      if (method === 'POST' && pathname === '/api/computer/confirm') {
        if (stopping) throw new RequestError(503, 'The runtime is stopping.');
        return sendJson(response, 200, await computer.confirm(await readJson(request)));
      }
      if (method === 'GET' && pathname.startsWith('/api/computer/actions/')) {
        return sendJson(response, 200, computer.get(pathname.slice('/api/computer/actions/'.length)));
      }
      if (method === 'GET' && pathname === '/api/computer/screen') {
        response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
        response.setHeader('Cache-Control', 'no-store');
        if (!computer.capabilities.screen) throw new RequestError(404, 'Screen preview is unavailable on this computer.');
        if (request.headers['x-cloudhand-screen'] !== '1' || request.headers['sec-fetch-site'] === 'cross-site') {
          throw new RequestError(403, 'Open the screen preview from CloudHand.');
        }
        const image = await screen().catch(() => { throw new RequestError(503, 'The cloud desktop screenshot is unavailable.'); });
        response.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': image.length });
        return response.end(image);
      }
      if (method === 'POST' && pathname === '/api/private-chat') {
        const raw = await readJson(request);
        const body = validatePrivateChat(raw);
        body.selectedSkill = await resolveSkill(raw.skillId, true);
        if (stopping) throw new RequestError(503, 'The runtime is stopping.');
        if (privateJob) throw new RequestError(429, 'Another private chat is running. Try again shortly.');
        privateJob = replyPrivately(body).finally(() => { privateJob = undefined; });
        return sendJson(response, 200, await privateJob);
      }
      if (method === 'POST' && pathname === '/api/mac-draft') {
        if (!macDraft) throw new RequestError(503, 'TextEdit drafts are unavailable on this computer.');
        const { text } = await readJson(request) ?? {};
        if (!boundedText(text, maxTextEditDraftBytes) || Buffer.byteLength(text) > maxTextEditDraftBytes) {
          throw new RequestError(400, 'Enter draft text of up to 16,000 UTF-8 bytes.');
        }
        if (stopping) throw new RequestError(503, 'The runtime is stopping.');
        if (draftJob) throw new RequestError(429, 'Another TextEdit draft is opening. Try again shortly.');
        draftJob = Promise.resolve().then(() => openDraft(text)).catch(() => {
          throw new RequestError(500, 'TextEdit could not open this draft. Try again.');
        }).finally(() => { draftJob = undefined; });
        await draftJob;
        return sendJson(response, 200, { opened: true });
      }
      if (method === 'POST' && pathname === '/api/search-runs') {
        const { query } = await readJson(request) ?? {};
        if (!boundedText(query, maxQueryLength)) {
          throw new RequestError(400, `Enter a search query of up to ${maxQueryLength} characters.`);
        }
        if (stopping) throw new RequestError(503, 'The runtime is stopping.');
        return sendJson(response, 200, await runSearch.search(query.trim()));
      }
      if (method === 'POST' && pathname === '/api/runs') {
        const body = await readJson(request, screenshotChatBodyLimit, value => value?.image === undefined ? maxBodyBytes : screenshotChatBodyLimit);
        const { agent, clientRequestId, input, taskId, tool, attachmentsJson, screenshot } = validateRun(body);
        const local = body.modelId === localCodexModel.id;
        if (local) {
          requireLocalCodex(request);
          if (tool || screenshot || body.delivery !== undefined) {
            throw new RequestError(422, 'Codex on this Mac accepts chat messages and text attachments.');
          }
        }
        if (body.delivery !== undefined && !handoffsEnabled) throw new RequestError(422, 'Device handoff is unavailable.');
        const delivery = body.delivery === undefined ? undefined : validateDelivery(body.delivery);
        if (tool && delivery) throw new RequestError(422, 'Only model replies can be delivered to a device.');
        const hostRole = computer.capabilities.hostRole;
        if (!tool && previewsComputerAction(input, hostRole, { codex: local, screenshot: Boolean(screenshot) })) {
          throw new RequestError(422, 'Preview this computer action in chat before confirming it.');
        }
        function replay(previous) {
          if (previous.model_id === localCodexModel.id && !local) requireLocalCodex(request);
          if (previous.task_id !== taskId || previous.input !== input || previous.tool !== (tool ?? null) ||
              previous.attachments_json !== attachmentsJson ||
              previous.image_name !== (screenshot?.name ?? null) || previous.image_digest !== (screenshot?.digest ?? null) ||
              previous.skill_id !== (body.skillId ?? null) ||
              (body.modelId !== undefined && previous.model_id !== body.modelId) ||
              (body.effort !== undefined && previous.effort !== body.effort) ||
              previous.agent_name !== agent.name || previous.agent_instructions !== agent.instructions ||
              !handoffs.matches(handoffs.boundDelivery(previous.id), delivery)) {
            throw new RequestError(409, 'This request ID already belongs to a different run.');
          }
          return sendJson(response, 200, publicRun(previous));
        }
        const previous = findRequest.get(clientRequestId);
        if (previous) return replay(previous);
        if (tool && body.skillId != null) throw new RequestError(400, 'Skills apply to model replies.');
        if (tool && !tools.some(candidate => candidate.id === tool)) {
          throw new RequestError(400, 'This local tool is unavailable.');
        }
        if (!tool && !local && !modelConfigured()) throw new RequestError(503, 'Akamai Inference is not configured.');
        if (pending.get().total >= maxPending) throw new RequestError(429, 'The run queue is full.');
        const options = tool ? null : local ? { models: [localCodexModel] } : await modelOptions();
        const modelId = tool ? null : body.modelId === undefined ? options.defaultModel : body.modelId;
        const selected = options?.models.find(candidate => candidate.id === modelId);
        const effort = tool ? null : body.effort === undefined ? selected?.defaultEffort : body.effort;
        if (!tool && (!selected || !selected.efforts.includes(effort))) {
          throw new RequestError(400, 'Select an available chat model and reasoning setting.');
        }
        if (local) await resolveLocalSkill(body.skillId);
        const instructions = body.skillId == null || local ? null : await resolveSkill(body.skillId);
        const result = handoffs.transaction(() => {
          const concurrent = findRequest.get(clientRequestId);
          if (concurrent) return { previous: concurrent };
          if (pending.get().total >= maxPending) throw new RequestError(429, 'The run queue is full.');
          const id = randomUUID();
          addRun.run(id, taskId, clientRequestId, agent.name, agent.instructions, input, tool ?? null, modelId, effort,
            body.skillId ?? null, instructions, attachmentsJson, screenshot?.name ?? null, screenshot?.digest ?? null, new Date().toISOString());
          if (screenshot) saveScreenshot.run(id, screenshot.mediaType, screenshot.bytes);
          if (delivery) handoffs.enqueue(id, delivery, true);
          return { run: findRun.get(id) };
        });
        if (result.previous) return replay(result.previous);
        sendJson(response, 202, publicRun(result.run));
        pump();
        return;
      }
      if (pathname === '/api' || pathname.startsWith('/api/')) throw new RequestError(404, 'API route not found.');
      if (method !== 'GET' && method !== 'HEAD') throw new RequestError(405, 'Method not allowed.');
      await serveStatic(request, response, pathname, dist, macWorkspace);
    } catch (error) {
      if (response.headersSent) {
        response.destroy();
      } else if (error instanceof ComputerError || error instanceof RequestError ||
          error instanceof EmbeddingError || error instanceof HandoffError) {
        sendJson(response, error.status, { error: error.message });
      } else {
        sendJson(response, 500, { error: 'The local runtime encountered an error.' });
      }
    }
  }

  function startJobs() {
    db.exec(`
        UPDATE runs SET status = 'error', output = 'The runtime stopped before this run finished.', attempt_id = NULL,
          interrupted = CASE WHEN tool IS NULL AND model_id IS NOT '${localCodexModel.id}' THEN 1 ELSE 0 END
          WHERE status = 'working' OR (model_id = '${localCodexModel.id}' AND status IN ('queued', 'paused'))
      `);
    pump();
  }

  const server = createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, handle);
  return {
    handle, startJobs,
    async listen(port = Number(process.env.PORT || 4317)) {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, bindHost, () => {
          server.off('error', reject);
          resolve();
        });
      });
      startJobs();
      return server.address();
    },
    async close() {
      stopping = true;
      runControls.stopLocal();
      browserCodex?.close();
      await new Promise(resolve => server.close(resolve));
      await Promise.allSettled([...active, privateJob, draftJob]);
      await runSearch.settle();
      db.close();
    },
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const runtime = await createRuntime();
  const { port } = await runtime.listen();
  console.log(`CloudHand is running at http://${bindHost}:${port}`);
  let closing = false;
  function stop() {
    if (closing) return;
    closing = true;
    runtime.close().catch(() => { process.exitCode = 1; });
  }
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
