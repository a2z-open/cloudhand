import { randomUUID } from 'node:crypto';
import { browserCodexLibrary } from './browser-codex-library.mjs';
import { browserCodexThreadRequest, requireVisibleCodexThread } from './browser-codex-threads.mjs';
import { createBrowserCodexTransport } from './browser-codex-transport.mjs';
import { localLoginTransport } from './local-login.mjs';

const prefix = '/api/codex/';
const threadActions = new Set([
  'thread/list', 'thread/start', 'thread/read', 'thread/resume', 'turn/start', 'turn/interrupt',
]);
const notifications = new Set([
  'thread/started', 'thread/name/updated', 'thread/status/changed',
  'thread/tokenUsage/updated', 'turn/started', 'turn/completed', 'turn/plan/updated',
  'item/started', 'item/completed', 'item/agentMessage/delta', 'item/plan/delta',
  'item/mcpToolCall/progress',
]);
const approvalMethods = new Set([
  'item/commandExecution/requestApproval', 'item/fileChange/requestApproval',
]);
const decisions = ['accept', 'decline', 'cancel'];
const maxPendingApprovals = 32;
const maxEventBytes = 256 * 1024;
const maxStreamBacklogBytes = 4 * maxEventBytes;
const maxEventStreams = 8;
const maxRequestBytes = 256 * 1024;

function ownerBrowserRequest(request) {
  const { headers, socket } = request;
  if (!localLoginTransport(request) || headers['x-cloudhand-device'] !== undefined ||
    headers['sec-fetch-site'] !== 'same-origin' || headers['x-cloudhand-action'] !== 'web-codex') return false;
  const backendHost = '127.0.0.1:' + socket.localPort;
  const localHosts = [backendHost, 'localhost:' + socket.localPort];
  if (socket.localPort === 80) localHosts.push('127.0.0.1', 'localhost');
  if (!localHosts.includes(headers.host)) return false;
  if (headers.origin === 'http://' + headers.host) return true;
  // The loopback-only Vite proxy rewrites Host for port 4317 and preserves the browser's origin.
  return socket.localPort === 4317 && headers.host === backendHost &&
    ['http://127.0.0.1:5173', 'http://localhost:5173'].includes(headers.origin);
}

function record(value) {
  return value && typeof value === 'object' && !Array.isArray(value);
}

function optionalText(value, limit) {
  return typeof value === 'string' ? value.slice(0, limit) : undefined;
}

function approvalEvent(message, id) {
  const params = message.params;
  const availableDecisions = Array.isArray(params.availableDecisions)
    ? decisions.filter(decision => params.availableDecisions.includes(decision)) : decisions;
  return {
    method: message.method,
    id,
    params: {
      threadId: optionalText(params.threadId, 128),
      turnId: optionalText(params.turnId, 128),
      itemId: optionalText(params.itemId, 128),
      kind: optionalText(params.kind, 40),
      reason: optionalText(params.reason, 4000),
      command: optionalText(params.command, 12_000),
      cwd: optionalText(params.cwd, 4096),
      grantRoot: optionalText(params.grantRoot, 4096),
      ...(record(params.networkApprovalContext) && { networkApprovalContext: {
        host: optionalText(params.networkApprovalContext.host, 2048),
        protocol: optionalText(params.networkApprovalContext.protocol, 40),
      } }),
      availableDecisions,
    },
  };
}

