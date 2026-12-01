/**
 * A routine schedule is a billing decision, so the gate has to reject sub-minute cron.
 *
 * The bug this guards: `croner` accepts six- and seven-field expressions, so a bot that
 * asked for `* * * * * *` got a routine that woke itself — and billed a model turn —
 * every single second. Three places used to call `new Cron(...)` directly and all of
 * them accepted it. Two more bugs share this file because they are the same story:
 * `update_routine` parsed `event:` rows as cron (so pausing an event routine failed),
 * and `delete_routine` unscheduled a foreign routine before checking who owned it.
 *
 * Each case runs in its own process (test/_routines-validation-probe.mjs): `env.ts`
 * resolves DB_PATH once per process and the scheduler's job registry is module state.
 *
 *   node --test server/test/routines-validation.test.mjs
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { probeFailure } from './_probe-failure.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const probe = path.join(here, '_routines-validation-probe.mjs');

let probeSeq = 0;

/** Run one probe against a throwaway database with no capability environment. */
function run(kind, args) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (/^(LLM_|IMAGE_|TTS_|STT_|REALTIME_|SEARCH_|XAI_|DESKTOP_|HQ_LOCAL|COMPOSIO_|DB_PATH)/.test(k)) delete env[k];
  }
  const db = path.join(os.tmpdir(), `hq-routines-${process.pid}-${++probeSeq}-${Math.random().toString(36).slice(2)}.db`);
  return new Promise((resolve, reject) => {
    // 60s like every other probe file: each child pays a `tsx` compile.
    execFile(process.execPath, ['--import', 'tsx', probe, kind, JSON.stringify(args)], { env: { ...env, DB_PATH: db }, timeout: 60_000 },
      (err, stdout, stderr) => {
        const line = stdout.split('\n').find((l) => l.startsWith('@@PROBE@@'));
        if (!line) return reject(probeFailure(err, stdout, stderr, 60_000));
        resolve(JSON.parse(line.slice('@@PROBE@@'.length)));
      });
  });
}

test('sub-minute, invalid and event schedules are rejected', async () => {
  const cases = [
    { schedule: '* * * * * *' },
    { schedule: '*/10 * * * * *' },
    { schedule: '0,30 * * * * *' },
    { schedule: 'not a cron' },
    { schedule: '0 8 * * 1-5', timezone: 'Mars/Olympus' },
    { schedule: 'event:GMAIL_NEW' },
    { schedule: '   ' },
  ];
  const r = await run('validate', { cases });
  assert.equal(r.ok, true, r.error);
  for (const c of r.results) {
    assert.ok(c.error, `${JSON.stringify(c)} should have been rejected, got ${JSON.stringify(c.result)}`);
    assert.doesNotMatch(c.error, /^Invalid schedule: CronPattern/, 'an unclear parse error is not a useful answer');
  }
  const subMinute = r.results.filter((c) => /more than once a minute/.test(c.error ?? ''));
  assert.equal(subMinute.length, 3, 'all three sub-minute expressions must name the real rule');
});

test('every-minute and slower schedules are accepted', async () => {
  const cases = [
    { schedule: '* * * * *' },
    { schedule: '0 8 * * 1-5' },
    { schedule: '*/5 * * * *' },
    { schedule: '0 0 1 1 *' },
    { schedule: '@hourly' },
    { schedule: '@daily' },
    { schedule: ' 0 8 * * 1-5 ', timezone: 'America/New_York' },
  ];
  const r = await run('validate', { cases });
  assert.equal(r.ok, true, r.error);
  for (const c of r.results) {
    assert.equal(c.error, undefined, `${c.schedule} should be valid, got ${c.error}`);
    assert.equal(c.result, c.schedule.trim(), 'the validator returns the expression it accepted');
  }
});

test('scheduleRoutine registers a job for a valid schedule and none for a sub-minute one', async () => {
  // The stored row cannot be the only evidence: a rejected schedule would still be in
  // the table. `scheduled` comes from the scheduler's own job registry.
  const bad = await run('snapshot', { setup: [{ op: 'cron', id: 'rt_bad', schedule: '* * * * * *' }], ids: ['rt_bad'] });
  assert.equal(bad.ok, true, bad.error);
  assert.deepEqual(bad.scheduled, [{ id: 'rt_bad', scheduled: false }], 'a sub-minute routine must not be registered');
  assert.equal(bad.rows.length, 1, 'the row is untouched, only the job is withheld');

  const good = await run('snapshot', { setup: [{ op: 'cron', id: 'rt_good', schedule: '*/5 * * * *' }], ids: ['rt_good'] });
  assert.equal(good.ok, true, good.error);
  assert.deepEqual(good.scheduled, [{ id: 'rt_good', scheduled: true }], 'a valid routine really is registered');
});

