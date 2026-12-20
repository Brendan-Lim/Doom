// The crowd. Plain JS with no dependencies: it runs next to the app, inside the Daytona sandbox
// (or as a local child process), and talks to the app over localhost.
//   node crowd.mjs <input.json> <output.json>
// Phases, so Doom can read the app's data in between:
//   prepare  run the setup once, then register / log in every person. Returns `state`.
//   fire     everybody sends the same request: "crowd" = same instant, "one-by-one" = in turn.
//   count    read a number back from the app over HTTP.
import { connect } from 'node:net';
import { readFileSync, writeFileSync } from 'node:fs';

const BODY_KEPT = 600;

/** Fill {{name}} holes. A string that is only a hole keeps the value's type ({{id}} → 7, not "7"). */
export function fill(v, vars) {
  if (typeof v === 'string') {
    const whole = v.match(/^\{\{(\w+)\}\}$/);
    if (whole && vars[whole[1]] !== undefined) return vars[whole[1]];
    return v.replace(/\{\{(\w+)\}\}/g, (m, k) => (vars[k] === undefined ? m : String(vars[k])));
  }
  if (Array.isArray(v)) return v.map((x) => fill(x, vars));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x, vars)]));
  return v;
}

/** "data.items.0.id" → value. An empty path is the whole body. */
export function pick(obj, path) {
  let cur = obj;
  for (const k of String(path).replace(/^(\$|body)\.?/, '').replace(/\[(\w+)\]/g, '.$1').split('.').filter(Boolean)) {
    if (cur == null) return undefined;
    cur = k === 'length' && Array.isArray(cur) ? cur.length : cur[k];
  }
  return cur;
}

function encode(step, actor, host) {
  const path = encodeURI(decodeURISafe(String(fill(step.path, actor.vars))));
  const headers = { Host: host, Connection: 'close', Accept: 'application/json, text/html;q=0.9, */*;q=0.8', 'User-Agent': 'doom-crowd' };
  let body = '';
  if (step.body !== undefined && step.method !== 'GET' && step.method !== 'HEAD') {
    const b = fill(step.body, actor.vars);
    if (step.form) { body = new URLSearchParams(Object.entries(b).map(([k, v]) => [k, String(v)])).toString(); headers['Content-Type'] = 'application/x-www-form-urlencoded'; }
    else { body = JSON.stringify(b); headers['Content-Type'] = 'application/json'; }
  }
  if (step.method !== 'GET' && step.method !== 'HEAD') { headers['Content-Length'] = String(Buffer.byteLength(body)); headers.Origin = `http://${host}`; }   // browsers send Origin; some apps check it
  const jar = Object.entries(actor.cookies);
  if (jar.length) headers.Cookie = jar.map(([k, v]) => `${k}=${v}`).join('; ');
  for (const [k, v] of Object.entries(step.headers ?? {})) headers[k] = String(fill(v, actor.vars)).replace(/[\r\n]/g, '');
  return Buffer.from(`${step.method} ${path} HTTP/1.1\r\n${Object.entries(headers).map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\n${body}`);
}
const decodeURISafe = (s) => { try { return decodeURI(s); } catch { return s; } };

