// Home page wiring: start a live run when this computer can, otherwise replay a saved one.
import { STATUS, crowdAfter, crowdBefore, headline, isBug, metric, repoName, squares } from "./words.js";

const $ = (id) => document.getElementById(id), esc = (v) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const get = async (u) => { try { const r = await fetch(u); return r.ok ? await r.json() : null; } catch { return null; } };
const local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
const api = local ? await get("api/health") : null, saved = (await get("runs/index.json")) ?? [];
const name = (v) => v.trim().replace(/^git@github\.com:/, "").replace(/^(https?:\/\/)?(www\.)?github\.com\//i, "").replace(/(\.git)?\/*$/, "").split("/").slice(0, 2).join("/").toLowerCase();

const say = (html) => { $("pitch").innerHTML = html; document.querySelector(".side").classList.add("msg"); };
// The demo tiles, from the run index (the HTML holds the same three as a fallback).
const demos = (await window.__demos) ?? [];
if (demos.length === 3) $("pick").querySelector(".demos").innerHTML = demos.map((x, i) => `<a href="run.html?run=${esc(x.id)}"><i>Demo ${i + 1}</i><b>${esc(x.title.replace(/^its own /, "").replace(/^\w/, (c) => c.toUpperCase()))}</b><span>${esc(x.demo.pitch)}</span></a>`).join("");
// On the computer Doom runs on, paste any repo; everywhere else, pick one of the recorded runs.
if (api?.live) {
  $("foot").textContent = "Live runs use your own Daytona and Qwen keys.";
  $("pick").hidden = true; $("go").hidden = false;
  $("pitch").textContent = "Paste a repo. Doom learns what your app does, sends 100 users at it in the same instant, and fixes what breaks.";
}
$("go").onsubmit = async (e) => {
  e.preventDefault(); const v = $("r").value, btn = e.target.querySelector("button");
  const known = saved.find((x) => name(x.repo) === name(v));
  if (!v.trim()) { $("r").focus(); return say(`Paste a public GitHub repo, or ${watch()}.`); }
  if (!api?.live) return known ? void (location.href = `run.html?run=${known.id}`) : say(`Live runs start on the computer Doom runs on. Here you can ${watch()}.`);
  btn.disabled = true;
  try {
    const r = await fetch("api/runs", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ repo: v }) }), j = await r.json();
    if (r.ok) return void (location.href = `run.html?run=${j.id}&live=1`);
    say(`<span class="err">${esc(j.error)}</span>${j.id ? ` <a href="run.html?run=${esc(j.id)}&live=1">Watch that run</a>` : ""}`);
  } catch { say('<span class="err">Doom is not answering. Is it still running on this computer?</span>'); }
  btn.disabled = false;
};
const watch = () => (saved[0] ? `<a href="run.html?run=${esc(saved[0].id)}">watch Doom break ${esc(saved[0].title)}</a>` : '<a href="https://github.com/Brendan-Lim/Doom">set Doom up</a>');

// ---- proof: one card per saved run, drawn from its board ----
const boards = (await Promise.all(saved.map(async (x) => ({ x, b: await get(`runs/${x.id}/board.json`) })))).filter((y) => y.b);
const secs = (b) => Math.round((+new Date(b.endedAt) - +new Date(b.startedAt)) / 1000), clock = (n) => `${Math.floor(n / 60)} min ${n % 60} s`;
$("samples").innerHTML = boards.map(({ x, b }) => {
  const p = b.promises.find((y) => y.id === x.star) ?? b.promises.find(isBug) ?? b.promises[0], t0 = p && crowdBefore(p), t1 = p && p.status === "fixed" && crowdAfter(p), m0 = p && metric(p, t0), m1 = p && metric(p, t1), bad = p && isBug(p);
  const count = {}; b.promises.forEach((y) => (count[y.status] = (count[y.status] || 0) + 1));
  return `<a class="sample" href="run.html?run=${esc(x.id)}"><div><div class="repo">${esc(repoName(b))}${x.about ? ` · ${esc(x.about)}` : ""}</div><h3>${esc(p ? p.title : headline(b).text)}</h3><p class="bug">${esc(p ? (bad ? p.harm : `${headline(b).text} ${m0?.say ?? ""}`) : b.error)}</p></div>
    ${m0 ? `<div><div class="ba"><span class="n ${bad ? "bad" : "ok"}">${m0.n}</span>${m1 ? `<span class="arrow">→</span><span class="n ok">${m1.n}</span>` : ""}</div><div class="l">${esc(m0.unit)} out of ${t0.sent}${m1 ? ", before → after the fix" : ""}</div></div>
    <div class="pair"><div><canvas data-n="${t0.sent}" data-sq="${squares(p, t0)}"></canvas><span class="k">${t1 ? "before" : "the crowd"}</span></div>${t1 ? `<div><canvas data-n="${t1.sent}" data-sq="${squares(p, t1)}"></canvas><span class="k">after</span></div>` : ""}</div>` : ""}
    <div class="mix">${Object.entries(count).map(([k, n]) => `<span class="chip ${STATUS[k][0]}"><i></i>${n} ${STATUS[k][1]}</span>`).join("")}</div>
    <div class="foot"><span class="mono">${new Date(b.startedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short" })} · ${clock(secs(b))}</span><span class="go">Watch it →</span></div></a>`;
}).join("") || '<p class="muted">No recorded runs here yet.</p>';
document.querySelectorAll("canvas[data-sq]").forEach((c) => { c.setAttribute("aria-hidden", "true"); window.crowdPicture(c, c.dataset.sq); });

// ---- one run to scale ----
const first = boards.find((y) => y.b.promises.some(isBug)) ?? boards[0];
if (first) {
  const { b } = first, total = +new Date(b.endedAt) - +new Date(b.startedAt), CLS = { booting: "boot", reading: "plan", attacking: "race", patching: "patch", checking: "rerun" };
  $("bar").innerHTML = b.statusLog.filter((y) => CLS[y.status]).map((y, k, L) => { const end = L[k + 1]?.t ?? b.endedAt; return `<i class="${CLS[y.status]}" style="width:${((+new Date(end) - +new Date(y.t)) / total) * 100}%"></i>`; }).join("");
  $("tl-name").textContent = repoName(b); $("tl-end").textContent = `0 → ${clock(secs(b))}`; $("tl").hidden = false;

  // ---- how it works: that run's break list ----
  $("sample-list").innerHTML = `<div class="read-h"><span><b>What Doom wrote</b> · ${esc(repoName(b))}</span><span>recorded ${new Date(b.startedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}</span></div><ol class="rank">${b.promises.slice(0, 4).map((p, k) => `<li><span class="s">${k + 1}</span><div><span class="rt">${esc(p.title)}</span><ul class="why"><li>${esc(p.why)}</li></ul><span class="file2">${esc(p.route)}${p.file ? `<br>${esc(p.file)}${p.line ? `:${p.line}` : ""}` : ""}</span></div><span class="chip ${STATUS[p.status][0]}"><i></i>${STATUS[p.status][1]}</span></li>`).join("")}</ol><div class="read-f">Word for word from the run. This is one repo's list; yours will be different.</div>`;
}
window.__home = true;
