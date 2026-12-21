// Step 2, "learns the app": pick the source files that matter and have a fast model say what the
// app is for, who uses it and what they do in it. Pure text in, plain words out.
import type { AppStory } from '../board.js';
import type { Stack, Tree } from '../discover/stack.js';
import { importedFiles, type Route } from '../discover/routes.js';
import { rankRoute } from '../discover/rank.js';
import { MODELS, SYSTEM, parseJson, type Ask } from '../model/qwen.js';

const CODE = /\.((m|c)?[jt]sx?|prisma|sql)$/;
const NOISE = /(^|\/)(node_modules|dist|build|coverage|tests?|__tests__|e2e|cypress|docs?|migrations|locales?|i18n|public\/(vendor|lib)|fixed|attacks)\/|\.(test|spec|config|min|stories)\.|(^|\/)(eslint|prettier|vite|tailwind|postcss|jest)\b/i;
const STATE = /(^|\/)(db|database|store|storage|models?|entities|schema|seed|data|prisma|repositor(y|ies)|services?|controllers?|handlers?|queries|utils?)(\/|\.|s\.)/i;
const ACCESS = /(auth|session|middleware|guard|jwt|passport|user|login)/i;

/** Every code file that could matter, for the reader to choose from. */
export const codeFiles = (tree: Tree, dir: string) => Object.keys(tree.contents).filter((f) => (!dir || f.startsWith(`${dir}/`)) && CODE.test(f) && !NOISE.test(f) && !/(^|\/)(components|static|styles)\//.test(f));

/** Source files in the order the model should see them, cut to a character budget. Line numbers included. */
export function sourceFor(tree: Tree, stack: Pick<Stack, 'dir'>, routes: Route[], first: string[] = [], budget = 140_000): { text: string; files: string[] } {
  const dir = stack.dir ? `${stack.dir}/` : '';
  const weight = new Map<string, number>();
  for (const f of Object.keys(tree.contents)) {
    if (!f.startsWith(dir) || !CODE.test(f) || NOISE.test(f)) continue;
    let w = 1;
    if (/schema\.prisma$|\.sql$/.test(f)) w += 60;
    if (STATE.test(f)) w += 20;
    if (ACCESS.test(f)) w += 12;
    if (/(^|\/)(components|static|public|pages\/(?!api)|styles|templates|patches)\//.test(f)) w -= 30;
    if (/\.[jt]sx$/.test(f)) w -= 8;                                          // screens: last
    if (/(^|\/)(server|app|index|main)\.(m|c)?[jt]s$/.test(f)) w += 15;
    weight.set(f, w);
  }
  const best = new Map<string, number>();   // the files that hold the most promising routes come first
  for (const r of routes) for (const f of new Set([r.file, r.handler?.file])) if (f && weight.has(f)) best.set(f, Math.max(best.get(f) ?? 0, (r.method === 'GET' ? 4 : 14) + 4 * Math.max(0, rankRoute(r).score)));
  for (const [f, w] of best) weight.set(f, weight.get(f)! + w);
  // What the write routes use comes along: their imports, and the imports of those.
  for (const h of new Set(routes.filter((r) => r.method !== 'GET').map((r) => r.handler?.file ?? r.file))) for (const a of importedFiles(tree, h)) {
    if (weight.has(a)) weight.set(a, weight.get(a)! + 4);
    for (const b of importedFiles(tree, a)) if (weight.has(b)) weight.set(b, weight.get(b)! + 2);
  }
  first.forEach((f, k) => { if (weight.has(f)) weight.set(f, 1000 - k); });   // files the reader asked for
  const files: string[] = []; let text = '';
  for (const [f] of [...weight].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)) {
    const src = tree.contents[f];
    const block = `=== ${f} ===\n${src.split('\n').map((l, i) => `${i + 1}| ${l.length > 400 ? l.slice(0, 400) + '…' : l}`).join('\n')}\n\n`;
    if (text.length + block.length > budget) continue;
    text += block; files.push(f);
  }
  return { text, files };
}

export async function readApp(ask: Ask, o: { source: string; readme?: string; routes: Route[]; files: string[] }): Promise<AppStory & { files: string[] }> {
  const out = await ask([
    { role: 'system', content: SYSTEM },
    { role: 'user', content:
`Read this app and say what it is for. Use short plain sentences a non-programmer understands. Describe only what the code shows.

ROUTES
${o.routes.map((r) => `${r.method} ${r.path}`).join('\n').slice(0, 4000)}

README (start)
${(o.readme ?? '(none)').slice(0, 2500)}

ALL SOURCE FILES
${o.files.join('\n').slice(0, 14_000)}

SOURCE (part of it)
${o.source.slice(0, 45_000)}

Reply ONLY with JSON:
{"what": "one sentence: what the app is for", "people": "who uses it, a few words", "actions": ["3 to 6 things people do in it that change data, each 2 to 6 words. Start with the one the app exists for"],
 "files": ["up to 25 paths from ALL SOURCE FILES that a tester must read to try those actions over HTTP, most important first: the route of each action, the routes that create what it needs (a list, an item, a product, a group), sign-up and log-in, input validation, and the database schema"]}` },
  ], { model: MODELS.fast, json: true, timeoutMs: 120_000 });
  const j = parseJson(out);
  const s = (v: unknown, n: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
  if (!s(j.what, 10)) throw new Error('the reader returned no description');
  return { what: s(j.what, 240), people: s(j.people, 120), actions: (Array.isArray(j.actions) ? j.actions : []).map((a: unknown) => s(a, 60)).filter(Boolean).slice(0, 6),
    files: (Array.isArray(j.files) ? j.files : []).map(String).filter((f: string) => o.files.includes(f)).slice(0, 25) };
}
