// What a run's numbers mean, in plain words. The only place that turns a board into sentences:
// the site, the proof report (src/report.ts) and the pull request (src/pr.ts) all use it.

export const STATUS = {
  listed: ["unk", "waiting"], testing: ["unk", "testing"], held: ["ok", "held"], broken: ["bad", "broke"], fixed: ["ok", "fixed"],
  unproven: ["warn", "not proven"], "not-crowd": ["warn", "not a crowd bug"], untested: ["unk", "not tested"],
};
export const ATTACK = { limit: "Everyone grabs the same thing", "keep-all": "Everyone saves at once", private: "A stranger asks for records" };

export const s = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;
export const isBug = (p) => p.status === "broken" || p.status === "fixed";
export const fixOf = (p) => (p.status === "fixed" ? [...p.patches].reverse().find((x) => x.status === "applied") : undefined);

export const fixer = (b, p) => (p.fixedBy ? b.promises.find((x) => x.id === p.fixedBy) : undefined);

/** What went wrong in one try, as one number: wins over the limit are shown as wins, saves as losses. */
export function metric(p, t) {
  if (!t || t.observed === null) return null;
  if (p.attack === "keep-all") return { n: Math.max(0, t.allowed - t.observed), unit: "lost", say: t.observed >= t.allowed ? `all ${t.allowed} saves are there` : `${t.allowed} saves accepted, ${t.allowed - t.observed} lost` };
  if (p.attack === "private") return { n: t.observed, unit: "read", say: t.observed ? `${s(t.observed, "record")} read without logging in` : "nothing came back" };
  return { n: t.observed, unit: "got it", say: `${t.observed} got it, ${t.allowed} allowed` };
}

/** Worst crowd on the app as it came, and the last good crowd on the app as Doom left it. */
export const crowdBefore = (p) => { const c = p.tries.filter((t) => t.stage === "before" && t.mode === "crowd" && t.observed !== null); return c.find((t) => !t.held) ?? c[0]; };
export const crowdAfter = (p) => [...p.tries].reverse().find((t) => t.stage !== "before" && t.mode === "crowd" && t.held);
export const alone = (p) => p.tries.find((t) => t.stage === "before" && t.mode === "one-by-one");

/** Which of the crowd's squares are lit: 'y' got through, 'x' accepted but lost, '.' turned away. */
/** A note for people: when the test itself could not be set up, say so plainly. The raw reason stays in the log. */
export const plainNote = (p) => (p.status === "untested" && /^(could not set up the test|no request was accepted|fire: |setup|perUser|check: )/.test(p.note ?? "") ? "Doom could not set up a fair test for this one, so it says nothing about the app." : p.note ?? "");

/** Columns for a picture of n people: 10 x 10 for a crowd of 100, 9 wide for older runs of 54. */
export const gridCols = (n) => (n >= 64 ? 10 : n > 18 ? 9 : Math.max(3, Math.ceil(n / 2)));

export function squares(p, t) {
  if (!t) return "";
  if (p.attack !== "keep-all") return [...t.outcomes].map((c) => (c === "y" ? "y" : ".")).join("");
  let keep = Math.min(t.observed ?? 0, t.accepted);
  return [...t.outcomes].map((c) => (c !== "y" ? "." : keep-- > 0 ? "y" : "x")).join("");
}

export function tally(b) {
  const bugs = b.promises.filter(isBug), n = (st) => b.promises.filter((p) => p.status === st).length;
  return { bugs: bugs.length, fixed: n("fixed"), broken: n("broken"), held: n("held"), other: n("unproven") + n("not-crowd") + n("untested"), total: b.promises.length };
}

/** One line that says how the run ended. tone: ok | bad | unk */
export function headline(b) {
  const t = tally(b);
  if (b.status === "error") return { tone: "unk", text: b.error === "Stopped." ? "Stopped before the end." : "Doom can't run this one." };
  if (b.status !== "done") return { tone: "unk", text: "Still running." };
  if (!t.total) return { tone: "unk", text: "No promise here that a crowd could break." };
  if (!t.bugs) return t.held ? { tone: "ok", text: `Nothing broke. ${s(t.held, "promise")} held.` } : { tone: "unk", text: "No result. The tests could not run." };
  if (!t.broken) return { tone: "ok", text: t.bugs === 1 ? "1 bug proven. Fixed." : `${t.bugs} bugs proven. All fixed.` };
  return { tone: "bad", text: t.fixed ? `${t.bugs} bugs proven. ${t.fixed} fixed, ${t.broken} still open.` : `${s(t.bugs, "bug")} proven. Not fixed yet.` };
}

export const repoName = (b) => (b.repo.startsWith("/") ? b.repo.split("/").filter(Boolean).pop() : b.repo.replace(/^https:\/\/(www\.)?github\.com\//, ""));
export const egress = (b) => ({ blocked: "cut after install", restricted: "limited by the sandbox's policy", open: "open" })[b.app?.egress] ?? "unknown";
