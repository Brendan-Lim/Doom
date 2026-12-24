// One Doom run from the command line. Boots a private copy of the app, runs the engine on it,
// writes runs/<id>/board.json as it goes and runs/<id>/report.html at the end.
//   npm run doom -- <repo-url> [--authorized] [--ref <branch|sha>] [--subdir <dir>]   (Daytona sandbox)
//   npm run local [-- <folder>]                                     (a copy of a folder on this machine)
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { BoardStore, isBug, newBoard, CROWD } from './board.js';
import { renderReport, markdownSummary } from './report.js';
import { collectPatches, openPullRequest } from './pr.js';
import { daytonaRunner, localRunner } from './runner.js';
import { parseArgs, confirmScope } from './cli.js';
import { BootError } from './discover/stack.js';
import { runEngine } from './engine/run.js';
import { nosana } from './sponsors/nosana.js';

const fail = (e: any): never => { console.error(e.message ?? e); process.exit(2); };
const opts = (() => { try { return parseArgs(process.argv.slice(2)); } catch (e) { return fail(e); } })();
const saved: { promises?: unknown[]; from?: string } | undefined = (() => { try { return opts.promises ? JSON.parse(readFileSync(opts.promises, 'utf8')) : undefined; } catch (e: any) { return fail(new Error(`--promises: ${e.message}`)); } })();
if (saved && !saved.promises?.length) fail(new Error('--promises: that file has no break list'));
const scope = await confirmScope(opts).catch(fail);

const r = opts.local ? localRunner() : daytonaRunner();
const store = new BoardStore(newBoard(opts.repo, { runId: process.env.DOOM_RUN_ID, target: r.kind, crowd: Number(process.env.DOOM_CROWD || CROWD) }));
const B = store.board;
store.set({ scope: { basis: scope.basis, at: scope.at } });

// Stop cleanly: never leave a sandbox running.
let stopped = false;
for (const s of ['SIGINT', 'SIGTERM'] as const) process.on(s, () => {
  if (stopped) process.exit(130);
  stopped = true; store.log('orchestrator', 'stopping: removing the copy');
  r.teardown().finally(() => { if (B.status !== 'done') { store.set({ error: 'Stopped.' }); store.status('error'); } process.exit(130); });
});

try {
  store.log('orchestrator', `booting a ${r.kind === 'daytona' ? 'private Daytona copy' : 'local copy'} of ${opts.repo}${opts.ref ? ` @ ${opts.ref}` : ''}`);
  await r.boot(opts.repo, { ref: opts.ref, subdir: opts.subdir, log: (m) => store.log('orchestrator', m) });
  const s = r.stack;
  store.set({ app: { dir: s.dir, framework: s.framework, pm: s.pm, start: s.start, port: s.port, commit: r.commit, ref: opts.ref, egress: r.egress, notes: s.notes, routes: [] } });
  store.log('orchestrator', `the copy is up${r.commit ? ` (commit ${r.commit.slice(0, 7)})` : ''}`);
  await runEngine(store, r, {
    stopped: () => stopped,
    promises: saved?.promises, promisesFrom: saved?.from ?? opts.promises,
    look: process.env.NOSANA_API_KEY || process.env.NOSANA_JUDGE_URL ? (body) => nosana.judge(body) : undefined,
  });
  const bugs = B.promises.filter(isBug).length;
  store.log('orchestrator', bugs ? `${bugs} bug${bugs === 1 ? '' : 's'} proven, ${B.promises.filter((p) => p.status === 'fixed').length} fixed` : 'nothing broke');
  if (opts.openPr) await maybeOpenPr();
} catch (e: any) {
  if (!stopped) {
    const msg = String(e.message ?? e);
    store.set({ error: msg }); store.status('error');
    store.log('orchestrator', `${e instanceof BootError ? "can't run this app" : 'error'}: ${msg}`);
  }
} finally {
  if (!stopped) {
    if (process.env.KEEP !== '1') await r.teardown().catch((e) => console.error(`teardown failed: ${e.message}`));
    const dir = `runs/${B.runId}`;
    writeFileSync(`${dir}/report.html`, renderReport(B));
    writeFileSync(`${dir}/promises.json`, JSON.stringify({ from: B.runId, promises: B.promises.filter((p) => p.status !== 'untested').map(({ title, harm, why, attack, route, file, line, recipe }) => ({ title, harm, why, attack, route, file, line, recipe })) }, null, 2));
    console.log(`\n${markdownSummary(B)}\nboard: ${dir}/board.json · report: ${dir}/report.html`);
    if (process.env.DOOM_CI === '1' && process.env.GITHUB_STEP_SUMMARY) try { appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdownSummary(B)); } catch {}
    // CI: a proven bug is in the code under review, even if Doom fixed its own copy.
    const bad = B.status === 'error' || (process.env.DOOM_FAIL_ON_RED !== '0' && B.promises.some(isBug));
    process.exit(process.env.DOOM_CI === '1' && bad ? 1 : 0);
  }
}

async function maybeOpenPr() {
  const patches = collectPatches(B);
  if (!patches.length) { store.log('orchestrator', 'open-pr: no proven fix to open a pull request for'); return; }
  try {
    const res = openPullRequest(B, patches, { ref: opts.ref, draft: opts.draft, dryRun: false, log: (m) => store.log('orchestrator', m) });
    store.set({ pullRequest: { url: res.url, branch: res.branch, applied: res.applied, failed: res.failed } });
  } catch (e: any) { store.log('orchestrator', `open-pr failed: ${String(e.message).slice(0, 200)}`); }
}
