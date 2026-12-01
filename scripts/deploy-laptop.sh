#!/usr/bin/env bash
#
# Deploy the laptop build: back up the DB, fast-forward main, build, restart, verify.
#
# Why this file exists. `docs/CONTINUE.md` recorded the same half-done deploy four
# times: a `npm run build` with no restart (so the live process served an older build
# and answered `200 text/html` for an unknown `/api/*` path that the built code answers
# `404`), a restart with no build, and on 2026-11-28 a stop that nothing restarted, so
# `grok.rahmanef.com` answered `502` for 90 minutes. Each step is one line, and the
# failure is always that the steps are run apart. They run together here or not at all.
#
# The DB is copied before the restart on purpose: `npm run build` does not touch it, but
# a restart runs the migrations in `db.ts`, and a migration that goes wrong without a
# backup is not a deploy.
#
#   scripts/deploy-laptop.sh              # deploy
#   scripts/deploy-laptop.sh --dry-run    # print what would run, change nothing
#   scripts/deploy-laptop.sh --backup-only   # step 1 alone, for the test
#
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SERVICE="${SERVICE:-grokbot-clone.service}"
PORT="${PORT:-8790}"
BACKUP_DIR="${BACKUP_DIR:-$HOME/backups/grokbot}"
DRY=0
[[ "${1:-}" == "--dry-run" ]] && DRY=1

# Which file is the live database? Ask the app, do not assume `data/grokbot.db`.
#
# The service starts with `--env-file=../.env.production` and that file sets DB_PATH
# to `~/.local/share/grokbot/grokbot.db`. Hardcoding `data/grokbot.db` backed up a
# 5-bot file the service never opens while the live 4-bot one was the one at risk, and
# the counts read back came from the source handle either way, so the backup was never
# actually verified. Same precedence the app uses in `server/src/env.ts:183`.
DB_FILE="${DB_PATH:-}"
ENV_FILE="${ENV_FILE:-$ROOT/.env.production}"
if [[ -z "$DB_FILE" && -f "$ENV_FILE" ]]; then
  DB_FILE="$(sed -n 's/^DB_PATH=//p' "$ENV_FILE" | tail -1)"
fi
DB_FILE="${DB_FILE:-$ROOT/data/grokbot.db}"
DB_FILE="${DB_FILE/#\~/$HOME}"

# `node` is not on PATH for a non-login shell on the laptop: the service starts
# `~/.local/bin/node` explicitly, and a cron/ssh `bash script.sh` gets neither nvm nor
# that directory. Step 1 died with `node: command not found` there — on the one machine
# the script exists for. Prefer a real `node` if PATH has one, else the same binary the
# unit runs, else fail loudly instead of falling through to "no backup".
NODE_BIN="${NODE_BIN:-$(command -v node || true)}"
if [[ -z "$NODE_BIN" && -x "$HOME/.local/bin/node" ]]; then NODE_BIN="$HOME/.local/bin/node"; fi
if [[ -z "$NODE_BIN" ]]; then
  echo "  no node on PATH and none at \$HOME/.local/bin/node; cannot verify a backup" >&2; exit 1
fi

run() {
  if ((DRY)); then printf '  would run: %s\n' "$*"; else "$@"; fi
}

say() { printf '\n== %s\n' "$*"; }

cd "$ROOT"

say "1/5 database backup"
mkdir -p "$BACKUP_DIR"
printf '  live db: %s\n' "$DB_FILE"
if ((!DRY)) && [[ ! -f "$DB_FILE" ]]; then
  echo "  no database at $DB_FILE; refusing to deploy without a backup" >&2; exit 1
fi
if ((DRY)); then
  run echo "node -e better-sqlite3 .backup() $DB_FILE -> $BACKUP_DIR/laptop-<ts>.db"
