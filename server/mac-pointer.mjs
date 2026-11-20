import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const script = fileURLToPath(new URL('./MacPointer.jxa', import.meta.url));
const regions = new Set([
  'center', 'top', 'bottom', 'left', 'right', 'top-left', 'top-right', 'bottom-left', 'bottom-right',
]);

async function nativePointer(args) {
  if (process.platform !== 'darwin') throw new Error('The Mac pointer is unavailable on this host.');
  const { stdout } = await execute('/usr/bin/osascript', ['-l', 'JavaScript', script, ...args], {
    timeout: 3000,
    killSignal: 'SIGKILL',
    maxBuffer: 4096,
  });
  const point = JSON.parse(stdout);
  if (!Number.isFinite(point?.x) || !Number.isFinite(point.y)) {
    throw new Error('The Mac did not return a pointer position.');
  }
  return point;
}

export async function readMacPointer() {
  return nativePointer(['read']);
}

export async function macPointerAvailable() {
  return readMacPointer().then(() => true, () => false);
}

export async function macClickAvailable() {
  return nativePointer(['check-click']).then(() => true, () => false);
}

function targetArguments(target) {
  if (regions.has(target)) return ['named', target];
  const coordinates = [target?.x, target?.y];
  if (coordinates.every(value => Number.isInteger(value) && value >= 0 && value <= 99999)) {
    return ['point', ...coordinates.map(String)];
  }
  throw new Error('Enter a screen position or a named part of the display.');
}

let pointerBusy = false;
async function changeMacPointer(args) {
  if (pointerBusy) throw new Error('The Mac is already using the pointer.');
  pointerBusy = true;
  try {
    return await nativePointer(args);
  } finally {
    pointerBusy = false;
  }
}

export async function moveMacPointer(target) {
  return changeMacPointer(['move', ...targetArguments(target)]);
}

export async function clickMacPointer(target) {
  return changeMacPointer(['click', ...(target === undefined ? ['current'] : targetArguments(target))]);
}
