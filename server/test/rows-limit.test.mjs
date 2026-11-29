/**
 * `?limit=` on the conversation-rows route, which reaches SQLite as a bind parameter.
 *
 * Measured before this test existed, against the app `index.ts` serves:
 *
 *   /api/bots/b1/rows?limit=abc     -> 500 `datatype mismatch`
 *   /api/bots/b1/rows?limit=-1      -> every row, while the route documents a 500 cap
 *
 * The first is a 500 for a query-string typo; the second defeats the cap, because
 * SQLite reads a negative `LIMIT` as "no limit". Both come from handing a raw
 * `Number(query)` to the store, so both are fixed at the same place and asserted here
 * through `createApp()` — the same composition production mounts, not a hand-built one.
 *
 *   node --test server/test/rows-limit.test.mjs
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import os from 'node:os';
import path from 'node:path';
import { mkdtempSync } from 'node:fs';

// env.ts resolves once, so the database path has to be set before any import of it.
process.env.DB_PATH = path.join(mkdtempSync(path.join(os.tmpdir(), 'hq-limit-')), 'test.db');
process.env.SESSION_SECRET = 'test-secret-not-a-real-one';
process.env.DESKTOP_MODE = 'disabled';

const { db } = await import('../src/db.ts');
const { createApp } = await import('../src/app.ts');

const ROWS = 620; // above the 500 cap, so an unbounded read is visible
const app = createApp({ webDist: '/nonexistent-web-dist' });

db.prepare('INSERT INTO users(id,email,name,created_at) VALUES (?,?,?,?)').run('u1', 'u@example.com', 'Sam', Date.now());
db.prepare('INSERT INTO bots(id,user_id,name,created_at,updated_at) VALUES (?,?,?,?,?)').run('b1', 'u1', 'Doug', Date.now(), Date.now());
db.prepare('INSERT INTO auth_sessions(token,user_id,created_at,expires_at) VALUES (?,?,?,?)')
  .run('tok1', 'u1', Date.now(), Date.now() + 86_400_000);
const ins = db.prepare('INSERT INTO rows(bot_id,generation,seq,updated_seq,kind,body,created_at) VALUES (?,?,?,?,?,?,?)');
db.transaction(() => {
  for (let i = 1; i <= ROWS; i++) {
    ins.run('b1', 1, i, i, 'message', JSON.stringify({ type: 'message', role: 'user', text: `m${i}` }), Date.now());
  }
})();

const get = async (query) => {
  const res = await app.request(`http://localhost/api/bots/b1/rows${query}`, {
    headers: { cookie: 'grokbot_session=tok1' },
  });
  const body = await res.clone().json().catch(() => null);
  return { status: res.status, rows: body?.rows?.length };
};

test('a non-numeric limit answers rows, not a 500 from SQLite', async () => {
  const r = await get('?limit=abc');
  assert.equal(r.status, 200, 'a typo in a query string is not a server error');
  assert.equal(r.rows, 200, 'it falls back to the documented default instead of binding NaN');
});

test('a negative limit cannot read past the cap', async () => {
  // SQLite reads a negative LIMIT as unlimited, so this used to return all 620 rows.
  const r = await get('?limit=-1');
  assert.equal(r.status, 200);
  assert.equal(r.rows, 200, 'an unreadable limit falls back to the default, not to "everything"');
});

test('the cap still holds above it, and an honest limit is honoured', async () => {
  assert.deepEqual(await get('?limit=99999'), { status: 200, rows: 500 });
  assert.deepEqual(await get('?limit=2'), { status: 200, rows: 2 });
  assert.deepEqual(await get(''), { status: 200, rows: 200 });
});

test('a non-numeric beforeSeq is ignored rather than emptying the conversation', async () => {
  // `seq < NaN` matches nothing, so this used to answer 200 with zero rows: an empty
  // conversation that looks like data loss.
  const r = await get('?beforeSeq=abc');
  assert.equal(r.status, 200);
  assert.equal(r.rows, 200, 'an unreadable cursor means "no cursor", not "no history"');
});

test('the same bound governs /api/apps, where a typo used to empty the list', async () => {
  // `[].slice(0, NaN)` is `[]`, so `?limit=abc` answered an empty app catalog — the same
  // `Number(query)` in a second route. The helper is shared, so it is asserted directly.
  const { boundedLimit } = await import('../src/routes.ts');
  assert.equal(boundedLimit('abc', 120, 500), 120);
  assert.equal(boundedLimit('1e999', 120, 500), 120, 'Infinity is not a page size');
  assert.equal(boundedLimit('-1', 120, 500), 120, 'nor is a negative one');
  assert.equal(boundedLimit(undefined, 120, 500), 120);
  assert.equal(boundedLimit('7', 120, 500), 7);
  assert.equal(boundedLimit('99999', 120, 500), 500, 'the ceiling still applies');
});
