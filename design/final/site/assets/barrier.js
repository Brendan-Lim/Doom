/* Barrier · original code, round 1 · PROPOSED, NOT APPROVED.
   Shows Doom's real race test (src/agents/scripts.ts RACE): 9 attacker sandboxes × 6 requests wait at one
   START_AT line, are released at the same instant and run on circuit traces into one endpoint of the app.
   Round "red": every request gets through (the recorded run: 54 of 54). Round "green": one gets through,
   the other 53 are turned back (recorded: 1 of 54).
   Visual voice (thin glitchy red circuit lines on black, mono labels) adapted from Redcircuit,
   https://motionsites.ai/design/cyber-layer (MotionSites, free prompt, class P). No code or video reused.
   Motion is finite: the loop only runs while requests are moving. Reduced motion → end state at once. */
(function () {
  const C = () => {
    const s = getComputedStyle(document.documentElement), v = (n) => s.getPropertyValue(n).trim();
    return { trace: v("--hairline"), line: v("--line"), ink: v("--ink"), ink2: v("--ink-2"), ink3: v("--ink-3"), bad: v("--bad"), badTint: v("--bad-tint"),
      ok: v("--ok"), okTint: v("--ok-tint"), unk: v("--control"), surface: v("--surface-2"), mono: v("--font-mono"), ui: v("--font-ui") };
  };
  const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches || /[?&]reduced=1/.test(location.search);

  class Barrier {
    constructor(canvas, o = {}) {
      this.cv = canvas; this.ctx = canvas.getContext("2d"); this.o = Object.assign({ lanes: 9, per: 6, endpoint: "POST /api/vouchers/redeem", onHit: () => {}, compact: false }, o);
      this.paused = false; this.clock = 0; this.last = 0; this.raf = 0; this.flash = 0; this.glitch = 0; this.label = ""; this.mode = null;
      this.col = C(); this.reset();
      new ResizeObserver(() => { this.layout(); this.draw(); }).observe(canvas);
      (document.fonts ? document.fonts.ready : Promise.resolve()).then(() => { this.col = C(); this.layout(); this.draw(); });
    }
    layout() {
      const r = this.cv.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1);
      if (!r.width) return; this.W = r.width; this.H = r.height; this.cv.width = r.width * dpr; this.cv.height = r.height * dpr; this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const { lanes } = this.o, W = this.W, H = this.H, narrow = W < 520;
      this.x0 = narrow ? 34 : 52; this.gateX = W * (narrow ? 0.34 : 0.31);
      this.tw = Math.max(narrow ? 94 : 112, W * 0.17); this.tx = W - this.tw - (narrow ? 10 : 18);
      this.th = Math.min(H * 0.46, 190); this.ty = H / 2 - this.th / 2 + 8;
      const top = H * 0.14, bot = H * 0.9, gap = (bot - top) / (lanes - 1), pin = Math.min(this.th / (lanes + 1), 11), mid = (lanes - 1) / 2;
      const span = this.tx - this.gateX, base = this.gateX + span * 0.30, step = span * 0.065;
      this.paths = [];
      for (let i = 0; i < lanes; i++) {
        const y = top + i * gap, py = this.ty + this.th / 2 + (i - mid) * pin, bx = base + Math.abs(i - mid) * step;
        const pts = [[this.x0, y], [bx, y], [bx, py], [this.tx, py]];
        const seg = []; let L = 0; for (let k = 1; k < pts.length; k++) { const l = Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]); seg.push(l); L += l; }
        this.paths.push({ pts, seg, L, y, py, gateD: this.gateX - this.x0 });
      }
      if (this.packets && this.packets.every((p) => p.s === "queued")) this.place();
    }
    at(p, d) { d = Math.max(0, Math.min(p.L, d)); let k = 0; while (k < p.seg.length - 1 && d > p.seg[k]) { d -= p.seg[k]; k++; } const a = p.pts[k], b = p.pts[k + 1], t = p.seg[k] ? d / p.seg[k] : 0; return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]; }
    reset() {
      cancelAnimationFrame(this.raf); this.raf = 0; this.mode = null; this.label = ""; this.flash = 0; this.glitch = 0; this.hits = 0; this.arrivals = 0; this.winner = -1;
      this.packets = []; for (let i = 0; i < this.o.lanes; i++) for (let j = 0; j < this.o.per; j++) this.packets.push({ lane: i, j, d: 0, s: "queued", a: 1, heat: 0 });
      this.heat = new Array(this.o.lanes).fill(0); this.heatCol = new Array(this.o.lanes).fill(null);
      if (this.W) { this.place(); this.draw(); }
    }
    place() { if (!this.paths) return; this.packets.forEach((p) => { const path = this.paths[p.lane]; p.d = path.gateD - 10 - p.j * 11; }); }
    pause(v) { this.paused = v; if (!v && this.mode) this.kick(); }
    kick() { if (!this.raf) { this.last = performance.now(); this.raf = requestAnimationFrame((t) => this.tick(t)); } }
    /** Armed: show the countdown on the START_AT line. */
    async hold(ms, label = "armed") {
      if (!this.W) this.layout(); this.place(); this.label = label; this.draw();
      if (reduced()) return; const steps = 3; for (let k = steps; k > 0; k--) { this.label = `T−${k}`; this.draw(); await this.wait(ms / steps); } this.label = "fire"; this.draw();
    }
    wait(ms) { return new Promise((res) => { const go = () => { if (this.paused) return setTimeout(go, 60); const t0 = performance.now(); const tick = () => { if (this.paused) return setTimeout(go, 60); performance.now() - t0 >= ms ? res() : setTimeout(tick, 30); }; tick(); }; go(); }); }
    /** Release all requests at once. mode "red": all get through; "green": first one through, the rest turned back. */
    release(mode) {
      if (!this.W) this.layout();
      this.mode = mode; this.label = "fired"; this.hits = 0; this.arrivals = 0; this.winner = -1; this.packets.forEach((p) => { p.s = "flying"; p.a = 1; p.bounce = 0; });
      if (reduced()) { this.finish(mode, true); return Promise.resolve(); }
      return new Promise((res) => { this.done = res; this.kick(); });
    }
    /** Draw the end state of a round without animating (skip, reduced motion, deep link). */
    finish(mode, notify) {
      if (!this.W) this.layout(); if (!this.W) return; this.hits = 0; this.arrivals = 0; this.winner = -1; this.packets.forEach((p) => { p.s = "flying"; p.a = 1; });
      this.mode = mode; const order = this.packets.slice().sort((a, b) => (this.paths[a.lane].L - a.d) - (this.paths[b.lane].L - b.d));
      order.forEach((p) => { p.d = this.paths[p.lane].L; this.arrive(p, notify); }); this.packets.forEach((p) => { if (p.s === "rejected") { p.bounce = 0; p.d = this.paths[p.lane].L - 30; p.a = 0.25; } }); this.label = ""; this.flash = 0; this.glitch = 0; this.mode = null; this.draw();
    }
    arrive(p, notify) {
      const idx = this.arrivals++;
      if (this.mode === "red" || (this.mode === "green" && this.winner < 0)) {
        p.s = this.mode === "red" ? "hit" : "ok"; if (this.mode === "green") this.winner = idx; this.hits++;
        this.heat[p.lane] = 1; this.heatCol[p.lane] = this.mode === "red" ? this.col.bad : this.col.ok; this.flash = 1; if (this.mode === "red") this.glitch = 1;
      } else { p.s = "rejected"; p.bounce = 1; if (this.heatCol[p.lane] !== this.col.ok) { this.heatCol[p.lane] = this.col.unk; this.heat[p.lane] = Math.max(this.heat[p.lane], 0.5); } }
      if (notify !== false) this.o.onHit({ index: idx, kind: p.s === "hit" ? "red" : p.s, total: this.hits });
    }
    tick(now) {
      this.raf = 0; const dt = Math.min(48, now - this.last); this.last = now; if (this.paused) return;
      const speed = this.W * 0.62 / 1000; let moving = 0;
      for (const p of this.packets) {
        const L = this.paths[p.lane].L;
        if (p.s === "flying") { p.d += speed * dt * (1 + (p.lane % 3) * 0.04); if (p.d >= L) { p.d = L; this.arrive(p); } else moving++; }
        else if (p.s === "rejected" && p.bounce > 0) { p.bounce = Math.max(0, p.bounce - dt / 420); p.d = L - 30 * Math.sin((1 - p.bounce) * Math.PI / 2); p.a = 0.25 + 0.75 * p.bounce; if (p.bounce > 0) moving++; }
      }
      this.flash = Math.max(0, this.flash - dt / 380); this.glitch = Math.max(0, this.glitch - dt / 260);
      this.draw();
      if (moving || this.flash > 0 || this.glitch > 0) this.kick();
      else if (this.mode) { this.mode = null; this.label = ""; this.draw(); const d = this.done; this.done = null; d && d(); }
    }
    draw() {
      const g = this.ctx, c = this.col, W = this.W, H = this.H; if (!W) return; g.clearRect(0, 0, W, H);
      const mono = (px, w = 500) => `${w} ${px}px ${c.mono}`;
      // circuit traces
      this.paths.forEach((p, i) => {
        g.lineWidth = 1; g.strokeStyle = c.trace; g.beginPath(); p.pts.forEach(([x, y], k) => (k ? g.lineTo(x, y) : g.moveTo(x, y))); g.stroke();
        if (this.heat[i] > 0 && this.heatCol[i]) { g.save(); g.globalAlpha = this.heatCol[i] === c.unk ? 0.3 : this.heatCol[i] === c.ok ? 0.9 : 0.5; g.strokeStyle = this.heatCol[i]; g.lineWidth = 1.2; g.beginPath(); p.pts.forEach(([x, y], k) => (k ? g.lineTo(x, y) : g.moveTo(x, y))); g.stroke(); g.restore(); }
        // attacker sandbox node
        g.fillStyle = c.surface; g.strokeStyle = c.line; g.lineWidth = 1; g.fillRect(4, p.y - 8, this.x0 - 12, 16); g.strokeRect(4.5, p.y - 7.5, this.x0 - 13, 15);
        g.fillStyle = c.ink3; g.font = mono(this.W < 520 ? 8.5 : 9.5); g.textBaseline = "middle"; g.fillText((this.W < 520 ? "" : "sbx ") + (i + 1), 9, p.y + 0.5);
        // pin stub
        g.fillStyle = c.line; g.fillRect(this.tx - 4, p.py - 1, 4, 2);
      });
      // START_AT gate
      g.save(); g.setLineDash([3, 4]); g.strokeStyle = this.label ? c.ink2 : c.line; g.lineWidth = 1; g.beginPath(); g.moveTo(this.gateX, 18); g.lineTo(this.gateX, H - 8); g.stroke(); g.restore();
      g.fillStyle = this.label ? c.ink : c.ink3; g.font = mono(10, 600); g.textBaseline = "alphabetic"; g.fillText("START_AT" + (this.label ? "  " + this.label : ""), this.gateX + 6, 14);
      // target
      const f = this.flash, tc = this.lastTone();
      g.fillStyle = f > 0 && tc ? mix(c.surface, tc === c.bad ? c.badTint : c.okTint, Math.min(1, f * 1.4)) : c.surface; g.fillRect(this.tx, this.ty, this.tw, this.th);
      g.lineWidth = 1 + f; g.strokeStyle = f > 0 && tc ? tc : this.endTone() || c.line; g.strokeRect(this.tx + 0.5, this.ty + 0.5, this.tw - 1, this.th - 1);
      if (this.glitch > 0) { g.save(); g.globalAlpha = this.glitch; g.fillStyle = c.bad; for (let k = 0; k < 4; k++) { const y = this.ty + ((k * 37 + Math.floor(this.clock++ * 7)) % this.th); g.fillRect(this.tx + (k % 2 ? -6 : 3), y, this.tw * (0.3 + 0.15 * k), 1.5); } g.restore(); }
      g.textBaseline = "alphabetic"; g.fillStyle = c.ink; g.font = `600 ${this.W < 520 ? 12 : 14}px ${c.ui}`; g.fillText("your app", this.tx + 10, this.ty + 22);
      g.fillStyle = c.ink3; g.font = mono(this.W < 520 ? 8.5 : 9.5); g.fillText("sandbox copy", this.tx + 10, this.ty + 37);
      if (this.o.note && this.W >= 520) { g.fillStyle = c.ink2; g.font = mono(this.W < 520 ? 8.5 : 9.5); this.o.note.split("\n").forEach((ln, k, arr) => g.fillText(ln, this.tx + 10, this.ty + this.th - 12 - (arr.length - 1 - k) * 14)); }
      if (this.hits) { const st = this.endTone() === c.ok ? "1 claim" : this.hits + " claims"; g.fillStyle = this.endTone(); g.font = `700 ${this.W < 520 ? 12 : 14}px ${c.mono}`; g.fillText(st, this.tx + 10, this.ty + 62); }
      // endpoint label
      g.fillStyle = c.ink2; g.font = mono(this.W < 520 ? 8.5 : 10, 500); const ep = this.o.endpoint; const tw = g.measureText(ep).width; g.fillText(ep, Math.max(this.gateX + 6, this.tx + this.tw - tw), this.ty - 10);
      // requests
      for (const p of this.packets) {
        const path = this.paths[p.lane], [x, y] = this.at(path, p.d);
        const col = p.s === "hit" ? c.bad : p.s === "ok" ? c.ok : p.s === "rejected" ? c.unk : this.mode === "red" || this.mode === "green" ? c.ink : c.ink2;
        if (p.s === "flying") { const [tx2, ty2] = this.at(path, p.d - 26); const gr = g.createLinearGradient(tx2, ty2, x, y); gr.addColorStop(0, "rgba(0,0,0,0)"); gr.addColorStop(1, col); g.strokeStyle = gr; g.lineWidth = 1.6; g.beginPath(); g.moveTo(tx2, ty2); g.lineTo(x, y); g.stroke(); }
        if (p.s === "hit" || p.s === "ok") continue; // absorbed into the app; the count shows them
        g.save(); g.globalAlpha = p.a; g.fillStyle = col; if (p.s === "flying") { g.shadowColor = col; g.shadowBlur = 8; } g.fillRect(x - 3, y - 1.5, 6, 3); g.restore();
      }
    }
    lastTone() { return this.mode === "red" ? this.col.bad : this.mode === "green" ? this.col.ok : this.endTone(); }
    endTone() { return this.hits === 0 ? null : this.packets.some((p) => p.s === "ok") ? this.col.ok : this.packets.some((p) => p.s === "hit") ? this.col.bad : null; }
  }
  function mix(a, b, t) { const h = (s) => s.replace("#", "").match(/../g).map((x) => parseInt(x, 16)); const A = h(a), B = h(b); return "rgb(" + A.map((v, i) => Math.round(v + (B[i] - v) * t)).join(",") + ")"; }
  window.Barrier = Barrier;
})();
