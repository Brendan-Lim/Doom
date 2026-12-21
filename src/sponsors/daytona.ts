// Daytona: one sandbox per agent. Target (clone → detect stack → install → start → preview URL),
// scout, and N attackers that fire in sync. Uses the v0 namespace of @daytona/sdk@2.
// The pasted repo is untrusted code: it only ever runs inside this sandbox, with no secrets
// mounted, and outbound traffic is blocked once dependencies are installed.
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

const SNAPSHOT = process.env.DAYTONA_SNAPSHOT || undefined; // pre-baked image for fast boot
const APP_DIR = 'app';
const LOG = '/tmp/app.log';
const PID = '/tmp/doom-app.pid';

export interface Target {
  sandbox: Sandbox; url: string; token?: string;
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
  return client().create({ snapshot: SNAPSHOT, labels: { app: 'doom', ...labels }, autoStopInterval: 30, ...extra } as any, { timeout: 120 });
}

const appDir = (s: Stack) => (s.dir ? `${APP_DIR}/${s.dir}` : APP_DIR);

/** Snapshot the source tree inside the sandbox (one upload, one exec, one download). */
export async function readTree(sb: Sandbox): Promise<Tree> {
  await sb.fs.uploadFile(Buffer.from(TREE), '/tmp/doom-tree.mjs');
  await sh(sb, `node /tmp/doom-tree.mjs`, undefined, 60, { ROOT: APP_DIR, OUT: '/tmp/doom-tree.json' });
  return JSON.parse((await sb.fs.downloadFile('/tmp/doom-tree.json')).toString());
}

