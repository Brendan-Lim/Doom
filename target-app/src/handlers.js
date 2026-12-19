// DELIBERATELY VULNERABLE. The patch agent edits only this file.
// Reference fixes: ../fixed/handlers.js
import { db } from '../db.js';

const DELAY = Number(process.env.IO_DELAY_MS || 300);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// BUG 1 — race condition (Starbucks gift cards, 2015).
// Check `used`, wait for a slow payment call, then mark used. Concurrent requests all pass the check.
export async function redeemVoucher(req, res) {
  const { code, userId } = req.body || {};
  const v = db.prepare('SELECT * FROM vouchers WHERE code = ?').get(code);
  if (!v) return res.status(404).json({ ok: false, error: 'unknown voucher' });
  if (v.used) return res.status(409).json({ ok: false, error: 'voucher already used' });
  await sleep(DELAY); // payment provider call
  db.prepare('UPDATE users SET balance = balance + ? WHERE id = ?').run(v.value, userId);
  db.prepare('INSERT INTO redemptions (code, user_id, at) VALUES (?, ?, ?)').run(code, userId, new Date().toISOString());
  db.prepare('UPDATE vouchers SET used = 1 WHERE code = ?').run(code);
  res.json({ ok: true, credited: v.value });
}

// BUG 2 — lost writes when many people press save at once.
// Read-modify-write with an await in the middle: last writer wins, every save still reports success.
export async function saveItem(req, res) {
  const { board = 'team', text } = req.body || {};
  const row = db.prepare('SELECT items FROM boards WHERE name = ?').get(board);
  if (!row) return res.status(404).json({ ok: false, error: 'unknown board' });
  const items = JSON.parse(row.items);
  await sleep(DELAY); // validation / autosave debounce
  items.push({ text, at: new Date().toISOString() });
  db.prepare('UPDATE boards SET items = ? WHERE name = ?').run(JSON.stringify(items), board);
  res.json({ ok: true, saved: true });
}

// BUG 3 — unauthenticated API with sequential IDs (Optus, 2022). Returns full records incl. token.
export function getUser(req, res) {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(req.params.id));
  if (!u) return res.status(404).json({ error: 'not found' });
  res.json(u);
}

// BUG 4 — admin check trusts a client-set header (broken access control).
export function adminExport(req, res) {
  if (req.get('x-role') !== 'admin') return res.status(403).json({ error: 'admins only' });
  const users = db.prepare('SELECT id, name, email, phone, role, balance FROM users').all();
  res.json({ exported: users.length, users });
}
