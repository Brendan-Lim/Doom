// Stack detection: from a source-tree snapshot, decide how to boot the app.
// Pure (no I/O), so it is unit-tested and runs the same for Daytona and local targets.
// A repo can override any of it with doom.json (at the repo root or in the app folder).
import { posix } from 'node:path';

export interface Tree { files: string[]; contents: Record<string, string> }

export interface DoomConfig {
  dir?: string;               // app folder relative to the repo root
  install?: string;
  setup?: string[];           // run after install, before start (migrations, seed)
  build?: string;
  start?: string;
  port?: number;
  health?: string;            // path that answers once the app is up (default "/")
  env?: Record<string, string>;
  promises?: unknown[];       // a saved break list (runs/<id>/promises.json); used instead of asking the model
}

export type Framework = 'next' | 'svelte' | 'nest' | 'fastify' | 'express' | 'koa' | 'hono' | 'node';
export type PackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun';

export interface Stack {
  dir: string;                // '' = repo root
  pm: PackageManager;
  framework: Framework;
  install: string;
  setup: string[];
  build?: string;
  start: string;
  port: number;
  health: string;
  env: Record<string, string>;
  config: DoomConfig;         // doom.json as found (may be empty)
  notes: string[];            // decisions worth showing on the board
}

/** The app cannot be booted; `message` is shown on the board as is. */
export class BootError extends Error { constructor(message: string) { super(message); this.name = 'BootError'; } }

const SERVER_DEPS: [string, Framework][] = [
  ['next', 'next'], ['@sveltejs/kit', 'svelte'], ['@nestjs/core', 'nest'], ['fastify', 'fastify'], ['express', 'express'], ['koa', 'koa'], ['hono', 'hono'],
];
const FRONTEND_ONLY = ['vite', 'react-scripts', '@vitejs/plugin-react', 'parcel', 'astro'];
const HOSTED_BACKENDS = ['@supabase/supabase-js', 'firebase', 'convex', '@clerk/clerk-react', 'appwrite'];

const join = (dir: string, f: string) => (dir ? `${dir}/${f}` : f);
const parentOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');

function readJson(tree: Tree, path: string): any {
  const s = tree.contents[path];
  if (s == null) return undefined;
  try { return JSON.parse(s); } catch { throw new BootError(`${path} is not valid JSON.`); }
}

function deps(pkg: any): Record<string, string> {
  return { ...(pkg?.dependencies ?? {}), ...(pkg?.devDependencies ?? {}), ...(pkg?.optionalDependencies ?? {}) };
}

function frameworkOf(pkg: any): Framework {
  const d = deps(pkg);
  for (const [name, fw] of SERVER_DEPS) if (d[name]) return fw;
  return 'node';
}

