import { mkdir, realpath, stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { browserCodexSkillInput } from './browser-codex-library.mjs';

const createdThreads = new WeakMap();
const historyLimit = 20;
const sourceKinds = ['cli', 'vscode', 'exec', 'appServer', 'unknown'];
const idPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

function validateId(id, label) {
  if (typeof id !== 'string' || !idPattern.test(id)) {
    throw httpError(400, 'Provide a valid Codex ' + label + ' ID.');
  }
  return id;
}

function cursorValue(cursor) {
  if (cursor == null) return undefined;
  if (typeof cursor !== 'string' || !cursor || cursor.length > 4096) {
    throw httpError(400, 'Provide a valid Codex history cursor.');
  }
  return cursor;
}

function pageSize(limit, fallback, max) {
  if (limit == null) return fallback;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > max) {
    throw httpError(400, 'Provide a supported page size.');
  }
  return limit;
}

function checkCwd(cwd) {
  if (typeof cwd !== 'string' || cwd.length > 4096 || !isAbsolute(cwd) || cwd.includes('\0')) {
    throw httpError(400, 'Provide an absolute Mac workspace directory.');
  }
  return cwd;
}

async function resolveWorkspace(selected, defaultCwd) {
  const cwd = checkCwd(selected ?? defaultCwd);
  try {
    if (selected == null) await mkdir(cwd, { recursive: true, mode: 0o700 });
    const path = await realpath(cwd);
    const owner = await stat(path);
    if (!owner.isDirectory() || owner.uid !== process.getuid()) {
      throw httpError(400, 'Choose a workspace directory owned by the signed-in Mac user.');
    }
    return path;
  } catch (error) {
    if (error.status) throw error;
    throw httpError(400, 'The Mac workspace directory is unavailable.');
  }
}

function displayText(value, limit) {
  if (typeof value !== 'string' || value.length <= limit) return value;
  return value.slice(0, limit) + '…';
}

function threadView(thread, turns = []) {
  return {
    id: thread.id,
    name: displayText(thread.name, 512),
    preview: displayText(thread.preview, 1000),
    cwd: thread.cwd,
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt,
    model: thread.model,
    modelProvider: thread.modelProvider,
    reasoningEffort: thread.reasoningEffort,
    canAcceptDirectInput: thread.canAcceptDirectInput,
    status: thread.status,
    turns,
  };
}

function turnView(turn) {
  let textBudget = 96_000;
  function text(value, limit = 40_000) {
    if (typeof value !== 'string') return undefined;
    const clipped = displayText(value, Math.min(textBudget, limit));
    textBudget = Math.max(0, textBudget - clipped.length);
    return clipped;
  }
  const recentItems = (turn.items ?? []).slice(-120);
  const items = [];
  for (const item of recentItems) {
    const base = { type: item.type, id: item.id, status: item.status };
    switch (item.type) {
      case 'userMessage':
        items.push({ ...base, content: (item.content ?? []).slice(0, 16).filter(part => part.type === 'text')
          .map(part => ({ type: 'text', text: text(part.text) })) });
        break;
      case 'agentMessage':
      case 'plan':
        items.push({ ...base, text: text(item.text), phase: item.phase });
        break;
      case 'commandExecution':
        items.push({ ...base, command: text(item.command, 2048), exitCode: item.exitCode, durationMs: item.durationMs });
        break;
      case 'mcpToolCall':
      case 'dynamicToolCall':
        items.push({ ...base, server: text(item.server, 256), tool: text(item.tool, 256) });
        break;
      default:
        items.push(base);
    }
  }
  return {
    id: turn.id, status: turn.status, items,
    startedAt: turn.startedAt, completedAt: turn.completedAt, durationMs: turn.durationMs,
    error: turn.error ? { message: displayText(turn.error.message, 2048) } : null,
  };
}

function listScope() {
  return { currentAccountOnly: true, sourceKinds, modelProviders: [] };
}

