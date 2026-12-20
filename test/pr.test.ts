import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { branchName, collectPatches, openPullRequest, prBody } from '../src/pr.js';
import { DIFF, board, notes, voucher } from './fixture-board.js';

test('only proven fixes go into a pull request', () => {
  assert.deepEqual(collectPatches(board(voucher, notes)).map((p) => p.promise.id), ['p1']);
  assert.equal(collectPatches(board({ ...voucher, status: 'broken' })).length, 0);
});

test('the PR text gives before, after and the cause, and links only to Doom', () => {
  const b = board(voucher), body = prBody(b, collectPatches(b));
  assert.match(body, /\| One code, one use \| 54 got it, 1 allowed \| 1 got it, 1 allowed \|/);
  assert.match(body, /reads used, awaits, then writes/);
  assert.ok((body.match(/https?:\/\/[^\s)]+/g) ?? []).every((u) => u.includes('github.com/Brendan-Lim/Doom')));
  assert.match(branchName(b), /^doom\/fix-[a-z0-9]+$/);
});

test('opens pull requests on GitHub repos only', () => {
  const b = { ...board(voucher), repo: 'file:///tmp/x' };
  assert.throws(() => openPullRequest(b, collectPatches(b), { dryRun: true }), /GitHub https repos only/);
});

test('a diff from a run applies to a fresh clone', () => {
  const origin = mkdtempSync(join(tmpdir(), 'doom-origin-')), git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: origin });
  git('init', '-q', '-b', 'main'); mkdirSync(join(origin, 'src'));
  writeFileSync(join(origin, 'src/h.js'), 'export function redeem() {\n  return 1;\n}\n');
  git('add', '-A'); git('commit', '-qm', 'init');
  writeFileSync(join(origin, 'fix.patch'), DIFF); git('apply', '--whitespace=nowarn', 'fix.patch');
  assert.match(readFileSync(join(origin, 'src/h.js'), 'utf8'), /return 2; \/\/ fixed/);
});
