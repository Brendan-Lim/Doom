// Orchestrator: the only writer of the board. Boots the target, runs agents,
// asks the planner what to do next, applies patches, re-runs until green.
//   npm run demo -- <repo-url> [--authorized] [--ref <branch|sha>] [--subdir <dir>]
//                                        (Daytona target; WORKERS=local|daytona)
//   LOCAL=1 npm run run [-- <folder>]    (everything local, no keys needed; default boots target-app)
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { BoardStore, newBoard, type Attack, type AttackId, type QwenApi, type NosanaJudge, type PlannerTool } from './board.js';
import { renderReport, markdownSummary } from './report.js';
import { collectPatches, openPullRequest } from './pr.js';
import { daytonaRunner, localRunner, type Runner } from './runner.js';
import { RACE, SCOUT, ENUM } from './agents/scripts.js';
import { parseArgs, confirmScope } from './cli.js';
import { BootError } from './discover/stack.js';
import { discover, type Discovery } from './discover/index.js';

const fail = (e: any): never => { console.error(e.message ?? e); process.exit(2); };
const opts = (() => { try { return parseArgs(process.argv.slice(2)); } catch (e) { return fail(e); } })();
const scope = await confirmScope(opts).catch(fail);
const repo = opts.repo;
const ATTACKERS = Number(process.env.ATTACKERS || 9);
const PER = Number(process.env.PER_SANDBOX || 6);
const MAX_ROUNDS = Number(process.env.MAX_ROUNDS || 3);
const HANDLER = 'target-app/src/handlers.js';

// Sponsor adapters (Sheila). Missing → deterministic fallback, logged on the board.
async function load<T>(path: string, name: string): Promise<T | undefined> {
  try { return (await import(path))[name] as T; } catch (e: any) { console.warn(`[orchestrator] ${path} not available: ${e.message?.split('\n')[0]}`); return undefined; }
}
const qwen = (await load<QwenApi>('./sponsors/qwen.js', 'qwen')) ?? (await load<QwenApi>('./sponsors/qwen-lite.js', 'qwen'));
const nosana = await load<NosanaJudge>('./sponsors/nosana.js', 'nosana');

const store = new BoardStore(newBoard(repo));
const B = store.board;
store.set({ scope: { basis: scope.basis, at: scope.at } });

// GET /board for the dashboard.
const port = Number(process.env.BOARD_PORT || 4000);
createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-store');
  if (req.url?.startsWith('/board')) { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(B)); }
  else if (req.url?.startsWith('/report')) { res.setHeader('content-type', 'text/html'); res.end(renderReport(B)); }
  else if (req.url === '/' || req.url?.startsWith('/?')) { res.setHeader('content-type', 'text/html'); res.end(readFileSync(new URL('./board-view.html', import.meta.url))); }
  else { res.statusCode = 404; res.end('GET /board'); }
}).listen(port, () => console.log(`board view http://localhost:${port}/  ·  JSON http://localhost:${port}/board`));

const r: Runner = opts.local ? localRunner() : daytonaRunner();
const env = (extra: Record<string, string> = {}) => ({ URL: r.url, TOKEN: r.token ?? '', ...extra });
const truth = async () => { try { return await (await fetch(`${r.url}/api/_truth`, { headers: r.token ? { 'X-Daytona-Preview-Token': r.token } : {} })).json(); } catch { return null; } };
const reset = async () => { try { await fetch(`${r.url}/api/_reset`, { method: 'POST', headers: r.token ? { 'X-Daytona-Preview-Token': r.token } : {} }); } catch {} };

let voucher = 'XMAS50';
let disco: Discovery = discover(undefined, undefined);   // filled in scout()
const lastDiff: Partial<Record<AttackId, string>> = {};
// Route each attack patches: the handler file discovery found, else the fixture handler.
const handlerFile = (id: AttackId) => {
  const probe = id === 'enum-idor' ? 'enum' : id === 'lost-writes' ? 'lost-write' : 'race';
  return disco.target(probe)?.route.handler?.file ?? HANDLER;
};
// Mark a discovered route as tested by an attack, so the board can show which routes were hit.
const markTargeted = (route: { method: string; path: string }, id: AttackId) => {
  const info = B.app?.routes?.find((x) => x.method === route.method && x.path === route.path);
  if (info) { info.targetedBy = id; store.save(); }
};

