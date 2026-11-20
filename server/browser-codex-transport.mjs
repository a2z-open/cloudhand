import { homedir } from 'node:os';
import { connect } from 'node:net';
import { join } from 'node:path';

async function openDaemonSocket() {
  const { default: WebSocket } = await import('ws');
  const codexHome = process.env.CODEX_HOME || join(homedir(), '.codex');
  const path = join(codexHome, 'app-server-control', 'app-server-control.sock');
  return new WebSocket('ws://localhost/', {
    createConnection: () => connect({ path }),
    perMessageDeflate: false,
  });
}

export function createBrowserCodexTransport({ openSocket = openDaemonSocket, requestTimeoutMs = 30000 } = {}) {
  const pending = new Map();
  const serverRequests = new Set();
  const listeners = new Set();
  let sequence = 0;
  let ready;
  let socket;
  let rejectOpen;
  let closed;

  function emit(message) {
    for (const listener of listeners) listener(message);
  }

  function close(message = 'The Codex connection closed.') {
    if (closed) return;
    closed = new Error(message);
    rejectOpen?.(closed);
    for (const { reject, timer } of pending.values()) {
      clearTimeout(timer);
      reject(closed);
    }
    pending.clear();
    serverRequests.clear();
    socket?.terminate();
    try {
      emit({ method: 'transport/closed', params: { message } });
    } finally {
      listeners.clear();
    }
  }

  function write(message) {
    if (closed) return Promise.reject(closed);
    return new Promise((resolve, reject) => {
      socket.send(JSON.stringify(message), error => {
        if (error) {
          close();
          reject(closed);
        } else {
          resolve();
        }
      });
    });
  }

  function call(method, params) {
    if (closed) return Promise.reject(closed);
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      // A timeout leaves the outcome unknown. Close this connection without replaying anything.
      const timer = setTimeout(() => close('The Codex connection timed out.'), requestTimeoutMs);
      pending.set(id, { resolve, reject, timer });
      write({ id, method, params }).catch(error => {
        clearTimeout(timer);
        pending.delete(id);
        reject(error);
      });
    });
  }

  function handleMessage(data) {
    if (closed) return;
    let message;
    try { message = JSON.parse(data); } catch { return; }
    if (!message || typeof message !== 'object' || Array.isArray(message)) return;
    if (typeof message.method === 'string') {
      if (Object.hasOwn(message, 'id')) serverRequests.add(message.id);
      if (message.method === 'serverRequest/resolved') serverRequests.delete(message.params?.requestId);
      emit(message);
      return;
    }
    const waiter = pending.get(message.id);
    if (!waiter) return;
    clearTimeout(waiter.timer);
    pending.delete(message.id);
    if (message.error) {
      const error = new Error(message.error.message || 'Codex could not complete the request.');
      error.code = message.error.code;
      waiter.reject(error);
    } else {
      waiter.resolve(message.result);
    }
  }

  async function initialize() {
    try {
      socket = await openSocket();
      socket.on('error', () => close('Could not connect to the local Codex app server.'));
      socket.once('close', () => close());
      if (closed) {
        socket.terminate();
        throw closed;
      }
      socket.on('message', handleMessage);
      const timer = setTimeout(() => close('The Codex connection timed out.'), requestTimeoutMs);
      try {
        await new Promise((resolve, reject) => {
          rejectOpen = reject;
          socket.once('open', resolve);
        });
      } finally {
        clearTimeout(timer);
        rejectOpen = undefined;
      }
      await call('initialize', {
        clientInfo: { name: 'cloudhand', title: 'CloudHand Browser', version: '0.1.0' },
        capabilities: { experimentalApi: true, requestAttestation: false },
      });
      await write({ method: 'initialized' });
    } catch {
      close('Could not connect to the local Codex app server.');
      throw closed;
    }
  }

  async function respond(id, body) {
    if (closed) throw closed;
    if (!serverRequests.delete(id)) throw new Error('The Codex request is no longer pending.');
    await write({ id, ...body });
  }

  return {
    async request(method, params) {
      if (closed) throw closed;
      ready ??= initialize();
      await ready;
      return call(method, params);
    },
    reply(id, result) { return respond(id, { result }); },
    replyError(id, code, message) { return respond(id, { error: { code, message } }); },
    onEvent(listener) {
      if (!closed) listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close() { close(); },
  };
}
