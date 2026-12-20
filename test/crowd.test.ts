import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
// @ts-ignore plain JS on purpose: the same file is uploaded into the sandbox
import { crowd, fill, pick } from '../src/agents/crowd.mjs';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function app(fn: (url: string) => Promise<void>) {
  let seats = 1; const notes: string[] = []; let wins = 0;
  const s = createServer(async (req, res) => {
    let raw = ''; for await (const c of req) raw += c;
    const json = (code: number, b: unknown, h = {}) => { res.writeHead(code, { 'content-type': 'application/json', ...h }); res.end(JSON.stringify(b)); };
    if (req.url === '/login') return json(200, { token: `t-${JSON.parse(raw).name}` }, { 'set-cookie': `sid=${JSON.parse(raw).name}; Path=/` });
    if (req.url === '/reset') { seats = 1; wins = 0; notes.length = 0; return json(200, { id: 7 }); }
    if (req.url === '/book/7') { if (!req.headers.cookie?.startsWith('sid=')) return json(401, {}); if (seats < 1) return json(409, {}); await sleep(5); seats--; wins++; return json(201, { ok: true }); }
    if (req.url === '/wins') return json(200, { data: { wins, notes } });
    json(404, {});
  }).listen(0);
  await new Promise((r) => s.once('listening', r));
  try { await fn(`http://localhost:${(s.address() as AddressInfo).port}`); } finally { s.close(); }
}
const recipe = {
  setup: [{ method: 'POST', path: '/reset', save: { seat: 'id' } }],
  perUser: [{ method: 'POST', path: '/login', body: { name: 'u{{i}}-{{run}}' }, save: { token: 'token' } }],
  fire: { method: 'POST', path: '/book/{{seat}}', headers: { Authorization: 'Bearer {{token}}' } },
  check: { by: 'http', request: { method: 'GET', path: '/wins' }, count: 'data.wins' }, max: 1,
};

test('fill keeps types for a whole-value hole and leaves unknown holes alone', () => {
  assert.deepEqual(fill({ a: '{{id}}', b: 'x-{{id}}', c: ['{{nope}}'] }, { id: 7 }), { a: 7, b: 'x-7', c: ['{{nope}}'] });
  assert.equal(pick({ data: { items: [{ id: 3 }] } }, 'data.items[0].id'), 3);
});

test('a crowd breaks a check-then-act booking; one at a time it holds', async () => {
  await app(async (url) => {
    for (const [mode, people] of [['one-by-one', 3], ['crowd', 20]] as const) {
      const p = await crowd({ phase: 'prepare', url, run: 'a', people, recipe });
      assert.equal(p.failed, undefined);
      assert.equal(p.state.people[1].vars.token, 't-u2-a');
      const f = await crowd({ phase: 'fire', url, mode, recipe, state: p.state });
      const wins = (await crowd({ phase: 'count', url, recipe, state: p.state })).value;
      assert.equal(f.replies.length, people);
      if (mode === 'crowd') assert.ok(wins > 1, `expected a double booking, got ${wins}`); else assert.equal(wins, 1);
    }
  });
});

test('a failed setup step reports the request and the reply', async () => {
  await app(async (url) => {
    const p = await crowd({ phase: 'prepare', url, run: 'a', people: 2, recipe: { ...recipe, setup: [{ method: 'POST', path: '/nope' }] } });
    assert.equal(p.failed.request, 'POST /nope'); assert.equal(p.failed.status, 404);
  });
});

test('the crowd refuses to leave this machine', async () => {
  await assert.rejects(() => crowd({ phase: 'count', url: 'https://example.com', recipe, state: {} }), /only attacks a local copy/);
});