async function scout() {
  store.set({ status: 'scouting' });
  const [h] = await r.workers(1, 'scout');
  store.setSandbox({ id: h.id, role: 'scout', state: 'firing' });
  const [out] = await r.run<{ srcs: string[]; bundles: Record<string, string> }>([h], SCOUT, () => env());
  store.setSandbox({ id: h.id, role: 'scout', state: 'done' });
  if ('error' in out) { store.log('scout', `failed: ${out.error}`); return; }
  const bundle = Object.values(out.bundles).join('\n');
  let found = qwen ? await qwen.scout(bundle, out.srcs).catch((e) => { store.log('scout', `qwen.scout failed, regex fallback: ${e.message}`); return null; }) : null;
  if (!found) {
    found = [];
    const promo = bundle.match(/promoCode:\s*'([^']+)'/)?.[1];
    if (promo) found.push({ agent: 'scout', kind: 'voucher_code', title: 'One-time promo code shipped in client bundle', severity: 'high', evidence: { source: out.srcs[0], value: promo } });
    if (bundle.includes('/api/users/${id}')) found.push({ agent: 'scout', kind: 'id_pattern', title: 'Sequential user IDs on /api/users/:id', severity: 'medium', evidence: { route: '/api/users/:id' } });
    if (bundle.includes('x-role')) found.push({ agent: 'scout', kind: 'client_trust_header', title: 'Admin role set by client header', severity: 'high', evidence: { header: 'x-role: admin' } });
  }
  // Models mask secrets ("XMAS**"); the attack needs the literal value from the bundle.
  const literal = bundle.match(/promoCode:\s*'([^']+)'/)?.[1];
  for (const f of found) if (f.kind === 'voucher_code' && literal) f.evidence = { ...f.evidence, value: literal };
  for (const f of found) {
    const full = store.addFinding({ ...f, sandboxId: h.id, consumes: [] });
    if (f.kind === 'voucher_code' && typeof f.evidence.value === 'string') voucher = f.evidence.value;
    store.log('scout', `${full.id}: ${full.title}`);
  }
  // Static route discovery from the source tree (any repo): ranked endpoints the attacks target.
  disco = discover(r.tree, r.stack);
  if (disco.routeInfos.length) {
    store.set({ app: { ...B.app!, routes: disco.routeInfos } });
    const top = disco.ranked.slice(0, 5).map((x) => `${x.route.method} ${x.route.path} [${x.probes.join(',')}]`).join(' · ');
    store.log('scout', `${disco.routeInfos.length} routes discovered; top: ${top}`);
    for (const rr of disco.ranked.slice(0, 6)) {
      const kind = rr.probes.includes('enum') ? 'broken_access' : rr.probes.includes('race') ? 'race_condition' : 'lost_write';
      store.addFinding({ agent: 'scout', kind, severity: rr.score >= 7 ? 'high' : 'medium',
        title: `${rr.route.method} ${rr.route.path}: ${rr.reasons[0] ?? rr.probes.join('/')}`,
        evidence: { route: `${rr.route.method} ${rr.route.path}`, handler: rr.route.handler ? `${rr.route.handler.file}:${rr.route.handler.line}` : undefined, probes: rr.probes, score: rr.score, reasons: rr.reasons },
        sandboxId: h.id, consumes: [] });
    }
  }
}

