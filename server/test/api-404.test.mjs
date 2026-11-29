import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * An unmatched `/api/*` path must answer JSON 404, not the SPA page.
 *
 * The defect was measured three ways: a client's `req()` called `res.json()` on
 * `index.html` and threw a parse error instead of reporting a 404; a deleted route
 * (`/api/auth/google/callback`) still answered `200 text/html`, so "does this route
 * exist?" could not be answered from outside; and `staff-only.test.mjs` had an
 * assertion of the form 404-or-401 that passed while the served build answered a page.
 *
 * The behaviour half lives in `staff-only.test.mjs`, which drives the app with the
 * prefix and a fallback mounted the way production mounts them. This file covers what
 * a probe cannot: `index.ts` is the only place the real order exists, and a probe that
 * mounts its own `/api` keeps passing after someone deletes the line from `index.ts`.
 * Same approach as `box-layout-docs.test.mjs` — read the source, do not restate it.
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const index = fs.readFileSync(path.join(root, 'server/src/index.ts'), 'utf8');

const at = (needle) => {
  const i = index.indexOf(needle);
  assert.ok(i !== -1, `server/src/index.ts no longer contains ${needle}`);
  return i;
};

test('the catch-all for an unknown API path exists and answers JSON 404', () => {
  // `app.all` (not `.get`): an unknown POST or DELETE is a 404 too, not a page.
  assert.match(index, /app\.all\('\/api\/\*', \(c\) => c\.json\(\{ error: 'not found' \}, 404\)\)/);
});

test('it is registered before the SPA fallback, or the page wins', () => {
  const notFound = at("app.all('/api/*'");
  // Either half of the production fallback would swallow an unknown API path: the
  // static handler answers a file, the final `app.get('*')` answers index.html.
  const staticHandler = at("app.use('/*', serveStatic");
  const spa = at("app.get('*', (c) => c.html");
  assert.ok(notFound < staticHandler, 'the 404 must be registered before serveStatic');
  assert.ok(notFound < spa, 'the 404 must be registered before the SPA catch-all');
});

test('the real route table is mounted before the 404, so it cannot shadow a route', () => {
  const notFound = at("app.all('/api/*'");
  for (const mount of ["app.route('/api', api)", "app.route('/api', configApi)", "app.route('/api/rooms', roomsApi)"]) {
    assert.ok(at(mount) < notFound, `${mount} must come before the catch-all`);
  }
});
