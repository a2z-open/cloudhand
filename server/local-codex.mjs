import { spawn } from 'node:child_process';
import { lstat, mkdir, mkdtemp, open, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { findCodexBinary } from './codex-connections.mjs';
import { getInstalledSkill } from './extensions.mjs';

export const localCodexModel = Object.freeze({
  id: 'codex-local', label: 'Codex on this Mac', efforts: ['off'], defaultEffort: 'off',
});
export const localCodexAction = 'run-local-codex';
const maxReplyBytes = 256_000;

export class LocalCodexError extends Error {}

function promptFor({ agent, input, history, skill }) {
  const mention = skill && (
    /[<>\s()]/.test(skill.path)
      ? '[$' + skill.name + '](<' + skill.path + '>)'
      : '[$' + skill.name + '](' + skill.path + ')'
  );
  return [
    'You are working in a CloudHand Mac workspace. Inspect current files before making requested changes, and report what you actually did. Give absolute paths for artifacts you create.',
    'Agent instructions for ' + agent.name + ':\n' + agent.instructions,
    history.length && 'Previous conversation messages (for context only):\n' + JSON.stringify(history),
    mention && 'Use this installed skill. Read its SKILL.md and resolve supporting files relative to its directory:\n' + mention,
    'Current user request:\n' + input,
  ].filter(Boolean).join('\n\n');
}

function launch(binary, cwd, outputFile, prompt, signal, timeoutMs) {
  const args = [
    '--no-daemon', 'exec', '--ephemeral', '--ignore-user-config', '--ignore-rules', '--skip-git-repo-check',
    '--sandbox', 'workspace-write', '-c', 'approval_policy="never"',
    '-c', 'sandbox_workspace_write.writable_roots=[]',
    '-c', 'sandbox_workspace_write.network_access=false',
    '-c', 'sandbox_workspace_write.exclude_tmpdir_env_var=true',
    '-c', 'sandbox_workspace_write.exclude_slash_tmp=true',
    '--disable', 'hooks', '--disable', 'plugins', '--disable', 'apps',
    '--color', 'never', '--output-last-message', outputFile, '-',
  ];
  // Use the CLI's installed sign-in. Keep CloudHand service credentials and provider overrides out of the subprocess.
  const env = Object.fromEntries(['HOME', 'CODEX_HOME', 'PATH', 'USER', 'LOGNAME', 'TMPDIR', 'LANG', 'LC_ALL']
    .filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]));

  return new Promise((resolveExit, rejectExit) => {
    signal?.throwIfAborted();
    const child = spawn(binary, args, { cwd, env, detached: true, stdio: ['pipe', 'ignore', 'ignore'] });
    let failure;
    let killTimer;
    function stop(error) {
      if (failure) return;
      failure = error;
      killGroup('SIGTERM');
      killTimer = setTimeout(() => killGroup('SIGKILL'), 750);
    }
    function killGroup(signalName) {
      if (!child.pid) return;
      try { process.kill(-child.pid, signalName); } catch { /* Process group already exited. */ }
    }
    const abort = () => stop(signal.reason);
    const deadline = setTimeout(() => stop(new LocalCodexError(
      'Codex reached its time limit. Check the workspace for changes before sending another request.'
    )), timeoutMs);
    signal?.addEventListener('abort', abort, { once: true });
    child.stdin.on('error', () => { /* A child that closes stdin is handled by its exit status. */ });
    child.on('error', () => { failure = new LocalCodexError('The Codex CLI could not start on this Mac.'); });
    child.on('close', code => {
      clearTimeout(deadline);
      clearTimeout(killTimer);
      signal?.removeEventListener('abort', abort);
      // A command may outlive the CLI. Finish this process group before scheduling another local run.
      killGroup('SIGKILL');
      if (failure) rejectExit(failure);
      else if (code !== 0) rejectExit(new LocalCodexError(
        'Codex could not finish. Check Codex sign-in and the workspace for changes before sending another request.'
      ));
      else resolveExit();
    });
    child.stdin.end(prompt);
  });
}

export function createLocalCodex({
  dataDir,
  workspace = process.env.CLOUDHAND_CODEX_WORKSPACE?.trim(),
  binary = findCodexBinary(),
  timeoutMs = 180_000,
} = {}) {
  return {
    available: Boolean(binary),
    workspace: workspace || resolve(dataDir, 'codex-workspace'),
    skillPath: getInstalledSkill,
    async run({ signal, ...request }) {
      if (!binary) throw new LocalCodexError('The Codex CLI is unavailable on this Mac.');
      let cwd;
      if (workspace) {
        if (!isAbsolute(workspace) || !(await lstat(workspace).catch(() => null))?.isDirectory()) {
          throw new LocalCodexError('Set CLOUDHAND_CODEX_WORKSPACE to an existing absolute directory.');
        }
        cwd = await realpath(workspace);
      } else {
        const path = resolve(dataDir, 'codex-workspace');
        await mkdir(path, { recursive: true, mode: 0o700 });
        if (!(await lstat(path)).isDirectory()) throw new LocalCodexError('The Codex workspace is unavailable.');
        cwd = await realpath(path);
      }
      const temporary = await mkdtemp(join(tmpdir(), 'cloudhand-codex-'));
      try {
        const outputFile = join(temporary, 'reply.txt');
        await launch(binary, cwd, outputFile, promptFor(request), signal, timeoutMs);
        const reply = await open(outputFile, 'r').catch(() => null);
        if (!reply) throw new LocalCodexError('Codex returned no final reply. Check the workspace for changes.');
        try {
          const bytes = Buffer.alloc(maxReplyBytes);
          const { bytesRead } = await reply.read(bytes);
          return bytes.toString('utf8', 0, bytesRead).trim();
        } finally {
          await reply.close();
        }
      } finally {
        await rm(temporary, { recursive: true, force: true });
      }
    },
  };
}
