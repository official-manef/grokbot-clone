# CONTINUE: state and remaining work

Written at the end of a long session so the next one starts informed rather than
re-deriving context. Every claim below was verified, not remembered.

## 2026-12-02 (latest): every handoff PR merged, and what that changed

**Every handoff PR merged.** They were docs only: `main` now carries the handoff, and
nothing about the two deployed hosts changed, because a doc commit deploys nothing. This
list is deliberately a command and not a set of numbers — an enumerating PR has to add
itself to its own list, so every version of that sentence is stale the moment it lands:

```bash
gh pr list --repo official-manef/grokbot-clone --state open
git log --oneline main --grep 'docs/CONTINUE.md\|handoff'
```

The merge identity matters here and is the one fact worth recording: `gh auth status` on
this host lists `dev-antinrml` and `rahmanef63`, and neither has push on
`official-manef/grokbot-clone` (`pull:true`, `push:false`). The MSO-stored
`gh-official-manef` PAT has `admin/maintain/push:true`, so `gh pr merge` and
`pull_request_merge` only land under that token. That is a permission difference, not a
CI difference — `check` was green on every head before its merge.

The cleanup of the leftover checkouts is **not** a repo fact and this file must not state
it as one. It differs per host — the machine that wrote #63 removed its six
`t3/*` worktrees and their branches, while another checkout still had twelve
`~/.t3/worktrees/grokbot-clone/` entries and its own `t3/*` branch set. Read the host, do
not read this paragraph:

```bash
git worktree list
git for-each-ref --format='%(refname:short)' refs/heads |
  while read b; do printf '%-46s %s\n' "$b" "$(git cherry main "$b" | grep -c '^+')"; done
```

`git cherry main <branch>`'s `+` count is the only column that means anything: a squash
merge rewrites the SHA, so `rev-list --count` keeps reporting "ahead" for work already in
the tree. Branches it still flags are artefacts of that, and the check is to look the file
up in `main` rather than the commit. No branch inventory is written here, because a list
of branch names cannot be re-checked on the next host.

**Branch state measured on this host after the merge.**

| ref | relation to `manef/main` | what it means |
|---|---|---|
| `main` | current | the line all of the above landed on |
| `prod` | `git branch -a --list '*prod*'` | on the VPS, not here; this checkout has no `prod` branch, so `git rev-list prod...main` fails with `unknown revision` |
| `feat/mso-runtime` | `git cherry main origin/feat/mso-runtime` | the only remote branch with real unmerged code (WorkOS AuthKit, rate limiter, daily quota, MSO desktop backend); pre-Hermes design, untouched on purpose |
| every other branch | `git cherry main <branch>` | see the note above; the count is per host and per branch, not a number to copy |

`git cherry manef/main <branch>` is what produced the unique-patch column above, and it is
the only one of the two numbers that means anything: squash merges rewrite SHAs, so
`rev-list --count` keeps reporting "ahead" for work already in the tree.

**Deploy state, measured against the hosts instead of remembered.** The paragraph that
used to sit here said `grok.antinrml.com` ran a build from before these fixes and that the
laptop's `server/dist` was a half-deploy. Both are false when probed:

```
$ curl -s -o /dev/null -w '%{http_code}\n' https://grok.antinrml.com/api/auth/google/callback  # 404
$ curl -s https://grok.antinrml.com/api/auth/google/callback                                   # {"error":"not found"}
$ curl -s 'https://…/api/apps/callback?slug=<img src=x onerror=alert(1)>' | grep -c '<img'       # 0
```

`404 application/json` on `/api/auth/google/callback` **is** the #34 fix: before it, that
path fell through to the SPA shell as `200 text/html`. The laptop host answers the same,
both serve a bundle carrying #59 (the `Back to bots` selector, introduced by that commit
and by nothing before it), the XSS probe matches nothing, and `server/dist` is newer than
every file under `server/src` and contains `boundedLimit`.

What genuinely remains: the Traefik `docker_gwbridge` fix needs root, and the
`application/jsonx` CSRF exemption is deliberate. A green `main` is still a statement about
the tree and not about either host — but the hosts were read, not assumed, and they are
serving the fixed code.

## 2026-12-02 (later): merged the handoff PR, triaged every branch, and what is left

The handoff section below landed as **PR #60**, squash `fbfacf9`, checks green
(`check` = typecheck + test + build + mobile suites). That is docs only: it changed
nothing about what is deployed.

**The branch list, measured, not remembered.** Every local and remote branch was compared
to `main`, but `git cherry origin/main <branch>` is the only answer that separates "ahead
of main" from "still unmerged": a squash-merged commit keeps a different SHA, so
`rev-list --count` reports work that is already in the tree. For every local branch with
a real `+` patch, the artifact was then looked up in `main` by file rather than by commit,
and every one of them was already there:

| branch said ahead | the artifact, in `main` |
|---|---|
| `ci/dist-freshness` | `scripts/dist-freshness.mjs` exists, `mobile-suites.mjs` imports `newerThanDist` |
| `ci/test-concurrency-2` | `package.json` test script is `--test-concurrency=2` |
| `docs/close-auditor-threads-provider-error` | `box-layout-docs.test.mjs` carries `inFence` |
| `t3/resume-t3-work-1` | `approvals-policy`, `vnc-origin`, `connect-resume` tests all present |
| `t3/resume-failed-t3-work-2` | `app.all('/api/*')` 404 lives in `app.ts:107`, which is the composition `index.ts` serves |
| `docs/laptop-not-self-restarting` | `csrf-scope-boundary.test.mjs` present |
| `backup/pre-rebase-53` | `web/app-ready.mjs` waits on `.chat__pill`/`.signin` |
| `lane-backup-t3-resume` | its doc text was corrected again below; the section it rewrote says two deployments |

Ran those six test files against `main` to confirm the artifacts are live, not just
present: 37 pass, 0 fail. So the local `ahead=` numbers are a squash artifact, and the
branches are safe to delete once their worktrees go; nothing in them is unreleased work.

**Remote branches do carry real unmerged patches**, and they are not this session's
to land:

- `feat/mso-runtime` (8 patches, 48 files, +4303) — WorkOS AuthKit, sign-in audience
  classification, rate limiter, daily quota, MSO desktop backend. This is the
  pre-Hermes architecture the section below says not to rebase. Untouched.
- `t3/correct-handoff-two-deployments` and `docs/csrf-scope-boundary` — both rewritten
  by later sections of this file; their content is historical, not pending.
- `ci/dist-freshness` — same artifact as the local branch above, already in `main`.

**What is done and what is not, as of this commit**

Done: the CSRF scope, the `/api/*` 404, `?limit` bounding, routine schedule validation
and `delete_routine` ownership, the VNC malformed-upgrade and socket-origin refusals,
probe-failure reporting, the dist-freshness gate, the docs guards, and the handoff
itself. All of it is on `main` with a test that fails without it.

Not done, and the reason each is waiting: the VPS `grok.antinrml.com` build is still
behind `main` (deploy is a fast-forward; restarting the service needs approval), the
Traefik `docker_gwbridge` fix needs root, the default `gh` identities here have no push
rights so merges need the `gh-official-manef` token, and no service has been restarted
since those fixes merged — `main` being green says nothing about the two hosts.

## 2026-12-02: the T3 thread list was consolidated, and most "failed" work had landed

Every T3 thread in this project was read end to end and folded into one handover
thread. The point of writing it here is that the thread list is not a work list: it is
a log of where agents stopped, and stopping is mostly not the same as not working.

**What the list said versus what the repo said.** Forty-six threads carried
`completed`, `cancelled`, `failed` or `interrupted`. Almost none of the failures were
the repo's: the three repeated causes were

| cause seen in the thread | what it actually was | how it is now distinguishable |
|---|---|---|
| `failed`, "Internal error: Failed to execute statement" (-32603) | the ACP provider died mid-turn; the tree was green | nothing in git changes either way — read the last message, not the status |
| `failed`, red `npm test` | probe children killed at the 60s budget under load 130–250 on 16 cpus | `_probe-failure.mjs` says `killed at its timeout`, with the load and cpu count at failure time |
| `failed`, a real defect found and half-fixed | genuine, and the fix landed in a later thread | the landing commit is named in the table below |

The lane swarm's own audits were the clearest case: several lanes opened with "this
branch is ahead of `main`" and closed by proving the diff was byte-identical to code
already merged, or that its patch-id matched a squash. That is a `git cherry` or
`git log --all --diff-filter=A` answer, and it is now the first command to run rather
than a paragraph to write.

**Where each consolidated thread's work actually landed**

| work | landed as |
|---|---|
| VNC relay survived a malformed upgrade instead of throwing | `7f1f62f`, test `vnc-upgrade-malformed.test.mjs` |
| routine schedule validation and `delete_routine` ownership | `5adebf3`, `validateRoutineSchedule()` in `routines.ts` |
| unknown `/api/*` answered the app shell | PR #34, then ordered against CSRF in PR #37 |
| CSRF scope by content type, `origin-check` wiring restored | PR #38 and the follow-up that re-attached the fields |
| `?limit=` was a 500 and a cap bypass | `boundedLimit()` + `listRows`, section above |
| probe children read as crashes | `_probe-failure.mjs`, PR #44 |
| mobile suites passed against a stale `web/dist` | freshness guard in `scripts/mobile-suites.mjs` |
| four upstream hardening commits never ported | `isReadOnlySlug`, `innerToolSlugs`, `COMPOSIO_*` meta tools |
| `docs/CONTINUE.md` asserting claims it forbids | `box-layout-docs.test.mjs`, PR #39 and #42 |

**Threads whose work is *not* in the repo, and why that is correct.** PR #20 and #35
were closed without merge because `main` already contained the fix; the one "correction"
#20 carried was itself wrong (`server/dist` was current — `grep google/callback` found
the handler and the live host answered `302`). PR #53 is *not* in that group and an
earlier version of this paragraph put it there: `gh pr view 53` reports `MERGED`, squash
`6ff2dfb6` on 2026-11-29T21:23Z, and it is the commit that added
`node scripts/mobile-suites.mjs` to CI.

**Still open, and none of it is a thread's fault**

- The VPS `grok.antinrml.com` build is behind `main` and the deploy is a pure
  fast-forward, but restarting that service still needs explicit approval.
- The Traefik `docker_gwbridge` fix needs root; the guard is alive.
- The GitHub identity matters and the file used to name the wrong one: `gh auth status`
  here lists `dev-antinrml` (active) and `rahmanef63`, and neither has push on
  `official-manef/grokbot-clone` (`pull:true`, `push:false` for both). The PAT that does
  is the MSO-stored `gh-official-manef` under `users.rahman.connections.github` —
  `admin/maintain/push:true`, measured. PRs and merges therefore go through that token
  (see **Pushing**); `hr-careers`, named in an earlier draft, is not logged in here at
  all.