else
  # `.backup()` is the only safe copy of a live SQLite file: a plain `cp` can catch a
  # half-written WAL. Open the COPY to read the counts back — reading them from the
  # source handle proves nothing about the file that was written.
  "$NODE_BIN" -e '
    const Database = require("better-sqlite3");
    const path = require("node:path");
    const [src, dir] = process.argv.slice(1);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const dest = path.join(dir, `laptop-${stamp}.db`);
    const db = new Database(src, { readonly: true });
    db.backup(dest).then(() => {
      db.close();
      const copy = new Database(dest, { readonly: true });
      const t = copy.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE type = ?").get("table").n;
      const b = copy.prepare("SELECT COUNT(*) n FROM bots").get().n;
      copy.close();
      if (!t) { console.error("  backup is empty:", dest); process.exit(1); }
      console.log(`  backed up ${src} -> ${dest} (${t} tables, ${b} bots)`);
    }).catch((e) => { console.error("  backup failed:", e.message); process.exit(1); });
  ' "$DB_FILE" "$BACKUP_DIR"
fi

if [[ "${1:-}" == "--backup-only" ]]; then say "done (backup only)"; exit 0; fi

say "2/5 fast-forward to origin/main"
run git fetch --quiet origin
run git merge --ff-only origin/main

say "3/5 build"
# `npm` gets the same PATH treatment as `node`: the unit's directory is where it lives on
# the laptop, and a non-login shell does not have it. Resolved here, where the build is,
# so `--backup-only` does not require npm to exist.
case ":$PATH:" in *":$HOME/.local/bin:"*) ;; *) PATH="$HOME/.local/bin:$PATH";; esac
NPM_BIN="${NPM_BIN:-$(command -v npm || true)}"
if [[ -z "$NPM_BIN" ]]; then
  echo "  no npm on PATH and none at \$HOME/.local/bin/npm; cannot build" >&2; exit 1
fi
run "$NPM_BIN" run build
if ((DRY)); then :; else
  # A build that produced no artifact is a restart onto nothing.
  [[ -f server/dist/index.js && -f web/dist/index.html ]] || {
    echo "  build produced no dist; refusing to restart" >&2; exit 1; }
  # ...and an artifact that was never **rebuilt** is the same failure one step later. This
  # check used to be `-f` only, so a build that silently produced nothing (exit 0, previous
  # bundle still in place — which is exactly what a broken `tsc` did here once, exiting 216)
  # restarted the service onto the old code, and step 5 still reported ok because those four
  # curls answer 200 for the old build too. Compare against the newest build input.
  stale=$(find web/src web/index.html web/vite.config.ts server/src \
            -type f -newer server/dist/index.js 2>/dev/null | head -5)
  if [[ -n "$stale" ]]; then
    echo "  dist predates its own sources, so the build did not run:" >&2
    printf '    %s\n' $stale >&2
    echo "  refusing to restart onto the previous bundle" >&2
    exit 1
  fi
fi

say "4/5 restart $SERVICE"
run systemctl --user restart "$SERVICE"

say "5/5 verify from the served socket, not the dist"
if ((DRY)); then
  run echo "curl the four answers below"
else
  # The service needs a moment to bind; poll instead of sleeping a guessed amount.
  for _ in $(seq 1 30); do
    curl -sf -o /dev/null "http://127.0.0.1:$PORT/api/health" && break
    sleep 1
  done
  ok=1
  check() { # label, path, expected status
    local got
    got=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "http://127.0.0.1:$PORT$2" || true)
    if [[ "$got" == "$3" ]]; then printf '  ok   %-28s %s\n' "$1" "$got"
    else printf '  FAIL %-28s %s (expected %s)\n' "$1" "$got" "$3"; ok=0; fi
  }
  check "app shell"                "/"                         "200"
  check "health"                   "/api/health"               "200"
  check "removed google route"     "/api/auth/google/callback" "404"
  check "unknown /api path"        "/api/auth/nothing-here"    "404"
  ((ok)) || { echo "  a check above failed; the deploy is not done" >&2; exit 1; }
fi

say "done"
