// The app's data, seen from next to the app. Plain JS, no dependencies: uploaded into the sandbox
// or run as a local child process. Works on the app folder (cwd).
//   node data.mjs save <snap>            copy the whole folder (minus dependencies) to <snap>
//   node data.mjs restore <snap>         put it back: changed files restored, new files removed
//   node data.mjs keep <snap> <file>...  take the current version of these files into the snapshot (a patch)
//   node data.mjs dbs <out>              copy every SQLite file to <out>/<n>.db (with its -wal), newest first
import { closeSync, copyFileSync, cpSync, existsSync, mkdirSync, openSync, readSync, readdirSync, rmSync, statSync, utimesSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';

const SKIP = new Set(['node_modules', '.git', '.next', '.svelte-kit', '.turbo', '.cache', '.output']);
function* walk(dir, root = dir) {
  let ents = []; try { ents = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    const p = join(dir, e.name);
    if (e.isDirectory()) { if (!SKIP.has(e.name)) yield* walk(p, root); } else if (e.isFile()) yield relative(root, p);
  }
}
const copy = (from, to) => { mkdirSync(dirname(to), { recursive: true }); copyFileSync(from, to); const s = statSync(from); utimesSync(to, s.atime, s.mtime); };
const isSqlite = (f) => {
  try { const fd = openSync(f, 'r'), b = Buffer.alloc(16); readSync(fd, b, 0, 16, 0); closeSync(fd); return b.toString('latin1').startsWith('SQLite format 3'); } catch { return false; }
};

const [, , cmd, target, ...rest] = process.argv;
if (cmd === 'save') { rmSync(target, { recursive: true, force: true }); let n = 0; for (const f of walk('.')) { copy(f, join(target, f)); n++; } console.log(n); }
if (cmd === 'keep') for (const f of rest) copy(f, join(target, f));
if (cmd === 'restore') {
  const want = new Set(walk(target)); let n = 0;
  for (const f of walk('.')) if (!want.has(f)) { rmSync(f, { force: true }); n++; }
  for (const f of want) {
    const a = statSync(join(target, f)); let same = false;
    try { const b = statSync(f); same = a.size === b.size && Math.abs(a.mtimeMs - b.mtimeMs) < 2; } catch {}
    if (!same) { copy(join(target, f), f); n++; }
  }
  console.log(n);
}
if (cmd === 'dbs') {
  rmSync(target, { recursive: true, force: true }); mkdirSync(target, { recursive: true });
  const dbs = [...walk('.')].filter((f) => !/-(wal|shm|journal)$/.test(f) && isSqlite(f)).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs).slice(0, 5);
  dbs.forEach((f, i) => { cpSync(f, join(target, `${i}.db`)); if (existsSync(`${f}-wal`)) cpSync(`${f}-wal`, join(target, `${i}.db-wal`)); });
  console.log(JSON.stringify(dbs));
}
