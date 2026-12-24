// The whole engine on a tiny real app: boot a copy, plan, attack, patch, attack again. The model is faked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore, newBoard } from '../src/board.js';
import { runEngine } from '../src/engine/run.js';
import { localRunner } from '../src/runner.js';
import { repairRecipe, type Draft, type PlanInput } from '../src/engine/promises.js';

// A shop with one ticket (check, wait, write), a guest book that loses notes, and a counter that is fine.
const SERVER = `
const { createServer } = require('node:http'); const { readFile, writeFile } = require('node:fs/promises'); const { mkdirSync, existsSync, writeFileSync } = require('node:fs');
const table = {}; const app = { get: (p, h) => (table['GET ' + p] = h), post: (p, h) => (table['POST ' + p] = h) };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
mkdirSync('data', { recursive: true }); if (!existsSync('data/state.json')) writeFileSync('data/state.json', JSON.stringify({ sold: [], hits: 0 }));
const load = async () => JSON.parse(await readFile('data/state.json', 'utf8')); let sold = 0, hits = 0;
app.get('/', async (req, res) => { res.end('{}'); });
app.post('/tickets/buy', async (req, res) => {
  if (sold >= 1) { res.statusCode = 409; return res.end('{"error":"sold out"}'); }
  await sleep(20);
  sold++;
  res.end('{"ok":true}');
});
app.post('/hits/add', async (req, res) => { hits++; res.end('{"ok":true}'); });
app.get('/stats', async (req, res) => { res.end(JSON.stringify({ sold, hits })); });
createServer((req, res) => { req.resume(); req.on('end', () => (table[req.method + ' ' + req.url] ?? ((q, r) => { r.statusCode = 404; r.end('{}'); }))(req, res)); }).listen(process.env.PORT);
`;
const stats = (count: string) => ({ by: 'http', request: { method: 'GET', path: '/stats' }, count });
const PLAN = { promises: [
  { title: 'One ticket, one owner', harm: 'The ticket is sold many times', why: 'checks sold, waits, then counts', attack: 'limit', route: 'POST /tickets/buy', recipe: { fire: { method: 'POST', path: '/tickets/buy' }, check: stats('sold'), max: 1 } },
  { title: 'Every hit counts', harm: 'Hits vanish', why: 'adds in one step', attack: 'keep-all', route: 'POST /hits/add', recipe: { fire: { method: 'POST', path: '/hits/add' }, check: stats('hitz') } },
  { title: 'Nonsense', attack: 'limit', recipe: { fire: { method: 'POST', path: '/not/a/route' }, check: { by: 'responses' } } },
] };
const fix = (search: string, replace: string) => `WHY: the ticket is claimed before the wait.\nFILE: server.js\n<<<<<<< SEARCH\n${search}\n=======\n${replace}\n>>>>>>> REPLACE`;

