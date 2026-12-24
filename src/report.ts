// The proof report: one finished run as ONE self-contained HTML page, in the site's look.
// No scripts, no outside requests, prints well: the file to attach to a PR or send to a team.
//   npm run report -- [runs/<id>/board.json] [--out report.html]      (default: the newest run)
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Board, PromiseRecord, Try } from './board.js';
import { STATUS, alone, crowdAfter, crowdBefore, egress, fixOf, fixer, gridCols, headline, isBug, metric, plainNote, repoName, s, squares, tally } from '../web/assets/words.js';

const esc = (v: unknown) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const asset = (f: string) => readFileSync(new URL(f, import.meta.url));
let font = ''; try { font = asset('./assets/archivo-doom.woff2').toString('base64'); } catch {}
let knight = ''; try { knight = asset('../web/assets/knight.svg').toString('utf8').replace(/<\?xml.*?\?>/, ''); } catch {}

// The site's pixel people as SVG symbols, so the page needs no script. Same art as web/assets/sprites.js.
const BODY = ['..hhh..', '.hhhhh.', '.hfffh.', '..fff..', '.ccccc.', 'f.ccc.f', '..ccc..', '..lll..', '.ll.ll.', '.k...k.'];
const LOOKS: Record<string, Record<string, string>> = {
  off: { h: '#0D4527', f: '#0D4527', c: '#0D4527', l: '#0D4527', k: '#0D4527' }, lost: { h: '#FF5A45', f: '#FF8B7A', c: '#FF5A45', l: '#D42F18', k: '#7A1A0C' },
  a: { h: '#23180F', f: '#F2C9A0', c: '#FFD35C', l: '#3D5F86', k: '#0D1A12' }, b: { h: '#6B3E1E', f: '#C98F62', c: '#7CC4F2', l: '#3D5F86', k: '#0D1A12' },
  c: { h: '#D9A441', f: '#E3AE82', c: '#F26B4E', l: '#3D5F86', k: '#0D1A12' }, d: { h: '#101820', f: '#8A5738', c: '#F7F2E6', l: '#3D5F86', k: '#0D1A12' }, e: { h: '#7A2B1D', f: '#F2C9A0', c: '#E58BC0', l: '#3D5F86', k: '#0D1A12' },
};
const symbols = () => `<svg width="0" height="0" style="position:absolute" aria-hidden="true">${Object.entries(LOOKS).map(([id, pal]) => `<symbol id="p-${id}" viewBox="0 0 7 10" shape-rendering="crispEdges">${BODY.flatMap((row, y) => [...row.matchAll(/([hfclk])\1*/g)].map((m) => `<rect x="${m.index}" y="${y}" width="${m[0].length}" height="1" fill="${pal[m[1]]}"/>`)).join('')}</symbol>`).join('')}</svg>`;

const where = (p: PromiseRecord) => (p.file ? `${p.file}${p.line ? `:${p.line}` : ''}` : '');
const num = (p: PromiseRecord, t: Try | undefined, none = '–') => { const m = metric(p, t); return m ? String(m.n) : none; };

/** One person per request. In colour: got through. Red: told yes, then lost. Dark: turned away. */
function people(p: PromiseRecord, t: Try | undefined) {
  const sq = squares(p, t); if (!sq) return '';
  const cols = gridCols(sq.length), rows = Math.ceil(sq.length / cols);
  return `<svg class="crowd" viewBox="-3 -3 ${cols * 9 + 4} ${rows * 12 + 4}" role="img" aria-label="${esc(metric(p, t)?.say ?? '')}"><rect x="-3" y="-3" width="${cols * 9 + 4}" height="${rows * 12 + 4}" fill="#1C7044"/>${[...sq].map((c, i) => `<use href="#p-${c === 'x' ? 'lost' : c === 'y' ? 'abcde'[(i * 7) % 5] : 'off'}" x="${(i % cols) * 9}" y="${Math.floor(i / cols) * 12}" width="7" height="10"/>`).join('')}</svg>`;
}

function diffHtml(diff: string) {
  return diff.trimEnd().split('\n').filter((l) => !/^(diff --git|index )/.test(l)).map((l) => {
    const c = /^(\+\+\+|---) /.test(l) ? 'h' : l[0] === '+' ? 'a' : l[0] === '-' ? 'd' : l.startsWith('@@') ? 'h' : '';
    return `<span class="${c}">${esc(l) || ' '}</span>`;
  }).join('');
}

