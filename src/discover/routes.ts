// Route discovery: list the HTTP endpoints in the repo's source and find each one's handler code.
// Static and pure (works on a Tree snapshot). Covers Express/Koa-router/Fastify/Hono style
// `app.post('/path', ..., handler)` calls with nested router mounts, Next.js app/ and pages/ API
// routes, and SvelteKit endpoints and form actions.
import type { Tree } from './stack.js';

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export interface Handler { name?: string; file: string; line: number; endLine: number; code: string }
export interface Route {
  method: Method;
  path: string;             // Express style: /api/users/:id
  file: string;             // where the route is declared
  line: number;
  middleware?: string[];    // names passed before the handler, e.g. requireAuth
  handler?: Handler;        // where the logic lives (may be another file)
}

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;
const SRC = /\.(m|c)?[jt]sx?$/;
const NOT_SERVER = /(^|\/)(public|static|assets|test|tests|__tests__|e2e|cypress|playwright|fixed|attacks)\//;

export const lineAt = (src: string, idx: number) => src.slice(0, idx).split('\n').length;

/** Index just past the block that opens at the first `{` at or after `from` (strings and comments skipped). */
export function blockEnd(src: string, from: number): number {
  let i = src.indexOf('{', from);
  if (i < 0) return -1;
  let depth = 0;
  for (; i < src.length; i++) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') { i = src.indexOf('\n', i); if (i < 0) return -1; continue; }
    if (c === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i + 2) + 1; if (i <= 0) return -1; continue; }
    if (c === '"' || c === "'" || c === '`') {
      for (i++; i < src.length && src[i] !== c; i++) if (src[i] === '\\') i++;
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return i + 1;
  }
  return -1;
}

/** Where the function body search starts: past the parameter list, so `({ params }) {` is not taken as the body. */
function afterParams(src: string, start: number): number {
  const b = src.indexOf('{', start), open = src.indexOf('(', start);
  if (open < 0 || (b >= 0 && b < open)) return start; // `x => {`: no parameter list
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '(') depth++;
    else if (src[i] === ')' && --depth === 0) return i + 1;
  }
  return start;
}

function handlerAt(file: string, src: string, start: number, name?: string): Handler | undefined {
  const end = blockEnd(src, afterParams(src, start));
  if (end < 0) return undefined;
  return { name, file, line: lineAt(src, start), endLine: lineAt(src, end), code: src.slice(start, end) };
}

/** Find `function name`, `const name = (async) (...) =>`, or `name(req, res) {` (object method). */
function findFunction(tree: Tree, name: string, prefer?: string): Handler | undefined {
  const re = new RegExp(`(?:export\\s+)?(?:async\\s+)?function\\s*\\*?\\s*${name}\\s*\\(|(?:export\\s+)?(?:const|let|var)\\s+${name}\\s*=\\s*(?:async\\s*)?(?:function\\b|\\([^)]*\\)\\s*=>|\\w+\\s*=>)|^\\s*(?:async\\s+)?${name}\\s*\\([^)]*\\)\\s*\\{`, 'm');
  const files = Object.keys(tree.contents).filter((f) => SRC.test(f) && !NOT_SERVER.test(f));
  if (prefer) files.sort((a, b) => (a === prefer ? -1 : b === prefer ? 1 : 0));
  for (const f of files) {
    const src = tree.contents[f];
    const m = re.exec(src);
    if (m) return handlerAt(f, src, m.index, name);
  }
  return undefined;
}

const norm = (p: string) => ('/' + p).replace(/\/+/g, '/').replace(/(.)\/$/, '$1');

/** Resolve a relative import spec from `file` to a tree path. */
function resolveImport(tree: Tree, file: string, spec: string): string | undefined {
  if (!spec.startsWith('.')) return undefined;
  const base = file.split('/').slice(0, -1);
  for (const part of spec.split('/')) { if (part === '..') base.pop(); else if (part !== '.') base.push(part); }
  const p = base.join('/');
  const noExt = p.replace(/\.(m|c)?js$/, '');
  return [p, `${noExt}.ts`, `${noExt}.js`, `${noExt}.mjs`, `${p}.ts`, `${p}.js`, `${p}/index.ts`, `${p}/index.js`].find((c) => tree.contents[c] != null);
}

