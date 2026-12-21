// Step 5, "fixes it": the model returns small search/replace edits; Doom applies them, checks that
// the files still parse and keep their exports, and turns them into one unified diff.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { transform } from 'esbuild';
import type { PromiseRecord, Try } from '../board.js';
import type { Tree } from '../discover/stack.js';
import { SYSTEM, type Ask } from '../model/qwen.js';

export interface Edit { file: string; search: string; replace: string }
export interface Fix { files: Record<string, string>; diff: string; why: string }

/** Several blocks may follow one FILE line. Code fences around blocks are ignored. */
export function parseEdits(reply: string): { edits: Edit[]; why: string } {
  const edits: Edit[] = [];
  let file = '', part: 'search' | 'replace' | undefined, search: string[] = [], replace: string[] = [];
  for (const l of reply.replace(/\r\n/g, '\n').split('\n')) {
    const f = l.match(/^\s*(?:#+\s*)?\**FILE:\**\s*`?([^`\n]+?)`?\s*$/);
    if (!part && f) { file = f[1].trim().replace(/^\.?\//, ''); continue; }
    if (/^<{5,}\s*SEARCH/.test(l)) { part = 'search'; search = []; replace = []; continue; }
    if (part === 'search' && /^={5,}\s*$/.test(l)) { part = 'replace'; continue; }
    if (part === 'replace' && /^>{5,}\s*REPLACE/.test(l)) { if (file) edits.push({ file, search: search.join('\n'), replace: replace.join('\n') }); part = undefined; continue; }
    if (part === 'search') search.push(l); else if (part === 'replace') replace.push(l);
  }
  return { edits, why: reply.match(/^\W*WHY:\W*(.+)$/m)?.[1]?.trim().slice(0, 300) ?? '' };
}

/** Apply edits to the current sources. Every SEARCH must match exactly one place. */
export function applyEdits(tree: Tree, edits: Edit[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of edits) {
    if (e.file.split('/').includes('..') || /(^|\/)(node_modules|package(-lock)?\.json)(\/|$)/.test(e.file)) throw new Error(`the fix may not touch ${e.file}`);
    const src = out[e.file] ?? tree.contents[e.file];
    if (src === undefined) throw new Error(`${e.file} is not one of the app's source files`);
    if (!e.search.trim()) throw new Error(`empty SEARCH block for ${e.file}`);
    let at = src.split(e.search).length - 1;
    if (at === 1) { out[e.file] = src.replace(e.search, () => e.replace); continue; }
    // Models sometimes lose trailing spaces or re-indent: match line by line, ignoring outer whitespace.
    const lines = src.split('\n'), want = e.search.split('\n').map((l) => l.trim());
    const hits = lines.flatMap((_, k) => (want.every((w, n) => lines[k + n]?.trim() === w) ? [k] : []));
    if (hits.length !== 1) throw new Error(`a SEARCH block for ${e.file} matches ${Math.max(at, hits.length)} places, it must match exactly one`);
    out[e.file] = [...lines.slice(0, hits[0]), ...e.replace.split('\n'), ...lines.slice(hits[0] + want.length)].join('\n');
  }
  for (const [f, c] of Object.entries(out)) if (c === tree.contents[f]) delete out[f];
  if (!Object.keys(out).length) throw new Error('the fix changes nothing');
  return out;
}

const exportsOf = (src: string) => new Set([...src.matchAll(/export\s+(?:async\s+)?(?:function\*?|const|let|var|class)\s+(\w+)|(?:module\.)?exports\.(\w+)\s*=/g)].map((m) => m[1] ?? m[2]));

/** The patched files must parse and must not lose anything other files may import. */
export async function validate(tree: Tree, files: Record<string, string>) {
  for (const [f, c] of Object.entries(files)) {
    const loader = /\.(m|c)?ts$/.test(f) ? 'ts' : /\.tsx$/.test(f) ? 'tsx' : /\.jsx$/.test(f) ? 'jsx' : /\.(m|c)?js$/.test(f) ? 'jsx' : undefined;
    if (!loader) throw new Error(`the fix may only change JavaScript or TypeScript (got ${f})`);
    try { await transform(c, { loader, logLevel: 'silent' }); }
    catch (e: any) { const m = e.errors?.[0]; throw new Error(`${f} does not parse after the fix: ${m ? `${m.text} (line ${m.location?.line})` : e.message}`); }
    const now = exportsOf(c);
    for (const name of exportsOf(tree.contents[f])) if (!now.has(name)) throw new Error(`${f} lost its export "${name}"`);
  }
}

/** Unified diff with a/ b/ paths from the repo root, so `git apply` takes it as is. */
export function diffOf(tree: Tree, files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'doom-diff-'));
  try {
    const out: string[] = [];
    for (const [f, c] of Object.entries(files)) {
      for (const [side, text] of [['a', tree.contents[f]], ['b', c]] as const) { mkdirSync(dirname(join(dir, side, f)), { recursive: true }); writeFileSync(join(dir, side, f), text); }
      const r = spawnSync('git', ['diff', '--no-index', '--no-color', '--no-ext-diff', '--no-prefix', `a/${f}`, `b/${f}`], { cwd: dir, encoding: 'utf8' });
      if (r.status !== 1) throw new Error(`no changes in ${f}`);
      out.push(r.stdout.replace(/^index .*\n/m, ''));
    }
    return out.join('');
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

const tryLine = (t: Try) => `${t.stage}${t.attempt ? ` patch ${t.attempt}` : ''}, ${t.mode}: ${t.sent} sent, ${t.accepted} accepted, counted ${t.observed ?? '?'}, allowed ${t.allowed ?? '?'} → ${t.held === null ? `no result (${t.note})` : t.held ? 'held' : 'broke'}`;

export async function writeFix(ask: Ask, o: { promise: PromiseRecord; tree: Tree; source: string; schema: string; failed: { diff?: string; error: string }[] }): Promise<Fix> {
  const p = o.promise;
  const main = p.file && o.tree.contents[p.file] ? `=== ${p.file} (the weak spot, without line numbers: copy SEARCH text from here) ===\n${o.tree.contents[p.file]}\n\n` : '';
  const reply = await ask([
    { role: 'system', content: SYSTEM },
    { role: 'user', content:
`A crowd test on my app proved a bug. Write the smallest correct fix.

PROMISE THAT BROKE: ${p.title}
WHAT GOES WRONG: ${p.harm}
WEAK SPOT: ${p.route}${p.file ? ` in ${p.file}:${p.line}` : ''}. ${p.why}
THE TEST: ${JSON.stringify({ attack: p.attack, fire: p.recipe.fire, check: p.recipe.check, max: p.recipe.max })}
RESULTS
${p.tries.slice(-8).map(tryLine).join('\n')}
${o.failed.map((f, k) => `\nEARLIER FIX ${k + 1} DID NOT WORK: ${f.error}\n${(f.diff ?? '').slice(0, 2500)}`).join('\n')}

RULES
- Let the database or one synchronous step decide, not a check done earlier. Good fixes: one conditional write that claims the thing BEFORE any await (UPDATE ... SET used = 1 WHERE id = ? AND used = 0, then look at the number of changed rows); INSERT ... SELECT ... WHERE; a transaction the driver runs as one unit; increment in the database instead of read-add-write; a per-key in-process queue (promise chain in a Map) around the whole read-and-write when the data lives in memory or in a file.
- Careful: BEGIN/COMMIT on one shared SQLite connection does not separate two async requests. If the driver is async, prefer a single statement or a per-key queue.
- If a later step can fail after the claim, give the claim back.
- The person who wins must still get the same successful reply as before, and the others the app's own normal refusal (the same status and shape the code already uses for "already taken").
- For records readable by strangers: require the login the app already has, let people read only their own record (admins may read all), and never return secrets. If the app has no login at all, do not invent one: return only the public fields instead.
- Change only JavaScript or TypeScript source files listed here. No new dependencies, no schema or migration files, no new environment variables, no unrelated clean-up. Keep every export and the code style.

DATABASE
${o.schema || 'No SQLite file.'}

${main}SOURCE (line numbers on the left are not part of the files)
${o.source}

Reply in exactly this format, with as many FILE blocks as you need. SEARCH must be copied exactly from the file and match one place only:
WHY: one plain sentence that says why the fix works
FILE: path/from/repo/root.js
<<<<<<< SEARCH
old lines
=======
new lines
>>>>>>> REPLACE` },
  ], { timeoutMs: 240_000 });
  const { edits, why } = parseEdits(reply);
  if (!edits.length) throw new Error('the model returned no edits');
  const files = applyEdits(o.tree, edits);
  await validate(o.tree, files);
  return { files, diff: diffOf(o.tree, files), why };
}
