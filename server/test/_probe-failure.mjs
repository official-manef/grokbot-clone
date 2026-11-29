/**
 * Name the failure every probe file can actually have.
 *
 * Each case spawns `node --import tsx`, so a child pays a full compile. On a loaded
 * box the child is *killed* at its timeout and `execFile` hands back an `err` that
 * reads exactly like a crash: same `if (err) reject(...)` path, same message shape.
 * Three sessions went looking for a code bug that did not exist, and one handoff
 * paragraph records 17 "failures" that were every one a starving child.
 *
 * `shell-description.test.mjs` already said which one happened, but only for itself.
 * This is that sentence, once, for every probe file.
 *
 *   if (err) return reject(probeFailure(err, stdout, stderr, 60_000));
 */
import os from 'node:os';

export function probeFailure(err, stdout, stderr, timeoutMs) {
  const seconds = typeof timeoutMs === 'number' ? `${Math.round(timeoutMs / 1000)}s ` : '';
  // "machine too loaded" was an assertion with nothing behind it: the reader could not
  // tell a starved box from a probe that is genuinely too slow for its budget. Print the
  // load this box reported when the message was built, so the claim is checkable.
  const why = err?.killed
    ? `probe killed at its ${seconds}timeout, not a failed assertion` +
      ` (load1=${os.loadavg()[0].toFixed(2)} on ${os.cpus().length} cpus at failure time)`
    : err?.message ?? 'probe printed no result';
  // Tail, not head: a crash puts its reason at the end of both streams.
  return new Error(`${why}\n--- stdout tail ---\n${tail(stdout)}\n--- stderr tail ---\n${tail(stderr)}`);
}

const tail = (s) => String(s ?? '').split('\n').slice(-12).join('\n');