/** Every repo file this file imports, aliases such as "@/x" and "$lib/x" included. */
export function importedFiles(tree: Tree, file: string): string[] {
  const out = new Set<string>();
  for (const m of (tree.contents[file] ?? '').matchAll(/(?:from\s*|require\(\s*|import\(\s*)['"]([^'"]+)['"]/g)) {
    const spec = m[1];
    let to = resolveImport(tree, file, spec);
    if (!to && /^(@|~|\$\w*)\//.test(spec)) {
      const tail = spec.replace(/^[^/]+\//, ''), root = spec.startsWith('$lib') ? 'lib/' : '';
      to = Object.keys(tree.contents).find((f) => f.replace(/(\/index)?\.((m|c)?[jt]sx?)$/, '').endsWith(`/${root}${tail}`.replace(/\.js$/, '')) || f.replace(/(\/index)?\.((m|c)?[jt]sx?)$/, '') === tail);
    }
    if (to) out.add(to);
  }
  return [...out];
}

function imports(tree: Tree, file: string, src: string): Map<string, string> {
  const m = new Map<string, string>();
  for (const x of src.matchAll(/import\s+(?:(\w+)|\*\s+as\s+(\w+)|\{([^}]+)\})\s*(?:,\s*\{([^}]+)\})?\s*from\s*['"]([^'"]+)['"]/g)) {
    const to = resolveImport(tree, file, x[5]); if (!to) continue;
    for (const n of [x[1], x[2]]) if (n) m.set(n, to);
    for (const list of [x[3], x[4]]) if (list) for (const part of list.split(',')) { const n = part.trim().split(/\s+as\s+/).pop(); if (n) m.set(n, to); }
  }
  for (const x of src.matchAll(/(?:const|let|var)\s+(?:(\w+)|\{([^}]+)\})\s*=\s*(?:await\s+import|require)\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    const to = resolveImport(tree, file, x[3]); if (!to) continue;
    if (x[1]) m.set(x[1], to);
    if (x[2]) for (const part of x[2].split(',')) { const n = part.trim().split(/\s*:\s*/).pop(); if (n) m.set(n, to); }
  }
  // const h = await import(cond ? './a.js' : './b.js'): take the last literal (the default branch in our fixture style)
  for (const x of src.matchAll(/(?:const|let|var)\s+(\w+)\s*=\s*await\s+import\(([^)]*)\)/g)) {
    const specs = [...x[2].matchAll(/['"]([^'"]+)['"]/g)].map((s) => s[1]);
    const to = specs.map((s) => resolveImport(tree, file, s)).filter(Boolean).pop();
    if (to && !m.has(x[1])) m.set(x[1], to);
  }
  return m;
}

/** Split a call's arguments at top-level commas. `open` is the index of "(". */
export function splitArgs(src: string, open: number): { args: { text: string; at: number }[]; end: number } {
  const args: { text: string; at: number }[] = [];
  let depth = 0, from = open + 1;
  const push = (to: number) => { const raw = src.slice(from, to), lead = raw.length - raw.trimStart().length; if (raw.trim()) args.push({ text: raw.trim(), at: from + lead }); };
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') { i = src.indexOf('\n', i); if (i < 0) break; continue; }
    if (c === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i + 2) + 1; if (i <= 0) break; continue; }
    if (c === '/' && /[(,=:[!&|?{};\n]\s*$/.test(src.slice(Math.max(0, i - 12), i))) { // a regex literal
      let inClass = false;
      for (i++; i < src.length && (src[i] !== '/' || inClass) && src[i] !== '\n'; i++) { if (src[i] === '\\') i++; else if (src[i] === '[') inClass = true; else if (src[i] === ']') inClass = false; }
      continue;
    }
    if (c === '"' || c === "'" || c === '`') { for (i++; i < src.length && src[i] !== c; i++) if (src[i] === '\\') i++; continue; }
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') { if (--depth === 0) { push(i); return { args, end: i + 1 }; } }
    else if (c === ',' && depth === 1) { push(i); from = i + 1; }
  }
  return { args, end: src.length };
}

