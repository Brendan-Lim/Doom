/* Preview helpers · PROPOSED, NOT APPROVED. No dependencies. */
(function () {
  const DS = (window.DS = window.DS || {});
  DS.reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches || /[?&]reduced=1/.test(location.search);
  DS.ease = { inOut3: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2), out3: (t) => 1 - Math.pow(1 - t, 3) };
  DS.lerp = (a, b, t) => a + (b - a) * t;
  /* Under reduced motion every tween/sleep resolves immediately at its end state, so sequences stay identical. */
  DS.sleep = (ms) => new Promise((r) => setTimeout(r, DS.reduced() ? 0 : ms));
  DS.tween = (dur, fn, ease) => new Promise((res) => { if (DS.reduced() || dur <= 0) { fn(1); return res(); } const t0 = performance.now(), e = ease || DS.ease.inOut3; (function step(now) { const t = Math.min(1, (now - t0) / dur); fn(e(t), t); t < 1 ? requestAnimationFrame(step) : res(); })(t0); });
  /* Serial queue for playback controls (Run / Replay / Step / Skip / Reset): a newer action cancels an older run at its
     next stage boundary; runs never interleave. Usage: const q = DS.queue(); runBtn.onclick = () => q(async (cancelled) => {...}) */
  DS.queue = () => { let gen = 0, chain = Promise.resolve(); return (fn) => { const my = ++gen, cancelled = () => my !== gen; chain = chain.then(() => (cancelled() ? null : fn(cancelled))).catch((e) => console.error(e)); return chain; }; };
  /* Place a marker on real SVG geometry (Dotted Path Traveller / Animated SVG Edge technique) */
  DS.along = (path, t) => path.getPointAtLength(path.getTotalLength() * t);
  /* Roving tab stop for a composite widget (graph, grid, rail): one tab stop, arrows move by geometry */
  DS.roving = (items, { start = 0, onActivate } = {}) => {
    let cur = items[start]; const set = (el) => { items.forEach((x) => (x.tabIndex = x === el ? 0 : -1)); cur = el; }; set(cur);
    const live = document.createElement("div"); live.className = "sr-only"; live.setAttribute("aria-live", "polite"); document.body.appendChild(live);
    const dirs = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] };
    items.forEach((el) => { el.addEventListener("focus", () => set(el)); el.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onActivate && onActivate(el); live.textContent = (el.getAttribute("aria-label") || el.textContent).trim() + " selected."; return; }
      const d = dirs[e.key]; if (!d) return; e.preventDefault(); const a = el.getBoundingClientRect(), ac = [a.x + a.width / 2, a.y + a.height / 2]; let best = null, bs = Infinity;
      items.forEach((o) => { if (o === el || o.offsetParent === null) return; const r = o.getBoundingClientRect(), dx = r.x + r.width / 2 - ac[0], dy = r.y + r.height / 2 - ac[1], along = dx * d[0] + dy * d[1]; if (along <= 4) return; const s = along + Math.abs(dx * d[1] - dy * d[0]) * 2.5; if (s < bs) { bs = s; best = o; } });
      if (best) { set(best); best.focus(); } }); });
    return { set, get: () => cur, announce: (t) => (live.textContent = t) };
  };
  DS.study = (title, truth) => `<div class="study" role="note"><span>DESIGN STUDY · NOT APPROVED · ${title} · ${truth || "synthetic data · nothing computed"}</span><a href="index.html">All previews</a></div>`;
})();