test('engine: proves a race, repairs a bad recipe, throws away a fix that does not hold, keeps the one that does', { timeout: 120_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'doom-t-')), repo = join(dir, 'app'); mkdirSync(repo);
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'shop', scripts: { build: 'mkdir -p dist && cp server.js dist/server.js', start: 'node dist/server.js' } })   /* built: a reset must not bring the old build back */); writeFileSync(join(repo, 'server.js'), SERVER);
  let fixes = 0; const asked: string[] = [];
  const ask = async (m: { content: string }[]) => {
    const q = m[m.length - 1].content;
    if (q.startsWith('Read this app')) return '{"what":"A shop that sells one ticket.","people":"fans","actions":["buy a ticket"]}';
    if (q.startsWith('Write the break list')) return JSON.stringify(PLAN);
    if (q.startsWith('Write the test recipe') || q.startsWith('That recipe cannot')) return JSON.stringify({ promise: PLAN.promises.find((p) => m[1].content.includes(`"title": "${p.title}"`)) });
    if (q.startsWith('This test recipe')) { asked.push(q); return JSON.stringify({ promise: { ...PLAN.promises[1], recipe: { ...PLAN.promises[1].recipe, check: stats('hits') } } }); }
    return ++fixes === 1 ? fix('  await sleep(20);', '  await sleep(5);') : fix('  await sleep(20);\n  sold++;', '  sold++;\n  await sleep(20);');
  };
  process.env.TARGET_PORT = '3991';
  const r = localRunner(), store = new BoardStore(newBoard(repo, { target: 'local', crowd: 20 }), join(dir, 'run'));
  try {
    await r.boot(repo); store.set({ app: { dir: '', framework: 'node', pm: 'npm', start: 'npm start', port: 3991, egress: 'open', notes: [], routes: [] } });
    await runEngine(store, r, { ask, useModel: true });
  } finally { await r.teardown(); delete process.env.TARGET_PORT; }
  const [ticket, hits, ...rest] = store.board.promises;
  assert.equal(rest.length, 0); assert.equal(store.board.status, 'done');
  assert.equal(ticket.status, 'fixed'); assert.equal(ticket.file, 'server.js'); assert.equal(ticket.route, 'POST /tickets/buy');
  assert.deepEqual(ticket.patches.map((p) => p.status), ['failed', 'applied']); assert.match(ticket.patches[0].error!, /still breaks/);
  assert.match(ticket.patches[1].diff, /^-  await sleep\(20\);$/m);
  const before = ticket.tries.filter((t) => t.stage === 'before');
  assert.deepEqual(before.map((t) => [t.mode, t.held]), [['one-by-one', true], ['crowd', false], ['crowd', false]]); assert.equal(before[1].observed, 20);
  assert.equal(hits.status, 'held'); assert.match(asked[0], /"hitz" is not a number/); assert.ok(hits.tries.some((t) => t.stage === 'final' && t.held));
  assert.equal(readFileSync(join(repo, 'server.js'), 'utf8'), SERVER, 'your own files are never touched');
});

test('repair: a repaired recipe with a slip gets one correction; giving up is still an answer', async () => {
  const p = PLAN.promises[0] as unknown as Draft, o = { source: '', schema: '', routes: [{ method: 'POST', path: '/tickets/buy', file: 'server.js', line: 1 }], ranked: [], crowd: 20 } as unknown as PlanInput;
  const slip = { ...PLAN.promises[0], recipe: { ...PLAN.promises[0].recipe, fire: { method: 'POST', path: '/tickets/buy', body: { user: '{{userId}}' } } } };
  const said: string[] = [], replies = [slip, PLAN.promises[0]];
  const d = await repairRecipe(async (m) => { said.push(m[m.length - 1].content); return JSON.stringify({ promise: replies.shift() }); }, o, p, 'no', []);
  assert.equal(said.length, 2); assert.match(said[1], /\{\{userId\}\} is never saved/); assert.equal(d.route, 'POST /tickets/buy');
  await assert.rejects(repairRecipe(async () => '{"promise":null,"reason":"no way in"}', o, p, 'no', []), /no way in/);
});

test('a saved break list is used as it is: the model is never asked to write one', { timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'doom-t-')), repo = join(dir, 'app'); mkdirSync(repo);
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'shop', scripts: { start: 'node server.js' } })); writeFileSync(join(repo, 'server.js'), SERVER);
  const asked: string[] = [];
  process.env.TARGET_PORT = '3992';
  const r = localRunner(), store = new BoardStore(newBoard(repo, { target: 'local', crowd: 20 }), join(dir, 'run'));
  try {
    await r.boot(repo); store.set({ app: { dir: '', framework: 'node', pm: 'npm', start: 'npm start', port: 3992, egress: 'open', notes: [], routes: [] } });
    const hits = { ...PLAN.promises[1], recipe: { ...PLAN.promises[1].recipe, check: stats('hits') } };
    await runEngine(store, r, { promises: [hits], promisesFrom: 'run_old', useModel: true, ask: async (m) => { asked.push(m[m.length - 1].content); return '{"what":"A shop.","people":"fans","actions":["buy"]}'; } });
  } finally { await r.teardown(); delete process.env.TARGET_PORT; }
  assert.deepEqual(store.board.promises.map((p) => [p.title, p.status]), [['Every hit counts', 'held']]);
  assert.ok(!asked.some((q) => q.startsWith('Write'))); assert.ok(store.board.events.some((e) => e.msg === 'break list reused from run_old: 1'));
});
