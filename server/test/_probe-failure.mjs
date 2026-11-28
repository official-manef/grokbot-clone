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
export function probeFailure(err, stdout, stderr, timeoutMs) {
  const seconds = typeof timeoutMs === 'number' ? `${Math.round(timeoutMs / 1000)}s ` : '';
  const why = err?.killed
    ? `probe killed at its ${seconds}timeout (machine too loaded to boot tsx), not a failed assertion`
    : err?.message ?? 'probe printed no result';
  // Tail, not head: a crash puts its reason at the end of both streams.
  return new Error(`${why}\n--- stdout tail ---\n${tail(stdout)}\n--- stderr tail ---\n${tail(stderr)}`);
}

const tail = (s) => String(s ?? '').split('\n').slice(-12).join('\n');
