# Doom

**Doom finds the bugs your AI-built app only shows under real traffic, proves them, and patches them.**

Paste a GitHub repo. Doom boots a copy in a Daytona sandbox, scouts its client bundle, fires 54 synchronized requests at it, and records every hole on a live findings board. Qwen picks each next step and writes the patch. The same swarm re-runs until the board is green.

Built at Daytona HackSprint SG, 19 Dec 2026.

## The problem

An indie or student dev who ships an AI-built app tests it with one user: themselves. Race conditions and lost writes only appear when many people act at the same moment, so the app breaks on launch day and the same flaw is a security hole.

- [CVE-2025-48757](https://nvd.nist.gov/vuln/detail/CVE-2025-48757): weak row-level security exposed 170+ Lovable-built apps.
- Starbucks gift cards (2015): a race condition let the same balance transfer run twice.
- Scanners send one request at a time, so they cannot see concurrency bugs.

## Results from real runs today

| Measure | Before | After | Evidence |
|---|---|---|---|
| One-time voucher redemptions (54 concurrent requests) | 54 | 1 | [runs/daytona-qwen-1606/board.json](runs/daytona-qwen-1606/board.json) (Qwen-written patch) |
| User records readable without login | 25 | 0 | [runs/daytona-e2e-1549/board.json](runs/daytona-e2e-1549/board.json) |
| Full attack → patch → re-run loop, pre-warmed sandbox | | ~36–40 s | orchestrator logs |

Measured on our planted-bug test app (`target-app/`, Express + SQLite) running in a Daytona sandbox.

## How it works

```
GitHub repo URL
   │
Orchestrator (src/orchestrator.ts)  ──  findings board (src/board.ts) ── live view at :4000/
   ├─ Daytona: TARGET sandbox — clone, npm install, npm start, preview URL   (src/sponsors/daytona.ts)
   ├─ Scout — fetch the JS bundle → Qwen flash → findings (voucher code, ID pattern, admin route)
   ├─ Route discovery — read the repo source → endpoints ranked by concurrency/authz risk → attack targets   (src/discover/)
   ├─ Race swarm — 9 workers × 6 POSTs, all fired at the same START_AT       (src/agents/scripts.ts)
   ├─ Enumerator — walks /api/users/:id; Nosana judge checks the responses for PII
   └─ Qwen max — reads handler + evidence → full fixed file → diff → applied in the sandbox → restart → re-run
         │
   Proof report (src/report.ts) — one self-contained HTML page: before→after, the diff, the re-run
         │
   Open PR (src/pr.ts, --open-pr) — the fix on a doom/fix-* branch, evidence in the description

GitHub Action (action.yml) — the same run on every pull request, fails the check on an unfixed bug
```

- **Agents never talk to each other.** They return results to the orchestrator, which is the only writer of the board.
- **Route discovery is static and generic.** Doom reads the repo's source (never runs it to find routes) and lists the HTTP endpoints — Express/Fastify/Koa/Hono calls with router prefixes, and Next.js `app/` and `pages/api` routes — then ranks each by how much a test would tell us: a once-only write (`redeem`, `checkout`, `vote`) is a race target, a GET of a record by id with no auth is an enumeration target, a shared-resource save is a lost-write target. The attacks fire at the top-ranked routes and the patch edits their handler file. On the fixture this resolves to the same three routes, shown on the board.
- **The planner is Qwen.** After each step it gets the board and picks one tool (`launch_scout`, `launch_race`, `launch_enum`, `propose_patch`, `done`), with a reason that cites `file:line`. Its decisions are shown live.
- **Patch loop with recovery.** If the re-run is still red (including "over-fixed": 0 redemptions), the evidence and the previous diff go back to Qwen. After 2 failed Qwen attempts the orchestrator applies the reference fix in `target-app/fixed/` and labels it as such on the board.

| Claim | Code |
|---|---|
| Target boots in its own Daytona sandbox, patched and restarted in place | [src/sponsors/daytona.ts](src/sponsors/daytona.ts) `bootTarget`, `applyPatch`, `restart` |
| 54 requests fire at the same instant | [src/agents/scripts.ts](src/agents/scripts.ts) `RACE` (`START_AT` barrier) |
| Qwen plans, scouts and patches | [src/sponsors/qwen-lite.ts](src/sponsors/qwen-lite.ts) |
| Nosana judges responses for personal data | [src/sponsors/nosana.ts](src/sponsors/nosana.ts) |
| Findings board + live view | [src/board.ts](src/board.ts), [src/board-view.html](src/board-view.html) |

## Sponsors

- **Daytona:** every target app boots in its own sandbox from the repo (`git.clone`, `process.executeCommand`, sessions, `getPreviewLink`) and is patched and restarted in place.
- **Qwen Cloud:** `qwen4-max` plans the next step and writes the patch; `qwen3.8-flash` reads the client bundle.
- **Nosana:** an open model judges attack responses for leaked personal data, so that data is not sent to a third-party API.
- **Alook:** the team and our coding agents built this together in one shared room.

## Run it

```bash
npm install && (cd target-app && npm install)
cp .env.example .env.local   # DAYTONA_API_KEY, QWEN_API_KEY, NOSANA_API_KEY

npm run local                         # everything on this machine, no Daytona needed
npm run prewarm                       # boot a Daytona target, prints TARGET_ID (~70 s)
TARGET_ID=<id> npm run demo           # red → Qwen patch → green on Daytona (~40 s)
npm test                              # unit tests
```

Open http://localhost:4000/ for the live board (`/board` returns the JSON).

### Test your own repo

```bash
npm run demo -- https://github.com/you/your-app --authorized              # default branch
npm run demo -- https://github.com/you/your-app --ref feat/checkout       # a branch, tag or commit sha
npm run demo -- https://github.com/you/monorepo --subdir apps/api         # app in a subfolder
LOCAL=1 npm run run -- ../your-app --authorized                           # a folder on this machine
```

Doom reads the repo and decides how to boot it ([src/discover/stack.ts](src/discover/stack.ts)):

- **App folder:** the `package.json` with a `start` or `dev` script and a server framework (Express, Next.js, Fastify, Nest, Koa, Hono). Monorepos work.
- **Package manager:** from the lockfile (npm, pnpm, yarn, bun).
- **Setup:** copies `.env.example` to `.env`. For Prisma, runs `prisma generate` and then `migrate deploy` (or `db push`), plus the seed script if there is one.
- **Build and start:** runs `build` before `start` for Next.js, Nest and apps that start from `dist/`. Passes `PORT`, or uses the port the server hard-codes.
- **Up:** the app counts as up when it answers on `/` (or the `health` path) with any status below 500.

When a repo can't be booted (a Python app, a front end on Supabase, a failing build), the board says why instead of crashing.

Override any of this with a `doom.json` in the repo root or the app folder:

```json
{ "dir": "apps/api", "start": "node dist/server.js", "build": "npm run build", "port": 8080,
  "health": "/healthz", "env": { "DATABASE_URL": "file:./doom.db" }, "setup": ["npx prisma db push"] }
```

### Share the proof

Every run writes a self-contained `runs/<id>/report.html`: the headline verdict, each bug's before→after under synchronized traffic, the diff Qwen wrote, the round-by-round re-run, and how Doom booted the repo. No scripts, no external calls — one file to attach to a PR or send a teammate.

```bash
npm run report                        # the newest run → runs/<id>/report.html
npm run report -- runs/<id>/board.json --out report.html
```

While a run's board is served, the same report is at `http://localhost:4000/report`.

### Open a pull request with the fix

Doom can push the fixes it proved to a branch and open a PR on the repo, with the before→after evidence in the description:

```bash
npm run demo -- https://github.com/you/app --authorized --open-pr       # as part of a run
npm run open-pr -- runs/<id>/board.json --open-pr                        # from a finished run
npm run open-pr -- runs/<id>/board.json --dry-run                        # clone + apply locally, never push
```

Opening a PR writes to your repo, so it happens only with `--open-pr`; without it the command does a dry run. It clones the repo fresh, applies each proven fix on a `doom/fix-*` branch, and opens the PR with `gh` (uses your GitHub login). Only fixes Qwen actually wrote and that re-ran green are included — the reference fallback used by Doom's own fixture is never pushed. If a diff no longer applies to the current commit, that file is skipped and reported.

### Run Doom on every pull request

Add the GitHub Action and Doom tests each PR in CI — it boots the app in the runner, fires the concurrent traffic, and fails the check if a one-time action runs more than once or records are readable without login:

```yaml
# .github/workflows/doom.yml
on: [pull_request]
jobs:
  doom:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: Brendan-Lim/Doom@v1
        with:
          subdir: apps/api        # optional: the app folder in a monorepo
          fail-on-red: true        # set false to report without failing the build
```

The result is written to the job summary and the proof report is uploaded as an artifact. People keep a check that runs on every PR; they forget a tool they ran once.

### Safety

- **Scope gate.** Before anything boots, you confirm you own the repo or are authorized to test it (`--authorized`, `DOOM_AUTHORIZED=1`, or a y/N prompt). The answer is recorded on the board. Doom's own fixture needs no confirmation.
- **Sandbox only.** Doom sends traffic only to its own copy of the app: the Daytona preview URL, or localhost for `LOCAL=1`. It never targets a deployed site.
- **Untrusted code stays in the sandbox.** A pasted repo is cloned and run only inside Daytona, with no secrets mounted. Outbound network is blocked after `npm install` (or already restricted by the Daytona org policy; the board shows which). `LOCAL=1` refuses remote URLs.

## Limitations / not built yet

- **Attack traffic comes from the orchestrator, not from separate sandboxes.** On Daytona Tier 1, a sandbox cannot reach another sandbox's preview URL (TLS reset, confirmed with a fresh default sandbox). The design supports one sandbox per attacker (`WORKERS=daytona`) once that traffic is allowed.
- Node.js apps only. Boot detection is unit-tested across Express, Next.js, Fastify, Prisma and monorepo layouts; the end-to-end attack runs are on Express + SQLite.
- Dependency install scripts run before the egress block. They run inside the sandbox, but they do have network access at that point.
- The Qwen planner decides which checks to run, so some runs skip the records check in round 1.
- Route discovery is static regex/AST heuristics, not a full parser: dynamically mounted routers and non-literal paths can be missed. The request body for a discovered route is synthesised from the handler's `req.body`/schema usage; complex bodies may need a `doom.json` hint.
- The race/lost-write verdict uses the fixture's `/api/_truth` endpoint; on a repo without it, Doom falls back to counting successful responses. Reading the verdict straight from the app's database is the next step.
- The Nosana judge uses the managed Nosana inference endpoint unless `NOSANA_JUDGE_URL` points at a self-hosted job.
- `target-app/` is a deliberately vulnerable test fixture. Run it only in a sandbox.

## Built on

Node.js, TypeScript, [tsx](https://github.com/privatenumber/tsx), Express, SQLite (`node:sqlite`), [@daytona/sdk](https://www.npmjs.com/package/@daytona/sdk).
