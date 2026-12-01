# PRD: Bot HQ (`grokbot-clone`)

Direction document. Every claim below is derived from what the tree does — routes,
tools, tests, and commit history — not from intent. Where a piece does not exist, it
says so in [Status nyata](#status-nyata) rather than reading as planned work.

Sources this file summarises rather than repeats: `README.md` (product shape and
limits), `docs/ARCHITECTURE.md` (component map), `docs/CONTINUE.md` (session state and
open defects), `docs/MANEF-PORT.md` (the BYOK capability contract this fork adds on
top of upstream).

---

## Pengguna

| Who | Situation | What they are trying to do |
|---|---|---|
| **Owner / operator** (single person, `rahman`) | Runs the server on a VPS and a laptop, both behind hostnames (`grok.antinrml.com`, `grok.rahmanef.com`) | Keep one install alive, signed in, backed up, and deployable in one command. Wants to know *what is actually serving*, not what the repo says. |
| **Staff user** (artists and management, allowlisted by `ALLOWED_EMAILS` / `ALLOWED_EMAIL_DOMAINS`) | Signs in with WorkOS AuthKit, or a one-time owner link, or the password route | Give a bot a job in chat, watch it work on its own screen, take the screen over when it is stuck, approve the write actions it asks for. |
| **The bot itself** (a Hermes agent, the real second consumer) | Reaches the app over MCP at `POST /mcp/<bot>`, bearer token derived from `SESSION_SECRET` | Call app tools — computer, browser, shell, files, routines, tasks, `send_to_bot`, `ask_user`, the user's Composio apps — during a turn it owns. |

Deliberately **not** a user: the fan. `server/src/lib/email-allowlist.ts` says why — a session here reaches tools that read and write the host. Fans belong to the game / `antinrml.com`.

## Tujuan

Each objective has one measurement that can be run, and a place in the tree that owns it.

| # | Objective | How it is measured |
|---|---|---|
| **O1** | A bot you chat with, whose work is visible while it happens | `tests/e2e.mjs` step `chat reply streams` against a real server + real Hermes engine; rows land through `GET /api/bots/:id/rows` and the SSE stream `GET /api/events` |
| **O2** | Each bot has its own screen, watchable and controllable | `server/verify-desktop.mts` against a real Docker container (37 `ok()` call sites: displays, websockify ports, frame follows the screen, click/key/type/scroll via `xev`, drag by window geometry, stop/start/restart, removal — count with `grep -cE '^\s+ok\(' server/verify-desktop.mts`); `_vnc-origin-probe.mjs` + `vnc-origin.test.mjs` for the socket's origin gate |
| **O3** | A write action never runs without the user's OK | `approvals-policy.test.mjs` drives `policyFor` over 8 real calls and asserts the decision; `gating.test.mjs` asserts a hidden capability is refused where it runs, not only hidden where it is listed |
| **O4** | Only staff can hold a session | `staff-only.test.mjs` drives `createApp()`: unconfigured allowlist refuses every sign-in path with zero rows written; `/auth/dev` refuses a production signal, a foreign peer, and a non-staff address |
| **O5** | Recurring work runs on a schedule the model may propose but not abuse | `routines-validation.test.mjs` runs the real `validateRoutineSchedule` over both kinds of bad schedule; `routines.ts` applies the same gate where the job is built, and `store.ts` reports `unschedulable` instead of a `nextRunAt` for a row it would refuse |
| **O6** | Cost is bounded per user per day | `usage-quota.test.mjs` (the decision) + `usage-quota-wiring.test.mjs` (the wiring through `agent/loop.ts`, with a stub model that counts hits and an unreadable-ledger case that must deny) |
| **O7** | The app degrades to a reported gap instead of failing to boot when a vendor is unset | `GET /api/capabilities` answers from `server/src/lib/capabilities.ts`; `/api/health` answers 503 with `engine: "unconfigured"` when no model endpoint resolves; `llm-capability.test.mjs` and `providers.test.mjs` |

## Definisi selesai

An objective is done when **all three** hold:

1. **A test drives the decision, not a restatement of it.** The assertion has to run the
   branch under guard. `AGENTS.md` names this repo's repeat defect — a test that asserts
   the test instead of the code — and it has happened here more than once, so this is a
   gate, not a preference. Where a boundary to another process is involved (docker, X, a
   daemon), one real run outranks any number of argv assertions — that is what
   `server/verify-desktop.mts` exists for.
2. **The gate is green on the commit that claims it:** `npm run typecheck` exit 0,
   `npm test` 0 failures, `npm run build` exit 0, and `node scripts/mobile-suites.mjs`
   green for anything that touches the UI.
3. **It is true of what is serving, not only of the tree.** A change is done after the
   deploy is verified from the socket — `scripts/deploy-laptop.sh` verifies from the
   served port and refuses to report success on a half-deploy, because the same
   half-done deploy was recorded four times with a different step missing each time.

A **defect** is done when its test is red on the old code and green on the new one, and
both directions were actually run. Every fix recorded in `docs/CONTINUE.md` follows
that shape and names the file that proved it.

## Non-goals

These are out of scope on purpose; a PR that adds them is not automatically an
improvement.

- **Fan-facing sign-up or chat.** The allowlist is fail-closed and the staff wall in
  `findOrCreateUser` refuses a non-staff address before anything is written. The
  upstream `ALLOWED_EMAILS` sign-up wall was deliberately not ported for the opposite
  reason — the wall here is already there.
- **The app owning conversation history.** Hermes owns it. The app sends one new
  message per turn and never replays history, which is why `server/src/agent/compaction/`
  was deleted (`947c7ae`) and why `POST /api/bots/:id/compact` answers
  `{compacted: false}` instead of pretending. Do not reintroduce compaction unless the
  app starts owning history.
- **Approval gates on the bot's browser, shell and file tools.** Approval cards cover
  Composio write actions. What a bot does through its own shell or browser is not gated;
  the README's "Status and limits" says so. Making that a gate is a product decision
  nobody has made.
- **Hermes Bot Mode compatibility.** Bot HQ uses the same engine with its own bot layer
  on the gateway's HTTP API. Bots made here do not appear in Hermes Desktop's Bots tab
  and vice versa; converging them is not planned.
- **Tidying other people's work:** pruning remote branches, and reconciling the upstream
  PRs that are still open on this repo's GitHub. Neither changes what serves here; each
  is judged on its own diff when someone picks it up.
- **A second deployment story.** There are two hosts and one deploy script. The VPS
  deploy is a documented fast-forward on that machine, not a second pipeline.

## Status nyata

Objective-by-objective, with the evidence that exists today.

| # | Status | Evidence in the tree |
|---|---|---|
| O1 | **Jalan** | `server/src/routes.ts` (`POST /bots/:id/messages`, `GET /bots/:id/rows`, `GET /events`), `server/src/agent/loop.ts` (per-bot serial queue), `web/src/components/ChatView.tsx`, `Transcript.tsx`, `ActivityLine.tsx`; `tests/e2e.mjs` steps `app loads with sidebar`, `create bot via modal`, `chat reply streams` |
| O2 | **Jalan untuk `docker`; `orgo` dan `mso` berbagi kode lewat `box.ts`** | `server/src/box/contract.ts`, `server/src/box/adapters/docker.ts`, `server/src/mso.ts`, `server/src/orgo.ts`, `server/src/vnc.ts`, `web/src/components/ComputerViewer.tsx`; `server/verify-desktop.mts` (real container), `vnc-origin.test.mjs` |
| O3 | **Jalan** | `server/src/agent/tools.ts` `policyFor` (fails closed: no inner slugs → gate the meta tool under its own name), `server/src/composio.ts` `isReadOnlySlug` + `innerToolSlugs`, `server/src/routes.ts` `POST /approvals/:id` (rejects anything but `allow`/`always`/`deny`), `agent/loop.ts` `resolveApproval` (defensive second check); `approvals-policy.test.mjs`, `gating.test.mjs`, `allowlist-real-slugs.test.mjs` |
| O4 | **Jalan** | `server/src/lib/email-allowlist.ts`, `server/src/lib/dev-login-guard.ts`, `server/src/routes.ts` `isStaffEmail` before every write, `workos-auth.test.mjs`, `staff-only.test.mjs`, `email-domain-allowlist.test.mjs` |
| O5 | **Jalan, dengan satu batas** | `server/src/lib/routine-schedule.ts` (`validateRoutineSchedule`, the measured-gap gate), called from `agent/tools.ts` (`create_routine`, `update_routine`), `routines.ts` `scheduleRoutine` so a pre-existing row cannot bypass it, and `store.ts` `toRoutine` so the card cannot advertise a job that was refused; `routines-validation.test.mjs`. **Batas:** event routines (`event:`) go through `triggers.ts` and are not covered by it |
| O6 | **Jalan** | `server/src/lib/usage-quota.ts` (decision only, no `env`/`db` import), wired in `agent/loop.ts` `checkQuota` before a turn and `bumpUsage` after; `usage_daily` table owned by `db.ts` from `USAGE_DAILY_DDL`; `usage-quota.test.mjs`, `usage-quota-wiring.test.mjs` |
| O7 | **Jalan** | `server/src/env.ts` resolves every capability once, `server/src/lib/capabilities.ts` reports it, `server/src/app.ts` `GET /api/health` + `GET /api/capabilities`; `llm-capability.test.mjs`, `providers.test.mjs`; per-tool gating in `availableTools()` |

### Sudah ada dan terverifikasi

- **A `node:test` file per decision** under `server/test/*.test.mjs`, plus one probe child process per case where `env.ts` or the `db` handle must resolve fresh. The count is `ls server/test/*.test.mjs | wc -l`; do not trust a number written here — `docs/CONTINUE.md` records a written count going stale within a day, more than once.
- **Three mobile/UI suites** run as their own CI step: `web/mobile-clean-start.mjs`, `web/mobile-overlays.test.mjs`, `web/mobile-defaults.test.mjs`, driven by `scripts/mobile-suites.mjs` with a stale-`web/dist` gate (`scripts/dist-freshness.mjs`).
- **Two deployments** (`grok.antinrml.com` on the VPS, `grok.rahmanef.com` on this laptop), each a host process behind a tunnel or Traefik. "Is it current" is answered by `server/dist` mtime vs the service's start time plus a live `curl`, never by a document — `docs/CONTINUE.md` holds the commands.
- **Voice** (`server/src/voice.ts`, `web/src/voice/*`), **routines + event triggers** (`routines.ts`, `triggers.ts`, `proactive.ts`), **rooms / bot-to-bot** (`agent/rooms.ts`, `routes-rooms.ts`), **Library files** (`routes-config.ts` `GET /bots/:id/files`), **skills** (`routes-config.ts`), **memories** (`engine-memory.ts`) all exist and have routes.

### Belum ada (dan tidak diklaim ada)

These are visible in the tree as stubs, dead ends, or absent features. Listed so nobody
builds on a false premise.

| What | Where the truth is |
|---|---|
| **Nothing calls `POST /api/bots/:id/compact` or `/memories/consolidate` for a real effect.** Both answer a fixed "nothing to do" body. | `server/src/routes-config.ts:105-115`. Intentional: Hermes owns history and memory (see Non-goals). |
| **Approval cards do not cover the bot's own shell, browser, `computer_*` or file tools.** | `README.md` "Status and limits"; `server/src/agent/tools.ts` gates Composio slugs only. |
| **Hermes' own "risky command" prompts never appear in the app.** | `README.md` "Status and limits". |
| **No fan path exists at all** — no sign-up, no `fan`-reachable turn. `Audience = 'fan'` is defined but unreachable. | `server/src/lib/email-allowlist.ts:26-32`, `agent/loop.ts:325-332`. |
| **No compaction module**, by deletion, not by stub. | `AGENTS.md`; `947c7ae`. |
| **Event routines have no interval floor.** A cron pattern is bounded; `event:` schedules fire on the provider's callback. | `server/src/triggers.ts` vs `server/src/lib/routine-schedule.ts`. |
| **Four bots per computer is a hard cap** (four Orgo screens); `desktop` mode gives four per user instead. | `server/src/computer.ts` `MAX_SCREENS = 4`. |

### How to check this document is still true

```bash
npm run typecheck && npm test && npm run build      # the gate, exit code is the answer
ls server/test/*.test.mjs | wc -l                   # the suite count, measured
node scripts/mobile-suites.mjs                      # the UI suites, needs a served build
git log --oneline -1                                # what is actually here
```

For "is the deployment current", ask the host, never this file:

```bash
curl -s -o /dev/null -w '%{http_code}\n' localhost:4000/api/health      # VPS
systemctl --user show grokbot.service -p ActiveEnterTimestamp           # vs server/dist mtime
```

`docs/CONTINUE.md` is the session handoff; this file is the direction. When the two
disagree about what exists, the tree wins and both get corrected.
