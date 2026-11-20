import { execFile } from 'node:child_process';
import { chmod, lstat, mkdir, open, rm, stat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const textEdit = '/System/Applications/TextEdit.app';
const draftDirectory = join(homedir(), 'Library', 'Application Support', 'CloudHand Drafts');
const commandOptions = {
  env: { PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8' },
  timeout: 10_000,
  killSignal: 'SIGKILL',
  maxBuffer: 4 * 1024,
};
export const maxTextEditDraftBytes = 16_000;

const apps = [
  { id: 'finder', name: 'Finder', path: '/System/Library/CoreServices/Finder.app' },
  { id: 'notes', name: 'Notes', path: '/System/Applications/Notes.app' },
  { id: 'preview', name: 'Preview', path: '/System/Applications/Preview.app' },
  { id: 'textedit', name: 'TextEdit', path: textEdit },
  { id: 'calculator', name: 'Calculator', path: '/System/Applications/Calculator.app' },
  { id: 'calendar', name: 'Calendar', path: '/System/Applications/Calendar.app' },
  { id: 'clock', name: 'Clock', path: '/System/Applications/Clock.app' },
  { id: 'dictionary', name: 'Dictionary', path: '/System/Applications/Dictionary.app' },
  { id: 'maps', name: 'Maps', path: '/System/Applications/Maps.app' },
  { id: 'music', name: 'Music', path: '/System/Applications/Music.app' },
  { id: 'photos', name: 'Photos', path: '/System/Applications/Photos.app' },
  { id: 'reminders', name: 'Reminders', path: '/System/Applications/Reminders.app' },
  { id: 'stickies', name: 'Stickies', path: '/System/Applications/Stickies.app' },
  { id: 'quicktime', name: 'QuickTime Player', path: '/System/Applications/QuickTime Player.app' },
  { id: 'activity-monitor', name: 'Activity Monitor', path: '/System/Applications/Utilities/Activity Monitor.app' },
  { id: 'terminal', name: 'Terminal', path: '/System/Applications/Utilities/Terminal.app' },
  { id: 'safari', name: 'Safari', path: '/Applications/Safari.app' },
  { id: 'chrome', name: 'Google Chrome', path: '/Applications/Google Chrome.app' },
  { id: 'brave', name: 'Brave Browser', path: '/Applications/Brave Browser.app' },
  { id: 'vlc', name: 'VLC', path: '/Applications/VLC.app' },
  { id: 'xcode', name: 'Xcode', path: '/Applications/Xcode.app' },
  { id: 'vscode', name: 'Visual Studio Code', path: '/Applications/Visual Studio Code.app' },
];

async function appInstalled(path) {
  const plist = await stat(join(path, 'Contents', 'Info.plist')).catch(() => null);
  return plist?.isFile() ?? false;
}

export async function textEditDraftAvailable() {
  return process.platform === 'darwin' && await appInstalled(textEdit);
}

export async function openTextEditDraft(text) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('Enter draft text.');
  if (Buffer.byteLength(text) > maxTextEditDraftBytes) throw new Error('The draft is too long.');
  if (!await textEditDraftAvailable()) throw new Error('TextEdit is unavailable on this computer.');

  await mkdir(draftDirectory, { recursive: true, mode: 0o700 });
  const directory = await lstat(draftDirectory);
  if (!directory.isDirectory() || directory.uid !== process.getuid()) {
    throw new Error('The draft folder could not be opened privately.');
  }
  await execute('/bin/chmod', ['-N', draftDirectory], commandOptions);
  await chmod(draftDirectory, 0o700);
  const date = new Date().toISOString().slice(0, 10);
  const path = join(draftDirectory, `CloudHand Draft ${date} ${randomUUID()}.txt`);
  const draft = await open(path, 'wx', 0o600);
  try {
    try {
      await draft.writeFile(text, 'utf8');
    } finally {
      await draft.close();
    }
    await execute('/usr/bin/open', ['-a', textEdit, path], commandOptions);
  } catch (error) {
    await rm(path, { force: true });
    throw error;
  }
}

export async function macAppTools(command) {
  if (process.platform !== 'darwin') return [];
  const installed = await Promise.all(apps.map(async app => await appInstalled(app.path) ? app : null));
  return installed.filter(Boolean).map(({ id, name, path }) => ({
    id: `open-${id}`,
    label: `Open ${name}`,
    description: `Launch ${name} on this Mac.`,
    async run() {
      await command('/usr/bin/open', ['-a', path], 10_000);
      return `Opened ${name} on this Mac.`;
    },
  }));
}
