// Runner = where the target app and the agents execute. 'daytona' (real sandboxes) or 'local'
// (child processes on this machine, for a folder you own). Same interface for the orchestrator.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, openSync, readFileSync, writeFileSync, closeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as D from './sponsors/daytona.js';
import { TREE } from './agents/tree.js';
import { detectStack, BootError, type Stack, type Tree } from './discover/stack.js';

export interface Handle { id: string }
export interface Runner {
  kind: 'daytona' | 'local';
  url: string; token?: string; targetId: string;
  stack?: Stack; tree?: Tree; commit?: string; egress?: 'blocked' | 'restricted' | 'open';
  boot(repo: string, o?: { ref?: string; subdir?: string; log?: (m: string) => void }): Promise<void>;
  workers(n: number, role: 'scout' | 'attacker'): Promise<Handle[]>;
  run<T>(hs: Handle[], script: string, env: (i: number) => Record<string, string>): Promise<(T | { error: string })[]>;
  /** Paths are relative to the repo root. */
  readFile(rel: string): Promise<string>;
  writeFile(rel: string, content: string): Promise<void>;
  applyDiff(diff: string): Promise<void>;
  /** Shell command in the app folder (reading the app's own database). */
  exec(cmd: string): Promise<string>;
  restart(): Promise<void>;
  teardown(): Promise<void>;
}

/** Run a script as N local node processes (orchestrator-side workers). */
export function runLocal<T>(n: number, script: string, env: (i: number) => Record<string, string>, cwd?: string): Promise<(T | { error: string })[]> {
  return Promise.all(Array.from({ length: n }, (_, i) => new Promise<any>((res) => {
    const p = spawn('node', ['--input-type=module', '-e', script], { env: { ...process.env, ...env(i) }, cwd });
    let out = ''; p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (out += d));
    p.on('close', () => { try { res(JSON.parse(out.trim().split('\n').pop()!)); } catch { res({ error: out.slice(-300) || 'no output' }); } });
  })));
}

/** WORKERS=daytona: agents in their own sandboxes (needs sandbox->preview egress, blocked on Tier 1).
 *  WORKERS=local (default): target in Daytona, agents fired from the orchestrator machine. */
export function daytonaRunner(workers = (process.env.WORKERS || 'local') as 'local' | 'daytona'): Runner {
  let t: D.Target; const all: any[] = []; const byId = new Map<string, any>();
  return {
    kind: 'daytona', url: '', targetId: '',
    async boot(repo, o) {
      t = await D.bootTarget(repo, o); all.push(t.sandbox);
      Object.assign(this, { url: t.url, token: t.token, targetId: t.sandbox.id, stack: t.stack, tree: t.tree, commit: t.commit, egress: t.egress });
    },
    async workers(n, role) {
      if (workers === 'local') return Array.from({ length: n }, (_, i) => ({ id: `orchestrator-${role}-${i}` }));
      const sbs = await D.createAttackers(n);
      sbs.forEach((s) => { all.push(s); byId.set(s.id, s); });
      return sbs.map((s) => ({ id: s.id }));
    },
    run: (hs, script, env) => (workers === 'local' ? runLocal(hs.length, script, env) : D.runEverywhere(hs.map((h) => byId.get(h.id)), script, env)),
    readFile: (rel) => D.readFile(t, rel),
    writeFile: (rel, c) => D.writeFile(t, rel, c),
    applyDiff: (d) => D.applyPatch(t, d),
    exec: (cmd) => D.exec(t, cmd),
    restart: () => D.restart(t),
    teardown: () => D.teardown(process.env.TARGET_ID ? all.filter((s) => s !== t.sandbox) : all), // keep pre-warmed target
  };
}

/**
 * Local runner: the app runs from a folder on this machine (default: this checkout, which
 * boots target-app). Only for code you own: remote repos are refused before this point.
 */
