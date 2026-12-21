import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectStack, BootError, type Tree } from '../src/discover/stack.js';

const tree = (contents: Record<string, string>, extra: string[] = []): Tree => ({ files: [...Object.keys(contents), ...extra], contents });
const pkg = (p: object) => JSON.stringify(p);

test('Doom repo: picks target-app over the root tool package', () => {
  const s = detectStack(tree({
    'package.json': pkg({ scripts: { run: 'tsx src/orchestrator.ts' }, dependencies: { '@daytona/sdk': '1' } }),
    'target-app/package.json': pkg({ scripts: { start: 'node server.js' }, dependencies: { express: '4' } }),
    'target-app/doom.json': pkg({ health: '/health', env: { DB_PATH: 'x.sqlite' } }),
    'target-app/server.js': "app.listen(Number(process.env.PORT || 3000))",
  }));
  assert.equal(s.dir, 'target-app');
  assert.equal(s.framework, 'express');
  assert.equal(s.start, 'npm start');
  assert.equal(s.health, '/health');
  assert.equal(s.env.DB_PATH, 'x.sqlite');
  assert.equal(s.port, 3000);
  assert.equal(s.build, undefined);
});

test('Next.js with pnpm: builds before start, production env', () => {
  const s = detectStack(tree({
    'package.json': pkg({ scripts: { dev: 'next dev', build: 'next build', start: 'next start' }, dependencies: { next: '15', react: '19' } }),
  }, ['pnpm-lock.yaml']));
  assert.equal(s.pm, 'pnpm');
  assert.equal(s.framework, 'next');
  assert.equal(s.build, 'pnpm run build');
  assert.equal(s.start, 'pnpm run start');
  assert.equal(s.env.NODE_ENV, 'production');
});

test('Prisma app: generate + db push, seed, and .env from .env.example', () => {
  const s = detectStack(tree({
    'package.json': pkg({ scripts: { start: 'node index.js' }, dependencies: { express: '4', '@prisma/client': '5' }, devDependencies: { prisma: '5' }, prisma: { seed: 'node seed.js' } }),
    'prisma/schema.prisma': 'datasource db { provider = "sqlite" url = env("DATABASE_URL") }',
    '.env.example': 'DATABASE_URL="file:./dev.db"',
  }));
  assert.deepEqual(s.setup, ['cp .env.example .env', 'npx prisma generate', 'npx prisma db push --skip-generate', 'npx prisma db seed']);
});

test('hard-coded port is detected when the server ignores PORT', () => {
  const s = detectStack(tree({
    'package.json': pkg({ scripts: { start: 'node server.js' }, dependencies: { express: '4' } }),
    'server.js': 'app.listen(8080, () => {})',
  }));
  assert.equal(s.port, 8080);
  assert.equal(s.env.PORT, '8080');
});

test('only "dev" script: uses it and says so', () => {
  const s = detectStack(tree({ 'package.json': pkg({ scripts: { dev: 'node --watch server.js' }, dependencies: { fastify: '5' } }) }, ['yarn.lock']));
  assert.equal(s.start, 'yarn run dev');
  assert.equal(s.framework, 'fastify');
  assert.ok(s.notes.some((n) => n.includes('dev')));
});

test('front end on Supabase: clear BootError', () => {
  assert.throws(() => detectStack(tree({
    'package.json': pkg({ scripts: { dev: 'vite', build: 'vite build' }, dependencies: { react: '19', '@supabase/supabase-js': '2' }, devDependencies: { vite: '6' } }),
  })), (e: any) => e instanceof BootError && /hosted backend/.test(e.message) && /supabase/.test(e.message));
});

test('Python repo: clear BootError', () => {
  assert.throws(() => detectStack(tree({ 'requirements.txt': 'flask' })), /Python app/);
});

test('subdir override wins and must exist', () => {
  const t = tree({
    'package.json': pkg({ scripts: { start: 'node a.js' }, dependencies: { express: '4' } }),
    'api/package.json': pkg({ scripts: { start: 'node b.js' }, dependencies: { koa: '2' } }),
  });
  assert.equal(detectStack(t, { subdir: 'api' }).framework, 'koa');
  assert.throws(() => detectStack(t, { subdir: 'nope' }), BootError);
});

test('no start script: the file that listens is the entry; blank secrets are filled; migrate script runs', () => {
  const t: Tree = { files: ['package.json', 'src/server/server.js', '.example.env'], contents: {
    'package.json': JSON.stringify({ main: 'index.js', scripts: { migrate: 'knex migrate:latest' }, dependencies: { express: '4' } }),
    'src/server/server.js': 'const app = express();\napp.listen(PORT, () => {});', '.example.env': 'PORT=3000\nJWT_SECRET=\nSMTP_HOST=\n' } };
  const s = detectStack(t);
  assert.equal(s.start, 'node src/server/server.js');
  assert.deepEqual(s.setup, ['cp .example.env .env', 'npm run migrate']);
  assert.ok(s.env.JWT_SECRET); assert.equal(s.env.SMTP_HOST, undefined);
});

test('monorepo: workspace packages the app imports from dist are built first, dependencies first', () => {
  const s = detectStack(tree({
    'package.json': pkg({ packageManager: 'pnpm@9', scripts: { release: 'bumpp' } }),
    'pnpm-lock.yaml': '',
    'packages/crypto/package.json': pkg({ name: '@x/crypto', main: './dist/index.cjs', scripts: { build: 'unbuild' } }),
    'packages/lib/package.json': pkg({ name: '@x/lib', exports: { '.': { import: './dist/index.mjs' } }, scripts: { build: 'unbuild' }, dependencies: { '@x/crypto': 'workspace:*' } }),
    'packages/types/package.json': pkg({ name: '@x/types', main: './src/index.ts' }),
    'packages/app-client/package.json': pkg({ scripts: { dev: 'vite' }, devDependencies: { vite: '5' } }),
    'packages/app-server/package.json': pkg({ scripts: { dev: 'tsx src/index.ts' }, dependencies: { hono: '4', '@x/lib': 'workspace:*', '@x/types': 'workspace:*' } }),
    'packages/app-server/src/index.ts': "serve({ fetch: app.fetch, port: Number(process.env.PORT) })",
  }));
  assert.equal(s.dir, 'packages/app-server');
  assert.equal(s.framework, 'hono');
  assert.deepEqual(s.setup, ['cd ../crypto && pnpm run build', 'cd ../lib && pnpm run build']);
  assert.match(s.notes.join(' '), /built workspace packages first: @x\/crypto, @x\/lib/);
});

test('ready check uses the app\'s own ping route when it has one', () => {
  const s = detectStack(tree({
    'package.json': pkg({ scripts: { start: 'node server.js' }, dependencies: { hono: '4' } }),
    'server.js': "app.get('/api/ping', (c) => c.json({ ok: 1 })); serve({ port: Number(process.env.PORT) })",
    'server.test.js': "app.get('/healthz', h)",
  }));
  assert.equal(s.health, '/api/ping');
});
