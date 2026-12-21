// The site with live runs switched on: `npm run site`, then open http://localhost:4600.
// Serves web/ and starts real runs (one at a time) as child processes of this machine.
// Runs spend Daytona and Qwen credits, so only a browser on this computer can start one: the server
// listens on 127.0.0.1 and refuses the API to anything that came through a tunnel or another site.
// The same web/ folder hosted anywhere else has no API and simply replays the saved runs.
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createReadStream, existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Board } from './board.js';
import { collectPatches, openPullRequest, prBody } from './pr.js';
import { readBoard, renderReport } from './report.js';
import { hasModel } from './model/qwen.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const WEB = join(ROOT, 'web');
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ttf': 'font/ttf', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };
const RUN_ID = /^[\w-]{3,80}$/;

/** "you/app", "github.com/you/app/tree/main/api" or a full URL → { repo, ref, subdir }. Public GitHub only. */
export function readRepo(input: string): { repo: string; ref?: string; subdir?: string } | undefined {
  const s = input.trim().replace(/^git@github\.com:/, '').replace(/^(https?:\/\/)?(www\.)?github\.com\//i, '').replace(/[?#].*$/, '').replace(/\/+$/, '');
  const m = s.match(/^([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([\w.-]{1,100}?)(?:\.git)?(?:\/tree\/([\w.-]+)(?:\/([\w./-]+))?)?$/);
  if (!m || /^\.+$/.test(m[2]) || m[4]?.split('/').includes('..') || m[3]?.startsWith('-')) return undefined;
  return { repo: `https://github.com/${m[1]}/${m[2]}`, ...(m[3] ? { ref: m[3] } : {}), ...(m[4] ? { subdir: m[4] } : {}) };
}

/** Only this computer, asking from this site. */
export function isLocal(req: Pick<IncomingMessage, 'headers' | 'method'>, port: number): boolean {
  const hosts = [`localhost:${port}`, `127.0.0.1:${port}`];
  if (!hosts.includes(req.headers.host ?? '')) return false;
  if (['cf-connecting-ip', 'x-forwarded-for', 'x-forwarded-host', 'forwarded'].some((h) => req.headers[h])) return false;
  if (req.method === 'GET') return true;
  return hosts.some((h) => req.headers.origin === `http://${h}`) && /^application\/json/.test(req.headers['content-type'] ?? '');
}

export interface SiteOptions { port?: number; runsDir?: string; start?: (args: string[], env: NodeJS.ProcessEnv) => ChildProcess }

export function siteServer(o: SiteOptions = {}) {
  const port = o.port ?? Number(process.env.DOOM_SITE_PORT || 4600);
  const runs = o.runsDir ?? join(ROOT, 'runs');
  const start = o.start ?? ((args, env) => spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', 'tsx', join(ROOT, 'src/orchestrator.ts'), ...args], { cwd: ROOT, env, stdio: ['ignore', 'inherit', 'inherit'] }));
  let live: { id: string; proc: ChildProcess } | undefined;

  const file = (id: string) => [join(runs, id, 'board.json'), join(WEB, 'runs', id, 'board.json')].find(existsSync);
  const boardOf = (id: string): Board | undefined => { const f = file(id); try { return f ? readBoard(f) : undefined; } catch { return undefined; } };
  const json = (res: ServerResponse, code: number, body: unknown) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
  const body = async (req: IncomingMessage) => { let s = ''; for await (const c of req) { s += c; if (s.length > 10_000) throw new Error('too large'); } return JSON.parse(s || '{}'); };

  async function api(req: IncomingMessage, res: ServerResponse, path: string, q: URLSearchParams) {
    if (path === '/api/health') return json(res, 200, { live: true, running: live?.id ?? null, ready: Boolean(process.env.DAYTONA_API_KEY) && hasModel() });
    if (path === '/api/runs' && req.method === 'GET') {
      const list = existsSync(runs) ? readdirSync(runs).filter((d) => RUN_ID.test(d)).flatMap((d) => { const b = boardOf(d); return b ? [{ id: d, repo: b.repo, status: b.status, startedAt: b.startedAt }] : []; }) : [];
      return json(res, 200, list.sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, 50));
    }
    if (path === '/api/runs' && req.method === 'POST') {
      const want = readRepo(String((await body(req)).repo ?? ''));
      if (!want) return json(res, 400, { error: 'That is not a GitHub repo. Try github.com/you/app.' });
      if (live) return json(res, 409, { error: 'Doom is already breaking an app. One at a time.', id: live.id });
      if (!process.env.DAYTONA_API_KEY) return json(res, 503, { error: 'No Daytona key. Add DAYTONA_API_KEY to .env.local and restart the site.' });
      const id = `run_${new Date().toISOString().replace(/[:.]/g, '-')}`;
      const proc = start([want.repo, ...(want.ref ? ['--ref', want.ref] : []), ...(want.subdir ? ['--subdir', want.subdir] : [])], { ...process.env, DOOM_RUN_ID: id, DOOM_FROM_SITE: '1' });
      live = { id, proc }; proc.on('exit', () => { if (live?.id === id) live = undefined; }); proc.on('error', () => { if (live?.id === id) live = undefined; });
      return json(res, 201, { id });
    }
    const m = path.match(/^\/api\/runs\/([\w-]+)(?:\/(events|report|stop|pr))?$/);
    if (!m || !RUN_ID.test(m[1])) return json(res, 404, { error: 'Not found.' });
    const [, id, what] = m;
    if (what === 'stop' && req.method === 'POST') { if (live?.id === id) live.proc.kill('SIGTERM'); return json(res, 200, { ok: true }); }
    if (what === 'events') return events(req, res, id);
    const b = boardOf(id); if (!b) return json(res, 404, { error: 'No such run.' });
    if (!what) return json(res, 200, { ...b, own: existsSync(join(runs, id, 'board.json')) });
    if (what === 'report') {
      res.writeHead(200, { 'content-type': TYPES['.html'], 'cache-control': 'no-store', ...(q.get('download') ? { 'content-disposition': `attachment; filename="doom-report-${b.repo.split('/').pop()!.replace(/[^\w.-]/g, '')}.html"` } : {}) });
      return void res.end(renderReport(b));
    }
    if (what === 'pr' && req.method === 'POST') {
      if (!existsSync(join(runs, id, 'board.json'))) return json(res, 409, { error: 'This is a saved example. Run Doom on your own repo to open a pull request.' });
      const patches = collectPatches(b);
      if (!patches.length) return json(res, 409, { error: 'This run has no proven fix to send.' });
      if (b.pullRequest?.url) return json(res, 200, { url: b.pullRequest.url });
      if ((await body(req)).confirm !== true) return json(res, 200, { preview: prBody(b, patches), files: [...new Set(patches.flatMap((p) => p.files))] });
      try { const r = openPullRequest(b, patches, { ref: b.app?.ref, dryRun: false }); return json(res, 200, { url: r.url, failed: r.failed }); }
      catch (e: any) { return json(res, 502, { error: `GitHub refused: ${String(e.stderr || e.message).trim().split('\n').pop()!.slice(0, 200)}` }); }
    }
    return json(res, 404, { error: 'Not found.' });
  }

  /** Server-sent events: the whole board, every time it changes, until the run ends. */
  function events(req: IncomingMessage, res: ServerResponse, id: string) {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
    let seen = 0, quiet = 0;
    const tick = () => {
      const f = file(id); const at = f ? statSync(f).mtimeMs : 0;
      if (f && at !== seen) {
        let b: Board; try { b = JSON.parse(readFileSync(f, 'utf8')); } catch { return; }   // caught mid-write: next tick
        seen = at; quiet = 0; res.write(`data: ${JSON.stringify(b)}\n\n`);
        if (b.status === 'done' || b.status === 'error') { res.write('event: end\ndata: {}\n\n'); stop(); }
      } else if (live?.id !== id && ++quiet > 20) { res.write(`event: lost\ndata: {}\n\n`); stop(); }          // the process is gone without an ending
      else if (++quiet % 60 === 0) res.write(': still here\n\n');
    };
    const timer = setInterval(tick, 250); const stop = () => { clearInterval(timer); res.end(); };
    req.on('close', () => clearInterval(timer)); tick();
  }

  const server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x'); let path = '/';
    try { path = decodeURIComponent(u.pathname); } catch {}
    if (path.startsWith('/api/')) {
      if (!isLocal(req, (server.address() as any)?.port ?? port)) return json(res, 403, { error: 'Live runs start only on the computer Doom runs on.' });
      return void api(req, res, path, u.searchParams).catch((e) => { if (!res.headersSent) json(res, 400, { error: String(e.message ?? e) }); });
    }
    const f = resolve(WEB, `.${normalize(path.endsWith('/') ? `${path}index.html` : path)}`);
    if (!f.startsWith(WEB + '/') || !existsSync(f) || !statSync(f).isFile()) { res.writeHead(404, { 'content-type': 'text/plain' }); return void res.end('Not found'); }
    res.writeHead(200, { 'content-type': TYPES[extname(f)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
    createReadStream(f).pipe(res);
  });
  return { server, port, listen: () => new Promise<void>((r) => server.listen(port, '127.0.0.1', () => r())), running: () => live?.id, stopRun: () => live?.proc.kill('SIGTERM') };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const s = siteServer(); await s.listen();
  console.log(`Doom: http://localhost:${s.port}`);
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => { s.stopRun(); setTimeout(() => process.exit(0), s.running() ? 5000 : 0); });   // a live run removes its sandbox first
}