/** No start script: the file that calls listen(), or package.json "main". */
function entryFile(tree: Tree, dir: string, pkg: any): string | undefined {
  const inDir = Object.keys(tree.contents).filter((f) => (!dir || f.startsWith(dir + '/')) && /\.(m|c)?js$/.test(f) && !/(^|\/)(test|tests|public|static|examples?)\//.test(f));
  const rel = (f: string) => (dir ? f.slice(dir.length + 1) : f);
  if (pkg?.main && inDir.includes(join(dir, String(pkg.main).replace(/^\.\//, '')))) return String(pkg.main).replace(/^\.\//, '');
  const hit = inDir.filter((f) => /\.listen\(\s*[\w.{(]/.test(tree.contents[f])).sort((a, b) => a.split('/').length - b.split('/').length)[0];
  return hit && rel(hit);
}

/** Sibling packages of this repo that the app imports from their build output (a monorepo with
 *  "workspace:*" packages): their builds, dependencies first, each run in its own folder. */
function workspaceBuilds(tree: Tree, dir: string, pkg: any, pm: PackageManager): { cmds: string[]; names: string[] } {
  const local = new Map<string, { dir: string; pkg: any }>();
  for (const f of tree.files) {
    if (!(f === 'package.json' || f.endsWith('/package.json')) || /(^|\/)node_modules\//.test(f)) continue;
    const d = parentOf(f);
    if (d === dir) continue;
    let p: any; try { p = JSON.parse(tree.contents[f] ?? ''); } catch { continue; }
    if (p?.name) local.set(String(p.name), { dir: d, pkg: p });
  }
  const builtEntry = (p: any) => /(^|["/])(dist|build|out)\//.test(JSON.stringify([p.main, p.module, p.exports]));
  const cmds: string[] = [], names: string[] = [], seen = new Set<string>();
  const visit = (p: any) => {
    for (const name of Object.keys(deps(p))) {
      const w = local.get(name);
      if (!w || seen.has(name)) continue;
      seen.add(name);
      visit(w.pkg);
      if (w.pkg.scripts?.build && builtEntry(w.pkg)) {
        const rel = posix.relative(dir || '.', w.dir || '.') || '.';
        cmds.push(`cd ${rel} && ${pm === 'npm' ? 'npm' : pm} run build`);
        names.push(name);
      }
    }
  };
  visit(pkg);
  return { cmds, names };
}

/** Score a package.json folder as "the app to boot". Higher is better; <= 0 means not bootable. */
function score(tree: Tree, dir: string, pkg: any): number {
  const s = pkg?.scripts ?? {};
  if (!s.start && !s.dev) return frameworkOf(pkg) !== 'node' && entryFile(tree, dir, pkg) ? 1 : 0;
  let n = s.start ? 3 : 2;
  if (frameworkOf(pkg) !== 'node') n += 3;
  if (tree.contents[join(dir, 'doom.json')] != null) n += 10;
  if (dir === '') n += 1;
  if (/(^|\/)(docs?|examples?|test|tests|e2e|scripts)(\/|$)/.test(dir)) n -= 2;
  return n;
}

export function detectStack(tree: Tree, opts: { subdir?: string; port?: number } = {}): Stack {
  const rootCfg: DoomConfig = readJson(tree, 'doom.json') ?? {};
  const pkgDirs = tree.files.filter((f) => f === 'package.json' || f.endsWith('/package.json')).map(parentOf)
    .filter((d) => d.split('/').length <= 3 || d === '');

  let dir = opts.subdir ?? rootCfg.dir;
  if (dir != null) {
    dir = dir.replace(/^\.?\/+|\/+$/g, '');
    if (tree.contents[join(dir, 'package.json')] == null) throw new BootError(`No package.json in "${dir || '.'}".`);
  } else {
    if (!pkgDirs.length) {
      const other = [['requirements.txt', 'Python'], ['pyproject.toml', 'Python'], ['go.mod', 'Go'], ['Gemfile', 'Ruby'], ['Cargo.toml', 'Rust'], ['composer.json', 'PHP']]
        .find(([f]) => tree.files.includes(f));
      throw new BootError(other ? `This looks like a ${other[1]} app (${other[0]}). Doom boots Node.js apps only for now.` : 'No package.json found. Doom boots Node.js apps only for now.');
    }
    const ranked = pkgDirs.map((d) => ({ d, n: score(tree, d, readJson(tree, join(d, 'package.json'))) })).sort((a, b) => b.n - a.n);
    if (ranked[0].n <= 0) {
      const pkg = readJson(tree, join(ranked[0].d, 'package.json'));
      const d = deps(pkg);
      if (HOSTED_BACKENDS.some((x) => d[x])) throw new BootError(`No server to boot: the app is a front end on a hosted backend (${HOSTED_BACKENDS.filter((x) => d[x]).join(', ')}). Doom needs the API code in the repo.`);
      throw new BootError('No package.json with a "start" or "dev" script found.');
    }
    dir = ranked[0].d;
  }

  const cfg: DoomConfig = { ...rootCfg, ...(dir ? readJson(tree, join(dir, 'doom.json')) ?? {} : {}) };
  const pkg = readJson(tree, join(dir, 'package.json')) ?? {};
  const scripts: Record<string, string> = pkg.scripts ?? {};
  const d = deps(pkg);
  const notes: string[] = [];
  const extra: Record<string, string> = {};   // values Doom makes up for its copy
  const framework = frameworkOf(pkg);

  if (framework === 'node' && FRONTEND_ONLY.some((x) => d[x]) && !cfg.start) {
    const hosted = HOSTED_BACKENDS.filter((x) => d[x]);
    throw new BootError(hosted.length
      ? `The app is a front end on a hosted backend (${hosted.join(', ')}). Doom needs the API code in the repo.`
      : 'The app looks front-end only (no server framework). Doom needs an HTTP API to test.');
  }

  const has = (f: string) => tree.files.includes(join(dir!, f)) || tree.files.includes(f);
  const pm: PackageManager = has('pnpm-lock.yaml') ? 'pnpm' : has('yarn.lock') ? 'yarn' : has('bun.lockb') || has('bun.lock') ? 'bun' : 'npm';
  const run = (s: string) => (pm === 'npm' ? (s === 'start' ? 'npm start' : `npm run ${s}`) : `${pm} run ${s}`);
  const install = cfg.install ?? {
    npm: 'npm install --no-audit --no-fund',
    pnpm: 'corepack enable pnpm && pnpm install',
    yarn: 'corepack enable yarn && yarn install',
    bun: 'npx -y bun install',
  }[pm];

  // Prisma: generate the client and create the tables, or every query fails on boot.
  const setup = [...(cfg.setup ?? [])];
  const schema = [join(dir, 'prisma/schema.prisma'), 'prisma/schema.prisma'].find((f) => tree.contents[f] != null);
  if (!cfg.setup && schema && (d.prisma || d['@prisma/client'])) {
    const migrations = tree.files.some((f) => f.startsWith(join(dir!, 'prisma/migrations/')));
    const sqlite = /provider\s*=\s*"sqlite"/.test(tree.contents[schema]);
    if (sqlite && migrations) {
      // SQLite needs no engine: Doom runs the migration files itself and gives the app its own database.
      setup.push('npx prisma generate', `node "$DOOM_TOOLS/prisma-sqlite.mjs" ${dir && schema.startsWith(`${dir}/`) ? schema.slice(dir.length + 1) : schema}`);
      extra.PRISMA_SCHEMA_ENGINE_BINARY = '/usr/bin/true';
      if (!/url\s*=\s*"file:/.test(tree.contents[schema])) extra.DATABASE_URL = 'file:{{app}}/doom.db';
    } else setup.push('npx prisma generate', migrations ? 'npx prisma migrate deploy' : 'npx prisma db push --skip-generate');
    if (pkg.prisma?.seed || tree.files.some((f) => /^prisma\.config\.[cm]?[jt]s$/.test(f.slice(dir ? dir.length + 1 : 0)) && /\bseed\s*:/.test(tree.contents[f] ?? ''))) setup.push('npx prisma db seed');
    notes.push(`Prisma schema found: ${sqlite && migrations ? 'migrations applied' : migrations ? 'migrate deploy' : 'db push'} before start`);
  }

  // SvelteKit's generated config has to exist before anything reads tsconfig.json.
  if (!cfg.setup && framework === 'svelte') setup.unshift('npx svelte-kit sync');

  // Other migration tools: run the repo's own script, or the tables are missing.
  const migrate = !cfg.setup && !schema && ['migrate', 'db:migrate', 'migrate:latest', 'migration:run', 'migrations:run', 'db:push'].find((x) => scripts[x]);
  if (migrate) { setup.push(run(migrate)); notes.push(`"${migrate}" script before start`); }

  // .env.example → .env, so apps that read config at boot start with their own placeholder values.
  // A blank secret gets a made-up value: it only ever protects this throwaway copy.
  const example = ['.env.example', '.env.sample', '.example.env', '.env.template', 'example.env'].map((f) => join(dir!, f)).find((f) => tree.files.includes(f));
  if (example && !tree.files.includes(join(dir, '.env'))) {
    const name = example.split('/').pop()!;
    setup.unshift(`cp ${name} .env`);
    notes.push(`copied ${example} to .env`);
    const blank = [...(tree.contents[example] ?? '').matchAll(/^\s*([A-Z0-9_]*(?:SECRET|JWT|COOKIE|SESSION|ENCRYPTION|SALT)[A-Z0-9_]*)\s*=\s*(?:""|'')?\s*$/gm)].map((m) => m[1]);
    for (const k of blank) extra[k] = 'doom-throwaway-secret-0123456789abcdef';
    if (blank.length) notes.push(`made up a value for ${blank.join(', ')}`);
  }

  // A monorepo app that imports its sibling packages from their build output crashes on start until they are built.
  if (!cfg.setup) {
    const ws = workspaceBuilds(tree, dir, pkg, pm);
    if (ws.cmds.length) { setup.unshift(...ws.cmds); notes.push(`built workspace packages first: ${ws.names.join(', ')}`); }
  }

  let build = cfg.build;
  let start = cfg.start;
  if (!start) {
    if (scripts.start) {
      start = run('start');
      const needsBuild = framework === 'next' || framework === 'nest' || framework === 'svelte' || /\b(dist|build|out)\/|next start|\.next/.test(scripts.start);
      if (needsBuild && scripts.build && build === undefined) build = run('build');
    } else if (scripts.dev) {
      start = run('dev');
      notes.push('no "start" script: using "dev"');
    } else {
      const entry = entryFile(tree, dir, pkg);
      if (!entry) throw new BootError(`${join(dir, 'package.json')} has no "start" or "dev" script.`);
      start = `node ${entry}`; notes.push(`no "start" script: running ${entry}`);
    }
  }

  // Port: we pass PORT; if the server ignores it and hard-codes one, use that instead.
  let port = cfg.port ?? opts.port ?? 3000;
  if (!cfg.port) {
    const src = Object.entries(tree.contents).filter(([f]) => (!dir || f.startsWith(dir + '/')) && /\.(m|c)?[jt]s$/.test(f)).map(([, s]) => s);
    const readsPort = src.some((s) => /process\.env\.PORT\b|env\(['"]PORT/.test(s)) || framework === 'next';
    const fixed = src.map((s) => s.match(/\.listen\(\s*(\d{2,5})\s*[,)]/)?.[1]).find(Boolean);
    if (!readsPort && fixed) { port = Number(fixed); notes.push(`server listens on hard-coded port ${port}`); }
  }

  // Ready check: the app's own health or ping route when it has one. Its home page may need a
  // front-end build that a source checkout does not have, and then answers 500 on a server that is up.
  let health = cfg.health;
  if (!health) {
    const src = Object.entries(tree.contents).filter(([f]) => (!dir || f.startsWith(dir + '/')) && /\.(m|c)?[jt]s$/.test(f) && !/\.(test|spec)\.[cm]?[jt]s$/.test(f)).map(([, c]) => c);
    health = src.map((c) => c.match(/\.get\(\s*['"`]((?:\/api)?(?:\/v\d+)?\/(?:health|healthz|healthcheck|ping|readyz?))['"`]/)?.[1]).find(Boolean);
    if (health) notes.push(`ready check on ${health}`);
  }

  return {
    dir, pm, framework, install, setup, build, start, port,
    health: health ?? '/',
    env: { ...(build ? { NODE_ENV: 'production' } : {}), ...extra, ...(framework === 'svelte' ? { ORIGIN: `http://localhost:${port}` } : {}), ...(cfg.env ?? {}), PORT: String(port) },
    config: cfg, notes,
  };
}
