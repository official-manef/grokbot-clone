import { db, now } from '../db.js';
import { newId } from '../lib/ids.js';
import { hub } from '../lib/hub.js';
import { box, libraryDirFor, profileDirFor } from '../box.js';
import { env, xSearchAvailable, searchConfigured } from '../env.js';
import { CapabilityError } from '../lib/capability-error.js';
import { generateImage, imageConfigured } from '../providers/image.js';
import { screenFor } from '../computer.js';
import { appendRow, getBotRow, listRoutines, toRoutine, describeCron } from '../store.js';
import { executeComposio, innerToolSlugs, isReadOnlySlug, toolkitInfo } from '../composio.js';
import { appendEngineMemory } from '../engine-memory.js';
import { engineHome } from '../engine.js';
import { scheduleRoutine, unscheduleRoutine, validateRoutineSchedule } from '../routines.js';
import { createEventRoutine, deleteEventTrigger, describeEvent, listTriggerTypes, isEventSchedule } from '../triggers.js';
import { setCheckins } from '../proactive.js';
import { createRoom, postToRoom } from './rooms.js';
import type { ActivityKind } from '../types.js';

export interface ToolCtx {
  userId: string;
  botId: string;
  enqueueBotMessage: (fromBotId: string, toBotId: string, text: string, depth: number) => void;
  depth: number;
}

export interface ToolResult {
  /** Text handed back to the agent. */
  output: string;
  summary?: string;
  /** End the turn after this tool (e.g. a question was asked). */
  endTurn?: boolean;
}

type Impl = (args: any, ctx: ToolCtx) => Promise<ToolResult>;

interface ToolDef {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  activity: ActivityKind;
  label: string;
  impl: Impl;
}

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false });

/**
 * Take a screenshot and return it as a URL the engine can fetch.
 *
 * The tool result crosses into the Hermes engine, which accepts a string, not a
 * content array. So the image is written into the bot's Library and the result
 * names a URL the engine can open: same information, one wire type.
 */
async function shot(ctx: ToolCtx, caption: string): Promise<ToolResult> {
  const { computerId, screenId } = await screenFor(ctx.userId, ctx.botId);
  await new Promise((r) => setTimeout(r, 700));
  const s = await box.computer.screenshot(computerId, screenId);
  const mime = s.mime_type ?? 'image/png';
  const dir = libraryDirFor(ctx.botId);
  const name = `screen-${Date.now()}.png`;
  const b64 = s.image.replace(/^data:[^,]+,/, '');
  const pathOnBox = `${dir}/${name}`;
  try {
    await box.computer.bash(computerId, screenId, `mkdir -p ${dir} && printf '%s' '${b64}' | base64 -d > ${pathOnBox}`, 60);
  } catch { /* the URL below still describes what was captured */ }
  const url = `/api/bots/${ctx.botId}/screenshot?seq=${encodeURIComponent(name)}`;
  return {
    output: `${caption} Screen is ${s.width}x${s.height}px. Image: ${url}`,
    summary: caption,
  };
}

async function onScreen<T>(ctx: ToolCtx, fn: (computerId: string, screenId: string) => Promise<T>) {
  const { computerId, screenId } = await screenFor(ctx.userId, ctx.botId);
  return fn(computerId, screenId);
}

function botByName(userId: string, name: string) {
  return db.prepare('SELECT * FROM bots WHERE user_id=? AND lower(name)=lower(?)').get(userId, name.trim()) as any;
}

/**
 * True when the configured endpoint can serve the hosted `x_search` tool.
 * The predicate lives in env.ts with the rest of the capability contract; this
 * is only the name the tool layer uses.
 */
export const xSearchConfigured = xSearchAvailable;

/** Live X research through the configured endpoint's hosted search tool. Returns the answer text followed by the posts it cites. */
async function xSearch(a: any): Promise<string> {
  if (!xSearchConfigured()) {
    // A gap, not prose: the model reads the shape and stops instead of retrying.
    throw new CapabilityError('x_search');
  }
  const base = env.llm.base.replace(/\/+$/, '');
  const clean = (v: unknown) => (Array.isArray(v) ? v.map((h) => String(h).replace(/^@/, '').trim()).filter(Boolean).slice(0, 10) : []);
  const tool: Record<string, unknown> = { type: 'x_search' };
  const only = clean(a.handles);
  const not = clean(a.exclude_handles);
  // Both fields are accepted together; `else if` silently dropped the exclusion
  // list whenever handles were also given.
  if (only.length) tool.allowed_x_handles = only;
  if (not.length) tool.excluded_x_handles = not;
  const day = /^\d{4}-\d{2}-\d{2}$/;
  if (day.test(String(a.from_date ?? ''))) tool.from_date = a.from_date;
  if (day.test(String(a.to_date ?? ''))) tool.to_date = a.to_date;
  const res = await fetch(`${base}/responses`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.llm.key}`, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(240_000),
    body: JSON.stringify({
      model: env.llm.model,
      store: false,
      tools: [tool],
      input: [
        { role: 'system', content: 'You are a research tool used by another AI agent. Search X and answer the question precisely. For each post you rely on give the author handle, the date, engagement numbers when you can see them, and the link. No preamble and no advice.' },
        { role: 'user', content: String(a.query ?? '') },
      ],
    }),
  });
  if (!res.ok) throw new Error(`X search failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
  const data: any = await res.json();
  const parts: string[] = [];
  const links = new Set<string>();
  for (const item of data.output ?? []) {
    if (item?.type !== 'message') continue;
    for (const c of item.content ?? []) {
      if (typeof c?.text === 'string') parts.push(c.text);
      for (const an of c?.annotations ?? []) if (an?.url) links.add(String(an.url));
    }
  }
  for (const u of data.citations ?? []) if (typeof u === 'string') links.add(u);
  const text = parts.join('\n\n').trim() || 'No answer came back.';
  const sources = [...links].slice(0, 40);
  return (sources.length ? `${text}\n\nSources:\n${sources.map((u) => `- ${u}`).join('\n')}` : text).slice(0, 60000);
}

