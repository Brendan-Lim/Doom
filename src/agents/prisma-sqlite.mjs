// Create a Prisma app's SQLite tables without Prisma's engine, which many sandboxes may not download:
// run the repo's own migration.sql files in order. Runs in the app folder, before the first start.
//   node prisma-sqlite.mjs <schema.prisma>
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const schema = process.argv[2], dir = dirname(schema), text = readFileSync(schema, 'utf8');
let url = text.match(/url\s*=\s*"file:([^"]+)"/)?.[1];
url = url ? resolve(dir, url) : (process.env.DATABASE_URL ?? '').replace(/^file:/, '').replace(/\?.*$/, '');
if (!url) { console.error('no SQLite path in the schema or DATABASE_URL'); process.exit(1); }
const file = resolve(url); mkdirSync(dirname(file), { recursive: true });

const list = readdirSync(join(dir, 'migrations')).filter((d) => existsSync(join(dir, 'migrations', d, 'migration.sql'))).sort();
let run;   // old migrations write text in double quotes, which Prisma's own engine accepts
try { const { DatabaseSync } = await import('node:sqlite'); const db = new DatabaseSync(file, { enableDoubleQuotedStringLiterals: true }); run = (q) => db.exec(q); }
catch { const { createRequire } = await import('node:module'); const D = createRequire(resolve('package.json'))('better-sqlite3'); const db = new D(file); run = (q) => db.exec(q); }
for (const m of list) { try { run(readFileSync(join(dir, 'migrations', m, 'migration.sql'), 'utf8')); } catch (e) { console.error(`${m}: ${e.message}`); process.exit(1); } }
console.log(`${list.length} migrations applied to ${file}`);
