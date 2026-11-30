import { Cron } from 'croner';
import { db, now } from './db.js';
import { appendRow } from './store.js';
import type { Routine } from './types.js';
import { isEventSchedule, setEventRoutineEnabled } from './triggers.js';

const jobs = new Map<string, Cron>();
let enqueueFn: ((botId: string, t: any) => void) | null = null;

/** The only `@` shorthands croner accepts; none of them carries a seconds field. */
const CRON_NICKNAMES = new Set(['@hourly', '@daily', '@weekly', '@monthly', '@yearly', '@annually', '@midnight']);

/**
 * The one gate for routine schedules. croner accepts 6- and 7-field expressions, so a
 * bot asking for `* * * * * *` would wake itself every second and bill for every turn.
 * Callers that store a schedule must go through this, not `new Cron` directly.
 *
 * Returns the trimmed expression; throws a sentence meant for the model.
 */
export function validateRoutineSchedule(schedule: string, timezone?: string): string {
  if (typeof schedule !== 'string' || !schedule.trim()) throw new Error('Routine schedule is required');
  const expr = schedule.trim();
  if (isEventSchedule(expr)) throw new Error('Routine schedule must be a cron expression, not an event trigger');
  const tz = timezone || 'UTC';
  if (!CRON_NICKNAMES.has(expr.toLowerCase())) {
    // Field count first: `*/30 * * * * *` is legal croner but already more than a minute.
    if (expr.split(/\s+/).length > 5) throw new Error('Routine schedule cannot run more than once a minute');
  }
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
  if (runs.length > 1 && runs[1].getTime() - runs[0].getTime() < 60_000) {
    throw new Error('Routine schedule cannot run more than once a minute');
  }
  return expr;
}

/** Whether a cron job for this routine is currently registered. */
export const isScheduled = (id: string) => jobs.has(id);

export function initRoutines(enqueue: (botId: string, t: any) => void) {
  enqueueFn = enqueue;
  const all = db.prepare("SELECT * FROM routines WHERE enabled=1 AND schedule NOT LIKE 'event:%'").all() as any[];
  for (const r of all) scheduleRoutine({ id: r.id, botId: r.bot_id, name: r.name, prompt: r.prompt, schedule: r.schedule, timezone: r.timezone } as Routine);
  console.log(`[routines] scheduled ${jobs.size}`);
}

export function scheduleRoutine(r: Pick<Routine, 'id' | 'botId' | 'name' | 'prompt' | 'schedule' | 'timezone'>) {
  if (isEventSchedule(r.schedule)) { void setEventRoutineEnabled(r.id, true); return; }
  unscheduleRoutine(r.id);
  try {
    const expr = validateRoutineSchedule(r.schedule, r.timezone);
    const job = new Cron(expr, { timezone: r.timezone || 'UTC', protect: true }, () => runRoutine(r.id));
    jobs.set(r.id, job);
  } catch (e) {
    // Never register the job: a rejected schedule is a billing and load hazard, and the
    // row is already stored, so silence here would look like a routine that never fires.
    console.warn('[routines] bad schedule', r.id, r.schedule, (e as Error).message);
  }
}

export function unscheduleRoutine(id: string) {
  const row = db.prepare('SELECT schedule FROM routines WHERE id=?').get(id) as any;
  if (row && isEventSchedule(row.schedule)) void setEventRoutineEnabled(id, false);
  jobs.get(id)?.stop();
  jobs.delete(id);
}

export function runRoutine(id: string) {
  const r = db.prepare('SELECT * FROM routines WHERE id=?').get(id) as any;
  if (!r || !enqueueFn) return;
  db.prepare('UPDATE routines SET last_run_at=? WHERE id=?').run(now(), id);
  appendRow(r.bot_id, 'event', { type: 'event', event: 'routine-run', text: `Running routine: ${r.name}`, ref: id });
  enqueueFn(r.bot_id, { type: 'routine', routineId: id, name: r.name, prompt: r.prompt });
}
