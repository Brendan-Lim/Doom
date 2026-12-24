# Doom

**Your users will break it. Doom breaks it first.**

Paste a GitHub repo. Doom boots a private copy of the app, works out what the app promises its users ("one gift, one giver"), and sends 100 people at each promise in the same instant. When one breaks, Doom proves it, has Qwen write the fix, and sends the same crowd again until the fix holds.

There is no fixed checklist. Every repo gets its own break list, written from its own code.

Built at Daytona HackSprint SG, 19 Dec 2026, and extended since.

## The problem

You test your app with one user: yourself. Some bugs only exist when many people act at the same moment, so launch day finds them for you. Two people buy the same last seat. Fifty people save a note and one note survives. Most scanners send one request at a time, so they never see it.

- Starbucks gift cards, 2015: [two transfers at once doubled the money](https://sakurity.com/blog/2015/05/21/starbucks.html).
- [CVE-2025-48757](https://nvd.nist.gov/vuln/detail/CVE-2025-48757), 2025: weak access rules left data readable in 170+ AI-built apps.

## Results from real runs

Every number comes from a recorded run in a Daytona sandbox. Replay them on the site, or read the `board.json` behind each one.

| App | Promise | 100 at once | After the fix |
|---|---|---|---|
| [DumbBudget](https://github.com/DumbWareio/DumbBudget), an expense tracker | Every saved entry stays saved | 100 told "saved", 99 lost | all 100 kept |
| | Edits to different entries all stick | 100 told "saved", 99 lost | all 100 kept |
| [Wishlist](https://github.com/cmintey/wishlist), shared gift lists | One gift, one claimer | 100 guests claimed one gift | 1 |
| | One registry per person | 100 lists, 1 allowed | 1 |
| | Every added wish survives | held | |
| [Kutt](https://github.com/thedevs-network/kutt), a URL shortener | Only the first visitor becomes admin | 100 admins, 1 allowed | 1 |
| | One custom short URL, one link | 100 links on one address, 1 allowed | 1 |
| Doom's own test shop, bugs planted (an older run, 54 people) | One voucher, one redemption | 54 redemptions, 1 allowed | 1 |
| | Every saved note survives | 54 told "saved", 53 lost | all 54 kept |
| | Profiles stay private | 25 records read without logging in | 0 |

Records: [Wishlist](web/runs/wishlist/board.json), [DumbBudget](web/runs/dumbbudget/board.json), [Kutt](web/runs/kutt/board.json), [test shop](web/runs/test-shop/board.json). The fixes ran only in Doom's sandbox; they are not merged in those projects.

"Held" is not a guarantee. An earlier run with 54 people reported Kutt's short addresses as held. The next one sent 100 and set a link password, which makes the app wait longer before it saves, and all 100 got the same address, twice.

Doom can also be wrong the other way. When a recorded result turns out not to be a bug, it is marked "not tested" in the record, with the reason, and the log lines say it was corrected.

## What counts as a bug

1. The app does the right thing when people act **one at a time**.
2. It breaks with a **crowd** of 100. Two people can be enough to show a race; 100 makes a narrow gap easy to hit and the result easy to read.
3. It **breaks again** on another try.

Anything less is reported and never counted. "Nothing broke" and "can't run this, it needs X" are valid results. One exception: records that a stranger can read without logging in need no crowd, so Doom checks those twice instead.

A fix counts only if the app still works one person at a time and the same crowd fails to break it, at least as many times as it took to prove the bug. A fix that does not hold is taken out again.

## How it works

| Step | What happens | Code |
|---|---|---|
| 1. Boot | Clone, detect the stack, install, create the tables, start. One private Daytona sandbox per run. | [stack.ts](src/discover/stack.ts), [daytona.ts](src/sponsors/daytona.ts) |
| 2. Learn the app | Find the routes and their handlers. Qwen flash says what the app is for and which files matter. | [routes.ts](src/discover/routes.ts), [read.ts](src/engine/read.ts) |
| 3. Write the break list | Qwen max names up to five promises, then fills in a recipe for each: how to set up, what to send, what to count. | [promises.ts](src/engine/promises.ts) |
| 4. Send the crowd | 100 requests wait, each held at its last byte, and leave together. Doom then counts what happened in the app's own data. | [crowd.mjs](src/agents/crowd.mjs), [judge.ts](src/engine/judge.ts) |
| 5. Fix and prove | Qwen max writes a small patch. Doom applies it, restarts the app and sends the same crowd again. | [patch.ts](src/engine/patch.ts), [run.ts](src/engine/run.ts) |

**The model proposes, fixed code decides.** Qwen chooses what to test and writes fixes. The attack methods, the counting and the verdicts are plain code, so the same replies always give the same result.

There are three attack methods:

- **limit**: everyone goes for the same thing. At most N may win. (Seats, stock, coupons, votes.)
- **keep-all**: everyone saves something different. All of it must still be there. (Notes, expenses, counters.)
- **private**: a stranger asks for records without logging in. Nothing personal may come back.

The app's data is put back before every try. Counts come from the app's SQLite file (Doom opens a copy, read-only) or from the app's own API, not only from how often it said "OK".

## Run it

You need Node 22.15 or newer, a Daytona key and a Qwen Cloud key.

```bash
npm install
cp .env.example .env.local     # DAYTONA_API_KEY, QWEN_API_KEY, optional NOSANA_API_KEY

npm run site                   # the site with live runs: http://localhost:4600
npm run doom -- https://github.com/you/app --authorized     # or from the terminal
npm run local -- ../your-app   # no Daytona: a copy of a folder on this machine
npm test
```

Options: `--ref <branch|tag|sha>`, `--subdir apps/api` for a monorepo, `--open-pr` to send the fix as a pull request.

Each run writes `runs/<id>/`: `board.json` (the full record), `report.html` (one self-contained page to share) and `promises.json` (the break list).

`npm run site` starts runs only for a browser on the same computer. The `web/` folder hosted anywhere else replays the saved runs and never spends credits. The copy at [doom.brendanlim.work](https://doom.brendanlim.work) is updated from `main` after CI passes.

### Help Doom boot your app

Doom finds the app folder, package manager, build and start commands, port, migrations and example env file by itself. Override any of it with a `doom.json` in the repo root or the app folder:

```json
{ "dir": "apps/api", "start": "node dist/server.js", "build": "npm run build", "port": 8080,
  "health": "/healthz", "env": { "DATABASE_URL": "file:./doom.db" }, "setup": ["npx prisma db push"] }
```

Add `"promises"` from a run's `promises.json` to send the same crowd at the same promises every time, with no model involved.

### Open a pull request with the fix

```bash
npm run open-pr -- runs/<id>/board.json             # dry run: clone, apply, show the branch
npm run open-pr -- runs/<id>/board.json --open-pr   # push the branch and open the PR
```

The report page has the same button. It shows the text first and asks before it pushes. Only fixes that held are included, and nothing is merged.

### On every pull request

```yaml
# .github/workflows/doom.yml
on: [pull_request]
jobs:
  doom:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: Brendan-Lim/Doom@main
        with:
          subdir: apps/api        # optional
          qwen-api-key: ${{ secrets.QWEN_API_KEY }}   # optional, see below
```

The app runs in the CI job itself, no Daytona needed. Promises come from `doom.json` if it has them, else from Qwen if you pass a key, else from Doom's built-in rules. The check fails if a bug is proven; set `fail-on-red: false` to only report.

## Safety

- **Only a copy is attacked.** The crowd runs inside the sandbox, next to the app, and refuses any address that is not local.
- **Untrusted code stays in the sandbox.** Remote repos never run on your machine. No keys are put in the sandbox.
- **Outbound network is cut after install.** On accounts where Daytona sets its own network policy, Doom cannot change it and the report says so.
- **The model cannot run commands.** It returns JSON recipes and text edits. Doom checks both: only known attack methods, only routes of this app, only single `SELECT` queries, only edits to existing source files that still parse.
- **You confirm first.** On the command line, a repo that is not yours needs `--authorized`.

## Limits

- Node.js only: Express, Fastify, Koa, Hono, Next.js API routes and SvelteKit. NestJS apps boot, but Doom does not read their routes yet.
- Data in SQLite, JSON files or memory. Apps that need Postgres, MySQL, MongoDB, Redis or an outside account will not boot by themselves.
- A race depends on timing. "Held" means the crowd could not break it in this run, not that it never can.
- Doom tests its own attack after a fix. It does not run the app's test suite, so review before merging.
- The break list depends on the model. Two runs on the same repo can choose different promises. Save `promises.json` to pin them.

## Built with

- **[Daytona](https://www.daytona.io):** one sandbox per run, where the app is built, attacked, patched and restarted.
- **[Qwen Cloud](https://qwencloud.com):** `qwen3.8-flash` reads the app, `qwen4-max` writes the break list and the fixes.
- **[Nosana](https://nosana.com):** an open model gives a second opinion on whether leaked records hold personal data.
- **Alook:** the room where the team and its coding agents built the first version.

Node.js, TypeScript, [tsx](https://github.com/privatenumber/tsx) and [esbuild](https://esbuild.github.io). `target-app/` is a deliberately broken test shop: run it only in a sandbox. MIT licence.