function bug(b0: Board, p: PromiseRecord) {
  const b = crowdBefore(p), a = crowdAfter(p), one = alone(p), fix = fixOf(p), m = metric(p, b), tries = p.tries.filter((t) => t.stage === 'before' && t.mode === 'crowd');
  const broke = tries.filter((t) => t.held === false).length;
  return `<section class="bug"><div class="top"><h2>${esc(p.title)}</h2><span class="chip ${STATUS[p.status][0]}">${STATUS[p.status][1]}</span></div>
  <p class="lede">${esc(p.harm)}${/[.!?]$/.test(p.harm) ? '' : '.'}</p>
  <div class="ba"><figure>${people(p, b)}<figcaption><b class="bad">${num(p, b)}</b> before · ${esc(m?.say ?? '')}</figcaption></figure>
  ${p.status === 'fixed' && a ? `<span class="to">→</span><figure>${people(p, a)}<figcaption><b class="ok">${num(p, a)}</b> after · ${esc(metric(p, a)?.say ?? '')}</figcaption></figure>` : ''}</div>
  <dl><div><dt>Where</dt><dd><code>${esc(p.route)}</code>${where(p) ? `<br><code>${esc(where(p))}</code>` : ''}</dd></div>
  <div><dt>Why it breaks</dt><dd>${esc(p.why)}</dd></div>
  <div><dt>One at a time</dt><dd>${one ? `held: ${esc(metric(p, one)?.say ?? '')} (${s(one.sent, 'person', 'people')} in turn)` : 'not a crowd bug by nature: one stranger is enough'}</dd></div>
  <div><dt>With the crowd</dt><dd>broke ${broke} of ${s(tries.length, 'time')}${b?.spreadMs !== undefined ? `, ${b.sent} requests released within ${b.spreadMs} ms` : ''}</dd></div></dl>
  ${fixer(b0, p) ? `<h3>The fix</h3><p>The patch for "${esc(fixer(b0, p)!.title)}" fixes this one too. The same crowd was sent again and could not break it.</p>` : fix ? `<h3>The fix</h3><p>${esc(fix.why)}</p><p class="meta" style="margin-top:8px">Written by Qwen, attempt ${fix.attempt}. The same crowd was sent again ${s(p.tries.filter((t) => t.stage === 'after' && t.attempt === fix.attempt && t.mode === 'crowd').length, 'time')} and could not break it.</p><pre>${diffHtml(fix.diff)}</pre>`
    : p.patches.length ? `<h3>Not fixed</h3><p>${s(p.patches.length, 'attempt')}. Last problem: ${esc(p.patches[p.patches.length - 1].error ?? 'unknown')}</p>` : '<h3>Not fixed</h3><p>No model key was set, so Doom only proved the bug.</p>'}
  </section>`;
}

