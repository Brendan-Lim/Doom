// Open a pull request on the tested repo with the fixes Doom proved and applied.
// Outward-facing: it pushes a branch to the user's repo, so it runs only when asked
// (--open-pr) and only for a GitHub https repo. --dry-run does everything locally
// (clone, apply, commit, write the PR body) but never pushes or opens the PR.
//   npm run open-pr -- [runs/<id>/board.json] [--dry-run] [--ref <base>] [--draft]
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Board, Attack } from './board.js';

export interface FixPatch { file: string; diff: string; attackId: string; source: string }

/** Applied, real unified diffs — not the reference-fix placeholder, not failed attempts. */
export function collectPatches(b: Board): FixPatch[] {
  const seen = new Set<string>();
  const out: FixPatch[] = [];
  for (const a of [...b.attacks].sort((x, y) => y.round - x.round)) {
    const p = a.patch;
    if (!p || p.status !== 'applied' || !p.diff || p.diff.startsWith('(')) continue;
    const key = `${a.id}:${p.file}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ file: p.file, diff: p.diff.endsWith('\n') ? p.diff : p.diff + '\n', attackId: a.id, source: p.source });
  }
  return out;
}

const TITLE: Record<string, string> = {
  'race-voucher': 'race condition on a one-time action',
  'enum-idor': 'records readable without authentication',
  'lost-writes': 'lost writes under concurrent saves',
};

function groupVerdict(b: Board, id: string): { before?: number | null; after?: number | null; expected: number } {
  const rounds = b.attacks.filter((a) => a.id === id).sort((x, y) => x.round - y.round);
  return { before: rounds[0]?.observed, after: rounds[rounds.length - 1]?.observed, expected: rounds[rounds.length - 1]?.expected ?? 0 };
}

/** Markdown PR body: what was proven, before→after, and how it was verified. Links nothing external. */
export function prBody(b: Board, patches: FixPatch[]): string {
  const fixedIds = [...new Set(patches.map((p) => p.attackId))];
  const lines: string[] = [];
  lines.push('This PR was prepared by [Doom](https://github.com/Brendan-Lim/Doom): it booted this app in an isolated sandbox, reproduced the bugs below under synchronized concurrent traffic, applied the fix, and re-ran the same attack until it passed.', '');
  lines.push('## Bugs fixed', '');
  lines.push('| Bug | Before | After | Verified |', '|---|---|---|---|');
  for (const id of fixedIds) {
    const v = groupVerdict(b, id);
    lines.push(`| ${TITLE[id] ?? id} | ${v.before ?? '—'} | ${v.after ?? '—'} | expected ${v.expected}, re-ran green |`);
  }
  lines.push('', '## How it was reproduced', '');
  const race = b.attacks.find((a) => a.sent);
  if (race) lines.push(`- ${race.sent} requests fired at the same instant from ${race.sandboxes ?? 'several'} workers.`);
  lines.push(`- Target booted from \`${b.app?.start ?? 'npm start'}\`${b.app?.commit ? ` at commit \`${b.app.commit.slice(0, 7)}\`` : ''} in a sandbox; outbound network ${b.app?.egress === 'open' ? 'open' : 'blocked'}.`);
  lines.push('', '## Changes', '');
  for (const p of patches) lines.push(`- \`${p.file}\` — ${TITLE[p.attackId] ?? p.attackId} (${p.source})`);
  lines.push('', '---', '', '_Review before merging. Doom proves the fix against its own attack; it does not run your full test suite._');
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
      const patchFile = join(dir, `${p.attackId}.patch`);
      writeFileSync(patchFile, p.diff);
      try { git(repo, 'apply', '--whitespace=nowarn', patchFile); applied.push(p.file); }
      catch (e: any) { failed.push(p.file); log(`could not apply fix for ${p.file}: ${String(e.stderr ?? e.message).slice(0, 160)}`); }
    }
    if (!applied.length) throw new Error('None of the fixes applied cleanly to a fresh clone (the repo may have moved on). Re-run Doom against the current commit.');
    git(repo, 'config', 'user.name', 'Doom');
    git(repo, 'config', 'user.email', 'doom@users.noreply.github.com');
    git(repo, 'add', '-A');
    const title = `Fix ${applied.length === 1 ? '1 bug' : `${applied.length} bugs`} Doom proved under concurrent traffic`;
    git(repo, 'commit', '-m', title, '-m', patches.map((p) => `${p.file}: ${TITLE[p.attackId] ?? p.attackId}`).join('\n'));
    const body = prBody(b, patches.filter((p) => applied.includes(p.file)));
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

function newestBoard(): string | undefined {
  try {
    return readdirSync('runs').map((d) => `runs/${d}/board.json`).filter((f) => { try { return statSync(f).isFile(); } catch { return false; } })
      .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
  } catch { return undefined; }
}

// CLI
if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const input = args.find((a) => a.endsWith('.json')) ?? newestBoard();
  if (!input) { console.error('No board.json found. Run Doom first, or pass a path.'); process.exit(1); }
  const board = JSON.parse(readFileSync(input, 'utf8')) as Board;
  const patches = collectPatches(board);
  if (!patches.length) { console.error('No applied fixes in this run — nothing to open a PR for.'); process.exit(1); }
  const refFlag = args.indexOf('--ref');
  const dryRun = !args.includes('--open-pr') || args.includes('--dry-run');
  if (dryRun && !args.includes('--dry-run')) console.error('Refusing to open a PR without --open-pr. Doing a dry run (clone + apply locally, no push).');
  const res = openPullRequest(board, patches, { ref: refFlag >= 0 ? args[refFlag + 1] : board.app?.ref, draft: args.includes('--draft'), dryRun });
  console.log(JSON.stringify({ branch: res.branch, applied: res.applied, failed: res.failed, pushed: res.pushed, url: res.url, worktree: dryRun ? res.dir : undefined }, null, 2));
}
