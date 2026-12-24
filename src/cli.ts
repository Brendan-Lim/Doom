// Command-line options and the scope gate.
//   npm run doom -- <repo-url|local-path> [--authorized] [--ref <branch|sha>] [--subdir <dir>] [--promises <runs/…/promises.json>]
// Remote repos always run in a Daytona sandbox. LOCAL=1 accepts only a folder on this machine.
import { createInterface } from 'node:readline/promises';
import { existsSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';

export const FIXTURE_REPO = 'https://github.com/Brendan-Lim/Doom';

export interface Options {
  repo: string;               // https git URL, or an absolute local path when LOCAL=1
  local: boolean;
  ref?: string;               // branch, tag or commit sha
  subdir?: string;
  promises?: string;          // --promises: run an earlier run's saved break list instead of writing a new one
  authorized: boolean;        // --authorized / DOOM_AUTHORIZED=1
  openPr: boolean;            // --open-pr: push a branch and open a PR with the fix
  draft: boolean;             // --draft: open the PR as a draft
}

export interface Scope { repo: string; basis: 'fixture' | 'flag' | 'prompt' | 'site'; at: string }

function flag(argv: string[], name: string): string | undefined {
  const i = argv.findIndex((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (i < 0) return undefined;
  const a = argv[i];
  return a.includes('=') ? a.slice(a.indexOf('=') + 1) : argv[i + 1];
}

export function parseArgs(argv: string[], env: NodeJS.ProcessEnv = process.env): Options {
  const local = env.LOCAL === '1';
  const values = new Set(['ref', 'subdir', 'promises'].map((n) => flag(argv, n)).filter(Boolean));
  const positional = argv.filter((a) => !a.startsWith('--') && !values.has(a));
  const target = positional.find((a) => /^https?:\/\//.test(a) || a.startsWith('git@')) ?? positional.find((a) => a.startsWith('.') || a.startsWith('/'));
  let repo: string;
  if (local) {
    if (target && /^(https?:|git@)/.test(target)) throw new Error('LOCAL=1 runs the app on this machine, so it takes only a local folder. Remote repos run in a Daytona sandbox: drop LOCAL=1.');
    repo = resolve(target ?? new URL('..', import.meta.url).pathname); // default: this checkout → target-app
    if (!existsSync(repo)) throw new Error(`No such folder: ${repo}`);
    repo = realpathSync(repo);
  } else {
    repo = (target ?? FIXTURE_REPO).replace(/\.git$/, '').replace(/\/$/, '');
    if (!/^https:\/\//.test(repo)) throw new Error(`Give an https git URL (got ${repo}).`);
  }
  return {
    repo, local,
    ref: flag(argv, 'ref') ?? env.DOOM_REF ?? undefined,
    subdir: flag(argv, 'subdir') ?? env.TARGET_SUBDIR ?? undefined,
    promises: flag(argv, 'promises'),
    authorized: argv.includes('--authorized') || env.DOOM_AUTHORIZED === '1',
    openPr: argv.includes('--open-pr'),
    draft: argv.includes('--draft'),
  };
}

/** Our own planted-bug fixtures need no confirmation. */
export function isFixture(o: Options): boolean {
  if (o.local) {
    const here = realpathSync(new URL('..', import.meta.url).pathname);
    return o.repo === here || o.repo.startsWith(`${here}/target-app`) || o.repo.startsWith(`${here}/examples/`);
  }
  return o.repo.toLowerCase() === FIXTURE_REPO.toLowerCase();
}

/**
 * Doom only ever sends traffic to its own sandboxed (or local) copy of the app, never to a
 * deployed site. Before the first request, the person confirms they own the repo or may test it.
 */
export async function confirmScope(o: Options, ask = defaultAsk): Promise<Scope> {
  const at = new Date().toISOString();
  if (isFixture(o)) return { repo: o.repo, basis: 'fixture', at };
  if (process.env.DOOM_FROM_SITE === '1') return { repo: o.repo, basis: 'site', at };   // started from the local site
  if (o.authorized) return { repo: o.repo, basis: 'flag', at };
  if (!process.stdin.isTTY) throw new Error(`Scope not confirmed for ${o.repo}. Doom tests only repos you own or are authorized to test: pass --authorized (or DOOM_AUTHORIZED=1) to confirm.`);
  const ok = await ask(
    `\nDoom will boot ${o.repo} in ${o.local ? 'a copy on this machine' : 'an isolated Daytona sandbox'} and send concurrent test traffic to that copy only.\n` +
    'Do you own this repo or have permission to test it? [y/N] ');
  if (!/^y(es)?$/i.test(ok.trim())) throw new Error('Scope not confirmed. Nothing was booted.');
  return { repo: o.repo, basis: 'prompt', at };
}

async function defaultAsk(q: string) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try { return await rl.question(q); } finally { rl.close(); }
}