test('create_routine rejects a sub-minute schedule without storing it', async () => {
  const bad = await run('call', { name: 'create_routine', args: { name: 'Every second', prompt: 'go', schedule: '* * * * * *' } });
  assert.equal(bad.ok, true, bad.error);
  assert.match(bad.value.output, /more than once a minute/);

  const afterBad = await run('snapshot', {
    setup: [{ op: 'call', name: 'create_routine', args: { name: 'Every second', prompt: 'go', schedule: '* * * * * *' } }],
    ids: [],
  });
  assert.equal(afterBad.ok, true, afterBad.error);
  assert.equal(afterBad.rows.length, 0, 'a rejected schedule must not leave a row behind');

  const good = await run('call', { name: 'create_routine', args: { name: 'Every five', prompt: 'go', schedule: '*/5 * * * *' } });
  assert.equal(good.ok, true, good.error);
  const created = JSON.parse(good.value.output);
  assert.equal(created.routine.schedule, '*/5 * * * *');

  const stored = await run('snapshot', {
    setup: [{ op: 'call', name: 'create_routine', args: { name: 'Every five', prompt: 'go', schedule: '*/5 * * * *' } }],
    ids: [],
  });
  assert.equal(stored.rows.length, 1, 'the valid routine is stored');
});

test('create_routine refuses event triggers, which belong to create_event_routine', async () => {
  const r = await run('call', { name: 'create_routine', args: { name: 'Mail', prompt: 'go', schedule: 'event:GMAIL_NEW_GMAIL_MESSAGE' } });
  assert.equal(r.ok, true, r.error);
  assert.match(r.value.output, /create_event_routine|event trigger/);
});

test('update_routine can pause and rename an event routine', async () => {
  const r = await run('call', {
    setup: [{ op: 'event', id: 'rt_event' }],
    name: 'update_routine',
    args: { routine_id: 'rt_event', enabled: false, name: 'Inbox, paused' },
  });
  assert.equal(r.ok, true, r.error);
  const out = JSON.parse(r.value.output);
  assert.equal(out.ok, true);
  assert.equal(out.routine.name, 'Inbox, paused');
  assert.equal(out.routine.enabled, false);
  assert.equal(out.routine.schedule, 'event:GMAIL_NEW_GMAIL_MESSAGE', 'the event trigger is left alone');

  const stored = await run('snapshot', {
    setup: [
      { op: 'event', id: 'rt_event' },
      { op: 'call', name: 'update_routine', args: { routine_id: 'rt_event', enabled: false, name: 'Inbox, paused' } },
    ],
    ids: [],
  });
  assert.deepEqual(stored.rows, [{ id: 'rt_event', bot_id: 'b1', name: 'Inbox, paused', schedule: 'event:GMAIL_NEW_GMAIL_MESSAGE', enabled: 0 }]);
});

test('update_routine rejects a sub-minute schedule and keeps the old one', async () => {
  const r = await run('call', {
    setup: [{ op: 'cron', id: 'rt_daily', schedule: '0 8 * * 1-5' }],
    name: 'update_routine',
    args: { routine_id: 'rt_daily', schedule: '* * * * * *' },
  });
  assert.equal(r.ok, true, r.error);
  assert.match(r.value.output, /more than once a minute/);

  const stored = await run('snapshot', {
    setup: [
      { op: 'cron', id: 'rt_daily', schedule: '0 8 * * 1-5' },
      { op: 'call', name: 'update_routine', args: { routine_id: 'rt_daily', schedule: '* * * * * *' } },
    ],
    ids: ['rt_daily'],
  });
  assert.equal(stored.rows[0].schedule, '0 8 * * 1-5', 'the rejected schedule must not be written');
  assert.deepEqual(stored.scheduled, [{ id: 'rt_daily', scheduled: true }], 'the job it already had stays registered');
});

test('update_routine does not turn an event routine into a cron one, or the reverse', async () => {
  const toCron = await run('call', {
    setup: [{ op: 'event', id: 'rt_event' }],
    name: 'update_routine',
    args: { routine_id: 'rt_event', schedule: '0 8 * * *' },
  });
  assert.equal(toCron.ok, true, toCron.error);
  assert.match(toCron.value.output, /Invalid schedule/);

  const toEvent = await run('call', {
    setup: [{ op: 'cron', id: 'rt_cron', schedule: '0 8 * * *' }],
    name: 'update_routine',
    args: { routine_id: 'rt_cron', schedule: 'event:GMAIL_NEW_GMAIL_MESSAGE' },
  });
  assert.equal(toEvent.ok, true, toEvent.error);
  assert.match(toEvent.value.output, /Invalid schedule/);
});

test("delete_routine refuses another bot's routine and leaves it running", async () => {
  const del = await run('call', {
    setup: [{ op: 'cron', id: 'rt_mine', schedule: '*/5 * * * *', botId: 'b2' }],
    name: 'delete_routine',
    args: { routine_id: 'rt_mine' },
    botId: 'b1',
  });
  assert.equal(del.ok, true, del.error);
  assert.equal(del.value.output, 'No such routine.');

  // The teardown used to run before the ownership check, so a guessed id cost bot B
  // nothing and cost bot A its job.
  const after = await run('snapshot', {
    setup: [
      { op: 'cron', id: 'rt_mine', schedule: '*/5 * * * *', botId: 'b2' },
      { op: 'call', name: 'delete_routine', args: { routine_id: 'rt_mine' }, botId: 'b1' },
    ],
    ids: ['rt_mine'],
  });
  assert.equal(after.ok, true, after.error);
  assert.deepEqual(after.rows.map((r) => r.id), ['rt_mine'], "bot A's routine must still exist");
  assert.deepEqual(after.scheduled, [{ id: 'rt_mine', scheduled: true }], "bot A's job must still be registered");
});

