import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The bot-desktop boundary is described in three places, and one of them drifted:
 * AGENTS.md claimed `server/src/box/adapters/` held a `mso.ts` and an `orgo.ts`, and
 * that `desktop.ts` wraps "the chosen adapter". Only `docker.ts` lives there; the
 * other two backends are `server/src/mso.ts` and `server/src/orgo.ts`, dispatched by
 * `box.ts`.
 *
 * This test reads the filesystem and `box.ts`'s imports, so it fails when the doc
 * stops matching the code instead of restating the doc.
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('the adapters directory holds exactly the one adapter the docs name', () => {
  const dir = path.join(root, 'server/src/box/adapters');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.ts')).sort();
  assert.deepEqual(files, ['docker.ts']);

  const agents = read('AGENTS.md');
  assert.match(agents, /adapters\/docker\.ts/, 'AGENTS.md must name the one adapter');
  assert.doesNotMatch(agents, /adapters\/(mso|orgo)\.ts/, 'no such adapter files exist');
});

test('box.ts dispatches to mso and orgo from server/src, not from adapters/', () => {
  const box = read('server/src/box.ts');
  assert.match(box, /from '\.\/mso\.js'/);
  assert.match(box, /from '\.\/orgo\.js'/);
  assert.doesNotMatch(box, /from '\.\/box\/adapters\/(mso|orgo)/);

  // ...and those modules are really there, so the import is not decorative.
  assert.ok(fs.existsSync(path.join(root, 'server/src/mso.ts')));
  assert.ok(fs.existsSync(path.join(root, 'server/src/orgo.ts')));
});

test('desktop.ts is wiring over adapters/docker.ts, not its own implementation', () => {
  const desktop = read('server/src/desktop.ts');
  assert.match(desktop, /from '\.\/box\/adapters\/docker\.js'/);

  // The mechanics must not be duplicated: the adapter owns container construction.
  const adapter = read('server/src/box/adapters/docker.ts');
  assert.match(adapter, /createDockerBoxRuntime/);
  assert.match(desktop, /\bcreateDockerBoxRuntime\b/);
});

test('the handoff does not try to record its own HEAD', () => {
  // A file cannot contain the SHA of the commit that contains it: committing the SHA
  // makes it its own parent, so the value is stale the instant it lands. That column
  // was wrong in every commit that had it, and four PRs each re-moved the one number.
  const doc = read('docs/CONTINUE.md');
  const start = doc.indexOf('## Where the repos stand');
  assert.ok(start >= 0, 'CONTINUE.md must still have a repo-status section');

  // Scope to that section: SHAs quoted in prose are fine, a status table is not.
  // Both `## ` and `### ` end it — the deployments table below is a separate claim.
  const ends = [doc.indexOf('\n## ', start + 1), doc.indexOf('\n### ', start + 1)].filter((i) => i !== -1);
  const section = doc.slice(start, ends.length ? Math.min(...ends) : undefined);

  const rows = section.split('\n').filter((l) => l.trim().startsWith('|'));
  assert.ok(rows.length >= 3, 'expected a markdown table with a header and rows');

  const header = rows[0];
  assert.doesNotMatch(header, /\bHEAD\b/i, 'the repo table must not carry a HEAD column');
  assert.doesNotMatch(header, /vs remote/i, 'or a drift column that only a SHA can fill');

  for (const row of rows.slice(2)) {
    assert.doesNotMatch(
      row,
      /`[0-9a-f]{7,40}`/,
      `repo row records a commit SHA, which cannot be correct: ${row}`,
    );
  }
});

test('the handoff does not hardcode counts that only get larger', () => {
  // The same defect in another costume. "ten t3/* branches" became thirteen within a
  // day, then fourteen; "five remote branches" became sixteen in three days. A number
  // describing a pile that grows on its own is stale before it is read, and each
  // correction is another PR that re-creates the bug. Name the command instead.
  const doc = read('docs/CONTINUE.md');

  const spelled = '(?:two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|' +
    'fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty)';
  const counted = `${spelled}|\\d+`;

  const offenders = [];
  let inFence = false;
  for (const [i, line] of doc.split('\n').entries()) {
    const t = line.trim();
    // Only fenced blocks and shell prompts are exempt. A bare backtick at the start of a
    // prose line is an inline code span, not command output — "`prod` sits 39 behind `main`"
    // is exactly the claim this test exists to refuse.
    if (t.startsWith('```')) { inFence = !inFence; continue; }
    if (inFence || t.startsWith('$')) continue;
    // Narration about how a number changed is evidence and stays true; a count asserted
    // as the current state is what rots.
    if (/went from|became|used to|was wrong|had gone/i.test(t)) continue;
    // A count of branches/worktrees, optionally spelled out.
    const m = new RegExp(`\\b(${counted})\\s+(?:\\w+\\s+){0,2}(?:t3/\\* branches|branches|worktrees)\\b`, 'i');
    // A commit distance between two branches. Same defect: "39 behind" became 40 while it
    // was being read, and the safe form is the `rev-list --count` that produced it.
    // Past tense is evidence of a measurement, not a claim about now — lines that say
    // "was 12 commits behind at `df1e3bb`" or `said "15 behind"` are history and stay.
    const narrative = /\b(was|were|said|had reached|went from|became|used to|having been|re-?measured)\b/i;
    const distance = new RegExp(`\\b(${counted})\\s+(?:commits?\\s+)?(?:ahead|behind)\\b`, 'i');
    if (m.test(t) || (distance.test(t) && !narrative.test(t))) offenders.push(`${i + 1}: ${t}`);
  }

  assert.deepEqual(
    offenders,
    [],
    'a hardcoded branch/worktree count is stale as soon as another thread starts; ' +
      'give the counting command instead:\n' + offenders.join('\n'),
  );
});

test('the handoff reads the served bundle hash instead of naming one', () => {
  // The same rot, third costume. `docs/CONTINUE.md` proved the phone-overlay fix was live
  // with `grep -o 767px web/dist/assets/index-DG9myLKb.js`, and that claim was right — but
  // the next build replaced the hash, so the command in the doc answered "No such file or
  // directory". A Vite asset hash is a build output, not a constant: it changes every
  // build, so a literal one is wrong as soon as the next deploy lands.
  //
  // The fix is to derive the name from what the server actually serves. This test refuses
  // a literal hash used as a path, and allows one quoted as a historical measurement
  // ("this paragraph named `index-j_S061_x.js`…"), because that is evidence about the past.
  const doc = read('docs/CONTINUE.md');
  const narrative = /\b(named|used to|was|were|said|earlier|previous|old)\b/i;

  const offenders = [];
  for (const [i, line] of doc.split('\n').entries()) {
    const m = line.match(/web\/dist\/assets\/index-[A-Za-z0-9_-]{4,}\.js/);
    if (!m) continue;
    // A path built from a variable (`web/dist/$served`) has no literal hash to match.
    if (narrative.test(line)) continue;
    offenders.push(`${i + 1}: ${line.trim()}`);
  }

  assert.deepEqual(
    offenders,
    [],
    'a Vite bundle hash is a build output; read it from the served index.html ' +
      '(`grep -o "assets/index-[A-Za-z0-9_-]*\\.js"`) instead of hardcoding it:\n' +
      offenders.join('\n'),
  );
});
