import { execFile as execute } from 'node:child_process';
import { lstat } from 'node:fs/promises';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFile = promisify(execute);
const launcher = fileURLToPath(new URL('../scripts/CloudHand-Login.command', import.meta.url));
export const loginTargets = Object.freeze(['workspace', 'terminal', 'desktop', 'mac-terminal', 'codex']);

export async function localLoginAvailable() {
  return lstat(launcher).then(file => file.isFile() && file.uid === process.getuid() && !(file.mode & 0o022), () => false);
}

export function localLoginTransport(request) {
  const { headers, socket } = request;
  return socket.remoteAddress === '127.0.0.1' &&
    !Object.keys(headers).some(name => name === 'forwarded' || name.startsWith('x-forwarded-'));
}

export function localLoginRequest(request, action = 'open-login') {
  const { headers, socket } = request;
  const origin = headers.origin;
  const localOrigins = ['localhost', '127.0.0.1'].flatMap(host =>
    [socket.localPort, 5173].map(port => `http://${host}:${port}`));
  return localLoginTransport(request) && localOrigins.includes(origin) &&
    headers['sec-fetch-site'] === 'same-origin' && headers['x-cloudhand-action'] === action &&
    headers['content-type'] === 'application/json';
}

export async function openLocalLogin(target) {
  const { stdout } = await execFile('/bin/bash', [launcher, target], { timeout: 65_000, maxBuffer: 512 });
  return stdout.trim() === 'opened';
}
