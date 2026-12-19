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
   ├─ Race swarm — 9 workers × 6 POSTs, all fired at the same START_AT       (src/agents/scripts.ts)
   ├─ Enumerator — walks /api/users/:id; Nosana judge checks the responses for PII
   └─ Qwen max — reads handler + evidence → full fixed file → diff → applied in the sandbox → restart → re-run
```

- **Agents never talk to each other.** They return results to the orchestrator, which is the only writer of the board.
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
```

Open http://localhost:4000/ for the live board (`/board` returns the JSON).

## Limitations / not built yet

- **Attack traffic comes from the orchestrator, not from separate sandboxes.** On Daytona Tier 1, a sandbox cannot reach another sandbox's preview URL (TLS reset, confirmed with a fresh default sandbox). The design supports one sandbox per attacker (`WORKERS=daytona`) once that traffic is allowed.
- Only apps that boot with `npm start`; tested on Express + SQLite.
- The Qwen planner decides which checks to run, so some runs skip the records check in round 1.
- The Nosana judge uses the managed Nosana inference endpoint unless `NOSANA_JUDGE_URL` points at a self-hosted job.
- `target-app/` is a deliberately vulnerable test fixture. Run it only in a sandbox.

## Built on

Node.js, TypeScript, [tsx](https://github.com/privatenumber/tsx), Express, SQLite (`node:sqlite`), [@daytona/sdk](https://www.npmjs.com/package/@daytona/sdk).