/**
 * A local web search. Any endpoint that takes `{ query }` with a bearer key and
 * returns a result list; the shapes in the wild are read by `parseResults`.
 */
export const webSearchConfigured = searchConfigured;

/** Bodies above this are not a search response. Refuse before parsing, so a
 *  broken endpoint cannot stream the server out of memory. */
const MAX_SEARCH_BODY = 2 * 1024 * 1024;

async function readCapped(res: Response, limit = MAX_SEARCH_BODY): Promise<string> {
  const declared = Number(res.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > limit) {
    throw new Error(`search endpoint returned ${declared} bytes, over the ${limit}-byte limit`);
  }
  if (!res.body) return '';
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of res.body as AsyncIterable<Uint8Array>) {
    total += chunk.byteLength;
    // No trust in content-length: a chunked response declares nothing.
    if (total > limit) throw new Error(`search endpoint body exceeded the ${limit}-byte limit; refusing to parse it`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function webSearch(a: any): Promise<string> {
  if (!env.search) throw new CapabilityError('web_search');
  const n = Math.min(Math.max(Number(a.max_results ?? 8) || 8, 1), 20);
  const res = await fetch(`${env.search.base}/search`, {
    method: 'POST',
    headers: {
      ...(env.search.key ? { Authorization: `Bearer ${env.search.key}` } : {}),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ query: String(a.query ?? ''), max_results: n }),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await readCapped(res);
  let json: any;
  try { json = text ? JSON.parse(text) : {}; } catch { json = { raw: text }; }
  if (!res.ok) {
    const msg = json?.error?.message ?? json?.detail ?? json?.message ?? `${res.status} ${res.statusText}`;
    const err = new Error(`search endpoint (${res.status}): ${String(msg).slice(0, 300)}`);
    (err as any).status = res.status;
    throw err;
  }
  const results = parseResults(json).slice(0, n);
  if (!results.length) return 'No results came back.';
  // Compact and cited: title, url, snippet. Nothing else survives the hop to the model.
  return results.map((r, i) => `${i + 1}. ${r.title}\n${r.url}${r.snippet ? `\n${r.snippet}` : ''}`).join('\n\n').slice(0, 20000);
}

/**
 * The result array from the shapes search endpoints actually return:
 *
 *   { results: [...] }            generic gateways, Tavily-ish
 *   { web: { results: [...] } }   Brave Search
 *   { organic_results: [...] }    Serper-shaped SERP clones
 *   { organic: [...] }            Serper itself
 *   { items: [...] }              Google CSE
 *   { data: [...] }               some proxies
 *   [...]                         a bare array
 *
 * Anything else is empty, which reads as "no results", not as an error: a
 * provider that answered 200 with a shape we do not know has no results to cite.
 */
const RESULT_LISTS = ['results', 'organic_results', 'organic', 'items'] as const;

export function parseResults(json: any): { title: string; url: string; snippet: string }[] {
  let arr: any = [];
  if (Array.isArray(json)) arr = json;
  else if (Array.isArray(json?.web?.results)) arr = json.web.results;
  else if (Array.isArray(json?.data)) arr = json.data;
  else for (const key of RESULT_LISTS) if (Array.isArray(json?.[key])) { arr = json[key]; break; }

  const out: { title: string; url: string; snippet: string }[] = [];
  for (const item of Array.isArray(arr) ? arr : []) {
    const url = typeof item === 'string' ? item : item?.url ?? item?.link;
    if (typeof url !== 'string' || !url) continue;
    out.push({
      title: String(item?.title ?? item?.name ?? url).slice(0, 300),
      url,
      // Serper: snippet; Google CSE: snippet; Tavily: content; Brave: description.
      snippet: String(item?.snippet ?? item?.description ?? item?.content ?? '').replace(/\s+/g, ' ').trim().slice(0, 600),
    });
  }
  return out;
}

/**
 * What `shell` actually runs as, per backend. The default is a Docker box where
 * a bot is the unprivileged `bot` user; only the shared-computer shape runs as
 * root. A description that says "root" everywhere teaches the model it may
 * install packages and edit system files it cannot touch.
 */
function shellDescription(): string {
  const where =
    env.desktop.mode === 'docker'
      ? 'as the unprivileged `bot` user inside your own container'
      : env.desktop.mode === 'mso'
        ? 'as the account that runs the app on this host (no container in between)'
        : 'as root on the shared computer your team uses';
  return `Run a bash command on your own Linux computer, ${where}. Use for files, scripts, CLIs and quick data work. Output is truncated to 20k characters.`;
}

export const TOOLS: ToolDef[] = [
  {
    name: 'computer_screenshot',
    description: "Take a screenshot of your own computer screen (a Linux desktop that only you use). Use this before acting on the screen.",
    parameters: obj({}),
    activity: 'on_its_computer',
    label: 'Looking at the screen',
    impl: async (_a, ctx) => shot(ctx, 'Current screen.'),
  },
  {
    name: 'computer_click',
    description: 'Click at pixel coordinates on your screen. Returns a fresh screenshot.',
    parameters: obj({ x: { type: 'integer' }, y: { type: 'integer' }, button: { type: 'string', enum: ['left', 'right', 'middle'] }, double: { type: 'boolean' } }, ['x', 'y']),
    activity: 'on_its_computer',
    label: 'Clicking on screen',
    impl: async (a, ctx) => {
      await onScreen(ctx, (c, s) => box.computer.click(c, s, { x: a.x, y: a.y, button: a.button ?? 'left', double: !!a.double }));
      return shot(ctx, `Clicked (${a.x}, ${a.y}).`);
    },
  },
  {
    name: 'computer_type',
    description: 'Type text into the focused element on your screen. Returns a fresh screenshot.',
    parameters: obj({ text: { type: 'string' } }, ['text']),
    activity: 'on_its_computer',
    label: 'Typing',
    impl: async (a, ctx) => {
      const text = String(a.text);
      for (let i = 0; i < text.length; i += 1500) await onScreen(ctx, (c, s) => box.computer.type(c, s, text.slice(i, i + 1500)));
      return shot(ctx, `Typed ${text.length} characters.`);
    },
  },
  {
    name: 'computer_key',
    description: 'Press a key or key combination using X11 keysym names joined by "+", e.g. "Return", "ctrl+l", "ctrl+shift+t", "BackSpace", "Escape", "Page_Down".',
    parameters: obj({ keys: { type: 'string' } }, ['keys']),
    activity: 'on_its_computer',
    label: 'Pressing keys',
    impl: async (a, ctx) => {
      const keys = String(a.keys).split('+').map((k) => (k.length === 1 ? k.toLowerCase() : k)).join('+');
      await onScreen(ctx, (c, s) => box.computer.key(c, s, keys));
      return shot(ctx, `Pressed ${keys}.`);
    },
  },
  {
    name: 'computer_scroll',
    description: 'Scroll the mouse wheel at a position on your screen.',
    parameters: obj({ x: { type: 'integer' }, y: { type: 'integer' }, direction: { type: 'string', enum: ['up', 'down'] }, amount: { type: 'integer' } }, ['x', 'y', 'direction']),
    activity: 'on_its_computer',
    label: 'Scrolling',
    impl: async (a, ctx) => {
      await onScreen(ctx, (c, s) => box.computer.scroll(c, s, { x: a.x, y: a.y, direction: a.direction, amount: a.amount ?? 3 }));
      return shot(ctx, `Scrolled ${a.direction}.`);
    },
  },
  {
    name: 'computer_drag',
    description: 'Drag with the left mouse button from one point to another on your screen.',
    parameters: obj({ start_x: { type: 'integer' }, start_y: { type: 'integer' }, end_x: { type: 'integer' }, end_y: { type: 'integer' } }, ['start_x', 'start_y', 'end_x', 'end_y']),
    activity: 'on_its_computer',
    label: 'Dragging',
    impl: async (a, ctx) => {
      await onScreen(ctx, (c, s) => box.computer.drag(c, s, a));
      return shot(ctx, 'Dragged.');
    },
  },
  {
    name: 'open_browser',
    description: 'Open a URL in a Chrome window on your screen (your own logged-in browser profile persists between uses). Returns a screenshot.',
    parameters: obj({ url: { type: 'string' } }, ['url']),
    activity: 'browsing_web',
    label: 'Browsing a site',
    impl: async (a, ctx) => {
      const url = String(a.url).replace(/'/g, '%27');
      await onScreen(ctx, (c, s) => {
        const display = s === 'default' ? ':99' : `:${s.replace('screen-', '')}`;
        const profile = profileDirFor(ctx.botId);
        // Reuse the bot's running Chrome if present (opens a new tab), else start one detached.
        return box.computer.bash(
          c,
          s,
          `export DISPLAY=${display}; mkdir -p ${profile}; pgrep -f "user-data-dir=${profile}" >/dev/null || rm -f ${profile}/Singleton*; ` +
            `setsid nohup google-chrome --no-sandbox --no-first-run --no-default-browser-check --disable-dev-shm-usage --password-store=basic ` +
            `--user-data-dir=${profile} --start-maximized '${url}' >/tmp/chrome-${ctx.botId}.log 2>&1 < /dev/null & sleep 4; echo ok`,
          40,
        );
      });
      return shot(ctx, `Opened ${a.url}.`);
    },
  },
  {
    name: 'save_file',
    description: "Save a finished deliverable (report, notes, CSV, code, markdown) to your Library so the user can open and download it. Files you write into that folder yourself show up in the Library too.",
    parameters: obj({ filename: { type: 'string', description: 'e.g. briefing-2026-11-09.md' }, content: { type: 'string' } }, ['filename', 'content']),
    activity: 'drafting_file',
    label: 'Saving a file',
    impl: async (a, ctx) => {
      const name = String(a.filename).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'file.txt';
      // One path for every mode, decided in one place: a Docker box uses the
      // unprivileged user's Library, mso uses the host path for this bot, a shared
      // VM uses /root/grokbot/files. libraryDirFor() answers, and the Library route
      // asks it the same question, or a saved file is invisible.
      const dir = libraryDirFor(ctx.botId);
      const file = `${dir}/${name}`;
      if (!env.localBox && env.desktop.mode === 'docker') {
        const b64 = Buffer.from(String(a.content), 'utf8').toString('base64');
        await onScreen(ctx, async (c, s) => {
          await box.computer.bash(c, s, `mkdir -p ${dir} && : > ${file}.b64`, 30);
          for (let i = 0; i < b64.length; i += 60000) await box.computer.bash(c, s, `printf '%s' '${b64.slice(i, i + 60000)}' >> ${file}.b64`, 30);
          return box.computer.bash(c, s, `base64 -d ${file}.b64 > ${file} && rm ${file}.b64 && wc -c ${file}`, 30);
        });
      } else {
        await box.writeFile(file, String(a.content ?? ''));
      }
      return { output: JSON.stringify({ ok: true, path: file }), summary: `Saved ${name}` };
    },
  },
  {
    name: 'shell',
    description: shellDescription(),
    parameters: obj({ command: { type: 'string' }, timeout_seconds: { type: 'integer' } }, ['command']),
    activity: 'running_commands',
    label: 'Running commands',
    impl: async (a, ctx) => {
      const r = await onScreen(ctx, (c, s) => box.computer.bash(c, s, String(a.command), Math.min(Math.max(a.timeout_seconds ?? 120, 1), 290)));
      const out = (r.output ?? '').slice(-20000);
      return { output: JSON.stringify({ exit_code: r.exit_code, output: out }), summary: `exit ${r.exit_code}` };
    },
  },
  {
    // Only offered when an image endpoint is configured: a tool the model can see
    // is a tool it will call, so an unconfigured one is a guaranteed 501.
    name: 'image_generate',
    description: 'Generate an image from a text prompt and save it to your Library. Use for illustrations, mockups, and visual drafts.',
    parameters: obj({ prompt: { type: 'string', description: 'What to draw, in detail.' }, filename: { type: 'string', description: 'e.g. header.png' } }, ['prompt']),
    activity: 'generating_image',
    label: 'Drawing an image',
    impl: async (a, ctx) => {
      const images = await generateImage(String(a.prompt));
      if (!images.length) return { output: 'The image endpoint returned no image.', summary: 'No image' };
      const name = String(a.filename ?? 'image.png').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'image.png';
      const dir = libraryDirFor(ctx.botId);
      const saved: string[] = [];
      const result = await onScreen(ctx, async (c, s) => {
        await box.computer.bash(c, s, `mkdir -p ${dir}`, 30);
        for (const [i, img] of images.entries()) {
          const file = images.length > 1 ? `${i}-${name}` : name;
          // base64 in, file out: no host path is ever involved.
          await box.computer.bash(c, s, `printf '%s' '${img.b64.replace(/'/g, "'\\''")}' | base64 -d > ${dir}/${file}`, 60);
          saved.push(`${dir}/${file}`);
        }
        return null;
      });
      void result;
      return { output: JSON.stringify({ ok: true, paths: saved, count: saved.length }), summary: `Generated ${saved.length} image${saved.length === 1 ? '' : 's'}` };
    },
  },
  {
    // Memory belongs to the bot's Hermes home (engine-memory.ts), not to this
    // database, so the engine's own `remember` is the writer. This tool only
    // records a note the app can show in the Memories panel.
    name: 'remember',
    description: 'Save a durable note about the user, their preferences, or your job so it survives future conversations. Prefer your own memory tool when you have one.',
    parameters: obj({ text: { type: 'string' } }, ['text']),
    activity: 'remembering',
    label: 'Saving notes',
    impl: async (a, ctx) => {
      const home = engineHome(ctx.botId);
      if (home) {
        appendEngineMemory(ctx.botId, 'MEMORY.md', String(a.text));
        return { output: 'Saved to memory.', summary: 'Saved a memory' };
      }
      db.prepare('INSERT INTO memories(id,bot_id,text,created_at) VALUES (?,?,?,?)').run(newId('mem'), ctx.botId, String(a.text), now());
      return { output: 'Saved to memory.', summary: 'Saved a memory' };
    },
  },
  {
    name: 'x_search',
    description: "Research X (Twitter) live: what people are posting about a topic, what is going viral, reactions to news, or one account's recent posts. Returns a written answer with links to the posts. Ask one focused question per call and say what you want back, e.g. \"the 10 most-engaged posts about AI agents from the last 48 hours, with author, likes and link\".",
    parameters: obj({
      query: { type: 'string', description: 'What to find out, in plain words.' },
      handles: { type: 'array', items: { type: 'string' }, description: 'Only search posts from these accounts (without @). Up to 10.' },
      exclude_handles: { type: 'array', items: { type: 'string' }, description: 'Leave out posts from these accounts.' },
      from_date: { type: 'string', description: 'Earliest post date, YYYY-MM-DD.' },
      to_date: { type: 'string', description: 'Latest post date, YYYY-MM-DD.' },
    }, ['query']),
    activity: 'searching_web',
    label: 'Searching X',
    impl: async (a) => {
      const r = await xSearch(a);
      return { output: r, summary: 'Searched X' };
    },
  },
  {
    // Only offered when SEARCH_BASE_URL is set: same discipline as image_generate.
    name: 'web_search',
    description: 'Search the web and get back a short cited list (title, url, snippet). Use for current facts, news, prices and anything you cannot answer from your own knowledge.',
    parameters: obj({
      query: { type: 'string', description: 'What to find out, in plain words.' },
      max_results: { type: 'integer', description: 'How many results to return (default 8, max 20).' },
    }, ['query']),
    activity: 'searching_web',
    label: 'Searching the web',
    impl: async (a) => {
      const r = await webSearch(a);
      return { output: r, summary: 'Searched the web' };
    },
  },
  {
    name: 'create_routine',
    description: 'Create a recurring routine you will run on a schedule. `schedule` is a 5-field cron expression (minute hour day-of-month month day-of-week), e.g. "0 8 * * 1-5" for weekdays at 8:00. `prompt` is the instruction you will follow each time it runs.',
    parameters: obj({ name: { type: 'string' }, prompt: { type: 'string' }, schedule: { type: 'string' }, timezone: { type: 'string', description: 'IANA timezone, e.g. America/New_York' } }, ['name', 'prompt', 'schedule']),
    activity: 'working',
    label: 'Setting up a routine',
    impl: async (a, ctx) => {
      let schedule: string;
      try { schedule = validateRoutineSchedule(a.schedule, a.timezone); } catch (e: any) { return { output: `Invalid schedule: ${e.message}` }; }
      const id = newId('rt');
      db.prepare('INSERT INTO routines(id,bot_id,name,prompt,schedule,timezone,enabled,created_at) VALUES (?,?,?,?,?,?,1,?)').run(id, ctx.botId, a.name, a.prompt, schedule, a.timezone || 'UTC', now());
      const r = toRoutine(db.prepare('SELECT * FROM routines WHERE id=?').get(id));
      scheduleRoutine(r);
      appendRow(ctx.botId, 'event', { type: 'event', event: 'routine-created', text: `Routine created: ${a.name} · ${describeCron(schedule)}`, ref: id });
      hub.emit(ctx.userId, { type: 'routines', botId: ctx.botId });
      return { output: JSON.stringify({ ok: true, routine: r }), summary: `Created routine ${a.name}` };
    },
  },
  {
    name: 'list_event_triggers',
    description: 'List the event triggers a connected app offers (e.g. new email, new Slack message, new GitHub PR), with each trigger\'s config fields. Use before create_event_routine.',
    parameters: obj({ toolkit: { type: 'string', description: 'Composio toolkit slug, e.g. gmail, slack, github, googlecalendar' } }, ['toolkit']),
    activity: 'connecting_service',
    label: 'Using a connected app',
    impl: async (a) => ({ output: JSON.stringify(await listTriggerTypes(String(a.toolkit).toLowerCase())) }),
  },
  {
    name: 'create_event_routine',
    description: 'Create a routine that runs whenever an event happens in a connected app (instead of on a schedule). `trigger_slug` comes from list_event_triggers; `config_json` is a JSON object string with that trigger\'s config fields (use "{}" if none). `prompt` is what you will do each time, given the event payload.',
    parameters: obj({ name: { type: 'string' }, prompt: { type: 'string' }, trigger_slug: { type: 'string' }, config_json: { type: 'string' } }, ['name', 'prompt', 'trigger_slug']),
    activity: 'working',
    label: 'Setting up a routine',
    impl: async (a, ctx) => {
      let config: Record<string, unknown> = {};
      try { config = a.config_json ? JSON.parse(a.config_json) : {}; } catch { return { output: 'config_json must be a JSON object string.' }; }
      try {
        const r = await createEventRoutine(ctx.userId, ctx.botId, { name: a.name, prompt: a.prompt, trigger_slug: a.trigger_slug, config });
        appendRow(ctx.botId, 'event', { type: 'event', event: 'routine-created', text: `Routine created: ${a.name} · ${describeEvent(`event:${String(a.trigger_slug).toUpperCase()}`)}`, ref: r.id });
        hub.emit(ctx.userId, { type: 'routines', botId: ctx.botId });
        return { output: JSON.stringify({ ok: true, routine_id: r.id }), summary: `Created event routine ${a.name}` };
      } catch (e: any) {
        return { output: `Could not create the trigger: ${e?.message ?? e}. If the app isn't connected, call request_app_connection first.` };
      }
    },
  },
  {
    name: 'stay_silent',
    description: 'End this turn without sending the user anything. Use during check-ins, routines or bot-to-bot exchanges when there is nothing worth telling the user.',
    parameters: obj({ reason: { type: 'string' } }),
    activity: 'working',
    label: 'Finishing up',
    impl: async () => ({ output: 'OK, staying silent. End your turn now without writing a reply.', endTurn: true, summary: 'Stayed silent' }),
  },
  {
    name: 'set_checkins',
    description: "Turn proactive check-ins on or off and set when they happen (only the primary Bot does check-ins). times are local 24h 'HH:MM' strings; timezone is IANA (e.g. America/Los_Angeles). Ask the user for their timezone if you don't know it.",
    parameters: obj({ enabled: { type: 'boolean' }, times: { type: 'array', items: { type: 'string' } }, timezone: { type: 'string' } }, ['enabled']),
    activity: 'working',
    label: 'Updating check-ins',
    impl: async (a, ctx) => {
      try {
        const r = setCheckins(ctx.userId, { enabled: !!a.enabled, times: a.times, timezone: a.timezone });
        return { output: JSON.stringify({ ok: true, ...r }), summary: r.enabled ? `Check-ins at ${r.times.join(', ')} ${r.timezone}` : 'Check-ins off' };
      } catch (e: any) {
        return { output: `Could not update check-ins: ${e?.message ?? e}` };
      }
    },
  },
  {
    name: 'list_routines',
    description: 'List your routines.',
    parameters: obj({}),
    activity: 'working',
    label: 'Checking routines',
    impl: async (_a, ctx) => ({ output: JSON.stringify(listRoutines(ctx.botId)) }),
  },
  {
    name: 'update_routine',
    description: 'Change or pause one of your routines.',
    parameters: obj({ routine_id: { type: 'string' }, name: { type: 'string' }, prompt: { type: 'string' }, schedule: { type: 'string' }, timezone: { type: 'string' }, enabled: { type: 'boolean' } }, ['routine_id']),
    activity: 'working',
    label: 'Updating a routine',
    impl: async (a, ctx) => {
      const cur = db.prepare('SELECT * FROM routines WHERE id=? AND bot_id=?').get(a.routine_id, ctx.botId) as any;
      if (!cur) return { output: 'No such routine.' };
      const next = { ...cur, name: a.name ?? cur.name, prompt: a.prompt ?? cur.prompt, schedule: a.schedule ?? cur.schedule, timezone: a.timezone ?? cur.timezone, enabled: a.enabled === undefined ? cur.enabled : a.enabled ? 1 : 0 };
      // `event:` rows are not cron at all, so pausing or renaming one must not be
      // rejected by cron parsing. Only a schedule *change* needs checking, and swapping
      // between the two kinds goes through the tool that owns that kind.
      if (a.schedule !== undefined && a.schedule !== cur.schedule) {
        if (isEventSchedule(next.schedule) && !isEventSchedule(cur.schedule)) return { output: 'Invalid schedule: use create_event_routine to create an event routine.' };
        if (!isEventSchedule(next.schedule) && isEventSchedule(cur.schedule)) return { output: 'Invalid schedule: this is an event routine; delete it and create a scheduled routine instead.' };
        // event:A -> event:B used to be accepted and then only half applied: the row's
        // `schedule` said `event:B` while `trigger_id` still pointed at A's Composio
        // trigger, so the routine kept firing on the old event and the card described a
        // different one. The trigger binding is created by the tool that owns that kind,
        // so this is a delete-and-recreate, not an update.
        if (isEventSchedule(cur.schedule) && next.schedule !== cur.schedule) {
          return { output: 'Invalid schedule: an event routine is bound to one trigger; delete it and create the new one with create_event_routine.' };
        }
      }
      if (!isEventSchedule(next.schedule) && (a.schedule !== undefined || a.timezone !== undefined)) {
        try { next.schedule = validateRoutineSchedule(next.schedule, next.timezone); } catch (e: any) { return { output: `Invalid schedule: ${e.message}` }; }
      }
      db.prepare('UPDATE routines SET name=?,prompt=?,schedule=?,timezone=?,enabled=? WHERE id=?').run(next.name, next.prompt, next.schedule, next.timezone, next.enabled, cur.id);
      const r = toRoutine(db.prepare('SELECT * FROM routines WHERE id=?').get(cur.id));
      r.enabled ? scheduleRoutine(r) : unscheduleRoutine(r.id);
      appendRow(ctx.botId, 'event', { type: 'event', event: 'routine-updated', text: `Routine updated: ${r.name} · ${r.enabled ? r.description : 'Paused'}`, ref: r.id });
      hub.emit(ctx.userId, { type: 'routines', botId: ctx.botId });
      return { output: JSON.stringify({ ok: true, routine: r }) };
    },
  },
  {
    name: 'delete_routine',
    description: 'Delete one of your routines.',
    parameters: obj({ routine_id: { type: 'string' } }, ['routine_id']),
    activity: 'working',
    label: 'Removing a routine',
    impl: async (a, ctx) => {
      // Ownership is checked before anything is torn down: the old order unscheduled and
      // deleted bot A's trigger for a routine id bot B merely guessed.
      const cur = db.prepare('SELECT id FROM routines WHERE id=? AND bot_id=?').get(a.routine_id, ctx.botId);
      if (!cur) return { output: 'No such routine.' };
      unscheduleRoutine(a.routine_id);
      await deleteEventTrigger(a.routine_id);
      db.prepare('DELETE FROM routines WHERE id=? AND bot_id=?').run(a.routine_id, ctx.botId);
      hub.emit(ctx.userId, { type: 'routines', botId: ctx.botId });
      return { output: 'Deleted.' };
    },
  },
  {
    name: 'create_task',
    description: 'Track a piece of work the user asked for as a task (use one per request when asked for several things at once).',
    parameters: obj({ title: { type: 'string' } }, ['title']),
    activity: 'working',
    label: 'Making a task',
    impl: async (a, ctx) => {
      const id = newId('task');
      db.prepare("INSERT INTO tasks(id,bot_id,title,state,created_at,updated_at) VALUES (?,?,?,'working',?,?)").run(id, ctx.botId, a.title, now(), now());
      hub.emit(ctx.userId, { type: 'tasks', botId: ctx.botId });
      return { output: JSON.stringify({ task_id: id }) };
    },
  },
  {
    name: 'update_task',
    description: 'Update a task: state is working, needs_input, or done.',
    parameters: obj({ task_id: { type: 'string' }, state: { type: 'string', enum: ['working', 'needs_input', 'done'] }, note: { type: 'string' } }, ['task_id', 'state']),
    activity: 'working',
    label: 'Updating a task',
    impl: async (a, ctx) => {
      db.prepare('UPDATE tasks SET state=?, note=COALESCE(?, note), updated_at=? WHERE id=? AND bot_id=?').run(a.state, a.note ?? null, now(), a.task_id, ctx.botId);
      hub.emit(ctx.userId, { type: 'tasks', botId: ctx.botId });
      return { output: 'Updated.' };
    },
  },
  {
    name: 'send_to_bot',
    description: "Send a message to another Bot on the user's team (by name) to delegate work or ask a question. Their reply will arrive later as a new message to you.",
    parameters: obj({ bot_name: { type: 'string' }, message: { type: 'string' } }, ['bot_name', 'message']),
    activity: 'messaging_named',
    label: 'Messaging a Bot',
    impl: async (a, ctx) => {
      const target = botByName(ctx.userId, a.bot_name);
      if (!target) return { output: `No bot named "${a.bot_name}". Team: ${(db.prepare('SELECT name FROM bots WHERE user_id=?').all(ctx.userId) as any[]).map((b) => b.name).join(', ')}` };
      if (target.id === ctx.botId) return { output: 'That is you.' };
      if (target.kind === 'room') return { output: `"${target.name}" is a group chat; use post_to_group instead.` };
      if (ctx.depth >= 3) return { output: 'Too many hops between bots; answer the user directly instead.' };
      ctx.enqueueBotMessage(ctx.botId, target.id, String(a.message), ctx.depth + 1);
      return { output: `Sent to ${target.name}. Their reply will come back to you as a message.`, summary: `Messaged ${target.name}` };
    },
  },
  {
    name: 'create_group',
    description: "Create a group chat between the user and several Bots on the team (by name). It appears in the user's sidebar; when the user posts there, the relevant Bots answer.",
    parameters: obj({ name: { type: 'string' }, bot_names: { type: 'array', items: { type: 'string' } } }, ['name', 'bot_names']),
    activity: 'working',
    label: 'Setting up a group',
    impl: async (a, ctx) => {
      const ids: string[] = [];
      const missing: string[] = [];
      for (const n of (a.bot_names ?? []) as string[]) {
        const b = botByName(ctx.userId, n);
        if (b && b.kind !== 'room') ids.push(b.id); else missing.push(n);
      }
      if (ids.length < 2) return { output: `A group needs at least 2 Bots. Not found: ${missing.join(', ') || 'none'}.` };
      const id = createRoom(ctx.userId, String(a.name), [...new Set(ids)]);
      appendRow(id, 'event', { type: 'event', event: 'bot-message', text: `Group created with ${(a.bot_names as string[]).filter((n) => !missing.includes(n)).join(', ')}` });
      return { output: JSON.stringify({ ok: true, group_id: id, missing }), summary: `Created group ${a.name}` };
    },
  },
  {
    name: 'post_to_group',
    description: 'Post a message into a group chat you are a member of.',
    parameters: obj({ group_name: { type: 'string' }, text: { type: 'string' } }, ['group_name', 'text']),
    activity: 'messaging_named',
    label: 'Posting to the group',
    impl: async (a, ctx) => {
      const out = postToRoom(ctx.botId, String(a.group_name), String(a.text));
      return { output: out, summary: `Posted to ${a.group_name}`, endTurn: out === 'Posted to the group.' };
    },
  },
  {
    name: 'ask_user',
    description: 'Ask the user a multiple-choice question when you need a decision before continuing. Ends your turn; their answer arrives as their next message.',
    parameters: obj({ question: { type: 'string' }, options: { type: 'array', items: { type: 'string' } } }, ['question', 'options']),
    activity: 'waiting_for_you',
    label: 'Waiting on you',
    impl: async (a, ctx) => {
      appendRow(ctx.botId, 'card', { type: 'card', card: 'question', question: a.question, options: (a.options ?? []).slice(0, 6), status: 'pending' });
      return { output: 'Question shown to the user. Stop here and wait for their answer.', endTurn: true };
    },
  },
  {
    name: 'request_app_connection',
    description: 'Ask the user to connect an app (e.g. gmail, googlecalendar, slack, github, notion, linear) so you can use it. Use the Composio toolkit slug.',
    parameters: obj({ toolkit: { type: 'string' }, reason: { type: 'string' } }, ['toolkit', 'reason']),
    activity: 'connecting_service',
    label: 'Using a connected app',
    impl: async (a, ctx) => {
      const info = await toolkitInfo(String(a.toolkit).toLowerCase());
      if (!info) return { output: `Unknown toolkit "${a.toolkit}". Use COMPOSIO_SEARCH_TOOLS to find the right toolkit slug.` };
      appendRow(ctx.botId, 'card', { type: 'card', card: 'connect', toolkit: info.slug, toolkitName: info.name, logo: info.logo, reason: a.reason, status: 'pending' });
      return { output: `Asked the user to connect ${info.name}. Stop here; you'll be told when it's connected.`, endTurn: true };
    },
  },
];

export const toolMap = new Map(TOOLS.map((t) => [t.name, t]));

/** Tools this deployment can actually run. Hiding an unconfigured tool is
 *  cheaper than letting the model call it and reading a capability error. */
export function availableTools(): ToolDef[] {
  const desktopOn = env.desktop.mode !== 'disabled';
  return TOOLS.filter((t) => {
    if (t.name === 'image_generate') return imageConfigured();
    // Local search: hidden until an endpoint is configured.
    if (t.name === 'web_search') return webSearchConfigured();
    // Vendor-hosted tool: only advertised when the operator opted in for this endpoint.
    if (t.name === 'x_search') return xSearchConfigured();
    if (t.name.startsWith('computer_') || t.name === 'open_browser' || t.name === 'save_file' || t.name === 'shell') return desktopOn;
    return true;
  });
}

export function functionSchemas() {
  return availableTools().map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.parameters }));
}

// ---------- approvals policy ----------

export type Decision = 'allow' | 'ask' | 'block';

/** Composio meta tools that only discover tools. Any other meta tool can run an app action. */
const DISCOVERY_META_TOOLS = new Set(['COMPOSIO_SEARCH_TOOLS', 'COMPOSIO_GET_TOOL_SCHEMAS']);

export function policyFor(userId: string, toolName: string, args: any): { decision: Decision; key: string; toolkit?: string; title: string } {
  if (toolMap.has(toolName) || DISCOVERY_META_TOOLS.has(toolName)) return { decision: 'allow', key: toolName, title: toolName };
  let slugs = innerToolSlugs(toolName, args);
  // Fail closed. `innerToolSlugs` returns nothing for a meta tool it cannot see inside
  // (the remote workbench/bash run app actions from code) and for a MULTI_EXECUTE batch
  // whose arguments did not parse, and "we could not tell what this would do" must not
  // read as "nothing to approve". Gate it under its own name instead.
  if (!slugs.length) slugs = [toolName];
  let decision: Decision = 'allow';
  let key = slugs[0];
  for (const slug of slugs) {
    const p = db.prepare('SELECT mode FROM policies WHERE user_id=? AND tool=?').get(userId, slug) as any;
    const mode = p?.mode ?? (isReadOnlySlug(slug) ? 'always_allow' : 'needs_approval');
    if (mode === 'blocked') return { decision: 'block', key: slug, title: humanizeSlug(slug) };
    if (mode === 'needs_approval') { decision = 'ask'; key = slug; }
  }
  return { decision, key, toolkit: key.split('_')[0].toLowerCase(), title: humanizeSlug(key) };
}

export function humanizeSlug(slug: string) {
  const parts = slug.split('_');
  const app = parts.shift() ?? '';
  return `${app.charAt(0) + app.slice(1).toLowerCase()}: ${parts.join(' ').toLowerCase()}`;
}

export async function runComposioTool(ctx: ToolCtx, name: string, args: any): Promise<ToolResult> {
  const r = await executeComposio(ctx.userId, name, args);
  const ok = r.resultType ? r.resultType === 'completed' : !r.error;
  const payload = ok ? r.data : { error: r.error, logId: r.logId };
  let out = JSON.stringify(payload ?? null);
  if (out.length > 60000) out = out.slice(0, 60000) + '…(truncated)';
  return { output: out, summary: ok ? 'done' : 'failed' };
}

/** A Hermes tool name as the app knows it: tools served by this app's MCP server lose their `mcp_hq_` prefix. */
export function appToolName(raw: string): { name: string; ours: boolean; server?: string } {
  const hq = /^mcp_+hq_+(.+)$/.exec(raw);
  if (hq) {
    // Hermes may fold names to lower case; ours are matched case-insensitively.
    const hit = [...toolMap.keys()].find((k) => k.toLowerCase() === hq[1].toLowerCase());
    return { name: hit ?? (/^composio_/i.test(hq[1]) ? hq[1].toUpperCase() : hq[1]), ours: true };
  }
  const other = /^mcp_+([a-zA-Z0-9-]+?)_+(.+)$/.exec(raw);
  if (other) return { name: other[2], ours: false, server: other[1] };
  return { name: raw, ours: false };
}

const words = (s: string) => s.replace(/[_-]+/g, ' ').trim();
const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** What to show while a tool runs. `raw` is the name Hermes reports. */
export function activityFor(raw: string): { kind: ActivityKind; label: string; detail?: string } {
  const { name, ours, server } = appToolName(raw);
  if (ours) {
    const t = toolMap.get(name);
    if (t) return { kind: t.activity, label: t.label, ...(name === 'x_search' ? { detail: 'X' } : {}) };
    return { kind: 'connecting_service', label: 'Using a connected app' };
  }
  if (server) return { kind: 'connecting_service', label: `Using ${words(server)}`, detail: sentence(words(server)) };
  if (name === 'terminal' || name === 'process' || name === 'execute_code') return { kind: 'running_commands', label: 'Running commands' };
  if (name === 'write_file' || name === 'patch') return { kind: 'drafting_file', label: 'Writing a file' };
  if (name === 'read_file' || name === 'search_files') return { kind: 'working', label: 'Reading files' };
  if (name === 'web_search') return { kind: 'searching_web', label: 'Searching the web' };
  if (name === 'web_extract') return { kind: 'reading_web', label: 'Reading a page' };
  if (name === 'x_search') return { kind: 'searching_web', label: 'Searching X', detail: 'X' };
  if (name.startsWith('browser_')) return { kind: 'browsing_web', label: 'Browsing a site' };
  if (name === 'computer_use') return { kind: 'on_its_computer', label: 'Using its computer' };
  if (name === 'vision_analyze') return { kind: 'working', label: 'Looking at an image' };
  if (name === 'memory') return { kind: 'remembering', label: 'Saving notes' };
  if (name === 'session_search') return { kind: 'remembering', label: 'Searching memory' };
  if (name === 'todo') return { kind: 'working', label: 'Planning' };
  if (name === 'delegate_task') return { kind: 'working', label: 'Handing off work' };
  if (name === 'send_message') return { kind: 'messaging_named', label: 'Sending a message' };
  if (name.startsWith('skill')) return { kind: 'working', label: 'Using a skill' };
  if (name === 'clarify') return { kind: 'waiting_for_you', label: 'Waiting on you' };
  if (name === 'cronjob') return { kind: 'working', label: 'Scheduling' };
  return { kind: 'working', label: sentence(words(name)) || 'Working' };
}

export function getBotName(botId: string) {
  return getBotRow(botId)?.name ?? 'Bot';
}
