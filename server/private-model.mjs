import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, lstat, mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('./PrivateChat.swift', import.meta.url));
const cache = join(homedir(), 'Library', 'Caches', 'CloudHandPrivateModel');
const env = { PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8' };
export const maxPrivateInputBytes = 8_000;
const unavailable = 'Apple Intelligence is unavailable on this Mac.';
let availableHelper;
let previousChat = Promise.resolve();

export class PrivateModelError extends Error {}

function command(file, args, timeout, input = '') {
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, {
      cwd: cache,
      env,
      timeout,
      killSignal: 'SIGKILL',
      maxBuffer: 32 * 1024,
    }, (error, stdout) => error ? reject(error) : resolve(stdout.trim()));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

function privateFile(file) {
  return file?.uid === process.getuid() && (file.mode & 0o077) === 0;
}

async function buildHelper() {
  await mkdir(cache, { recursive: true, mode: 0o700 });
  const directory = await lstat(cache);
  if (!directory.isDirectory() || directory.uid !== process.getuid()) return null;
  await command('/bin/chmod', ['-N', cache], 3_000);
  await chmod(cache, 0o700);

  const checksum = createHash('sha256').update(await readFile(source)).digest('hex').slice(0, 20);
  const executable = join(cache, `private-chat-${checksum}`);
  const existing = await lstat(executable).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (existing?.isFile() && privateFile(existing) && (existing.mode & 0o100)) return executable;

  await command('/usr/bin/xcode-select', ['--print-path'], 3_000);
  const build = await mkdtemp(join(cache, 'build-'));
  try {
    const candidate = join(build, 'private-chat');
    await command('/usr/bin/xcrun', [
      '--sdk', 'macosx', 'swiftc', '-target', 'arm64-apple-macosx26.0', '-parse-as-library',
      '-module-cache-path', join(build, 'modules'), source, '-o', candidate,
    ], 45_000);
    await chmod(candidate, 0o700);
    await rename(candidate, executable);
    return executable;
  } finally {
    await rm(build, { recursive: true, force: true });
  }
}

function getHelper() {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') return Promise.resolve(null);
  availableHelper ??= (async () => {
    const helper = await buildHelper();
    return helper && await command(helper, ['availability'], 8_000) === 'available' ? helper : null;
  })().catch(() => null);
  return availableHelper;
}

export async function privateModelAvailable() {
  return Boolean(await getHelper());
}

function bounded(value, maxBytes) {
  if (typeof value !== 'string') return '';
  const bytes = Buffer.from(value);
  if (bytes.length <= maxBytes) return value;
  return bytes.subarray(0, maxBytes).toString('utf8').replace(/\uFFFD$/u, '');
}

async function generate(data) {
  const helper = await getHelper();
  if (!helper) throw new PrivateModelError(unavailable);

  let response;
  try {
    response = JSON.parse(await command(helper, ['respond'], 120_000, JSON.stringify(data)));
  } catch (error) {
    const reason = error.killed
      ? 'Apple Intelligence timed out. Try a shorter message.'
      : 'Apple Intelligence could not finish this response. Try again.';
    throw new PrivateModelError(reason);
  }

  if (typeof response?.text === 'string' && response.text.trim()) {
    return { output: response.text.trim(), transcriptTokens: response.transcriptTokens };
  }
  if (response?.error === 'context') {
    throw new PrivateModelError('This message is too long for Apple Intelligence. Try a shorter message.');
  }
  if (response?.error === 'unavailable') throw new PrivateModelError(unavailable);
  if (response?.error === 'declined') {
    throw new PrivateModelError('Apple Intelligence declined this request. Try rephrasing it.');
  }
  throw new PrivateModelError('Apple Intelligence could not finish this response. Try again.');
}

export async function privateChat({ input, agent, selectedSkill, history = [] }) {
  if (typeof input !== 'string' || !input.trim()) throw new PrivateModelError('Enter a message.');
  if (Buffer.byteLength(input) > maxPrivateInputBytes) {
    throw new PrivateModelError('This message is too long for Apple Intelligence. Try a shorter message.');
  }
  const data = {
    input,
    agent: { name: bounded(agent?.name, 100), instructions: [bounded(agent?.instructions, 1_000), selectedSkill].filter(Boolean).join('\n\n') },
    history: history.slice(-6)
      .filter(({ role }) => role === 'user' || role === 'assistant')
      .map(({ role, content }) => ({ role, content: bounded(content, 650) })),
  };
  const chat = previousChat.then(() => generate(data));
  previousChat = chat.catch(() => {});
  return chat;
}
