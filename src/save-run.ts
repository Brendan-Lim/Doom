// Keep a finished run for the site: npm run save-run -- <run id> --title "Kutt" --about "URL shortener" [--star p1] [--id kutt]
//   [--void p3 --why "No PIN was set, so the app is open by design."]   a result Doom got wrong: marked not tested, with the reason, in the record and its log
//   [--demo 3 --pitch "100 guests, one gift" --bad "100 claims, 1 gift" --ok "one gift, one guest"]   make it demo 3 (takes the slot from the run that had it)
//   npm run save-run -- --refresh      re-render every saved report after a change to src/report.ts
// Copies the board and its report into web/runs/ and lists it in web/runs/index.json (first in the list = shown first).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isBug } from './board.js';
import { readBoard, renderReport } from './report.js';

const args = process.argv.slice(2), opt = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const web = fileURLToPath(new URL('../web/runs', import.meta.url));
if (args.includes('--refresh')) {
  for (const { id } of JSON.parse(readFileSync(join(web, 'index.json'), 'utf8'))) { writeFileSync(join(web, id, 'report.html'), renderReport(readBoard(join(web, id, 'board.json')))); console.log(`refreshed ${id}`); }
  process.exit(0);
}
const run = args.find((a) => !a.startsWith('--')); if (!run) { console.error('Which run? npm run save-run -- run_...'); process.exit(1); }
const b = readBoard(join('runs', run, 'board.json'));
if (b.status !== 'done' && b.status !== 'error') { console.error('That run has not finished.'); process.exit(1); }
if (b.repo.startsWith('/')) { console.error('That run used a folder on this computer. Save runs of public repos only.'); process.exit(1); }
const id = (opt('id') ?? b.repo.split('/').pop()!).toLowerCase().replace(/[^a-z0-9-]/g, '-');
// A result Doom got wrong is corrected in the open: the promise says so, and so does every log line about it.
const voids = args.flatMap((a, i) => (a === '--void' ? [args[i + 1]] : []));
if (voids.length && !opt('why')) { console.error('--void needs --why "the reason this result is wrong"'); process.exit(1); }
for (const v of voids) {
  const p = b.promises.find((x) => x.id === v); if (!p) { console.error(`No promise ${v} in that run.`); process.exit(1); }
  const tag = `(corrected after the run: ${opt('why')})`;
  p.status = 'untested'; (p as { corrected?: boolean }).corrected = true; p.note = `Not a bug. ${opt('why')} Doom got this one wrong; corrected by hand after the run.`;
  for (const e of b.events) if (e.msg.startsWith(`${v} `) && /BROKE|BROKEN|FIXED|fix \d+ applied/.test(e.msg) && !e.msg.includes('corrected after the run')) e.msg += ` ${tag}`;
}
if (voids.length) {
  const bugs = b.promises.filter(isBug).length, fixed = b.promises.filter((x) => x.status === 'fixed').length, last = [...b.events].reverse().find((e) => e.agent === 'orchestrator' && /bugs? proven|broke|nothing broke/i.test(e.msg));
  if (last) last.msg = `${bugs} bug${bugs === 1 ? '' : 's'} proven, ${fixed} fixed (after ${voids.length === 1 ? 'one result was' : `${voids.length} results were`} corrected by hand)`;
}
mkdirSync(join(web, id), { recursive: true });
writeFileSync(join(web, id, 'board.json'), JSON.stringify(b)); writeFileSync(join(web, id, 'report.html'), renderReport(b));
const index = join(web, 'index.json'), list: any[] = existsSync(index) ? JSON.parse(readFileSync(index, 'utf8')) : [];
const entry = { id, repo: b.repo, title: opt('title') ?? b.repo.split('/').pop(), about: opt('about'), star: opt('star') ?? b.promises.find(isBug)?.id, date: b.startedAt.slice(0, 10) };
const slot = Number(opt('demo'));
if (slot) {
  if (!(slot >= 1 && slot <= 3) || !opt('pitch') || !opt('bad') || !opt('ok')) { console.error('--demo needs a slot 1 to 3, and --pitch, --bad and --ok (the tile line and the scene\'s two captions).'); process.exit(1); }
  for (const x of list) if (x.demo?.slot === slot) delete x.demo;
  (entry as any).demo = { slot, pitch: opt('pitch'), bad: opt('bad'), ok: opt('ok') };
}
const at = list.findIndex((x) => x.id === id); if (at >= 0) list[at] = { ...list[at], ...JSON.parse(JSON.stringify(entry)) }; else list.push(entry);
writeFileSync(index, JSON.stringify(list, null, 2) + '\n'); console.log(`saved as web/runs/${id}`);
