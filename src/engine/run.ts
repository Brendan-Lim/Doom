// The whole run, for any repo: read the app, write its break list, send the crowd at each
// promise, patch what broke, send the same crowd again. The board records every step.
//   A bug counts only if it is fine one at a time, breaks with a crowd, and breaks again.
import { randomBytes } from 'node:crypto';
import { BoardStore, now, type PromiseRecord, type Try } from '../board.js';
import type { Runner } from '../runner.js';
import { discoverRoutes } from '../discover/routes.js';
import { rankRoutes } from '../discover/rank.js';
import { planRequest } from '../discover/request.js';
import { hasModel, MODELS, ask as qwenAsk, type Ask } from '../model/qwen.js';
import { countSql, schemaOf } from './data.js';
import { judge, settle, settleFix, type Reply } from './judge.js';
import { planPromises, readDraft, repairRecipe, rulesPromises, type Draft, type PlanInput } from './promises.js';
import { codeFiles, readApp, sourceFor } from './read.js';
import { writeFix } from './patch.js';

export interface EngineOptions {
  maxFixes?: number;         // patch attempts per promise
  ask?: Ask;                 // the model; tests pass a fake
  useModel?: boolean;
  look?: (body: string) => Promise<{ leaks: boolean; fields: string[] }>;   // second opinion on private records (Nosana)
  stopped?: () => boolean;
  promises?: unknown[];      // an earlier run's break list, used as it is instead of writing a new one
  promisesFrom?: string;     // where it came from, for the log
}

interface Prepared { state?: { owner: { vars: Record<string, unknown> } }; log?: unknown[]; failed?: { where: string; request: string; status: number; body: string; error?: string; missing?: string[] }; error?: string }

