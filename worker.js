const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET,POST,PUT,OPTIONS",
  "access-control-allow-headers": "Content-Type, Authorization, X-Admin-Key",
  "access-control-max-age": "86400",
  "cache-control": "no-store"
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS, "content-type": "application/json; charset=utf-8" }
  });
}
function normCode(value) {
  const s = String(value || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
  return s.length > 4 ? s.slice(0, 4) + "-" + s.slice(4) : s;
}
const ALPHA = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
function makeCode() {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  const s = Array.from(bytes, b => ALPHA[b % ALPHA.length]).join("");
  return s.slice(0, 4) + "-" + s.slice(4);
}
function b64url(bytes) {
  let s = "";
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function unb64url(s) {
  s = s.replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  const raw = atob(s);
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}
async function hmacKey(secret) {
  return crypto.subtle.importKey("raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}
async function makeToken(env, code, device) {
  const payload = b64url(new TextEncoder().encode(JSON.stringify({
    c: code, d: device, e: Date.now() + 30 * 86400000
  })));
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(env.SESSION_SECRET),
    new TextEncoder().encode(payload));
  return payload + "." + b64url(sig);
}
async function readToken(request, env) {
  const auth = request.headers.get("authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  const parts = token.split(".");
  if (parts.length !== 2 || !env.SESSION_SECRET) return null;
  try {
    const ok = await crypto.subtle.verify("HMAC", await hmacKey(env.SESSION_SECRET),
      unb64url(parts[1]), new TextEncoder().encode(parts[0]));
    if (!ok) return null;
    const p = JSON.parse(new TextDecoder().decode(unb64url(parts[0])));
    if (!p.c || !p.d || !p.e || Date.now() > p.e) return null;
    const rec = await env.DB.prepare(
      "SELECT code, expires_at, revoked FROM access_codes WHERE code = ?"
    ).bind(p.c).first();
    if (!rec || rec.revoked || (rec.expires_at && Date.now() > rec.expires_at)) return null;
    const dev = await env.DB.prepare(
      "SELECT device_id FROM devices WHERE code = ? AND device_id = ?"
    ).bind(p.c, p.d).first();
    if (!dev) return null;
    return { code: p.c, device: p.d };
  } catch (_) { return null; }
}
async function ipHash(request) {
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  return b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ip)));
}
async function rateLimited(request, env) {
  const ip = await ipHash(request);
  const since = Date.now() - 10 * 60 * 1000;
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM auth_attempts WHERE ip_hash = ? AND created_at > ?"
  ).bind(ip, since).first();
  return { ip, limited: Number(row?.n || 0) >= 12 };
}
async function failedAttempt(env, ip) {
  await env.DB.prepare("INSERT INTO auth_attempts (ip_hash, created_at) VALUES (?, ?)")
    .bind(ip, Date.now()).run();
  // Opportunistic cleanup; keep the table small.
  await env.DB.prepare("DELETE FROM auth_attempts WHERE created_at < ?")
    .bind(Date.now() - 86400000).run();
}
async function redeem(request, env) {
  if (!env.DB || !env.SESSION_SECRET) return json({ ok: false, error: "off" }, 503);
  let body;
  try { body = await request.json(); } catch (_) { return json({ ok: false, error: "bad" }, 400); }
  const code = normCode(body.code);
  const device = String(body.device || "").slice(0, 80);
  if (code.length !== 9 || !device) return json({ ok: false, error: "invalid" }, 403);

  const rate = await rateLimited(request, env);
  if (rate.limited) return json({ ok: false, error: "rate" }, 429);

  const rec = await env.DB.prepare(
    "SELECT code, name, created_at, expires_at, max_devices, revoked FROM access_codes WHERE code = ?"
  ).bind(code).first();

  if (!rec || rec.revoked || (rec.expires_at && Date.now() > rec.expires_at)) {
    await failedAttempt(env, rate.ip);
    return json({ ok: false, error: rec?.expires_at && Date.now() > rec.expires_at ? "expired" : "invalid" }, 403);
  }

  const existing = await env.DB.prepare(
    "SELECT device_id FROM devices WHERE code = ? AND device_id = ?"
  ).bind(code, device).first();
  if (!existing) {
    const count = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM devices WHERE code = ?"
    ).bind(code).first();
    if (Number(count?.n || 0) >= Number(rec.max_devices || 1)) {
      return json({ ok: false, error: "devices" }, 403);
    }
    await env.DB.prepare(
      "INSERT INTO devices (code, device_id, first_seen, last_seen) VALUES (?, ?, ?, ?)"
    ).bind(code, device, Date.now(), Date.now()).run();
  } else {
    await env.DB.prepare(
      "UPDATE devices SET last_seen = ? WHERE code = ? AND device_id = ?"
    ).bind(Date.now(), code, device).run();
  }

  const token = await makeToken(env, code, device);
  return json({
    ok: true, token, name: rec.name || "",
    expires: rec.expires_at || null
  });
}
async function userData(request, env, method) {
  const who = await readToken(request, env);
  if (!who) return json({ ok: false, error: "auth" }, 401);
  if (method === "GET") {
    const row = await env.DB.prepare(
      "SELECT data_json, updated_at FROM user_data WHERE code = ?"
    ).bind(who.code).first();
    return json({ ok: true, data: row ? JSON.parse(row.data_json) : null,
      updatedAt: row?.updated_at || null });
  }
  let body;
  try { body = await request.json(); } catch (_) { return json({ ok: false, error: "bad" }, 400); }
  if (!body || typeof body.data !== "object" || body.data === null) {
    return json({ ok: false, error: "bad" }, 400);
  }
  const raw = JSON.stringify(body.data);
  if (raw.length > 1000000) return json({ ok: false, error: "large" }, 413);
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO user_data (code, data_json, updated_at) VALUES (?, ?, ?) " +
    "ON CONFLICT(code) DO UPDATE SET data_json = excluded.data_json, updated_at = excluded.updated_at"
  ).bind(who.code, raw, now).run();
  return json({ ok: true, updatedAt: now });
}
async function admin(request, env) {
  if (!env.DB || !env.ADMIN_KEY) return json({ ok: false, error: "off" }, 503);
  const provided = request.headers.get("x-admin-key") || "";
  let diff = provided.length ^ env.ADMIN_KEY.length;
  for (let i = 0; i < Math.max(provided.length, env.ADMIN_KEY.length); i++)
    diff |= (provided.charCodeAt(i) || 0) ^ (env.ADMIN_KEY.charCodeAt(i) || 0);
  if (diff !== 0) return json({ ok: false, error: "auth" }, 401);
  let b;
  try { b = await request.json(); } catch (_) { return json({ ok: false, error: "bad" }, 400); }
  const act = b.action;
  if (act === "create") {
    const count = Math.min(Math.max(parseInt(b.count, 10) || 1, 1), 50);
    const days = Math.max(parseInt(b.days, 10) || 0, 0);
    const maxDevices = Math.min(Math.max(parseInt(b.devices, 10) || 3, 1), 10);
    const out = [];
    for (let i = 0; i < count; i++) {
      let code;
      for (let tries = 0; tries < 10; tries++) {
        code = makeCode();
        try {
          await env.DB.prepare(
            "INSERT INTO access_codes (code, name, created_at, expires_at, max_devices, revoked) VALUES (?, ?, ?, ?, ?, 0)"
          ).bind(code, String(b.name || "").slice(0, 60), Date.now(),
            days > 0 ? Date.now() + days * 86400000 : null, maxDevices).run();
          break;
        } catch (e) { if (tries === 9) throw e; }
      }
      out.push({ code, name: String(b.name || "").slice(0, 60),
        created: Date.now(), expires: days > 0 ? Date.now() + days * 86400000 : null,
        maxDevices, devices: [], revoked: false });
    }
    return json({ ok: true, codes: out });
  }
  if (act === "list") {
    const result = await env.DB.prepare(
      "SELECT c.code, c.name, c.created_at, c.expires_at, c.max_devices, c.revoked, " +
      "COUNT(d.device_id) AS device_count FROM access_codes c " +
      "LEFT JOIN devices d ON d.code = c.code GROUP BY c.code ORDER BY c.created_at DESC LIMIT 1000"
    ).all();
    const codes = (result.results || []).map(r => ({
      code: r.code, name: r.name, created: r.created_at, expires: r.expires_at,
      maxDevices: r.max_devices, devices: Array(Number(r.device_count || 0)).fill(true),
      revoked: !!r.revoked
    }));
    return json({ ok: true, codes });
  }
  if (act === "revoke" || act === "restore") {
    const r = await env.DB.prepare("UPDATE access_codes SET revoked = ? WHERE code = ?")
      .bind(act === "revoke" ? 1 : 0, String(b.code || "")).run();
    return json({ ok: true, changes: r.meta?.changes || 0 });
  }
  if (act === "reset") {
    await env.DB.prepare("DELETE FROM devices WHERE code = ?").bind(String(b.code || "")).run();
    return json({ ok: true });
  }
  if (act === "delete") {
    const code = String(b.code || "");
    await env.DB.batch([
      env.DB.prepare("DELETE FROM devices WHERE code = ?").bind(code),
      env.DB.prepare("DELETE FROM user_data WHERE code = ?").bind(code),
      env.DB.prepare("DELETE FROM access_codes WHERE code = ?").bind(code)
    ]);
    return json({ ok: true });
  }
  return json({ ok: false, error: "bad" }, 400);
}
export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    const url = new URL(request.url);
    try {
      if (url.pathname === "/api/status" && request.method === "GET")
        return json({ enabled: true });
      if (url.pathname === "/api/redeem" && request.method === "POST")
        return await redeem(request, env);
      if (url.pathname === "/api/data" && request.method === "GET")
        return await userData(request, env, "GET");
      if (url.pathname === "/api/data" && request.method === "PUT")
        return await userData(request, env, "PUT");
      if (url.pathname === "/api/admin" && request.method === "POST")
        return await admin(request, env);
      return json({ ok: false, error: "not_found" }, 404);
    } catch (e) {
      console.error("ranec-api error", e);
      return json({ ok: false, error: "server" }, 500);
    }
  }
};
