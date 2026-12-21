import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs, confirmScope, isFixture, FIXTURE_REPO } from '../src/cli.js';

test('defaults to the fixture repo; flags parse in both forms', () => {
  const o = parseArgs(['--ref', 'feat/x', '--subdir=api'], {});
  assert.equal(o.repo, FIXTURE_REPO);
  assert.equal(o.ref, 'feat/x');
  assert.equal(o.subdir, 'api');
  assert.equal(isFixture(o), true);
});

test('strips .git and trailing slash; flag values are not taken as the repo', () => {
  const o = parseArgs(['--ref', 'main', 'https://github.com/a/b.git'], {});
  assert.equal(o.repo, 'https://github.com/a/b');
  assert.equal(o.ref, 'main');
});

test('LOCAL=1 refuses remote URLs (remote code runs only in a sandbox)', () => {
  assert.throws(() => parseArgs(['https://github.com/a/b'], { LOCAL: '1' }), /only a local folder/);
});

test('non-https remotes are refused', () => {
  assert.throws(() => parseArgs(['http://github.com/a/b'], {}), /https/);
});

test('scope: fixture passes, --authorized passes, otherwise asks and records the answer', async () => {
  assert.equal((await confirmScope(parseArgs([], {}))).basis, 'fixture');
  assert.equal((await confirmScope(parseArgs(['https://github.com/a/b', '--authorized'], {}))).basis, 'flag');
  const o = parseArgs(['https://github.com/a/b'], {});
  const tty = process.stdin.isTTY;
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
  try {
    assert.equal((await confirmScope(o, async () => 'y')).basis, 'prompt');
    await assert.rejects(confirmScope(o, async () => 'n'), /Nothing was booted/);
  } finally { Object.defineProperty(process.stdin, 'isTTY', { value: tty, configurable: true }); }
});