export async function runEngine(store: BoardStore, r: Runner, o: EngineOptions = {}): Promise<void> {
  const B = store.board;
  const ask = o.ask ?? qwenAsk, model = o.useModel ?? hasModel();
  const maxFixes = o.maxFixes ?? 3;
  const halt = () => { if (o.stopped?.()) throw new Error('Stopped.'); };

  // ---- 2. learn the app ----
  store.status('reading');
  const routes = discoverRoutes(r.tree, r.stack.dir);
  const ranked = rankRoutes(routes);
  const once = new Map<string, (typeof routes)[number]>();   // a router mounted twice (/api and /api/v2) is one route
  for (const x of routes) { const k = `${x.method} ${x.file}:${x.line}`, had = once.get(k); if (!had || x.path.length < had.path.length) once.set(k, x); }
  const distinct = [...once.values()];
  const schema = schemaOf(await r.databases());
  store.set({ app: { ...B.app!, routes: distinct.map((x) => { const k = ranked.find((y) => y.route === x); return { method: x.method, path: x.path, file: x.handler?.file ?? x.file, line: x.handler?.line ?? x.line, score: k?.score ?? 0, reasons: k?.reasons ?? [] }; }).sort((a, b) => b.score - a.score) } });
  store.log('reader', `${distinct.length} route${distinct.length === 1 ? '' : 's'} found${schema ? `, ${schema.split('\n').length} tables` : ''}`);
  if (!routes.length) throw new Error('No HTTP routes found in the code. Doom reads Express, Fastify, Koa, Hono and Next.js routes.');
  const readme = Object.entries(r.tree.contents).find(([f]) => /^readme\.md$/i.test(f.replace(r.stack.dir ? `${r.stack.dir}/` : '', '')))?.[1];
  let wanted: string[] = [];
  const source = () => sourceFor(r.tree, r.stack, routes, wanted).text;
  if (model) {
    store.set({ models: { reader: MODELS.fast, planner: MODELS.max, patch: MODELS.max } });
    try { const { files, ...story } = await readApp(ask, { source: source(), readme, routes, files: codeFiles(r.tree, r.stack.dir) }); wanted = files; store.set({ story }); store.log('reader', B.story!.what); }
    catch (e: any) { store.log('reader', `could not describe the app: ${e.message}`); }
  }
  halt();

  // ---- 3. the break list ----
  const plan: PlanInput = { story: B.story, source: source(), schema, routes, ranked, crowd: B.crowd, readme,
    sourceOf: (files, budget) => sourceFor(r.tree, r.stack, routes, [...files, ...wanted], budget).text };
  const add = (d: Draft, from: PromiseRecord['source']) => { B.promises.push({ id: `p${B.promises.length + 1}`, ...d, source: from, status: 'listed', tries: [], patches: [] }); };
  const own = (r.stack.config as { promises?: unknown[] }).promises;
  if (o.promises?.length) {
    for (const raw of o.promises) try { add(readDraft(raw, routes), 'qwen'); } catch (e: any) { store.log('reader', `saved break list: skipped a promise: ${e.message}`); }
    store.log('reader', `break list reused from ${o.promisesFrom ?? 'an earlier run'}: ${B.promises.length}`);
    if (!B.promises.length) throw new Error('No promise in the saved break list fits this app.');
  } else if (Array.isArray(own) && own.length) {
    for (const raw of own) try { add(readDraft(raw, routes), 'repo'); } catch (e: any) { store.log('reader', `doom.json: skipped a promise: ${e.message}`); }
    store.log('reader', `break list read from doom.json: ${B.promises.length}`);
  } else if (model) {
    try {
      const { drafts, dropped } = await planPromises(ask, plan);
      drafts.forEach((d) => add(d, 'qwen'));
      dropped.forEach((d) => store.log('reader', `left out, recipe not usable: ${d}`));
    } catch (e: any) { store.log('reader', `the break list failed: ${e.message}`); if (!ranked.length) throw e; }
  }
  if (!B.promises.length && (!model || ranked.length)) rulesPromises(ranked, r.tree, (x, known) => planRequest(x, known)).forEach((d) => add(d, 'rules'));
  store.save();
  if (!B.promises.length) { store.log('reader', 'no promise in this app that a crowd could break'); store.status('done'); return; }
  B.promises.forEach((p) => store.log('reader', `${p.id} ${p.title}: ${p.why}`));

  // ---- one try: reset, prepare, count, fire, count ----
  const attempt = async (p: PromiseRecord, stage: Try['stage'], mode: Try['mode'], patch?: number): Promise<{ t: Try; log?: unknown }> => {
    halt();
    const people = mode === 'crowd' ? B.crowd : p.attack === 'limit' ? Math.min(p.recipe.max + 2, B.crowd) : 3;
    const t: Try = { t: now(), endT: now(), stage, ...(patch ? { attempt: patch } : {}), mode, sent: people, accepted: 0, observed: null, allowed: null, held: null, outcomes: '' };
    const done = (x: Partial<Try>, log?: unknown) => { Object.assign(t, x, { endT: now() }); p.tries.push(t); store.save(); return { t, log }; };
    const run = randomBytes(3).toString('hex');
    await r.reset();
    const prep = await r.crowd<Prepared>({ phase: 'prepare', run, people, recipe: p.recipe, anonymous: p.attack === 'private' });
    if (prep.error || prep.failed || !prep.state) return done({ note: prep.failed ? `could not set up the test: ${prep.failed.where}, ${prep.failed.request} answered ${prep.failed.status || 'nothing'}${prep.failed.missing ? `, reply has no ${prep.failed.missing.join(', ')}` : ''}` : prep.error ?? 'no state' }, prep.failed ?? prep.log);
    const count = async (): Promise<number | undefined> => {
      const c = p.recipe.check;
      if (c.by === 'responses') return undefined;
      if (c.by === 'sql') return countSql(await r.databases(), c.query, prep.state!.owner.vars);
      const x = await r.crowd<{ value?: number; failed?: { request: string; status: number; error?: string } }>({ phase: 'count', recipe: p.recipe, state: prep.state });
      if (x.value === undefined) throw new Error(`${x.failed?.request} answered ${x.failed?.status}${x.failed?.error ? `: ${x.failed.error}` : ''}`);
      return x.value;
    };
    try {
      const before = await count();
      const shot = await r.crowd<{ replies?: Reply[]; spreadMs?: number; error?: string }>({ phase: 'fire', mode, recipe: p.recipe, state: prep.state });
      if (!shot.replies) return done({ note: shot.error ?? 'the crowd did not run' });
      const after = await count();
      const v = judge(p.attack, p.recipe, { mode, replies: shot.replies, before, after });
      return done({ ...v, ...(shot.spreadMs !== undefined ? { spreadMs: Math.round(shot.spreadMs * 10) / 10 } : {}) },
        { setup: prep.log, replies: shot.replies.slice(0, 3), countBefore: before, countAfter: after });
    } catch (e: any) { return done({ note: `the check did not work: ${e.message}` }, prep.log); }
  };
  const say = (p: PromiseRecord, t: Try) => store.log('crowd', `${p.id} ${t.mode === 'crowd' ? `${t.sent} at once` : `${t.sent} one by one`}: ${t.held === null ? t.note : `${t.observed} counted, ${t.allowed} ${p.attack === 'keep-all' ? 'accepted' : 'allowed'} → ${t.held ? 'held' : 'BROKE'}`}`);

  /** Fair alone? then two crowds must agree. */
  const trial = async (p: PromiseRecord, stage: Try['stage'], patch?: number): Promise<{ verdict: 'held' | 'broken' | 'unproven' | 'untested' | 'not-crowd'; note?: string; log?: unknown }> => {
    if (p.attack !== 'private') {
      const { t, log } = await attempt(p, stage, 'one-by-one', patch); say(p, t);
      if (t.held === null) return { verdict: 'untested', note: t.note, log };
      if (!t.held) return { verdict: 'not-crowd', note: `fails one at a time: ${t.observed} counted, ${t.allowed} ${p.attack === 'keep-all' ? 'accepted' : 'allowed'}`, log };
    }
    const crowds: Try[] = []; let log: unknown;
    const proof = p.tries.filter((x) => x.stage === 'before' && x.mode === 'crowd').length;
    for (;;) {
      const a = await attempt(p, stage, 'crowd', patch); say(p, a.t); crowds.push(a.t); log = a.log ?? log;
      const s = stage === 'before' ? settle(crowds) : settleFix(crowds, proof);
      if (s === 'again') continue;
      return { verdict: s, note: s === 'untested' ? a.t.note : s === 'unproven' ? `broke ${crowds.filter((x) => x.held === false).length} of ${crowds.length} crowds` : undefined, log };
    }
  };

  // ---- 4. send the crowd ----
  for (const p of B.promises) {
    halt(); store.status('attacking'); store.update(p, { status: 'testing' });
    let out = await trial(p, 'before');
    for (let k = 1; k <= 3 && model && p.source === 'qwen' && (out.verdict === 'untested' || (out.verdict === 'not-crowd' && k === 1)) && !/rate-limited/.test(out.note ?? ''); k++) {
      store.log('reader', `${p.id} recipe needs work (${out.note}); asking for a better one`);
      try { const d = await repairRecipe(ask, plan, p, out.note ?? '', out.log); p.tries = []; store.update(p, { ...d, title: p.title, harm: p.harm }); }
      catch (e: any) { out.note = out.verdict === 'untested' ? e.message : out.note; break; }
      out = await trial(p, 'before');
    }
    store.update(p, { status: out.verdict === 'not-crowd' ? 'not-crowd' : out.verdict, note: out.note });
    if (out.verdict === 'broken' && p.attack === 'private' && o.look) {
      const body = await strangerSees(r, p).catch(() => '');
      const seen = body ? await o.look(body).catch((e) => { store.log('judge', `second opinion not available: ${String(e.message).slice(0, 120)}`); return undefined; }) : undefined;
      if (seen) store.log('judge', `${p.id} personal data: ${seen.leaks ? `yes (${seen.fields.join(', ')})` : 'no'}`);
      if (seen && !seen.leaks) store.update(p, { status: 'unproven', note: 'records come back, but the privacy judge sees no personal data in them' });
    }
    store.log('crowd', `${p.id} ${p.title}: ${p.status.toUpperCase()}${p.note ? ` (${p.note})` : ''}`);
  }

  // ---- 5. fix it, prove it ----
  const broken = B.promises.filter((p) => p.status === 'broken');
  if (model) for (const p of broken) {
    const failed: { diff?: string; error: string }[] = [];
    const earlier = B.promises.filter((x) => x.status === 'fixed' && !x.fixedBy).pop();
    if (earlier) { // an earlier fix may cover this one too
      store.status('checking');
      if ((await trial(p, 'after')).verdict === 'held') { store.update(p, { status: 'fixed', fixedBy: earlier.id }); store.log('patch', `${p.id} ${p.title}: FIXED by the patch for ${earlier.id}`); continue; }
    }
    for (let k = 1; k <= maxFixes && p.status === 'broken'; k++) {
      halt(); store.status('patching');
      let files: Record<string, string> = {}, undo: Record<string, string> = {}, diff = '';
      const note = (status: 'applied' | 'failed', why: string, error?: string) => { p.patches.push({ files: Object.keys(files), diff, why, source: 'qwen', attempt: k, status, t: now(), ...(error ? { error } : {}) }); store.save(); };
      try {
        const fix = await writeFix(ask, { promise: p, tree: r.tree, source: source(), schema, failed });
        ({ files, diff } = fix); undo = Object.fromEntries(Object.keys(files).map((f) => [f, r.tree.contents[f]]));
        await r.deploy(files); Object.assign(r.tree.contents, files);
        note('applied', fix.why); store.log('patch', `${p.id} fix ${k} applied to ${Object.keys(files).join(', ')}: ${fix.why}`);
      } catch (e: any) {
        const error = String(e.message).slice(0, 400);
        if (Object.keys(undo).length) await r.deploy(undo).catch(() => {});
        note('failed', '', error); failed.push({ diff, error }); store.log('patch', `${p.id} fix ${k} failed: ${error.slice(0, 200)}`);
        continue;
      }
      store.status('checking');
      const again = await trial(p, 'after', k);
      if (again.verdict === 'held') { store.update(p, { status: 'fixed', note: undefined }); store.log('patch', `${p.id} ${p.title}: FIXED, the same crowd cannot break it now`); break; }
      const error = again.verdict === 'broken' ? 'the same crowd still breaks it' : `the app no longer works for one person after this fix, or the result is not clear: ${again.note ?? again.verdict}`;
      Object.assign(p.patches[p.patches.length - 1], { status: 'failed', error }); failed.push({ diff, error });
      store.log('patch', `${p.id} fix ${k} taken out: ${error}`);
      Object.assign(r.tree.contents, undo); await r.deploy(undo);
    }
    if (p.status === 'broken') store.update(p, { note: `proven, not fixed after ${maxFixes} tries` });
  }

  // ---- last look: with every fix in, everything that held must still hold ----
  const fixed = B.promises.filter((p) => p.status === 'fixed');
  if (fixed.length && B.promises.some((p) => p.status === 'held' || fixed.length > 1)) {
    store.status('checking');
    for (const p of B.promises.filter((x) => x.status === 'held' || (x.status === 'fixed' && x !== fixed[fixed.length - 1]))) {
      const { t } = await attempt(p, 'final', 'crowd'); say(p, t);
      if (t.held !== true) { store.update(p, { status: p.status === 'held' ? 'unproven' : 'broken', note: `a later fix changed this: ${t.note ?? `${t.observed} counted, ${t.allowed} allowed`}` }); store.log('crowd', `${p.id} no longer holds with every fix in`); }
    }
  }
  store.status('done');
}

/** One record as a stranger sees it, for the privacy judge. Never stored on the board. */
async function strangerSees(r: Runner, p: PromiseRecord): Promise<string> {
  await r.reset();
  const prep = await r.crowd<Prepared>({ phase: 'prepare', run: 'look', people: 3, recipe: p.recipe, anonymous: true });
  const shot = await r.crowd<{ replies: Reply[] }>({ phase: 'fire', mode: 'one-by-one', recipe: p.recipe, state: prep.state });
  return shot.replies.filter((x) => x.status === 200).map((x) => x.body).join('\n');
}
