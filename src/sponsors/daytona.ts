// Daytona: one private sandbox per run. Clone → detect stack → install → start. The crowd runs in
// the same sandbox, next to the app. Uses the v0 namespace of @daytona/sdk@2.
// The pasted repo is untrusted code: it only ever runs inside this sandbox, with no secrets
// mounted, and outbound traffic is blocked once dependencies are installed.
import { readFileSync, readdirSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Daytona } from '@daytona/sdk';
import { TREE } from '../agents/tree.js';
import { detectStack, BootError, type Stack, type Tree } from '../discover/stack.js';

type V0 = ReturnType<typeof client>;
type Sandbox = Awaited<ReturnType<V0['create']>>;

let _d: Daytona | undefined;
export function client() {
  _d ??= new Daytona(); // reads DAYTONA_API_KEY (and .env.local) itself
  return _d.v0;
}

// Room to install and build a real app. The default 1 GB sandbox runs out on many repos.
const IMAGE = process.env.DOOM_IMAGE || 'node:24-bookworm';
const SIZE = { cpu: Number(process.env.DOOM_CPU || 2), memory: Number(process.env.DOOM_MEMORY || 4), disk: Number(process.env.DOOM_DISK || 8) };
export const TOOLS = '/tmp/doom-tools';
const APP_DIR = 'app';
const LOG = '/tmp/app.log';
const PID = '/tmp/doom-app.pid';

/** The plain scripts Doom runs next to the app. */
const agents = fileURLToPath(new URL('../agents', import.meta.url));
export const toolFiles = readdirSync(agents).filter((f) => f.endsWith('.mjs')).map((f) => `${agents}/${f}`);

export interface Target {
  sandbox: Sandbox;
  home: string;               // absolute working folder; the repo is cloned to <home>/app
  stack: Stack; tree: Tree; commit: string;
  egress: 'blocked' | 'restricted' | 'open'; // restricted = the Daytona org's own network policy (Tier 1/2)
}
export interface BootOptions { ref?: string; subdir?: string; log?: (msg: string) => void }

export async function sh(sb: Sandbox, cmd: string, cwd?: string, timeoutSec = 180, env?: Record<string, string>) {
  const r = await sb.process.executeCommand(cmd, cwd, env, timeoutSec);
  if (r.exitCode !== 0) throw new Error(`\`${cmd}\` failed (${r.exitCode}): ${r.result?.slice(-800)}`);
  return r.result ?? '';
}

async function create(labels: Record<string, string>, extra: Record<string, unknown> = {}) {
  return client().create({ image: IMAGE, resources: SIZE, labels: { app: 'doom', ...labels }, autoStopInterval: 30, ...extra } as any, { timeout: 300 });
}

export const appDir = (s: Stack) => (s.dir ? `${APP_DIR}/${s.dir}` : APP_DIR);

/** Snapshot the source tree inside the sandbox (one upload, one exec, one download). */
export async function readTree(sb: Sandbox): Promise<Tree> {
  await sb.fs.uploadFile(Buffer.from(TREE), '/tmp/doom-tree.mjs');
  await sh(sb, `node /tmp/doom-tree.mjs`, undefined, 60, { ROOT: APP_DIR, OUT: '/tmp/doom-tree.json' });
  return JSON.parse((await sb.fs.downloadFile('/tmp/doom-tree.json')).toString());
}

