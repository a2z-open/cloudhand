import assert from 'node:assert/strict';
import { test } from 'node:test';
import { localLoginRequest } from './local-login.mjs';

const loopback = { remoteAddress: '127.0.0.1', localPort: 4317 };
const headers = {
  origin: 'http://localhost:4317',
  'sec-fetch-site': 'same-origin',
  'content-type': 'application/json',
  'x-cloudhand-action': 'open-login',
};

test('the sign-in launcher requires a same-origin request from the local workspace', () => {
  assert.equal(localLoginRequest({ socket: loopback, headers }), true);
  assert.equal(localLoginRequest({
    socket: loopback,
    headers: { ...headers, origin: 'http://127.0.0.1:5173' },
  }), true);
  for (const changes of [
    { origin: undefined },
    { origin: 'http://127.0.0.1:4222' },
    { origin: 'https://example.com' },
    { 'sec-fetch-site': 'same-site' },
    { 'x-cloudhand-action': undefined },
    { 'content-type': 'text/plain' },
    { forwarded: 'for=127.0.0.1' },
    { 'x-forwarded-proto': 'https' },
  ]) {
    assert.equal(localLoginRequest({ socket: loopback, headers: { ...headers, ...changes } }), false);
  }
  assert.equal(localLoginRequest({
    socket: { ...loopback, remoteAddress: '10.0.0.1' },
    headers,
  }), false);
});

test('Notes access requires its own explicit loopback browser action', () => {
  const action = 'request-notes-access';
  assert.equal(localLoginRequest({ socket: loopback, headers }, action), false);
  const notesHeaders = { ...headers, 'x-cloudhand-action': action };
  assert.equal(localLoginRequest({ socket: loopback, headers: notesHeaders }, action), true);
  assert.equal(localLoginRequest({ socket: loopback, headers: { ...notesHeaders, 'x-forwarded-for': '127.0.0.1' } }, action), false);
});
