// Read the app's own data after a crowd. Doom copies the SQLite file out of the sandbox and
// opens the copy read-only, so a check can never change what it measures.
import { DatabaseSync } from 'node:sqlite';

const READ_ONLY = /^\s*(select|with)\b/i;

/** Only a single SELECT is allowed, whoever wrote it. */
export function checkQuery(query: string): string | undefined {
  if (!READ_ONLY.test(query)) return 'the query is not a SELECT';
  if (/;\s*\S/.test(query)) return 'the query holds more than one statement';
  if (/\b(attach|pragma|load_extension|readfile|writefile)\b/i.test(query)) return 'the query uses something other than the app\'s tables';
  return undefined;
}

/** Run the query on the first database file that has the tables. {{name}} holes become bound values. */
export function countSql(files: string[], query: string, vars: Record<string, unknown> = {}): number {
  const bad = checkQuery(query); if (bad) throw new Error(bad);
  if (!files.length) throw new Error('the app has no SQLite file');
  const args: (string | number | null)[] = [];
  const value = (k: string) => { const v = vars[k]; return typeof v === 'number' || typeof v === 'string' ? v : v == null ? null : String(v); };
  // '...{{run}}...' → one bound string; a bare {{id}} → one bound value. The values never become SQL.
  const sql = query.replace(/'((?:[^']|'')*)'|\{\{(\w+)\}\}/g, (m, lit, bare) => {
    if (bare) { args.push(value(bare)); return '?'; }
    if (!lit.includes('{{')) return m;
    const whole = lit.match(/^\{\{(\w+)\}\}$/);
    args.push(whole ? value(whole[1]) : lit.replace(/''/g, "'").replace(/\{\{(\w+)\}\}/g, (_: string, k: string) => String(value(k) ?? ''))); return '?';
  });
  let last = '';
  for (const f of files) {
    let db: DatabaseSync | undefined;
    try {
      db = new DatabaseSync(f, { readOnly: true });
      const row = db.prepare(sql).get(...args) as Record<string, unknown> | undefined;
      const v = row ? Object.values(row)[0] : undefined;
      const n = v == null ? 0 : Number(v);
      if (Number.isNaN(n)) throw new Error(`the query returned "${String(v).slice(0, 40)}", not a number`);
      return n;
    } catch (e: any) { last = String(e.message ?? e); if (!/no such table/i.test(last)) break; } finally { try { db?.close(); } catch {} }
  }
  throw new Error(last || 'the query returned nothing');
}

/** CREATE TABLE statements, for the model that writes the checks. */
export function schemaOf(files: string[]): string {
  const out: string[] = [];
  for (const f of files) {
    try {
      const db = new DatabaseSync(f, { readOnly: true });
      const rows = db.prepare("SELECT name, sql FROM sqlite_master WHERE type='table' AND sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_prisma%'").all() as { name: string; sql: string }[];
      for (const r of rows) {
        let n = 0; try { n = Number(Object.values(db.prepare(`SELECT COUNT(*) n FROM "${r.name.replace(/"/g, '""')}"`).get() as object)[0]); } catch {}
        out.push(`${r.sql.replace(/\s+/g, ' ')}; -- ${n} row${n === 1 ? '' : 's'} at start`);
      }
      db.close();
    } catch {}
  }
  return out.join('\n').slice(0, 8000);
}
