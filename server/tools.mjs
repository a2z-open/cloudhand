import { execFile } from 'node:child_process';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { macAppTools } from './mac-apps.mjs';

const execute = promisify(execFile);
const project = fileURLToPath(new URL('../', import.meta.url));
const example = fileURLToPath(new URL('./CloudHandExample.swift', import.meta.url));
const env = {
  PATH: '/usr/bin:/bin',
  LANG: 'en_US.UTF-8',
  NO_COLOR: '1',
};

function outputText({ stdout, stderr }) {
  return [stdout?.trim(), stderr?.trim()].filter(Boolean).join('\n');
}

async function command(file, args, timeout = 30_000) {
  try {
    return await execute(file, args, {
      cwd: project,
      env,
      timeout,
      killSignal: 'SIGKILL',
      maxBuffer: 32 * 1024,
    });
  } catch (error) {
    if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
      throw new Error('Action exceeded its output limit.');
    }
    if (error.killed) throw new Error('Action exceeded its time limit.');
    const output = outputText(error);
    throw new Error(output || 'Action could not finish.');
  }
}

async function withTemporaryFolder(task) {
  const directory = await mkdtemp(join(tmpdir(), 'cloudhand-'));
  try {
    return await task(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

const projectTools = [
  {
    id: 'verify-project',
    label: 'Verify workspace',
    description: 'Run the CloudHand workspace tests on this computer.',
    async run() {
      const result = await command(process.execPath, [
        '--test', '--test-reporter=tap', 'src/useWorkspace.test.js',
      ]);
      return ['Workspace verification passed.', outputText(result)].join('\n');
    },
  },
  {
    id: 'build-project',
    label: 'Build web app',
    description: 'Compile the CloudHand web app and view the build log.',
    run() {
      return withTemporaryFolder(async (directory) => {
        const result = await command(process.execPath, [
          'node_modules/vite/bin/vite.js', 'build', '--configLoader', 'runner', '--outDir', directory,
        ]);
        return ['Project build succeeded.', outputText(result).replaceAll(directory, 'temporary build')].join('\n');
      });
    },
  },
];

async function macTools() {
  if (process.platform !== 'darwin') return [];

  const [swift, sdk, developerDirectory] = await Promise.allSettled([
    command('/usr/bin/xcrun', ['--find', 'swiftc'], 3_000),
    command('/usr/bin/xcrun', ['--sdk', 'macosx', '--show-sdk-path'], 3_000),
    command('/usr/bin/xcode-select', ['--print-path'], 3_000),
  ]);
  const tools = [];
  if (swift.status === 'fulfilled' && sdk.status === 'fulfilled') {
    const compiler = swift.value.stdout.trim();
    tools.push({
      id: 'run-swift-example',
      label: 'Run Swift example',
      description: 'Compile and run the included Swift example with the selected Apple toolchain.',
      run() {
        return withTemporaryFolder(async (directory) => {
          const executable = join(directory, 'cloudhand-example');
          await command(compiler, [
            '-sdk', sdk.value.stdout.trim(),
            '-module-cache-path', join(directory, 'cache'),
            example, '-o', executable,
          ]);
          return outputText(await command(executable, [], 5_000));
        });
      },
    });
  }
  if (developerDirectory.status === 'fulfilled') {
    const app = dirname(dirname(developerDirectory.value.stdout.trim()));
    if (extname(app) === '.app' && await access(app).then(() => true, () => false)) {
      tools.push({
        id: 'open-swift-in-xcode',
        label: 'Open example in Xcode',
        description: 'Open the included Swift source file in Xcode on this Mac.',
        async run() {
          await command('/usr/bin/open', ['-a', app, example], 10_000);
          return 'Opened CloudHandExample.swift in Xcode.';
        },
      });
    }
  }
  return tools;
}

export async function listTools() {
  const [apps, swiftTools] = await Promise.all([macAppTools(command), macTools()]);
  const tools = [...projectTools, ...apps, ...swiftTools];
  return tools.map(({ id, label, description }) => ({ id, label, description }));
}

export async function runTool(id) {
  const tool = projectTools.find((entry) => entry.id === id)
    ?? (await macAppTools(command)).find((entry) => entry.id === id)
    ?? (await macTools()).find((entry) => entry.id === id);
  if (!tool) throw new Error('Tool is unavailable.');
  return tool.run();
}
