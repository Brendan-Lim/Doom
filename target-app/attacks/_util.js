export const BASE = (process.env.BASE_URL || process.argv[2] || 'http://localhost:3000').replace(/\/$/, '');
export const N = Number(process.env.N || 50);
// START_AT=<epoch ms> lets many sandboxes fire at the same instant.
export const barrier = async () => {
  const at = Number(process.env.START_AT || 0);
  if (at > Date.now()) await new Promise((r) => setTimeout(r, at - Date.now()));
};
export async function j(path, opts = {}) {
  const r = await fetch(BASE + path, { ...opts, headers: { 'content-type': 'application/json', ...(opts.headers || {}) } });
  return { status: r.status, body: await r.json().catch(() => null) };
}
