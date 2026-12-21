// Keep a finished run for the site: npm run save-run -- <run id> --title "Kutt" --about "URL shortener" [--star p1] [--id kutt]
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
mkdirSync(join(web, id), { recursive: true });
writeFileSync(join(web, id, 'board.json'), JSON.stringify(b)); writeFileSync(join(web, id, 'report.html'), renderReport(b));
const index = join(web, 'index.json'), list: any[] = existsSync(index) ? JSON.parse(readFileSync(index, 'utf8')) : [];
const entry = { id, repo: b.repo, title: opt('title') ?? b.repo.split('/').pop(), about: opt('about'), star: opt('star') ?? b.promises.find(isBug)?.id, date: b.startedAt.slice(0, 10) };
const at = list.findIndex((x) => x.id === id); if (at >= 0) list[at] = { ...list[at], ...JSON.parse(JSON.stringify(entry)) }; else list.push(entry);
writeFileSync(index, JSON.stringify(list, null, 2) + '\n'); console.log(`saved as web/runs/${id}`);
