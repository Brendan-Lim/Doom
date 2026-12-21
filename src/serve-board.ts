// Serve the live board view without running an attack: shows the newest runs/*/board.json
// (or BOARD_FILE=path). `npm run board`, then open http://localhost:4000/
import { createServer } from 'node:http';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { renderReport } from './report.js';

const port = Number(process.env.BOARD_PORT || 4000);
const latest = () => process.env.BOARD_FILE || readdirSync('runs')
  .map((d) => `runs/${d}/board.json`).filter((f) => { try { return statSync(f).isFile(); } catch { return false; } })
  .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*'); res.setHeader('Cache-Control', 'no-store');
  try {
    if (req.url?.startsWith('/board')) { res.setHeader('content-type', 'application/json'); res.end(readFileSync(latest())); }
    else if (req.url?.startsWith('/report')) { res.setHeader('content-type', 'text/html'); res.end(renderReport(JSON.parse(readFileSync(latest(), 'utf8')))); }
    else { res.setHeader('content-type', 'text/html'); res.end(readFileSync(new URL('./board-view.html', import.meta.url))); }
  } catch (e: any) { res.statusCode = 500; res.end(String(e.message)); }
}).listen(port, () => console.log(`board view http://localhost:${port}/ (newest run in runs/)`));
