// Shared helpers for the access-code API (Cloudflare Pages Functions + KV binding "CODES")
export const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });

export const normCode = c => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8).replace(/^(.{4})(.*)$/, '$1-$2');

const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no I, O, 0, 1
export function makeCode() {
  const b = new Uint8Array(8); crypto.getRandomValues(b);
  const s = Array.from(b, x => ALPHA[x % ALPHA.length]).join('');
  return s.slice(0, 4) + '-' + s.slice(4);
}

export function safeEqual(a, b) {
  a = String(a || ''); b = String(b || '');
  let d = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) d |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return d === 0;
}
