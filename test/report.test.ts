import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderReport, markdownSummary } from '../src/report.js';
import { headline, metric, squares } from '../web/assets/words.js';
import { board, notes, voucher } from './fixture-board.js';

test('headline tells the truth about every ending', () => {
  assert.equal(headline(board(voucher)).text, '1 bug proven. Fixed.');
  assert.equal(headline(board(voucher, notes)).text, '2 bugs proven. 1 fixed, 1 still open.');
  assert.deepEqual(headline(board({ ...voucher, status: 'held' })), { tone: 'ok', text: 'Nothing broke. 1 promise held.' });
  assert.equal(headline(board({ ...voucher, status: 'untested' })).text, 'No result. The tests could not run.');
  assert.equal(headline({ ...board(), status: 'error', error: 'needs Postgres' }).text, "Doom can't run this one.");
});

test('a lost save is counted as a loss, and its square is marked', () => {
  const t = notes.tries[1];
  assert.equal(metric(notes, t)!.say, '54 saves accepted, 52 lost');
  assert.equal(squares(notes, t).replace(/[^x]/g, '').length, 52);
});

test('report: before and after, the diff, how it ran; no scripts and nothing loaded from outside', () => {
  const html = renderReport(board(voucher, notes));
  assert.match(html, /<b class="bad">54<\/b> before/); assert.match(html, /<b class="ok">1<\/b> after/);
  assert.match(html, /class="a">\+  return 2; \/\/ fixed/);
  assert.match(html, /commit abcdef1/); assert.match(html, /2 min 5 s/); assert.match(html, /cut after install/);
  assert.ok(!/<script|src="http|url\(http/.test(html));
});

test('report: text from a repo cannot inject markup', () => {
  assert.ok(!renderReport(board({ ...voucher, title: '<img src=x onerror=alert(1)>' })).includes('<img src=x'));
});

test('summary: a table row per promise', () => {
  const md = markdownSummary(board(voucher, notes));
  assert.match(md, /\| One code, one use \| `src\/h.js:2` \| 54 got it, 1 allowed \| 1 got it, 1 allowed \| fixed \|/);
  assert.match(md, /54 saves accepted, 52 lost/);
});
