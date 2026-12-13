import { json, normCode } from './_lib.js';
// POST {code, device} -> checks a code, registers the device (up to maxDevices). Called at login and on every app open.
export async function onRequestPost({ request, env }) {
  if (!env.CODES) return json({ ok: false, error: 'off' }, 503);
  let b; try { b = await request.json(); } catch (e) { return json({ ok: false, error: 'bad' }, 400); }
  const code = normCode(b.code), dev = String(b.device || '').slice(0, 64);
  if (code.length !== 9 || !dev) return json({ ok: false, error: 'invalid' }, 403);
  const key = 'code:' + code;
  const rec = await env.CODES.get(key, 'json');
  if (!rec || rec.revoked) return json({ ok: false, error: 'invalid' }, 403);
  if (rec.expires && Date.now() > rec.expires) return json({ ok: false, error: 'expired' }, 403);
  rec.devices = rec.devices || [];
  if (rec.devices.indexOf(dev) < 0) {
    if (rec.devices.length >= (rec.maxDevices || 1)) return json({ ok: false, error: 'devices' }, 403);
    rec.devices.push(dev);
    rec.lastUsed = Date.now();
    await env.CODES.put(key, JSON.stringify(rec));
  }
  return json({ ok: true, name: rec.name || '', expires: rec.expires || null });
}