/** Clone the repo into a fresh sandbox, detect how to boot it, install and start it. */
export async function bootTarget(repo: string, o: BootOptions = {}): Promise<Target> {
  const log = o.log ?? ((m: string) => console.log(`[daytona] ${m}`));
  const sb = await create({ role: 'target' });   // private: nothing outside the sandbox can open it
  try {
    const sha = o.ref && /^[0-9a-f]{7,40}$/i.test(o.ref) ? o.ref : undefined;
    const branch = sha ? undefined : o.ref;
    log(`cloning ${repo}${o.ref ? ` @ ${o.ref}` : ''}`);
    try { await sb.git.clone(repo, APP_DIR, branch, sha, undefined, undefined, undefined, sha ? undefined : 1); }
    catch (e: any) { throw new BootError(`Could not clone ${repo}${o.ref ? ` at ${o.ref}` : ''}. Is it a public git repo? (${String(e.message ?? e).slice(0, 200)})`); }
    const tree = await readTree(sb);
    const stack = detectStack(tree, { subdir: o.subdir });
    log(`stack: ${stack.framework} (${stack.pm}) in ${stack.dir || '.'} · start \`${stack.start}\` on :${stack.port}${stack.notes.length ? ` · ${stack.notes.join('; ')}` : ''}`);
    const dir = appDir(stack), home = (await sh(sb, 'pwd')).trim();
    stack.env = Object.fromEntries(Object.entries({ ...stack.env, DOOM_TOOLS: TOOLS }).map(([k, v]) => [k, v.replace('{{app}}', `${home}/${dir}`)]));
    await sh(sb, `mkdir -p ${TOOLS}`);
    for (const f of toolFiles) await sb.fs.uploadFile(readFileSync(f), `${TOOLS}/${basename(f)}`);
    for (const [what, cmd, secs] of [['install', stack.install, 600], ...stack.setup.map((c) => ['setup', c, 300]), ...(stack.build ? [['build', stack.build, 600]] : [])] as [string, string, number][]) {
      log(`${what}: ${cmd}`);
      // install gets no NODE_ENV=production, or npm skips the devDependencies the build needs
      try { await sh(sb, cmd, dir, secs, what === 'install' ? { ...(stack.config.env ?? {}) } : stack.env); }
      catch (e: any) { throw new BootError(`${what} failed: \`${cmd}\`\n${String(e.message).replace(/^`.*?` /s, '')}`); }
    }
    const t = await finish(sb, tree, stack, log);
    await startApp(t);
    await waitReady(t);
    return t;
  } catch (e) {
    if (process.env.KEEP !== '1') await sb.delete().catch(() => {});
    throw e;
  }
}

async function finish(sb: Sandbox, tree: Tree, stack: Stack, log: (m: string) => void): Promise<Target> {
  const commit = (await sh(sb, 'git rev-parse HEAD', APP_DIR).catch(() => '')).trim();
  const home = (await sh(sb, 'pwd')).trim();
  const t: Target = { sandbox: sb, home, stack, tree, commit, egress: 'open' };
  if (process.env.DOOM_EGRESS !== 'open') {
    try { await setEgress(sb, true); t.egress = 'blocked'; log('outbound network blocked: the app can reach nothing but its own sandbox'); }
    catch (e: any) {
      if (/restricted and cannot be overridden/i.test(String(e.message))) { t.egress = 'restricted'; log('outbound network already restricted by the Daytona org policy'); }
      else log(`could not block outbound network (${String(e.message).slice(0, 120)}); continuing with egress open`);
    }
  }
  return t;
}

async function setEgress(sb: Sandbox, block: boolean) {
  await (sb as any).updateNetworkSettings({ networkBlockAll: block });
}

/**
 * Start the app as its own process group (setsid), so restart can stop npm and every child it spawned.
 * The command runs from a script file, so quotes in the user's start command need no escaping.
 */
async function startApp(t: Target) {
  const exports = Object.entries(t.stack.env).map(([k, v]) => `export ${k}=${JSON.stringify(v)}`).join('\n');
  const script = `#!/bin/sh\ncd "${t.home}/${appDir(t.stack)}" || exit 1\n${exports}\necho $$ > ${PID}\nexec ${t.stack.start}\n`;
  await t.sandbox.fs.uploadFile(Buffer.from(script), '/tmp/doom-start.sh');
  const sid = 'app';
  try { await t.sandbox.process.deleteSession(sid); } catch {}
  await t.sandbox.process.createSession(sid);
  const hasSetsid = (await t.sandbox.process.executeCommand('command -v setsid')).exitCode === 0;
  await t.sandbox.process.executeSessionCommand(sid, { command: `cd "${t.home}" && ${hasSetsid ? 'setsid ' : ''}sh /tmp/doom-start.sh > ${LOG} 2>&1`, runAsync: true });
}