export async function requireVisibleCodexThread(transport, threadId) {
  validateId(threadId, 'thread');
  // A freshly started thread can be absent from the persisted index until its first turn.
  if (createdThreads.get(transport)?.has(threadId)) return;
  for (const archived of [false, true]) {
    const result = await transport.request('thread/list', {
      ...listScope(), includedThreadIds: [threadId], archived, limit: 1,
    });
    if (result.data?.some(thread => thread.id === threadId)) return;
  }
  throw httpError(404, 'This Codex conversation is unavailable.');
}

export async function browserCodexThreadRequest(transport, action, body = {}, { defaultCwd } = {}) {
  if (body == null || typeof body !== 'object' || Array.isArray(body)) {
    throw httpError(400, 'Provide a Codex request object.');
  }
  const operation = typeof action === 'string' ? action.replace(/^thread\//, '') : action;
  switch (operation) {
    case 'list': {
      const cwd = body.cwd == null ? undefined : checkCwd(body.cwd);
      if (body.archived != null && typeof body.archived !== 'boolean') {
        throw httpError(400, 'Provide a valid archive filter.');
      }
      const result = await transport.request('thread/list', {
        ...listScope(),
        sortKey: 'updated_at', sortDirection: 'desc',
        limit: pageSize(body.limit, 30, 50), cursor: cursorValue(body.cursor), cwd, archived: body.archived ?? false,
      });
      return { data: (result.data ?? []).map(thread => threadView(thread)), nextCursor: result.nextCursor ?? null };
    }
    case 'start': {
      const cwd = await resolveWorkspace(body.cwd, defaultCwd);
      const result = await transport.request('thread/start', { cwd, historyMode: 'paginated' });
      let created = createdThreads.get(transport);
      if (!created) createdThreads.set(transport, created = new Set());
      if (created.size >= 256) created.delete(created.values().next().value);
      created.add(result.thread.id);
      return { thread: threadView(result.thread), model: result.model, nextCursor: null };
    }
    case 'resume':
    case 'read': {
      const threadId = validateId(body.threadId, 'thread');
      const cursor = cursorValue(body.cursor);
      const history = {
        limit: pageSize(body.limit, historyLimit, historyLimit), itemsView: 'full', sortDirection: 'desc',
      };
      await requireVisibleCodexThread(transport, threadId);
      const resumed = operation === 'resume';
      const result = resumed
        ? await transport.request('thread/resume', {
          threadId, excludeTurns: true, ...(cursor ? {} : { initialTurnsPage: history }),
        })
        : await transport.request('thread/read', { threadId, includeTurns: false });
      const page = result.initialTurnsPage ?? await transport.request('thread/turns/list', { ...history, threadId, cursor });
      return {
        thread: threadView(result.thread, (page.data ?? []).slice(0, history.limit).reverse().map(turnView)),
        model: result.model ?? result.thread.model,
        nextCursor: page.nextCursor ?? null,
      };
    }
    case 'turn/start': {
      const threadId = validateId(body.threadId, 'thread');
      if (typeof body.message !== 'string' || !body.message.trim() || body.message.length > 32_000) {
        throw httpError(400, 'Enter a Codex message up to 32,000 characters.');
      }
      const skills = body.selectedSkillIds ?? [];
      if (!Array.isArray(skills) || skills.length > 1 || skills.some(id => typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id))) {
        throw httpError(400, 'Select an installed Codex skill.');
      }
      await requireVisibleCodexThread(transport, threadId);
      const input = [{ type: 'text', text: body.message, text_elements: [] }];
      if (skills.length) {
        const { thread } = await transport.request('thread/read', { threadId, includeTurns: false });
        const skill = await browserCodexSkillInput(transport, thread.cwd, skills[0]);
        if (!skill) throw httpError(422, 'This skill is unavailable in the current workspace.');
        input.push(skill);
      }
      const result = await transport.request('turn/start', { threadId, input });
      return { turn: turnView(result.turn) };
    }
    case 'turn/interrupt': {
      const threadId = validateId(body.threadId, 'thread');
      const turnId = validateId(body.turnId, 'turn');
      await requireVisibleCodexThread(transport, threadId);
      await transport.request('turn/interrupt', { threadId, turnId });
      return {};
    }
    default:
      throw httpError(404, 'This Codex operation is unavailable.');
  }
}
