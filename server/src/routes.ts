import crypto from 'node:crypto';
import { Hono, type Context } from 'hono';
import { getConnInfo } from '@hono/node-server/conninfo';
import { streamSSE } from 'hono/streaming';
import { db, now } from './db.js';
import { env } from './env.js';
import { newId } from './lib/ids.js';
import { authorizationUrl, exchangeCode, workosConfigured } from './lib/workos.js';
import { hub } from './lib/hub.js';
import { createSession, destroySession, isOwnerKey, requireUser, userFromCookieHeader, type AuthVars } from './lib/auth.js';
import { checkPassword, passwordAuth } from './lib/password.js';
import { CapabilityError } from './lib/capability-error.js';
import { isEmailAllowed } from './lib/email-allowlist.js';
import { devLoginAllowed } from './lib/dev-login-guard.js';
import { clientKey, rateLimited, rateLimitedUntrusted, retryAfterSeconds } from './lib/rate-limit.js';
import { mayResumeConnect } from './lib/connect-resume.js';
import { allLive, appendRow, clearConversation, emitBot, getBot, getBotRow, getRow, listBots, listRoutines, listRows, listTasks, toRoutine, updateRow } from './store.js';
import { enqueue, interrupt, resolveApproval } from './agent/loop.js';
import { computerState, ensureComputer, forgetBotFiles, readyScreen, refreshComputer, releaseScreen, suspendComputer } from './computer.js';
import { assignEngine, provisionEngine, removeEngine, syncPersona } from './engine.js';
import { deleteMemory, listMemories, memoryBot } from './engine-memory.js';
import { conversationGenerations, firstExchange, listConversations, setConversationTitle } from './conversations.js';
import { fallbackTitle } from './agent/session-title.js';
import { orgo } from './orgo.js';
import { box, libraryDirFor } from './box.js';
import { catalog, connectedToolkits, disconnect, startConnect, toolkitInfo } from './composio.js';
import { runRoutine, scheduleRoutine, unscheduleRoutine } from './routines.js';
import { deleteEventTrigger } from './triggers.js';
import { dispatchRoomMessage } from './agent/rooms.js';
import { voiceApi } from './voice.js';
import type { AvatarColor, AvatarShape, Toolkit } from './types.js';

export const api = new Hono<AuthVars>();

