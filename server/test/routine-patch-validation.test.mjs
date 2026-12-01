/**
 * `PATCH /api/routines/:id` must not pause scheduled work because of a typo.
 *
 * The route destructured `{ enabled }` out of the JSON body and used it as a truthiness
 * test, so **every** one of these quietly stopped a routine:
 *
 *   {}                     -> undefined -> falsy -> paused
 *   {"enabled": null}      -> null      -> falsy -> paused
 *   {"enabled": 0}         -> 0         -> falsy -> paused
 *   {"enabled": "yes"}     -> truthy, but not a boolean anyone sent on purpose
 *   a body that is not JSON at all -> `.catch` produced {} -> paused
 *
 * Pausing is the destructive direction here (the next scheduled run does not happen), so
 * the value has to be exactly `true` or `false`; anything else is a 400.
 *
 * Runs in a child process because `env.ts` resolves `DB_PATH` once, and mounts
 * `createApp()` — the composition `index.ts` serves — so the CSRF gate and the `/api`
 * mounting are the real ones.
 *
 *   node --test server/test/routine-patch-validation.test.mjs
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { probeFailure } from './_probe-failure.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const probe = path.join(here, '_routine-patch-probe.mjs');

function run(bodies) {
  const db = path.join(os.tmpdir(), `hq-rpatch-${process.pid}-${Math.random().toString(36).slice(2)}.db`);
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      ['--import', 'tsx', probe, JSON.stringify({ bodies })],
      {
        env: { ...process.env, DB_PATH: db, SESSION_SECRET: 'test-secret-not-a-real-one', GROKBOT_NO_SCHEDULER: '1' },
        timeout: 90_000,
      },
      (err, stdout, stderr) => {
        const line = stdout.split('\n').find((l) => l.startsWith('@@PROBE@@'));
        if (!line) return reject(probeFailure(err, stdout, stderr, 90_000));
        resolve(JSON.parse(line.slice('@@PROBE@@'.length)).results);
      },
    );
  });
}

const BAD = [[], {}, { enabled: null }, { enabled: 0 }, { enabled: 'yes' }, { enabled: 1 }];

test('a body that does not name a boolean is refused with 400', async () => {
  const r = await run(BAD.map((b) => ({ body: b })));
  for (const [i, c] of r.entries()) {
    assert.equal(c.status, 400, `body ${JSON.stringify(BAD[i])} -> ${c.status}: ${JSON.stringify(c)}`);
  }
});

test('and the routine is still enabled afterwards, which is what the typo used to stop', async () => {
  const r = await run(BAD.map((b) => ({ body: b })));
  for (const [i, c] of r.entries()) {
    assert.equal(c.enabledAfter, 1, `body ${JSON.stringify(BAD[i])} stopped the routine: ${JSON.stringify(c)}`);
  }
});

test('true and false still work, in both directions', async () => {
  const r = await run([{ body: { enabled: false } }, { body: { enabled: true } }]);
  assert.equal(r[0].status, 200, JSON.stringify(r[0]));
  assert.equal(r[0].enabledAfter, 0, JSON.stringify(r[0]));
  assert.equal(r[1].status, 200, JSON.stringify(r[1]));
  assert.equal(r[1].enabledAfter, 1, JSON.stringify(r[1]));
});
