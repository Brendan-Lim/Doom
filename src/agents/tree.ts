// Source-tree snapshot, run where the code lives (inside the Daytona target, or as a
// local child process for LOCAL=1). Prints or writes ONE JSON object:
//   { files: string[], contents: { [relPath]: string } }
// Paths are relative to ROOT. Only text files Doom needs are read (manifests, configs,
// JS/TS source); dependencies and build output are skipped. Nothing here executes the app.
export const TREE = `
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
const ROOT = process.env.ROOT || '.';
const OUT = process.env.OUT || '';
const SKIP = new Set(['node_modules', '.git', '.next', 'dist', 'build', 'out', 'coverage', '.turbo', '.vercel', '.cache', '.svelte-kit', '.output']);
const READ = /(^|\\/)(package\\.json|doom\\.json|(\\.env)?\\.(example|sample|template)(\\.env)?|README\\.md|schema\\.prisma|prisma\\.config\\.[cm]?[jt]s|next\\.config\\.[cm]?[jt]s|tsconfig\\.json)$|\\.((m|c)?[jt]sx?|sql)$/i;
const MAX_FILES = 3000, MAX_FILE = 200_000, MAX_TOTAL = 4_000_000;
const files = [], contents = {};
let total = 0;
function walk(dir, depth) {
  if (depth > 8 || files.length >= MAX_FILES) return;
  let ents = [];
  try { ents = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    if (files.length >= MAX_FILES) return;
    const p = join(dir, e.name);
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) { if (!SKIP.has(e.name)) walk(p, depth + 1); continue; }
    if (!e.isFile()) continue;
    const rel = relative(ROOT, p).split('\\\\').join('/');
    files.push(rel);
    if (!READ.test(rel) || rel.endsWith('.min.js') || rel.endsWith('.d.ts')) continue;
    try {
      const size = statSync(p).size;
      if (size > MAX_FILE || total + size > MAX_TOTAL) continue;
      contents[rel] = readFileSync(p, 'utf8'); total += size;
    } catch {}
  }
}
walk(ROOT, 0);
const json = JSON.stringify({ files, contents });
if (OUT) { writeFileSync(OUT, json); console.log(JSON.stringify({ ok: true, files: files.length, read: Object.keys(contents).length })); }
else console.log(json);
`;
