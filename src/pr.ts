// Open a pull request on the tested repo with the fixes Doom proved and applied.
// Outward-facing: it pushes a branch to the user's repo, so it runs only when asked
// (--open-pr) and only for a GitHub https repo. --dry-run does everything locally
// (clone, apply, commit, write the PR body) but never pushes or opens the PR.
//   npm run open-pr -- [runs/<id>/board.json] [--dry-run] [--ref <base>] [--draft]
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixOf, type Board, type PromiseRecord } from './board.js';
import { newestBoard, readBoard } from './report.js';
import { crowdAfter, crowdBefore, metric } from '../web/assets/words.js';

export interface FixPatch { promise: PromiseRecord; files: string[]; diff: string }

/** Fixes that are proven: applied, and the same crowd could not break the app again. In the order they went in. */
export function collectPatches(b: Board): FixPatch[] {
  return b.promises.flatMap((p) => { const f = fixOf(p); return f ? [{ promise: p, files: f.files, diff: f.diff.endsWith('\n') ? f.diff : f.diff + '\n', t: f.t }] : []; })
    .sort((x, y) => x.t.localeCompare(y.t)).map(({ t: _t, ...x }) => x);
}

const cell = (v: unknown) => String(v ?? '').replace(/\|/g, '\\|').replace(/\s+/g, ' ');

/** The pull request text: what broke, what was measured, why the fix works. */
export function prBody(b: Board, patches: FixPatch[]): string {
  const lines = [`Found by [Doom](https://github.com/Brendan-Lim/Doom). It ran a private copy of this app, sent ${b.crowd} requests in the same instant, and repeated the same test after the fix.`, '',
    '| Promise | Before | After |', '|---|---|---|',
    ...b.promises.filter((p) => patches.some((x) => x.promise === p || x.promise.id === p.fixedBy)).map((p) => `| ${cell(p.title)} | ${cell(metric(p, crowdBefore(p))?.say)} | ${cell(metric(p, crowdAfter(p))?.say)} |`), ''];
  for (const { promise: p, files } of patches) {
    lines.push(`### ${p.title}`, '', `- **What users see:** ${p.harm}`, `- **Where:** \`${p.route}\`${p.file ? `, \`${p.file}${p.line ? `:${p.line}` : ''}\`` : ''}`, `- **Cause:** ${p.why}`, `- **Fix** (${files.map((f) => `\`${f}\``).join(', ')}): ${fixOf(p)!.why}`, '');
  }
  lines.push('### How it was tested', '', `- Each test passed with requests sent one at a time, failed with the crowd, and failed again on another try. After the fix it passed one at a time and against every crowd sent at it, at least as many as it took to prove the bug.${patches.some((x) => x.promise.attack === 'private') ? ' Records readable without login were checked twice; that kind of bug needs no crowd.' : ''}`,
    `- Tested at commit \`${b.app?.commit?.slice(0, 7) ?? 'unknown'}\`.`, '', 'Doom tested its own attack only. It did not run your test suite, so please review before merging.');
  return lines.join('\n');
}

export function branchName(b: Board): string {
  const slug = b.runId.replace(/[^a-z0-9]+/gi, '').slice(-10).toLowerCase();
  return `doom/fix-${slug}`;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

export interface OpenResult { branch: string; applied: string[]; failed: string[]; bodyPath: string; pushed: boolean; url?: string; dir: string }

/**
 * Clone the repo, apply the diffs on a new branch, commit. With dryRun, stop there and keep the
 * worktree for inspection. Otherwise push and open the PR with `gh`.
 */
export function openPullRequest(b: Board, patches: FixPatch[], opts: { ref?: string; draft?: boolean; dryRun: boolean; log?: (m: string) => void } = { dryRun: true }): OpenResult {
  const log = opts.log ?? ((m: string) => console.log(`[pr] ${m}`));
  if (!/^https:\/\/github\.com\//.test(b.repo)) throw new Error(`open-pr supports GitHub https repos only (got ${b.repo}).`);
  if (!patches.length) throw new Error('No applied fixes to open a PR for.');
  const branch = branchName(b);
  const dir = mkdtempSync(join(tmpdir(), 'doom-pr-'));
  const applied: string[] = [], failed: string[] = [];
  try {
    log(`cloning ${b.repo}`);
    git(dir, 'clone', '--depth', '1', ...(opts.ref ? ['--branch', opts.ref] : []), b.repo, 'repo');
    const repo = join(dir, 'repo');
    git(repo, 'checkout', '-b', branch);
    for (const p of patches) {
      const patchFile = join(dir, `${p.promise.id}.patch`);
      writeFileSync(patchFile, p.diff);
      try { git(repo, 'apply', '--whitespace=nowarn', patchFile); applied.push(p.promise.title); }
      catch (e: any) { failed.push(p.promise.title); log(`could not apply the fix for "${p.promise.title}": ${String(e.stderr ?? e.message).slice(0, 160)}`); }
    }
    if (!applied.length) throw new Error('None of the fixes applied cleanly to a fresh clone (the repo may have moved on). Re-run Doom against the current commit.');
    git(repo, 'config', 'user.name', 'Doom');
    git(repo, 'config', 'user.email', 'doom@users.noreply.github.com');
    git(repo, 'add', '-A');
    const done = patches.filter((p) => applied.includes(p.promise.title));
    const title = done.length === 1 ? `Keep the promise "${done[0].promise.title}" when many people act at once` : `Fix ${done.length} bugs that appear when many people act at once`;
    git(repo, 'commit', '-m', title, '-m', done.map((p) => `${p.files.join(', ')}: ${p.promise.title}`).join('\n'));
    const body = prBody(b, done);
    const bodyPath = join(dir, 'PR_BODY.md');
    writeFileSync(bodyPath, body);
    if (opts.dryRun) { log(`dry run: branch ${branch} built in ${repo} (not pushed). PR body at ${bodyPath}`); return { branch, applied, failed, bodyPath, pushed: false, dir }; }
    log(`pushing ${branch}`);
    git(repo, 'push', '-u', 'origin', branch);
    const url = execFileSync('gh', ['pr', 'create', '--repo', b.repo.replace(/^https:\/\/github\.com\//, '').replace(/\.git$/, ''),
      '--head', branch, ...(opts.ref ? ['--base', opts.ref] : []), '--title', title, '--body-file', bodyPath, ...(opts.draft ? ['--draft'] : [])],
      { cwd: repo, encoding: 'utf8' }).trim();
    log(`opened ${url}`);
    return { branch, applied, failed, bodyPath, pushed: true, url, dir };
  } catch (e) {
    if (opts.dryRun) throw e;      // keep the dir for inspection on dry runs
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const args = process.argv.slice(2);
  const input = args.find((a) => a.endsWith('.json')) ?? newestBoard();
  if (!input) { console.error('No run found. Run Doom first, or pass a board.json.'); process.exit(1); }
  const board = readBoard(input), patches = collectPatches(board);
  if (!patches.length) { console.error('This run has no proven fix, so there is nothing to open a pull request for.'); process.exit(1); }
  const i = args.indexOf('--ref'), dryRun = !args.includes('--open-pr') || args.includes('--dry-run');
  if (dryRun && !args.includes('--dry-run')) console.error('Dry run: pass --open-pr to push the branch and open the pull request.');
  const res = openPullRequest(board, patches, { ref: i >= 0 ? args[i + 1] : board.app?.ref, draft: args.includes('--draft'), dryRun });
  console.log(JSON.stringify({ branch: res.branch, applied: res.applied, failed: res.failed, pushed: res.pushed, url: res.url, worktree: dryRun ? res.dir : undefined }, null, 2));
}
