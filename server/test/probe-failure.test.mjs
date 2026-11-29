/**
 * The sentence a starving probe gets, asserted by starving a real child.
 *
 * The failure this guards is not cosmetic: a probe killed at its timeout reaches the
 * test callback as an `err` with `killed: true`, and fifteen files used to render that
 * as `Command failed: node --import tsx …` — indistinguishable from a crash. Three
 * sessions went looking for a code bug that did not exist, and `docs/CONTINUE.md`
 * once recorded 17 "failures" that were every one a starving child.
 *
 * Both cases spawn a real process. A restated message would pass with `killed` hardcoded
 * to false; these do not.
 *
 *   node --test server/test/probe-failure.test.mjs
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { probeFailure } from './_probe-failure.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

/** Run a child that outlives its budget, so `execFile` really kills it. */
const killOne = (timeout) =>
  new Promise((resolve) => {
    execFile(process.execPath, ['-e', 'setTimeout(() => {}, 10_000)'], { timeout }, (err, stdout, stderr) =>
      resolve({ err, stdout, stderr }),
    );
  });

test('a killed child is reported as a timeout, not as a crash', async () => {
  const { err, stdout, stderr } = await killOne(150);
  assert.equal(err?.killed, true, 'the child must actually have been killed for this to mean anything');

  const message = probeFailure(err, stdout, stderr, 60_000).message;
  assert.match(message, /killed at its 60s timeout/);
  assert.match(message, /not a failed assertion/);
  // The distinction is the whole point: an operator must not read this as a red test.
  assert.doesNotMatch(message, /Command failed/);
});

test('the load in the message came from this box, not from a literal', async () => {
  const { err, stdout, stderr } = await killOne(150);
  const message = probeFailure(err, stdout, stderr, 60_000).message;

  // "machine too loaded" used to be asserted with nothing behind it. The core count is
  // read at failure time, so a hardcoded sentence cannot match it on a differently sized
  // machine — that is what makes this a check of the code and not of the wording.
  const m = message.match(/load1=(\d+\.\d+) on (\d+) cpus/);
  assert.ok(m, `the killed-probe message must report the measured load, got:\n${message}`);
  assert.equal(Number(m[2]), os.cpus().length, 'the cpu count must be this machine’s');
  assert.ok(Number(m[1]) > 0, 'load1 must be a real reading, not a placeholder');
});

test('a crashed child keeps its own reason', () => {
  const crashed = Object.assign(new Error('Command failed: node --import tsx'), { killed: false });
  const message = probeFailure(crashed, '', 'SyntaxError: unexpected token').message;
  assert.match(message, /Command failed/);
  assert.match(message, /SyntaxError: unexpected token/, 'the tail must carry what the child said');
  assert.doesNotMatch(message, /too loaded/);
});

test('every file that spawns a child reports through the helper', () => {
  // #46 wired fifteen of them and left four behind (gating, approvals-policy,
  // conversation-rename, cookie-scope) — each still rendered a killed tsx child as a
  // crash or as a wrong `code`, which is the failure this helper exists to remove.
  // A one-off sweep does not stay swept, so the sweep is the assertion.
  const files = fs.readdirSync(here).filter((f) => f.endsWith('.mjs') && f !== '_probe-failure.mjs');
  const missing = files.filter((f) => {
    const src = fs.readFileSync(path.join(here, f), 'utf8');
    // Any import of the child_process module is a spawn, whether called directly or
    // through `promisify(execFile)` — the two that slipped past the first sweep did it
    // exactly that way, and a regex on call sites cannot see them.
    const spawns = /from 'node:child_process'/.test(src);
    return spawns && !src.includes(`from './_probe-failure.mjs'`);
  });

  assert.deepEqual(
    missing,
    [],
    'these spawn a child but cannot tell a killed one from a crash; import ' +
      '`probeFailure` from ./_probe-failure.mjs and use it in the error branch:\n' +
      missing.join('\n'),
  );
  assert.ok(files.length > 10, 'the scan must have seen the test directory, not an empty list');
});
