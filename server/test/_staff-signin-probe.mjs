/**
 * Drives the sign-in routes in a child process (env.ts resolves once per process,
 * so the allowlist cannot be changed mid-run) and prints what happened plus row
 * counts after each action. No network: every route exercised here answers from
 * configuration and SQLite.
 *
 *   node --import tsx server/test/_staff-signin-probe.mjs '<json actions>'
 *
 * Action: { method?, path, body?, headers?, ownerKey? }. `ownerKey: true` adds the
 * Authorization header derived from SESSION_SECRET (same HMAC isOwnerKey checks).
 */
import crypto from 'node:crypto';

const spec = JSON.parse(process.argv[2] ?? '{}');

const { api } = await import('../src/routes.ts');
const { db } = await import('../src/db.ts');
const { Hono } = await import('hono');

// Mounted exactly as `index.ts` mounts it, with the same SPA fallback behind it.
// Driving `api` bare is not the app the tests are about: `/api` is where the prefix
// lives, and without the fallback an unknown path answers 404 for a reason that does
// not exist in production. That mismatch is how a removed route once passed a test
// while the served build answered `200 text/html` for it.
//
// Not mounted: the CSRF gate `index.ts` puts in front of `/api/*`. Every POST below
// would then need an `Origin`, and that gate has its own file (`origin-check.test.mjs`).
const app = new Hono();
app.route('/api', api);
app.all('/api/*', (c) => c.json({ error: 'not found' }, 404));
app.get('*', (c) => c.html('<!doctype html><html>spa</html>'));

// index.ts does this before serving; `createBot` counts agents with the `kind` and
// `hidden` columns these migrations add, so a probe without them is not the app.
const { initRooms } = await import('../src/agent/rooms.ts');
const { initSubagents } = await import('../src/agent/subagents.ts');
initSubagents();
initRooms();

const counts = () => ({
  users: db.prepare('SELECT COUNT(*) n FROM users').get().n,
  bots: db.prepare('SELECT COUNT(*) n FROM bots').get().n,
  sessions: db.prepare('SELECT COUNT(*) n FROM auth_sessions').get().n,
  attempts: db.prepare('SELECT COUNT(*) n FROM login_attempts').get().n,
});

const ownerKey = () =>
  crypto.createHmac('sha256', process.env.SESSION_SECRET ?? '').update('owner-login').digest('hex');

const results = [];
for (const action of spec.actions ?? []) {
  const headers = { 'content-type': 'application/json', ...(action.headers ?? {}) };
  if (action.ownerKey) headers.authorization = `Bearer ${ownerKey()}`;
  const init = { method: action.method ?? 'GET', headers };
  if (action.body !== undefined) init.body = JSON.stringify(action.body);
  // The action paths are written without the `/api` prefix the app mounts under, so the
  // probe adds it rather than every call site repeating it.
  const mounted = action.path.startsWith('/api/') ? action.path : '/api' + action.path;
  const res = await app.request('http://localhost' + mounted, init);
  let body = null;
  try { body = await res.clone().json(); } catch { /* not JSON */ }
  results.push({
    status: res.status,
    body,
    location: res.headers.get('location') ?? '',
    setCookie: (res.headers.get('set-cookie') ?? '').includes('grokbot_session='),
    counts: counts(),
  });
}

process.stdout.write('@@PROBE@@' + JSON.stringify({ results }) + '\n');
db.close();
