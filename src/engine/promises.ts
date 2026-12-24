// Step 3, "writes your break list": the model names the promises THIS app makes and, for each one,
// fills in a recipe for one of Doom's fixed attack methods. Everything it returns is checked here
// before it is used; a recipe that does not work goes back once or twice with the app's own replies.
import type { AppStory, AttackMethod, Check, PromiseRecord, Recipe, Step, Success } from '../board.js';
import type { Route } from '../discover/routes.js';
import type { RankedRoute } from '../discover/rank.js';
import type { Tree } from '../discover/stack.js';
import { SYSTEM, parseJson, type Ask } from '../model/qwen.js';
import { checkQuery } from './data.js';

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
export type Draft = Pick<PromiseRecord, 'title' | 'harm' | 'why' | 'attack' | 'route' | 'file' | 'line' | 'recipe'>;

const FORMAT = `Each promise is:
{
 "title": "the promise in 2 to 6 words, like: One seat, one owner",
 "harm": "what a user would see go wrong, one short sentence, no numbers",
 "why": "the exact code reason, one sentence, e.g.: reads stock, awaits the payment call, then writes stock",
 "attack": "limit" | "keep-all" | "private",
 "route": "POST /api/...",            // the route under attack, exactly as listed in ROUTES
 "file": "path/to/handler.js", "line": 12,   // where the weak spot is, from the numbered source
 "recipe": {
   "setup":   [STEP, ...],   // run once by one person before the crowd (create the event/poll/product, log in as admin). [] if seed data is enough
   "perUser": [STEP, ...],   // run once for EVERY person in the crowd (register, then log in). [] if the route needs no account
   "fire":    STEP,          // the one request the whole crowd sends at the same instant
   "success": {"status":[200,201], "includes":"optional text", "excludes":"optional text"},  // how the app says yes; omit for any 2xx
   "check":   CHECK,
   "max": 1                  // limit only: how many of the crowd may win
 }
}
STEP: {"method":"POST","path":"/api/x/{{eventId}}","headers":{"Authorization":"Bearer {{token}}"},"body":{...},"form":false,"save":{"token":"data.token"}}
 - "save" stores values from the reply: a JSON path ("data.id", "items.0.id"), "header.location", "cookie.name", or "regex:/events/(\\\\d+)". Saved in setup: shared by everyone. Saved in perUser: private to that person.
 - Cookies are kept per person automatically. Set "form": true for HTML form posts.
 - Holes you can use: {{i}} = the person's number (1, 2, 3...), {{run}} = a short random text, new for every try, plus saved names. No other holes. Use {{i}} and {{run}} to make emails and usernames unique, e.g. "u{{i}}-{{run}}@example.com".
 - A value that is only a hole keeps its type: {"eventId":"{{eventId}}"} sends a number if a number was saved.
CHECK, one of:
 - {"by":"sql","query":"SELECT COUNT(*) FROM bookings WHERE event_id = {{eventId}}"}  one number, plain SQLite SELECT, holes from setup only, unquoted. Doom runs it before and after the crowd and uses the difference.
 - {"by":"http","request":STEP,"count":"items"}  JSON path to a number or a list in the app's own reply; also read before and after.
 - {"by":"responses"}  counts the app's yeses. Only when nothing else can show the truth.
 - private only: {"by":"responses","fields":["email","phone"]}  the private field names that must not come back.`;

