// The run's board: the single record of what Doom did. The orchestrator is the ONLY writer.
// The site, the proof report and the pull request are all rendered from this file, live
// (runs/<run_id>/board.json grows during the run) or replayed later from the same JSON.
import { mkdirSync, writeFileSync } from 'node:fs';

/** How many people Doom sends at a promise at once. A race can show with 2; 100 makes narrow gaps easy to hit and the result easy to read. */
export const CROWD = 100;

export type AgentName = 'orchestrator' | 'reader' | 'crowd' | 'judge' | 'patch';

/** The attack methods are fixed code (src/agents/crowd.mjs). The model picks one per promise; it never writes one. */
export type AttackMethod =
  | 'limit'      // everyone takes the same limited thing at once: at most `max` may win
  | 'keep-all'   // everyone writes something different at once: every accepted write must survive
  | 'private';   // a stranger asks for records without logging in: none may come back

/** One HTTP request. Strings may hold {{i}} (user number, from 1), {{run}} (unique per try) and saved values. */
export interface Step {
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: unknown;
  form?: boolean;                    // send the body as a form instead of JSON
  save?: Record<string, string>;     // name → JSON path in the reply ("data.id"), "header.location" or "regex:..."
}

/** What counts as "the app said yes". Default: any 2xx. */
export interface Success { status?: number[]; includes?: string; excludes?: string }

/** How Doom counts what really happened, after the crowd. Read before and after; the difference is the result. */
export type Check =
  | { by: 'sql'; query: string }                      // one number from the app's own SQLite file
  | { by: 'http'; request: Step; count: string }      // JSON path to a number or a list in the app's reply
  | { by: 'responses'; fields?: string[] };           // count the app's yeses (private: replies that hold these fields)

export interface Recipe {
  setup: Step[];        // once, before the crowd (create the event, the poll, the product)
  perUser: Step[];      // once per person (register, log in). Cookies are kept per person.
  fire: Step;           // the request everybody sends
  success?: Success;
  check: Check;
  max: number;          // limit: how many may win · private: 0 · keep-all: not used
}

export type PromiseStatus =
  | 'listed' | 'testing'
  | 'held'              // the crowd could not break it
  | 'broken'            // fine one at a time, broke with a crowd, broke again on another try
  | 'fixed'             // was broken, holds after the patch
  | 'unproven'          // broke once but not twice: reported, never counted
  | 'not-crowd'         // fails even one at a time: not a crowd bug, so not counted
  | 'untested';         // Doom could not get a fair test to run; `note` says why

export interface Try {
  t: string; endT: string;
  stage: 'before' | 'after' | 'final';   // unpatched app · right after this promise's patch · last look, every patch in
  attempt?: number;                      // which patch attempt it followed
  mode: 'one-by-one' | 'crowd';
  sent: number; accepted: number;
  observed: number | null; allowed: number | null;
  held: boolean | null;                  // null: not a fair test (see note)
  outcomes: string;                      // one letter per request: y accepted · n refused · l rate limited · e error
  spreadMs?: number;                     // time between the first and the last request leaving
  note?: string;
}

export interface PatchInfo {
  files: string[];
  diff: string;               // unified diff, paths from the repo root
  why: string;                // the model's one-line explanation
  source: 'qwen';
  attempt: number;
  status: 'applied' | 'failed';
  t: string;
  error?: string;
}

export interface PromiseRecord {
  id: string;                 // p1, p2, ...
  title: string;              // "One seat, one owner"
  harm: string;               // "The same seat is sold twice"
  why: string;                // what in the code makes it worth testing
  attack: AttackMethod;
  route: string;              // "POST /api/bookings"
  file?: string; line?: number;
  source: 'qwen' | 'repo' | 'rules';   // written by Qwen · read from the repo's doom.json · Doom's built-in rules (no model key)
  status: PromiseStatus;
  note?: string;
  recipe: Recipe;
  tries: Try[];
  fixedBy?: string;           // another promise's patch already fixed this one
  patches: PatchInfo[];       // every attempt; the last one with status "applied" is the fix
}

export interface RouteInfo { method: string; path: string; file?: string; line?: number; score: number; reasons: string[] }

