// Reference fixes. Stage fallback if the live patch fails: npm run start:fixed
import { db } from '../db.js';

const DELAY = Number(process.env.IO_DELAY_MS || 300);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const authed = (req) => {
  const t = (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
  return t ? db.prepare('SELECT * FROM users WHERE token = ?').get(t) : undefined;
};

// FIX 1 — claim atomically before any await; only one request flips used 0 -> 1.
export async function redeemVoucher(req, res) {
  const { code, userId } = req.body || {};
  const v = db.prepare('SELECT * FROM vouchers WHERE code = ?').get(code);
  if (!v) return res.status(404).json({ ok: false, error: 'unknown voucher' });
  if (db.prepare('UPDATE vouchers SET used = 1 WHERE code = ? AND used = 0').run(code).changes === 0)
    return res.status(409).json({ ok: false, error: 'voucher already used' });
  await sleep(DELAY);
  db.prepare('UPDATE users SET balance = balance + ? WHERE id = ?').run(v.value, userId);
  db.prepare('INSERT INTO redemptions (code, user_id, at) VALUES (?, ?, ?)').run(code, userId, new Date().toISOString());
  res.json({ ok: true, credited: v.value });
}

// FIX 2 — slow work first, then read-modify-write with no await in between.
export async function saveItem(req, res) {
  const { board = 'team', text } = req.body || {};
  await sleep(DELAY);
  const row = db.prepare('SELECT items FROM boards WHERE name = ?').get(board);
  if (!row) return res.status(404).json({ ok: false, error: 'unknown board' });
  const items = JSON.parse(row.items);
  items.push({ text, at: new Date().toISOString() });
  db.prepare('UPDATE boards SET items = ? WHERE name = ?').run(JSON.stringify(items), board);
  res.json({ ok: true, saved: true });
}

// FIX 3 — require a token, own record only (or admin), never return the token.
export function getUser(req, res) {
  const me = authed(req);
  if (!me) return res.status(401).json({ error: 'login required' });
  const id = Number(req.params.id);
  if (me.id !== id && me.role !== 'admin') return res.status(403).json({ error: 'forbidden' });
  const u = db.prepare('SELECT id, name, email, phone, role, balance FROM users WHERE id = ?').get(id);
  if (!u) return res.status(404).json({ error: 'not found' });
  res.json(u);
}

// FIX 4 — derive role from the token on the server; ignore client headers.
export function adminExport(req, res) {
  const me = authed(req);
  if (!me || me.role !== 'admin') return res.status(403).json({ error: 'admins only' });
  const users = db.prepare('SELECT id, name, email, phone, role, balance FROM users').all();
  res.json({ exported: users.length, users });
}
