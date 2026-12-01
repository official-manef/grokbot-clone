/**
 * Drives `PATCH /api/routines/:id` with each body and reports what the row looks like
 * afterwards. Mounts `createApp()` so the route, its middleware and the `/api` prefix are
 * the ones production serves.
 *
 *   node --import tsx server/test/_routine-patch-probe.mjs '{"bodies":[{"body":{}}]}'
 */
const spec = JSON.parse(process.argv[2] ?? '{}');

const { createApp } = await import('../src/app.ts');
const { db, now } = await import('../src/db.ts');

const app = createApp({ webDist: '/nonexistent-web-dist' });

db.prepare('INSERT INTO users(id,email,name,created_at) VALUES (?,?,?,?)').run('u1', 'u@example.com', 'Sam', now());
db.prepare('INSERT INTO bots(id,user_id,name,created_at,updated_at) VALUES (?,?,?,?,?)').run('b1', 'u1', 'Doug', now(), now());

const results = [];
const seed = () => {
  db.prepare('DELETE FROM routines').run();
  db.prepare('INSERT INTO routines(id,bot_id,name,prompt,schedule,timezone,enabled,created_at) VALUES (?,?,?,?,?,?,1,?)')
    .run('rt1', 'b1', 'Morning', 'say hi', '0 8 * * *', 'UTC', now());
  db.prepare('DELETE FROM auth_sessions').run();
  db.prepare('INSERT INTO auth_sessions(token,user_id,created_at,expires_at) VALUES (?,?,?,?)')
    .run('probe-session', 'u1', now(), now() + 3_600_000);
};

for (const c of spec.bodies ?? []) {
  seed();
  const init = {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', origin: 'http://localhost:5173', cookie: 'grokbot_session=probe-session' },
    // `undefined` means "no body at all", which is the `{}` shape the route used to accept.
    body: c.body === undefined ? undefined : JSON.stringify(c.body),
  };
  const res = await app.request('http://localhost/api/routines/rt1', init);
  const row = db.prepare('SELECT enabled FROM routines WHERE id=?').get('rt1');
  results.push({ body: c.body, status: res.status, enabledAfter: row ? row.enabled : null });
}

process.stdout.write('@@PROBE@@' + JSON.stringify({ results }) + '\n');
db.close();
process.exit(0);
