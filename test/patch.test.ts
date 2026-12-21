import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyEdits, diffOf, parseEdits, validate } from '../src/engine/patch.js';

const SRC = `import { db } from '../db.js';\nexport async function buy(req, res) {\n  const s = await db.stock();\n  if (s < 1) return res.status(409).end();\n  await db.take();\n  res.end();\n}\n`;
const tree = { files: ['src/buy.js'], contents: { 'src/buy.js': SRC } };
const reply = `WHY: the row is claimed in one write.\nFILE: src/buy.js\n<<<<<<< SEARCH\n  const s = await db.stock();\n  if (s < 1) return res.status(409).end();\n  await db.take();\n=======\n  if (!(await db.claim())) return res.status(409).end();\n>>>>>>> REPLACE\n`;

test('edits: parse, apply, and give a diff git can apply', () => {
  const { edits, why } = parseEdits(reply);
  assert.equal(why, 'the row is claimed in one write.'); assert.equal(edits.length, 1);
  const files = applyEdits(tree, edits), diff = diffOf(tree, files);
  const dir = mkdtempSync(join(tmpdir(), 'doom-t-')); mkdirSync(join(dir, 'src')); writeFileSync(join(dir, 'src/buy.js'), SRC);
  const r = spawnSync('git', ['apply', '-'], { cwd: dir, input: diff, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr); assert.equal(readFileSync(join(dir, 'src/buy.js'), 'utf8'), files['src/buy.js']);
});

test('edits: survive a lost indent, refuse an ambiguous or foreign target', () => {
  const ok = applyEdits(tree, [{ file: 'src/buy.js', search: 'await db.take();', replace: '  await db.claim();' }]);
  assert.match(ok['src/buy.js'], /claim/);
  assert.throws(() => applyEdits(tree, [{ file: 'src/buy.js', search: 'db', replace: 'x' }]), /exactly one/);
  assert.throws(() => applyEdits(tree, [{ file: '../x.js', search: 'a', replace: 'b' }]), /may not touch/);
  assert.throws(() => applyEdits(tree, [{ file: 'package.json', search: 'a', replace: 'b' }]), /may not touch/);
});

test('validate: refuses a file that does not parse or that lost an export', async () => {
  await assert.rejects(() => validate(tree, { 'src/buy.js': 'export function buy( {' }), /does not parse/);
  await assert.rejects(() => validate(tree, { 'src/buy.js': 'const a = 1;' }), /lost its export "buy"/);
  await validate(tree, { 'src/buy.js': SRC + '// fine\n' });
});

test('edits: two blocks under one FILE line, inside a code fence', () => {
  const { edits } = parseEdits('FILE: `src/buy.js`\n```js\n<<<<<<< SEARCH\na\n=======\nb\n>>>>>>> REPLACE\n\n<<<<<<< SEARCH\nc\n=======\n>>>>>>> REPLACE\n```');
  assert.deepEqual(edits, [{ file: 'src/buy.js', search: 'a', replace: 'b' }, { file: 'src/buy.js', search: 'c', replace: '' }]);
});
