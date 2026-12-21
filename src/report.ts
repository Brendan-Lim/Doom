// Shareable proof report: render a finished run's board into ONE self-contained HTML page.
// No polling, no external requests, print-friendly — the artifact you attach to a PR or send a team.
//   npm run report -- [runs/<id>/board.json] [--out report.html]
// Default input: the newest runs/*/board.json. Default output: report.html next to it.
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import type { Board, Attack, Finding, AttackId } from './board.js';

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

const INCIDENT: Record<string, string> = {
  'starbucks-2015': 'Starbucks gift cards, 2015 — a balance transfer ran twice under a race.',
  'optus-2022': 'Optus, 2022 — sequential IDs let records be read without login.',
  'concurrent-save': 'Concurrent saves — the last writer wins and other edits are lost.',
};
const TITLE: Record<string, string> = { 'race-voucher': 'One-time action ran more than once', 'enum-idor': 'Records readable without login', 'lost-writes': 'Concurrent saves lost' };
const UNIT: Record<string, string> = { 'race-voucher': 'times', 'enum-idor': 'records', 'lost-writes': 'saves' };

/** Group attacks by id, keeping the first (worst) and latest round. */
function byAttack(b: Board) {
  const ids = [...new Set(b.attacks.map((a) => a.id))];
  return ids.map((id) => {
    const rounds = b.attacks.filter((a) => a.id === id).sort((x, y) => x.round - y.round);
    return { id, first: rounds[0], last: rounds[rounds.length - 1], rounds };
  });
}

function verdictLine(b: Board) {
  const groups = byAttack(b);
  const greens = groups.filter((g) => g.last.verdict === 'green').length;
  const reds = groups.filter((g) => g.last.verdict === 'red').length;
  if (!groups.length) return { cls: 'none', text: 'No attacks ran.' };
  if (reds) return { cls: 'red', text: `${reds} of ${groups.length} still failing after patching.` };
  return { cls: 'green', text: `All ${greens} proven bugs fixed and re-verified.` };
}

function attackCard(g: { id: string; first: Attack; last: Attack; rounds: Attack[] }) {
  const unit = UNIT[g.id] ?? '';
  const fixed = g.first.verdict === 'red' && g.last.verdict === 'green';
  const before = g.first.observed ?? '—', after = g.last.observed ?? '—';
  const sent = g.first.sent ? `${g.first.sent} synchronized requests` : '';
  return `<div class="proof ${g.last.verdict}">
    <div class="proof-h"><span class="proof-t">${esc(TITLE[g.id] ?? g.id)}</span><span class="badge ${g.last.verdict}">${fixed ? 'FIXED' : g.last.verdict.toUpperCase()}</span></div>
    <div class="incident">${esc(INCIDENT[g.first.incident] ?? g.first.incident)}</div>
    <div class="ba">
      <div class="col"><div class="n red">${esc(before)}</div><div class="lbl">before · ${esc(unit)}</div></div>
      <div class="arrow">→</div>
      <div class="col"><div class="n green">${esc(after)}</div><div class="lbl">after · expected ${esc(g.last.expected)}</div></div>
    </div>
    ${sent ? `<div class="sub">${esc(sent)}</div>` : ''}
    <div class="sub rounds">${g.rounds.map((r) => `r${r.round}: ${esc(r.observed ?? '…')} ${r.verdict === 'green' ? '✓' : '✗'}`).join(' · ')}</div>
  </div>`;
}

function diffHtml(diff: string) {
  return esc(diff).split('\n').map((l) => {
    const c = l.startsWith('+') && !l.startsWith('+++') ? 'add' : l.startsWith('-') && !l.startsWith('---') ? 'del' : l.startsWith('@@') ? 'hunk' : '';
    return `<span class="${c}">${l || ' '}</span>`;
  }).join('\n');
}

function patchSection(b: Board) {
  const patches = b.attacks.map((a) => a.patch).filter((p): p is NonNullable<typeof p> => !!p && p.status === 'applied' && !!p.diff && !p.diff.startsWith('('));
  const refs = b.attacks.map((a) => a.patch).filter((p) => p?.diff?.startsWith('('));
  if (!patches.length && !refs.length) return '';
  return `<section><h2>The fix</h2>
    ${patches.map((p) => `<div class="patch"><div class="sub">${esc(p.file)} · ${esc(p.source)} patch, attempt ${p.attempt}</div><pre class="diff">${diffHtml(p.diff)}</pre></div>`).join('')}
    ${refs.map((p) => `<div class="sub">${esc(p!.file)}: ${esc(p!.diff)}</div>`).join('')}
  </section>`;
}

function findingRow(f: Finding) {
  const ev = Object.entries(f.evidence ?? {}).filter(([, v]) => v != null && v !== '').map(([k, v]) => `${esc(k)}: ${esc(typeof v === 'object' ? JSON.stringify(v) : v)}`).join(' · ');
  return `<li><span class="sev ${esc(f.severity)}">${esc(f.severity)}</span> <b>${esc(f.title)}</b><div class="sub">${esc(f.agent)} · ${ev.slice(0, 220)}</div></li>`;
}

