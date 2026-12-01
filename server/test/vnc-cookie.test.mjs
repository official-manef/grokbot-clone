/**
 * A cookie that is not valid percent-encoding must not take the process down.
 *
 * `userFromCookieHeader` called `decodeURIComponent` bare. It runs inside the VNC
 * `upgrade` listener, where Node calls the handler outside any try/catch, so
 * `Cookie: grokbot_session=%` — no session, no login, one packet — was an uncaught
 * `URIError` that exited the server. `vnc-upgrade-malformed.test.mjs` next door covers
 * the URL parse; that guard ends before the cookie is read, so it cannot catch this.
 *
 * The probe sends the cookie and then asks the same server for an ordinary page,
 * because "the server survived" is only answerable from outside a process that may be
 * dead. Verified red before the fix: the child exits 1 with `URIError: URI malformed`
 * and no `@@PROBE@@` line, which `probeFailure` reports as a crash rather than a
 * failed assertion.
 *
 *   node --test server/test/vnc-cookie.test.mjs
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
const probe = path.join(here, '_vnc-cookie-probe.mjs');
const TIMEOUT = 90_000;

function hit(spec) {
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      ['--import', 'tsx', probe, JSON.stringify(spec)],
      {
        cwd: root,
        env: {
          ...process.env,
          SESSION_SECRET: 'test-secret-not-a-real-one',
          DB_PATH: path.join(os.tmpdir(), `hq-vnc-cookie-${process.pid}-${Math.random().toString(36).slice(2)}.db`),
          APP_URL: 'https://grok.example',
          SERVER_URL: 'https://grok.example',
          DESKTOP_MODE: 'disabled',
          GROKBOT_NO_SCHEDULER: '1',
        },
        timeout: TIMEOUT,
      },
      (err, stdout, stderr) => {
        const line = stdout.split('\n').find((l) => l.startsWith('@@PROBE@@'));
        if (!line) return reject(probeFailure(err, stdout, stderr, TIMEOUT));
        resolve(JSON.parse(line.slice('@@PROBE@@'.length)));
      },
    );
  });
}

test('a lone "%" in the session cookie is answered 401, not an uncaught throw', async () => {
  const r = await hit({ cookie: '%' });
  assert.equal(r.upgradeStatus, 401, JSON.stringify(r));
  assert.equal(r.alive.status, 200, `server did not answer after the cookie: ${JSON.stringify(r.alive)}`);
  assert.equal(r.alive.body, 'ok');
});

test('a truncated percent escape is refused the same way', async () => {
  const r = await hit({ cookie: '%E0%A4' });
  assert.equal(r.upgradeStatus, 401, JSON.stringify(r));
  assert.equal(r.alive.status, 200, JSON.stringify(r.alive));
});

test('a foreign origin is still refused before the cookie is read', async () => {
  // Order matters: the origin gate answers first, so a bad cookie never reaches the gate
  // that used to answer it with a crash.
  const r = await hit({ cookie: '%', origin: 'https://evil.example' });
  assert.equal(r.upgradeStatus, 403, JSON.stringify(r));
  assert.equal(r.alive.status, 200, JSON.stringify(r.alive));
});

test('a well-formed cookie for a real session crosses the 401 wall', async () => {
  // The old version of this case sent `not-a-real-session` and expected 401 — the same
  // answer as sending no cookie at all — so it asserted the opposite of its own name and
  // could not fail if the fix had broken every valid cookie. It now seeds a real session
  // row and requires the upgrade to be *accepted* (101), past auth.
  const r = await hit({ cookie: 'probe-real-session', session: true });
  assert.equal(r.upgradeStatus, 101, JSON.stringify(r));
  assert.equal(r.alive.status, 200, JSON.stringify(r.alive));
});

test('an unknown token is still 401, so the control above is not passing on a blanket allow', async () => {
  // Pairs with the case above: same shape, no session row behind the token. If the
  // previous test could pass by accepting anything, this one would too.
  const r = await hit({ cookie: 'probe-real-session' });
  assert.equal(r.upgradeStatus, 401, JSON.stringify(r));
  assert.equal(r.alive.status, 200, JSON.stringify(r.alive));
});

test('a real session for a bot it does not own is still 401, not 101', async () => {
  // The 101 above would also be reached if the handler skipped the ownership query. This
  // is the same seeded session aimed at a bot id that exists in no row.
  const r = await hit({ cookie: 'probe-real-session', session: true, bot: 'someone-elses-bot' });
  assert.equal(r.upgradeStatus, 401, JSON.stringify(r));
  assert.equal(r.alive.status, 200, JSON.stringify(r.alive));
});
