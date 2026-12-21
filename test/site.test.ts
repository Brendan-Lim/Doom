import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { request } from 'node:http';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { isLocal, readRepo, siteServer } from '../src/site.js';
import { board, voucher } from './fixture-board.js';

test('readRepo: the ways people paste a repo, and nothing that is not one', () => {
  for (const s of ['you/app', 'github.com/you/app', 'https://github.com/you/app.git', ' https://www.github.com/you/app/ ', 'git@github.com:you/app.git']) assert.equal(readRepo(s)?.repo, 'https://github.com/you/app', s);
  assert.deepEqual(readRepo('https://github.com/you/mono/tree/main/apps/api'), { repo: 'https://github.com/you/mono', ref: 'main', subdir: 'apps/api' });
  for (const s of ['', 'hello', 'https://gitlab.com/a/b', 'you/app; rm -rf /', '--ref/x', 'you/..', 'you/app/tree/main/../..', 'you/app/tree/--upload-pack']) assert.equal(readRepo(s), undefined, s);
});

test('isLocal: no tunnels, no other sites, no form posts', () => {
  const h = { host: 'localhost:4600', origin: 'http://localhost:4600', 'content-type': 'application/json' };
  assert.equal(isLocal({ method: 'POST', headers: h }, 4600), true);
  assert.equal(isLocal({ method: 'POST', headers: { ...h, origin: 'https://evil.example' } }, 4600), false);
  assert.equal(isLocal({ method: 'POST', headers: { ...h, 'content-type': 'text/plain' } }, 4600), false);
  assert.equal(isLocal({ method: 'GET', headers: { host: 'abc.trycloudflare.com' } }, 4600), false);
  assert.equal(isLocal({ method: 'GET', headers: { host: 'localhost:4600', 'cf-connecting-ip': '1.2.3.4' } }, 4600), false);
});

test('a run starts once, streams its board, gives a report; PRs ask first; files stay inside web/', async () => {
  process.env.DAYTONA_API_KEY ||= 'test';
  const runsDir = mkdtempSync(join(tmpdir(), 'doom-runs-')); const started: string[][] = []; const proc: any = Object.assign(new EventEmitter(), { kill: () => proc.emit('exit') });
  const s = siteServer({ port: 0, runsDir, start: (args, env) => { started.push(args); mkdirSync(join(runsDir, env.DOOM_RUN_ID!)); writeFileSync(join(runsDir, env.DOOM_RUN_ID!, 'board.json'), JSON.stringify(board(voucher))); return proc; } });
  await s.listen(); const port = (s.server.address() as AddressInfo).port, url = `http://localhost:${port}`;
  const post = (p: string, b: object) => fetch(url + p, { method: 'POST', headers: { 'content-type': 'application/json', origin: url }, body: JSON.stringify(b) });
  try {
    assert.equal((await post('/api/runs', { repo: 'nope' })).status, 400);
    const { id } = await (await post('/api/runs', { repo: 'you/app/tree/dev' })).json() as any;
    assert.deepEqual(started, [['https://github.com/you/app', '--ref', 'dev']]);
    assert.equal((await post('/api/runs', { repo: 'you/other' })).status, 409);
    const stream = await (await fetch(`${url}/api/runs/${id}/events`)).text();
    assert.match(stream, /^data: \{"version":2/); assert.match(stream, /event: end/);
    const rep = await fetch(`${url}/api/runs/${id}/report?download=1`);
    assert.match(rep.headers.get('content-disposition')!, /doom-report-app\.html/); assert.match(await rep.text(), /1 bug proven\. Fixed\./);
    assert.match((await (await post(`/api/runs/${id}/pr`, {})).json() as any).preview, /One code, one use/);
    assert.equal((await fetch(`${url}/assets/words.js`)).status, 200);
    const raw = await new Promise<number>((r) => request({ port, host: 'localhost', path: '/..%2f.env.local' }, (x) => { x.resume(); r(x.statusCode!); }).end());
    assert.equal(raw, 404);
  } finally { s.server.closeAllConnections(); s.server.close(); }
});
