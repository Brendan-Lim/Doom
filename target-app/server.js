// Breach Replay target app. Deliberately vulnerable: run only in a sandbox.
import express from 'express';
import { db, reset } from './db.js';

const fixed = process.env.FIXED === '1';
const h = await import(fixed ? './fixed/handlers.js' : './src/handlers.js');
const app = express();
app.use(express.json());
app.use(express.static(new URL('./public', import.meta.url).pathname));

app.get('/health', (_q, r) => r.json({ ok: true, mode: fixed ? 'fixed' : 'vulnerable' }));
app.post('/api/vouchers/redeem', h.redeemVoucher);
app.post('/api/boards/save', h.saveItem);
app.get('/api/users/:id', h.getUser);
app.get('/api/admin/export', h.adminExport);

// Ground truth for judge / dashboard. Not part of the attack surface.
app.get('/api/_truth', (_q, r) => r.json({
  mode: fixed ? 'fixed' : 'vulnerable',
  voucher: { code: 'XMAS50', redemptions: db.prepare("SELECT COUNT(*) n FROM redemptions WHERE code='XMAS50'").get().n },
  board: { items: JSON.parse(db.prepare("SELECT items FROM boards WHERE name='team'").get().items).length },
}));
app.post('/api/_reset', (_q, r) => { reset(); r.json({ ok: true }); });

const port = Number(process.env.PORT || 3000);
app.listen(port, '0.0.0.0', () => console.log(`target-app (${fixed ? 'fixed' : 'vulnerable'}) on :${port}`));