export function createBrowserCodexRoutes({
  readJson, sendJson, defaultCwd, transportFactory = createBrowserCodexTransport,
} = {}) {
  let connection;
  let stopped = false;
  const streams = new Set();

  function broadcast(event) {
    const serialized = JSON.stringify(event);
    if (Buffer.byteLength(serialized) > maxEventBytes) return;
    for (const stream of streams) stream.write('data: ' + serialized + '\n\n');
  }

  function disconnected(current) {
    if (connection !== current) return;
    connection = undefined;
    current.unsubscribe?.();
    current.pending.clear();
    broadcast({ method: 'cloudhand/disconnected', params: {} });
    for (const stream of streams) stream.close();
  }

  function receive(current, message) {
    if (connection !== current || !record(message)) return;
    const { method, params } = message;
    if (method === 'transport/closed') {
      disconnected(current);
      return;
    }
    if (Object.hasOwn(message, 'id')) {
      const upstreamId = message.id;
      if ((typeof upstreamId !== 'string' && !Number.isSafeInteger(upstreamId)) ||
        [...current.pending.values()].some(entry => entry.upstreamId === upstreamId)) return;
      if (!approvalMethods.has(method) || !record(params) || current.pending.size >= maxPendingApprovals) {
        void current.transport.replyError(upstreamId, -32601, 'This Codex request is unavailable in the browser workspace.')
          .catch(() => {});
        return;
      }
      const id = randomUUID();
      const event = approvalEvent(message, id);
      if (!event.params.availableDecisions.length) {
        void current.transport.replyError(upstreamId, -32601, 'No supported approval decision is available.')
          .catch(() => {});
        return;
      }
      current.pending.set(id, { upstreamId, event, replying: false });
      broadcast(event);
      return;
    }
    if (!record(params)) return;
    if (method === 'serverRequest/resolved') {
      for (const [id, entry] of current.pending) {
        if (entry.upstreamId !== params.requestId) continue;
        current.pending.delete(id);
        broadcast({ method, params: { requestId: id, threadId: entry.event.params.threadId } });
        break;
      }
    } else if (notifications.has(method)) {
      broadcast({ method, params });
    }
  }

  function getConnection() {
    if (connection) return connection;
    const current = { transport: transportFactory(), pending: new Map() };
    connection = current;
    current.unsubscribe = current.transport.onEvent(message => receive(current, message));
    return current;
  }

  function openEvents(response) {
    if (streams.size >= maxEventStreams) {
      sendJson(response, 429, { error: 'Too many Codex event streams are open.' });
      return;
    }
    const stream = {
      write(frame) {
        // write() returns false for any frame at or above the socket's high-water mark, even while the browser
        // is reading. Drop the stream only when unsent data has actually piled up.
        response.write(frame);
        if (response.writableLength > maxStreamBacklogBytes) stream.close();
      },
      close() {
        cleanup();
        response.end();
      },
    };
    function cleanup() {
      clearInterval(heartbeat);
      streams.delete(stream);
    }
    const heartbeat = setInterval(() => stream.write(': heartbeat\n\n'), 15_000);
    heartbeat.unref();
    response.once('close', cleanup);
    streams.add(stream);
    response.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
    });
    stream.write(': connected\n\n');
    for (const entry of connection?.pending.values() ?? []) {
      if (!streams.has(stream)) break;
      stream.write('data: ' + JSON.stringify(entry.event) + '\n\n');
    }
  }

  async function respondToApproval(response, { id, decision }) {
    if (typeof id !== 'string' || !decisions.includes(decision)) {
      sendJson(response, 400, { error: 'Choose a supported Codex approval decision.' });
      return;
    }
    const current = connection;
    const entry = current?.pending.get(id);
    if (!entry || entry.replying) {
      sendJson(response, 404, { error: 'This Codex approval is no longer pending.' });
      return;
    }
    if (!entry.event.params.availableDecisions.includes(decision)) {
      sendJson(response, 400, { error: 'This approval does not support that decision.' });
      return;
    }
    entry.replying = true;
    try {
      await current.transport.reply(entry.upstreamId, { decision });
      if (current.pending.delete(id)) {
        broadcast({ method: 'serverRequest/resolved', params: { requestId: id, threadId: entry.event.params.threadId } });
      }
    } catch (error) {
      entry.replying = false;
      throw error;
    }
    sendJson(response, 200, { ok: true });
  }

  return {
    async handle(request, response, pathname) {
      if (pathname !== '/api/codex' && !pathname.startsWith(prefix)) return false;
      if (!ownerBrowserRequest(request)) {
        sendJson(response, 403, { error: 'Open the Codex workspace on this Mac.' });
        return true;
      }
      if (request.method !== 'POST') {
        sendJson(response, 405, { error: 'Use POST for Codex workspace requests.' });
        return true;
      }
      const action = pathname.slice(prefix.length);
      if (!threadActions.has(action) && !['events', 'approval', 'library', 'memory'].includes(action)) {
        sendJson(response, 404, { error: 'This Codex operation is unavailable.' });
        return true;
      }
      if (stopped) {
        sendJson(response, 503, { error: 'The local Codex workspace is shutting down.' });
        return true;
      }
      try {
        const body = await readJson(request, maxRequestBytes);
        if (!record(body)) {
          sendJson(response, 400, { error: 'Provide a Codex request object.' });
        } else if (action === 'events') {
          openEvents(response);
        } else if (action === 'approval') {
          await respondToApproval(response, body);
        } else {
          const { transport } = getConnection();
          let result;
          if (action === 'library') {
            if (body.threadId != null) await requireVisibleCodexThread(transport, body.threadId);
            result = await browserCodexLibrary(transport, { cwd: defaultCwd, threadId: body.threadId ?? undefined });
          } else if (action === 'memory') {
            const status = await transport.request('memory/status', {});
            result = {
              ...(typeof status?.v2Ready === 'boolean' && { ready: status.v2Ready }),
              ...(Number.isSafeInteger(status?.v2ConsolidatedThreads) && { consolidatedThreads: status.v2ConsolidatedThreads }),
            };
          } else {
            result = await browserCodexThreadRequest(transport, action, body, { defaultCwd });
          }
          sendJson(response, 200, result);
        }
      } catch (error) {
        const status = Number.isInteger(error.status) && error.status >= 400 && error.status < 500 ? error.status : 502;
        const message = status === 502 ? 'The local Codex request could not be completed. Check the conversation before retrying.' : error.message;
        sendJson(response, status, { error: message });
      }
      return true;
    },
    close() {
      stopped = true;
      const current = connection;
      if (current) {
        disconnected(current);
        current.transport.close();
      }
      for (const stream of streams) stream.close();
    },
  };
}
