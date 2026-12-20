import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { discoverRoutes } from '../src/discover/routes.js';
import { rankRoutes } from '../src/discover/rank.js';
import type { Tree } from '../src/discover/stack.js';

const read = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('fixture: redeem ranks for race, getUser for enum, save for lost-write', () => {
  const tree: Tree = { files: [], contents: {
    'target-app/server.js': read('target-app/server.js'),
    'target-app/src/handlers.js': read('target-app/src/handlers.js'),
  } };
  tree.files = Object.keys(tree.contents);
  const ranked = rankRoutes(discoverRoutes(tree, 'target-app'));
  const by = (p: string) => ranked.find((r) => r.route.path === p)!;
  assert.ok(by('/api/vouchers/redeem').probes.includes('race'));
  assert.ok(by('/api/vouchers/redeem').reasons.some((r) => /check-then-act|once-only/.test(r)));
  assert.ok(by('/api/users/:id').probes.includes('enum'));
  assert.ok(by('/api/users/:id').reasons.some((r) => /no auth/.test(r)));
  assert.ok(by('/api/boards/save').probes.includes('lost-write'));
  // the redeem race (await gap) outranks a plain records read
  assert.ok(by('/api/vouchers/redeem').score >= by('/api/users/:id').score);
});

test('an authenticated GET of a record scores lower than an unauthenticated one', () => {
  const tree: Tree = { files: [], contents: {
    'a.js': "const app = express();\napp.get('/api/orders/:id', requireAuth, (req, res) => { const o = db.get(req.params.id); res.json(o); });",
    'b.js': "const app = express();\napp.get('/api/invoices/:id', (req, res) => { const o = db.get(req.params.id); res.json(o); });",
  } };
  tree.files = Object.keys(tree.contents);
  const ranked = rankRoutes(discoverRoutes(tree));
  const authed = ranked.find((r) => r.route.file === 'a.js')!;
  const open = ranked.find((r) => r.route.file === 'b.js')!;
  assert.ok(open.score > authed.score);
  assert.ok(authed.reasons.every((r) => !/no auth middleware/.test(r)));
});

test('a static GET with no id and no record noun gets no probe', () => {
  const tree: Tree = { files: [], contents: { 'a.js': "const app = express();\napp.get('/api/health', (req, res) => res.json({ ok: true }));" } };
  tree.files = Object.keys(tree.contents);
  assert.equal(rankRoutes(discoverRoutes(tree)).length, 0);
});