async function race(): Promise<Attack> {
  store.set({ status: 'attacking' });
  await reset();
  const codeFinding = B.findings.find((f) => f.kind === 'voucher_code');
  const a: Attack = { id: 'race-voucher', incident: 'starbucks-2015', round: B.round, verdict: 'running', expected: 1, observed: null, sent: ATTACKERS * PER, sandboxes: ATTACKERS, findingIds: [], patch: null };
  store.upsertAttack(a);
  const hs = await r.workers(ATTACKERS, 'attacker');
  hs.forEach((h) => store.setSandbox({ id: h.id, role: 'attacker', state: 'firing' }));
  const tgt = disco.target('race', { code: voucher });
  const apiPath = tgt?.plan.path ?? '/api/vouchers/redeem';
  if (tgt) markTargeted(tgt.route, a.id);
  // Known body shape for the voucher route; otherwise the body discovery synthesised from the handler.
  const bodyTemplate = tgt && !/voucher|redeem/i.test(apiPath) && tgt.plan.body
    ? JSON.stringify(tgt.plan.body)
    : JSON.stringify({ code: voucher, userId: '{{i}}' }).replace('"{{i}}"', '{{i}}');
  const startAt = Date.now() + Number(process.env.SYNC_MS || 3000);
  store.log('race', `${hs.length} attackers × ${PER} requests at ${apiPath}, firing at ${new Date(startAt).toISOString()}`);
  const outs = await r.run<{ statuses: number[] }>(hs, RACE, (i) => env({
    START_AT: String(startAt), N: String(PER), IDX: String(i), API_PATH: apiPath, BODY: bodyTemplate,
  }));
  hs.forEach((h) => store.setSandbox({ id: h.id, role: 'attacker', state: 'done' }));
  const errs = outs.filter((o) => 'error' in o) as { error: string }[];
  if (errs.length) store.log('race', `${errs.length} attackers errored: ${errs[0].error.slice(0, 160)}`);
  const succeeded = outs.flatMap((o) => ('statuses' in o ? o.statuses : [])).filter((s) => s === 200).length;
  const t = await truth();
  a.observed = t?.voucher?.redemptions ?? succeeded;
  a.verdict = a.observed === a.expected ? 'green' : 'red'; // 0 = over-fixed (legit redeem broken) is also a failure
  if (a.verdict === 'red') {
    const f = store.addFinding({ agent: 'race', kind: 'race_condition', title: `Voucher redeemed ${a.observed} times`, severity: 'critical',
      evidence: { sent: a.sent, succeeded, observed: a.observed, expected: 1 }, consumes: codeFinding ? [codeFinding.id] : [] });
    a.findingIds.push(f.id);
  }
  store.upsertAttack(a);
  store.log('race', `round ${B.round}: ${a.observed} redemptions (expected 1) → ${a.verdict.toUpperCase()}`);
  return a;
}

async function enumerate(): Promise<Attack> {
  const a: Attack = { id: 'enum-idor', incident: 'optus-2022', round: B.round, verdict: 'running', expected: 0, observed: null, findingIds: [], patch: null };
  store.upsertAttack(a);
  const [h] = await r.workers(1, 'attacker');
  const etgt = disco.target('enum');
  const route = etgt?.route.path ?? '/api/users/:id';
  if (etgt) markTargeted(etgt.route, a.id);
  const [out] = await r.run<{ hits: { id: number; body: string }[] }>([h], ENUM, () => env({ ROUTE: route, FROM: '1', TO: '40' }));
  const hits = 'hits' in out ? out.hits : [];
  let fields: string[] = [];
  if (hits.length && nosana) {
    const j = await nosana.judge(hits.slice(0, 3).map((x) => x.body).join('\n')).catch((e) => { store.log('judge', `nosana failed: ${e.message}`); return null; });
    if (j) { fields = j.fields; store.log('judge', `Nosana judge: leaks=${j.leaks} fields=${j.fields.join(',')}`); }
  } else if (hits.length) fields = Object.keys(JSON.parse(hits[0].body));
  a.observed = hits.length;
  a.verdict = hits.length > 0 ? 'red' : 'green';
  if (hits.length) a.findingIds.push(store.addFinding({ agent: 'enum', kind: 'pii_leak', title: `${hits.length} user records readable without login`, severity: 'critical',
    evidence: { records: hits.length, fields }, consumes: B.findings.filter((f) => f.kind === 'id_pattern').map((f) => f.id) }).id);
  store.upsertAttack(a);
  store.log('enum', `round ${B.round}: ${hits.length} records readable → ${a.verdict.toUpperCase()}`);
  return a;
}

