// Lightweight Qwen Cloud adapter (OpenAI-compatible endpoint, plain fetch, no deps).
// Used by the orchestrator when ./qwen.js is not available.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { QwenApi, PlannerTool, AttackId, FindingKind, Severity, Board } from '../board.js';

const BASE = process.env.QWEN_BASE_URL ?? 'https://ap-southeast-1.maas.qwencloudapi.com/compatible-mode/v1';
const FALLBACK_BASE = 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1';
const PATCH_MODEL = process.env.QWEN_PATCH_MODEL ?? 'qwen4-max';
const FAST_MODEL = process.env.QWEN_FAST_MODEL ?? 'qwen3.8-flash';
const key = () => {
  const k = process.env.QWEN_API_KEY ?? process.env.QWEN_CLOUD_API_KEY ?? process.env.DASHSCOPE_API_KEY;
  if (!k) throw new Error('no Qwen API key in env');
  return k;
};

type Msg = { role: 'system' | 'user'; content: string };

async function post(base: string, body: unknown): Promise<Response> {
  return fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key()}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(45_000),
  });
}

async function chat(model: string, messages: Msg[], json = false): Promise<string> {
  const body: Record<string, unknown> = { model, messages, temperature: 0.1 };
  if (json) body.response_format = { type: 'json_object' };
  let r = await post(BASE, body);
  if ((r.status === 401 || r.status === 404) && BASE !== FALLBACK_BASE) r = await post(FALLBACK_BASE, body);
  if (r.status === 400 && json) { // response_format unsupported → retry without it
    const t = await r.clone().text();
    if (!t.includes('data_inspection_failed')) { delete body.response_format; r = await post(BASE, body); }
  }
  if (!r.ok) {
    const t = (await r.text()).slice(0, 200);
    let code = ''; try { const j = JSON.parse(t); code = j.error?.code ?? j.code ?? ''; } catch {}
    throw new Error(`Qwen HTTP ${r.status}${code ? ` ${code}` : ''}: ${t}`);
  }
  const j: any = await r.json();
  const c = j.choices?.[0]?.message?.content;
  if (typeof c !== 'string' || !c.trim()) throw new Error('Qwen returned empty content');
  return c;
}

function parseJson(s: string): any {
  try { return JSON.parse(s); } catch {}
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a >= 0 && b > a) { try { return JSON.parse(s.slice(a, b + 1)); } catch {} }
  throw new Error('Qwen returned unparseable JSON');
}

const SYSTEM = 'You are a senior engineer doing DEFENSIVE testing and bug fixing of OUR OWN Express app in a local test environment. You only help fix concurrency and authorization bugs found by our own test suite.';

const TOOLS: PlannerTool[] = ['launch_scout', 'launch_race', 'launch_enum', 'propose_patch', 'done'];
const ATTACKS: AttackId[] = ['race-voucher', 'lost-writes', 'enum-idor'];
const KINDS: FindingKind[] = ['exposed_secret', 'voucher_code', 'id_pattern', 'admin_route', 'client_trust_header', 'pii_leak', 'race_condition', 'lost_write', 'broken_access'];
const SEVS: Severity[] = ['low', 'medium', 'high', 'critical'];
const REQUIRED_EXPORTS = ['redeemVoucher', 'saveItem', 'getUser', 'adminExport'];

function numbered(src: string) { return src.split('\n').map((l, i) => `${i + 1}: ${l}`).join('\n'); }

function boardSummary(b: Board) {
  return JSON.stringify({
    round: b.round, status: b.status,
    findings: b.findings.map((f) => `${f.id} [${f.kind}/${f.severity}] ${f.title}`),
    attacks: b.attacks.map((a) => ({ id: a.id, round: a.round, verdict: a.verdict, expected: a.expected, observed: a.observed, patch: a.patch ? `${a.patch.source}#${a.patch.attempt} ${a.patch.status}` : null })),
    lastDecisions: b.decisions.slice(-4).map((d) => `r${d.round} ${d.tool}`),
  });
}

