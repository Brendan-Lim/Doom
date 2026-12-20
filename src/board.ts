// The shared findings board. The orchestrator is the ONLY writer; agents return
// results to it. The dashboard polls GET /board (or reads runs/<run_id>/board.json).
import { mkdirSync, writeFileSync } from 'node:fs';

export type AgentName = 'orchestrator' | 'scout' | 'race' | 'enum' | 'judge' | 'planner' | 'patch';
export type AttackId = 'race-voucher' | 'lost-writes' | 'enum-idor';
export type Verdict = 'pending' | 'running' | 'red' | 'green' | 'error';
export type Severity = 'low' | 'medium' | 'high' | 'critical';
export type FindingKind =
  | 'exposed_secret' | 'voucher_code' | 'id_pattern' | 'admin_route' | 'client_trust_header'
  | 'pii_leak' | 'race_condition' | 'lost_write' | 'broken_access';

export interface Finding {
  id: string;                 // f1, f2, ...
  round: number;
  agent: AgentName;
  sandboxId?: string;
  kind: FindingKind;
  title: string;
  severity: Severity;
  evidence: Record<string, unknown>; // judge findings: counts + field names only, never raw PII
  consumes: string[];         // ids of findings this one used: draws the chain on the dashboard
  createdAt: string;
}

export interface PatchInfo {
  file: string;               // e.g. target-app/src/handlers.js
  diff: string;               // unified diff shown on screen
  source: 'qwen' | 'ast-grep' | 'reference';
  attempt: number;            // 1..3
  status: 'pending' | 'applied' | 'failed';
}

export interface Attack {
  id: AttackId;
  incident: 'starbucks-2015' | 'concurrent-save' | 'optus-2022';
  round: number;
  verdict: Verdict;
  expected: number;           // e.g. 1 redemption
  observed: number | null;    // e.g. 54 redemptions
  sent?: number;              // requests fired across all sandboxes
  sandboxes?: number;
  findingIds: string[];
  patch: PatchInfo | null;
}

export interface Decision {   // planner output, shown live
  t: string;
  round: number;
  tool: PlannerTool;
  reason: string;             // must cite file:line, e.g. "redeem reads then writes (src/handlers.js:12)"
}

export interface SandboxInfo {
  id: string;
  role: 'target' | 'scout' | 'attacker';
  state: 'creating' | 'ready' | 'firing' | 'done' | 'error' | 'deleted';
  previewUrl?: string;
}

export interface RouteInfo {    // a discovered endpoint and why it's worth testing (src/discover)
  method: string; path: string;
  handlerFile?: string; handlerLine?: number;
  score: number; probes: string[]; reasons: string[];
  targetedBy?: AttackId;        // the attack that ran against it, if any
}

export interface AppInfo {     // how Doom booted the target (src/discover/stack.ts)
  dir: string; framework: string; pm: string; start: string; port: number;
  commit?: string; ref?: string;
  egress: 'blocked' | 'restricted' | 'open';
  notes: string[];
  routes?: RouteInfo[];        // ranked, highest risk first
}

export interface Board {
  runId: string;
  repo: string;
  scope?: { basis: 'fixture' | 'flag' | 'prompt'; at: string }; // who confirmed the repo may be tested
  pullRequest?: { url?: string; branch: string; applied: string[]; failed: string[] }; // the fix PR, if opened
  app?: AppInfo;
  baseUrl: string | null;     // target preview URL
  round: number;
  status: 'booting' | 'scouting' | 'attacking' | 'patching' | 'done' | 'error';
  error?: string;             // human-readable, shown on dashboard (bad repo, won't boot, ...)
  updatedAt: string;
  sandboxes: SandboxInfo[];
  findings: Finding[];
  attacks: Attack[];
  decisions: Decision[];
  events: { t: string; agent: AgentName; msg: string }[];
}

// ---- Interface Sheila implements in src/sponsors/qwen.ts ----
export type PlannerTool = 'launch_scout' | 'launch_race' | 'launch_enum' | 'propose_patch' | 'done';
export interface QwenApi {
  /** Pick the next step from the board. Reason must cite file:line. */
  plan(board: Board, sourceFiles: Record<string, string>): Promise<{ tool: PlannerTool; attackId?: AttackId; reason: string }>;
  /** Return a unified diff for `file`. `evidence` = failing attack + previous failed diff if retrying. */
  patch(file: string, source: string, evidence: { attack: Attack; previousDiff?: string }): Promise<{ diff: string }>;
  /** Scout helper: extract findings from a JS bundle + route list. */
  scout(bundle: string, routes: string[]): Promise<Omit<Finding, 'id' | 'round' | 'createdAt' | 'consumes'>[]>;
}

// ---- Interface Sheila implements in src/sponsors/nosana.ts ----
export interface NosanaJudge {
  /** Does this HTTP response body leak personal data? Return field names only. */
  judge(responseBody: string): Promise<{ leaks: boolean; fields: string[]; records: number }>;
}

// ---- Board store ----
const now = () => new Date().toISOString();

export function newBoard(repo: string): Board {
  return {
    runId: `run_${now().replace(/[:.]/g, '-')}`, repo, baseUrl: null, round: 1, status: 'booting',
    updatedAt: now(), sandboxes: [], findings: [], attacks: [], decisions: [], events: [],
  };
}

export class BoardStore {
  constructor(public board: Board, private dir = `runs/${board.runId}`) { mkdirSync(this.dir, { recursive: true }); this.save(); }
  save() { this.board.updatedAt = now(); writeFileSync(`${this.dir}/board.json`, JSON.stringify(this.board, null, 2)); }
  log(agent: AgentName, msg: string) { this.board.events.push({ t: now(), agent, msg }); console.log(`[${agent}] ${msg}`); this.save(); }
  addFinding(f: Omit<Finding, 'id' | 'round' | 'createdAt'>): Finding {
    const full = { ...f, id: `f${this.board.findings.length + 1}`, round: this.board.round, createdAt: now() };
    this.board.findings.push(full); this.save(); return full;
  }
  upsertAttack(a: Attack) {
    const i = this.board.attacks.findIndex((x) => x.id === a.id && x.round === a.round);
    if (i >= 0) this.board.attacks[i] = a; else this.board.attacks.push(a);
    this.save();
  }
  setSandbox(s: SandboxInfo) {
    const i = this.board.sandboxes.findIndex((x) => x.id === s.id);
    if (i >= 0) this.board.sandboxes[i] = s; else this.board.sandboxes.push(s);
    this.save();
  }
  decide(d: Omit<Decision, 't' | 'round'>) { this.board.decisions.push({ ...d, t: now(), round: this.board.round }); this.save(); }
  set(p: Partial<Board>) { Object.assign(this.board, p); this.save(); }
}
