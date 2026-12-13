import { json, makeCode, safeEqual } from './_lib.js';
// Admin API. Every call needs the header  x-admin-key: <ADMIN_KEY env variable>
export async function onRequestPost({ request, env }) {
  if (!env.CODES || !env.ADMIN_KEY) return json({ ok: false, error: 'off' }, 503);
  if (!safeEqual(request.headers.get('x-admin-key'), env.ADMIN_KEY)) return json({ ok: false, error: 'auth' }, 401);
  let b; try { b = await request.json(); } catch (e) { return json({ ok: false, error: 'bad' }, 400); }
  const act = b.action;
  if (act === 'create') {
    const n = Math.min(Math.max(parseInt(b.count) || 1, 1), 50);
    const days = parseInt(b.days) || 0;
    const maxDevices = Math.min(Math.max(parseInt(b.devices) || 1, 1), 10);
    const out = [];
    for (let i = 0; i < n; i++) {
      const code = makeCode();
      const rec = { name: String(b.name || '').slice(0, 60), created: Date.now(), expires: days > 0 ? Date.now() + days * 864e5 : null, maxDevices, devices: [], revoked: false };
      await env.CODES.put('code:' + code, JSON.stringify(rec));
      out.push({ code, ...rec });
    }
    return json({ ok: true, codes: out });
  }
  if (act === 'list') {
    const l = await env.CODES.list({ prefix: 'code:', limit: 1000 });
    const items = await Promise.all(l.keys.map(async k => ({ code: k.name.slice(5), ...(await env.CODES.get(k.name, 'json')) })));
    items.sort((a, c) => (c.created || 0) - (a.created || 0));
    return json({ ok: true, codes: items });
  }
  if (act === 'revoke' || act === 'restore') {
    const key = 'code:' + String(b.code || '');
    const rec = await env.CODES.get(key, 'json');
    if (!rec) return json({ ok: false, error: 'none' }, 404);
    rec.revoked = act === 'revoke';
    await env.CODES.put(key, JSON.stringify(rec));
    return json({ ok: true });
  }
  if (act === 'reset') { // free the device slots of a code
    const key = 'code:' + String(b.code || '');
    const rec = await env.CODES.get(key, 'json');
    if (!rec) return json({ ok: false, error: 'none' }, 404);
    rec.devices = [];
    await env.CODES.put(key, JSON.stringify(rec));
    return json({ ok: true });
  }
  if (act === 'delete') { await env.CODES.delete('code:' + String(b.code || '')); return json({ ok: true }); }
  return json({ ok: false, error: 'bad' }, 400);
}