export function localRunner(): Runner {
  let root = '';
  let stack: Stack;
  let proc: ChildProcess | undefined;
  const originals = new Map<string, string>();   // files we changed → content to restore
  const logFile = join(tmpdir(), 'doom-local-app.log');
  const appDir = () => (stack.dir ? join(root, stack.dir) : root);
  const sh = (cmd: string, env: Record<string, string> = {}) => {
    const r = spawnSync('sh', ['-c', cmd], { cwd: appDir(), env: { ...process.env, ...env }, encoding: 'utf8', maxBuffer: 64 << 20 });
    if (r.status !== 0) throw new Error(`\`${cmd}\` failed (${r.status}): ${(r.stdout + r.stderr).slice(-600)}`);
    return r.stdout;
  };
  const url = () => `http://localhost:${stack.port}`;
  const start = async () => {
    const fd = openSync(logFile, 'w');
    proc = spawn('sh', ['-c', `exec ${stack.start}`], { cwd: appDir(), env: { ...process.env, ...stack.env }, stdio: ['ignore', fd, fd], detached: true });
    closeSync(fd);
    const end = Date.now() + Number(process.env.BOOT_TIMEOUT_MS || 60_000);
    while (Date.now() < end) {
      if (proc.exitCode !== null) break;
      try { if ((await fetch(url() + stack.health, { signal: AbortSignal.timeout(2000) })).status < 500) return; } catch {}
      await new Promise((r) => setTimeout(r, 200));
    }
    const tail = readFileSync(logFile, 'utf8').split('\n').slice(-30).join('\n');
    throw new BootError(`The app did not answer on :${stack.port}${stack.health}. Last log lines:\n${tail}`);
  };
  const stop = () => new Promise<void>((res) => {
    if (!proc || proc.exitCode !== null || !proc.pid) return res();
    proc.once('exit', () => res());
    try { process.kill(-proc.pid, 'SIGKILL'); } catch { proc.kill('SIGKILL'); } // whole group: npm and its children
  });
  const remember = (rel: string) => { const p = join(root, rel); if (!originals.has(rel) && existsSync(p)) originals.set(rel, readFileSync(p, 'utf8')); };
  return {
    kind: 'local', url: '', targetId: 'local-target',
    async boot(repo, o) {
      root = repo;
      const [tree] = await runLocal<Tree>(1, TREE, () => ({ ROOT: root }));
      if ('error' in tree) throw new Error(`could not read ${root}: ${tree.error}`);
      stack = detectStack(tree, { subdir: o?.subdir, port: Number(process.env.TARGET_PORT || 3999) });
      // Local default port 3999 unless the app hard-codes one; PORT is passed through stack.env.
      o?.log?.(`stack: ${stack.framework} (${stack.pm}) in ${stack.dir || '.'} · start \`${stack.start}\` on :${stack.port}`);
      if (!existsSync(join(appDir(), 'node_modules'))) {
        o?.log?.(`install: ${stack.install}`); sh(stack.install, stack.config.env ?? {});
        for (const c of stack.setup) { o?.log?.(`setup: ${c}`); sh(c, stack.env); }
      }
      if (stack.build) { o?.log?.(`build: ${stack.build}`); sh(stack.build, stack.env); }
      const commit = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).stdout?.trim() || undefined;
      Object.assign(this, { url: url(), stack, tree, commit, egress: 'open' });
      await start();
    },
    async workers(k, role) { return Array.from({ length: k }, (_, i) => ({ id: `local-${role}-${i + 1}` })); },
    run: (hs, script, env) => runLocal(hs.length, script, env),
    async readFile(rel) { return readFileSync(join(root, rel), 'utf8'); },
    async writeFile(rel, c) { remember(rel); writeFileSync(join(root, rel), c); },
    async applyDiff(diff) {
      const files = [...diff.matchAll(/^\+\+\+ b\/(.+)$/gm)].map((m) => m[1]);
      files.forEach(remember);
      const patch = join(tmpdir(), 'doom-fix.patch');
      writeFileSync(patch, diff);
      const r = spawnSync('git', ['apply', '--whitespace=nowarn', patch], { cwd: root, encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`git apply failed: ${r.stderr.slice(0, 300)}`);
      await this.restart();
    },
    async exec(cmd) { return sh(cmd, stack.env); },
    async restart() { await stop(); await start(); },
    async teardown() { // local mode: undo every patch in the folder
      await stop();
      for (const [rel, c] of originals) writeFileSync(join(root, rel), c);
    },
  };
}