const RULES = `ATTACK METHODS (fixed, you only choose and fill them in)
- "limit": something may happen at most "max" times (one seat, one owner; stock of 3; one vote per person; one redemption; one account per email). The whole crowd goes for the SAME thing. Breaks if the check counts more than max. The check counts wins (bookings made, votes stored), never money or remaining stock.
  If the limit is per person (one vote each), the whole crowd must act as ONE person: log in once in "setup", leave "perUser" empty.
- "keep-all": everybody adds or changes something DIFFERENT at the same time, and all of it must survive (comments, list items, counters, balances credited). Breaks if fewer writes survive than the app accepted. The check must count surviving writes (a COUNT, a list length, json_array_length, or a counter that goes up by 1 per request).
  Never use it for a plain "last save wins" field that is meant to be overwritten.
- "private": one stranger who is NOT logged in asks for records number 1, 2, 3... using {{i}} in the path. Breaks if private fields come back. Only for data that is clearly personal or secret, never for public content. If login is a setting the owner can switch off (no PIN set, auth disabled in the config) and it is off here, that is the owner's choice: skip it. This exception is for "private" only. "setup" may create a record, "perUser" must be [].`;

const PICK = `HOW TO CHOOSE
- Work out what this app promises its users, then find the promises its code cannot keep when many people act at once. Look for: a read and a later write with an await (or callback) between them; a count or stock checked in code instead of in the database; read-modify-write of a JSON file or a JSON column; find-then-create with no unique constraint; records served by id with no login check.
- What really lets other requests in between in Node: waiting for a network call, DNS, a file, a timer, password hashing, crypto with a callback or promise (random tokens, signing), or an asynchronous driver (sqlite3, Prisma's own engine, mysql, pg). An "await" on a synchronous driver (better-sqlite3, also under Knex, Drizzle or a Prisma adapter; node:sqlite) or on in-memory data does NOT: that request runs to its end first, so it will hold.
- If people can do the same action in more than one way (guest or logged in, with or without an option, two routes), write the recipe for the way whose code has a real wait between the check and the write. Say in "why" which wait it is. Atomic SQL (UPDATE ... WHERE stock > 0, unique indexes, transactions around read and write) keeps the promise.
- Start from what the app is FOR. Take each action listed under APP, find its route in the code, and ask what must never happen there (a gift claimed by two people, a seat sold twice, an expense that vanishes). Those come first. Sign-up, first-admin and settings promises come last, and at most one of them.
- Within that, put the promise you are most sure will break first. Also include one or two that matter for this app even if the code looks safe: a promise that holds is a useful result.
- A promise counts only if a real user is wronged when it breaks: something lost, sold twice, paid twice, taken by two people, or shown to a stranger. Harmless repeats are not bugs (deleting the same thing twice, saving the same value twice, two success messages).
- Give 3 to 5 promises, each on a different weak spot.`;

const CRAFT = `WRITING A RECIPE
- It must work when ONE person runs it: correct fields, valid values, the right login, existing ids. Follow the validation rules in the code (lengths, formats, enums, dates in the future).
- Doom resets the app's data before every try, so ids from the seed data are stable. Prefer creating your own records in "setup" when the app has a route for it.
- Because of that reset, the records your "setup" creates get the same ids on every try: the next numbers after the seed data, in the order you create them. When no reply returns a new record's id (a form that only redirects), use that number instead of giving up.
- Keep to the way of doing the action described in "how": that is where the gap is.
- For "limit" choose a small max (1 to 5) by creating the resource with that capacity when you can.`;

const SETTINGS = `SETTINGS ARE YOURS TO SET
- This is Doom's own private copy of the app, and Doom is its owner and admin. If the action needs a setting that is off here (public lists, guest access, a registry or invite-only mode, sign-up closed), turn it on in "setup" through the app's own admin or settings route, logged in as the first admin, exactly as a real owner would. That is how this promise is used in real installs, so it must be tested.
- Read the handler of every step in your recipe for the settings it checks before it says yes (for example: if (wantsPublic && !config.allowPublicLists) return fail(400)). Turn on every one of them, in the same group or scope the step uses. A settings request that leaves out the one setting the step needs does nothing.
- A setting that is off is never a reason to give up. Give up only when the code has no way at all to reach the path.`;

export interface PlanInput {
  story?: AppStory; source: string; schema: string; routes: Route[]; ranked: RankedRoute[]; crowd: number; readme?: string;
  /** Source with these files first, cut to a size. */
  sourceOf?: (files: string[], budget: number) => string;
}