test('delete_routine still deletes the bot’s own routine', async () => {
  const r = await run('snapshot', {
    setup: [
      { op: 'cron', id: 'rt_mine', schedule: '*/5 * * * *', botId: 'b1' },
      { op: 'call', name: 'delete_routine', args: { routine_id: 'rt_mine' }, botId: 'b1' },
    ],
    ids: ['rt_mine'],
  });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.rows, [], 'the row is gone');
  assert.deepEqual(r.scheduled, [{ id: 'rt_mine', scheduled: false }], 'and its job with it');
});

// ---------- the audit's HIGH: a card that advertises a job nobody registered ----------

test('a stored sub-minute schedule reports no next run, and says why', async () => {
  // `seedCron` writes the row and calls `scheduleRoutine` for real, so this is the state a
  // database from before the floor existed is in: `enabled=1`, no job. `toRoutine` used to
  // compute `nextRunAt` straight from `new Cron(...)`, which answers for the pattern the
  // scheduler had just refused — so the card read "enabled, next run at …" forever.
  const r = await run('snapshot', { setup: [{ op: 'cron', id: 'r1', schedule: '* * * * * *' }], ids: ['r1'] });
  assert.equal(r.scheduled[0].scheduled, false, 'the scheduler must refuse it: ' + JSON.stringify(r));
  assert.equal(r.api[0].enabled, true, 'the row is still enabled, which is the lie: ' + JSON.stringify(r.api[0]));
  assert.equal(r.api[0].nextRunAt, null, JSON.stringify(r.api[0]));
  assert.match(String(r.api[0].unschedulable), /once a minute/, JSON.stringify(r.api[0]));
});

test('a healthy schedule still reports a next run and no complaint', async () => {
  // The control: the fix must not blank every card.
  const r = await run('snapshot', { setup: [{ op: 'cron', id: 'r2', schedule: '0 8 * * *' }], ids: ['r2'] });
  assert.equal(r.scheduled[0].scheduled, true, JSON.stringify(r));
  assert.equal(typeof r.api[0].nextRunAt, 'number', JSON.stringify(r.api[0]));
  assert.equal(r.api[0].unschedulable, undefined, JSON.stringify(r.api[0]));
});

test('a six-field daily schedule is accepted, not called sub-minute', async () => {
  // `0 0 8 * * *` is 08:00 with an explicit seconds field: measured gap 86400s. The old
  // `fields > 5` pre-check refused it with "cannot run more than once a minute".
  const r = await run('validate', { cases: [{ schedule: '0 0 8 * * *' }] });
  assert.equal(r.results[0].result, '0 0 8 * * *', JSON.stringify(r.results[0]));
  assert.equal(r.results[0].error, undefined, JSON.stringify(r.results[0]));
});

test('and a six-field per-second schedule is still refused', async () => {
  // Pairs with the case above, so dropping the field-count check cannot have opened the
  // hole it was there to close.
  const r = await run('validate', { cases: [{ schedule: '*/30 * * * * *' }] });
  assert.match(String(r.results[0].error), /once a minute/, JSON.stringify(r.results[0]));
});

// ---------- the audit's MEDIUM: event:A -> event:B was half applied ----------

test('changing one event trigger to another is refused, not half applied', async () => {
  // The row's `schedule` changed while `trigger_id` still pointed at the old Composio
  // trigger: it kept firing on A and the card described B.
  const r = await run('call', {
    setup: [{ op: 'event', id: 'e1' }],
    name: 'update_routine',
    args: { routine_id: 'e1', schedule: 'event:SLACK_NEW_MESSAGE' },
  });
  assert.match(String(r.value.output), /delete it and create/, JSON.stringify(r.value));
  const after = await run('snapshot', { setup: [{ op: 'event', id: 'e1' }], ids: ['e1'] });
  assert.equal(after.rows[0].schedule, 'event:GMAIL_NEW_GMAIL_MESSAGE', 'the stored schedule must not move: ' + JSON.stringify(after.rows[0]));
});

test('renaming or pausing an event routine is still allowed', async () => {
  // The refusal above must be about the trigger swap only, not about event rows generally.
  const r = await run('call', {
    setup: [{ op: 'event', id: 'e2' }],
    name: 'update_routine',
    args: { routine_id: 'e2', name: 'Inbox, renamed', enabled: false },
  });
  assert.equal(JSON.parse(String(r.value.output)).ok, true, JSON.stringify(r.value));
});
