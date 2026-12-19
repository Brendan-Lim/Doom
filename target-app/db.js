// node:sqlite (Node >= 22.5) if present, else better-sqlite3 (same prepare/get/run/all/exec API).
let Db;
try { ({ DatabaseSync: Db } = await import('node:sqlite')); }
catch { Db = (await import('better-sqlite3')).default; }

export const db = new Db(process.env.DB_PATH || ':memory:');

const NAMES = ['Aisha', 'Ben', 'Chloe', 'Darius', 'Elena', 'Farid', 'Grace', 'Hiro', 'Ines', 'Jun',
  'Kai', 'Lena', 'Marcus', 'Nadia', 'Omar', 'Priya', 'Quinn', 'Rui', 'Sofia', 'Tariq',
  'Uma', 'Victor', 'Wen', 'Xavier', 'Yuna'];

export function reset() {
  db.exec(`
    DROP TABLE IF EXISTS users; DROP TABLE IF EXISTS vouchers;
    DROP TABLE IF EXISTS redemptions; DROP TABLE IF EXISTS boards;
    CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, email TEXT, phone TEXT,
      role TEXT DEFAULT 'user', token TEXT, balance INTEGER DEFAULT 0);
    CREATE TABLE vouchers (code TEXT PRIMARY KEY, value INTEGER, used INTEGER DEFAULT 0);
    CREATE TABLE redemptions (id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT, user_id INTEGER, at TEXT);
    CREATE TABLE boards (name TEXT PRIMARY KEY, items TEXT DEFAULT '[]');
  `);
  const add = db.prepare('INSERT INTO users (id, name, email, phone, role, token) VALUES (?, ?, ?, ?, ?, ?)');
  NAMES.forEach((n, i) => {
    const id = i + 1;
    add.run(id, `${n} Tan`, `${n.toLowerCase()}.tan@example.com`, `+65 9${String(1000000 + id * 7919).slice(-7)}`,
      id === 1 ? 'admin' : 'user', `tok_${id}_${((id * 2654435761) >>> 0).toString(36)}`);
  });
  db.prepare('INSERT INTO vouchers (code, value) VALUES (?, ?)').run('XMAS50', 50);
  db.prepare("INSERT INTO boards (name) VALUES ('team')").run();
}

reset();

// better-sqlite3-style db.transaction(fn) for node:sqlite, so common patch idioms work on both.
if (typeof db.transaction !== 'function') {
  db.transaction = (fn) => (...args) => {
    db.exec('BEGIN');
    try { const r = fn(...args); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
  };
}
