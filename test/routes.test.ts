import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { discoverRoutes, blockEnd } from '../src/discover/routes.js';
import type { Tree } from '../src/discover/stack.js';
import { readDraft } from '../src/engine/promises.js';

const t = (contents: Record<string, string>): Tree => ({ files: Object.keys(contents), contents });
const read = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('fixture: four routes, handlers resolved through `h = await import(...)`', () => {
  const tree = t({
    'target-app/server.js': read('target-app/server.js'),
    'target-app/src/handlers.js': read('target-app/src/handlers.js'),
    'target-app/fixed/handlers.js': read('target-app/fixed/handlers.js'),
    'target-app/public/app.js': read('target-app/public/app.js'),
  });
  const rs = discoverRoutes(tree, 'target-app');
  const redeem = rs.find((r) => r.path === '/api/vouchers/redeem')!;
  assert.equal(redeem.method, 'POST');
  assert.equal(redeem.handler?.file, 'target-app/src/handlers.js');
  assert.equal(redeem.handler?.name, 'redeemVoucher');
  assert.match(redeem.handler!.code, /UPDATE vouchers SET used = 1/);
  assert.ok(rs.some((r) => r.method === 'GET' && r.path === '/api/users/:id' && r.handler?.name === 'getUser'));
  assert.ok(!rs.some((r) => r.file.includes('public/')), 'client fetch calls are not routes');
});

test('express router mounted with a prefix, inline handlers', () => {
  const rs = discoverRoutes(t({
    'server.js': "import shop from './routes/shop.js';\nconst app = express();\napp.use('/api', shop);\napp.get('/health', (q, r) => { r.send('ok'); });",
    'routes/shop.js': "const r = express.Router();\nr.post('/tickets/:eventId/buy', requireJson, async (req, res) => {\n  const e = db.get();\n  if (e.stock <= 0) return res.status(409).end();\n});\nexport default r;",
  }));
  const buy = rs.find((r) => r.path === '/api/tickets/:eventId/buy')!;
  assert.equal(buy.file, 'routes/shop.js');
  assert.equal(buy.line, 2);
  assert.match(buy.handler!.code, /stock <= 0/);
  assert.ok(rs.some((r) => r.path === '/health'));
});

test('nested CommonJS routers, multi-line calls, wrapped handlers', () => {
  const rs = discoverRoutes(t({
    'server/server.js': "const routes = require('./routes');\nconst app = express();\napp.use('/api/v2', routes.api);\napp.use('/api', routes.api);",
    'server/routes/index.js': "module.exports = require('./routes');",
    'server/routes/routes.js': "const link = require('./link.routes');\nconst apiRouter = Router();\napiRouter.use('/links', link);\nmodule.exports = {\n  api: apiRouter,\n};",
    'server/routes/link.routes.js': "const link = require('../handlers/links.handler');\nconst router = Router();\nrouter.post(\n  '/',\n  cors(),\n  asyncHandler(auth.jwt),\n  asyncHandler(link.create)\n);\nmodule.exports = router;",
    'server/handlers/links.handler.js': 'async function create(req, res) {\n  return 1;\n}\nmodule.exports = { create };',
  }));
  assert.deepEqual(rs.map((r) => r.path), ['/api/v2/links', '/api/links']);
  assert.equal(rs[0].handler?.file, 'server/handlers/links.handler.js'); assert.equal(rs[0].line, 3);
});

test('a base path constant in front of the route, and router.route() chains', () => {
  const rs = discoverRoutes(t({ 'server.js': "const BASE_PATH = getBase();\nconst app = express();\napp.post(BASE_PATH + '/api/tx', auth, async (req, res) => { const m = /a(b|c)/.test(req.x); res.end(); });\napp.route('/x/:id').get(list).put((req, res) => { res.end(); });\nfunction list(req, res) { res.end(); }" }));
  assert.deepEqual(rs.map((r) => `${r.method} ${r.path}`), ['POST /api/tx', 'GET /x/:id', 'PUT /x/:id']);
  assert.ok(rs.every((r) => r.handler));
});

test('SvelteKit endpoints and form actions', () => {
  const rs = discoverRoutes(t({
    'src/routes/api/lists/[listId]/items/[itemId]/claims/+server.ts': 'export const PUT: RequestHandler = async ({ params }) => { return new Response(); };',
    'src/routes/login/+page.server.ts': 'export const actions: Actions = {\n    default: async ({ request }) => {\n        return {};\n    }\n};',
  }));
  assert.deepEqual(rs.map((r) => `${r.method} ${r.path}`), ['PUT /api/lists/:listId/items/:itemId/claims', 'POST /login']);
});

test('Next.js app router and pages/api', () => {
  const rs = discoverRoutes(t({
    'src/app/api/coupons/[code]/redeem/route.ts': 'export async function POST(req: Request, { params }) {\n  return Response.json({ ok: true });\n}',
    'app/(shop)/api/orders/route.ts': 'export const GET = async () => { return Response.json([]) }',
    'pages/api/users/[id].ts': "export default async function handler(req, res) {\n  if (req.method === 'GET') { res.json({}) }\n}",
  }));
  assert.ok(rs.some((r) => r.method === 'POST' && r.path === '/api/coupons/:code/redeem' && r.handler?.code.includes('Response.json')));
  assert.ok(rs.some((r) => r.method === 'GET' && r.path === '/api/orders'));
  assert.ok(rs.some((r) => r.method === 'GET' && r.path === '/api/users/:id'));
});

test('blockEnd skips braces inside strings, templates and comments', () => {
  const src = 'function f() { const s = "}"; const t = `${1}}`; // }\n /* } */ return 1; } tail';
  assert.equal(src.slice(0, blockEnd(src, 0)).endsWith('return 1; }'), true);
});

test('a recipe path with a hole is matched to the parameter route, not to a fixed page', () => {
  const routes = discoverRoutes(t({ 'a.js': "const app = express();\napp.get('/login', (q, r) => { r.end(); });\napp.get('/:id', (q, r) => { r.end(); });" }));
  const d = readDraft({ title: 'Every click counted', attack: 'limit', recipe: { setup: [{ method: 'GET', path: '/login', save: { code: 'c' } }], fire: { method: 'GET', path: '/{{code}}' }, check: { by: 'responses' }, max: 1 } }, routes);
  assert.equal(d.route, 'GET /:id');
});

test('routes declared in test files are not routes of the app', () => {
  const files = {
    'src/server.ts': "app.get('/api/ping', (c) => c.text('ok'))",
    'src/auth.middleware.test.ts': "app.get('/api/test', (c) => c.text('x'))",
    'tests/e2e.js': "app.post('/api/fake', h)",
  };
  const routes = discoverRoutes({ files: Object.keys(files), contents: files });
  assert.deepEqual(routes.map((r) => r.path), ['/api/ping']);
});
