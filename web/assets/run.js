// The run page. One board in, one moment on screen: show(t) draws what Doom knew t seconds into the run.
// A saved run replays that record; a live run is the same page with t = now.
import { STATUS, alone, crowdAfter, crowdBefore, egress, gridCols, headline, isBug, metric, plainNote, repoName, s, squares } from "./words.js";

const $ = (id) => document.getElementById(id), q = new URLSearchParams(location.search), DS = window.DS;
const esc = (v) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const cite = (v) => esc(v).replace(/`([^`]+)`/g, "<code>$1</code>");
const fmt = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
const short = (v, n = 220) => (v.length <= n ? v : v.slice(0, n).replace(/[\s,;:(]+\S*$/, "") + "…");
const set = (el, html) => { if (el.__h !== html) { el.__h = html; el.innerHTML = html; } };   // touch the page only when something changed
const id = (q.get("run") || "").replace(/[^\w-]/g, "");
let B, live = false, END = 0, t = 0, playing = true, raf = 0, last = 0, HL = false, DEMOS = [];

// ---- time ----
const at = (iso) => (+new Date(iso) - +new Date(B.startedAt)) / 1000;
const over = () => B.status === "done" || B.status === "error";
const listed = (p) => { const e = B.events.find((x) => x.agent === "reader" && x.msg.startsWith(`${p.id} ${p.title}`)); return e ? at(e.t) : at(p.tries[0]?.t ?? B.updatedAt); };
function stages() {
  const first = (st) => { const x = B.statusLog.find((y) => y.status === st); return x ? at(x.t) : null; };
  const read = first("reading"), attack = first("attacking"), fix = first("patching"), end = over() ? at(B.endedAt ?? B.updatedAt) : Infinity;
  return [["Boot", 0, read ?? end], ["Read", read, attack ?? end], ["Attack", attack, fix ?? end, "r"], ["Fix and attack again", fix, end, "g"]].map(([label, a, b, cls]) => ({ label, a, b, cls }));
}

/** Everything that has finished or started by second t, for the try or patch on screen. */
function focus() {
  const real = B.promises.filter((p) => !p.corrected);   // a result corrected after the run is listed, never replayed as a break
  const rows = real.flatMap((p) => p.tries.map((x) => ({ p, x, a: at(x.t), b: at(x.endT) }))).sort((m, n) => m.b - n.b);
  const patches = real.flatMap((p) => p.patches.map((x) => ({ p, x, b: at(x.t) }))).sort((m, n) => m.b - n.b);
  const doneTry = rows.filter((r) => r.b <= t).pop(), nextTry = rows.find((r) => r.b > t), donePatch = patches.filter((r) => r.b <= t).pop(), nextPatch = patches.find((r) => r.b > t);
  const hold = doneTry && t - doneTry.b < 2.8;                                     // a result stays long enough to be read
  const st = [...B.statusLog].filter((x) => at(x.t) <= t).pop()?.status;
  if (hold) return { view: "crowd", p: doneTry.p, x: doneTry.x };
  if (st === "patching" || (donePatch && t - donePatch.b < 4 && st === "checking")) {
    const now = donePatch && t - donePatch.b < 4 ? donePatch : null;
    const p = now?.p ?? nextPatch?.p ?? B.promises.find((y) => y.status === "broken");
    return { view: "patch", p, patch: now?.x };
  }
  const p = nextTry?.p ?? (live ? B.promises.find((y) => y.status === "testing") ?? (donePatch && donePatch.p) : null) ?? doneTry?.p ?? B.promises[0];
  return { view: "crowd", p, x: null };
}

// ---- parts ----
const bar = new window.Barrier($("cv"), { onHit: ({ index, kind, total }) => { const c = $("units").children[index]; if (c) c.className = kind === "ok" ? "ok" : kind; if (kind !== "rejected") $("rn").textContent = total; } });
let shown = "";
const kinds = (p, x) => [...squares(p, x)].map((c) => (c === "x" ? "lost" : c === "." ? "rejected" : x.held || p.attack === "keep-all" ? "ok" : "red"));
const UNIT = { limit: "got it", "keep-all": "accepted", private: "read" };

function crowdView(f, animate) {
  const { p, x } = f, n = x ? x.sent : B.crowd, key = `${p.id}|${x ? x.endT : `wait${p.tries.filter((y) => at(y.endT) <= t).length}`}`;
  if (key !== shown) {
    shown = key;
    $("units").style.gridTemplateColumns = `repeat(${gridCols(n)}, 1fr)`; $("units").classList.toggle("wide", n >= 64); $("units").innerHTML = "<b></b>".repeat(n); $("rn").textContent = "0"; $("rn").className = "";
    const many = !x || x.mode === "crowd";
    $("cv").style.display = many ? "" : "none";
    bar.set({ endpoint: p.route, word: UNIT[p.attack], lanes: gridCols(B.crowd), per: Math.ceil(B.crowd / gridCols(B.crowd)), note: p.attack === "limit" ? `allowed: ${p.recipe.max}` : p.attack === "private" ? "login: none" : "every save must stay" });
    if (x) {
      const k = kinds(p, x), m = metric(p, x);
      if (many && k.length) { if (animate) bar.release(k); else bar.finish(k); }
      if (!many || !k.length) { $("units").innerHTML = k.map((c) => `<b class="${c}"></b>`).join(""); }
      const total = () => { $("rn").textContent = m ? (p.attack === "keep-all" ? `${x.observed}/${x.allowed}` : m.n) : "–"; $("rn").className = x.held === null ? "" : x.held ? "ok" : "bad"; };
      if (many && animate && !DS.reduced()) setTimeout(() => { if (shown === key) total(); }, 1500); else total();
      set($("rnl"), p.attack === "limit" ? `got it · allowed ${p.recipe.max}` : p.attack === "private" ? "records read · allowed 0" : "saves still there");
      set($("verdict"), x.held === null ? `No fair result. ${esc(x.note)}` : x.mode === "one-by-one"
        ? `<b>${s(x.sent, "request")}, one at a time.</b> ${x.held ? "The app does the right thing when nobody is in a hurry." : `It already fails without a crowd: ${esc(m.say)}.`}`
        : `<b>${esc(m.say[0].toUpperCase() + m.say.slice(1))}.</b> ${x.held ? "The promise held." : "The promise broke."}${x.spreadMs !== undefined ? ` ${x.sent} requests left within ${x.spreadMs} ms.` : ""} <span class="chip ${x.held ? "ok" : "bad"}"><i></i>${x.held ? "held" : "broke"}</span>`);
    } else { set($("rnl"), p.attack === "keep-all" ? "saves still there" : UNIT[p.attack]); set($("verdict"), "Putting the app's data back and getting everyone ready."); }
  }
  const tries = p.tries.filter((y) => at(y.endT) <= t), name = (y) => (y.mode === "crowd" ? `${y.sent} at once` : `${y.sent} one by one`);
  let before = true;
  set($("tries"), tries.map((y) => { const cut = before && y.stage !== "before" ? '<span class="t">patched →</span>' : ""; if (y.stage !== "before") before = false; return `${cut}<span class="t ${y.held === null ? "" : y.held ? "ok" : "bad"}">${name(y)}: ${y.held === null ? "no result" : y.held ? "held" : "broke"}</span>`; }).join("") + (x ? "" : '<span class="t now">next try…</span>'));
}

const diffLines = (d, cap = 0) => { let L = d.trimEnd().split("\n").filter((l) => !/^(diff --git|index |--- |\+\+\+ )/.test(l));
  if (cap) L = L.filter((l) => /^[+-]\s*\S/.test(l)); const more = cap && L.length > cap ? L.length - cap : 0; if (more) L = L.slice(0, cap);
  return L.map((l) => `<span class="${l[0] === "+" ? "a" : l[0] === "-" ? "d" : "c"}">${l.startsWith("@@") ? `<i style="font-style:normal;opacity:.6">${esc(l.replace(/^@@.*?@@ ?/, "… "))}</i>` : esc(l.slice(1)) || " "}</span>`).join("") + (more ? `<span class="c"><i style="font-style:normal;opacity:.6">… ${more} more changed lines in the proof report</i></span>` : ""); };
function patchView(f) {
  const { p, patch } = f; shown = "";
  if (!patch) { set($("reason"), `<b>${esc(p.why)}</b><br>Qwen is writing the smallest fix for <code>${esc(p.file ?? p.route)}</code>.${p.patches.filter((y) => at(y.t) <= t).length ? " The last try did not hold, so it gets the evidence and goes again." : ""}`); $("diffh").hidden = $("diff").hidden = true; return; }
  const ok = !(patch.status === "failed" && !patch.files.length);
  set($("reason"), ok ? cite(patch.why || patch.error) : `That fix could not be used: ${esc(patch.error)}`);
  $("diffh").hidden = $("diff").hidden = !patch.diff;
  if (patch.diff) { const L = patch.diff.split("\n"); set($("difffile"), esc(patch.files.join(", "))); set($("diffmeta"), `+${L.filter((l) => l[0] === "+" && !l.startsWith("+++")).length} −${L.filter((l) => l[0] === "-" && !l.startsWith("---")).length} · attempt ${patch.attempt}`); set($("diff"), diffLines(patch.diff, HL ? 14 : 0)); }
}

function readView() {
  const storyAt = B.events.find((e) => e.agent === "reader" && e.msg === B.story?.what), has = storyAt && at(storyAt.t) <= t, ps = B.promises.filter((p) => listed(p) <= t), n = B.app?.routes?.length;
  set($("reading"), (has ? `<div class="story-app"><p>${esc(B.story.what)}</p><ul>${B.story.actions.map((a) => `<li>${esc(a)}</li>`).join("")}</ul></div>` : `<div class="working">Reading ${n ? `${n} routes and the code behind them` : "the code"}.</div>`)
    + (ps.length ? `<ol class="list">${ps.map((p) => `<li><b>${esc(p.title)}</b><span class="harm">${esc(p.harm)}</span><span class="rt">${esc(p.route)}${p.file ? ` · ${esc(p.file)}${p.line ? `:${p.line}` : ""}` : ""}</span></li>`).join("")}</ol>` : has ? '<div class="working">Writing the break list: what this app promises, and how a crowd could break it.</div>' : ""));
  return ps.length;
}

const gridOf = (p, x) => (x ? `<div class="units" aria-hidden="true" style="grid-template-columns:repeat(${gridCols(x.sent)},1fr)">${kinds(p, x).map((c) => `<b class="${c}"></b>`).join("")}</div>` : "");
function resultView() {
  if (B.status === "error") { const [head, ...rest] = (B.error ?? "").split("\n"); return set($("result"), `<div class="errbox"><p>${esc(head)}</p>${rest.join("\n").trim() ? `<pre>${esc(rest.join("\n").trim())}</pre>` : ""}</div>`); }
  set($("result"), B.promises.map((p) => { const b = crowdBefore(p), a = p.status === "fixed" && crowdAfter(p), mb = metric(p, b), ma = metric(p, a);
    return `<div class="res"><div class="rl"><b>${esc(p.title)}</b><span class="say">${isBug(p) ? esc(p.harm) : esc(p.note ? plainNote(p) : mb?.say ?? "")}</span><span class="chip ${STATUS[p.status][0]}"><i></i>${STATUS[p.status][1]}</span></div>
      <div class="pair">${b && p.status !== "not-crowd" && p.status !== "untested" ? `<div>${gridOf(p, b)}<span class="k">${a ? "before" : "crowd"} · ${mb.n} ${mb.unit}</span></div>` : ""}${a ? `<span class="to">→</span><div>${gridOf(p, a)}<span class="k">after · ${ma.n} ${ma.unit}</span></div>` : ""}</div></div>`; }).join(""));
}

// ---- one moment ----
let curStage = -1;
function show(animate) {
  const S = stages(), end = over() && t >= END - 0.01;
  let i = S.findIndex((x) => x.a !== null && t >= x.a && t < x.b); if (i < 0) i = S.reduce((m, x, k) => (x.a !== null && t >= x.a ? k : m), 0);
  if (!HL) document.querySelectorAll(".seg").forEach((g, k) => { const x = S[k], open = x.b === Infinity; g.disabled = live || x.a === null; g.querySelector(".fill").style.width = `${x.a === null || t < x.a ? 0 : t >= x.b ? 100 : open ? 50 : ((t - x.a) / (x.b - x.a)) * 100}%`; if (k === i && !end) g.setAttribute("aria-current", "step"); else g.removeAttribute("aria-current"); set(g.querySelector("em"), x.a === null ? "" : fmt(x.a)); });
  if (!HL) set($("clock"), over() ? `${fmt(t)} <span>/ ${fmt(END)}</span>` : fmt(t));

  const statusAt = (p) => { // what the list showed at second t
    if (end) return STATUS[p.status];
    const done = p.tries.filter((y) => at(y.endT) <= t); if (!done.length) return p.tries.length && at(p.tries[0].t) <= t ? STATUS.testing : STATUS.listed;
    const after = done.filter((y) => y.stage !== "before" && y.mode === "crowd"), b = done.filter((y) => y.stage === "before" && y.mode === "crowd" && y.held === false).length, all = p.tries.filter((y) => y.stage === "before").every((y) => at(y.endT) <= t) && (!live || p.status !== "testing");
    if (p.status === "fixed" && after.length >= Math.max(2, p.tries.filter((y) => y.stage === "before" && y.mode === "crowd").length)) return STATUS.fixed; if (all && !["broken", "fixed", "testing"].includes(p.status)) return STATUS[p.status]; return b >= 2 ? STATUS.broken : STATUS.testing;
  };
  const list = B.promises.filter((p) => end || listed(p) <= t); set($("pn"), list.length ? String(list.length) : "");
  let view, f;
  if (end) view = "result"; else if (HL && R[shot]?.view) view = R[shot].view; else if (i === 0) view = "boot"; else if (i === 1) view = "read"; else { f = focus(); view = f.view; }
  if (!f?.p && (view === "crowd" || view === "patch")) view = "read";
  document.querySelectorAll(".view").forEach((v) => v.classList.toggle("on", v.dataset.v === view));
  set($("board"), list.map((p) => { const st = statusAt(p); return `<div class="att ${f?.p === p && !end ? "cur" : ""}"><div><b>${esc(p.title)}</b><span>${esc(p.route)}</span></div><span class="chip ${st[0]}"><i></i>${st[1]}</span></div>`; }).join("") || `<span class="mono muted" style="font-size:13px">${end ? "Nothing to list." : "Not written yet."}</span>`);
  set($("log"), B.events.filter((e) => end || at(e.t) <= t).slice(-7).reverse().map((e) => `<li><time>${fmt(at(e.t))}</time>${esc(short(e.msg.split("\n")[0].replace(/^p(\d) /, "$1. ")))}</li>`).join(""));

  const H = (chip, word, title, lede, when = "") => { $("stchip").className = `chip ${chip}`; set($("stchip"), `<i></i>${word}`); set($("title"), title); set($("lede"), lede); set($("stwhen"), when); };
  if (view === "boot") {
    H("unk", "Booting", "Making a private copy", B.target === "daytona" ? "A fresh Daytona sandbox. Clone, install, start. Every request in this run hits this copy and nothing else." : "A copied folder on this computer. Every request in this run hits the copy and nothing else.");
    set($("bootlog"), B.events.filter((e) => e.agent === "orchestrator" && at(e.t) <= t).map((e) => `<div><span class="t">${fmt(at(e.t))}</span><span>${esc(e.msg.split("\n")[0])}</span></div>`).join(""));
    set($("facts"), B.app ? `<div><span>Copy</span><b>${B.target === "daytona" ? "Daytona sandbox" : "this computer"}</b></div><div><span>Started with</span><b>${esc(B.app.start)}</b></div><div><span>Outbound network</span><b>${esc(egress(B))}</b></div>` : "");
  } else if (view === "read") { const n = readView(); if (n) H("unk", "Reading", "What this app promises", "Doom wrote this list from the app's own code. Now it tries to break each one."); else H("unk", "Reading", "Working out what the app does", "Doom reads the routes, the data and the code in between, then writes down what must never go wrong."); }
  else if (view === "crowd") { const p = f.p, k = B.promises.indexOf(p) + 1, after = (f.x ?? p.tries.filter((y) => at(y.endT) <= t).pop())?.stage !== "before" && i === 3;
    H(after ? "ok" : "bad", after ? "Attacking again" : "Attacking", `${esc(p.title)}. <em class="${after ? "ok" : ""}">${after ? "Same crowd, patched app." : `${B.crowd} at once.`}</em>`, cite(after ? "The same test again, on the app with the fix in. It has to hold one at a time and against the crowd." : p.why), `promise ${k} of ${B.promises.length}`); crowdView(f, animate); }
  else if (view === "patch") { H("unk", "Patching", f.patch ? (f.patch.status === "failed" && !f.patch.files.length ? "That fix won't do." : "Here's the fix.") : "Broken. Now Qwen fixes it.", esc(`${f.p.title}: ${f.p.harm}`), f.patch ? "" : "waiting on Qwen"); patchView(f); }
  else { const h = headline(B), bugs = B.promises.filter(isBug); H(h.tone === "bad" ? "bad" : h.tone === "ok" ? "ok" : "unk", B.status === "error" ? "Stopped" : "Done", h.tone === "unk" ? esc(h.text) : `<em class="${h.tone}">${esc(h.text)}</em>`, B.status === "error" ? "This is a real answer too: the report says what Doom tried." : esc(B.story?.what ?? ""), `${fmt(END)} in total`); resultView();
    $("done").className = `done on ${h.tone === "ok" ? "" : h.tone}`;
    set($("done"), `<p>${bugs.length ? `<b>${s(bugs.length, "bug")}.</b> ${bugs.length === 1 ? "The app was" : "Each was"} fine one at a time and broke at least twice with the crowd${bugs.some((p) => p.attack === "private") ? " (records open to strangers need no crowd)" : ""}. The live site never saw a request.` : B.status === "error" ? "<b>No result.</b> Nothing was sent to a live site." : "<b>Nothing to fix.</b> The same report shows what was tried."}</p><span class="acts">${next() ? `<a class="btn primary" href="run.html?run=${esc(next().id)}">Next demo: ${esc(label(next()))} →</a>` : ""}<a class="btn ${next() ? "ghost" : "primary"}" href="report.html?run=${id}">See the proof report</a></span>`); }
  if (view !== "result") $("done").classList.remove("on");
}

// ---- replay: real pace around every event, long waits squeezed and labelled ----
let marks = [];
function step(now) {
  raf = 0; const dt = Math.min(0.05, (now - last) / 1000); last = now; if (!playing) return;
  const next = marks.find((x) => x > t + 0.01) ?? END, prev = marks.filter((x) => x <= t).pop() ?? 0, gap = next - t;
  const idle = t - prev > 3 && gap > 1.2, speed = idle ? Math.max(4, (next - prev) / 2.2) : 1;
  set($("ff"), idle ? `▸▸ ${Math.round(speed)}× · waiting` : "");
  t = Math.min(END, t + dt * speed); show(true);
  if (t >= END) { playing = false; $("pause").disabled = true; set($("ff"), ""); return; }
  raf = requestAnimationFrame(step);
}
function play() { if (!raf && t < END) { playing = true; last = performance.now(); raf = requestAnimationFrame(step); } }
const pauseText = () => { $("pause").setAttribute("aria-pressed", !playing); $("pause").textContent = playing ? "Pause" : "Resume"; bar.pause(!playing); };
$("pause").onclick = () => { playing = !playing; pauseText(); if (HL) { if (playing) resume(); else hold(); return; } if (playing) play(); };
$("skip").onclick = () => { if (HL) return go(R.length - 1); playing = false; cancelAnimationFrame(raf); raf = 0; t = END; $("pause").disabled = true; set($("ff"), ""); show(false); };

// ---- highlights: the moments worth watching from the real record, each held long enough to read ----
const label = (x) => x.title.replace(/^its own /, "").replace(/^\w/, (c) => c.toUpperCase());
const next = () => { const k = DEMOS.findIndex((x) => x.id === id); return k >= 0 && DEMOS.length > 1 ? DEMOS[(k + 1) % DEMOS.length] : null; };
let R = [], shot = 0, shotAt = 0, left = 0, timer = 0, tick = 0;
function reel() {
  const S = stages(), star = DEMOS.find((x) => x.id === id)?.star, out = [];
  const p = B.promises.find((y) => y.id === star && isBug(y)) ?? B.promises.find((y) => y.status === "fixed") ?? B.promises.find(isBug);
  out.push({ label: "Boot", sh: "Boot", t: Math.max(0, (S[1].a ?? END) - 0.2), hold: 3 });
  if (S[1].a !== null && B.promises.length) out.push({ label: "Break list", sh: "List", t: Math.max(...B.promises.map(listed)) + 0.01, hold: 6, view: "read" });
  if (p) {
    const hit = p.tries.find((x) => x.stage === "before" && x.mode === "crowd" && x.held === false), fix = p.patches.filter((x) => x.diff).pop();
    const clean = p.tries.filter((x) => x.stage !== "before" && x.mode === "crowd" && x.held && (!fix || at(x.t) >= at(fix.t)) && at(x.endT) < END - 0.5), again = clean[1] ?? clean[0];   // the second clean crowd is when Doom calls it fixed
    if (hit) out.push({ label: `${B.crowd} at once`, sh: "Crowd", t: at(hit.endT) + 0.01, hold: 6.5, cls: "r" });
    if (fix) out.push({ label: "The fix", sh: "Fix", t: at(fix.t) + 0.01, hold: 7, cls: "g" });
    if (again) out.push({ label: "Again", sh: "Again", t: at(again.endT) + 0.01, hold: 6, cls: "g" });
  }
  out.push({ label: "Result", sh: "End", t: END, hold: 0 });
  return out;
}
const total = () => R.slice(0, -1).reduce((m, x) => m + x.hold, 0), before = (k) => R.slice(0, k).reduce((m, x) => m + x.hold, 0);
function paint() { // the reel's own bar and clock
  const done = shot >= R.length - 1, el = done ? total() : before(shot) + Math.min(R[shot].hold, (playing ? (performance.now() - shotAt) / 1000 : R[shot].hold - left));
  document.querySelectorAll(".seg").forEach((g, k) => { g.querySelector(".fill").style.width = `${k < shot || done ? 100 : k > shot ? 0 : Math.min(100, ((el - before(k)) / (R[k].hold || 1)) * 100)}%`; if (k === shot) g.setAttribute("aria-current", "step"); else g.removeAttribute("aria-current"); });
  set($("clock"), `${fmt(el)} <span>/ ${fmt(total())}</span>`);
  if (playing && !done) tick = requestAnimationFrame(paint);
}
function go(k) {
  clearTimeout(timer); cancelAnimationFrame(tick); shot = k; t = R[k].t; shown = ""; show(true);
  const end = k >= R.length - 1; $("pause").disabled = end; if (end) { playing = false; pauseText(); }
  left = R[k].hold; if (!end && playing) resume(); else paint();
}
function resume() { shotAt = performance.now() - (R[shot].hold - left) * 1000; clearTimeout(timer); timer = setTimeout(() => go(shot + 1), left * 1000); paint(); }
function hold() { clearTimeout(timer); cancelAnimationFrame(tick); left = Math.max(0, R[shot].hold - (performance.now() - shotAt) / 1000); paint(); }

function start() {
  document.title = `Doom · ${repoName(B)}`;
  set($("repo"), `${esc(repoName(B))} <span>${B.app?.commit ? `· ${esc(B.app.commit.slice(0, 7))}` : ""}</span>`);
  if (HL && !$("story").children.length) {
    R = reel(); $("story").style.gridTemplateColumns = `repeat(${R.length}, minmax(0, 1fr))`;
    $("story").innerHTML = R.map((x, i) => `<button class="seg ${x.cls || ""}" type="button" data-i="${i}"><span class="track"><span class="fill"></span></span><span class="lb"><span class="lg">${x.label}</span><span class="sh">${x.sh}</span><em>${fmt(x.t)}</em></span></button>`).join("");
    document.querySelectorAll(".seg").forEach((g) => (g.onclick = () => { playing = true; pauseText(); go(+g.dataset.i); }));
  }
  if (!HL && !$("story").children.length) {
    $("story").innerHTML = stages().map((x, i) => `<button class="seg ${x.cls || ""}" type="button" data-i="${i}"><span class="track"><span class="fill"></span></span><span class="lb"><span class="lg">${x.label}</span><span class="sh">${x.label.split(" ")[0]}</span><em></em></span></button>`).join("");
    document.querySelectorAll(".seg").forEach((g) => (g.onclick = () => { if (live) return; t = stages()[g.dataset.i].a + 0.05; shown = ""; $("pause").disabled = false; playing = true; pauseText(); show(false); play(); }));
  }
  END = over() ? at(B.endedAt ?? B.updatedAt) : at(B.updatedAt);
  marks = [...new Set([...B.events.map((e) => at(e.t)), ...B.promises.flatMap((p) => p.tries.map((x) => at(x.endT))), END])].sort((a, b) => a - b);
}

function demoNav() {
  const k = DEMOS.findIndex((x) => x.id === id); if (k < 0 || DEMOS.length < 2) return;
  $("demonav").hidden = false;
  set($("demonav"), `<span class="dl">${DEMOS.length} demos</span>` + DEMOS.map((x, i) => `<a href="run.html?run=${esc(x.id)}"${i === k ? ' aria-current="page"' : ""}><span>${i + 1}</span>${esc(label(x))}</a>`).join(""));
}
function follow() { // live
  live = true; document.body.classList.add("is-live"); $("mode").className = "chip live"; set($("mode"), "<i></i>Live"); $("pause").hidden = $("skip").hidden = true; $("stop").hidden = false;
  const es = new EventSource(`api/runs/${id}/events`);
  const clock = setInterval(() => { if (B && !over()) { t = (Date.now() - +new Date(B.startedAt)) / 1000; show(true); } }, 250);
  const finish = () => { es.close(); clearInterval(clock); $("stop").hidden = true; };
  es.onmessage = (e) => { B = JSON.parse(e.data); start(); t = over() ? END : (Date.now() - +new Date(B.startedAt)) / 1000; if (over()) { live = false; finish(); $("mode").className = "chip replay"; set($("mode"), "<i></i>Finished"); $("skip").hidden = $("pause").hidden = false; $("pause").disabled = true; } show(true); };
  es.addEventListener("lost", () => { finish(); set($("title"), "The run stopped."); set($("lede"), "Doom's process ended before the run did. Start it again from the home page."); });
  $("stop").onclick = async () => { $("stop").disabled = true; $("stop").textContent = "Stopping"; await fetch(`api/runs/${id}/stop`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }); };
  window.__ready = true;
}

(async () => {
  await (document.fonts ? document.fonts.ready : 0);
  const get = async (u) => { try { const r = await fetch(u); return r.ok ? await r.json() : null; } catch { return null; } };
  if (!id) { const list = await get("runs/index.json"); if (list?.[0]) return void location.replace(`run.html?run=${list[0].id}`); }
  const all = (await get("runs/index.json")) ?? [], flagged = all.filter((x) => x.demo).sort((a, b) => a.demo.slot - b.demo.slot);
  DEMOS = flagged.length ? flagged : all;
  if (q.get("live") === "1") return follow();
  const local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  B = (local && (await get(`api/runs/${id}`))) || (await get(`runs/${id}/board.json`));
  if (!B) { set($("title"), "No such run."); set($("lede"), '<a href="index.html#proof">See the recorded runs</a>'); window.__ready = true; return; }
  if (!over()) return follow();
  HL = !q.has("full") && !q.has("t");
  END = at(B.endedAt ?? B.updatedAt); start(); demoNav();
  set($("mode"), `<i></i>${HL ? `Highlights<span class="md"> · ${fmt(END)} run in ${fmt(total())}</span>` : `Recorded run · ${new Date(B.startedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}`}`);
  $("full").hidden = false; $("full").href = HL ? `run.html?run=${id}&full=1` : `run.html?run=${id}`; $("full").innerHTML = HL ? `Full run<span class="md"> (${fmt(END)})</span>` : "Highlights";
  if (HL) { if (q.get("end") === "1" || DS.reduced()) go(R.length - 1); else go(0); }
  else if (q.get("end") === "1" || DS.reduced()) $("skip").click();
  else if (q.has("t")) { t = Math.min(END, +q.get("t")); if (q.get("hold") === "1") { playing = false; pauseText(); show(false); } else { show(false); play(); } }
  else { t = 0; show(false); play(); }
  window.__ready = true; window.__run = { stages, reel: () => R, seek: (x) => { clearTimeout(timer); cancelAnimationFrame(tick); playing = false; cancelAnimationFrame(raf); raf = 0; t = x; shown = ""; show(false); }, board: () => B };
})();