function parse(raw) {
  const cut = raw.indexOf('\r\n\r\n');
  if (cut < 0) return { status: 0, headers: {}, cookies: {}, body: '', error: 'the app closed the connection without a reply' };
  const lines = raw.subarray(0, cut).toString('latin1').split('\r\n');
  const headers = {}, cookies = {};
  for (const l of lines.slice(1)) {
    const i = l.indexOf(':'); if (i < 0) continue;
    const k = l.slice(0, i).trim().toLowerCase(), v = l.slice(i + 1).trim();
    if (k === 'set-cookie') { const c = v.split(';')[0]; const e = c.indexOf('='); if (e > 0) cookies[c.slice(0, e)] = c.slice(e + 1); }
    else headers[k] = v;
  }
  let data = raw.subarray(cut + 4);
  if (/chunked/i.test(headers['transfer-encoding'] ?? '')) {
    const parts = []; let at = 0;
    for (;;) {
      const nl = data.indexOf('\r\n', at); if (nl < 0) break;
      const size = parseInt(data.subarray(at, nl).toString('latin1'), 16); if (!size) break;
      parts.push(data.subarray(nl + 2, nl + 2 + size)); at = nl + 2 + size + 2;
    }
    data = Buffer.concat(parts);
  }
  const body = data.toString('utf8'); let status = Number(lines[0].split(' ')[1]) || 0;
  // SvelteKit form actions say "no" inside a 200 reply: {"type":"failure","status":400,...}
  if (status === 200 && /^\{"type":"(failure|error)"/.test(body)) { try { status = Number(JSON.parse(body).status) || 400; } catch {} }
  return { status, headers, cookies, body };
}

/**
 * Open the connection and send everything except the last byte. The app cannot start on the
 * request until release() sends that byte, so network and connection time never spread the crowd.
 */
function arm(bytes, target, timeoutMs) {
  let sock, settle;
  const reply = new Promise((r) => (settle = r));
  const ready = new Promise((resolve) => {
    const chunks = [];
    const fail = (e) => { settle({ status: 0, headers: {}, cookies: {}, body: '', error: String(e?.message ?? e) }); resolve(); };
    sock = connect({ host: target.host, port: target.port, noDelay: true, autoSelectFamily: true }, () => sock.write(bytes.subarray(0, -1), () => resolve()));
    sock.setTimeout(timeoutMs, () => { sock.destroy(); fail('no reply in time'); });
    sock.on('data', (d) => chunks.push(d));
    sock.on('error', fail);
    sock.on('close', () => settle(parse(Buffer.concat(chunks))));
  });
  return { ready, reply, release: () => { if (!sock.destroyed) sock.write(bytes.subarray(-1)); } };
}

async function send(step, actor, target, timeoutMs = 20_000) {
  const a = arm(encode(step, actor, target.name), target, timeoutMs);
  await a.ready; a.release();
  return absorb(await a.reply, step, actor);
}

/** Keep cookies and saved values from a reply on the person who got it. */
function absorb(r, step, actor) {
  Object.assign(actor.cookies, r.cookies);
  let json; try { json = JSON.parse(r.body); } catch {}
  const missing = [];
  for (const [name, path] of Object.entries(step.save ?? {})) {
    let v;
    if (path.startsWith('regex:')) v = `${r.headers.location ?? ''}\n${r.body}`.match(new RegExp(path.slice(6)))?.[1];
    else if (path.startsWith('header.')) v = r.headers[path.slice(7).toLowerCase()];
    else if (path.startsWith('cookie.')) v = r.cookies[path.slice(7)];
    else v = pick(json, path);
    if (v === undefined || v === null) missing.push(`${name} (${path})`); else actor.vars[name] = v;
  }
  return { ...r, json, missing };
}

const brief = (step, r) => ({ request: `${step.method} ${step.path}`, status: r.status, body: r.body.slice(0, BODY_KEPT), ...(r.error ? { error: r.error } : {}), ...(r.missing?.length ? { missing: r.missing } : {}) });
const went = (r) => r.status >= 200 && r.status < 400 && !r.missing.length;

async function prepare(input, target) {
  const owner = { vars: { run: input.run, i: 0 }, cookies: {} };
  const log = [];
  for (const step of input.recipe.setup) {
    const r = await send(step, owner, target); log.push(brief(step, r));
    if (!went(r)) return { failed: { where: 'setup', ...brief(step, r) }, log };
  }
  const people = Array.from({ length: input.people }, (_, k) => ({ vars: { ...owner.vars, i: k + 1 }, cookies: {} }));
  // Without its own login step, a person acts with the owner's session. A stranger (private) never does.
  if (!input.recipe.perUser.length && !input.anonymous) for (const p of people) p.cookies = { ...owner.cookies };
  // One person after another: the setup itself must never be a crowd.
  let failed;
  for (const p of people) {
    for (const step of input.recipe.perUser) {
      const r = await send(step, p, target); if (p.vars.i === 1) log.push(brief(step, r));
      if (!went(r)) { failed = { where: `person ${p.vars.i}`, ...brief(step, r) }; break; }
    }
    if (failed) break;
  }
  return { state: { owner, people }, log, ...(failed ? { failed } : {}) };
}

async function fire(input, target) {
  const { fire: step } = input.recipe;
  const { people } = input.state;
  const out = []; let spreadMs;
  if (input.mode === 'crowd') {
    const armed = people.map((p) => arm(encode(step, p, target.name), target, 30_000));
    await Promise.all(armed.map((a) => a.ready));
    await new Promise((r) => setTimeout(r, 250));   // let the app take in every open connection
    const t0 = process.hrtime.bigint();
    for (const a of armed) a.release();
    spreadMs = Number(process.hrtime.bigint() - t0) / 1e6;
    const replies = await Promise.all(armed.map((a) => a.reply));
    replies.forEach((r, k) => out.push({ i: people[k].vars.i, status: r.status, body: r.body.slice(0, BODY_KEPT), error: r.error }));
  } else {
    for (const p of people) { const r = await send(step, p, target); out.push({ i: p.vars.i, status: r.status, body: r.body.slice(0, BODY_KEPT), error: r.error }); }
  }
  await new Promise((r) => setTimeout(r, 300));     // writes that finish just after the reply
  return { replies: out, spreadMs };
}

async function count(input, target) {
  const { request, count: path } = input.recipe.check;
  const r = await send(request, input.state.owner, target);
  if (r.status >= 400 || !r.status) return { failed: { where: 'check', ...brief(request, r) } };
  const v = pick(r.json, path);
  const n = Array.isArray(v) ? v.length : typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' && !isNaN(Number(v)) ? Number(v) : undefined;
  return n === undefined ? { failed: { where: 'check', ...brief(request, r), error: `"${path}" is not a number or a list in the reply` } } : { value: n };
}

/** One phase. `input.url` is always the sandboxed or local copy of the app. */
export async function crowd(input) {
  const u = new URL(input.url);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)) throw new Error(`the crowd only attacks a local copy, not ${u.hostname}`);
  const target = { host: u.hostname.replace(/[[\]]/g, ''), port: Number(u.port || 80), name: u.host };
  return { prepare, fire, count }[input.phase](input, target);
}

if (process.argv[1]?.endsWith('crowd.mjs')) {
  const [, , inFile, outFile] = process.argv;
  let out;
  try { out = await crowd(JSON.parse(readFileSync(inFile, 'utf8'))); } catch (e) { out = { error: String(e?.message ?? e) }; }
  writeFileSync(outFile, JSON.stringify(out));
  process.exit(0);
}