const unquote = (t: string) => t.match(/^(['"`])([^'"`$]*)\1$/)?.[2];

/** '/a', `/a`, BASE + '/a', `${BASE}/a` → path. A prefix that is not a plain constant counts as empty. */
function pathOf(text: string, src: string): string | undefined {
  const plain = unquote(text);
  if (plain !== undefined) return plain === '' || plain.startsWith('/') ? plain : undefined;
  const constant = (n: string) => src.match(new RegExp(`(?:const|let|var)\\s+${n}\\s*=\\s*(?:process\\.env\\.\\w+\\s*(?:\\|\\||\\?\\?)\\s*)?['"\`]([^'"\`$]*)['"\`]`))?.[1] ?? '';
  if (/^\w+(\.\w+)*\s*\+/.test(text)) {
    const parts = text.split('+').map((x) => x.trim()).map((x) => unquote(x) ?? (/^\w+$/.test(x) ? constant(x) : ''));
    const out = parts.join(''); return out.startsWith('/') ? out : undefined;
  }
  if (/^`.*`$/s.test(text)) { const out = text.slice(1, -1).replace(/\$\{(\w+)\}/g, (_m, n) => constant(n)).replace(/\$\{[^}]*\}/g, ''); return out.startsWith('/') ? out : undefined; }
  return undefined;
}

/** What a file gives to its importers: export name → local name, or another file ("re-export"). */
function exportMap(tree: Tree, file: string): Map<string, { local?: string; file?: string }> {
  const src = tree.contents[file], out = new Map<string, { local?: string; file?: string }>();
  const object = (body: string) => { for (const part of body.split(',')) { const m = part.trim().match(/^(\w+)(?:\s*:\s*(\w+))?$/); if (m) out.set(m[1], { local: m[2] ?? m[1] }); } };
  for (const m of src.matchAll(/module\.exports\s*=\s*(?:require\(\s*['"]([^'"]+)['"]\s*\)|\{([^}]*)\}|(\w+)\s*;?)/g)) {
    if (m[1]) { const to = resolveImport(tree, file, m[1]); if (to) out.set('*', { file: to }); } else if (m[2] !== undefined) object(m[2]); else out.set('default', { local: m[3] });
  }
  for (const m of src.matchAll(/(?:module\.)?exports\.(\w+)\s*=\s*(\w+)/g)) out.set(m[1], { local: m[2] });
  for (const m of src.matchAll(/export\s+default\s+(\w+)\s*;?/g)) if (!/^(async|function|class)$/.test(m[1])) out.set('default', { local: m[1] });
  for (const m of src.matchAll(/export\s+(?:const|let|var)\s+(\w+)/g)) out.set(m[1], { local: m[1] });
  for (const m of src.matchAll(/export\s*\{([^}]*)\}(?!\s*from)/g)) for (const part of m[1].split(',')) { const x = part.trim().match(/^(\w+)(?:\s+as\s+(\w+))?$/); if (x) out.set(x[2] ?? x[1], { local: x[1] }); }
  return out;
}

/** Follow an export to the router variable behind it. */
function routerBehind(tree: Tree, file: string, name: string, depth = 0): string | undefined {
  if (depth > 4) return undefined;
  const ex = exportMap(tree, file), hit = ex.get(name);
  if (hit?.local) return `${file}#${hit.local}`;
  const all = ex.get('*'); if (all?.file) return routerBehind(tree, all.file, name, depth + 1);
  return undefined;
}

