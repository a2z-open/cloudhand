import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const children = [];
let closing = false;
function stop(code) {
  if (closing) return;
  closing = true;
  process.exitCode = code;
  for (const child of children) child.kill('SIGTERM');
}

async function workspaceAlreadyRunning() {
  let response;
  try {
    response = await fetch('http://127.0.0.1:4317/api/runtime', { signal: AbortSignal.timeout(2500) });
  } catch (error) {
    if (error.cause?.code === 'ECONNREFUSED') return false;
    throw new Error('The workspace on port 4317 did not answer.', { cause: error });
  }
  const runtime = response.ok ? await response.json().catch(() => null) : null;
  if (runtime?.provider === 'Akamai' && Array.isArray(runtime.tools)) return true;
  throw new Error('Another service is using port 4317. Stop it before starting CloudHand.');
}

function start(args) {
  const child = spawn(process.execPath, args, { cwd: root, stdio: 'inherit' });
  children.push(child);
  child.once('error', error => { console.error(error.message); stop(1); });
  child.once('exit', (code, signal) => stop(code ?? (signal ? 1 : 0)));
}
if (!await workspaceAlreadyRunning()) start(['server/index.mjs']);
start(['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '5173', '--strictPort', ...process.argv.slice(2)]);
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
