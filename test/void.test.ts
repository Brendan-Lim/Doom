import { test } from 'node:test';
import assert from 'node:assert/strict';
import { voidPromises, type Board } from '../src/board.js';

test('a result Doom got wrong is corrected in the record, its log and its count', () => {
  const ev = (agent: string, msg: string) => ({ t: '2026-12-23T00:00:00Z', agent, msg });
  const b = { promises: [{ id: 'p1', status: 'fixed' }, { id: 'p3', status: 'fixed' }], events: [ev('crowd', 'p1 100 at once: 100 counted, 1 allowed → BROKE'), ev('crowd', 'p3 100 at once: 2 counted, 0 allowed → BROKE'), ev('patch', 'p3 fix 1 applied to server.js: x'), ev('patch', 'p3 Private: FIXED, the same crowd cannot break it now'), ev('orchestrator', '2 bugs proven, 2 fixed')] } as unknown as Board;
  voidPromises(b, ['p3'], 'Open by design.');
  assert.deepEqual(b.promises.map((p) => p.status), ['fixed', 'untested']);
  assert.match(b.promises[1].note!, /^Not a bug\. Open by design\./);
  assert.deepEqual(b.events.map((e) => /corrected/.test(e.msg)), [false, true, true, true, true]);
  assert.match(b.events[2].msg, /^p3 \[corrected after the run: Open by design\.\] fix 1 applied/);
  assert.match(b.events[4].msg, /^1 bug proven, 1 fixed/);
});
