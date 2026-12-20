// Route discovery: list the HTTP endpoints in the repo's source and find each one's handler code.
// Static and pure (works on a Tree snapshot). Covers Express/Koa-router/Fastify/Hono style
// `app.post('/path', ..., handler)` calls with router mounts, and Next.js app/ and pages/ API routes.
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

function expressRoutes(tree: Tree): Route[] {
  const files = Object.keys(tree.contents).filter((f) => SRC.test(f) && !NOT_SERVER.test(f) && !/(^|\/)(app|pages)\/.*\.(t|j)sx$/.test(f));
  // 1. router mounts: app.use('/api', ordersRouter) → prefix for the file that defines ordersRouter
  const prefixOf = new Map<string, string>();
  for (const f of files) {
    const src = tree.contents[f]; const imp = imports(tree, f, src);
    for (const x of src.matchAll(/\b\w+\.(?:use|register|route)\(\s*['"`](\/[^'"`]*)['"`]\s*,\s*(?:require\(\s*['"]([^'"]+)['"]\s*\)|(\w+))/g)) {
      const to = x[2] ? resolveImport(tree, f, x[2]) : imp.get(x[3]);
      if (to) prefixOf.set(to, norm(x[1]));
    }
  }
  const out: Route[] = [];
  for (const f of files) {
    const src = tree.contents[f];
    const holders = new Set(['app', 'router', 'server', 'fastify', 'api', 'routes']);
    for (const x of src.matchAll(/(?:const|let|var)\s+(\w+)\s*=\s*(?:express\(\)|(?:express\.)?Router\(\)|new\s+(?:Router|Hono|Elysia)\(|(?:Fastify|fastify|Koa|new\s+Koa)\()/g)) holders.add(x[1]);
    const imp = imports(tree, f, src);
    const re = new RegExp(`\\b(${[...holders].join('|')})\\.(${METHODS.join('|')})\\(\\s*(['"\`])(\\/[^'"\`]*)\\3\\s*,`, 'g');
    for (const x of src.matchAll(re)) {
      const method = x[2].toUpperCase() as Method;
      const path = norm((prefixOf.get(f) ?? '') + x[4]);
      const argsAt = x.index! + x[0].length;
      // the handler is the last argument: inline function, or an identifier / member reference
      const rest = src.slice(argsAt, argsAt + 4000);
      let handler: Handler | undefined;
      const middleware = (rest.match(/^\s*((?:[\w.]+\s*,\s*)*)/)?.[1] ?? '').split(',').map((x) => x.trim()).filter(Boolean);
      const inline = rest.match(/^\s*(?:[\w.]+\s*,\s*)*(async\s*)?(?:function\b[^(]*\([^)]*\)|\([^)]*\)\s*=>|\w+\s*=>)\s*\{/);
      if (inline) handler = handlerAt(f, src, argsAt + inline.index!);
      else {
        const ref = rest.match(/^\s*((?:[\w.]+\s*,\s*)*)([\w$]+)(?:\.([\w$]+))?\s*\)/);
        if (ref) {
          const [obj, prop] = ref[3] ? [ref[2], ref[3]] : [undefined, ref[2]];
          const prefer = obj ? imp.get(obj) : imp.get(prop) ?? f;
          handler = findFunction(tree, prop, prefer);
        }
      }
      out.push({ method, path, file: f, line: lineAt(src, x.index!), middleware, handler });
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
  const inDir = (f: string) => !dir || f.startsWith(dir + '/');
  const scoped: Tree = { files: tree.files.filter(inDir), contents: Object.fromEntries(Object.entries(tree.contents).filter(([f]) => inDir(f))) };
  const seen = new Set<string>();
  return [...expressRoutes(scoped), ...nextRoutes(scoped)].filter((r) => {
    const k = `${r.method} ${r.path}`;
    if (seen.has(k)) return false;
    seen.add(k); return true;
  });
}

export const routeKey = (r: { method: string; path: string }) => `${r.method} ${r.path}`;
