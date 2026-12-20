import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { countSql } from '../src/engine/data.js';
import { detectStack } from '../src/discover/stack.js';

const schema = 'datasource db {\n  provider = "sqlite"\n}';
test('Prisma on SQLite: migrations are applied in order without the Prisma engine', () => {
  const dir = mkdtempSync(join(tmpdir(), 'doom-t-')), mig = (n: string, q: string) => { mkdirSync(join(dir, 'prisma/migrations', n), { recursive: true }); writeFileSync(join(dir, 'prisma/migrations', n, 'migration.sql'), q); };
  mig('2_add', 'ALTER TABLE gift ADD COLUMN who TEXT; INSERT INTO gift VALUES (1, "a"); UPDATE gift SET who = NULL;'); mig('1_init', 'CREATE TABLE gift (id INTEGER PRIMARY KEY);');
  writeFileSync(join(dir, 'prisma/schema.prisma'), schema);
  execFileSync(process.execPath, [fileURLToPath(new URL('../src/agents/prisma-sqlite.mjs', import.meta.url)), 'prisma/schema.prisma'], { cwd: dir, env: { ...process.env, DATABASE_URL: `file:${dir}/x/doom.db` }, stdio: 'pipe' });
  assert.equal(countSql([join(dir, 'x/doom.db')], 'SELECT COUNT(*) FROM gift WHERE who IS NULL'), 1);
});

test('Prisma on SQLite with migrations: Doom points the app at its own database', () => {
  const contents = { 'package.json': JSON.stringify({ scripts: { start: 'node build', build: 'vite build' }, devDependencies: { '@sveltejs/kit': '2' }, dependencies: { '@prisma/client': '7' } }), 'prisma/schema.prisma': schema, 'prisma.config.ts': 'export default { migrations: { seed: "tsx prisma/seed.ts" } }' };
  const s = detectStack({ files: [...Object.keys(contents), 'prisma/migrations/1_init/migration.sql'], contents });
  assert.deepEqual(s.setup, ['npx svelte-kit sync', 'npx prisma generate', 'node "$DOOM_TOOLS/prisma-sqlite.mjs" prisma/schema.prisma', 'npx prisma db seed']);
  assert.equal(s.env.DATABASE_URL, 'file:{{app}}/doom.db'); assert.equal(s.framework, 'svelte'); assert.equal(s.env.ORIGIN, 'http://localhost:3000');
});
