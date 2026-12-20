// Runner = where the copy of the app runs. 'daytona' (a private sandbox) or 'local' (a copied
// folder on this machine, for code you own). The engine sees the same interface for both.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync, closeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import * as D from './sponsors/daytona.js';
import { TREE } from './agents/tree.js';
import { detectStack, BootError, type Stack, type Tree } from './discover/stack.js';

export const CROWD_FILE = new URL('./agents/crowd.mjs', import.meta.url).pathname;

export interface Runner {
  kind: 'daytona' | 'local';
  stack: Stack; tree: Tree; commit?: string; egress: 'blocked' | 'restricted' | 'open';
  boot(repo: string, o?: { ref?: string; subdir?: string; log?: (m: string) => void }): Promise<void>;
  /** Run one phase of the crowd script next to the app. */
  crowd<T>(input: Record<string, unknown>): Promise<T>;
  /** Put the app's data back to how it was after boot, and restart it. */
  reset(): Promise<void>;
  /** Copy the app's SQLite files out; returns local paths, newest first. */
  databases(): Promise<string[]>;
  /** Write files (paths from the repo root), rebuild if the app needs it, restart. Throws if the app does not come back. */
  deploy(files: Record<string, string>): Promise<void>;
  teardown(): Promise<void>;
}

// Data the app writes while it runs. Saved once after the first boot, put back before every try.
export const DATA_FIND = `find . \\( -name node_modules -o -name .git -o -name .next \\) -prune -o -type f \\( -name '*.db' -o -name '*.db-*' -o -name '*.sqlite' -o -name '*.sqlite3' -o -name '*.sqlite-*' -o -name '*.sqlite3-*' -o -name 'db.json' -o -path '*/data/*.json' \\) -print`;
export const SAVE_DATA = (to: string) => `${DATA_FIND} > ${to}.list && { [ -s ${to}.list ] && tar -cf ${to}.tar -T ${to}.list || rm -f ${to}.tar; }; true`;
export const RESTORE_DATA = (from: string) => `${DATA_FIND} | while IFS= read -r f; do rm -f "$f"; done; [ -f ${from}.tar ] && tar -xf ${from}.tar; true`;
export const isDb = (f: string) => /\.(db|sqlite3?)$/.test(f);

export function daytonaRunner(): Runner {
  let t: D.Target;
  const r: Runner = {
    kind: 'daytona', egress: 'open', stack: undefined as any, tree: undefined as any,
    async boot(repo, o) {
      t = await D.bootTarget(repo, o);
      Object.assign(r, { stack: t.stack, tree: t.tree, commit: t.commit, egress: t.egress });
      await D.stopApp(t); await D.exec(t, SAVE_DATA('/tmp/doom-data')); await D.restart(t);
      await D.upload(t, '/tmp/doom-crowd.mjs', readFileSync(CROWD_FILE, 'utf8'));
    },
    async crowd(input) {
      await D.upload(t, '/tmp/doom-in.json', JSON.stringify({ url: `http://localhost:${t.stack.port}`, ...input }));
      await D.sh(t.sandbox, 'node /tmp/doom-crowd.mjs /tmp/doom-in.json /tmp/doom-out.json', undefined, 120);
      return JSON.parse(await D.download(t, '/tmp/doom-out.json'));
    },
    async reset() { await D.stopApp(t); await D.exec(t, RESTORE_DATA('/tmp/doom-data')); await D.restart(t); },
    async databases() {
      const dir = mkdtempSync(join(tmpdir(), 'doom-db-'));
      await D.exec(t, `rm -rf /tmp/doom-out && mkdir -p /tmp/doom-out && ${DATA_FIND} | xargs -r ls -t > /tmp/doom-out/list; n=0; while IFS= read -r f; do cp "$f" "/tmp/doom-out/$(echo "$f" | sed 's|^\\./||; s|/|__|g')"; done < /tmp/doom-out/list; tar -cf /tmp/doom-out.tar -C /tmp/doom-out .`);
      writeFileSync(join(dir, 'out.tar'), await D.downloadRaw(t, '/tmp/doom-out.tar'));
      spawnSync('tar', ['-xf', 'out.tar'], { cwd: dir });
      return listDbs(dir);
    },
    async deploy(files) {
      for (const [rel, c] of Object.entries(files)) await D.writeFile(t, rel, c);
      if (t.stack.build) { await D.stopApp(t); try { await D.sh(t.sandbox, t.stack.build, D.appDir(t.stack), 600, t.stack.env); } catch (e: any) { throw new Error(`build failed: ${String(e.message).slice(-900)}`); } }
      await D.restart(t);
    },
    async teardown() { if (t) await D.teardown([t.sandbox]); },
  };
  return r;
}