export interface AppInfo {     // how Doom booted the target (src/discover/stack.ts)
  dir: string; framework: string; pm: string; start: string; port: number;
  commit?: string; ref?: string;
  egress: 'blocked' | 'restricted' | 'open';
  notes: string[];
  routes: RouteInfo[];
}

export interface AppStory { what: string; people: string; actions: string[] }  // what the reader understood

export type RunStatus = 'booting' | 'reading' | 'attacking' | 'patching' | 'checking' | 'done' | 'error';

export interface Board {
  version: 2;
  runId: string;
  repo: string;
  target: 'daytona' | 'local';
  scope?: { basis: 'fixture' | 'flag' | 'prompt' | 'site'; at: string }; // who confirmed the repo may be tested
  startedAt: string; updatedAt: string; endedAt?: string;
  status: RunStatus;
  error?: string;              // plain words: why Doom can't run this app
  crowd: number;               // people in the crowd
  app?: AppInfo;
  story?: AppStory;
  promises: PromiseRecord[];
  models?: { reader?: string; planner?: string; patch?: string };
  pullRequest?: { url?: string; branch: string; applied: string[]; failed: string[] };
  statusLog: { t: string; status: RunStatus }[];
  events: { t: string; agent: AgentName; msg: string }[];
}

export const now = () => new Date().toISOString();

export function newBoard(repo: string, o: { runId?: string; target?: Board['target']; crowd?: number } = {}): Board {
  const t = now();
  return {
    version: 2, runId: o.runId ?? `run_${t.replace(/[:.]/g, '-')}`, repo, target: o.target ?? 'daytona',
    startedAt: t, updatedAt: t, status: 'booting', crowd: o.crowd ?? CROWD,
    promises: [], statusLog: [{ t, status: 'booting' }], events: [],
  };
}

/** The patch that is in the app now, if any. */
export const fixOf = (p: PromiseRecord): PatchInfo | undefined =>
  p.status === 'fixed' ? [...p.patches].reverse().find((x) => x.status === 'applied') : undefined;

export const isBug = (p: PromiseRecord) => p.status === 'broken' || p.status === 'fixed';

export class BoardStore {
  constructor(public board: Board, private dir = `runs/${board.runId}`) { mkdirSync(this.dir, { recursive: true }); this.save(); }
  save() { this.board.updatedAt = now(); writeFileSync(`${this.dir}/board.json`, JSON.stringify(this.board, null, 2)); }
  log(agent: AgentName, msg: string) { this.board.events.push({ t: now(), agent, msg }); console.log(`[${agent}] ${msg}`); this.save(); }
  status(status: RunStatus) {
    if (this.board.status === status) return;
    this.board.status = status; this.board.statusLog.push({ t: now(), status });
    if (status === 'done' || status === 'error') this.board.endedAt = now();
    this.save();
  }
  set(p: Partial<Board>) { Object.assign(this.board, p); this.save(); }
  update(p: PromiseRecord, change: Partial<PromiseRecord> = {}) { Object.assign(p, change); this.save(); }
}

/** Correct results Doom got wrong, in the open: the promise, every log line that calls it a break or a fix, and the closing count all say so. */
export function voidPromises(b: Board, ids: string[], why: string): void {
  for (const id of ids) {
    const p = b.promises.find((x) => x.id === id); if (!p) continue;
    p.status = 'untested'; (p as { corrected?: boolean }).corrected = true;
    p.note = `Not a bug. ${why} Doom got this one wrong; corrected by hand after the run.`;
    for (const e of b.events) if (e.msg.startsWith(`${id} `) && /BROKE|FIXED|fix \d+ applied/.test(e.msg)) e.msg = `${id} [corrected after the run: ${why}] ${e.msg.slice(id.length + 1)}`;   // first, because the page shortens long lines
  }
  const bugs = b.promises.filter(isBug).length, fixed = b.promises.filter((x) => x.status === 'fixed').length;
  const last = [...b.events].reverse().find((e) => e.agent === 'orchestrator' && /bugs? proven|nothing broke/.test(e.msg));
  if (last) last.msg = `${bugs} bug${bugs === 1 ? '' : 's'} proven, ${fixed} fixed (after ${ids.length === 1 ? 'one result was' : `${ids.length} results were`} corrected by hand)`;
}
