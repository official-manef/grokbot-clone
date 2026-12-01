/**
 * A malformed WebSocket upgrade must not take the process with it.
 *
 * `attachVncRelay` parsed `req.url` inside the `upgrade` listener, where a throw is an
 * `uncaughtException`. `GET //[::1 HTTP/1.1` (raw TCP, no auth, no cookie) makes
 * `new URL` throw `ERR_INVALID_URL`, so one unauthenticated packet used to kill every
 * connection on the box. The header case is the same shape one step later:
 * `wss.handleUpgrade` refuses a request with no key.
 *
 * Each case runs in a child (`_vnc-upgrade-malformed-probe.mjs`) that is asked to do
 * ordinary work afterwards, because "did the server survive" is only answerable from
 * outside a process that may be dead.
 *
 *   node --test server/test/vnc-upgrade-malformed.test.mjs
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { probeFailure } from './_probe-failure.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(here);
const probe = path.join(here, '_vnc-upgrade-malformed-probe.mjs');
const TIMEOUT = 90_000;

let cached;
function run() {
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      ['--import', 'tsx', probe],
      {
        cwd: root,
        env: {
          ...process.env,
          SESSION_SECRET: 'test-secret-not-a-real-one',
          DB_PATH: path.join(os.tmpdir(), `hq-vnc-malformed-${process.pid}-${Math.random().toString(36).slice(2)}.db`),
          APP_URL: 'https://grok.example',
          SERVER_URL: 'https://grok.example',
          DESKTOP_MODE: 'disabled',
          GROKBOT_NO_SCHEDULER: '1',
        },
        timeout: TIMEOUT,
      },
      (err, stdout, stderr) => {
        // A crash and a starved child read the same without this: the child's exit
        // status is the assertion for every "did it survive" case below.
        if (err) return reject(probeFailure(err, stdout, stderr, TIMEOUT));
        const line = stdout.split('\n').find((l) => l.startsWith('@@PROBE@@'));
        if (!line) return reject(probeFailure(err, stdout, stderr, TIMEOUT));
        resolve(JSON.parse(line.slice('@@PROBE@@'.length)));
      },
    );
  });
}

const cases = async () => (cached ??= await run());

test('a malformed upgrade URL is answered with 400, not an uncaught throw', async () => {
  const r = await cases();
  assert.equal(r.malformedUrl.status, 400, JSON.stringify(r.malformedUrl));
});

test('the server is still serving HTTP after the malformed upgrade', async () => {
  const r = await cases();
  assert.equal(r.aliveAfterMalformedUrl.status, 200, JSON.stringify(r.aliveAfterMalformedUrl));
  assert.equal(r.aliveAfterMalformedUrl.body, 'ok');
});

test('an upgrade ws refuses is answered on the socket, not as a throw', async () => {
  const r = await cases();
  assert.equal(r.missingKey.status, 400, JSON.stringify(r.missingKey));
  assert.equal(r.aliveAfterBadHeaders.status, 200, JSON.stringify(r.aliveAfterBadHeaders));
});

test('a peer that disconnects mid-upgrade leaves the server alive', async () => {
  const r = await cases();
  assert.equal(r.aliveAfterAbruptClose.status, 200, JSON.stringify(r.aliveAfterAbruptClose));
});

test('the refusals that already worked still refuse', async () => {
  const r = await cases();
  assert.equal(r.foreignOrigin.status, 403, JSON.stringify(r.foreignOrigin));
  assert.equal(r.noSession.status, 401, JSON.stringify(r.noSession));
  // A path this server does not own is refused, not left open. The old case asserted
  // `status: null` — which meant the *probe* hung up after 300ms and reported the
  // server's silence as correct behaviour — so it could not fail while the socket leaked.
  assert.equal(r.unrelatedPath.status, 404, JSON.stringify(r.unrelatedPath));
});