const routeList = (o: PlanInput) => o.routes.map((r) => {
  const k = o.ranked.find((x) => x.route.method === r.method && x.route.path === r.path);
  return `${r.method} ${r.path}${r.handler ? `  → ${r.handler.file}:${r.handler.line}` : ''}${k ? `  [Doom's first look: ${k.reasons.join('; ')}]` : ''}`;
}).join('\n').slice(0, 7000);

const context = (o: PlanInput, source: string) => `APP
${o.story ? `${o.story.what} Used by: ${o.story.people}. People: ${o.story.actions.join('; ')}.` : '(read the code)'}

ROUTES
${routeList(o)}

DATABASE (SQLite, read from the running app)
${o.schema || 'No SQLite file. Use "http" checks, or "responses" if the app has no route that shows the result.'}

SOURCE (line numbers on the left)
${source}`;

/** First pick the promises, then write every recipe on its own, at the same time, from the files it needs. */
export async function planPromises(ask: Ask, o: PlanInput): Promise<{ drafts: Draft[]; dropped: string[] }> {
  const out = await ask([
    { role: 'system', content: SYSTEM },
    { role: 'user', content:
`Write the break list for this app: the promises it makes to its users that could fail when ${o.crowd} people act in the same instant.

${RULES}

${PICK}

${context(o, o.source)}

Reply ONLY with JSON:
{"promises":[{
 "title": "the promise in 2 to 6 words, like: One seat, one owner",
 "harm": "what a user would see go wrong, one short sentence, no numbers",
 "why": "the exact code reason, one sentence, e.g.: reads stock, waits for the payment call, then writes stock",
 "attack": "limit" | "keep-all" | "private",
 "route": "POST /api/...",
 "file": "path/to/handler.js", "line": 12,
 "how": "who does it and which way, one sentence, e.g.: guests without an account, because only that path waits for a random token",
 "files": ["up to 10 source files needed to write working requests for it: its route, the routes that set it up, log-in, validation, schema"]
}]}
If no promise of this app fits the three methods, reply {"promises":[]}.` },
  ], { json: true, timeoutMs: 300_000, think: 10_000 });
  const j = parseJson(out);
  if (!Array.isArray(j.promises)) throw new Error('the planner returned no list');
  const drafts: Draft[] = [], dropped: string[] = [];
  const done = await Promise.all(j.promises.slice(0, 5).map(async (p: any) => {
    const name = text(p?.title ?? 'unnamed', 60);
    try {
      const files = [p.file, ...(Array.isArray(p.files) ? p.files : [])].map(String);
      return { draft: await writeRecipe(ask, o, p, o.sourceOf?.(files, 90_000) ?? o.source) };
    } catch (e: any) { return { why: `${name}: ${e.message}` }; }
  }));
  for (const d of done) if (d.draft) drafts.push(d.draft); else dropped.push(d.why!);
  return { drafts, dropped };
}

async function writeRecipe(ask: Ask, o: PlanInput, p: any, source: string): Promise<Draft> {
  const about = { title: p.title, harm: p.harm, why: p.why, attack: p.attack, route: p.route, file: p.file, line: p.line };
  const messages = [
    { role: 'system' as const, content: SYSTEM },
    { role: 'user' as const, content:
`Write the test recipe for one promise of this app.

PROMISE
${JSON.stringify({ ...about, how: p.how }, null, 1)}

${RULES}

${CRAFT}

${SETTINGS}

${FORMAT}

${context(o, source)}

Reply ONLY with JSON: {"promise":{...the promise with its "recipe"...}}` },
  ];
  const read = (out: string) => { const j = parseJson(out), q = j.promise ?? j; return readDraft({ ...about, recipe: q.recipe ?? q }, o.routes); };
  const first = await ask(messages, { json: true, timeoutMs: 240_000 });
  try { return read(first); }
  catch (e: any) { // one chance to correct a recipe that does not pass the checks
    return read(await ask([...messages, { role: 'assistant', content: first }, { role: 'user', content: `That recipe cannot be used: ${e.message}. Reply with the corrected JSON only.` }], { json: true, timeoutMs: 240_000 }));
  }
}

/** A recipe did not work. Show the model what the app said and ask for a corrected one. */
export async function repairRecipe(ask: Ask, o: PlanInput, p: Draft, problem: string, log: unknown): Promise<Draft> {
  const messages = [
    { role: 'system' as const, content: SYSTEM },
    { role: 'user' as const, content:
`This test recipe does not work yet, even with one person at a time. Fix the recipe, not the app.

${RULES}

${SETTINGS}

${FORMAT}

PROMISE
${JSON.stringify({ title: p.title, harm: p.harm, why: p.why, attack: p.attack, route: p.route, file: p.file, line: p.line, recipe: p.recipe }, null, 1)}

WHAT WENT WRONG
${problem}

WHAT THE APP REPLIED
${JSON.stringify(log).slice(0, 5000)}

${context(o, o.sourceOf?.([p.file ?? ''], 110_000) ?? o.source)}

Reply ONLY with JSON: {"promise":{...the corrected promise...}}. If it cannot be tested in this app at all, reply {"promise":null,"reason":"one plain sentence"}.` },
  ];
  const read = (out: string) => {
    const j = parseJson(out);
    if (!j.promise) return { reason: String(j.reason ?? 'the planner gave up on this recipe').slice(0, 200) };
    return { draft: readDraft({ ...p, ...j.promise, attack: j.promise.attack ?? p.attack }, o.routes) };
  };
  const first = await ask(messages, { json: true, timeoutMs: 180_000 });
  let got: ReturnType<typeof read>;
  try { got = read(first); }
  catch (e: any) { // a slip in the repaired recipe (a value never saved, say) gets one correction, like a first draft
    got = read(await ask([...messages, { role: 'assistant', content: first }, { role: 'user', content: `That recipe cannot be used: ${e.message}. Reply with the corrected JSON only.` }], { json: true, timeoutMs: 180_000 }));
  }
  if (!got.draft) throw new Error(got.reason);
  return got.draft;
}

// ---- validation ----
const text = (v: unknown, n: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

function readStep(raw: any, where: string): Step {
  const method = String(raw?.method ?? '').toUpperCase();
  if (!METHODS.includes(method)) throw new Error(`${where}: unknown method "${text(raw?.method, 12)}"`);
  const path = String(raw.path ?? '');
  if (!path.startsWith('/') || path.startsWith('//')) throw new Error(`${where}: the path must start with a single "/"`);
  const headers = raw.headers && typeof raw.headers === 'object' ? Object.fromEntries(Object.entries(raw.headers).filter(([k]) => /^[\w-]+$/.test(k) && !/^(host|content-length|connection|transfer-encoding)$/i.test(k)).map(([k, v]) => [k, String(v)])) : undefined;
  const save = raw.save && typeof raw.save === 'object' ? Object.fromEntries(Object.entries(raw.save).filter(([k]) => /^\w+$/.test(k)).map(([k, v]) => [k, String(v)])) : undefined;
  for (const v of Object.values(save ?? {})) if (v.startsWith('regex:')) new RegExp(v.slice(6));
  return { method, path, ...(headers && Object.keys(headers).length ? { headers } : {}), ...(raw.body !== undefined && raw.body !== null ? { body: raw.body } : {}), ...(raw.form ? { form: true } : {}), ...(save && Object.keys(save).length ? { save } : {}) };
}

const holes = (v: unknown) => [...JSON.stringify(v ?? '').matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]);
function needs(v: unknown, known: Set<string>, where: string) {
  const bad = holes(v).filter((h) => !known.has(h));
  if (bad.length) throw new Error(`${where}: {{${bad[0]}}} is never saved`);
}

/** "/api/users/{{id}}/x?y=1" against "/api/users/:id/x". */
export function matchesRoute(path: string, pattern: string): boolean {
  const a = path.split('?')[0].replace(/\/$/, '').split('/'), b = pattern.split('?')[0].replace(/\/$/, '').split('/');   // SvelteKit form actions look like /lists/create?/persist
  if (/^:.*\*$/.test(b[b.length - 1])) { if (a.length < b.length) return false; a.length = b.length; }
  return a.length === b.length && b.every((s, k) => s.startsWith(':') || s === a[k] || /\{\{/.test(a[k]));
}

/** Check one promise from the model or from doom.json. Throws with a plain reason. */
export function readDraft(raw: any, routes: Route[]): Draft {
  const attack = raw?.attack as AttackMethod;
  if (!['limit', 'keep-all', 'private'].includes(attack)) throw new Error(`unknown attack "${text(raw?.attack, 20)}"`);
  const title = text(raw.title, 80); if (title.length < 3) throw new Error('no title');
  const r = raw.recipe ?? {};
  const setup = (Array.isArray(r.setup) ? r.setup : []).slice(0, 8).map((s: any, k: number) => readStep(s, `setup ${k + 1}`));
  const perUser = attack === 'private' ? [] : (Array.isArray(r.perUser) ? r.perUser : []).slice(0, 4).map((s: any, k: number) => readStep(s, `perUser ${k + 1}`));
  const fire = readStep(r.fire, 'fire');
  if (attack === 'private') { if (fire.method !== 'GET') throw new Error('private: the stranger only reads (GET)'); delete fire.headers; delete fire.body; if (!/\{\{/.test(fire.path)) throw new Error('private: the path needs {{i}}, or an id saved in setup'); }

  const known = new Set(['i', 'run']);
  for (const [k, s] of setup.entries()) { needs({ ...s, save: undefined }, known, `setup ${k + 1}`); Object.keys(s.save ?? {}).forEach((n) => known.add(n)); }
  const shared = new Set(known);
  for (const [k, s] of perUser.entries()) { needs({ ...s, save: undefined }, known, `perUser ${k + 1}`); Object.keys(s.save ?? {}).forEach((n) => known.add(n)); }
  needs(fire, known, 'fire');

  let check: Check;
  const by = r.check?.by;
  if (attack === 'private' || by === 'responses') {
    const fields = Array.isArray(r.check?.fields) ? r.check.fields.map((f: unknown) => text(f, 40)).filter((f: string) => /^[\w-]+$/.test(f)) : [];
    if (attack === 'private' && !fields.length) throw new Error('private: name the fields that must not come back');
    if (attack === 'keep-all') throw new Error('keep-all needs a check that reads the data back, not the replies');
    check = { by: 'responses', ...(fields.length ? { fields } : {}) };
  } else if (by === 'sql') {
    const query = String(r.check.query ?? '').trim().replace(/;\s*$/, '');
    const bad = checkQuery(query); if (bad) throw new Error(`check: ${bad}`);
    needs(query, shared, 'check');
    check = { by: 'sql', query };
  } else if (by === 'http') {
    const request = readStep(r.check.request, 'check'); needs({ ...request, save: undefined }, shared, 'check');
    if (request.method !== 'GET') throw new Error('check: only GET can read a result back');
    check = { by: 'http', request, count: text(r.check.count, 120) };
  } else throw new Error(`unknown check "${text(by, 20)}"`);

  const max = attack === 'private' ? 0 : Math.round(Number(r.max ?? 1));
  if (attack === 'limit' && !(max >= 1 && max <= 20)) throw new Error('limit: max must be between 1 and 20');
  const success: Success | undefined = r.success && typeof r.success === 'object' ? {
    ...(Array.isArray(r.success.status) && r.success.status.length ? { status: r.success.status.map(Number).filter((n: number) => n >= 100 && n < 600) } : {}),
    ...(r.success.includes ? { includes: String(r.success.includes) } : {}), ...(r.success.excludes ? { excludes: String(r.success.excludes) } : {}),
  } : undefined;

  // The route and the line shown to people come from Doom's own reading of the code when it can match them.
  // A hole fits a route parameter best: /{{code}} is /:id, not /login.
  const exact = (x: Route) => x.path.split('/').filter((s, k) => !s.startsWith(':') && /\{\{/.test(fire.path.split('?')[0].split('/')[k] ?? '')).length;
  const hit = routes.filter((x) => x.method === fire.method && matchesRoute(fire.path, x.path)).sort((a, b) => exact(a) - exact(b))[0];
  if (routes.length && !hit && !routes.some((x) => matchesRoute(fire.path, x.path))) throw new Error(`fire: ${fire.method} ${fire.path} is not a route of this app`);
  const file = typeof raw.file === 'string' && raw.file ? raw.file.replace(/^\.?\//, '') : hit?.handler?.file ?? hit?.file;
  const line = Number(raw.line) > 0 ? Math.round(Number(raw.line)) : hit?.handler?.line ?? hit?.line;
  const recipe: Recipe = { setup, perUser, fire, ...(success && Object.keys(success).length ? { success } : {}), check, max };
  return { title, harm: text(raw.harm, 160), why: text(raw.why, 260), attack, route: hit ? `${hit.method} ${hit.path}` : `${fire.method} ${fire.path}`, file, line, recipe };
}

// ---- no model key: Doom's built-in rules ----
const PERSONAL = ['email', 'phone', 'token', 'password', 'address', 'api_key', 'apiKey', 'ssn', 'dob', 'birthdate'];

/** Literal codes in the source, e.g. promoCode: 'XMAS50'. */
export function knownCodes(tree: Tree): string | undefined {
  for (const [f, src] of Object.entries(tree.contents)) {
    if (/(^|\/)(node_modules|test|tests|runs)\//.test(f)) continue;
    const m = src.match(/\b\w*(?:code|voucher|coupon|promo)\w*['"]?\s*[:=]\s*['"]([A-Z][A-Z0-9_-]{3,})['"]/i);
    if (m) return m[1];
  }
  return undefined;
}

export function rulesPromises(ranked: RankedRoute[], tree: Tree, plan: (r: Route, known: Record<string, unknown>) => { path: string; body?: Record<string, unknown> }): Draft[] {
  const out: Draft[] = [];
  const race = ranked.find((x) => x.probes.includes('race'));
  if (race) {
    const code = knownCodes(tree);
    const req = plan(race.route, code ? { code } : {});
    const body = Object.fromEntries(Object.entries(req.body ?? {}).map(([k, v]) => [k, /user_?id/i.test(k) ? '{{i}}' : v]));
    out.push({ title: 'Once means once', harm: 'A one-time action runs more than once', why: race.reasons.join('; '), attack: 'limit', route: `${race.route.method} ${race.route.path}`,
      file: race.route.handler?.file ?? race.route.file, line: race.route.handler?.line ?? race.route.line,
      recipe: { setup: [], perUser: [], fire: { method: race.route.method, path: req.path, body }, check: { by: 'responses' }, max: 1 } });
  }
  const read = ranked.find((x) => x.probes.includes('enum'));
  if (read) out.push({ title: 'Records stay private', harm: 'A stranger reads other people\'s records', why: read.reasons.join('; '), attack: 'private', route: `${read.route.method} ${read.route.path}`,
    file: read.route.handler?.file ?? read.route.file, line: read.route.handler?.line ?? read.route.line,
    recipe: { setup: [], perUser: [], fire: { method: 'GET', path: read.route.path.replace(/:\w+\*?/, '{{i}}') }, check: { by: 'responses', fields: PERSONAL }, max: 0 } });
  return out;
}
