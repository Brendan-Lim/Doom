import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { judge, settle, settleFix, leaks, type Reply } from '../src/engine/judge.js';
import { countSql, checkQuery, schemaOf } from '../src/engine/data.js';
import type { Recipe } from '../src/board.js';

const recipe = (over: Partial<Recipe> = {}): Recipe => ({ setup: [], perUser: [], fire: { method: 'POST', path: '/x' }, check: { by: 'sql', query: 'SELECT 1' }, max: 1, ...over });
const replies = (...s: number[]): Reply[] => s.map((status, k) => ({ i: k + 1, status, body: '{}' }));

test('limit: more winners than allowed is a break, whatever the app replied', () => {
  const v = judge('limit', recipe(), { mode: 'crowd', replies: replies(200, 200, 200, 409), before: 2, after: 5 });
  assert.deepEqual([v.observed, v.allowed, v.held, v.outcomes], [3, 1, false, 'yyyn']);
  assert.equal(judge('limit', recipe(), { mode: 'crowd', replies: replies(200, 409), before: 0, after: 1 }).held, true);
});

test('limit: nobody winning is not a pass', () => {
  const v = judge('limit', recipe(), { mode: 'crowd', replies: replies(401, 401), before: 0, after: 0 });
  assert.equal(v.held, null); assert.match(v.note!, /no request was accepted/);
  assert.match(judge('limit', recipe(), { mode: 'crowd', replies: replies(429, 429, 429), before: 0, after: 0 }).note!, /rate-limited/);
  assert.match(judge('limit', recipe(), { mode: 'crowd', replies: replies(200), before: 4, after: 4 }).note!, /the check counts 0/);
});

test('keep-all: only writes the app accepted can be lost', () => {
  assert.equal(judge('keep-all', recipe(), { mode: 'crowd', replies: replies(200, 200, 200), before: 0, after: 1 }).held, false);
  assert.equal(judge('keep-all', recipe(), { mode: 'crowd', replies: replies(200, 200, 503), before: 0, after: 2 }).held, true);
});

test('private: a reply counts only if a private field has a value', () => {
  const r = recipe({ max: 0, check: { by: 'responses', fields: ['email', 'phone'] } });
  const body = (b: object) => ({ i: 1, status: 200, body: JSON.stringify(b) });
  assert.equal(judge('private', r, { mode: 'crowd', replies: [body({ email: 'a@b.c' }), body({ name: 'x' })] }).observed, 1);
  assert.equal(judge('private', r, { mode: 'crowd', replies: replies(401, 403) }).held, true);
  assert.equal(leaks('{"email":null,"phone":""}', ['email', 'phone']), false);
});

test('settle: two breaks prove a bug, one break never does', () => {
  const t = (...h: (boolean | null)[]) => settle(h.map((held) => ({ held })));
  assert.equal(t(false), 'again'); assert.equal(t(false, false), 'broken');
  assert.equal(t(true, true), 'held'); assert.equal(t(false, true), 'again');
  assert.equal(t(true, false), 'again'); assert.equal(t(false, true, true), 'again'); assert.equal(t(false, true, true, false), 'broken');
  assert.equal(t(false, true, true, true, true, true), 'unproven');
  assert.equal(t(null, null), 'untested');
});

test('countSql: reads a copy, binds values, refuses anything but one SELECT', () => {
  const f = join(mkdtempSync(join(tmpdir(), 'doom-t-')), 'a.db');
  const db = new DatabaseSync(f); db.exec("CREATE TABLE seats(id INTEGER, who TEXT); INSERT INTO seats VALUES (7,'a'),(7,'b'),(8,'c')"); db.close();
  assert.equal(countSql([f], 'SELECT COUNT(*) FROM seats WHERE id = {{id}}', { id: 7 }), 2);
  assert.equal(countSql([f], "SELECT COUNT(*) FROM seats WHERE who = '{{w}}'", { w: "a' OR 1=1 --" }), 0);
  assert.equal(countSql([f], "SELECT COUNT(*) FROM seats WHERE who LIKE '{{w}}%' OR who = 'b'", { w: 'a' }), 2);
  assert.throws(() => countSql([f], 'DELETE FROM seats'), /not a SELECT/);
  assert.ok(checkQuery('SELECT 1; DROP TABLE seats')); assert.equal(checkQuery('SELECT COUNT(*) FROM seats;'), undefined);
  assert.throws(() => countSql([], 'SELECT 1'), /no SQLite file/);
  assert.match(schemaOf([f]), /CREATE TABLE seats.*3 rows at start/);
});

test('settleFix: a fix for a flaky bug has to hold as often as the proof took', () => {
  const t = (n: number, ...h: (boolean | null)[]) => settleFix(h.map((held) => ({ held })), n);
  assert.equal(t(2, true), 'again'); assert.equal(t(2, true, true), 'held'); assert.equal(t(4, true, true), 'again');
  assert.equal(t(4, true, true, true, true), 'held'); assert.equal(t(2, true, false), 'broken'); assert.equal(t(2, null, null), 'untested');
});
