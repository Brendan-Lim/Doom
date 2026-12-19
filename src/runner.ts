// Runner = where agents execute. 'daytona' (real sandboxes) or 'local' (child processes,
// for testing without a key). Same interface so the orchestrator doesn't care.
import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import * as D from './sponsors/daytona.js';

export interface Handle { id: string }
export interface Runner {
  kind: 'daytona' | 'local';
  url: string; token?: string; targetId: string;
  boot(repo: string): Promise<void>;
  workers(n: number, role: 'scout' | 'attacker'): Promise<Handle[]>;
  run<T>(hs: Handle[], script: string, env: (i: number) => Record<string, string>): Promise<(T | { error: string })[]>;
  readFile(rel: string): Promise<string>;
  writeFile(rel: string, content: string): Promise<void>;
  applyDiff(diff: string): Promise<void>;
  restart(): Promise<void>;
  teardown(): Promise<void>;
}

/** Run a script as N local node processes (orchestrator-side workers). */
export function runLocal<T>(n: number, script: string, env: (i: number) => Record<string, string>): Promise<(T | { error: string })[]> {
  return Promise.all(Array.from({ length: n }, (_, i) => new Promise<any>((res) => {
    const p = spawn('node', ['--input-type=module', '-e', script], { env: { ...process.env, ...env(i) } });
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
    async boot(repo) { t = await D.bootTarget(repo); all.push(t.sandbox); this.url = t.url; this.token = t.token; this.targetId = t.sandbox.id; },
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
    restart: () => D.restart(t),
    teardown: () => D.teardown(process.env.TARGET_ID ? all.filter((s) => s !== t.sandbox) : all), // keep pre-warmed target
  };
}

/** Local runner: target-app from this checkout, agents as child node processes. */
export function localRunner(port = 3999): Runner {
  const root = new URL('../', import.meta.url).pathname;
  const dir = `${root}target-app`;
  let proc: ChildProcess | undefined;
  const start = async () => {
    proc = spawn('node', ['--disable-warning=ExperimentalWarning', 'server.js'], { cwd: dir, env: { ...process.env, PORT: String(port) }, stdio: 'ignore' });
    for (let i = 0; i < 50; i++) { try { if ((await fetch(`http://localhost:${port}/health`)).ok) return; } catch {} await new Promise((r) => setTimeout(r, 200)); }
    throw new Error('local target did not start');
  };
  const stop = () => new Promise<void>((res) => {
    if (!proc || proc.exitCode !== null) return res();
    proc.once('exit', () => res()); proc.kill('SIGKILL');
  });
  const original = readFileSync(`${dir}/src/handlers.js`, 'utf8');
  let n = 0;
  return {
    kind: 'local', url: `http://localhost:${port}`, targetId: 'local-target',
    async boot() { await start(); },
    async workers(k, role) { return Array.from({ length: k }, () => ({ id: `local-${role}-${++n}` })); },
    run: (hs, script, env) => runLocal(hs.length, script, env),
    async readFile(rel) { return readFileSync(`${root}${rel}`, 'utf8'); },
    async writeFile(rel, c) { writeFileSync(`${root}${rel}`, c); },
    async applyDiff(diff) {
      writeFileSync('/tmp/br-fix.patch', diff);
      await new Promise<void>((res, rej) => spawn('git', ['apply', '--whitespace=nowarn', '/tmp/br-fix.patch'], { cwd: root, stdio: 'inherit' }).on('close', (c) => (c === 0 ? res() : rej(new Error(`git apply exit ${c}`)))));
      await this.restart();
    },
    async restart() { await stop(); await start(); },
    async teardown() { await stop(); writeFileSync(`${dir}/src/handlers.js`, original); }, // local mode: undo patch in the checkout
  };
}