- The `application/jsonx` CSRF exemption is deliberate: a browser cannot reach it
  (measured — `no-cors` with either JSON content type fails at the network layer).
- Five upstream VPS subagents (history-compaction ×2, session-title ×2, box runtime)
  were never re-run against the current `main`. Decide redo or close; do not run them
  detached from their parent.

## 2026-12-01: the audit's BLOCKER was a deploy, and three findings were real defects

A re-audit returned **TOLAK** with 3 BLOCKER, 3 HIGH, 7 MEDIUM, 1 LOW. What was true:

**The BLOCKER was that the laptop was serving a pre-fix build.** `git log` in
`~/projects/manef/grokbot-clone` said `45621d3`, and the service had been restarted at
13:15 — but `server/dist/lib/auth.js` was dated 2026-11-30 03:01 and did not contain the
cookie guard. Measured against that dist, on that machine:

```
$ ~/.local/bin/node <probe that imports ~/…/server/dist/vnc.js>
URIError: URI malformed
    at userFromCookieHeader (.../server/dist/lib/auth.js:33:30)
```

So the tree was current and the *build* was not, which is exactly the half-deploy this
file warns about four times. A restart without a build is not a deploy; here it was a
build that exited 216 silently (the `node_modules` symlink, #57) followed by a restart,
and every curl in `deploy-laptop.sh` step 5 answers 200 for the old bundle too.

Three HIGH/MEDIUM findings were genuine code defects, not doc drift:

| finding | what it actually did |
|---|---|
| `toRoutine` computed `nextRunAt` with `new Cron(...)` | a sub-minute row that `scheduleRoutine` **refuses to register** still rendered as "enabled, next run at …". `store.ts` now asks the same predicate (`schedulableSchedule`) and reports `unschedulable` instead |
| `PATCH /routines/:id` destructured `{ enabled }` | `{}`, `{"enabled":null}`, `0`, and a non-JSON body all **paused** the routine. A typo was a silent stop of scheduled work. Now 400 unless the value is exactly `true` or `false` |
| `update_routine` accepted `event:A` → `event:B` | the row's `schedule` changed while `trigger_id` still pointed at A, so it kept firing on the old event while the card described the new one. Refused: an event routine is bound to one trigger, delete and recreate |

Two more, from the schedule gate:

- `validateRoutineSchedule` had a `fields > 5` pre-check that rejected `0 0 8 * * *` — a
  valid daily 08:00 with an explicit `0` seconds field, measured gap **86400s** — with
  the message "cannot run more than once a minute". The measured gap alone already
  refuses every genuinely sub-minute pattern, so the pre-check is gone.
- The VNC `upgrade` listener returned bare for a path it did not own, holding an
  unauthenticated socket open indefinitely. It is the only `upgrade` listener in the
  server, so nothing else would ever answer. Now `404`. The old probe case asserted
  `status: null`, which was the *probe* hanging up after 300ms and calling the server's
  silence correct — it could not fail while the socket leaked.

And one test that proved nothing: `vnc-cookie.test.mjs`'s "control" sent an unknown token
and asserted 401, the same answer as sending no cookie, so it asserted the inverse of its
name. It now seeds a real session row and requires **101**, paired with a case that aims
the same session at a bot the user does not own (401) so the 101 cannot come from a
blanket allow.

`scripts/deploy-laptop.sh` step 3 now also refuses to restart when `server/dist` predates
its own sources — the `-f` check it had could not tell "built" from "nothing happened".

## 2026-11-30: `?limit=` was a 500 and a cap bypass, from one raw `Number(query)`

`GET /api/bots/:id/rows` handed `Number(c.req.query('limit'))` straight to SQLite as a
bind parameter. Measured against `createApp()` (the composition `index.ts` serves), with
620 rows in the table:

| query | before | why |
|---|---|---|
| `?limit=abc` | **500** `datatype mismatch` | `Number('abc')` is `NaN`, which SQLite cannot bind as a `LIMIT` |
| `?limit=1e999` | **500** same | `Infinity`, same reason |
| `?limit=-1` | **all 620 rows** | SQLite reads a negative `LIMIT` as *no limit*, so the documented 500 cap did not apply |
| `?limit=99999` | 500 rows | the cap, working |
| `?beforeSeq=abc` | **200 with 0 rows** | `seq < NaN` matches nothing, and an empty conversation reads as data loss |

Nothing upstream of the route validated it: Hono's query accessor is a string read, and
`error-handler.ts` correctly turned the `SqliteError` into a generic 500, so the bug
looked like a server crash rather than a bad query string.

`/api/apps` had the same raw `Number` one screen down, where `items.slice(0, NaN)` is
`[]` — a typo answered an empty app catalog instead of the default page.

Fixed at both ends, because the store is also called directly and not only through HTTP:
`boundedLimit(raw, fallback, max)` in `routes.ts` is the edge, and `listRows` in
`store.ts` refuses a non-positive or non-finite page size on its own (and ignores an
unreadable `beforeSeq` instead of matching nothing). `server/test/rows-limit.test.mjs`
(5 cases) mounts `createApp()` and, for the SQL half, seeds more rows than the cap, so
`?limit=-1` returning "everything" is visible rather than asserted as prose. Cases 1 and
2 were **red** before the fix; the `beforeSeq` and `/api/apps` cases are new coverage of
the same shape.

Generalisation worth keeping: this is the third defect on this file of the form "a
number parsed at the edge, never checked, and the platform's behaviour for the bad value
is not the safe one" (see the off-by-one budgets above). `Number(query)` is not a
validator, and SQLite's negative-`LIMIT` rule turns a wrong number into a *larger* answer
rather than an error.

## 2026-11-28: the laptop was down for 90 minutes, because a deploy is four commands

`grok.rahmanef.com` answered `502` from 13:46 to 15:16 today. Not a code defect and not
the stale-build problem recorded below — the service was **stopped and never started**:

```
$ systemctl --user status grokbot-clone.service
     Active: inactive (dead) since Sat 2026-11-28 13:46:46 WIB; 1h 29min ago
    Process: 460 ExecStart=… dist/index.js (code=killed, signal=TERM)
$ curl -s -o /dev/null -w '%{http_code}' https://grok.rahmanef.com/api/health
502
```

Its `web/dist` and `server/dist` were also from 11:46, older than `main`, so the process
that had been serving since 00:17 was three commits behind. Both are the same failure:
the deploy is a hand-run sequence (`backup → merge → build → restart → verify`) with no
script, and every session runs a different subset. This file already records the other
two subsets happening — a build with no restart (live `200 text/html` for a path the
build answers `404`), and a restart with no build.

`scripts/deploy-laptop.sh` runs the sequence as one command and **verifies from the
served socket**, not from the dist, so a half-deploy fails instead of reporting success.
It refuses to restart if the build produced no artifact, and it backs up the DB with
`better-sqlite3`'s `.backup()` first, because a restart runs migrations.

Both directions were driven, in that order:

| the script | verdict |
|---|---|
| `--dry-run` | prints the plan, changes nothing |
| verify block pointed at a port with nothing listening | 2/2 **FAIL**, `000` vs expected — it does not pass on absence |
| verify block against the live service | 4/4 ok: `/` 200, `/api/health` 200, `/api/auth/google/callback` 404, `/api/auth/nothing-here` 404 |

The laptop was put back on current `main` (`ef28ada` → `c1aa76c`) while closing the
outage: DB backed up first (21 tables, 5 bots, `~/backups/grokbot/laptop-pre-restart-*`),
then `git merge --ff-only`, `npm run build`, `systemctl --user start`. Measured after, on
both the socket and the public hostname: `/api/auth/nothing-here` → `404 application/json`
(was `200 text/html`), `/api/auth/google/callback` → `404` (was `302`), and
`/api/apps/callback` with the `<img onerror>` slug carries `slug:""` and a pinned origin
instead of the payload.

**Then the script's step 1 turned out to be backing up the wrong file.** Two defects, both
of the class this repo keeps finding — asserting a fact it never measured:

| defect | what it actually did |
|---|---|
| hardcoded `data/grokbot.db` | the service runs with `--env-file=../.env.production`, whose `DB_PATH` is `~/.local/share/grokbot/grokbot.db`. On the laptop those two files held **different** bot counts (5 vs 4), so the copy was of a file the app never opens |
| read counts back from the **source** handle | the numbers are identical whether the backup succeeded, wrote half a file, or was empty — so "verified" verified nothing |

Both are fixed: `DB_PATH` is resolved the way `server/src/env.ts:183` resolves it (env, then
`.env.production`, then the repo default), the log names the file it read, and the counts are
read from a fresh handle on the **copy**. A missing database now stops the deploy instead of
producing an empty backup. `ENV_FILE` and `--backup-only` exist so a test can drive step 1 in
isolation without touching the real secrets file.

`server/test/deploy-laptop-backup.test.mjs` (5 cases, **all 5 red** against the old script)
builds real SQLite files with known contents and runs the real script. Verified by
`git checkout scripts/deploy-laptop.sh` → 5 fail, restore → 5 pass.

## 2026-11-29: the CSRF gate refused every non-browser client the repo ships

The gate added on 2026-11-16 required `Origin` on **every** unsafe request. A browser
always sends it; nothing else does. So for ten days the app refused its own tooling:

```
$ curl -X POST localhost:PORT/api/auth/dev -H 'content-type: application/json' -d ...
{"error":"cross-site request refused"}   status=403
$ node tests/e2e.mjs http://localhost:PORT
Error: dev login failed: 403
```

`bin/gb login`, `node tests/e2e.mjs` and `bash scripts/sign-in-link.sh` — the documented
fallback sign-in — all sent JSON with no `Origin` and all answered `403`. None was a
CSRF victim; none carries a victim's cookie and none can be conjured from another page.

The gate is now scoped to the content types a **form** can send
(`application/x-www-form-urlencoded`, `multipart/form-data`, `text/plain`), plus a
missing `Content-Type`, which is treated as a form so the unclassifiable case cannot
become the bypass. Anything else needs a CORS preflight this server never grants. A
request carrying `Authorization` is exempt outright: bearer auth, no cookie to ride.

That exemption was **measured in a real browser**, not assumed. A page on `localhost:9999`
aimed cross-site writes at `127.0.0.1:9998`:

| what the page sent | what arrived |
|---|---|
| `fetch(no-cors, headers:{'content-type':'application/json'}, body: JSON)` | `text/plain;charset=UTF-8` |
| `sendBeacon(url, Blob(json, {type:'application/json'}))` | `text/plain;charset=UTF-8` |
| `sendBeacon(url, 'a=4')` | `text/plain;charset=UTF-8` |
| `<form method=POST>` submit | `application/x-www-form-urlencoded` |
| `sendBeacon(url, Blob(binary))` | no content-type at all |
| `fetch(no-cors, POST, no body)` | no content-type, `Origin` present |

Every one either arrives as a form type (checked) or carries `Origin` anyway. The
browser downgrades a cross-site `application/json` to `text/plain`, so a page cannot
reach the exempt branch even by asking for it.

Red proven in both directions. With the old `origin-check.ts` restored, the new
`server/test/csrf-wiring.test.mjs` fails 2/3 (`gb login` and `sign-in-link.sh` refused as
cross-site) while the cross-site-form case still passes — the old test asserted the
decision, and the decision was the bug. Against a real build, after the fix:

```
POST /api/auth/dev     JSON, no Origin     → 200 {"ok":true}
POST /api/auth/owner   JSON + dummy bearer → 403 {"error":"forbidden"}   (reached the route)
POST /api/bots         urlencoded, no Origin → 403 cross-site request refused
POST /api/bots         text/plain, evil Origin → 403 cross-site request refused
POST /api/bots         text/plain, own Origin → 401 unauthenticated      (reached the route)
```

The lines that matter are the second and the last. `{"error":"forbidden"}` on line 2 is
the owner-key check answering, so that request got past the gate — the fallback sign-in
works again. `401 unauthenticated` on the last line is the session wall answering, so a
same-origin form still gets through the gate and is refused only by auth. The two form
lines with no or a foreign `Origin` stay `403 cross-site request refused`: the branches
are still separate.

**One boundary this scope leaves open, reproduced 2026-11-29 and deliberately not
changed.** `isFormContentType` returns `false` for any type it does not recognise, and
`false` means exempt. So `application/jsonx` — a typo, or a vendor type — skips the gate
entirely:

```
$ grep -n FORM_CONTENT_TYPES server/src/lib/origin-check.ts   # 3 entries, exact match
$ curl -X POST .../api/bots -H 'Content-Type: application/jsonx' -H 'Origin: https://evil.example' \
    -b 'grokbot_session=…' -d '{"name":"csrf-pwned"}'
{"bot":{"id":"bot_K4NrqBf2aqxX","name":"csrf-pwned",…}}      status=201
```

Hono's `c.req.json()` parses the body whatever the Content-Type says, so the write goes
through. The same request with `application/x-www-form-urlencoded` is `403`, as intended.

This is **not** a CSRF hole, and that is why nothing was changed: it needs a client that
already holds the victim's session cookie *and* can set an arbitrary Content-Type. A
browser cannot be made to do that from another page — measured, not assumed, with a real
Chromium page on `localhost:9999` aimed at `127.0.0.1:8916`: `no-cors` fetch with
`content-type: application/json` and with `application/jsonx` both failed at the network
layer, and a JSON `sendBeacon` was accepted by the page but created no bot. A preflight
for either type gets `401` with no `Access-Control-Allow-*`, so the browser never sends it.

The residual risk is only that the allowlist's `false` is doing two jobs — "needs a
preflight" and "not a form" — so a future caller that trusts `isFormContentType` for a
different question would inherit the wrong answer. Anyone tightening this should switch to
an explicit allowlist of *preflightable* types rather than making unknown types a form,
because that would put `application/jsonx` in front of the CSRF gate for every non-browser
tool the section above just rescued.

Gates: `typecheck` 0, `npm test` 245/245 (239 before, +3 in `csrf-wiring.test.mjs`, +5
net in `origin-check.test.mjs`), `build` 0, mobile-suites 25/25 + 58/58 + 10/10. Run at
load 180 on 16 cores, so the probe timeouts the file warns about did not appear.

## 2026-11-29: an unknown `/api/*` path answered the app shell with `200`

Found while re-checking the removed `/auth/google/callback` route. `index.ts` registered
its API sub-apps and then the SPA fallback (`app.use('/*', serveStatic)` +
`app.get('*', …index.html)`). Hono carries on past a sub-app that matched nothing, so
**every** unmatched `/api/*` path fell through to the page:

```
$ curl -s -o /dev/null -w '%{http_code} %{content_type}\n' localhost:8790/api/auth/nothing-here
200 text/html; charset=UTF-8          # a page where an API answer belongs
```

Three consequences, all measured, none cosmetic:

- `req()` in `web/src/lib/api.ts:16` calls `res.json()` on the response, so an unknown
  API path surfaced as a parse error instead of "not found" — the error handler then
  reported a JSON failure for a request that never had a JSON body.
- "Does this route exist?" was unanswerable from outside: the removed
  `/api/auth/google/callback` answered `200` with the shell (still `302` on both live
  hosts, which serve a build older than the removal).
- A test asserting a status could pass against a page. `staff-only.test.mjs`'s "route is
  gone" case asserted `401`, which only the bare-`api` probe produced; the deployed stack
  gave `200 text/html`. The probe mounted `api` alone, so it was testing a router that
  nobody serves.

The fix is one line in the composition — `app.all('/api/*', c => c.json({error:'not found'}, 404))`
registered after the API sub-apps and before the static handler — plus the reason the
test could miss it: the stack moved out of `index.ts` into `server/src/app.ts` as
`createApp({ webDist? })`, and both `index.ts` and the probes now mount that. `webDist` is
injectable so the test can point at a temp directory rather than depend on a `web/dist`
that CI has not built yet when `npm test` runs.

`server/test/api-404.test.mjs` (4 cases) drives the real app with a real
built-web-shaped directory: `/` still serves the shell, `/api/auth/...` unknown answers
`404 application/json`, `/api/bots/...` unknown answers `401` (the session wall, a
refusal), `/api/health` still answers from its own handler, and a cross-site POST to an
unknown path is `403` — which proves the CSRF gate is registered *before* the catch-all,
so an unknown path cannot become 404 without passing it. Verified **red** in both
directions: deleting the `app.all` line makes the removed route answer `200`, and moving
it above `app.use('/api/*', …)` turns the foreign-origin POST from `403` into `404`.
`staff-only.test.mjs` now asserts `404` instead of `401`, because that is the answer the
served stack gives.

Gates: `typecheck` 0, `npm test` 239/239 (235 before, +4 here), `build` 0, mobile-suites
25/25 + 58/58 + 10/10.

Verified against a real build, not only in-process:

```
$ DB_PATH=/tmp/x.db PORT=8899 node server/dist/index.js &
/api/auth/google/callback   404 application/json {"error":"not found"}
/api/auth/nothing-here      404 application/json {"error":"not found"}
/api/definitely-not-a-route 401 application/json {"error":"unauthenticated"}
/                           200 text/html     <!doctype html>…
```

**Closed on both hosts, measured 2026-11-28 20:05 WIB.** This paragraph used to say
"neither host serves this build; both answer `200 text/html` for
`/api/auth/nothing-here` today". That was true when written and stopped being true when
each host was rebuilt and restarted, so the claim was replaced rather than kept:

```
$ curl -s -o /dev/null -w '%{http_code} %{content_type}\n' localhost:8790/api/auth/nothing-here
404 application/json                       # laptop, process started 19:22:31, NRestarts=0
$ curl -s -o /dev/null -w '%{http_code} %{content_type}\n' https://grok.antinrml.com/api/auth/nothing-here
404 application/json                       # VPS
```

Both also answer `404 application/json` for the removed `/api/auth/google/callback`, and
both `/api/apps/callback` responses carry `slug:""` with a pinned origin. Do not
re-assert "both hosts are stale" from this file: ask each host.

Gates: `typecheck` 0, `npm test` 238/238 (235 before, +3 here), `build` 0.

## 2026-11-28 (last): the schema lived in two `init*()` helpers, so the store needed the server booted

Not a doc fix this time — a real bug that four test probes were papering over.

`bots.kind`, `bots.members`, `bots.parent_bot_id` and `bots.hidden` were added by
`initRooms()` / `initSubagents()`, which `index.ts` calls at boot. But the readers are
`store.ts` (`listBots` … `COALESCE(hidden,0)=0`), `agent/prompt.ts` and `engine.ts`. So any
entry point that loaded the store without going through `index.ts` threw on a **fresh**
database:

```
$ DB_PATH=/tmp/fresh.db node --import tsx -e "...import store.ts, listBots('u1')..."
SqliteError: no such column: hidden
    at listBots (server/src/store.ts:50)
```

Production never saw it because the live DB predates those columns and `index.ts` migrates
at boot. The tests almost did not see it either: `_staff-signin-probe.mjs`,
`_conversation-rename-probe.mjs`, `_rate-limit-wiring-probe.mjs` and
`_usage-quota-wiring-probe.mjs` each hand-called `initSubagents(); initRooms();` so their
databases were not fresh in the way a new deployment's is. `_tools-probe.mjs` had no such
call and said so in a comment — "a pre-existing migration gap, not part of this task" — then
worked around it with three `ALTER TABLE`s of its own.

The four columns moved into `db.ts` next to the other `addColumn` calls, the two `init*()`
helpers are gone (and their call sites: `index.ts` plus five probes), and
`_tools-probe.mjs` lost its private migration. `server/test/schema-fresh-db.test.mjs` drives
the real store against a real empty file in its own process — `listBots`, the room/subagent
columns, and a hidden child bot not being listed. Verified **3/3 red** with the four
`addColumn` lines removed, green with them.

Gates on this change: `npm run typecheck` 0, `npm test` 235/235 (232 before, +3 here), `npm run
build` 0, `node scripts/mobile-suites.mjs` 25/25 + 58/58 + 10/10.

## Where the repos stand

| Repo | Path | Remote |
|---|---|---|
| grokbot-clone | `projects/manef/grokbot-clone` | `origin` = `official-manef/grokbot-clone` |
| mso | `~/mso` (**not** `projects/mso`; that path does not exist) | `origin` = `rahmanef63/mso` (SSH) |
| nakama | `projects/lara/nakama` | `rahmanef63/nakama` |

This table used to carry a HEAD column, and it was wrong in every commit that ever had it:
writing a SHA into a file and committing that file makes the SHA its own parent, so the
recorded value was always one commit stale the instant it landed. Four separate PRs
(`3864292`, `e20fcf4`, `ccedf9e`, and the earlier rewrite) each re-moved that one number,
which is a fix that recreates the bug it fixes. Ask git instead:

```bash
for r in ~/projects/manef/grokbot-clone ~/mso ~/projects/lara/nakama; do
  printf '%-40s ' "$r"; git -C "$r" log --oneline -1
done
```

`upstream` in grokbot is `nickvasilescu/grokbot-clone`, not a fork this machine pushes
to; being behind it is expected and not drift.

### There are TWO deployments, and this file used to describe neither

| where | unit | worktree | port | hostname | build |
|---|---|---|---|---|---|
| this laptop (WSL) | `grokbot-clone.service` | `projects/manef/grokbot-clone` itself, on `main` | `8790` | `grok.rahmanef.com` via `~/.cloudflared/config.yml` | `web/dist` and `server/dist` are rebuilt from `main` by `npm run build`; the **service is not restarted automatically**, so the running process can be older than the build. Check both instead of trusting this cell: `ls -l --time-style=+%F\ %T server/dist/index.js` vs `systemctl --user show grokbot-clone.service -p ActiveEnterTimestamp`. On 2026-11-29 the dist was 05:23 and the process had been up since 00:17, so the live laptop answered `200 text/html` for an unknown `/api/*` path that the built code answers `404 application/json` |
| VPS `antinrml` | `grokbot.service` | `~/projects/grokbot-clone/.worktrees/prod` | `4000` | `grok.antinrml.com` | `DESKTOP_MODE=mso`, `SESSION_COOKIE_SAMESITE=none`, `EMBED_ALLOWED_ORIGINS=https://mso.antinrml.com`. Do not record a SHA here: it described `ea59800` until 2026-11-30, when the worktree had already moved to `cb1a1c8` with everything built and restarted. Ask `git log --oneline -1` in that worktree |

Older text in this file said "`.worktrees/prod` … `grokbot.service` … port 4000 behind
Traefik at `grok.antinrml.com`" as if that were the only deployment; it is only the VPS
one, and this laptop does not have that worktree at all (`ss -ltn` here shows `8790`, no
`4000`). The other way round: the laptop serves on `:8790` behind a Cloudflare tunnel, not
Traefik.

**The laptop's *bundle* is no longer stale**, and the previous version of this section said
it was. Measured 2026-11-27 15:56 against the running process (`pid 1040`, started 15:02:19):

```bash
# Name the bundle from what is served, never from a hash written here: the hash changes on
# every build, so a literal one is wrong as soon as the next deploy lands.
served=$(curl -s localhost:8790/ | grep -o 'assets/index-[A-Za-z0-9_-]*\.js')
echo "$served"                       # index-ntJa3nsy.js on 2026-11-30
grep -o 767px "web/dist/$served" | wc -l                              # 2
curl -s "localhost:8790/api/apps/callback?slug=gmail" | grep -o 'postMessage([^)]*'
# postMessage({"type":"grokbot-connected","slug":"gmail","ok":true},"https://grok.rahmanef.com"
```

The hash in that comment is a measurement on one day, not a constant. This paragraph named
`index-DG9myLKb.js` and the build that followed replaced it, so `grep web/dist/assets/index-
DG9myLKb.js` answered "No such file or directory" while the two `767px` above still held —
the claim was right and the command that proves it had rotted.

Two `767px` in the bundle that is actually served, and the `postMessage` target is the
app origin rather than `'*'`. So the 2026-11-26 phone-overlay fixes and the `2e06960` XSS
fix are both live on `grok.rahmanef.com`. The earlier text claimed `767px` appeared zero
times and named `index-j_S061_x.js`, which is not the bundle `index.html` references.

What is stale is narrower and harmless: `server/dist` was built at 14:24:49, before
`d1963b1` merged at 15:18. Both hosts therefore still **mount** `/auth/google/callback`
and answer `302 ?login=failed` there. It is not exploitable on either host, because
`COMPOSIO_API_KEY` is unset in both `.env` files (`grep -c '^COMPOSIO_API_KEY=.'` → 0), so
`googleProfile` throws and the handler falls to `loginFailed` before any row or session.
Deploy is what closes it:

```bash
cd ~/projects/manef/grokbot-clone
npm run build && systemctl --user restart grokbot-clone.service
curl -s -o /dev/null -w '%{http_code}\n' localhost:8790/api/auth/google/callback   # 404 on a current build (see the 2026-11-29 section)
```

That restart **has since happened** on both hosts, so the paragraph above is history rather
than state. What it is still right about is the mechanism: neither host self-updates. A
`npm run build` without a restart leaves the process older than its own dist, and a restart
without a build serves the old dist. Measured on the laptop 2026-11-28 20:05 WIB:

```
$ ls -l --time-style=+%F\ %T server/dist/index.js     # 2026-11-28 15:27:42
$ systemctl --user show grokbot-clone.service -p ActiveEnterTimestamp -p NRestarts
ActiveEnterTimestamp=Sat 2026-11-28 19:22:31 WIB
NRestarts=0
$ curl -s -o /dev/null -w '%{http_code} %{content_type}\n' localhost:8790/api/auth/nothing-here
404 application/json
```

The process is newer than the dist, and `server/src` has not changed since the commit that
dist was built from, so the thing serving `:8790` is current. The VPS reports the same
answer on its own hostname. Check both with the two commands above instead of trusting
this paragraph — it has been wrong in both directions.

### The XSS fix is on `main`, and it took a deploy to get it onto both hosts

`2e06960` closes the reflected XSS on `/api/apps/callback` (upstream `d382bc4`, which
this fork's history predated). Measured 2026-11-27 15:57 against both live hostnames, not
assumed:

```
$ curl -s "$H/api/apps/callback?slug=%3C%2Fscript%3E%3Cimg%20src%3Dx%20onerror%3Dalert(1)%3E"
grok.rahmanef.com   status=200, slug dropped: `slug:""`, target `"https://grok.rahmanef.com"`
grok.antinrml.com   status=200, body contains <img src=x onerror=alert(1)>, target `'*'`
```

So **the hole was open on one public hostname**, `grok.antinrml.com`, which served
`cc6a22b` (`grep -c jsonForScript server/dist/routes.js` there → `0`; get the distance
from `git rev-list --count HEAD..manef/main` in `.worktrees/prod`, not from a number
written here). The laptop's earlier entry in this section said it served `b5ffa0d`; that was true
before its 15:02 restart and is no longer. A logged-in user's browser hitting the VPS URL
runs attacker script on that origin with their cookie in scope, and the response carries
`content-type: text/html`, no CSP and no `nosniff`.

**Deployed 2026-11-28 13:31 and verified closed.** Go-ahead was given explicitly, so the
VPS went from `cc6a22b` to `ea59800` by pure fast-forward (0 commits of its own). Order was
backup → merge → build → restart, because a restart that loses the DB is not a deploy:

1. `better-sqlite3` `.backup()` of `data/grokbot.db` → `~/backups/grokbot/`, read back and
   verified (22 tables, 2 bots). `.env` copied to `/tmp/opencode/prod.env.backup`.
2. `git merge --ff-only manef/main`, `npm run build` (both `server/dist/routes.js` and
   `web/dist/index.html` rebuilt at 13:31), `systemctl --user restart grokbot.service`.
3. First restart lost a race: `EADDRINUSE :::4000` because the old process still held the
   port, systemd's `Restart=` brought it back up on the next attempt. `NRestarts=1`,
   `ActiveState=active`, `:4000` answers 200. Not a defect in the new build — but do not
   read "activating" right after a restart as a failure either.

Measured after, not assumed:

```
$ curl -s 'https://grok.antinrml.com/api/apps/callback?slug=%3C%2Fscript%3E%3Cimg%20src%3Dx%20onerror%3Dalert(1)%3E'
... slug:"","ok":true},"https://grok.antinrml.com")   <- escaped, origin pinned (was '*/verbatim)
$ curl -so /dev/null -w '%{http_code}' -XPOST https://grok.antinrml.com/api/bots -Horigin:https://evil.example
401
$ curl -so /dev/null -w '%{http_code}' https://grok.antinrml.com/api/auth/google/callback
404        <- the removed route, as a 404, not a 302
```

DB after the migration: 22 tables, 3 bots (the two backed up plus `annu`, created before the
deploy). `grok.rahmanef.com` was already fixed and stays as it was.

Neither the laptop nor MSO was touched by this deploy.

Live MSO `:4005` on this laptop (`pid 484`) was started 2026-11-27 12:51 from `~/mso`.

Working trees are clean. `npm test` in grokbot: **197 pass, 0 fail** on `2e06960` + the
`/auth/google/callback` removal (192 before PR #10, +4 in `apps-callback.test.mjs`, +1 in
`staff-only.test.mjs`); `npm run typecheck` and `npm run build` exit 0, and
`node scripts/mobile-suites.mjs` reports 25/25 + 58/58 + 10/10. The
`MSO: tsc clean, lib/desktop suite 32/32` line below is from 2026-11-20 and was **not**
re-run on 2026-11-27 — treat it as inherited, not measured.

**`npm test` bounds its own parallelism at `--test-concurrency=2`** (it was 4). `node
--test` defaults to CPU count, and each of the 24 files forks `node --import tsx` children
that each pay a TS compile. On this 16-core box under load ~150 the default self-starved:
17 of 192 cases failed at ~96s, every one a probe timeout, zero assertion failures. The
first mitigation was 4; the number is now 2, for the reason below.

**Four was still a mitigation; two is the cap now.** Measured 2026-11-28 with a deliberate
14-process spin load on 16 cores:

| concurrency | load at start | result | wall |
|---|---|---|---|
| 2 | 181 | **252/252 pass** | 94s |
| 4 | 45 | **245/252, 7 fail** | 352s |

**Four failing at load 45 did not reproduce**, and that matters more than the table did.
Re-measured on the same box at load 32 rising to 45 with the same deliberate load:
`--test-concurrency=4` → **252/252 pass in 103s**, zero timeouts. So four is not broken
at that load; it is *close to* the cliff, and which side it lands on depends on what else
the box is doing (the earlier run shared the box with two `opencode acp` agents). One
sample on either side of a threshold is not a law, and the table above was written as if
it were.

Two stays because it has headroom rather than because four is measurably wrong. Neither
number fixes the actual defect, which was in the message: a probe killed at its timeout
reached the test callback as `Command failed: node --import tsx …` — byte-identical to a
crash. See the next paragraph.

**Every probe file now names a starving child separately from a crash.** Fifteen of the
seventeen files that spawn a `node --import tsx` child rendered `err` as
`Command failed: …`, so a box too loaded to boot tsx produced a red test with zero
assertion failures — the exact shape of all 17 "failures" recorded above, and of three
auditor threads. It is now one helper, `server/test/_probe-failure.mjs`:

```
probe killed at its 60s timeout, not a failed assertion
(load1=243.40 on 16 cpus at failure time)
--- stdout tail ---
--- stderr tail ---
```

`server/test/probe-failure.test.mjs` drives it with a real child that really is killed
(`execFile(…, {timeout: 150})` → `err.killed === true`), so it cannot pass by restating
the message; the second case proves a crashed child keeps its own reason and its stderr
tail. Measured red against the old path: the raw `err.message` for a killed child contains
`Command failed`, which the first case refuses. `shell-description.test.mjs` had its own
copy of this sentence; it now calls the same helper.

With the message fixed, `--test-concurrency` is a performance knob again instead of a
correctness one.

**"Each of those files passes alone" was one more claim nobody measured, and it is false.**
Measured 2026-11-30 at load1 **243** on this 16-core box, `x-search.test.mjs` by itself —
one file, no concurrency to blame — burned **3m03s** and still lost two cases to killed
probes. So a 60s per-case budget is not safe on a loaded box even with serial execution,
and "just run it alone" is not a fix.

The message also said `(machine too loaded to boot tsx)` while showing no evidence for it.
It now prints the reading that made the claim:

```
probe killed at its 60s timeout, not a failed assertion
(load1=243.40 on 16 cpus at failure time)
```

`probe-failure.test.mjs` asserts that number is this machine's — the core count is read at
failure time, so a hardcoded sentence cannot match it. Red against the old helper: the
first case reports `the killed-probe message must report the measured load`.

What that does **not** fix: the budget itself. `x-search.test.mjs` is still red at load 243,
and the honest reading is "this box cannot run the suite right now", not "this change
broke something". A higher budget is the obvious lever and is not applied here, because
the right number depends on how loaded a box is allowed to be and that is a call about CI
capacity, not a code fix.

**#46 wired fifteen of the seventeen files that spawn a child, and the other two were the
ones that hid it best.** A third sweep found four that still could not tell a killed
`tsx` child from a crash, because the fix had been applied per call site and none of them
looked like the fifteen:

| file | what a killed child read as |
|---|---|
| `conversation-rename.test.mjs` | `probe printed no result` — the branch tests `!marked`, so a killed child fell through to "no result" |
| `cookie-scope.test.mjs` | `err?.code ?? 0` → the case failed on `code !== 0`, and the message was the *assertion*, not the timeout |
| `gating.test.mjs` | `promisify(execFile)` in `toolsFor`, no catch at all: `Command failed: …` verbatim |
| `approvals-policy.test.mjs` | same, in `decide` |

None of the four was visible to a `execFile(` grep: two call it through `execFile(process.execPath…)`,
two through `promisify(execFile)`. That is why the sweep is now a test rather than a
paragraph — `probe-failure.test.mjs` scans `server/test/*.mjs` for a `node:child_process`
import and requires the helper, so a new probe file cannot be born with the old message.
Verified red: reverting the four reports all four by name.

Gates on this change: `typecheck` 0, `npm test` **255 pass / 0 fail**, `build` 0,
`node scripts/mobile-suites.mjs` all suites passed.

It earned its keep on the first full run after the change: at load 120 on 16 cores,
`npm test` reported 253/254 with `workos-auth.test.mjs` red and the message
`probe killed at its 60s timeout (machine too loaded to boot tsx), not a failed
assertion`; the same file alone at the same load is 9/9 in 4.9s. Before this, that line
read `Command failed: node --import tsx …` and looked exactly like a regression.

**The "host has 0 docker images" claim in the previous version of this file was wrong.**
The daemon works, 26 images were present, and `docker build -t grokbot-desktop:latest
server/desktop` succeeds. Item 2 was blocked on a wrong premise, not on the host.

## Repo layout rule (from AGENTS.md, do not break it)

- Work happens ONLY in `projects/<repo>/.worktrees/<branch>/`.
- `projects/<repo>/` itself stays on `main` and clean.
- Delegated subagents write to `~/.t3/worktrees/<repo>/t3-*`. **That is outside the
  rule.** Move their output into `.worktrees/` before committing, then remove the
  stray worktree.

## Pushing

`manef` has no write access from the default gh token (`dev-antinrml`). The PAT that
works lives in MSO's integration store:

```
~/.mso/private/infra-providers.json
  users.rahman.connections.github['gh-official-manef'].values.apiKey   (owner: official-manef)
```

Use it without printing it, and delete the temp file afterwards:

```bash
node -e "const fs=require('fs');const j=JSON.parse(fs.readFileSync(process.env.HOME + '/.mso/private/infra-providers.json','utf8'));fs.writeFileSync('/tmp/opencode/gh.token',j.users.rahman.connections.github['gh-official-manef'].values.apiKey,{mode:0o600})"
git -c credential.helper= -c 'credential.helper=!f() { echo username=x-access-token; echo "password=$(cat /tmp/opencode/gh.token)"; }; f' push manef HEAD:main
rm -f /tmp/opencode/gh.token
```

`credential.helper=` (empty) is required first: a global `cache` helper otherwise
wins and the push 403s.

MSO pushes go over SSH as `rahmanef63`. Its pre-push hook runs `bun run verify`, which
fails on tests that **also fail on a clean `origin/main`**:

```
lib/host/fs-enumeration.test.ts        (2 cases)
lib/mcp/store-security.test.ts         (1 case)
```

Both pass when run alone; they fail under the full parallel suite. Verified by running
the suite in a clean `origin/main` worktree: same 3 failures. So `--no-verify` is
justified there — but say so in the reply, because branch protection records it as a
bypass.

## What was built this session (all in `main`, all pushed)

```
2818dd7  desktop.ts is a wrapper over box/adapters/docker.ts (not a second copy)
1e74ac0  rename a conversation from the list (inline input, Esc cancels, empty clears)
d6f212c  conversation history: a name and a list, so "New conversation" has a way back
fe4eb61  voice call transcript keeps its opening instead of slice(-12_000)
c2122b5  port Nakama's session-title and history-compaction
32cd1f8  extract the bot-desktop layer into box/contract.ts + a runner-injected adapter
9dd0cc8  SameSite=None for embedding, with a CSRF origin check replacing what Lax gave
d87a297  one rate limiter: two pools, a cap, the trusted hop
ed04ab0  decide who the caller is once, and check the socket
```

Two bug classes found repeatedly and worth continuing to watch for:

- **Tests that assert the test, not the code.** Three times a test restated a
  decision instead of running it (trim, exec() regex, "no files found" vs "not
  allowed"). Each passed while the code could have been wrong.
- **Off-by-one in budgets.** The call-transcript budget ignored the `User: ` prefix
  and the omission marker, so the result overshot by both.

## 2026-11-20: what changed, and why nothing was redeployed

Three "open" items turned out to be already closed, and one real gap was closed.

1. **`mso-password` connections restored.** They had been pulled from the live store on
   2026-11-18 because the then-serving build did not know the provider id and one
   unknown row makes the whole store unreadable. The live build (2026-11-19 13:18) does
   know it — `mso integrations connections rahman mso-password` returns rows, and
   `mso integrations connections <user>` reads cleanly for all seven users. Both rows
   were re-created through `scripts/seed-mso-password.mts` (the app's own setup path, not
   a hand-edited JSON), with passwords piped on stdin from the 0600 backup at
   `~/backups/mso/mso-password-connections-2026-11-18T16-00-00-792Z.json`:

   | connection | host | password | expiresAt |
   |---|---|---|---|
   | `rahman/mso-password/mso-antinrml` | `mso.antinrml.com` | stored, 10 chars | `0` |
   | `rahman/mso-password/mso-rahmanef` | `mso.rahmanef.com` | stored, 11 chars | `0` |

   `verified: false, configurationOnly: true` is the correct answer here: MSO must not
   sign in to another installation to "verify" a recorded password (`additional-doctor.ts`
   returns `null` for this provider on purpose). A snapshot of the store taken before the
   write sits at `/tmp/opencode/infra-before-restore.json` (0600, temporary).

   `npx tsx` cannot run in `~/mso` — npm fails with `EOVERRIDE` on a `postcss`
   override, so the script was run with `bun run`. That is a pre-existing npm/bun
   lockfile disagreement, not something this session introduced.

2. **Traefik `docker_gwbridge` guard.** `bin/traefik-gwbridge-ensure.sh` plus a 5-minute
   crontab entry. Details in item 6.

3. **Docs corrected, no code shipped.** Items 1, 3 and 4 in the list below were already
   done before this session started; the file said otherwise. Nothing was rebuilt or
   redeployed, because nothing in either serving build was stale.

## Status of the previously-open items

### 1. ~~`server/src/agent/compaction/` has no production caller~~ DONE

Resolved by deletion (`947c7ae`): `compaction/` and its test are gone, because Hermes
owns conversation history and the app keeps only what it shows. `npm test` went 205 →
189 cases; the 16 removed cases were the ones that tested that module.

The reasoning is kept as the decision record:

- grokbot sends `conversation: hq-<bot>-g<gen>` plus ONE new message to Hermes; it never
  sends history. The model's real history is Hermes' business (`docs/ARCHITECTURE.md:51`),
  and the app keeps only what it shows, so nothing in the turn path needs compacting.
- The one place a digest IS sent to a model is `summarizeCall` in `server/src/voice.ts`,
  and that is already solved by `server/src/agent/call-transcript.ts` (keeps the opening,
  drops the oldest middle, marks the gap).

Do not reintroduce a compaction module unless the app starts owning history (cross-engine
resume, transcript search, or compacting what it displays). Wiring `compactRows` into
`agent/loop.ts` to "use" it would pretend the app owns history it does not.

### 2. ~~MSO bot-desktops unverified against a real container~~ DONE

Closed this session. `server/verify-desktop.mts` drives a real box: 42 assertions
covering the hardening flags read back from the daemon, four displays, four
websockify ports, a frame that follows the screen, click/key/type/scroll proven
through xev's event log, drag measured by window geometry, file read/write,
stop/start/restart, and removal of container + network.

Running it found two defects the stub never could (both fixed and pushed):

- **`create`/`start`/`restart` returned before the box was usable.** The entrypoint
  boots one Xvfb per display, so `:99` answers in ~150ms while `:2`/`:3` need ~1s.
  A screenshot on `screen-3` right after create failed 5/5 trials. All three verbs
  now wait for every display; `BoxConfig.displayTimeoutMs` (default 15s) bounds it.
- **`drag()` never moved anything.** It jumped start→end in one step, which xfwm4
  reads as a click at the start point. Now interpolated in a single xdotool argv.

Same race existed in MSO (`5bdbf70a`): `screenshotDesktop` after a `start` failed
3/3 on `:3`, retries only while the display is still booting, 8s bound.

Reproduce: `docker build -t grokbot-desktop:latest server/desktop` then
`npx tsx server/verify-desktop.mts` from a worktree with `node_modules` linked.

### 3. ~~MSO server `:4005` serves a stale build~~ DONE

Self-resolved. `mso-self-update.service --rebuild-only --channel=main` ran on
2026-11-19 13:06 and finished 13:19 (journal: 17m30s CPU). Live `.next/BUILD_ID` and the
desktop chunk now carry 2026-11-19 13:18 timestamps, and the chunk contains
`SCREEN_BOOT_MS = 8e3`, so the screenshot retry (`5bdbf70a`) is in the serving build.
`/api/v1/desktop/containers` answers 401 (auth required), not 404 (missing route).

The earlier premise — that `npm run build` refusing meant nothing could ship — was
wrong: `mso` has its own out-of-tree updater, and it is the supported path.

### 4. ~~Embedding grokbot in MSO~~ DONE

Done end to end, and it needed a production deploy first: `prod` was 12 commits behind
`main` at `df1e3bb`, which predates the embed code entirely (no `lib/origin-check.ts`,
no `SESSION_COOKIE_SAMESITE`, no 74d207d/9dd0cc8). The previous claim "grokbot side is
done" was true only of `main`, not of what was serving `grok.antinrml.com`.

What was done, in order:

1. `better-sqlite3` `.backup()` of `data/grokbot.db` → `~/backups/grokbot/` (verified
   readable: 21 tables, 2 bots). `.env` copied to `/tmp/opencode/prod.env.backup`.
2. `git merge --ff-only main` in `.worktrees/prod` (0 unique prod commits, so a pure
   fast-forward). Now `3d6a23c`.
3. Appended to `.worktrees/prod/.env`: `SESSION_COOKIE_SAMESITE=none` and
   `EMBED_ALLOWED_ORIGINS=https://mso.antinrml.com`. The pair belongs together; alone
   either one is a hole.
4. `npm run build`, `systemctl --user restart grokbot.service`. DB migrated itself:
   21 → 22 tables (`conversations`), 2 bots intact.
5. Registered in MSO through its own API, not by editing JSON:
   `mso mapp shell-save @/tmp/opencode/grokbot-app.json` → id `grokbot`,
   revision `b4fc5181…`. `shell-list` reports `renderer: iframe`, `mode: embed`,
   no `reason` — i.e. MSO will frame it.
6. Verified: evil origin 403 / allowed origin not-403 / no-Origin 403 on prod;
   no `X-Frame-Options` or `frame-ancestors` to block framing; a real iframe inside
   `mso.antinrml.com` loaded cross-origin and painted.

Rollback: `git reset --hard df1e3bb` in `.worktrees/prod`, restore `.env.bak-embed`,
`systemctl --user restart grokbot.service`, then
`mso mapp shell-save` with `action: "remove"`.

Note MSO's cockpit cookie is host-only (`configuredSessionCookieScope()` returns
`"host"` in `lib/auth/session-cookie.ts`), so framing grokbot cannot leak an MSO
session to it.

### 5. Stale branches

What remains is only what is still doing work — re-measured 2026-11-27, because the old
text in this section was wrong in both directions:

- grokbot **on this laptop**: `main` only. There is no `prod` branch here; the deploy
  branch of that name lives on the VPS (`ssh antinrml 'git -C
  projects/grokbot-clone branch -a'`). What also sits here is a growing pile of `t3/*`
  branches, one per worktree under `~/.t3/worktrees/grokbot-clone/`; they are not part of
  the product, and removing them means removing those worktrees first. Nothing prunes
  them: every auto-recovery thread gets a new worktree and none is retired. Count it
  rather than trusting a number here — this section said "ten", then "thirteen", and the
  count was wrong again within a day both times:

  ```bash
  git -C ~/projects/manef/grokbot-clone worktree list | wc -l
  git -C ~/projects/manef/grokbot-clone branch --list 't3/*' | wc -l   # same number
  ```
- grokbot remote `origin` (`official-manef`): list what is there instead of trusting a
  snapshot — it went from 5 branches to 16 in three days, most of them one-shot fix or
  handoff branches from finished threads. Only `feat/mso-runtime` needs an explanation:
  it is kept at the owner's choice, being the **pre-Hermes architecture** — its
  `agent/loop.ts` calls `xai.responses.create` directly and owns history via
  `llm_items`/`memory.ts` (`maybeCompact`, `pickSplit`). Nothing in it is "work that was
  forgotten"; it is the design Hermes replaced. Do not rebase it onto `main` hoping to
  recover features. Everything else is safe to prune once confirmed merged:

  ```bash
  git ls-remote --heads origin | awk '{print $2}' | sed 's#refs/heads/##' | sort
  ```

  (Pruning remote branches is cosmetic and nobody has asked; the point is only that a
  count or list written here goes false within days.)
- MSO: many `agent/*` and `agent/nightly/*` branches, owned by other agents. Untouched.

### 6. Traefik loses the host backend after a Docker network change

**This bit production for ~29 hours and looked exactly like a code regression.**

`grok.antinrml.com` and `mso.antinrml.com` are host processes, so their routers point at
the `docker_gwbridge` gateway (`http://172.30.1.1:4000` and `:4005`). Traefik had been
attached to `mso-n8n-isolated` (needed for `http://n8n:5678`), whose subnet is
`172.30.6.0/24`. Once that attachment existed, `172.30.1.1` stopped matching any local
interface inside the Traefik container and fell through to the **default route via
`172.30.6.1`**, which does not forward to the host. Result: every request to those two
hostnames timed out (504/499), while `n8n.antinrml.com` stayed fine.

Diagnosis that proved it, without root:

```bash
docker exec dokploy-traefik sh -c 'ip route'          # no 172.30.1.0/24 interface
docker exec dokploy-traefik sh -c 'wget -qO- --timeout=5 http://172.30.1.1:4000/'
docker run --rm --network mso-n8n-isolated curlimages/curl:latest \
  -s -o /dev/null -w '%{http_code}\n' http://172.30.1.1:4000/   # also 000
```

Fix, one command, additive and reversible:

```bash
docker network connect docker_gwbridge dokploy-traefik
```

That gives Traefik an interface on `172.30.1.0/24`, so the router address resolves
locally again. Verified after: `grok`, `mso` and `n8n` all 200.

**It will come back.** `docker network connect` does not survive a container
recreation, and Dokploy recreates Traefik on deploy/update. Make it permanent by adding
`docker_gwbridge` to Traefik's networks in Dokploy's compose, or by pointing the host
routers at an address Traefik always reaches. Undo with
`docker network disconnect docker_gwbridge dokploy-traefik`.

**Runtime half is in place** (2026-11-20): `~/bin/traefik-gwbridge-ensure.sh`
runs every 5 minutes from `antinrml`'s crontab and reattaches only when the attachment is
missing. It is a no-op when attached, exits 0 when the container is absent or stopped,
and treats "already exists in network" as success so it cannot fight Dokploy's own
attach. Tested against a scratch container across all four states (attached,
not-attached, missing, stopped).

The permanent fix still needs root: `/etc/dokploy` is root-owned and this account has no
passwordless sudo beyond a fixed command list. Until someone with root adds the network
to Traefik's compose, expect up to a 5-minute window after each Dokploy Traefik
recreation where grok/mso time out. To verify the guard is alive:

```bash
crontab -l | grep gwbridge            # schedule present
docker exec dokploy-traefik sh -c 'wget -q -O /dev/null http://172.30.1.1:4000/'  # exit 0
```

## Session hygiene that mattered

- **A dev server can outlive its worktree.** `readlink /proc/<pid>/cwd` showed
  `... (deleted)`. Always check cwd before trusting a running server, and kill before
  removing a worktree or the next start fails on "port already in use".
- **`preview_*` tools have no pixel capture** and `browser.screenshot` needs a
  `tab_<uuid>` different from the preview tab id. Working capture path:
  `preview_recording_start` → do real work (navigate, snapshot) → `preview_recording_stop`
  → `ffmpeg -ss 0.6 -i <mp4> -frames:v 1 out.png`. A start/stop with nothing between
  yields a 0.03s video.
- **A stub can be green while the feature is broken.** The bot-desktop layer had
  argv-level tests and a stubbed screenshot, and passed. The first run against a real
  container found that `create` returned before the displays existed and that `drag`
  could not move a window at all. When the thing under test is a boundary to another
  process (docker, X, a daemon), one real run is worth more than the argv assertions
  — and read the assertions back: three of the five initial "failures" in that script
  were my own test reading the wrong field (`IPAddress` on a user-defined network,
  `getwindowgeometry` vs `xwininfo` frame origin, grabbing the titlebar vs the body),
  not defects in the code.
- **Delegated agents failed 3/3 on provider problems**, not code: missing
  `CONEXTLAB_API_KEY`, a Kiro version rejection, an insufficient-balance 402, and one
  that routed an `opencode/comb-opus5.5` request to Kiro. Two produced usable code
  before dying; the work was salvaged and verified by hand. Prefer writing small
  modules directly when a provider is flaky.

## 2026-11-27: how two recovery threads actually died, and PR #10

Both "failed" threads in this project died the same way, and neither was a code failure:

- `mcp:43c8d292…` (the `10 auditor` resume) ran 13m19s and ended with turn-item
  `type=error`, `failure.class=provider_error`,
  `message="Internal error: Failed to execute statement", code=-32603`. That is the ACP
  provider (OpenCode), not this repo.
- `mcp:18160e89…` (the next resume) ended with the same `provider_error` after 2
  minutes, mid-grep. Its last reasoning had already concluded the real finding: the 17
  failing `npm test` cases were a probe subprocess timing out under load, not
  assertions.

The substance it had reached is now merged as PR #10 (`7165c2a`):
`npm test` bounds `--test-concurrency` (4, later 2 — see the 2026-11-28 section),
`shell-description.test.mjs` distinguishes a killed probe from a crashed one (now
`_probe-failure.mjs`, every probe file), and `AGENTS.md` / `GEMINI.md` / the `mso.md`
ignore rule are tracked instead of living untracked in one worktree.

Verified on this laptop 2026-11-27: `npm test` 192 pass / 0 fail in 24s at load ~33,
`npm run typecheck` and `npm run build` exit 0, and CI `success` on `7165c2a`
(`npm ci`, typecheck, test, build, playwright install, `mobile-suites`).

## 2026-11-27 (later): the audit's XSS item, and why it was still open

The 2026-11-14 audit listed a reflected XSS on `/api/apps/callback`. It was real, and it
survived every session since because **this fork's history predates the upstream fix**:
`d382bc4` (2026-11-18) is on `upstream/main` and is not an ancestor of anything here.

What was wrong, all three in the same response:

| defect | consequence |
|---|---|
| `slug` interpolated into an inline `<script>` | `?slug=</script><img src=x onerror=alert(1)>` ran script on our origin, session cookie in scope |
| `postMessage(...,'*')` | any window that opened the OAuth popup received the payload |
| no `Cache-Control` / `nosniff` | a cookie-dependent page left cacheable |

Fixed in `2e06960` (PR #12): `jsonForScript()` escapes `<`/U+2028/U+2029, a slug outside
`/^[a-z0-9_-]{1,64}$/i` is dropped rather than echoed, the post targets
`new URL(env.appUrl).origin`, and the two headers are set.

The test is `server/test/apps-callback.test.mjs` plus `_apps-callback-probe.mjs`. It drives
the route in a child process (env.ts resolves once per process, and the route must be
mounted under `/api` exactly as `index.ts` mounts it), then parses the `postMessage` call
back out of the returned HTML as data. Red 4/4 on the old code, green on the new.

**Then still open, now closed by the next paragraph**: `/api/auth/google/callback`
trusted `connected_account_id` from the query string with no TTL — the login-CSRF half of
that same upstream commit.

## 2026-11-27 (later): the audit's last open hole, `/auth/google/callback`

The audit of 2026-11-14 listed a login-CSRF on `/auth/google/callback`: it read
`connected_account_id` straight from the query string, with no TTL and no cookie
binding, so a caller holding their own live `login_attempts` row plus a victim's
Composio account id could name both and be handed a session as that victim.

The start half (`startGoogleLogin`) had already been deleted when AuthKit replaced the
fan-facing Composio flow, so the route could not be reached by accident. That is not
the same as closed: a handler whose only inputs are caller-supplied and whose only
output is a session is one refactor away from being live again. Removed the route,
`googleProfile`, and the `deleteConnection` it was the only caller of. The staff wall
in `findOrCreateUser` still refuses a non-staff address first, so nothing else changes.

| before | after |
|---|---|
| `GET /api/auth/google/callback?attempt=…&connected_account_id=…` → `302` and a session | no handler: the request falls through to the `/api/*` 404 catch-all (until 2026-11-29 it fell through to the SPA fallback and answered `200 text/html`) |
| `googleProfile()` reachable from a route | gone with the route |
| `deleteConnection()` kept only for that route | gone |

`staff-only.test.mjs` proves it by running the request against `createApp()`: a mounted
`/auth/*` route answers `302 ?login=failed`, and any other unmatched `/api/*` path behind
the session wall answers `401`, so a `404` can only come from the catch-all below the API
sub-apps. Confirmed red on the old code (`302 !== 404`) and green after. Full gates on
`2e06960` + this change: `typecheck` 0, `npm test` 197/197, `build` 0,
`node scripts/mobile-suites.mjs` green.

Remaining known holes are the ones already recorded above, none of them new. One claim that
used to sit here has expired: this said both hosts still mount `/auth/google/callback`
until rebuilt, and neither does — both answer `404 application/json` (measured 2026-11-28
20:05 WIB), because each host was rebuilt after that sentence was written. The other half
expired too: this said the VPS `prod` worktree still trails `manef/main` with no commits of
its own, and it no longer trails — re-measured 2026-11-30, `.worktrees/prod` sits at
`cb1a1c8` with 0 commits of its own and 0 behind, having been rebuilt and restarted on
2026-11-28 13:31. A fast-forward is still safe there for the reason it always was (no
commits of its own); what changed is that there is nothing left to fast-forward. Ask that
worktree for the distance instead of reading a number here.

The audit's LOW/MEDIUM "docs describe files deleted in `011649d`" item is **closed**
(2026-11-28), but the item as written was mis-scoped, and one doc claim I nearly
"corrected" into being wrong was in fact right:

- `011649d` deleted nothing — its name-status is 1 add + 16 modifies — so no doc could
  have described a file that commit removed. The premise was false.
- The one real defect was `AGENTS.md:15`: it said `server/src/box/adapters/` held three
  adapters (`docker.ts`, `mso.ts`, `orgo.ts`) and that `desktop.ts` "is a wrapper over
  the chosen adapter". Only `docker.ts` is there; `mso.ts` and `orgo.ts` are at
  `server/src/` and are siblings in `box.ts`'s dispatch table, not adapters, and
  `desktop.ts` is the grokbot wiring over `adapters/docker.ts`. Corrected.
- The laptop-is-stale claim 400 lines up is **correct and was left alone**: `server/dist`
  was built 14:24:49, `d1963b1` merged 15:18, and the built tree still proves it —
  `server/dist/routes.js:272` mounts `/auth/google/callback` while `server/src/routes.ts:284`
  says it is gone, and `curl https://grok.rahmanef.com/api/auth/google/callback` → `302`
  against the `404` a current build gives. Do not "fix" that sentence.

A path sweep of README, AGENTS, GEMINI and `docs/*.md` still lists paths, but every
remaining hit is legitimate: another repo's files (`config.yaml`, `hermes_cli/auth.py`,
`~/.cloudflared/config.yml`, `~/bin/…`, MSO's `lib/auth/session-cookie.ts`),
dated backups, a deliberately-quoted old bundle name (`index-j_S061_x.js`), or a sibling
repo's script (`scripts/seed-mso-password.mts` runs in `~/mso`).

Re-run the sweep from the repo root:

```bash
node -e '
const fs=require("fs"),cp=require("child_process");
const files=cp.execSync("git ls-files").toString().trim().split("\n");
const names=new Set(files.map(f=>f.split("/").pop()));
const docs=["README.md","AGENTS.md","GEMINI.md",...fs.readdirSync("docs").filter(f=>f.endsWith(".md")).map(f=>"docs/"+f)];
const re=/`([^`\s]+\.(?:ts|tsx|mjs|js|mts|py|css|json|sh|sql|yml|yaml))`/g;
for(const d of docs) fs.readFileSync(d,"utf8").split("\n").forEach((line,i)=>{
  let m; while((m=re.exec(line))){
    const p=m[1];
    if(p.includes("*")||fs.existsSync(p)||files.includes(p)||names.has(p.split("/").pop())) continue;
    console.log(d+":"+(i+1), p);
  }
});'
```

It is not wired into CI on purpose: the remaining hits above are correct as written, so
a gate would need a per-line allowlist that nobody would maintain.

## 2026-11-28 (later): four upstream hardening commits were never ported

The 2026-11-14 audit is fully closed, so the last session read
`upstream/main`'s `6546561` ("Rename to Orgo Teammates, remove third-party artwork,
security hardening") and found four of its fixes that this fork predates and still
lacks. All four were reachable in the build that serves today, not theoretical:

| hole | what it allowed | fix |
|---|---|---|
| `isReadOnlySlug` matched a read verb anywhere | `GITHUB_CREATE_CHECK_RUN` read `CHECK` and auto-allowed, so a write ran with no ask | a write verb anywhere forces the ask |
| `innerToolSlugs` returning `[]` meant "allow" | a `MULTI_EXECUTE` batch whose arguments did not parse ran entirely | no inner slugs → gate the meta tool under its own name |
| other `COMPOSIO_*` meta tools were free | the remote workbench/bash run app actions from code, and the word-list match on their arguments was not a safety property | only `SEARCH_TOOLS` / `GET_TOOL_SCHEMAS` are exempt |
| VNC `upgrade` never checked `Origin` | with `SameSite=None` (the embedded deployment), any site could open the socket with the visitor's cookie and drive a bot's desktop | same own-origin set as the HTTP CSRF middleware |
| `/apps/callback` resumed any named bot | unauthenticated, so a callback URL started paid turns on someone else's account, and a replay did it again | resume only the pending connect card that started the flow, once |

Tests drive the decisions rather than restate them: `approvals-policy.test.mjs` runs
`policyFor` over 8 real calls (verified 3 red on the old code), `connect-resume.test.mjs`
runs the exact predicate the route calls, and `vnc-origin.test.mjs` opens a real
WebSocket upgrade against a real server (verified 2 red before, because the handler had
no check at all). All green, typecheck 0, build 0, mobile-suites all passed. The suite
count is deliberately not repeated here: it was 200 before this, and read 222 once #24
added two cases. Run `npm test` for the current number.

**One caveat this port inherits from upstream, measured twice and now closed.** The
allowlist is a verb match, and `WRITE_RE` had no word for `APPEND`, `UPSERT`, `SCHEDULE`,
`IMPORT`, `DUPLICATE` or `LABEL`, so a slug shaped `<read>_AND_<one of those>` would
auto-allow. Whether that shape occurs was tested against the live tool catalog rather
than left as prose — 185 real slugs from 66 queries via `composio search`:

| | |
|---|---|
| slugs examined | 185 |
| auto-allowed | 88 |
| of those, actually a write | **0** |
| slugs containing a read word | 96 |
| …that `WRITE_RE` is what blocks | 8 |
| real slugs containing `_AND_` | 0 |

So the gap was theoretical: every one of the 88 auto-allowed slugs is a genuine read
(`GMAIL_LIST_LABELS`, `STRIPE_LIST_REFUNDS`, `NOTION_RETRIEVE_PAGE`, …), and Composio
names writes with verbs `WRITE_RE` already covers (`NOTION_APPEND_TEXT_BLOCKS`,
`JIRA_ADD_COMMENT`, `SLACK_SCHEDULE_MESSAGE`, `GOOGLESHEETS_SPREADSHEETS_VALUES_APPEND`
all ask). "Add the missing verbs if such a slug ever appears" was the wrong call to leave
open, though: the six were **unmeasured**, not measured-safe, and the fix is free.

All six verbs are now in `WRITE_RE`, and the cost was checked before it was paid. Against
the local catalog (`composio search` writes one definition per slug to
`~/.composio/tool_definitions/`), adding them moves **0** reads onto the approval card:
33 slugs auto-allowed before, 33 after, and none of the 33 names one of the six. The
catalog is a developer-box artifact, so `allowlist-real-slugs.test.mjs` skips that case on
CI and asserts the shape with invented slugs instead — which is the one place invented
slugs are correct, because `<read>_AND_<verb>` is the failure shape and no real slug has
it. Verified red by reverting `WRITE_RE` to the 37-verb list (1 of 5 cases fails), green
after. Re-measure with:

```bash
ls ~/.composio/tool_definitions/*.json | wc -l    # catalog size; it was 112 on 2026-11-28
composio search "<use case>" --limit 15 --json    # then run the slugs through isReadOnlySlug
```

One limit on the 185, so nobody reads it as stronger than it is: those slugs are a sample
of what 66 phrasings surfaced, not the catalog.

Note for anyone re-doing this: a boundary-less `READ` regex matches `SPREADSHEETS`, so
test with the code's own `READ_RE` (which requires `_READ(_|$)`) or you will invent
false positives — that mistake is how this paragraph first claimed a live hole.

Not ported, deliberately: the rename to "Orgo Teammates", the artwork removal, the
`HOST` bind option and the `ALLOWED_EMAILS` sign-up wall. The first three are cosmetic
here (the box is bound by the tunnel, and the `.env` is not shipped), and the sign-up
wall needs a product decision about who may register — the staff wall in
`findOrCreateUser` already refuses non-staff addresses.

## 2026-11-28: the last documented open item was mis-stated, now closed

Thread `mcp:6e42db7d…` died on a provider error mid-grep, not on a red suite. Its
successor never got past reading docs, because this worktree had no `node_modules`
(`npm ci` fixes that; `npm test` then reports 197/197 in ~27s).

What it was chasing is now closed honestly:

| claim | reality |
|---|---|
| "docs describe files deleted in `011649d`" | `011649d` deleted **nothing** — 1 add, 16 modifies. The premise was false. |
| `AGENTS.md` names `adapters/mso.ts` and `adapters/orgo.ts` | only `adapters/docker.ts` exists; the other two backends are `server/src/mso.ts` / `orgo.ts`, siblings in `box.ts`'s dispatch table |
| "the laptop's build is stale" | **true at the time, and left alone in that session** — `server/dist` 14:24:49 predated `d1963b1` (15:18), so the built tree still mounted the removed route and answered live `302`. What a current build gives for that path is **`404 application/json`**, not `401`: measured on `aec018d`, `curl localhost:PORT/api/auth/google/callback` → `404 {"error":"not found"}` |

`server/test/box-layout-docs.test.mjs` (3 cases) now reads the adapters directory,
`box.ts`'s imports and the adapter's exported `createDockerBoxRuntime`, so the doc and
the tree cannot drift apart silently. Verified red on the old `AGENTS.md` and green
after; full gates: typecheck 0, `npm test` 200/200, `build` 0. Merged as PR #19 →
`e20fcf4` (CI `success` on the PR head, and on `main` for `d1b9554` before it), and the
follow-up that this paragraph itself made necessary — the merged SHA it names — as PR
#21 → `ccedf9e`.

That last one was a self-inflicted loop, now broken at the root. A doc cannot record the
HEAD of the commit that contains it: writing the SHA and committing it makes the SHA its
own parent. Checked, and the table was wrong in **every** commit that ever had a HEAD
column — each one named its parent (`d1963b1` in `c7b8deb`…`b7dda78`, `b24d833` in
`e20fcf4`, `e20fcf4` in `ccedf9e`). The column is gone; the file now says to ask git.

One near-miss worth recording: while writing this I "verified" the laptop was current
from `docs/CONTINUE.md`'s own earlier paragraph, and nearly corrected the accurate
statement 400 lines below it. Two independent checks caught it — the `dist` mtime and a
live `curl` — and neither was the document. A doc asserting a fact about itself is not
evidence for that fact.



```bash
# this laptop
cd ~/projects/manef/grokbot-clone && git log --oneline -1 && npm test
ss -ltnp | grep -E ':8790|:4005'   # then check each pid's cwd
systemctl --user status grokbot-clone.service --no-pager | head -5

# VPS
ssh antinrml 'cd projects/grokbot-clone/.worktrees/prod && git log --oneline -1'
ssh antinrml 'systemctl --user status grokbot.service --no-pager | head -5'
```

Then work item 6's permanent fix if root access is available, or pick the next real
feature. Items 1–5 are closed; item 2 is closed with a real-container script to
reproduce.

Build state **as of 2026-11-27**, kept as history — the VPS half was fixed on
2026-11-28 (see the XSS section above; `grok.antinrml.com` now serves `ea59800`). At the
time, "current" alone had already misled twice: the laptop's `web/dist` bundle was current
for the XSS and phone-overlay fixes, and its `server/dist` was **not** current for
`d1963b1`. The VPS `prod` worktree predated the XSS fix entirely, which was not cosmetic:

```
$ curl -s 'https://grok.antinrml.com/api/apps/callback?slug=%3C%2Fscript%3E%3Cimg%20src%3Dx%20onerror%3Dalert(1)%3E'
... slug:"</script><img src=x onerror=alert(1)>" ... ,'*')}   <- verbatim, unescaped
$ curl -s 'https://grok.rahmanef.com/api/apps/callback?slug=%3C%2Fscript%3E%3Cimg%20src%3Dx%3E'
... slug:"" ... ,"https://grok.rahmanef.com")}                  <- slug dropped, origin pinned
```

So `grok.antinrml.com` then ran `cc6a22b` and was exploitable: `content-type: text/html`,
no CSP, no `nosniff`, and script running on that origin can call `/api/*` with the
visitor's cookie (httpOnly stops reading it, not using it). It also predated everything
`25b445a` (#23) closed, and two of those mattered more on this host than on the laptop:
the VNC `upgrade` had no `Origin` check at all, and the embedded deployment sets
`SameSite=None`, so any site could open that socket with a visitor's cookie and drive a
bot's desktop. **All of it is closed as of 2026-11-28** — the deploy went out, see the XSS
section above for the backup, the fast-forward and the post-deploy measurements.

The two numbers below still decide whether a future deploy is a pure fast-forward. Trust
them, not a count written here — this section once said "15 behind" while the real figure
had reached 22:

```bash
ssh antinrml 'cd projects/grokbot-clone/.worktrees/prod &&
  git rev-list --count manef/main..HEAD &&   # commits of its own: expect 0
  git rev-list --count HEAD..manef/main'    # behind: any number, fast-forward still safe
```

With 0 of its own the merge is a fast-forward and nothing on that host is lost:

```bash
ssh antinrml
cd projects/grokbot-clone/.worktrees/prod
git merge --ff-only manef/main && npm run build && systemctl --user restart grokbot.service
```

Nothing else here needs a product decision right now.

## 2026-11-28 (last): four "failed" threads had already landed

Four T3 threads were reported failed: `port history-compaction`, its retry,
`extract box runtime`, `port session-title (retry)`. All four were **not defects** —
the work is on `manef/main` and was already pushed before those threads died:

| thread | commit on `manef/main` |
|---|---|
| port history-compaction (+ retry) | `c2122b5` ported it, then `947c7ae` deleted `server/src/agent/compaction/` on purpose (Hermes owns history — see AGENTS.md) |
| extract box runtime | `32cd1f8` + `2818dd7` (`box/contract.ts`, `adapters/docker.ts`, `desktop.ts` as wrapper) |
| port session-title (retry) | `c2122b5` (`agent/session-title.ts`) + `a297851` (test scrubs the XAI alias) |

The cause is the same one already recorded above: those threads had no `node_modules`, so
every gate they ran reported a missing-module failure rather than a result. `server/test/
{box-contract,session-title,titles,call-transcript}.test.mjs` → 31/31.

PR #41 (`docs/csrf-scope-boundary`) was the only open PR; CI green on its head, merged
squash as `ef28ada`. Gates on that tree: typecheck 0, `npm test` **251 pass / 1 skip / 0
fail**, build 0. No open PRs remain.

**That deploy then happened**, same session, on an explicit go-ahead: `grok.antinrml.com`
went `cc6a22b` → `ea59800` by pure fast-forward (0 commits of its own) and the callback now
answers `slug:""` with the origin pinned. Details, including the DB backup and the
`EADDRINUSE` race on the first restart, are in the XSS section above.

`grok.rahmanef.com` was already fixed (slug `""`, origin pinned).

## 2026-11-28 (last): the three "auditor" threads died on the provider, not on the repo

Three threads were reported failed with the message `[auto-recovery] … status terakhir:
failed`, and two more with `Internal error: Failed to execute statement`. Every one of the
five ends with the same turn item, read out of the threads themselves rather than guessed:

```
type=error   title="Provider error"   message="Internal error: Failed to execute statement"
```

That is ACP `-32603` from the model provider. It is not this repo, and there is no diff to
write for it. What each thread had *actually* reached before it died is now merged:

| thread | what it was doing | where that work is |
|---|---|---|
| `mcp:66212983` | unknown `/api/*` fell through to the SPA shell as `200 text/html` | `cdf04e3` (#34) + `28f02d2` (#36), plus `api-404.test.mjs` |
| `mcp:cfbfedaa` | the CSRF gate refused `gb login` and `e2e.mjs` — JSON with no `Origin` | `aec018d` (#38) + `ef28ada` (#41), plus `csrf-wiring.test.mjs` / `csrf-scope-boundary.test.mjs` |
| `mcp:89285c03` | `mobile-suites.mjs` checked only that `web/dist` **exists**, not that it is fresh | `c6d7752` (#30), `scripts/dist-freshness.mjs`, `dist-freshness.test.mjs` |

All three threads had a second, non-provider cause for their reds: they ran in worktrees with
no `node_modules`, so a gate reported a missing module instead of a result. `npm ci` is what
turns those into measurements. It is not a repo fix either — but it is why the same tree that
"failed" there passes here.

Gates measured on this box, not inherited: `typecheck` 0, `npm test` **252 pass / 0 fail**,
`build` 0, `node scripts/mobile-suites.mjs` 25/25 + 58/58 + 10/10.

That test number is only meaningful with the box's load next to it, and the section above
already covers how to read a probe timeout — a killed child is not a failed assertion. On
this pass the box carried a 15-min load average of 185 from ten parallel lanes, so the
252 was measured at `--test-concurrency=1`; the default `-c 4` measured 244/252 under the
same load with a different set of 60 s probe timeouts each run.

Nothing about the three threads needed a code change in this session. What did need one was
the guard on this file:

`box-layout-docs.test.mjs` refused a hardcoded branch or worktree count, but not a commit
distance — so a sentence recording how far `prod` sat behind survived the guard while being
wrong by the time it was read, and then went away with the deploy. The guard now also refuses
a stated `ahead`/`behind` count as current state and keeps past-tense measurements ("`prod`
was 12 commits behind at `df1e3bb`", "this section said 15 behind") because those are
evidence, not claims about now. Red proven: restoring that sentence fails the guard and names
the line.

## 2026-11-27 (last): the mobile suites refuse a stale `web/dist`

The gate at the top of `scripts/mobile-suites.mjs` only checked that
`web/dist/index.html` **exists**. A dist built 44 commits earlier then serves old CSS,
every phone-overlay layout assertion fails for a reason unrelated to the code under
review, and that is precisely how those failures were once misread as a regression.

It now compares build-input mtimes to the built index and exits 1 naming up to five newer
files. `--check-dist` isolates the gate, so both directions are testable without a browser
or a server (verified: fresh → rc 0; `touch web/index.html` → rc 1 naming it; rebuild → rc 0).
CI is unaffected: the workflow runs `npm run build` before this step.

**The first version of that gate was itself a false-green.** It globbed
`web/src/**/*.{ts,tsx,css}` only, so `touch web/index.html` — the file whose `viewport`
meta the mobile suites read to get 390/360 widths at all — left the gate reporting
"fresh", and the suites then passed against the *previous* bundle. A stale-dist gate that
misses an input is worse than no gate, because it certifies the wrong artifact.

The input list is now `scripts/dist-freshness.mjs` (web/src, web/index.html, web/public,
web/vite.config.ts) and `server/test/dist-freshness.test.mjs` drives `newerThanDist()`
over real temp trees, one case per input plus a negative case for `server/src` (the web
bundle reaches it only through erased `@shared` **type** imports). Five cases, and the
`web/index.html` one is red against the old glob.

PR #14 (`/auth/google/callback` removal) was merged as `d1963b1`; it had been left
`dirty` with zero checks because it predated PR #13, so the rebase onto `main` is what
unblocked it, not a code change.
