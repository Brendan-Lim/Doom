// Fixed rules that turn what the app answered, and what its data says, into a verdict.
// No model is involved here: the same replies and counts always give the same result.
import type { AttackMethod, Recipe, Success, Try } from '../board.js';

export interface Reply { i: number; status: number; body: string; error?: string }
export interface Evidence { mode: Try['mode']; replies: Reply[]; before?: number; after?: number }
export type Verdict = Pick<Try, 'accepted' | 'observed' | 'allowed' | 'held' | 'outcomes' | 'note'>;

export function accepted(r: Reply, s: Success = {}): boolean {
  const ok = s.status?.length ? s.status.includes(r.status) : r.status >= 200 && r.status < 300;
  return ok && (!s.includes || r.body.includes(s.includes)) && (!s.excludes || !r.body.includes(s.excludes));
}

/** Does this reply hold at least one of the private fields, with a value in it? */
export function leaks(body: string, fields: string[]): boolean {
  return fields.some((f) => new RegExp(`"${f.replace(/[^\w-]/g, '')}"\\s*:\\s*(?!null|""|\\[\\]|\\{\\})`, 'i').test(body));
}

const letter = (r: Reply, yes: boolean) => (yes ? 'y' : r.status === 429 ? 'l' : !r.status || r.status >= 500 ? 'e' : 'n');

export function judge(attack: AttackMethod, recipe: Recipe, ev: Evidence): Verdict {
  const { check, success } = recipe;
  const fields = check.by === 'responses' ? check.fields ?? [] : [];
  const yes = ev.replies.map((r) => accepted(r, success) && (attack !== 'private' || leaks(r.body, fields)));
  const outcomes = ev.replies.map((r, k) => letter(r, yes[k])).join('');
  const n = yes.filter(Boolean).length;
  const v = { accepted: n, outcomes };
  const no = (note: string, observed: number | null = null, allowed: number | null = null): Verdict => ({ ...v, observed, allowed, held: null, note });

  if (attack === 'private') {
    const answered = ev.replies.filter((r) => r.status > 0 && r.status < 500).length;
    if (!answered) return no(whyNobody(ev.replies, outcomes));
    return { ...v, observed: n, allowed: 0, held: n === 0 };
  }

  if (!n) return no(whyNobody(ev.replies, outcomes));
  const counted = check.by === 'responses' ? n : ev.after === undefined || ev.before === undefined ? undefined : ev.after - ev.before;
  if (counted === undefined) return no('the check returned no number');

  if (attack === 'limit') {
    if (counted < 1) return no(`the app said yes ${n} time${n === 1 ? '' : 's'}, but the check counts ${counted}`, counted, recipe.max);
    return { ...v, observed: counted, allowed: recipe.max, held: counted <= recipe.max };
  }
  // keep-all: every write the app accepted has to be there afterwards.
  if (n < 2) return no(`only ${n} write was accepted, so nothing could be lost`, counted, n);
  if (counted < 1) return no(`the app accepted ${n} writes, but the check counts ${counted}`, counted, n);
  return { ...v, observed: counted, allowed: n, held: counted >= n };
}

function whyNobody(replies: Reply[], outcomes: string): string {
  if (replies.length && [...outcomes].filter((c) => c === 'l').length > replies.length / 2) return 'the app rate-limited the test';
  const r = replies[0];
  return `no request was accepted (first reply: ${r ? `${r.status || 'none'} ${(r.error ?? r.body).replace(/\s+/g, ' ').slice(0, 160)}` : 'none'})`.trim();
}

export const MAX_CROWDS = 6;

/**
 * A bug needs two broken crowds. Two clean crowds and no break: it held. After one break Doom keeps
 * trying to see it again, because a race depends on timing; a single break is reported, never counted.
 */
export function settle(crowds: Pick<Try, 'held'>[]): 'again' | 'broken' | 'held' | 'unproven' | 'untested' {
  const fair = crowds.filter((t) => t.held !== null), broke = fair.filter((t) => !t.held).length;
  if (broke >= 2) return 'broken';
  if (crowds.length - fair.length >= 2) return broke ? 'unproven' : 'untested';
  if (!broke) return fair.length >= 2 ? 'held' : 'again';
  return crowds.length >= MAX_CROWDS ? 'unproven' : 'again';
}

/** After a fix: one break is enough to reject it, and it must hold for as many crowds as the proof took. */
export function settleFix(crowds: Pick<Try, 'held'>[], needed: number): 'again' | 'broken' | 'held' | 'untested' {
  if (crowds.some((t) => t.held === false)) return 'broken';
  if (crowds.filter((t) => t.held === null).length >= 2) return 'untested';
  return crowds.filter((t) => t.held).length >= Math.max(2, needed) ? 'held' : 'again';
}