const ROUTER_INIT = /(?:const|let|var)\s+(\w+)\s*(?::[^=\n]+)?=\s*(?:await\s+)?(?:express\(\)|(?:express\.)?Router\(|new\s+(?:\w+\.)?(?:Router|Hono|Elysia|Koa)\b|(?:Fastify|fastify|Koa|express\.Router)\()/g;

function expressRoutes(tree: Tree): Route[] {
  const files = Object.keys(tree.contents).filter((f) => SRC.test(f) && !NOT_SERVER.test(f) && !/(^|\/)(app|pages)\/.*\.(t|j)sx$/.test(f));
  interface File { src: string; imp: Map<string, string>; holders: Set<string> }
  const info = new Map<string, File>();
  for (const f of files) {
    const src = tree.contents[f], holders = new Set(['app', 'router', 'server', 'fastify', 'api', 'routes']);
    for (const x of src.matchAll(ROUTER_INIT)) holders.add(x[1]);
    info.set(f, { src, imp: imports(tree, f, src), holders });
  }

  // 1. mounts: parent.use('/prefix', child). A node is "file#variable"; children may be nested.
  const mounts: { parent: string; prefix: string; child: string }[] = [];
  const childOf = (f: string, expr: string): string | undefined => {
    const { imp, holders } = info.get(f)!;
    const req = expr.match(/^require\(\s*['"]([^'"]+)['"]\s*\)(?:\.(\w+))?$/);
    if (req) { const to = resolveImport(tree, f, req[1]); return to ? routerBehind(tree, to, req[2] ?? 'default') ?? `${to}#*` : undefined; }
    const ref = expr.match(/^(\w+)(?:\.(\w+))?(?:\(.*\))?$/s); if (!ref) return undefined;
    const to = imp.get(ref[1]);
    if (to) return ref[2] && ref[2] !== 'routes' ? routerBehind(tree, to, ref[2]) : routerBehind(tree, to, ref[1]) ?? routerBehind(tree, to, 'default') ?? `${to}#*`;
    return holders.has(ref[1]) ? `${f}#${ref[1]}` : undefined;
  };
  for (const [f, { src, holders }] of info) {
    for (const x of src.matchAll(new RegExp(`\\b(${[...holders].join('|')})\\.(?:use|register|route)\\(`, 'g'))) {
      const { args } = splitArgs(src, x.index! + x[0].length - 1);
      if (!args.length) continue;
      const first = pathOf(args[0].text, src);
      const prefix = first ?? args[1]?.text.match(/prefix\s*:\s*['"`]([^'"`]+)['"`]/)?.[1] ?? '';
      for (const a of first === undefined ? args : args.slice(1)) { const child = childOf(f, a.text); if (child && child !== `${f}#${x[1]}`) mounts.push({ parent: `${f}#${x[1]}`, prefix, child }); }
    }
  }
  const prefixes = (f: string, v: string, seen = new Set<string>()): string[] => {
    const id = `${f}#${v}`; if (seen.has(id)) return [];
    const up = mounts.filter((m) => m.child === id || m.child === `${f}#*`);
    if (!up.length) return [''];
    const out = up.flatMap((m) => { const [pf, pv] = m.parent.split('#'); return prefixes(pf, pv, new Set([...seen, id])).map((p) => norm(p + '/' + m.prefix)); });
    return out.length ? [...new Set(out)] : [''];
  };

  // 2. the routes themselves
  const out: Route[] = [];
  for (const [f, { src, imp, holders }] of info) {
    const named = (expr: string): Handler | undefined => {
      const inner = expr.match(/^[\w$.]+\(\s*([\s\S]*?)\s*\)$/);                       // asyncHandler(link.create)
      const ref = (inner ? inner[1] : expr).match(/(?:^|[?:]\s*)([\w$]+)(?:\.([\w$]+))?(?:\.bind\([^)]*\))?$/);
      if (!ref) return undefined;
      const [obj, prop] = ref[2] ? [ref[1], ref[2]] : [undefined, ref[1]];
      return findFunction(tree, prop, (obj ? imp.get(obj) : imp.get(prop)) ?? f);
    };
    const add = (method: Method, path: string, v: string, at: number, rest: { text: string; at: number }[]) => {
      const last = rest[rest.length - 1]; let handler: Handler | undefined;
      const middleware = rest.slice(0, -1).flatMap((a) => a.text.replace(/^\[|\]$/g, '').split(',')).map((x) => x.trim().slice(0, 60)).filter(Boolean);
      if (last) {
        const wrapped = last.text.match(/^[\w$.]+\(\s*(?=(?:async\s*)?(?:function\b|\())/);
        handler = /^(async\s*)?(function\b|\([^)]*\)\s*(:[^=]+)?=>|\w+\s*=>)/.test(last.text) ? handlerAt(f, src, last.at)
          : wrapped ? handlerAt(f, src, last.at + wrapped[0].length) : named(last.text);
      }
      for (const p of prefixes(f, v)) out.push({ method, path: norm(p + '/' + path), file: f, line: lineAt(src, at), middleware, handler });
    };
    const H = [...holders].join('|');
    for (const x of src.matchAll(new RegExp(`\\b(${H})\\.(${METHODS.join('|')})(?:<[^(]*>)?\\(`, 'g'))) {
      const { args } = splitArgs(src, x.index! + x[0].length - 1);
      const path = args[0] && pathOf(args[0].text, src);
      if (path === undefined || args.length < 2) continue;
      add(x[2].toUpperCase() as Method, path, x[1], x.index!, args.slice(1));
    }
    // router.route('/x').get(a).post(b)
    for (const x of src.matchAll(new RegExp(`\\b(${H})\\.route\\(`, 'g'))) {
      const call = splitArgs(src, x.index! + x[0].length - 1); const path = call.args[0] && pathOf(call.args[0].text, src);
      if (path === undefined || call.args.length !== 1) continue;
      for (let at = call.end; ;) {
        const m = src.slice(at).match(/^\s*\.(get|post|put|patch|delete|all)\(/); if (!m) break;
        const c = splitArgs(src, at + m[0].length - 1);
        if (m[1] !== 'all') add(m[1].toUpperCase() as Method, path, x[1], at + m[0].indexOf('.'), c.args);
        at = c.end;
      }
    }
  }
  return out;
}

/** SvelteKit: src/routes/api/x/[id]/+server.ts exports GET, POST...; +page.server.ts has form actions. */
function svelteRoutes(tree: Tree): Route[] {
  const out: Route[] = [];
  for (const f of Object.keys(tree.contents)) {
    const m = f.match(/^(?:.*\/)?src\/routes\/(.*?)\/?\+(server|page\.server)\.[jt]s$/); if (!m) continue;
    const path = norm(m[1].split('/').filter((s) => s && !/^\(.*\)$/.test(s)).map((s) => s.replace(/^\[\[?(?:\.\.\.)?(\w+)(?:=\w+)?\]?\]$/, ':$1')).join('/'));
    const src = tree.contents[f];
    if (m[2] === 'server') for (const x of src.matchAll(/export\s+(?:async\s+)?(?:function|const)\s+(GET|POST|PUT|PATCH|DELETE)\b/g)) out.push({ method: x[1] as Method, path, file: f, line: lineAt(src, x.index!), handler: handlerAt(f, src, src.indexOf('(', x.index! + x[0].length), x[1]) });
    else {
      const a = src.search(/export\s+const\s+actions\b/); if (a < 0) continue;
      const end = blockEnd(src, a), body = src.slice(a, end < 0 ? undefined : end);
      const keys = [...body.matchAll(/^([ \t]+)(?:async\s+)?(\w+)\s*(?::\s*(?:async\s*)?\(|\()/gm)], indent = keys[0]?.[1];   // the object's own keys only
      for (const [whole, pad, name, at] of keys.map((k) => [k[0], k[1], k[2], k.index!] as const)) if (pad === indent && whole) out.push({ method: 'POST', path: name === 'default' ? path : `${path}?/${name}`, file: f, line: lineAt(src, a + at), handler: handlerAt(f, src, a + at, name) });
    }
  }
  return out;
}

function nextRoutes(tree: Tree): Route[] {
  const out: Route[] = [];
  for (const f of Object.keys(tree.contents)) {
    const app = f.match(/^(?:.*\/)?(?:src\/)?app\/(.*?)\/?route\.(?:m|c)?[jt]s$/);
    const pages = f.match(/^(?:.*\/)?(?:src\/)?pages\/(api\/.*?)\.(?:m|c)?[jt]s$/);
    if (!app && !pages) continue;
    const seg = (app ? app[1] : pages![1].replace(/\/index$/, '')).split('/').filter((s) => s && !/^\(.*\)$/.test(s) && !s.startsWith('@'));
    const path = norm(seg.map((s) => s.replace(/^\[\[?\.\.\.(\w+)\]?\]$/, ':$1*').replace(/^\[(\w+)\]$/, ':$1')).join('/'));
    const src = tree.contents[f];
    if (app) {
      for (const x of src.matchAll(/export\s+(?:async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE)\s*\(|export\s+const\s+(GET|POST|PUT|PATCH|DELETE)\s*=/g)) {
        const method = (x[1] ?? x[2]) as Method;
        out.push({ method, path, file: f, line: lineAt(src, x.index!), handler: handlerAt(f, src, x.index!, method) });
      }
    } else {
      const d = src.match(/export\s+default\s+(?:async\s+)?function\b[^{]*|export\s+default\s+(\w+)/);
      if (!d) continue;
      const handler = d[1] ? findFunction(tree, d[1], f) : handlerAt(f, src, d.index!);
      const methods = [...new Set([...src.matchAll(/method\s*===?\s*['"](GET|POST|PUT|PATCH|DELETE)['"]/g)].map((m) => m[1] as Method))];
      for (const method of methods.length ? methods : (['GET', 'POST'] as Method[])) out.push({ method, path, file: f, line: lineAt(src, d.index!), handler });
    }
  }
  return out;
}

/** Routes declared inside the app folder `dir` ('' = whole repo). */
export function discoverRoutes(tree: Tree, dir = ''): Route[] {
  // Test files declare routes of their own (app.get('/api/test')) that the running app never serves.
  const isTest = (f: string) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(f) || /(^|\/)(__tests__|tests?|e2e)\//.test(f.slice(dir ? dir.length + 1 : 0));
  const inDir = (f: string) => (!dir || f.startsWith(dir + '/')) && !isTest(f);
  const scoped: Tree = { files: tree.files.filter(inDir), contents: Object.fromEntries(Object.entries(tree.contents).filter(([f]) => inDir(f))) };
  const seen = new Set<string>();
  return [...expressRoutes(scoped), ...nextRoutes(scoped), ...svelteRoutes(scoped)].filter((r) => {
    const k = `${r.method} ${r.path}`;
    if (seen.has(k)) return false;
    seen.add(k); return true;
  });
}

export const routeKey = (r: { method: string; path: string }) => `${r.method} ${r.path}`;
