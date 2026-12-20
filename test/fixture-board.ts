// A finished run with one bug of each kind of outcome. Shared by the report, PR and words tests.
import { newBoard, type Board, type PromiseRecord, type Try } from '../src/board.js';

const T = '2026-12-21T00:00:00.000Z';
const t = (x: Partial<Try>): Try => ({ t: T, endT: T, stage: 'before', mode: 'crowd', sent: 54, accepted: 54, observed: 54, allowed: 1, held: false, outcomes: 'y'.repeat(54), spreadMs: 0.4, ...x });
export const DIFF = 'diff --git a/src/h.js b/src/h.js\n--- a/src/h.js\n+++ b/src/h.js\n@@ -1,3 +1,3 @@\n export function redeem() {\n-  return 1;\n+  return 2; // fixed\n }\n';
const one = t({ mode: 'one-by-one', sent: 3, accepted: 1, observed: 1, held: true, outcomes: 'ynn' });

export const voucher: PromiseRecord = {
  id: 'p1', title: 'One code, one use', harm: 'A one-time code pays out many times', why: 'reads used, awaits, then writes', attack: 'limit', route: 'POST /api/redeem', file: 'src/h.js', line: 2, source: 'qwen', status: 'fixed',
  recipe: { setup: [], perUser: [], fire: { method: 'POST', path: '/api/redeem' }, check: { by: 'sql', query: 'SELECT 1' }, max: 1 },
  tries: [one, t({}), t({}), { ...one, stage: 'after', attempt: 1 }, t({ stage: 'after', attempt: 1, accepted: 1, observed: 1, held: true, outcomes: 'y' + 'n'.repeat(53) }), t({ stage: 'after', attempt: 1, accepted: 1, observed: 1, held: true, outcomes: 'n'.repeat(53) + 'y' })],
  patches: [{ files: ['src/h.js'], diff: DIFF, why: 'The code is claimed in one write.', source: 'qwen', attempt: 1, status: 'applied', t: T }],
};
export const notes: PromiseRecord = {
  ...voucher, id: 'p2', title: 'No note disappears', harm: 'Saved notes vanish', attack: 'keep-all', route: 'POST /api/notes', status: 'broken',
  tries: [{ ...one, accepted: 3, observed: 3, allowed: 3, outcomes: 'yyy' }, t({ observed: 2, allowed: 54 }), t({ observed: 1, allowed: 54 })], patches: [],
};
export function board(...promises: PromiseRecord[]): Board {
  return { ...newBoard('https://github.com/you/app', { runId: 'run_2026-12-21T00-00-00-000Z' }), startedAt: T, endedAt: '2026-12-21T00:02:05.000Z', status: 'done',
    story: { what: 'A shop with one-time codes.', people: 'shoppers', actions: ['redeem a code'] }, models: { planner: 'qwen4-max' },
    app: { dir: '', framework: 'express', pm: 'npm', start: 'npm start', port: 3000, commit: 'abcdef1234', egress: 'blocked', notes: [], routes: [] }, promises };
}