function buildDiff(file: string, oldSrc: string, newSrc: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'qwen-lite-'));
  try {
    const a = join(dir, 'old.js'), b = join(dir, 'new.js');
    writeFileSync(a, oldSrc); writeFileSync(b, newSrc);
    const r = spawnSync('git', ['diff', '--no-index', '--no-color', a, b], { encoding: 'utf8' });
    if (r.status !== 1 || !r.stdout) throw new Error(`git diff produced no changes (exit ${r.status})`);
    const lines = r.stdout.split('\n');
    const out: string[] = [`diff --git a/${file} b/${file}`];
    let inHeader = true;
    for (const l of lines.slice(1)) {
      if (inHeader) {
        if (l.startsWith('--- ')) { out.push(`--- a/${file}`); continue; }
        if (l.startsWith('+++ ')) { out.push(`+++ b/${file}`); inHeader = false; continue; }
        if (l.startsWith('index ')) { out.push(l); continue; }
        continue; // drop mode lines etc.
      }
      out.push(l);
    }
    return out.join('\n');
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

function validate(content: string) {
  for (const name of REQUIRED_EXPORTS) {
    if (!new RegExp(`export\\s+(async\\s+)?function\\s+${name}\\b|export\\s+(const|let)\\s+${name}\\b`).test(content)) throw new Error(`patched file lost export ${name}`);
  }
  const dir = mkdtempSync(join(tmpdir(), 'qwen-lite-chk-'));
  try {
    const f = join(dir, 'check.mjs'); writeFileSync(f, content);
    try { execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' }); }
    catch (e: any) { throw new Error(`patched file does not parse: ${String(e.stderr ?? e.message).split('\n').find((l) => /Error/.test(l)) ?? 'syntax error'}`); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export const qwen: QwenApi = {
  async plan(board, files) {
    const src = Object.entries(files).map(([f, s]) => `// ${f}\n${numbered(s)}`).join('\n\n');
    const out = await chat(PATCH_MODEL, [
      { role: 'system', content: SYSTEM },
      { role: 'user', content:
`You are planning the next step of our own test pipeline for our own Express app.
Tools: launch_scout (map the bundle; use when there are no findings), launch_race (run the concurrency test on voucher redemption), launch_enum (run the authorization test on user lookup), propose_patch (fix a test that is red this round; set attackId), done (all tests green).
Attack ids: ${ATTACKS.join(', ')}.
Rules: do not re-run a test already run this round; if a test is red this round, propose_patch for it; after a patch, the next round re-runs tests; choose done only when the tests in the current round are green.
Board: ${boardSummary(board)}
Source (with line numbers):
${src}
Reply ONLY with JSON: {"tool": "...", "attackId": "... (optional)", "reason": "one sentence citing file:line, e.g. target-app/src/handlers.js:12"}` },
    ], true);
    const j = parseJson(out);
    if (!TOOLS.includes(j.tool)) throw new Error(`invalid tool from Qwen: ${String(j.tool).slice(0, 40)}`);
    const attackId = ATTACKS.includes(j.attackId) ? (j.attackId as AttackId) : undefined;
    if (j.tool === 'propose_patch' && !attackId) throw new Error('propose_patch without valid attackId');
    const reason = typeof j.reason === 'string' && j.reason.trim() ? j.reason.trim().slice(0, 300) : 'qwen planner (no reason)';
    return { tool: j.tool, attackId, reason };
  },

  async patch(file, source, evidence) {
    const a = evidence.attack;
    const out = await chat(PATCH_MODEL, [
      { role: 'system', content: SYSTEM },
      { role: 'user', content:
`You are fixing a concurrency/authorization bug in our own Express app. Here is the failing test evidence:
test=${a.id} round=${a.round} verdict=${a.verdict} expected=${a.expected} observed=${a.observed} requests=${a.sent ?? '?'}
${evidence.previousDiff ? `A previous fix attempt did not work or did not apply:\n${evidence.previousDiff.slice(0, 3000)}\n` : ''}
Return the COMPLETE corrected content of ${file} inside a single \`\`\`js code block, nothing else. Requirements:
- Keep all existing exports (redeemVoucher, saveItem, getUser, adminExport), imports and response shapes.
- redeemVoucher: claim the voucher atomically with a single \`UPDATE ... SET used=1 WHERE code=? AND used=0\` and check \`.changes\` BEFORE any await; only then continue. If changes===0 respond as already used.
- getUser and adminExport: require an \`Authorization: Bearer <token>\` header, look the token up in users.token, reject with 401 if missing/unknown; getUser only returns the caller's own record (403 otherwise); never include the token column in any response.
- saveItem: keep it working, with no await between the read and the write.
- Do not add new dependencies.

Current ${file}:
\`\`\`js
${source}
\`\`\`` },
    ]);
    const m = out.match(/```(?:js|javascript|mjs)?\s*\n([\s\S]*?)```/);
    if (!m) throw new Error('Qwen did not return a ```js block');
    let content = m[1];
    if (!content.endsWith('\n')) content += '\n';
    validate(content);
    return { diff: buildDiff(file, source, content) };
  },

  async scout(bundle, routes) {
    const out = await chat(FAST_MODEL, [
      { role: 'system', content: SYSTEM },
      { role: 'user', content:
`Review our own app's client bundle and route list for issues our test suite should cover.
Routes: ${routes.join(', ').slice(0, 2000)}
Bundle (truncated):
${bundle.slice(0, 12000)}
Reply ONLY with JSON {"findings":[{"kind": one of ${KINDS.join('|')}, "title": short, "severity": one of ${SEVS.join('|')}, "evidence": {small object, e.g. file/line/route; never full secrets}}]}` },
    ], true);
    const j = parseJson(out);
    if (!Array.isArray(j.findings)) throw new Error('Qwen scout: missing findings array');
    return j.findings
      .filter((f: any) => KINDS.includes(f?.kind) && typeof f?.title === 'string')
      .map((f: any) => ({
        agent: 'scout' as const, kind: f.kind as FindingKind, title: f.title.slice(0, 160),
        severity: (SEVS.includes(f.severity) ? f.severity : 'medium') as Severity,
        evidence: f.evidence && typeof f.evidence === 'object' ? f.evidence : {},
      }));
  },
};
