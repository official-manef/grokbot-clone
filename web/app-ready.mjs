/**
 * Wait for the app to be ready, instead of for the network to go quiet.
 *
 * `goto(..., { waitUntil: 'networkidle' })` was a coin flip here. The shell opens a
 * long-lived EventSource on `/api/events` and reconnects on its own with exponential
 * backoff up to 15s (`web/src/lib/events.ts`), so "no request for 500ms" depends on
 * when that socket happened to land. The failure it produced was a 30s `goto`
 * timeout on a healthy loopback server: the suite threw, and every case after it
 * never ran — which reads like a layout regression when it is only a timing one.
 *
 * The app already has a readiness signal of its own: `.signin` when there is no
 * session, and `.chat__pill` when there is one.
 *
 * `.chat` alone is not that signal, and waiting for it was a second, quieter bug:
 * `ChatView` renders `<main className="chat chat--empty">` while `selectedBotId` is
 * still null, i.e. before `loadBots()` resolves. So `.chat` appears on an empty
 * shell, the suite reads a DOM with no `.details` in it, and "desktop: details is
 * open as before" fails on a healthy app. `.chat__pill` is only rendered for a real
 * bot, so it means the store has bots *and* a selection — the same point a person
 * sees the app at.
 */
const READY = '.chat__pill, .signin';

export async function gotoApp(page, base, { timeout = 60_000 } = {}) {
  await page.goto(`${base}/`, { waitUntil: 'domcontentloaded', timeout });
  await page.locator(READY).first().waitFor({ state: 'visible', timeout });
}

/** The same wait, for a reload that keeps the current session. */
export async function reloadApp(page, { timeout = 60_000 } = {}) {
  await page.reload({ waitUntil: 'domcontentloaded', timeout });
  await page.locator(READY).first().waitFor({ state: 'visible', timeout });
}

/**
 * Dev sign-in, returning the cookies every viewport reuses.
 *
 * The first navigation goes to `/api/health`, not `/`: this only needs a same-origin
 * document to `fetch('/api/auth/dev')` from, and `/api/health` is a few hundred bytes
 * of JSON with no bundle behind it. Going to `/` first meant every suite paid a full
 * app boot — store, events, every asset — before it had a session, and on a loaded CI
 * runner that boot alone went past `goto`'s default 30s (`Timeout 30000ms exceeded`,
 * a thrown suite, and no checks recorded). `/api/health` can answer 503 (up, no model
 * key) and that is fine: the page loads either way.
 */
export async function signInDev(browser, base, email, { timeout = 60_000 } = {}) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(`${base}/api/health`, { waitUntil: 'domcontentloaded', timeout });
  const status = await page.evaluate(async (mail) => {
    const r = await fetch('/api/auth/dev', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: mail }),
    });
    return r.status;
  }, email);
  const cookies = await ctx.cookies();
  await ctx.close();
  return { status, cookies };
}

/**
 * Take a diagnostic screenshot, and never fail the suite for it.
 *
 * The paths point at `/tmp/opencode/preview`, which exists on a developer box and not
 * on a CI runner. A missing directory makes `screenshot` throw, and a throw here used
 * to abort the whole viewport after its checks had already passed — a passing suite
 * reported as red over a picture nobody asked for. Screenshots are evidence, not
 * assertions.
 */
export async function shot(page, file, { timeout = 20_000 } = {}) {
  try {
    await page.screenshot({ path: file, timeout });
    return true;
  } catch {
    return false;
  }
}