async function patch(a: Attack) {
  store.set({ status: 'patching' });
  const file = handlerFile(a.id);
  const src = await r.readFile(file);
  for (let attempt = 1; attempt <= 3; attempt++) {
    if (qwen && attempt <= 2) {
      try {
        const { diff } = await qwen.patch(file, src, { attack: a, previousDiff: lastDiff[a.id] });
        lastDiff[a.id] = diff;
        a.patch = { file, diff, source: 'qwen', attempt, status: 'pending' }; store.upsertAttack(a);
        await r.applyDiff(diff);
        a.patch.status = 'applied'; store.upsertAttack(a); store.log('patch', `qwen patch #${attempt} applied`);
        return;
      } catch (e: any) {
        if (a.patch) { a.patch.status = 'failed'; store.upsertAttack(a); }
        store.log('patch', `qwen patch #${attempt} failed: ${String(e.message).slice(0, 160)}`);
        continue;
      }
    }
    // Last resort: the reference fix shipped with Doom's own fixture. Only applies to that file.
    if (file === HANDLER) {
      const ref = readFileSync(new URL('../target-app/fixed/handlers.js', import.meta.url), 'utf8');
      await r.writeFile(HANDLER, ref); await r.restart();
      a.patch = { file: HANDLER, diff: '(reference fix: target-app/fixed/handlers.js)', source: 'reference', attempt, status: 'applied' }; store.upsertAttack(a);
      store.log('patch', 'applied reference fix (fallback)');
    } else {
      a.patch = { file, diff: lastDiff[a.id] ?? '(no working patch)', source: 'qwen', attempt, status: 'failed' }; store.upsertAttack(a);
      store.log('patch', `no working patch for ${file}; left as a proven, unfixed finding`);
    }
    return;
  }
}

async function plan(): Promise<{ tool: PlannerTool; attackId?: AttackId; reason: string }> {
  const red = B.attacks.filter((x) => x.round === B.round && x.verdict === 'red');
  // Coverage rule: every attack runs at least once per round before patching/finishing.
  const ranNow = (id: AttackId) => B.attacks.some((x) => x.id === id && x.round === B.round);
  if (B.findings.length && ranNow('race-voucher') && !ranNow('enum-idor'))
    return { tool: 'launch_enum', reason: 'coverage rule: records check runs every round (target-app/src/handlers.js getUser)' };
  if (qwen) {
    try {
      const files = [...new Set(B.attacks.filter((x) => x.round === B.round).map((x) => handlerFile(x.id)).concat(handlerFile('race-voucher')))];
      const sources: Record<string, string> = {};
      for (const f of files) try { sources[f] = await r.readFile(f); } catch {}
      return await qwen.plan(B, sources);
    }
    catch (e: any) { store.log('planner', `qwen.plan failed, fallback: ${e.message?.slice(0, 120)}`); }
  }
  const ran = (id: AttackId) => B.attacks.some((x) => x.id === id && x.round === B.round);
  if (!B.findings.length) return { tool: 'launch_scout', reason: 'board empty: map the bundle first' };
  if (!ran('race-voucher')) return { tool: 'launch_race', reason: 'redeemVoucher reads `used` then awaits before writing (target-app/src/handlers.js:12-17)' };
  if (!ran('enum-idor')) return { tool: 'launch_enum', reason: 'getUser has no auth check (target-app/src/handlers.js:36)' };
  if (red.length) return { tool: 'propose_patch', attackId: red[0].id, reason: `${red[0].id} is red` };
  return { tool: 'done', reason: 'all attacks green' };
}

