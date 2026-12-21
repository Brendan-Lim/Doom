// Build a plausible request for a discovered route, statically, so an attack can actually call it.
// For a POST/PUT/PATCH: a JSON body from the fields the handler reads off req.body (and a Zod/Joi
// schema if present), with known values (a scouted voucher code) filled in. For a GET-by-id: the
// path param to enumerate and a sane numeric range. Heuristic — Qwen can refine it later.
import type { Route } from './routes.js';

export interface RequestPlan {
  path: string;                        // concrete path, :id replaced for probing
  body?: Record<string, unknown>;      // for write methods
  bodyFields: string[];                // field names the handler reads (for Qwen / the board)
  idParam?: string;                    // the path param an enumerator walks
}

const KNOWN: Record<string, number> = { userid: 1, user_id: 1, id: 1, quantity: 1, qty: 1, amount: 1, count: 1 };

function bodyFields(code: string): string[] {
  const fields = new Set<string>();
  // const { a, b = 1, c: d } = req.body
  for (const m of code.matchAll(/(?:const|let|var)\s*\{([^}]*)\}\s*=\s*(?:req|request|ctx\.request)\.body/g))
    for (const part of m[1].split(',')) { const n = part.split(/[:=]/)[0].trim().replace(/\.\.\./, ''); if (/^\w+$/.test(n)) fields.add(n); }
  // req.body.foo
  for (const m of code.matchAll(/(?:req|request|ctx\.request)\.body\.(\w+)/g)) fields.add(m[1]);
  // z.object({ a: ..., b: ... }) — take the top-level keys
  const schema = code.match(/(?:z|Joi|yup)\.object\(\s*\{([\s\S]*?)\}\s*\)/);
  if (schema) for (const m of schema[1].matchAll(/(\w+)\s*:/g)) fields.add(m[1]);
  return [...fields];
}

function valueFor(field: string, known: Record<string, unknown>): unknown {
  const lower = field.toLowerCase();
  if (field in known) return known[field];
  if (lower in KNOWN) return KNOWN[lower];
  if (/code|coupon|voucher|promo/.test(lower)) return 'TESTCODE';
  if (/email/.test(lower)) return 'test@example.com';
  if (/password|secret|token/.test(lower)) return 'test-secret';
  if (/name|title|text|message|note|comment|content|board/.test(lower)) return `doom-${Math.random().toString(36).slice(2, 8)}`;
  if (/count|qty|quantity|amount|price|value|num/.test(lower)) return 1;
  if (/is|has|enabled|active/.test(lower)) return true;
  return 'doom';
}

/** `known` supplies values Doom already learned (e.g. a scouted voucher code → { code: 'XMAS50' }). */
export function planRequest(r: Route, known: Record<string, unknown> = {}): RequestPlan {
  const code = r.handler?.code ?? '';
  const params = [...r.path.matchAll(/[:\[]\.*(\w+)\]?/g)].map((m) => m[1]);
  const idParam = params.find((p) => /id$/i.test(p)) ?? params[0];
  const plan: RequestPlan = { path: r.path, bodyFields: [], idParam };
  if (idParam) plan.path = r.path.replace(/[:\[]\.*\w+\]?/, '1');
  if (r.method === 'GET' || r.method === 'DELETE') return plan;
  const fields = bodyFields(code);
  plan.bodyFields = fields;
  plan.body = Object.fromEntries(fields.map((f) => [f, valueFor(f, known)]));
  return plan;
}
