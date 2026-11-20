import { createConnection } from 'node:net';
import { performance } from 'node:perf_hooks';

const desktopSocket = '/run/cloudhand-desktop-chat.sock';
const maxJpegBytes = 290_000;
const maxReplyBytes = Math.ceil(maxJpegBytes / 3) * 4 + 128;
const cacheMilliseconds = 180;

function validateJpeg(image) {
  if (!Buffer.isBuffer(image) || image.length < 4 || image.length > maxJpegBytes ||
      image[0] !== 0xff || image[1] !== 0xd8 ||
      image[image.length - 2] !== 0xff || image[image.length - 1] !== 0xd9) {
    throw new Error('The desktop returned an invalid JPEG.');
  }
  return image;
}

export function readDesktopScreen(path = desktopSocket, timeout = 3000) {
  return new Promise((resolve, reject) => {
    const socket = createConnection(path);
    const timer = setTimeout(() => socket.destroy(new Error('Desktop capture timed out.')), timeout);
    const chunks = [];
    let bytes = 0;

    socket.on('error', reject);
    socket.on('close', () => clearTimeout(timer));
    socket.on('connect', () => socket.write('{"kind":"screen"}\n'));
    socket.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > maxReplyBytes) {
        socket.destroy(new Error('Desktop capture exceeded the size limit.'));
        return;
      }
      chunks.push(chunk);
    });
    socket.on('end', () => {
      try {
        const result = JSON.parse(Buffer.concat(chunks, bytes).toString('utf8'));
        if (result?.ok !== true || typeof result.image !== 'string') throw new Error('No desktop image.');
        const image = validateJpeg(Buffer.from(result.image, 'base64'));
        if (image.toString('base64') !== result.image) throw new Error('Invalid desktop image encoding.');
        resolve(image);
      } catch (error) {
        reject(error);
      }
    });
  });
}

export function createScreenReader(readScreen) {
  let cached;
  let cachedUntil = 0;
  let pending;

  return async () => {
    if (performance.now() < cachedUntil) return cached;
    pending ??= Promise.resolve().then(readScreen).then(image => {
      cached = validateJpeg(image);
      cachedUntil = performance.now() + cacheMilliseconds;
      return cached;
    }).finally(() => { pending = undefined; });
    return pending;
  };
}