export async function stopApp(t: Target) {
  // Ask politely, give it up to a second to flush, then make sure.
  await sh(t.sandbox, `p=$(cat ${PID} 2>/dev/null); if [ -n "$p" ]; then kill -TERM -- -$p 2>/dev/null || kill -TERM $p 2>/dev/null; n=0; while [ $n -lt 20 ] && kill -0 -- -$p 2>/dev/null; do sleep 0.05; n=$((n+1)); done; kill -KILL -- -$p 2>/dev/null; pkill -KILL -P $p 2>/dev/null; fi; rm -f ${PID}; true`);
}

/** Up = any HTTP answer below 500 on the health path, asked from inside the sandbox. */
export async function waitReady(t: Target, timeoutMs = Number(process.env.BOOT_TIMEOUT_MS || 90_000)) {
  const probe = `
const end = Date.now() + ${timeoutMs};
const alive = () => { try { process.kill(Number(require('fs').readFileSync('${PID}', 'utf8')), 0); return true; } catch { return false; } };
(async () => {
  for (let n = 0; Date.now() < end; n++) {
    try { const r = await fetch('http://localhost:${t.stack.port}' + ${JSON.stringify(t.stack.health)}, { signal: AbortSignal.timeout(5000), redirect: 'manual' }); if (r.status < 500) process.exit(0); } catch {}
    if (n > 20 && !alive()) process.exit(3);
    await new Promise((r) => setTimeout(r, 250));
  }
  process.exit(4);
})();`;
  await t.sandbox.fs.uploadFile(Buffer.from(probe), '/tmp/doom-ready.cjs');
  const r = await t.sandbox.process.executeCommand('node /tmp/doom-ready.cjs', undefined, undefined, Math.ceil(timeoutMs / 1000) + 15);
  if (r.exitCode === 0) return;
  const tail = await sh(t.sandbox, `tail -n 40 ${LOG}`).catch(() => '');
  throw new BootError(`${r.exitCode === 3 ? 'The app stopped right after it started' : `The app did not answer on :${t.stack.port}${t.stack.health} within ${timeoutMs / 1000} s`}. Last log lines:\n${tail}`);
}

export async function upload(t: Target, abs: string, content: string) {
  await t.sandbox.fs.uploadFile(Buffer.from(content), abs);
}
export async function downloadRaw(t: Target, abs: string): Promise<Buffer> { return t.sandbox.fs.downloadFile(abs); }
export async function download(t: Target, abs: string) { return (await downloadRaw(t, abs)).toString(); }
export async function writeFile(t: Target, relPath: string, content: string) {
  await t.sandbox.fs.uploadFile(Buffer.from(content), `${APP_DIR}/${relPath}`);
}
/** Run a shell command in the app folder. */
export async function exec(t: Target, cmd: string, timeoutSec = 60) {
  return sh(t.sandbox, cmd, appDir(t.stack), timeoutSec, t.stack.env);
}
export async function restart(t: Target) {
  await stopApp(t);
  await startApp(t);
  await waitReady(t);
}

export async function teardown(sbs: (Sandbox | undefined)[]) {
  await Promise.allSettled(sbs.filter(Boolean).map((s) => s!.delete()));
}

const cliRepo = () => process.argv.find((a) => a.startsWith('http')) || 'https://github.com/Brendan-Lim/Doom';

// `npm run hello -- <repo>`: smoke test. Boot the target, reach it, tear it down.
if (process.argv.includes('--hello')) {
  console.time('boot');
  const t = await bootTarget(cliRepo());
  console.timeEnd('boot');
  console.log('target', t.sandbox.id, 'egress', t.egress, 'commit', t.commit.slice(0, 7));
  await teardown([t.sandbox]);
}