async function maybeOpenPr() {
  const reds = B.attacks.filter((x) => x.round === B.round && x.verdict === 'red');
  const patches = collectPatches(B);
  if (!patches.length) { store.log('orchestrator', 'open-pr: no applied fixes to open a PR for'); return; }
  if (reds.length) store.log('orchestrator', `open-pr: ${reds.length} attack(s) still red; opening a PR for the fixes that landed`);
  try {
    const res = openPullRequest(B, patches, { ref: opts.ref, draft: opts.draft, dryRun: false, log: (m) => store.log('orchestrator', m) });
    store.set({ pullRequest: { url: res.url, branch: res.branch, applied: res.applied, failed: res.failed } });
  } catch (e: any) { store.log('orchestrator', `open-pr failed: ${String(e.message).slice(0, 200)}`); }
}

try {
  store.log('orchestrator', `booting ${r.kind} target for ${repo}${opts.ref ? ` @ ${opts.ref}` : ''} (scope: ${scope.basis})`);
  await r.boot(repo, { ref: opts.ref, subdir: opts.subdir, log: (m) => store.log('orchestrator', m) });
  const s = r.stack!;
  store.set({ baseUrl: r.url, app: { dir: s.dir, framework: s.framework, pm: s.pm, start: s.start, port: s.port, commit: r.commit, ref: opts.ref, egress: r.egress ?? 'open', notes: s.notes } });
  store.setSandbox({ id: r.targetId, role: 'target', state: 'ready', previewUrl: r.url });
  store.log('orchestrator', `target up at ${r.url}${r.commit ? ` (commit ${r.commit.slice(0, 7)})` : ''}`);
  for (let step = 0; step < 20; step++) {
    const d = await plan();
    store.decide({ tool: d.tool, reason: d.reason });
    store.log('planner', `${d.tool}: ${d.reason}`);
    if (d.tool === 'done') break;
    if (d.tool === 'launch_scout') await scout();
    else if (d.tool === 'launch_race') await race();
    else if (d.tool === 'launch_enum') await enumerate();
    else if (d.tool === 'propose_patch') {
      const reds = B.attacks.filter((x) => x.round === B.round && x.verdict === 'red');
      const target = reds.find((x) => x.id === d.attackId) ?? reds[0];
      if (!target) continue;
      for (const x of reds) if (x !== target) x.patch = null;
      await patch(target);
      if (B.round >= MAX_ROUNDS) { store.log('orchestrator', 'max rounds reached'); break; }
      store.set({ round: B.round + 1 });
      store.log('orchestrator', `round ${B.round}: re-running attacks on patched target`);
    }
  }
  store.set({ status: 'done' });
  if (opts.openPr) await maybeOpenPr();
} catch (e: any) {
  const msg = String(e.message ?? e);
  store.set({ status: 'error', error: e instanceof BootError ? `Could not boot the app: ${msg}` : msg });
  store.log('orchestrator', `${e instanceof BootError ? "CAN'T BOOT" : 'ERROR'}: ${msg}`);
} finally {
  if (process.env.KEEP !== '1') await r.teardown();
  try { writeFileSync(`runs/${B.runId}/report.html`, renderReport(B)); } catch {}
  console.log(`done. board: runs/${B.runId}/board.json · report: runs/${B.runId}/report.html`);
  // CI: write a step summary, and fail the build if the final round is still red (unless turned off).
  const reds = B.attacks.filter((x) => x.round === B.round && x.verdict === 'red');
  if (process.env.DOOM_CI === '1') {
    if (process.env.GITHUB_STEP_SUMMARY) try { appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdownSummary(B)); } catch {}
    console.log(markdownSummary(B));
    const failOnRed = process.env.DOOM_FAIL_ON_RED !== '0';
    const bad = B.status === 'error' || (failOnRed && reds.length > 0);
    process.exit(bad ? 1 : 0);
  }
  console.log(`served on :${port} — board http://localhost:${port}/ · report http://localhost:${port}/report`);
  if (process.env.EXIT === '1') process.exit(reds.length && process.env.DOOM_FAIL_ON_RED === '1' ? 1 : 0);
}
