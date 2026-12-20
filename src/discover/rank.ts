// Rank discovered routes by how much a concurrency/authorization test would tell us.
// Pure and static: scores each route from its path, method, middleware and handler code.
// The orchestrator tests the top-ranked routes; the planner (Qwen) can re-order within them.
import type { Route } from './routes.js';

export type Probe = 'race' | 'enum' | 'lost-write';
export interface RankedRoute {
  route: Route;
  score: number;
  probes: Probe[];          // which tests are worth running against this route
  reasons: string[];        // short, cite the signal (shown on the board / fed to Qwen)
}

// Words that suggest a state change that must happen exactly once (race / double-spend).
const ONCE = /\b(redeem|claim|voucher|coupon|promo|gift|checkout|purchase|buy|order|pay|payment|charge|refund|withdraw|transfer|book|reserve|vote|like|apply|enroll|register|signup|invite|accept|cancel|activate|use)\b/i;
// Words that suggest a shared resource many writers update (lost-write).
const SHARED = /\b(save|update|edit|append|add|comment|post|note|draft|cart|profile|settings|config|board|doc|document)\b/i;
// Words that suggest records addressed by id (enumeration / IDOR).
const RECORD = /\b(user|account|customer|member|order|invoice|ticket|message|file|document|record|profile|booking|reservation)s?\b/i;
const AUTH_MW = /\b(auth|authenticate|authorize|requireauth|requireuser|requirelogin|ensureauth|isauth|loggedin|session|verifytoken|protect|guard|jwt|passport|withauth|currentuser)\b/i;
const AUTH_CODE = /\b(req\.(user|auth|session|userId)|getSession|getServerSession|getToken|verify(Token|Jwt|Id)|Authorization|bearer|currentUser|ctx\.state\.user|request\.user|@UseGuards)\b/i;
const MUTATES = /\b(INSERT|UPDATE|DELETE|\.save\(|\.create\(|\.update\(|\.delete\(|\.insert\(|\.destroy\(|\.push\(|\.set\(|upsert|increment|decrement|findOneAndUpdate|writeFile)\b/i;
const AWAIT_BETWEEN = /await[^;]*;[\s\S]*?\b(UPDATE|INSERT|\.save\(|\.update\(|\.create\(|\.set\(|\.push\(|writeFile)/i;
const HAS_ID_PARAM = /[:\[]\.*\w+\]?/; // :id or [id]

const G = (m: Method | string) => m === 'GET' || m === 'HEAD';
type Method = Route['method'];

export function rankRoute(r: Route): RankedRoute {
  const code = r.handler?.code ?? '';
  const mw = (r.middleware ?? []).join(' ');
  const text = `${r.path} ${code}`;
  const name = `${r.path} ${r.handler?.name ?? ''}`; // intent words, no SQL keywords
  const probes = new Set<Probe>();
  const reasons: string[] = [];
  let score = 0;

  const authed = AUTH_MW.test(mw) || AUTH_CODE.test(code);
  const mutates = MUTATES.test(code);
  const idInPath = HAS_ID_PARAM.test(r.path.split('/').slice(1).join('/'));

  // Race / double-spend: a write whose name implies a once-only action (redeem, checkout, vote…).
  // A shared-resource save with an await gap is a lost write, not a race — see below.
  if (!G(r.method) && ONCE.test(text)) {
    probes.add('race');
    score += 5;
    if (ONCE.test(r.path)) reasons.push(`path "${r.path}" implies a once-only action`);
    if (AWAIT_BETWEEN.test(code)) { score += 3; reasons.push('await between read and write (check-then-act gap)'); }
    else if (mutates) { score += 1; reasons.push('writes to the database'); }
  }

  // Lost write: a write to a shared resource read-modify-written with an await in the middle.
  if (!G(r.method) && SHARED.test(name) && (AWAIT_BETWEEN.test(code) || !r.handler)) {
    probes.add('lost-write');
    score += 3;
    reasons.push(r.handler ? 'read-modify-write on a shared resource' : 'shared-resource write, handler not resolved');
  }

  // Enumeration / IDOR: a GET of a record by id with no auth in sight.
  if (G(r.method) && idInPath && RECORD.test(r.path)) {
    probes.add('enum');
    score += 4;
    reasons.push(`records addressed by id: ${r.path}`);
    if (!authed) { score += 3; reasons.push('no auth middleware or auth check in the handler'); }
  }

  if (!authed && (mutates || idInPath) && r.handler) { score += 1; if (!reasons.some((x) => x.includes('auth'))) reasons.push('no visible authentication'); }
  if (!r.handler) { score -= 1; reasons.push('handler code not found (declared elsewhere)'); }

  return { route: r, score, probes: [...probes], reasons };
}

/** Rank all routes; keep only those with at least one probe, best first. */
export function rankRoutes(routes: Route[]): RankedRoute[] {
  return routes.map(rankRoute).filter((r) => r.probes.length).sort((a, b) => b.score - a.score || (a.route.path.length - b.route.path.length));
}
