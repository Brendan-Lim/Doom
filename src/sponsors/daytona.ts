// Daytona: one sandbox per agent. Target (clone → npm start → preview URL),
// scout, and N attackers that fire in sync. Uses the v0 namespace of @daytona/sdk@2.
import { Daytona } from '@daytona/sdk';

type V0 = ReturnType<typeof client>;
type Sandbox = Awaited<ReturnType<V0['create']>>;

let _d: Daytona | undefined;
export function client() {
  _d ??= new Daytona(); // reads DAYTONA_API_KEY (and .env.local) itself
  return _d.v0;
}

const SNAPSHOT = process.env.DAYTONA_SNAPSHOT || undefined; // pre-baked image for fast boot
const APP_DIR = 'app';
const PORT = Number(process.env.TARGET_PORT || 3000);

export interface Target { sandbox: Sandbox; url: string; token?: string; subdir: string }

async function sh(sb: Sandbox, cmd: string, cwd?: string, timeoutSec = 180) {
  const r = await sb.process.executeCommand(cmd, cwd, undefined, timeoutSec);
  if (r.exitCode !== 0) throw new Error(`\`${cmd}\` failed (${r.exitCode}): ${r.result?.slice(-500)}`);
  return r.result ?? '';
}

async function create(labels: Record<string, string>, extra: Record<string, unknown> = {}) {
  return client().create({ snapshot: SNAPSHOT, labels: { app: 'breach-replay', ...labels }, autoStopInterval: 30, ...extra } as any, { timeout: 120 });
}

/** Clone the repo into a fresh sandbox, install, start in the background, return a public preview URL. */
export async function bootTarget(repo: string, subdir = process.env.TARGET_SUBDIR ?? 'target-app'): Promise<Target> {
  // Pre-warmed target for the stage: TARGET_ID=<sandbox id> reuses it (fresh code via git checkout + restart).
  if (process.env.TARGET_ID) {
    const sb = await client().get(process.env.TARGET_ID);
    if (sb.state !== 'started') await sb.start(60);
    const dir = subdir ? `${APP_DIR}/${subdir}` : APP_DIR;
    await sh(sb, 'git checkout -- . && git pull -q || true', APP_DIR);
    const link = await sb.getPreviewLink(PORT);
    const t: Target = { sandbox: sb, url: link.url.replace(/\/$/, ''), token: (link as any).token, subdir: dir };
    await restart(t);
    return t;
  }
  const sb = await create({ role: 'target' }, { public: true });
  await sb.git.clone(repo, APP_DIR, undefined, undefined, undefined, undefined, undefined, 1);
  const dir = subdir ? `${APP_DIR}/${subdir}` : APP_DIR;
  await sh(sb, 'node -v');
  await sh(sb, 'npm install --no-audit --no-fund', dir, 300);
  await startApp(sb, dir);
  const link = await sb.getPreviewLink(PORT);
  const t: Target = { sandbox: sb, url: link.url.replace(/\/$/, ''), token: (link as any).token, subdir: dir };
  await waitHealthy(t);
  return t;
}

async function startApp(sb: Sandbox, dir: string) {
  const sid = 'app';
  try { await sb.process.deleteSession(sid); } catch {}
  await sb.process.createSession(sid);
  await sb.process.executeSessionCommand(sid, { command: `cd ${dir} && PORT=${PORT} npm start > /tmp/app.log 2>&1`, runAsync: true });
}

export function authHeaders(t: { token?: string }): Record<string, string> {
  return t.token ? { 'X-Daytona-Preview-Token': t.token } : {};
}

export async function waitHealthy(t: Target, timeoutMs = 60_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try { const r = await fetch(`${t.url}/health`, { headers: authHeaders(t) }); if (r.ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 1000));
  }
  const log = await sh(t.sandbox, 'tail -n 40 /tmp/app.log').catch(() => '');
  throw new Error(`target app did not become healthy in ${timeoutMs / 1000}s. Log:\n${log}`);
}

/** Apply a unified diff inside the target, restart the app, wait until healthy. */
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
export async function restart(t: Target) {
  await sh(t.sandbox, `pkill -f "node .*server.js" || true`);
  await startApp(t.sandbox, t.subdir);
  await waitHealthy(t);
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
      const e = env(i);
      const envStr = Object.entries(e).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(' ');
      const out = await sh(sb, `${envStr} node /tmp/agent.mjs`, undefined, timeoutSec);
      return JSON.parse(out.trim().split('\n').pop() || '{}') as T;
    } catch (err: any) { return { error: String(err?.message ?? err) }; }
  }));
}

export async function teardown(sbs: (Sandbox | undefined)[]) {
  await Promise.allSettled(sbs.filter(Boolean).map((s) => s!.delete()));
}

// `npm run prewarm -- <repo>`: boot a target and leave it running; prints TARGET_ID for the stage run.
if (process.argv.includes('--prewarm')) {
  const repo = process.argv.find((a) => a.startsWith('http')) || 'https://github.com/Brendan-Lim/Doom';
  const t = await bootTarget(repo);
  await t.sandbox.setAutostopInterval(0);
  console.log(`TARGET_ID=${t.sandbox.id}\nurl ${t.url}`);
}

// `npm run hello -- <repo>`: smoke test. Boot target, reach it from a second sandbox, tear down.
if (process.argv.includes('--hello')) {
  const repo = process.argv.find((a) => a.startsWith('http')) || 'https://github.com/Brendan-Lim/Doom';
  console.time('boot');
  const t = await bootTarget(repo);
  console.timeEnd('boot');
  console.log('target', t.url, 'token?', Boolean(t.token));
  const [a] = await createAttackers(1);
  const probe = `const r=await fetch(process.env.URL+'/health',{headers:process.env.TOKEN?{'X-Daytona-Preview-Token':process.env.TOKEN}:{}});console.log(JSON.stringify({status:r.status,body:await r.text()}))`;
  console.log('from attacker:', await runEverywhere([a], probe, () => ({ URL: t.url, TOKEN: t.token ?? '' })));
  await teardown([t.sandbox, a]);
}