/** Compact Markdown summary for CI step summaries and logs. */
export function markdownSummary(b: Board): string {
  const v = verdictLine(b);
  const rows = byAttack(b).map((g) => {
    const fixed = g.first.verdict === 'red' && g.last.verdict === 'green';
    const icon = g.last.verdict === 'green' ? (fixed ? '✅ fixed' : '✅') : '❌';
    return `| ${TITLE[g.id] ?? g.id} | ${g.first.observed ?? '—'} | ${g.last.observed ?? '—'} | ${g.last.expected} | ${icon} |`;
  });
  const out = [
    `### Doom — ${v.text}`, '',
    `Target: \`${b.repo}\`${b.app?.commit ? ` @ \`${b.app.commit.slice(0, 7)}\`` : ''}`, '',
    '| Bug | Before | After | Expected | Result |', '|---|---|---|---|---|', ...rows,
  ];
  if (b.error) out.push('', `> ⚠️ ${b.error}`);
  if (b.pullRequest?.url) out.push('', `Fix PR: ${b.pullRequest.url}`);
  return out.join('\n') + '\n';
}

export function renderReport(b: Board): string {
  const v = verdictLine(b);
  const groups = byAttack(b);
  const app = b.app;
  const date = (b.updatedAt || new Date().toISOString()).slice(0, 10);
  const routes = (app?.routes ?? []).filter((r) => r.probes.length);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Doom report · ${esc(b.repo)}</title>
<style>
  :root{--bg:#0A0F0B;--surface:#111A13;--line:#24332A;--brand:#1E6B3A;--brand2:#2F9E58;--steel:#8C9A93;--text:#E8EFEA;--red:#FF4A3D;--green:#3DFF8A;--amber:#F2B84B}
  *{box-sizing:border-box}
  body{margin:0;background:var(--bg);color:var(--text);font:15px/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
  .wrap{max-width:860px;margin:0 auto;padding:40px 24px 80px}
  header{display:flex;align-items:center;gap:12px;margin-bottom:8px}
  header h1{font-size:22px;margin:0;letter-spacing:.02em}
  .repo{color:var(--steel);font:13px ui-monospace,monospace;word-break:break-all}
  .headline{margin:22px 0 6px;font-size:28px;font-weight:700;letter-spacing:-.01em}
  .headline.green{color:var(--green)} .headline.red{color:var(--red)}
  .meta{color:var(--steel);font:13px ui-monospace,monospace;margin-bottom:28px}
  h2{font-size:12px;letter-spacing:.14em;text-transform:uppercase;color:var(--steel);margin:34px 0 14px}
  .proofs{display:grid;gap:14px;grid-template-columns:repeat(auto-fit,minmax(240px,1fr))}
  .proof{background:var(--surface);border:1px solid var(--line);border-radius:12px;padding:16px}
  .proof.green{border-color:color-mix(in srgb,var(--green) 40%,transparent)} .proof.red{border-color:color-mix(in srgb,var(--red) 40%,transparent)}
  .proof-h{display:flex;align-items:center;gap:10px;justify-content:space-between}
  .proof-t{font-weight:600}
  .badge{font:700 10px ui-monospace,monospace;letter-spacing:.08em;padding:3px 8px;border-radius:999px;border:1px solid var(--line);color:var(--steel)}
  .badge.green{color:var(--green);border-color:color-mix(in srgb,var(--green) 40%,transparent)} .badge.red{color:var(--red);border-color:color-mix(in srgb,var(--red) 40%,transparent)}
  .incident{color:var(--steel);font-size:13px;margin:8px 0 14px}
  .ba{display:flex;align-items:center;gap:14px}
  .ba .col{text-align:center;flex:1} .ba .n{font:700 40px/1 ui-monospace,monospace} .ba .n.red{color:var(--red)} .ba .n.green{color:var(--green)}
  .ba .arrow{color:var(--steel);font-size:24px} .lbl{color:var(--steel);font-size:11px;margin-top:4px;text-transform:uppercase;letter-spacing:.06em}
  .sub{color:var(--steel);font-size:12px} .rounds{margin-top:10px;font-family:ui-monospace,monospace}
  section{background:var(--surface);border:1px solid var(--line);border-radius:12px;padding:18px 20px;margin-top:14px}
  ul{list-style:none;margin:0;padding:0} li{padding:9px 0;border-bottom:1px solid var(--line)} li:last-child{border-bottom:0}
  .sev{font:600 10px ui-monospace,monospace;text-transform:uppercase;padding:2px 6px;border-radius:999px;border:1px solid var(--line);color:var(--steel)}
  .sev.critical{color:var(--red);border-color:color-mix(in srgb,var(--red) 40%,transparent)} .sev.high{color:var(--amber)}
  pre.diff{font:12px/1.5 ui-monospace,monospace;white-space:pre-wrap;overflow:auto;margin:10px 0 0;background:#0A0F0B;border:1px solid var(--line);border-radius:8px;padding:12px}
  .diff .add{color:var(--green)} .diff .del{color:var(--red)} .diff .hunk{color:var(--brand2)}
  .app{font:12px/1.6 ui-monospace,monospace;color:var(--steel)} .app b{color:var(--text)}
  table{width:100%;border-collapse:collapse;font:13px ui-monospace,monospace} td,th{text-align:left;padding:6px 8px;border-bottom:1px solid var(--line)} th{color:var(--steel);font-weight:600;font-size:11px;text-transform:uppercase;letter-spacing:.06em}
  .probe{color:var(--steel)} .probe.race{color:var(--red)} .probe.enum{color:var(--amber)} .probe.lost-write{color:var(--brand2)}
  footer{color:var(--steel);font-size:12px;margin-top:40px;text-align:center}
  a{color:var(--brand2)}
  @media print{body{background:#fff;color:#111}.proof,section{break-inside:avoid}}
</style></head><body><div class="wrap">
<header>
  <svg width="26" height="30" viewBox="0 0 30 34" aria-hidden="true"><path d="M15 1 28 6v12c0 8-6 13-13 15C8 31 2 26 2 18V6z" fill="#1E6B3A" stroke="#8C9A93" stroke-width="1.5"/><rect x="6" y="13" width="18" height="3" rx="1" fill="#0A0F0B"/><path d="M15 16v9" stroke="#0A0F0B" stroke-width="2"/></svg>
  <h1>Doom report</h1>
</header>
<div class="repo">${esc(b.repo)}${app?.commit ? ` · ${esc(app.commit.slice(0, 7))}` : ''}${app?.ref ? ` · ${esc(app.ref)}` : ''}</div>
<div class="headline ${v.cls}">${esc(v.text)}</div>
<div class="meta">${esc(date)} · run ${esc(b.runId)} · ${b.round} round${b.round === 1 ? '' : 's'}${b.pullRequest ? ` · <a href="${esc(b.pullRequest.url ?? '#')}">PR ${esc(b.pullRequest.branch)}</a>` : ''}</div>

${b.error ? `<section style="border-color:var(--red)"><b>Could not complete:</b> ${esc(b.error)}</section>` : ''}

<h2>What Doom proved</h2>
<div class="proofs">${groups.map(attackCard).join('') || '<div class="sub">No attacks ran.</div>'}</div>

${patchSection(b)}

<section><h2 style="margin-top:0">Findings</h2><ul>${b.findings.slice().reverse().map(findingRow).join('') || '<li class="sub">none</li>'}</ul></section>

${app ? `<section><h2 style="margin-top:0">How Doom booted it</h2>
  <div class="app"><b>${esc(app.framework)}</b> · ${esc(app.pm)} · start <b>${esc(app.start)}</b> on :${app.port} · ${esc({ blocked: 'network blocked', restricted: 'network restricted', open: 'network open' }[app.egress] ?? app.egress)}${app.notes?.length ? ' · ' + esc(app.notes.join('; ')) : ''}</div>
  ${routes.length ? `<table><thead><tr><th>Method</th><th>Route</th><th>Probe</th><th>Why</th></tr></thead><tbody>${routes.map((r) => `<tr><td>${esc(r.method)}</td><td>${esc(r.path)}${r.targetedBy ? ' ✓' : ''}</td><td>${r.probes.map((p) => `<span class="probe ${esc(p)}">${esc(p)}</span>`).join(' ')}</td><td class="sub">${esc((r.reasons ?? [])[0] ?? '')}</td></tr>`).join('')}</tbody></table>` : ''}
</section>` : ''}

<footer>Generated by <a href="https://github.com/Brendan-Lim/Doom">Doom</a> — it finds the bugs your AI-built app only shows under real traffic, proves them, and patches them.</footer>
</div></body></html>`;
}

function newestBoard(): string | undefined {
  try {
    return readdirSync('runs').map((d) => `runs/${d}/board.json`).filter((f) => { try { return statSync(f).isFile(); } catch { return false; } })
      .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
  } catch { return undefined; }
}

export function reportFromFile(input: string): { html: string; board: Board } {
  const board = JSON.parse(readFileSync(input, 'utf8')) as Board;
  return { html: renderReport(board), board };
}

// CLI
if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const outFlag = args.indexOf('--out');
  const out = outFlag >= 0 ? args[outFlag + 1] : undefined;
  const input = args.find((a) => a.endsWith('.json')) ?? newestBoard();
  if (!input) { console.error('No board.json found. Run an attack first, or pass a path.'); process.exit(1); }
  const { html, board } = reportFromFile(input);
  const outPath = out ?? join(dirname(input), 'report.html');
  writeFileSync(outPath, html);
  const bad = board.attacks.filter((a) => a.round === board.round && a.verdict === 'red').length;
  console.log(`report → ${outPath}  (${bad ? `${bad} still red` : 'all green'})`);
}
