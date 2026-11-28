import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { probeFailure } from './_probe-failure.mjs';

/**
 * The deploy script's step 1 had two defects a passing dry-run could not show, both of
 * the class this repo keeps finding: it asserted a fact it never measured.
 *
 * 1. It backed up `data/grokbot.db`, but the service starts with
 *    `--env-file=../.env.production`, whose `DB_PATH` points at
 *    `~/.local/share/grokbot/grokbot.db`. It copied a file the app never opens. On the
 *    laptop those two files held different bot counts (5 vs 4), which is how the wrong
 *    one was caught.
 * 2. It read the table/bot counts back from the *source* handle. Opening the copy is the
 *    point of reading them back: from the source they are identical whether the backup
 *    succeeded, wrote half a file, or was empty.
 *
 * These cases run the real script against real SQLite files. Each is red on the old
 * version for the reason in its name, not for a missing file.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, '../../scripts/deploy-laptop.sh');
const root = path.join(here, '../..');

/** A database with known contents, so "backed up the wrong file" is detectable. */
function fixture() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'deploy-backup-'));
  const dbPath = path.join(dir, 'live.db');
  const db = new Database(dbPath);
  db.exec(`
    CREATE TABLE bots (id TEXT PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE conversations (id TEXT PRIMARY KEY);
  `);
  const insert = db.prepare('INSERT INTO bots (id, name) VALUES (?, ?)');
  insert.run('bot_a', 'annu');
  insert.run('bot_b', 'quinn');
  insert.run('bot_c', 'third');
  db.close();
  const backups = path.join(dir, 'backups');
  mkdirSync(backups);
  return { dir, dbPath, backups };
}

function run(args, env, timeoutMs = 60_000) {
  return new Promise((resolve, reject) => {
    execFile(
      'bash',
      [script, ...args],
      { cwd: root, env: { ...process.env, ...env }, timeout: timeoutMs },
      (err, stdout, stderr) => {
        // A killed child must not read like a wrong exit code: it means the box was too
        // loaded to boot, and the deploy logic was never exercised.
        if (err && err.killed) return reject(probeFailure(err, stdout, stderr, timeoutMs));
        resolve({ code: err ? err.code ?? 1 : 0, stdout, stderr });
      },
    );
  });
}

const backupFiles = (dir) => readdirSync(dir).filter((f) => f.endsWith('.db'));

test('the backup comes from $DB_PATH, not from a hardcoded data/grokbot.db', async () => {
  const { dbPath, backups } = fixture();
  const r = await run(['--backup-only'], { DB_PATH: dbPath, BACKUP_DIR: backups });
  assert.equal(r.code, 0, r.stderr);

  const files = backupFiles(backups);
  assert.equal(files.length, 1, 'exactly one backup file');

  const copy = new Database(path.join(backups, files[0]), { readonly: true });
  const bots = copy.prepare('SELECT COUNT(*) n FROM bots').get().n;
  copy.close();
  assert.equal(bots, 3, 'the backup holds the rows of the file DB_PATH names');
  assert.ok(r.stdout.includes(dbPath), 'the log names the file it read');
});

test('the counts in the log are read back from the copy', async () => {
  // A source-only read reports the same numbers for an empty or truncated backup, so
  // the assertion that distinguishes them is that the reported count matches the FILE.
  const { dbPath, backups } = fixture();
  const r = await run(['--backup-only'], { DB_PATH: dbPath, BACKUP_DIR: backups });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /\(2 tables, 3 bots\)/, `log must report the copy: ${r.stdout}`);
});

test('a missing database stops the deploy instead of backing up nothing', async () => {
  const { dir, backups } = fixture();
  const r = await run(['--backup-only'], { DB_PATH: path.join(dir, 'absent.db'), BACKUP_DIR: backups });
  assert.notEqual(r.code, 0, 'deploying without a backup is not allowed');
  assert.match(r.stderr, /refusing to deploy without a backup/);
  assert.deepEqual(backupFiles(backups), [], 'and it wrote no file');
});

test('--dry-run changes nothing, and still resolves which file it would read', async () => {
  const { dbPath, backups } = fixture();
  const r = await run(['--dry-run'], { DB_PATH: dbPath, BACKUP_DIR: backups });
  assert.equal(r.code, 0, r.stderr);
  assert.ok(r.stdout.includes(dbPath), 'the dry run names the resolved path');
  assert.deepEqual(backupFiles(backups), [], 'a dry run writes no backup');
});

test('a shell with no node on PATH still finds the binary the unit runs', async () => {
  // The laptop's ssh/cron shells have neither nvm nor ~/.local/bin on PATH: the unit
  // starts `~/.local/bin/node` explicitly. Step 1 died there with `node: command not
  // found` — on the one machine this script exists for. Reproduce it honestly: a PATH
  // holding the coreutils the script needs but no `node` anywhere on it, plus a HOME
  // whose ~/.local/bin/node is the only node.
  const { dbPath, backups, dir } = fixture();
  const home = path.join(dir, 'home');
  mkdirSync(path.join(home, '.local/bin'), { recursive: true });
  const toolDir = path.join(home, 'bin');
  mkdirSync(toolDir, { recursive: true });

  // A node-free PATH: every coreutil the script calls, no node/npm anywhere on it.
  for (const t of ['bash', 'dirname', 'mkdir', 'sed', 'tail', 'printf', 'cat', 'env']) {
    const from = ['/usr/bin', '/bin'].map((d) => path.join(d, t)).find((p) => existsSync(p));
    if (from) symlinkSync(from, path.join(toolDir, t));
  }
  symlinkSync(process.execPath, path.join(home, '.local/bin/node'));

  const r = await run(['--backup-only'], {
    DB_PATH: dbPath,
    BACKUP_DIR: backups,
    HOME: home,
    PATH: toolDir,
    NODE_BIN: '',
  });
  assert.equal(r.code, 0, `must use the fallback binary: ${r.stderr}`);
  assert.doesNotMatch(r.stderr, /command not found/);

  const files = backupFiles(backups);
  assert.equal(files.length, 1, 'the backup still ran');
  const copy = new Database(path.join(backups, files[0]), { readonly: true });
  assert.equal(copy.prepare('SELECT COUNT(*) n FROM bots').get().n, 3, 'from the right file');
  copy.close();
  assert.ok(readdirSync(toolDir).length >= 5, 'the sanitized PATH was really built');
});

test('.env.production is where DB_PATH comes from when the env does not set it', async () => {
  // The resolution order has to match the service (`--env-file=../.env.production`), or
  // the script backs up a file the app never opens — defect 1 exactly. ENV_FILE exists so
  // this can point at a fixture instead of the real secrets file.
  const { dbPath, backups, dir } = fixture();
  const envFile = path.join(dir, 'env.production');
  const { writeFileSync } = await import('node:fs');
  writeFileSync(envFile, `DB_PATH=${dbPath}\n`);

  const env = { ...process.env, BACKUP_DIR: backups, ENV_FILE: envFile };
  delete env.DB_PATH;

  const r = await run(['--backup-only'], env);
  assert.equal(r.code, 0, r.stderr);

  const files = backupFiles(backups);
  assert.equal(files.length, 1);
  const copy = new Database(path.join(backups, files[0]), { readonly: true });
  assert.equal(copy.prepare('SELECT COUNT(*) n FROM bots').get().n, 3, 'read the DB_PATH file');
  copy.close();
});
