import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { discoverRoutes } from '../src/discover/routes.js';
import { planRequest } from '../src/discover/request.js';
import type { Tree } from '../src/discover/stack.js';

const read = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('fixture redeem: body fields from req.body destructuring, voucher filled in', () => {
  const tree: Tree = { files: [], contents: { 'target-app/server.js': read('target-app/server.js'), 'target-app/src/handlers.js': read('target-app/src/handlers.js') } };
  tree.files = Object.keys(tree.contents);
  const redeem = discoverRoutes(tree, 'target-app').find((r) => r.path === '/api/vouchers/redeem')!;
  const plan = planRequest(redeem, { code: 'XMAS50' });
  assert.deepEqual(plan.bodyFields.sort(), ['code', 'userId']);
  assert.equal(plan.body!.code, 'XMAS50');
  assert.equal(plan.body!.userId, 1);
});

test('getUser: id param identified, path concretised', () => {
  const tree: Tree = { files: [], contents: { 'target-app/server.js': read('target-app/server.js'), 'target-app/src/handlers.js': read('target-app/src/handlers.js') } };
  tree.files = Object.keys(tree.contents);
  const get = discoverRoutes(tree, 'target-app').find((r) => r.path === '/api/users/:id')!;
  const plan = planRequest(get);
  assert.equal(plan.idParam, 'id');
  assert.equal(plan.path, '/api/users/1');
  assert.equal(plan.body, undefined);
});

test('zod schema fields and typed defaults', () => {
  const tree: Tree = { files: [], contents: { 'a.js': "const app = express();\napp.post('/api/signup', (req, res) => { const data = z.object({ email: z.string(), password: z.string(), quantity: z.number() }).parse(req.body); });" } };
  tree.files = Object.keys(tree.contents);
  const r = discoverRoutes(tree).find((x) => x.path === '/api/signup')!;
  const plan = planRequest(r);
  assert.equal(plan.body!.email, 'test@example.com');
  assert.equal(plan.body!.quantity, 1);
  assert.equal(typeof plan.body!.password, 'string');
});