const SHAPES: AvatarShape[] = ['blob', 'pebble', 'bean', 'egg', 'squircle', 'tablet', 'capsule', 'cylinder', 'hex', 'gem', 'crystal', 'wedge', 'shield', 'dome', 'arch', 'cloud', 'teardrop', 'leaf', 'square', 'sparkle', 'clover', 'flower', 'heart', 'house', 'star'];
const COLORS: AvatarColor[] = ['black', 'brown', 'red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'violet', 'magenta', 'gray'];

function hashPick<T>(id: string, list: T[]): T {
  let h = 0x811c9dc5;
  for (const ch of id) { h ^= ch.charCodeAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
  return list[h % list.length];
}

/** JSON that is safe inside an inline <script>: `<` cannot close the tag, U+2028/2029 cannot break the statement. */
export function jsonForScript(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

/** Thrown for things the user can fix; the message is shown to them. */
class UserError extends Error {}

/**
 * A page size from a query string, bounded.
 *
 * `Number('abc')` is NaN and `Number('1e999')` is Infinity; bound into SQLite both are a
 * datatype error (500) and into `Array.slice` they are 0 items. A negative number is the
 * worse case in SQL: SQLite reads a negative `LIMIT` as "no limit", so `?limit=-1` served
 * the whole table past the documented cap. Anything unreadable gets the default.
 */
export function boundedLimit(raw: string | undefined, fallback: number, max: number): number {
  const n = Math.trunc(Number(raw ?? fallback));
  return Number.isFinite(n) && n > 0 ? Math.min(n, max) : fallback;
}

/**
 * A ceiling on the endpoints that run before a session exists. Each bucket is
 * per client, so one noisy address cannot lock everyone else out.
 *
 * `ponytail:` provisional numbers, not a capacity plan. They stop one script or
 * one address; the real values are an operator decision.
 */
const LIMITS = {
  // Sign in: a human types an email a few times at most, a script types thousands.
  dev: { limit: 10, windowMs: 5 * 60_000 },
  owner: { limit: 10, windowMs: 5 * 60_000 },
  signInStart: { limit: 20, windowMs: 5 * 60_000 },
  // A used link is deleted, so this only bounds guessing.
  link: { limit: 20, windowMs: 5 * 60_000 },
  // Authenticated, and the only route that spends model tokens per call.
  turns: { limit: 60, windowMs: 60_000 },
  // Cheap but abusable owner actions that change state.
  actions: { limit: 20, windowMs: 60_000 },
} as const;

/** One 429 body for every limited path: it says "wait", not which wall was hit. */
function tooMany(c: Context<AuthVars>, key: string) {
  return c.json({ error: 'too many requests' }, 429, { 'Retry-After': String(retryAfterSeconds(key)) });
}

/** The socket address, when this request came straight to us. */
function remoteAddress(c: Context<AuthVars>): string | undefined {
  try { return getConnInfo(c).remote.address; } catch { return undefined; }
}

type IpBucket = 'dev' | 'owner' | 'signInStart' | 'link';
type UserBucket = 'turns' | 'actions';

/**
 * Pre-auth limit. `ip:` pool, because an unauthenticated caller can mint keys.
 * Every sign-in route goes through here before it touches the database.
 */
function withinIpLimit(c: Context<AuthVars>, bucket: IpBucket): Response | null {
  const { limit, windowMs } = LIMITS[bucket];
  const key = `ip:${clientKey(c.req.raw.headers, remoteAddress(c))}`;
  return rateLimitedUntrusted(key, limit, windowMs) ? tooMany(c, key) : null;
}

/**
 * Signed-in limit. `user:` pool, keyed by the session's user, so a user behind a
 * shared address (office NAT, a proxy) never spends anyone else's budget.
 */
function withinUserLimit(c: Context<AuthVars>, bucket: UserBucket): Response | null {
  const { limit, windowMs } = LIMITS[bucket];
  const key = `user:${c.get('user').id}`;
  return rateLimited(key, limit, windowMs) ? tooMany(c, key) : null;
}

const agentCount = (userId: string) => (db.prepare("SELECT COUNT(*) n FROM bots WHERE user_id=? AND COALESCE(kind,'agent')<>'room' AND COALESCE(hidden,0)=0").get(userId) as any).n as number;

function createBot(userId: string, b: { name: string; label?: string; description?: string; instructions?: string; avatarShape?: string; avatarColor?: string; mode?: string; isPrimary?: boolean }) {
  // Every bot needs a screen of its own, and screens belong to one account: another
  // user's bots must not count against this team.
  if (agentCount(userId) >= env.maxBots) throw new UserError(`The team is full: the computer has room for ${env.maxBots} bots. Remove one to add another.`);
  const id = newId('bot');
  const shape = SHAPES.includes(b.avatarShape as AvatarShape) ? b.avatarShape : hashPick(id, SHAPES.slice(0, 13));
  const color = COLORS.includes(b.avatarColor as AvatarColor) ? b.avatarColor : hashPick(id, COLORS.filter((c) => c !== 'black'));
  db.prepare(
    'INSERT INTO bots(id,user_id,name,label,description,instructions,avatar_shape,avatar_color,mode,is_primary,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(id, userId, b.name.trim().slice(0, 60) || 'New Bot', b.label ?? '', b.description ?? '', b.instructions ?? '', shape, color, b.mode === 'teammate' ? 'teammate' : 'personal', b.isPrimary ? 1 : 0, now(), now());
  // The first bot is the agent that already runs on the computer; the others get an engine of their own.
  if (assignEngine(id) === 'managed') provisionEngine(id);
  hub.emit(userId, { type: 'roster' });
  return getBot(id)!;
}

/**
 * The staff wall. This app is internal: a session here reaches tools that read and
 * write the host (`shell`, `computer_*`, the file tools), so a fan must never hold
 * one — "chat only" is not a boundary you can draw over a session that can also
 * `rm` the box. Fans belong in the game / antinrml.com, which uses Google OAuth.
 *
 * Every entry point calls `isStaffEmail` BEFORE anything is written, so a refusal
 * has no side effects: no user row, no Bot, no session. One predicate, one rule.
 */
const isStaffEmail = (email: string) =>
  isEmailAllowed(email, { allowedEmails: env.allowedEmails, allowedEmailDomains: env.allowedEmailDomains });

/**
 * What a refused person is told. Deliberately says nothing about which list
 * refused, whether the address exists, or that an allowlist exists at all.
 */
const REFUSED = 'This app is for the AntiNRML team.';

/** One log line per refusal: which path refused, never the address or a secret. */
function logRefusal(path: string) {
  console.warn(`[auth] refused sign-in via ${path}: address is not on the staff allowlist`);
}

function findOrCreateUser(email: string, name?: string, preferId?: string) {
  // The allow-list is checked before the lookup, not after it, and again here even
  // though every route checks first: this function is the only thing that inserts,
  // so its own gate is what makes "refused means no row" true no matter who calls
  // it. An account created while the list was empty must stop working once the
  // list is set, or the list would only ever gate new arrivals. The predicate and
  // its four cases live in lib/email-allowlist.ts.
  if (!isStaffEmail(email)) throw new UserError(REFUSED);
  const existing = db.prepare('SELECT * FROM users WHERE lower(email)=lower(?)').get(email) as any;
  if (existing) return { id: existing.id as string, isNew: false };
  const id = preferId ?? newId('usr');
  db.prepare('INSERT INTO users(id,email,name,created_at) VALUES (?,?,?,?)').run(id, email, name ?? email.split('@')[0], now());
  createBot(id, { name: env.primaryBotName, label: env.primaryBotLabel, description: 'Your main point of contact. Checks in proactively and coordinates work with your other Bots.', avatarShape: 'blob', avatarColor: 'black', isPrimary: true });
  return { id, isNew: true };
}

// ---------- auth ----------

api.get('/auth/me', async (c) => {
  const user = userFromCookieHeader(c.req.header('cookie'));
  const pw = await passwordAuth();
  return c.json({ user, devLogin: env.devLogin, passwordLogin: pw.enabled });
});

/**
 * WorkOS sign-in.
 *
 * `state` IS the `login_attempts` row id: `newId()` is 9 random bytes (unguessable),
 * the row is deleted before the code exchange (single use), and the table needs no
 * schema change on a live production database.
 */
const LOGIN_ATTEMPT_TTL_MS = 10 * 60_000;
const workosCallbackUrl = () => `${env.serverUrl}/api/auth/workos/callback`;
const loginFailed = (c: Context<AuthVars>) => c.redirect(`${env.appUrl}/?login=failed`);
/** Same landing page, different flag: the person was signed in fine, just not staff. */
const loginRefused = (c: Context<AuthVars>) => c.redirect(`${env.appUrl}/?login=refused`);

/**
 * Sign-in being unconfigured is a deployment state, not a crash: answer 503 with a
 * readable body and log it once. An unhandled throw here is the 500 that this
 * handler was rewritten to stop producing.
 */
let unconfiguredLogged = false;
function signInNotConfigured(c: Context<AuthVars>) {
  if (!unconfiguredLogged) {
    unconfiguredLogged = true;
    console.warn(`[auth] sign-in not configured (AUTH_PROVIDER=${env.authProvider}); set WORKOS_API_KEY and WORKOS_CLIENT_ID. The Composio Google sign-in is gone from this app: it is fan-facing, and Google OAuth belongs to the game and antinrml.com.`);
  }
  return c.json({ error: 'sign-in not configured' }, 503);
}

/** True when the operator has listed anybody at all; an empty allowlist admits nobody. */
const allowlistConfigured = () => env.allowedEmails.length > 0 || env.allowedEmailDomains.length > 0;

/**
 * Staff sign-in: WorkOS AuthKit with a non-empty allowlist.
 *
 * This path used to fork to Composio-managed Google, which is a fan-facing flow
 * (any Google account could start it and land on a sign-up). Google OAuth belongs
 * to the game and antinrml.com, so that fork is gone: this app only runs AuthKit,
 * and AuthKit is walled by the allowlist. The old `/auth/google/callback` is gone too:
 * its start half had already been deleted, and it read `connected_account_id` from
 * the query string with no TTL and no cookie binding, so all it could ever do was
 * turn a caller-supplied id into a session.
 *
 * The wall in code is necessary but not sufficient: AuthKit's hosted page is
 * WorkOS's, and by default it offers a "Sign up" form. The operator must also, in
 * the WorkOS dashboard (Authentication → AuthKit / User Management):
 *   1. turn sign-up OFF (AuthKit → "Sign-up" / "Allow sign-ups" disabled), so the
 *      hosted page only offers a sign-in form; and
 *   2. enable email-domain restriction for the staff domain(s)
 *      (Authentication → "Email domains" / organization domain verification),
 *      matching ALLOWED_EMAIL_DOMAINS, so a stranger's address is rejected before
 *      it ever comes back here.
 * Only then does the hosted page stop advertising registration. This server does
 * not call the WorkOS API: the switch is the operator's.
 *
 * Even with both set, this server creates a user row only after an allowlisted
 * address finishes a code exchange (see the callback below), so a stranger who
 * somehow got an AuthKit session still gets no row, no Bot and no session here.
 */
api.get('/auth/google/start', async (c) => {
  // The start route writes a login_attempts row on every call, so it needs the
  // same ceiling as the rest of sign-in.
  const limited = withinIpLimit(c, 'signInStart');
  if (limited) return limited;
  if (env.authProvider === 'composio' || !workosConfigured()) return signInNotConfigured(c);
  // Fail closed *before* the redirect: with no allowlist entry there is nobody to
  // admit, so sending a browser to the identity provider would only advertise a
  // sign-up form that can never finish.
  if (!allowlistConfigured()) {
    logRefusal('GET /auth/google/start');
    return loginRefused(c);
  }
  try {
    const state = newId('state');
    // Opportunistic cleanup so abandoned attempts do not accumulate.
    db.prepare('DELETE FROM login_attempts WHERE created_at < ?').run(now() - LOGIN_ATTEMPT_TTL_MS);
    // provisional_user_id is unused on this path: the profile comes back from the code.
    db.prepare('INSERT INTO login_attempts(id,provisional_user_id,connected_account_id,created_at) VALUES (?,?,?,?)').run(state, '', null, now());
    return c.redirect(authorizationUrl({ redirectUri: workosCallbackUrl(), state }));
  } catch (e: any) {
    console.error('[auth] workos start', e?.message ?? e);
    return c.json({ error: 'sign-in unavailable' }, 503);
  }
});

api.get('/auth/workos/callback', async (c) => {
  // A code exchange is a call to a paid third party with a secret; bound it.
  const limited = withinIpLimit(c, 'signInStart');
  if (limited) return limited;
  if (!workosConfigured()) return signInNotConfigured(c);
  const state = c.req.query('state') ?? '';
  const code = c.req.query('code') ?? '';
  // No state, no code, or a state we never issued (or issued over ten minutes ago):
  // refuse. The reason never reaches the browser.
  if (!state || !code) return loginFailed(c);
  const live = db.prepare('SELECT 1 FROM login_attempts WHERE id=? AND created_at>=?').get(state, now() - LOGIN_ATTEMPT_TTL_MS);
  if (!live) return loginFailed(c);
  // Consumed before the exchange, so a replay of the same state finds nothing.
  db.prepare('DELETE FROM login_attempts WHERE id=?').run(state);
  try {
    const profile = await exchangeCode(code);
    // The wall is checked on the profile, before any row or session exists, so a
    // refused sign-in leaves the database exactly as it was.
    if (!isStaffEmail(profile.email)) {
      logRefusal('GET /auth/workos/callback');
      return loginRefused(c);
    }
    // A row is created only now: allowlisted *and* a finished AuthKit exchange.
    const { id } = findOrCreateUser(profile.email, profile.name);
    createSession(c, id);
    return c.redirect(`${env.appUrl}/`);
  } catch (e: any) {
    console.error('[auth] workos callback', e?.message ?? e);
    return loginFailed(c);
  }
});

// `/auth/google/callback` used to live here. Its start half was already deleted, so
// nothing could create the attempt row it read, and it trusted `connected_account_id`
// from the query string with no TTL and no cookie binding. A route whose only inputs
// are attacker-supplied and whose only output is a session is a liability even when
// its own precondition is missing, so the route, `googleProfile` and the
// `deleteConnection` it needed are gone: this app signs in through AuthKit only.

/**
 * Password sign-in. The password is shared with whatever set AUTH_PASSWORD (MSO
 * does this with OS_LOGIN_PASSWORD); this server only keeps its scrypt hash.
 *
 * Rate limited in memory: five failures per address per fifteen minutes. A
 * password endpoint without a limit is a guessing oracle, and the limit has to
 * survive a restart badly enough that in-memory is the honest trade: losing it
 * on restart only gives an attacker five more guesses.
 */
const passwordAttempts = new Map<string, { count: number; resetAt: number }>();
const MAX_ATTEMPTS = 5;
const ATTEMPT_WINDOW_MS = 15 * 60_000;

// Same identity rule as the rest of the limiter: the trusted hop from the end of
// the chain, never the first (a caller can write the first one). MAX_ATTEMPT_KEYS
// bounds this map so a rotating address cannot grow it without limit.
function attemptKey(c: Context<AuthVars>): string {
  return clientKey(c.req.raw.headers, remoteAddress(c));
}
const MAX_ATTEMPT_KEYS = 4096;

api.post('/auth/password', async (c) => {
  const auth = await passwordAuth();
  if (!auth.enabled) return c.json({ error: 'password sign-in is not configured' }, 501);

  const key = attemptKey(c);
  const now_ = Date.now();
  const rec = passwordAttempts.get(key);
  if (rec && rec.resetAt > now_ && rec.count >= MAX_ATTEMPTS) {
    const wait = Math.ceil((rec.resetAt - now_) / 60_000);
    return c.json({ error: `Too many attempts. Try again in ${wait} minute${wait === 1 ? '' : 's'}.` }, 429);
  }

  const body = await c.req.json<{ email?: unknown; password?: unknown }>().catch(() => ({} as any));
  const email = typeof body.email === 'string' ? body.email.trim() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  if (!email.includes('@') || !password) return c.json({ error: 'email and password are required' }, 400);

  // Staff check first, before `checkPassword`: a refused address must not even be
  // an offline guessing oracle, and it must not learn that the password was right.
  // Same body as a wrong password, so the refusal says nothing about the address.
  if (!isStaffEmail(email)) {
    logRefusal('POST /auth/password');
    return c.json({ error: REFUSED }, 403);
  }

  const ok = await checkPassword(password);
  if (!ok) {
    const next = rec && rec.resetAt > now_ ? { count: rec.count + 1, resetAt: rec.resetAt } : { count: 1, resetAt: now_ + ATTEMPT_WINDOW_MS };
    if (passwordAttempts.size >= MAX_ATTEMPT_KEYS && !passwordAttempts.has(key)) {
      // Reclaim expired entries first; only then drop the coldest live one.
      for (const [k, v] of passwordAttempts) if (v.resetAt <= now_) passwordAttempts.delete(k);
      while (passwordAttempts.size >= MAX_ATTEMPT_KEYS) {
        const oldest = passwordAttempts.keys().next();
        if (oldest.done) break;
        passwordAttempts.delete(oldest.value);
      }
    }
    passwordAttempts.set(key, next);
    console.warn(`[auth] failed password attempt for ${email} from ${key} (${next.count}/${MAX_ATTEMPTS})`);
    // Same message either way: never say whether the address exists.
    return c.json({ error: 'Wrong email or password.' }, 403);
  }
  passwordAttempts.delete(key);
  try {
    const { id } = findOrCreateUser(email);
    createSession(c, id);
    return c.json({ ok: true });
  } catch (e: any) {
    return c.json({ error: e instanceof UserError ? e.message : 'could not sign in' }, 403);
  }
});

api.post('/auth/dev', async (c) => {
  const limited = withinIpLimit(c, 'dev');
  if (limited) return limited;
  const { email, name } = await c.req.json<{ email: string; name?: string }>().catch(() => ({} as any));
  if (!email?.includes('@')) return c.json({ error: 'email required' }, 400);
  // One pure decision (lib/dev-login-guard.ts): flag, production signal, loopback
  // peer, and the same staff allowlist every other path uses. Credential-less
  // sign-in must never be a way around the wall.
  const verdict = devLoginAllowed({
    flag: env.devLogin,
    production: env.production,
    forwardedFor: c.req.header('x-forwarded-for') ?? null,
    // The socket peer, so a directly-exposed server ignores a header the caller
    // wrote. `remoteAddress` returns undefined only in a non-node harness.
    remote: remoteAddress(c),
    staff: isStaffEmail(email),
  });
  if (!verdict.allowed) {
    if (verdict.reason === 'not-staff') logRefusal('POST /auth/dev');
    // Plain, and the same word for every other gate: the reason is the operator's
    // business, not the caller's.
    return c.json({ error: verdict.reason === 'not-staff' ? REFUSED : 'disabled' }, 403);
  }
  try {
    const { id } = findOrCreateUser(email, name);
    createSession(c, id);
    return c.json({ ok: true });
  } catch (e: any) {
    return c.json({ error: e instanceof UserError ? e.message : 'could not sign in' }, 403);
  }
});

/** One-time sign-in links made by the owner endpoint. Kept in memory: a restart drops them. */
const signInLinks = new Map<string, { userId: string; expires: number }>();

// Sign-in for whoever runs the server, without Google: the key only exists on the machine (see isOwnerKey).
// With `link`, it answers with a link that signs one browser in, once (scripts/sign-in-link.sh).
api.post('/auth/owner', async (c) => {
  if (!isOwnerKey((c.req.header('authorization') ?? '').replace(/^Bearer\s+/i, ''))) return c.json({ error: 'forbidden' }, 403);
  const limited = withinIpLimit(c, 'owner');
  if (limited) return limited;
  const { email, name, link } = await c.req.json<{ email: string; name?: string; link?: boolean }>().catch(() => ({} as any));
  if (!email?.includes('@')) return c.json({ error: 'email required' }, 400);
  // The key logic above is untouched: this is still the one route for whoever runs
  // the server. But the key must not buy a session the allowlist refuses, or the
  // owner shortcut becomes a way to mint a host-capable session for any address.
  if (!isStaffEmail(email)) {
    logRefusal('POST /auth/owner');
    return c.json({ error: REFUSED }, 403);
  }
  try {
    const { id } = findOrCreateUser(email, name);
    if (link) {
      const token = crypto.randomBytes(24).toString('base64url');
      signInLinks.set(token, { userId: id, expires: Date.now() + 15 * 60_000 });
      return c.json({ ok: true, url: `${env.appUrl}/api/auth/link/${token}` });
    }
    createSession(c, id);
    return c.json({ ok: true });
  } catch (e: any) {
    return c.json({ error: e instanceof UserError ? e.message : 'could not sign in' }, 403);
  }
});

api.get('/auth/link/:token', async (c) => {
  const limited = withinIpLimit(c, 'link');
  if (limited) return limited;
  const token = c.req.param('token');
  const l = signInLinks.get(token);
  // Deleted before it is validated, so a link works once even if a second request races it.
  signInLinks.delete(token);
  if (!l || l.expires < Date.now()) return c.text('This sign-in link was already used or has expired. Ask for a new one.', 410);
  createSession(c, l.userId);
  return c.redirect('/');
});

api.post('/auth/logout', (c) => { destroySession(c); return c.json({ ok: true }); });

// everything below requires a session
api.use('/*', async (c, next) => {
  if (c.req.path.startsWith('/api/auth/') || c.req.path.startsWith('/api/apps/callback') || c.req.path === '/api/health') return next();
  return requireUser(c, next);
});

// ---------- events (SSE) ----------

api.get('/events', (c) => {
  const user = c.get('user');
  return streamSSE(c, async (stream) => {
    const queue: string[] = [];
    let wake: (() => void) | null = null;
    const unsub = hub.subscribe(user.id, (ev) => { queue.push(JSON.stringify(ev)); wake?.(); });
    stream.onAbort(() => { unsub(); wake?.(); });
    await stream.writeSSE({ data: JSON.stringify({ type: 'hello', serverTime: now() }) });
    while (!stream.aborted) {
      if (!queue.length) {
        await Promise.race([new Promise<void>((r) => (wake = r)), new Promise((r) => setTimeout(r, 20_000))]);
        wake = null;
        if (!queue.length) { await stream.writeSSE({ data: JSON.stringify({ type: 'ping' }) }); continue; }
      }
      while (queue.length) await stream.writeSSE({ data: queue.shift()! });
    }
    unsub();
  });
});

// ---------- bots ----------

const ownBot = (userId: string, id: string) => {
  const b = getBotRow(id);
  return b && b.user_id === userId ? b : null;
};

api.get('/bots', (c) => c.json({ bots: listBots(c.get('user').id), live: allLive(c.get('user').id) }));

api.post('/bots', async (c) => {
  const body = await c.req.json();
  try {
    return c.json({ bot: createBot(c.get('user').id, body) });
  } catch (e: any) {
    if (e instanceof UserError) return c.json({ error: e.message }, 409);
    throw e;
  }
});

api.patch('/bots/:id', async (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  const p = await c.req.json();
  const cols: Record<string, string> = { name: 'name', label: 'label', description: 'description', instructions: 'instructions', avatarShape: 'avatar_shape', avatarColor: 'avatar_color', mode: 'mode', effort: 'effort', pinned: 'pinned', voice: 'voice', voiceSpeed: 'voice_speed', voiceLanguage: 'voice_language' };
  for (const [k, col] of Object.entries(cols)) {
    if (p[k] !== undefined) db.prepare(`UPDATE bots SET ${col}=?, updated_at=? WHERE id=?`).run(typeof p[k] === 'boolean' ? (p[k] ? 1 : 0) : p[k], now(), b.id);
  }
  if (b.kind !== 'room') {
    if (['name', 'label', 'description'].some((k) => p[k] !== undefined)) syncPersona(b.id);
    // Its desktop carries its name and colour: dress the screen again, if it has one.
    const looks = ['name', 'label', 'avatarShape', 'avatarColor'].some((k) => p[k] !== undefined);
    if (looks && db.prepare('SELECT 1 FROM screens WHERE bot_id=?').get(b.id)) {
      readyScreen(b.user_id, b.id, { redress: true }).catch((e) => console.warn('[computer] redress failed', e?.message ?? e));
    }
  }
  emitBot(b.id);
  return c.json({ bot: getBot(b.id) });
});

api.delete('/bots/:id', async (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  interrupt(b.id);
  for (const r of listRoutines(b.id)) {
    unscheduleRoutine(r.id);
    await deleteEventTrigger(r.id).catch(() => {});
  }
  if (b.kind !== 'room') {
    await removeEngine(b.id).catch((e) => console.warn('[engine] remove failed', e?.message ?? e));
    await releaseScreen(b.id).catch((e) => console.warn('[computer] release failed', e?.message ?? e));
    await forgetBotFiles(b.id).catch((e) => console.warn('[computer] cleanup failed', e?.message ?? e));
  }
  db.prepare('DELETE FROM screens WHERE bot_id=?').run(b.id);
  db.prepare('DELETE FROM bots WHERE id=?').run(b.id);
  hub.emit(c.get('user').id, { type: 'roster' });
  return c.json({ ok: true });
});

api.post('/bots/:id/primary', (c) => {
  const user = c.get('user');
  const b = ownBot(user.id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  db.prepare('UPDATE bots SET is_primary = (id = ?) WHERE user_id=?').run(b.id, user.id);
  hub.emit(user.id, { type: 'roster' });
  return c.json({ ok: true });
});

api.post('/bots/:id/read', (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  db.prepare('UPDATE bots SET unread=0 WHERE id=?').run(b.id);
  emitBot(b.id);
  return c.json({ ok: true });
});

// ---------- conversation ----------

api.get('/bots/:id/rows', (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  const beforeSeqRaw = Number(c.req.query('beforeSeq'));
  const beforeSeq = Number.isFinite(beforeSeqRaw) && beforeSeqRaw > 0 ? beforeSeqRaw : undefined;
  // `generation` lets the conversation list open a past chat. It is bounded to what
  // this bot actually has, so naming a generation cannot read another bot's rows.
  const asked = c.req.query('generation') ? Number(c.req.query('generation')) : undefined;
  const generation = asked !== undefined && conversationGenerations(b.id).includes(asked) ? asked : b.generation;
  return c.json({ generation, rows: listRows(b.id, { beforeSeq, generation, limit: boundedLimit(c.req.query('limit'), 200, 500) }) });
});

/**
 * Every conversation this bot has had, newest first.
 *
 * A generation with rows but no stored title gets one now: a conversation that
 * predates this feature (or whose model call failed) should still be listed under
 * something a person recognises, rather than as "Untitled".
 */
api.get('/bots/:id/conversations', (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  const stored = new Map(listConversations(b.id).map((x) => [x.generation, x]));
  const generations = conversationGenerations(b.id);
  if (!generations.includes(b.generation)) generations.unshift(b.generation);
  const conversations = generations.map((generation) => {
    const row = stored.get(generation);
    if (row && row.title) return row;
    const { user } = firstExchange(b.id, generation);
    return {
      botId: b.id,
      generation,
      title: user ? fallbackTitle(user) : generation === b.generation ? 'New chat' : `Chat ${generation}`,
      source: 'fallback' as const,
      createdAt: row?.createdAt ?? now(),
      updatedAt: row?.updatedAt ?? now(),
    };
  });
  return c.json({ current: b.generation, conversations });
});

/** Rename a conversation. Empty text clears the title so the fallback takes over. */
api.patch('/bots/:id/conversations/:generation', async (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  const generation = Number(c.req.param('generation'));
  if (!conversationGenerations(b.id).includes(generation) && generation !== b.generation) {
    return c.json({ error: 'not found' }, 404);
  }
  const body = await c.req.json<{ title?: unknown }>().catch(() => ({} as { title?: unknown }));
  if (typeof body.title !== 'string') return c.json({ error: 'title required' }, 400);
  const title = body.title.trim();
  if (!title) {
    db.prepare('DELETE FROM conversations WHERE bot_id=? AND generation=?').run(b.id, generation);
    const { user } = firstExchange(b.id, generation);
    return c.json({ title: user ? fallbackTitle(user) : 'New chat', source: 'fallback' });
  }
  const saved = setConversationTitle(b.id, generation, title, 'model');
  return c.json({ title: saved.title, source: saved.source });
});

api.post('/bots/:id/messages', async (c) => {
  // The one route that spends model tokens per call: checked before any work.
  const limited = withinUserLimit(c, 'turns');
  if (limited) return limited;
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  const { text } = await c.req.json<{ text: string }>();
  if (!text?.trim()) return c.json({ error: 'empty' }, 400);
  const row = appendRow(b.id, 'message', { type: 'message', role: 'user', text: text.trim() });
  // Group chats dispatch to their member Bots instead of running their own loop.
  if (b.kind === 'room') dispatchRoomMessage(b.id, text.trim(), enqueue);
  // Any pending question card is answered by a free-text message.
  else enqueue(b.id, { type: 'user', text: text.trim() });
  return c.json({ row });
});

api.post('/bots/:id/interrupt', (c) => {
  const limited = withinUserLimit(c, 'actions');
  if (limited) return limited;
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  interrupt(b.id);
  return c.json({ ok: true });
});

api.post('/bots/:id/fresh', (c) => {
  const limited = withinUserLimit(c, 'actions');
  if (limited) return limited;
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  interrupt(b.id);
  clearConversation(b.id);
  emitBot(b.id);
  return c.json({ ok: true });
});

api.post('/approvals/:id', async (c) => {
  // The body is user-controlled: a typo must not read as consent.
  const body = await c.req.json<{ decision?: unknown }>().catch(() => ({}) as { decision?: unknown });
  const decision = body.decision;
  if (decision !== 'allow' && decision !== 'always' && decision !== 'deny') {
    return c.json({ error: 'decision must be allow, always or deny' }, 400);
  }
  try { resolveApproval(c.get('user').id, c.req.param('id'), decision); } catch { return c.json({ error: 'not found' }, 404); }
  return c.json({ ok: true });
});

api.post('/bots/:id/cards/:seq/answer', async (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  const row = getRow(b.id, Number(c.req.param('seq')));
  const { answer } = await c.req.json<{ answer: string }>();
  if (!row || row.body.type !== 'card' || row.body.card !== 'question') return c.json({ error: 'not a question' }, 400);
  updateRow(b.id, row.seq, { ...row.body, status: 'answered', answer });
  appendRow(b.id, 'message', { type: 'message', role: 'user', text: answer });
  enqueue(b.id, { type: 'user', text: `[Answer to "${row.body.question}"] ${answer}` });
  return c.json({ ok: true });
});

api.post('/bots/:id/cards/:seq/dismiss', (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  const row = getRow(b.id, Number(c.req.param('seq')));
  if (!row || row.body.type !== 'card') return c.json({ error: 'not a card' }, 400);
  const body: any = { ...row.body, status: row.body.card === 'connect' ? 'skipped' : 'dismissed' };
  updateRow(b.id, row.seq, body);
  if (row.body.card === 'connect') enqueue(b.id, { type: 'system', text: `The user skipped connecting ${row.body.toolkitName}. Continue without it.` });
  return c.json({ ok: true });
});

// ---------- routines / tasks / memories ----------

api.get('/bots/:id/routines', (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  return b ? c.json({ routines: listRoutines(b.id) }) : c.json({ error: 'not found' }, 404);
});

api.patch('/routines/:id', async (c) => {
  const r = db.prepare('SELECT r.* FROM routines r JOIN bots b ON b.id=r.bot_id WHERE r.id=? AND b.user_id=?').get(c.req.param('id'), c.get('user').id) as any;
  if (!r) return c.json({ error: 'not found' }, 404);
  // Read as `unknown` on purpose. This used to destructure `{ enabled }` straight into a
  // truthiness test, so `{}`, `{"enabled":null}`, `{"enabled":0}` and a body that is not
  // JSON at all all paused the routine — a silent stop of scheduled work caused by a typo.
  const body = await c.req.json<{ enabled?: unknown }>().catch(() => ({}) as { enabled?: unknown });
  const enabled = body?.enabled;
  if (enabled !== true && enabled !== false) {
    return c.json({ error: 'enabled must be true or false' }, 400);
  }
  db.prepare('UPDATE routines SET enabled=? WHERE id=?').run(enabled ? 1 : 0, r.id);
  const next = toRoutine(db.prepare('SELECT * FROM routines WHERE id=?').get(r.id));
  enabled ? scheduleRoutine(next) : unscheduleRoutine(r.id);
  hub.emit(c.get('user').id, { type: 'routines', botId: r.bot_id });
  return c.json({ routine: next });
});

api.post('/routines/:id/run', (c) => {
  const r = db.prepare('SELECT r.* FROM routines r JOIN bots b ON b.id=r.bot_id WHERE r.id=? AND b.user_id=?').get(c.req.param('id'), c.get('user').id) as any;
  if (!r) return c.json({ error: 'not found' }, 404);
  runRoutine(r.id);
  return c.json({ ok: true });
});

api.delete('/routines/:id', async (c) => {
  const r = db.prepare('SELECT r.* FROM routines r JOIN bots b ON b.id=r.bot_id WHERE r.id=? AND b.user_id=?').get(c.req.param('id'), c.get('user').id) as any;
  if (!r) return c.json({ error: 'not found' }, 404);
  unscheduleRoutine(r.id);
  await deleteEventTrigger(r.id);
  db.prepare('DELETE FROM routines WHERE id=?').run(r.id);
  hub.emit(c.get('user').id, { type: 'routines', botId: r.bot_id });
  return c.json({ ok: true });
});

api.get('/bots/:id/tasks', (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  return b ? c.json({ tasks: listTasks(b.id) }) : c.json({ error: 'not found' }, 404);
});

api.get('/tasks', (c) => {
  const rows = db.prepare('SELECT t.* FROM tasks t JOIN bots b ON b.id=t.bot_id WHERE b.user_id=? ORDER BY t.updated_at DESC LIMIT 200').all(c.get('user').id) as any[];
  return c.json({ tasks: rows.map((r) => ({ id: r.id, botId: r.bot_id, title: r.title, state: r.state, note: r.note, updatedAt: r.updated_at })) });
});

api.get('/bots/:id/memories', (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  return c.json({ memories: listMemories(b.id) });
});

api.delete('/memories/:id', (c) => {
  const botId = memoryBot(c.req.param('id'));
  if (!botId || !ownBot(c.get('user').id, botId)) return c.json({ error: 'not found' }, 404);
  deleteMemory(c.req.param('id'));
  return c.json({ ok: true });
});

// ---------- computer ----------

api.get('/computer', async (c) => c.json({ computer: await refreshComputer(c.get('user').id) }));

/** Make sure the computer exists and is awake, then answer with its state. */
api.post('/computer/ensure', async (c) => {
  const userId = c.get('user').id;
  // Awaited: the old fire-and-forget answered with a state from before the wake.
  const error = await ensureComputer(userId).then(
    () => null,
    (e) => {
      // A capability gap is not a wake failure: let the one error envelope answer 501.
      if (e instanceof CapabilityError) throw e;
      return String(e?.message ?? e);
    },
  );
  if (error) console.warn('[computer] ensure failed', error);
  return c.json({ computer: computerState(userId) });
});

api.post('/computer/suspend', async (c) => {
  await suspendComputer(c.get('user').id);
  return c.json({ computer: computerState(c.get('user').id) });
});

api.get('/bots/:id/screenshot', async (c) => {
  const user = c.get('user');
  const b = ownBot(user.id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  const scr = db.prepare('SELECT screen_id FROM screens WHERE bot_id=?').get(b.id) as any;
  if (computerState(user.id).status !== 'running' || !scr) return c.body(null, 204);
  try {
    // Ask the active backend, not Orgo directly: on Docker the box is this user's
    // own container, and env.orgoComputerId is empty.
    const comp = db.prepare('SELECT orgo_id FROM computers WHERE user_id=?').get(user.id) as any;
    if (!comp?.orgo_id) return c.body(null, 204);

    // `?seq=<name>` is the file `computer_screenshot` saved when the model took the
    // picture. Serving it back is the point: a live capture shows the screen now, not
    // what the bot was answering about. Anything that is not one of those names is not
    // a file this route will read, so the path stays inside the bot's own library.
    const seq = c.req.query('seq') ?? '';
    const saved = /^screen-\d+\.png$/.test(seq) ? seq : null;
    if (saved && (env.desktop.mode === 'docker' || env.desktop.mode === 'mso')) {
      try {
        const bytes = await box.computer.readFile(comp.orgo_id, `${libraryDirFor(b.id)}/${saved}`);
        return c.body(new Uint8Array(bytes), 200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
      } catch { /* not saved yet (the write is best-effort): fall through to a live capture */ }
    }

    const s = await box.computer.screenshot(comp.orgo_id, scr.screen_id);
    const b64 = s.image.replace(/^data:[^,]+,/, '');
    return c.body(Buffer.from(b64, 'base64'), 200, { 'Content-Type': s.mime_type ?? 'image/jpeg', 'Cache-Control': 'no-store' });
  } catch {
    return c.body(null, 204);
  }
});

// ---------- apps (Composio marketplace) ----------

api.get('/apps', async (c) => {
  const user = c.get('user');
  const search = (c.req.query('search') ?? '').toLowerCase();
  const category = c.req.query('category') ?? '';
  const [all, connected] = await Promise.all([catalog(), connectedToolkits(user.id).catch(() => new Set<string>())]);
  let items: Toolkit[] = all.map((t) => ({ ...t, connected: connected.has(t.slug) }));
  if (search) items = items.filter((t) => t.name.toLowerCase().includes(search) || t.slug.includes(search) || t.description?.toLowerCase().includes(search));
  if (category) items = items.filter((t) => t.categories.some((x) => x.toLowerCase() === category.toLowerCase()));
  const categories = [...new Set(all.flatMap((t) => t.categories))].sort();
  const connectedApps = all.filter((t) => connected.has(t.slug)).map((t) => ({ ...t, connected: true }));
  return c.json({ apps: items.slice(0, boundedLimit(c.req.query('limit'), 120, 500)), connected: [...connected], connectedApps, categories, total: items.length });
});

api.post('/apps/:slug/connect', async (c) => {
  const user = c.get('user');
  const slug = c.req.param('slug');
  const { botId, seq } = await c.req.json<{ botId?: string; seq?: number }>().catch(() => ({} as any));
  const cb = new URL(`${env.serverUrl}/api/apps/callback`);
  cb.searchParams.set('slug', slug);
  if (botId) cb.searchParams.set('bot', botId);
  if (seq) cb.searchParams.set('seq', String(seq));
  const r = await startConnect(user.id, slug, cb.toString());
  return c.json(r);
});

api.get('/apps/callback', async (c) => {
  const userId = userFromCookieHeader(c.req.header('cookie'))?.id ?? '';
  const rawSlug = c.req.query('slug') ?? '';
  // Unauthenticated and reflected into the page, so only a toolkit-slug shape is accepted.
  const slugOk = /^[a-z0-9_-]{1,64}$/i.test(rawSlug);
  const slug = slugOk ? rawSlug : '';
  const botId = c.req.query('bot');
  const seq = Number(c.req.query('seq') ?? 0);
  const ok = c.req.query('status') !== 'failed';
  const userExists = db.prepare('SELECT 1 FROM users WHERE id=?').get(userId);
  if (userExists && ok && slug) {
    const connected = await connectedToolkits(userId).catch(() => new Set<string>());
    if (connected.has(slug)) {
      hub.emit(userId, { type: 'connections' });
      // Resume the Bot only for the pending connect card that started this flow, and only
      // once. This route is unauthenticated, so any request holding a callback URL could
      // otherwise start a paid turn on someone else's account, and a replay could repeat it.
      const owned = Boolean(botId && ownBot(userId, botId));
      const row = owned && botId && seq ? getRow(botId, seq) : null;
      if (botId && mayResumeConnect({ botId, seq, row, botOwned: owned, slug })) {
        const info = await toolkitInfo(slug);
        updateRow(botId, seq, { ...(row!.body as any), status: 'connected' });
        enqueue(botId, { type: 'system', text: `The user connected ${info?.name ?? slug}. Continue with what you were doing.` });
      }
    }
  }
  // `<` is escaped in the payload so it cannot close the script tag, and the post is
  // addressed to our own origin instead of '*', so a foreign opener learns nothing.
  const payload = jsonForScript({ type: 'grokbot-connected', slug, ok });
  const target = jsonForScript(new URL(env.appUrl).origin);
  c.header('Cache-Control', 'no-store');
  c.header('X-Content-Type-Options', 'nosniff');
  return c.html(`<!doctype html><meta charset="utf-8"><title>Connected</title><body style="font-family:system-ui;padding:40px;text-align:center">${ok ? 'Connected. You can close this window.' : 'Connection failed.'}<script>try{window.opener&&window.opener.postMessage(${payload},${target})}catch(e){};setTimeout(()=>window.close(),800)</script></body>`);
});

api.delete('/apps/:slug', async (c) => {
  await disconnect(c.get('user').id, c.req.param('slug'));
  hub.emit(c.get('user').id, { type: 'connections' });
  return c.json({ ok: true });
});

api.get('/policies', (c) => c.json({ policies: db.prepare('SELECT tool, mode FROM policies WHERE user_id=?').all(c.get('user').id) }));
api.delete('/policies/:tool', (c) => {
  db.prepare('DELETE FROM policies WHERE user_id=? AND tool=?').run(c.get('user').id, c.req.param('tool'));
  return c.json({ ok: true });
});

api.route('/voice', voiceApi);
