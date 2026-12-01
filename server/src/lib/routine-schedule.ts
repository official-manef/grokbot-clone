/**
 * The one gate for routine schedules, in its own module so both the store and the
 * scheduler can ask the same question.
 *
 * It lives here rather than in `routines.ts` because `routines.ts` imports `store.ts`
 * (`appendRow`), and `store.ts` has to answer "would this schedule actually be
 * registered?" when it builds the row it hands to the UI. Importing the scheduler from
 * the store would be a cycle; importing a pure predicate is not.
 *
 * `croner` accepts 6- and 7-field expressions, so a bot asking for `* * * * * *` would
 * wake itself every second and bill for every turn. The check is the measured gap
 * between the next two runs, not the field count — see `validateRoutineSchedule`.
 */
import { Cron } from 'croner';

/** The floor the gap check enforces. One turn per minute per routine. */
export const MIN_ROUTINE_INTERVAL_MS = 60_000;

export const isEventScheduleExpr = (schedule: string) => typeof schedule === 'string' && schedule.startsWith('event:');

/**
 * Returns the trimmed expression; throws a sentence meant for the model.
 *
 * Callers that store a schedule must go through this, not `new Cron` directly. There is
 * deliberately **no field-count pre-check**: a 6-field `0 0 8 * * *` is a good daily
 * 08:00 with an explicit `0` seconds field (gap 86400s), and rejecting it with "cannot
 * run more than once a minute" was a false reason the model had no way to argue with.
 * The measured gap already refuses every genuinely sub-minute pattern, including 6-field
 * ones like `*\/30 * * * * *`.
 */
export function validateRoutineSchedule(schedule: string, timezone?: string): string {
  if (typeof schedule !== 'string' || !schedule.trim()) throw new Error('Routine schedule is required');
  const expr = schedule.trim();
  if (isEventScheduleExpr(expr)) throw new Error('Routine schedule must be a cron expression, not an event trigger');
  const tz = timezone || 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
  } catch {
    throw new Error(`Invalid timezone: ${tz}`);
  }
  let runs: Date[];
  try {
    runs = new Cron(expr, { paused: true, timezone: tz }).nextRuns(2);
  } catch (e) {
    // croner answers with `CronPattern: …`; the model does not know that name.
    throw new Error(`Not a valid cron expression: ${(e as Error).message.replace(/^CronPattern:\s*/, '')}`);
  }
  if (runs.length === 0) throw new Error('Routine schedule never fires (it is in the past or cannot occur)');
  if (runs.length > 1 && runs[1].getTime() - runs[0].getTime() < MIN_ROUTINE_INTERVAL_MS) {
    throw new Error('Routine schedule cannot run more than once a minute');
  }
  return expr;
}

/**
 * Would `scheduleRoutine` register a job for this row? `store.ts` asks before it tells
 * the UI when the next run is, because a row that says "enabled, next run in 4 minutes"
 * while no job exists is the lie this answers.
 */
export function schedulableSchedule(schedule: string, timezone?: string): { ok: true; expr: string } | { ok: false; reason: string } {
  if (isEventScheduleExpr(schedule)) return { ok: false, reason: 'event schedules are registered by triggers.ts' };
  try {
    return { ok: true, expr: validateRoutineSchedule(schedule, timezone) };
  } catch (e: any) {
    return { ok: false, reason: String(e?.message ?? e) };
  }
}
