// Starbucks 2015 replay: N concurrent redeems of a one-time voucher.
// One request per sandbox: N=1 USER_ID=<k> START_AT=<epoch ms> node attacks/race.js <url>
import { BASE, N, barrier, j } from './_util.js';
const code = process.env.CODE || 'XMAS50';
const u0 = Number(process.env.USER_ID || 2);
if (process.env.RESET === '1') await j('/api/_reset', { method: 'POST' });
await barrier();
const rs = await Promise.all(Array.from({ length: N }, (_, i) =>
  j('/api/vouchers/redeem', { method: 'POST', body: JSON.stringify({ code, userId: u0 + (i % 24) }) })));
const truth = (await j('/api/_truth')).body;
console.log(JSON.stringify({ attack: 'race-voucher', incident: 'starbucks-2015', sent: N,
  succeeded: rs.filter((r) => r.status === 200).length, expected: 1, observed: truth.voucher.redemptions,
  verdict: truth.voucher.redemptions > 1 ? 'red' : 'green' }));
