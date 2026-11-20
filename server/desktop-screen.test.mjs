import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { createScreenReader, readDesktopScreen } from './desktop-screen.mjs';
import { createRuntime } from './index.mjs';

const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xd9]);
const reply = JSON.stringify({ ok: true, image: jpeg.toString('base64') }) + '\n';

test('reads a bounded JPG from the desktop helper and rejects invalid replies', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cloudhand-screen-'));
  const path = join(dir, 'desk.sock');
  let mode = 'valid';
  const requests = [];
  const server = createServer(socket => {
    let request = '';
    socket.on('data', chunk => {
      request += chunk.toString();
      if (!request.endsWith('\n')) return;
      requests.push(JSON.parse(request));
      if (mode === 'valid') {
        socket.write(reply.slice(0, 10));
        socket.end(reply.slice(10));
      } else if (mode === 'malformed') {
        socket.end('{"ok":true,"image":"not-jpeg"}\n');
      } else if (mode === 'oversize') {
        socket.end('x'.repeat(400_000));
      }
    });
    socket.on('error', () => socket.destroy());
  });
  await new Promise(resolve => server.listen(path, resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });

  assert.deepEqual(await readDesktopScreen(path), jpeg);
  assert.deepEqual(requests, [{ kind: 'screen' }]);

  mode = 'malformed';
  await assert.rejects(readDesktopScreen(path), /invalid JPEG/);
  mode = 'oversize';
  await assert.rejects(readDesktopScreen(path), /size limit/);
  mode = 'stalled';
  await assert.rejects(readDesktopScreen(path, 20), /timed out/);
});

test('shares simultaneous captures and briefly caches successful frames', async () => {
  let captures = 0;
  const screen = createScreenReader(async () => {
    captures++;
    await delay(10);
    return jpeg;
  });
  assert.deepEqual(await Promise.all([screen(), screen()]), [jpeg, jpeg]);
  assert.deepEqual(await screen(), jpeg);
  assert.equal(captures, 1);
  await delay(190);
  assert.deepEqual(await screen(), jpeg);
  assert.equal(captures, 2);
});

async function runtimeFixture(t, hostRole, readScreen) {
  const dataDir = await mkdtemp(join(tmpdir(), 'cloudhand-screen-http-'));
  const runtime = await createRuntime({
    dataDir, toolList: async () => [], draftAvailable: async () => false,
    computerOptions: { hostRole, desktopReady: async () => true, macPointerReady: async () => false },
    readScreen,
  });
  t.after(async () => {
    await runtime.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  const { port } = await runtime.listen(0);
  return headers => fetch(`http://127.0.0.1:${port}/api/computer/screen`, { headers });
}

test('only returns a private JPEG to eligible same-origin workspace requests', async (t) => {
  let captures = 0;
  const request = await runtimeFixture(t, 'linux', async () => {
    captures++;
    return captures === 1 ? Buffer.from('capture failed') : jpeg;
  });
  const source = { 'X-CloudHand-Screen': '1' };
  assert.equal((await request()).status, 403);
  assert.equal((await request({ ...source, 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal(captures, 0);
  assert.equal((await request(source)).status, 503);
  const result = await request(source);
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('content-type'), 'image/jpeg');
  assert.equal(result.headers.get('cross-origin-resource-policy'), 'same-origin');
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.deepEqual(Buffer.from(await result.arrayBuffer()), jpeg);
});

test('reports unavailable on Mac without attempting capture', async (t) => {
  const request = await runtimeFixture(t, 'mac', () => assert.fail('Must not capture'));
  assert.equal((await request({ 'X-CloudHand-Screen': '1' })).status, 404);
});
