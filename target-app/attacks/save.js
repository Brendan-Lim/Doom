// Concurrent-save replay: N people press save at once. Saves acknowledged vs saves stored.
import { N, barrier, j } from './_util.js';
if (process.env.RESET === '1') await j('/api/_reset', { method: 'POST' });
const before = (await j('/api/_truth')).body.board.items;
await barrier();
const rs = await Promise.all(Array.from({ length: N }, (_, i) =>
  j('/api/boards/save', { method: 'POST', body: JSON.stringify({ board: 'team', text: `save #${i + 1}` }) })));
const acked = rs.filter((r) => r.status === 200).length;
const stored = (await j('/api/_truth')).body.board.items - before;
console.log(JSON.stringify({ attack: 'lost-writes', incident: 'concurrent-save', sent: N, acked, stored,
  expected: acked, observed: stored, verdict: stored < acked ? 'red' : 'green' }));
