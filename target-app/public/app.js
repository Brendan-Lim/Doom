// CampusCart client bundle. Deliberately leaky: this is what the scout agent reads.
const CONFIG = {
  apiBase: '/api',
  promoCode: 'XMAS50', // TODO remove before launch: one-use launch promo
  analyticsKey: 'demo_pk_FAKE_campuscart_0000', // fake, not a real key
  userRoute: (id) => `/api/users/${id}`, // ids are sequential integers
};
const currentUserId = 7;
let me = null;
const $ = (id) => document.getElementById(id);
const headers = () => ({ 'content-type': 'application/json', ...(me?.role === 'admin' ? { 'x-role': 'admin' } : {}) });

async function loadMe() {
  me = await (await fetch(CONFIG.userRoute(currentUserId))).json();
  $('who').textContent = me.name;
  if (me.role === 'admin') $('adminCard').hidden = false; // admin is only hidden in the UI
}
async function post(path, body, out) {
  const r = await fetch(path, { method: 'POST', headers: headers(), body: JSON.stringify(body) });
  $(out).textContent = JSON.stringify(await r.json());
}
$('redeem').onclick = () => post('/api/vouchers/redeem', { code: $('code').value, userId: currentUserId }, 'redeemOut');
$('save').onclick = () => post('/api/boards/save', { board: 'team', text: $('note').value }, 'saveOut');
$('export').onclick = async () => console.log(await (await fetch('/api/admin/export', { headers: headers() })).json());
loadMe();
