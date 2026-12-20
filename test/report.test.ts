import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderReport } from '../src/report.js';
import type { Board } from '../src/board.js';

const base: Board = {
  runId: 'run_x', repo: 'https://github.com/you/app', baseUrl: null, round: 2, status: 'done', updatedAt: '2026-12-20T00:00:00.000Z',
  app: { dir: '', framework: 'express', pm: 'npm', start: 'npm start', port: 3000, commit: 'abcdef1234', egress: 'blocked', notes: [],
    routes: [{ method: 'POST', path: '/api/vouchers/redeem', score: 9, probes: ['race'], reasons: ['once-only action'], targetedBy: 'race-voucher' }] },
  sandboxes: [], decisions: [], events: [],
  findings: [{ id: 'f1', round: 1, agent: 'race', kind: 'race_condition', title: 'Voucher redeemed 54 times', severity: 'critical', evidence: { observed: 54, expected: 1 }, consumes: [], createdAt: '' }],
  attacks: [
    { id: 'race-voucher', incident: 'starbucks-2015', round: 1, verdict: 'red', expected: 1, observed: 54, sent: 54, sandboxes: 9, findingIds: ['f1'],
      patch: { file: 'src/handlers.js', diff: 'diff --git a/src/handlers.js b/src/handlers.js\n--- a/src/handlers.js\n+++ b/src/handlers.js\n@@\n-  if (v.used) return;\n+  const c = db.prepare("UPDATE vouchers SET used=1 WHERE code=? AND used=0").run(code);\n', source: 'qwen', attempt: 1, status: 'applied' } },
    { id: 'race-voucher', incident: 'starbucks-2015', round: 2, verdict: 'green', expected: 1, observed: 1, sent: 54, sandboxes: 9, findingIds: [], patch: null },
  ],
};

test('report shows before→after, the diff, findings and boot info; all-green headline', () => {
  const html = renderReport(base);
  assert.match(html, /All 1 proven bugs fixed/);
  assert.ok(html.includes('>54<') && html.includes('>1<'), 'before 54 and after 1 are shown');
  assert.match(html, /54 synchronized requests/);
  assert.match(html, /class="add"/);                 // the + line of the diff is highlighted
  assert.match(html, /UPDATE vouchers SET used=1/);
  assert.match(html, /Voucher redeemed 54 times/);
  assert.match(html, /express.*npm start.*network blocked/s);
  assert.match(html, /abcdef1/);
  assert.ok(!html.includes('<script'), 'report is static: no scripts');
});

test('a still-red run gets a red headline', () => {
  const red: Board = { ...base, round: 1, attacks: [base.attacks[0]] };
  assert.match(renderReport(red), /1 of 1 still failing/);
});

test('reference-fix patch is named, not rendered as a diff', () => {
  const ref: Board = { ...base, attacks: [{ ...base.attacks[0], patch: { file: 'src/handlers.js', diff: '(reference fix: target-app/fixed/handlers.js)', source: 'reference', attempt: 3, status: 'applied' } }, base.attacks[1]] };
  const html = renderReport(ref);
  assert.match(html, /reference fix: target-app/);
});