function listDbs(dir: string): string[] {
  const order = readFileSync(join(dir, 'list'), 'utf8').split('\n').filter(Boolean).map((f) => f.replace(/^\.\//, '').replace(/\//g, '__'));
  return order.filter(isDb).map((f) => join(dir, f));
}

/**
 * Local runner: the app runs from a copy of the folder, so Doom never writes to your files or your
 * dev database. Only for code you own: remote repos are refused before this point.
 */
export function localRunner(): Runner {
  let work = '', root = '';
  let proc: ChildProcess | undefined;
  const logFile = () => join(work, 'app.log');
  const appDir = () => (r.stack.dir ? join(root, r.stack.dir) : root);
  const sh = (cmd: string, env: Record<string, string> = {}, cwd = appDir()) => {
    const p = spawnSync('sh', ['-c', cmd], { cwd, env: { ...process.env, ...env }, encoding: 'utf8', maxBuffer: 64 << 20 });
    if (p.status !== 0) throw new Error(`\`${cmd}\` failed (${p.status}): ${(p.stdout + p.stderr).slice(-900)}`);
    return p.stdout;
  };
  const url = () => `http://localhost:${r.stack.port}`;
  const start = async () => {
    const fd = openSync(logFile(), 'w');
    proc = spawn('sh', ['-c', `exec ${r.stack.start}`], { cwd: appDir(), env: { ...process.env, ...r.stack.env }, stdio: ['ignore', fd, fd], detached: true });
    closeSync(fd);
    const end = Date.now() + Number(process.env.BOOT_TIMEOUT_MS || 60_000);
    while (Date.now() < end) {
      if (proc.exitCode !== null) break;
      try { if ((await fetch(url() + r.stack.health, { signal: AbortSignal.timeout(2000) })).status < 500) return; } catch {}
      await new Promise((res) => setTimeout(res, 150));
    }
    const tail = readFileSync(logFile(), 'utf8').split('\n').slice(-30).join('\n');
    throw new BootError(`The app did not answer on :${r.stack.port}${r.stack.health}. Last log lines:\n${tail}`);
  };
  const stop = () => new Promise<void>((res) => {
    if (!proc || proc.exitCode !== null || !proc.pid) return res();
    proc.once('exit', () => res());
    try { process.kill(-proc.pid, 'SIGKILL'); } catch { proc.kill('SIGKILL'); } // whole group: npm and its children
  });
  const r: Runner = {
    kind: 'local', egress: 'open', stack: undefined as any, tree: undefined as any,
    async boot(repo, o) {
      work = mkdtempSync(join(tmpdir(), 'doom-local-')); root = join(work, 'app');
      const skip = new Set(['.git', 'runs', 'design', '.next']);
      mkdirSync(root);
      for (const e of readdirSync(repo)) if (!skip.has(e)) cpSync(join(repo, e), join(root, e), { recursive: true, verbatimSymlinks: true, mode: 2 /* clone when the disk can */ });
      writeFileSync(join(work, 'tree.mjs'), TREE);
      sh(`node "${join(work, 'tree.mjs')}"`, { ROOT: root, OUT: join(work, 'tree.json') }, work);
      r.tree = JSON.parse(readFileSync(join(work, 'tree.json'), 'utf8'));
      r.stack = detectStack(r.tree, { subdir: o?.subdir, port: Number(process.env.TARGET_PORT || 3999) });
      o?.log?.(`stack: ${r.stack.framework} (${r.stack.pm}) in ${r.stack.dir || '.'} · start \`${r.stack.start}\` on :${r.stack.port}`);
      if (!existsSync(join(appDir(), 'node_modules'))) {
        o?.log?.(`install: ${r.stack.install}`);
        try { sh(r.stack.install, r.stack.config.env ?? {}); } catch (e: any) { throw new BootError(`install failed: ${e.message}`); }
      }
      for (const c of r.stack.setup) { o?.log?.(`setup: ${c}`); try { sh(c, r.stack.env); } catch (e: any) { throw new BootError(`setup failed: ${e.message}`); } }
      if (r.stack.build) { o?.log?.(`build: ${r.stack.build}`); try { sh(r.stack.build, r.stack.env); } catch (e: any) { throw new BootError(`build failed: ${e.message}`); } }
      r.commit = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).stdout?.trim() || undefined;
      await start(); await stop();
      sh(SAVE_DATA(join(work, 'data')));
      await start();
    },
    async crowd(input) {
      const i = join(work, 'in.json'), out = join(work, 'out.json');
      writeFileSync(i, JSON.stringify({ url: url(), ...input }));
      await new Promise<void>((res, rej) => spawn('node', [CROWD_FILE, i, out], { stdio: 'ignore' }).on('close', (c) => (c === 0 ? res() : rej(new Error(`crowd exited ${c}`)))));
      return JSON.parse(readFileSync(out, 'utf8'));
    },
    async reset() { await stop(); sh(RESTORE_DATA(join(work, 'data'))); await start(); },
    async databases() {
      const dir = mkdtempSync(join(work, 'db-'));
      const files = sh(`${DATA_FIND} | while IFS= read -r f; do ls -t "$f"; done`).split('\n').filter(Boolean);
      writeFileSync(join(dir, 'list'), files.join('\n'));
      for (const f of files) cpSync(join(appDir(), f), join(dir, f.replace(/^\.\//, '').replace(/\//g, '__')));
      return listDbs(dir);
    },
    async deploy(files) {
      for (const [rel, c] of Object.entries(files)) writeFileSync(join(root, rel), c);
      if (r.stack.build) { await stop(); try { sh(r.stack.build, r.stack.env); } catch (e: any) { throw new Error(`build failed: ${e.message}`); } } else await stop();
      await start();
    },
    async teardown() { await stop(); if (work && basename(work).startsWith('doom-local-')) rmSync(work, { recursive: true, force: true }); },
  };
  return r;
}