/** Clone the repo into a fresh sandbox, detect how to boot it, install, start, return a preview URL. */
export async function bootTarget(repo: string, o: BootOptions = {}): Promise<Target> {
  const log = o.log ?? ((m: string) => console.log(`[daytona] ${m}`));
  // Pre-warmed target for the stage: TARGET_ID=<sandbox id> reuses it (fresh code via git pull + restart).
  if (process.env.TARGET_ID) {
    const sb = await client().get(process.env.TARGET_ID);
    if (sb.state !== 'started') await sb.start(60);
    await setEgress(sb, false).catch(() => {});
    await sh(sb, 'git checkout -- . && git pull -q || true', APP_DIR);
    const tree = await readTree(sb);
    const t = await finish(sb, tree, detectStack(tree, { subdir: o.subdir }), log);
    await restart(t);
    return t;
  }
  const sb = await create({ role: 'target' }, { public: true });
  try {
    const sha = o.ref && /^[0-9a-f]{7,40}$/i.test(o.ref) ? o.ref : undefined;
    const branch = sha ? undefined : o.ref;
    log(`cloning ${repo}${o.ref ? ` @ ${o.ref}` : ''}`);
    try { await sb.git.clone(repo, APP_DIR, branch, sha, undefined, undefined, undefined, sha ? undefined : 1); }
    catch (e: any) { throw new BootError(`Could not clone ${repo}${o.ref ? ` at ${o.ref}` : ''}. Is it a public git repo? (${String(e.message ?? e).slice(0, 200)})`); }
    const tree = await readTree(sb);
    const stack = detectStack(tree, { subdir: o.subdir });
    log(`stack: ${stack.framework} (${stack.pm}) in ${stack.dir || '.'} · start \`${stack.start}\` on :${stack.port}${stack.notes.length ? ` · ${stack.notes.join('; ')}` : ''}`);
    const dir = appDir(stack);
    for (const [what, cmd, secs] of [['install', stack.install, 600], ...stack.setup.map((c) => ['setup', c, 300]), ...(stack.build ? [['build', stack.build, 600]] : [])] as [string, string, number][]) {
      log(`${what}: ${cmd}`);
      // install gets no NODE_ENV=production, or npm skips the devDependencies the build needs
      try { await sh(sb, cmd, dir, secs, what === 'install' ? { ...(stack.config.env ?? {}) } : stack.env); }
      catch (e: any) { throw new BootError(`${what} failed: \`${cmd}\`\n${String(e.message).slice(-600)}`); }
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
  const link = await sb.getPreviewLink(stack.port);
  const t: Target = { sandbox: sb, url: link.url.replace(/\/$/, ''), token: (link as any).token, home, stack, tree, commit, egress: 'open' };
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

async function stopApp(t: Target) {
  await sh(t.sandbox, `p=$(cat ${PID} 2>/dev/null); [ -n "$p" ] && { kill -TERM -- -$p 2>/dev/null || kill -TERM $p; sleep 1; kill -KILL -- -$p 2>/dev/null; pkill -KILL -P $p 2>/dev/null; } ; rm -f ${PID}; true`);
}

export function authHeaders(t: { token?: string }): Record<string, string> {
  return t.token ? { 'X-Daytona-Preview-Token': t.token } : {};
}

/** Up = any HTTP answer below 500 on the health path (most apps have no /health). */
export async function waitReady(t: Target, timeoutMs = Number(process.env.BOOT_TIMEOUT_MS || 90_000)) {
  const end = Date.now() + timeoutMs;
  let inside = false;
  while (Date.now() < end) {
    try { const r = await fetch(`${t.url}${t.stack.health}`, { headers: authHeaders(t), signal: AbortSignal.timeout(5000) }); if (r.status < 500) return; } catch {}
    // Is the app answering inside the sandbox? If yes and the preview still fails, the egress block is the cause.
    if (!inside && t.egress === 'blocked' && Date.now() > end - timeoutMs / 2) {
      const probe = `fetch('http://127.0.0.1:${t.stack.port}${t.stack.health}').then(r=>process.exit(r.status<500?0:1),()=>process.exit(1))`;
      inside = (await t.sandbox.process.executeCommand(`node -e "${probe}"`, undefined, undefined, 10)).exitCode === 0;
      if (inside) { await setEgress(t.sandbox, false); t.egress = 'open'; console.warn('[daytona] preview unreachable while egress was blocked: restored network'); }
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  const tail = await sh(t.sandbox, `tail -n 40 ${LOG}`).catch(() => '');
  throw new BootError(`The app did not answer on :${t.stack.port}${t.stack.health} within ${timeoutMs / 1000}s. Last log lines:\n${tail}`);
}

/** Apply a unified diff (paths relative to the repo root) inside the target, then restart. */
export async function applyPatch(t: Target, diff: string) {
  await t.sandbox.fs.uploadFile(Buffer.from(diff), '/tmp/fix.patch');
  await sh(t.sandbox, 'git apply --whitespace=nowarn /tmp/fix.patch', APP_DIR);
  await restart(t);
}
export async function writeFile(t: Target, relPath: string, content: string) {
  await t.sandbox.fs.uploadFile(Buffer.from(content), `${APP_DIR}/${relPath}`);
}
export async function readFile(t: Target, relPath: string) {
  return (await t.sandbox.fs.downloadFile(`${APP_DIR}/${relPath}`)).toString();
}
/** Run a shell command in the app folder (used for reading the app's own database). */
export async function exec(t: Target, cmd: string, timeoutSec = 60) {
  return sh(t.sandbox, cmd, appDir(t.stack), timeoutSec, t.stack.env);
}
export async function restart(t: Target) {
  await stopApp(t);
  await startApp(t);
  await waitReady(t);
}

/** Create N attacker sandboxes in parallel. Fails soft: returns the ones that came up. */
export async function createAttackers(n: number, onEach?: (sb: Sandbox) => void): Promise<Sandbox[]> {
  const rs = await Promise.allSettled(Array.from({ length: n }, async (_, i) => {
    const sb = await create({ role: 'attacker', idx: String(i) });
    onEach?.(sb);
    return sb;
  }));
  const ok = rs.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
  const bad = rs.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
  if (bad.length) console.warn(`[daytona] ${bad.length}/${n} attackers failed: ${bad[0].reason?.message ?? bad[0].reason}`);
  return ok;
}

/** Upload a script to each sandbox and run it with env; returns parsed JSON stdout per sandbox. */
export async function runEverywhere<T>(sbs: Sandbox[], script: string, env: (i: number) => Record<string, string>, timeoutSec = 60): Promise<(T | { error: string })[]> {
  return Promise.all(sbs.map(async (sb, i) => {
    try {
      await sb.fs.uploadFile(Buffer.from(script), '/tmp/agent.mjs');
      const out = await sh(sb, 'node /tmp/agent.mjs', undefined, timeoutSec, env(i));
      return JSON.parse(out.trim().split('\n').pop() || '{}') as T;
    } catch (err: any) { return { error: String(err?.message ?? err) }; }
  }));
}

export async function teardown(sbs: (Sandbox | undefined)[]) {
  await Promise.allSettled(sbs.filter(Boolean).map((s) => s!.delete()));
}

const cliRepo = () => process.argv.find((a) => a.startsWith('http')) || 'https://github.com/Brendan-Lim/Doom';

// `npm run prewarm -- <repo>`: boot a target and leave it running; prints TARGET_ID for the stage run.
if (process.argv.includes('--prewarm')) {
  const t = await bootTarget(cliRepo());
  await t.sandbox.setAutostopInterval(0);
  console.log(`TARGET_ID=${t.sandbox.id}\nurl ${t.url}`);
}

// `npm run hello -- <repo>`: smoke test. Boot target, reach it from a second sandbox, tear down.
if (process.argv.includes('--hello')) {
  console.time('boot');
  const t = await bootTarget(cliRepo());
  console.timeEnd('boot');
  console.log('target', t.url, 'token?', Boolean(t.token), 'egress', t.egress, 'commit', t.commit.slice(0, 7));
  const [a] = await createAttackers(1);
  const probe = `const r=await fetch(process.env.URL+process.env.HEALTH,{headers:process.env.TOKEN?{'X-Daytona-Preview-Token':process.env.TOKEN}:{}});console.log(JSON.stringify({status:r.status,body:(await r.text()).slice(0,200)}))`;
  console.log('from attacker:', await runEverywhere([a], probe, () => ({ URL: t.url, TOKEN: t.token ?? '', HEALTH: t.stack.health })));
  await teardown([t.sandbox, a]);
}
