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
import { execFile } from 'node:child_process';
import { probeFailure } from './_probe-failure.mjs';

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

test('a crashed child keeps its own reason', () => {
  const crashed = Object.assign(new Error('Command failed: node --import tsx'), { killed: false });
  const message = probeFailure(crashed, '', 'SyntaxError: unexpected token').message;
  assert.match(message, /Command failed/);
  assert.match(message, /SyntaxError: unexpected token/, 'the tail must carry what the child said');
  assert.doesNotMatch(message, /too loaded/);
});
