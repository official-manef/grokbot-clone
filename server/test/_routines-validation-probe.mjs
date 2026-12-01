/**
 * Routine schedule validation in its own process: env.ts (and therefore DB_PATH)
 * resolves once per process, and the scheduler's job registry lives in module state,
 * so "was a job registered" can only be asked of the process that registered it.
 *
 *   node --import tsx test/_routines-validation-probe.mjs validate '{"cases":[...]}'
 *   node --import tsx test/_routines-validation-probe.mjs call '{"setup":[...]}'
 *
 * Prints one `@@PROBE@@`-marked JSON line.
 */
const [kind, rawArgs] = process.argv.slice(2);
const args = rawArgs ? JSON.parse(rawArgs) : {};

const MARK = '@@PROBE@@';
// A probe that schedules a real cron job keeps the event loop alive, so every case
// would sit until the caller's 60s kill. The line is the whole answer: print it, leave.
const out = (value) => process.stdout.write(MARK + JSON.stringify(value) + '\n', () => process.exit(0));

const { db, now } = await import('../src/db.ts');
const routines = await import('../src/routines.ts');
const { toolMap } = await import('../src/agent/tools.ts');
const store = await import('../src/store.ts');

/** Two bots, so a cross-bot case has a real foreign id to guess. */
function seedBots() {
  // The columns triggers.ts adds at boot; without them the event-routine helpers throw.
  for (const col of ['trigger_id TEXT', 'trigger_config TEXT']) {
    try { db.exec(`ALTER TABLE routines ADD COLUMN ${col}`); } catch { /* already there */ }
  }
  db.prepare('INSERT OR IGNORE INTO users(id,email,name,created_at) VALUES (?,?,?,?)').run('u1', 'u@example.com', 'Sam', Date.now());
  for (const id of ['b1', 'b2']) {
    db.prepare('INSERT OR IGNORE INTO bots(id,user_id,name,created_at,updated_at) VALUES (?,?,?,?,?)').run(id, 'u1', id, Date.now(), Date.now());
  }
}

const ctx = (botId) => ({ userId: 'u1', botId, enqueueBotMessage: () => {}, depth: 0 });

const call = async (name, a, botId = 'b1') => {
  const tool = toolMap.get(name);
  if (!tool) throw new Error(`no such tool: ${name}`);
  return tool.impl(a, ctx(botId));
};

/** A cron row, scheduled for real, so "still scheduled" means a job really exists. */
function seedCron(id, botId, schedule) {
  db.prepare('INSERT INTO routines(id,bot_id,name,prompt,schedule,timezone,enabled,created_at) VALUES (?,?,?,?,?,?,1,?)')
    .run(id, botId, `routine ${id}`, 'do the thing', schedule, 'UTC', now());
  routines.scheduleRoutine({ id, botId, name: `routine ${id}`, prompt: 'do the thing', schedule, timezone: 'UTC' });
}

/** An event routine, shaped like a stored Composio trigger. No trigger_id, so no network. */
function seedEvent(id, botId) {
  db.prepare('INSERT INTO routines(id,bot_id,name,prompt,schedule,timezone,enabled,created_at) VALUES (?,?,?,?,?,?,1,?)')
    .run(id, botId, 'Inbox watcher', 'read it', 'event:GMAIL_NEW_GMAIL_MESSAGE', 'UTC', now());
}

async function runSetup(steps = []) {
  for (const s of steps) {
    if (s.op === 'cron') seedCron(s.id, s.botId ?? 'b1', s.schedule);
    else if (s.op === 'event') seedEvent(s.id, s.botId ?? 'b1');
    else if (s.op === 'call') await call(s.name, s.args ?? {}, s.botId ?? 'b1');
    else throw new Error(`unknown setup op: ${s.op}`);
  }
}

const snapshot = (ids = []) => ({
  rows: db.prepare('SELECT id,bot_id,name,schedule,enabled FROM routines ORDER BY id').all(),
  scheduled: ids.map((id) => ({ id, scheduled: routines.isScheduled(id) })),
  // What the UI is told, which is the half the review found lying: a row can be stored
  // `enabled=1` with a schedule the scheduler refuses, and this is what the card would
  // have shown as "next run in N minutes".
  api: ids.map((id) => {
    const row = db.prepare('SELECT * FROM routines WHERE id=?').get(id);
    return row ? { id, ...store.toRoutine(row) } : { id };
  }),
});

try {
  seedBots();
  // Setup runs for every kind, so one child can seed and then ask its question.
  await runSetup(args.setup);
  switch (kind) {
    case 'validate':
      out({
        ok: true,
        results: (args.cases ?? []).map((c) => {
          try {
            return { ...c, result: routines.validateRoutineSchedule(c.schedule, c.timezone) };
          } catch (e) {
            return { ...c, error: String(e?.message ?? e) };
          }
        }),
      });
      break;
    case 'call':
      out({ ok: true, value: await call(args.name, args.args ?? {}, args.botId ?? 'b1') });
      break;
    case 'snapshot':
      out({ ok: true, ...snapshot(args.ids) });
      break;
    default:
      throw new Error(`unknown probe: ${kind}`);
  }
} catch (e) {
  out({ ok: false, error: String(e?.message ?? e) });
}