export function renderReport(b: Board): string {
  const h = headline(b), t = tally(b), bugs = b.promises.filter(isBug), app = b.app, date = new Date(b.startedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  const secs = b.endedAt ? Math.round((+new Date(b.endedAt) - +new Date(b.startedAt)) / 1000) : undefined;
  const first = bugs[0], m = first && metric(first, crowdBefore(first));
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Doom · Proof report · ${esc(repoName(b))}</title>
<style>
${font ? `@font-face{font-family:Doom;src:url(data:font/woff2;base64,${font}) format("woff2");font-weight:900}` : ''}
:root{--bg:#04190E;--sf:#072616;--ln:#236641;--hl:#15482B;--ink:#F3FFE9;--ink2:#CBE9D2;--ink3:#98C4A6;--lime:#B9FF5E;--bad:#FF5A45;--ok:#4DFF94;--warn:#FFD35C}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:400 16px/1.55 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:980px;margin:0 auto;padding:40px 28px 72px}code,pre,.m{font-family:ui-monospace,SFMono-Regular,Menlo,monospace}code{font-size:.9em;overflow-wrap:anywhere}
h1,h2{font-family:Doom,"Arial Narrow",Impact,sans-serif;font-weight:900;text-transform:uppercase;line-height:.92;letter-spacing:-.01em;margin:0;text-wrap:balance}
.brand{display:flex;gap:10px;align-items:center;font-weight:700;font-size:18px;margin-bottom:44px}.brand svg{width:28px;height:28px}.brand span{margin-left:auto;color:var(--ink3);font-weight:400;font-size:13px}
h1{font-size:clamp(46px,9vw,96px)}h1.ok{color:var(--ok)}h1.bad{color:var(--bad)}h2{font-size:clamp(30px,5vw,48px)}h3{margin:30px 0 6px;font-size:17px}
p{margin:0}.lede{color:var(--ink2);font-size:18px;margin-top:14px;max-width:60ch}.meta{color:var(--ink3);font-size:13.5px;margin-top:20px;overflow-wrap:anywhere}
.chip{display:inline-block;padding:3px 10px;font-size:13px;font-weight:650;white-space:nowrap;background:#0B321E;border:1px solid var(--ln);color:var(--ink2)}.chip.ok{color:var(--ok);background:#0C4627;border-color:#2A8A52}.chip.bad{color:#FF8B7A;background:#3B130F;border-color:#7A2A20}.chip.warn{color:var(--warn);background:#39320F;border-color:#6b5c1d}
.tw{overflow-x:auto;margin-top:44px}table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:13px 14px 13px 0;border-bottom:1px solid var(--hl);vertical-align:top}th{font-size:13px;color:var(--ink3);font-weight:600}td.n{font-size:20px;font-weight:700;white-space:nowrap}td small{display:block;color:var(--ink3);font-size:13.5px;overflow-wrap:anywhere}
.bug{margin-top:64px;padding-top:34px;border-top:6px solid var(--ln)}.top{display:flex;gap:16px;align-items:center;justify-content:space-between;flex-wrap:wrap}
.ba{display:flex;gap:26px;align-items:center;flex-wrap:wrap;margin:26px 0}figure{margin:0}.crowd{display:block;width:min(300px,100%);height:auto}
figcaption{margin-top:10px;color:var(--ink2);font-size:14.5px}figcaption b{font-size:26px;margin-right:4px}b.bad{color:var(--bad)}b.ok{color:var(--ok)}.to{font-size:28px;color:var(--ink3)}
dl{margin:0;display:grid;grid-template-columns:1fr 1fr;gap:0 32px}dl div{padding:12px 0;border-top:1px solid var(--hl)}dt{font-size:13px;color:var(--ink3)}dd{margin:2px 0 0;color:var(--ink2)}
pre{margin:14px 0 0;padding:12px 0;background:var(--sf);border:1px solid var(--hl);font-size:12.5px;line-height:1.65;overflow-x:auto}pre span{display:block;padding:0 16px;white-space:pre-wrap;overflow-wrap:anywhere;color:var(--ink2)}pre .a{background:#0e3d22;color:#C9F5DA}pre .d{background:#3a1712;color:#F3C2BD}pre .h{color:var(--ink3)}
footer{margin-top:64px;padding-top:18px;border-top:1px solid var(--hl);color:var(--ink3);font-size:13.5px}a{color:var(--lime)}
@media(max-width:640px){main{padding:26px 18px 56px}dl{grid-template-columns:1fr}.to{display:none}figure{width:100%}}
@media(max-width:480px){th:nth-child(2),td:nth-child(2){display:none}th,td{padding-right:9px}td.n{font-size:17px}}
@media print{:root{--bg:#fff;--sf:#f6f8f6;--ink:#111;--ink2:#222;--ink3:#555;--ok:#0a7a3a;--bad:#c22a14;--hl:#ccc;--ln:#999}.bug{break-inside:avoid}body{-webkit-print-color-adjust:exact;print-color-adjust:exact}pre .a{background:#e6f6ea;color:#111}pre .d{background:#fbe9e6;color:#111}}
</style></head><body>${bugs.length ? symbols() : ''}<main>
<div class="brand">${knight}doom<span>Proof report</span></div>
<h1 class="${h.tone}">${esc(h.text)}</h1>
${b.status === 'error' ? `<p class="lede">${esc((b.error ?? '').split('\n')[0])}</p>${(b.error ?? '').includes('\n') ? `<pre><span>${esc(b.error!.split('\n').slice(1).join('\n').trim())}</span></pre>` : ''}` : b.story ? `<p class="lede">${esc(b.story.what)}${first && m ? ` <b>${esc(first.title)}</b> was the first promise to go: ${esc(m.say)}.` : ''}</p>` : ''}
<p class="meta">${esc(repoName(b))}${app?.commit ? ` · commit ${esc(app.commit.slice(0, 7))}` : ''} · ${esc(date)}${secs ? ` · ${Math.floor(secs / 60)} min ${secs % 60} s` : ''}${b.pullRequest?.url ? ` · <a href="${esc(b.pullRequest.url)}">fix pull request</a>` : ''}</p>
${b.promises.length ? `<div class="tw"><table><thead><tr><th>What this app promises</th><th>One at a time</th><th>${b.crowd} at once</th><th>After the fix</th><th>Result</th></tr></thead><tbody>
${b.promises.map((p) => `<tr><td><b>${esc(p.title)}</b><small>${esc(p.status === 'untested' || p.status === 'not-crowd' || p.status === 'unproven' ? plainNote(p) : p.route)}</small></td><td>${p.attack === 'private' ? '–' : alone(p)?.held ? 'held' : alone(p)?.held === false ? 'broke' : '–'}</td><td class="n">${p.status === 'untested' ? '–' : `${num(p, crowdBefore(p))}<small>${esc(metric(p, crowdBefore(p))?.unit ?? '')}</small>`}</td><td class="n">${p.status === 'fixed' ? num(p, crowdAfter(p)) : '–'}</td><td><span class="chip ${STATUS[p.status][0]}">${STATUS[p.status][1]}</span></td></tr>`).join('\n')}
</tbody></table></div>` : ''}
${bugs.map((p) => bug(b, p)).join('\n')}
${app ? `<section class="bug"><h2>How it ran</h2><dl style="margin-top:22px">
<div><dt>Copy of the app</dt><dd>${b.target === 'daytona' ? 'Private Daytona sandbox' : 'A copied folder on this machine'}. ${esc(app.framework)}, started with <code>${esc(app.start)}</code></dd></div>
<div><dt>Outbound network</dt><dd>${esc(egress(b))}</dd></div>
<div><dt>Crowd</dt><dd>${b.crowd} requests, held at the last byte and released together. The app's data is reset before every try.${bugs.length ? ' In the pictures: in colour, got through. Red, told yes and then lost. Dark, turned away.' : ''}</dd></div>
<div><dt>Break list</dt><dd>${b.promises[0]?.source === 'qwen' ? `Written by Qwen (${esc(b.models?.planner)}) from this app's code` : b.promises[0]?.source === 'repo' ? "Read from the repo's doom.json" : 'Built-in rules, no model'}. Attack methods and verdicts are fixed code.</dd></div></dl></section>` : ''}
<footer>${bugs.length || t.held ? 'A bug counts only if the app is fine one person at a time, breaks with a crowd, and breaks again on another try. Records a stranger can read need no crowd: they are checked twice. ' : ''}Nothing was sent to a live site. Made by <a href="https://github.com/Brendan-Lim/Doom">Doom</a>, run ${esc(b.runId)}.</footer>
</main></body></html>`;
}

/** The same result in a few lines, for CI summaries and the terminal. */
export function markdownSummary(b: Board): string {
  const cell = (v: unknown) => String(v ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
  const out = [`### Doom: ${headline(b).text}`, '', `\`${repoName(b)}\`${b.app?.commit ? ` @ \`${b.app.commit.slice(0, 7)}\`` : ''}${b.story ? `. ${b.story.what}` : ''}`, ''];
  if (b.promises.length) out.push(`| Promise | Where | ${b.crowd} at once | After the fix | Result |`, '|---|---|---|---|---|',
    ...b.promises.map((p) => `| ${cell(p.title)} | \`${cell(where(p) || p.route)}\` | ${p.status === 'untested' ? '–' : cell(metric(p, crowdBefore(p))?.say ?? '–')} | ${cell(p.status === 'fixed' ? metric(p, crowdAfter(p))?.say : '–')} | ${STATUS[p.status][1]}${!isBug(p) && p.note ? ` (${cell(p.note)})` : ''} |`));
  if (b.error) out.push('', `> ${b.error.split('\n')[0]}`);
  if (b.pullRequest?.url) out.push('', `Fix pull request: ${b.pullRequest.url}`);
  return out.join('\n') + '\n';
}

export function newestBoard(dir = 'runs'): string | undefined {
  const at = (f: string) => { try { const st = statSync(f); return st.isFile() ? st.mtimeMs : 0; } catch { return 0; } };
  try { return readdirSync(dir).map((d) => `${dir}/${d}/board.json`).filter(at).sort((a, b) => at(b) - at(a)).find((f) => JSON.parse(readFileSync(f, 'utf8')).version === 2); } catch { return undefined; }
}
export function readBoard(file: string): Board {
  const b = JSON.parse(readFileSync(file, 'utf8')) as Board;
  if (b.version !== 2) throw new Error(`${file} is from an older Doom. Run it again to get a report.`);
  return b;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const args = process.argv.slice(2), i = args.indexOf('--out');
  const input = args.find((a) => a.endsWith('.json')) ?? newestBoard();
  if (!input) { console.error('No run found. Run Doom first, or pass a board.json.'); process.exit(1); }
  const out = i >= 0 ? args[i + 1] : join(dirname(input), 'report.html'), b = readBoard(input);
  writeFileSync(out, renderReport(b)); console.log(`${headline(b).text} → ${out}`);
}
