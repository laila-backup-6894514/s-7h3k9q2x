/**
 * AL SULTAN catalog API (Cloudflare Worker, free plan).
 *
 * What it does:
 *  - GET  /catalog   the catalog (products + shop settings) served from Cloudflare's edge cache
 *                    so repeat visitors never reach Supabase. 5-minute edge TTL, instant purge.
 *  - GET  /img/<p>   product photos proxied from Supabase Storage, cached for a year.
 *  - POST /purge     clears the cached catalog (called by the admin page after any edit).
 *  - GET  /health    one small Supabase read; used by the uptime monitor (max every 30 min).
 *  - GET  /usage     this month's numbers for the meter page.
 *  - POST /tg-alert  uptime monitor webhook -> Telegram message (needs ?key=ALERT_KEY).
 *  - POST /test-alert sends one test Telegram message (needs ?key=ALERT_KEY).
 *  - cron (hourly)   usage alerts at 70 / 85 / 95 % of the monthly visit cap.
 *
 * Orders and the admin page never pass through here: they talk to Supabase directly.
 */

const SB = "https://hywqqnpqnajyqxktzbog.supabase.co";
const KEY = "sb_publishable_E7qOJC9qD6IDzKxYRcwtVA_too8_2nA";
const CATALOG_TTL = 300;
const DEFAULT_VISITS_CAP = 250000;

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET,POST,OPTIONS",
  "access-control-allow-headers": "content-type",
  "access-control-max-age": "86400",
};

function json(obj, status = 200, extra = {}) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...CORS, ...extra },
  });
}

function sb(path, init = {}) {
  return fetch(SB + path, {
    ...init,
    headers: { apikey: KEY, authorization: "Bearer " + KEY, ...(init.headers || {}) },
  });
}

async function bump(ctx, kind, bytes = 0) {
  try {
    const p = sb("/rest/v1/rpc/bump_usage", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ p_kind: kind, p_bytes: bytes }),
    }).catch(() => null);
    ctx.waitUntil(p);
  } catch (e) {}
}

function cacheKey(req, path) {
  return new Request(new URL(path, req.url).toString(), { method: "GET" });
}

async function buildCatalog(origin) {
  const [pr, sr] = await Promise.all([
    sb("/rest/v1/products?select=*&order=sort.asc,id.asc"),
    sb("/rest/v1/shop_settings?select=key,value"),
  ]);
  if (!pr.ok || !sr.ok) throw new Error("supabase " + pr.status + " " + sr.status);
  const products = await pr.json();
  const settings = await sr.json();
  for (const it of products) {
    if (it && typeof it.photo === "string" && it.photo) {
      const m = it.photo.match(/\/storage\/v1\/object\/public\/(.+)$/);
      if (m) it.photo = origin + "/img/" + m[1];
    }
  }
  return JSON.stringify({ products, settings, generated_at: new Date().toISOString() });
}

async function handleCatalog(req, ctx) {
  const cache = caches.default;
  const key = cacheKey(req, "/catalog");
  let hit = await cache.match(key);
  let status = "HIT";
  if (!hit) {
    status = "MISS";
    const body = await buildCatalog(new URL(req.url).origin);
    hit = new Response(body, {
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "public, max-age=0, s-maxage=" + CATALOG_TTL + ", stale-while-revalidate=60",
        etag: '"' + (await sha1(body)) + '"',
      },
    });
    ctx.waitUntil(cache.put(key, hit.clone()));
    ctx.waitUntil(bump(ctx, "catalog_miss", body.length));
  }
  const out = new Response(hit.body, hit);
  out.headers.set("x-cache", status);
  ctx.waitUntil(bump(ctx, "catalog", 0));
  return out;
}

async function sha1(text) {
  const buf = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 16);
}

async function handleImg(req, ctx, path) {
  if (!/^photos\/[A-Za-z0-9._-]+$/.test(path)) return json({ error: "bad path" }, 400);
  const cache = caches.default;
  const key = cacheKey(req, "/img/" + path);
  let hit = await cache.match(key);
  let status = "HIT";
  if (!hit) {
    status = "MISS";
    const up = await fetch(SB + "/storage/v1/object/public/" + path);
    if (!up.ok) return json({ error: "not found" }, 404);
    const bytes = await up.arrayBuffer();
    hit = new Response(bytes, {
      headers: {
        "content-type": up.headers.get("content-type") || "image/jpeg",
        "cache-control": "public, max-age=31536000, immutable",
      },
    });
    ctx.waitUntil(cache.put(key, hit.clone()));
    ctx.waitUntil(bump(ctx, "img_miss", bytes.byteLength));
  }
  const out = new Response(hit.body, hit);
  out.headers.set("x-cache", status);
  ctx.waitUntil(bump(ctx, "img", 0));
  return out;
}

const purgeLog = new Map();
async function handlePurge(req, ctx) {
  if (req.method !== "POST") return json({ error: "method" }, 405);
  const ip = req.headers.get("cf-connecting-ip") || "?";
  const now = Date.now();
  const rec = purgeLog.get(ip) || { n: 0, t: now };
  if (now - rec.t > 3600e3) { rec.n = 0; rec.t = now; }
  rec.n += 1;
  purgeLog.set(ip, rec);
  if (rec.n > 60) return json({ error: "too many" }, 429);
  const cache = caches.default;
  await cache.delete(cacheKey(req, "/catalog"));
  ctx.waitUntil(bump(ctx, "purge", 0));
  return json({ ok: true, purged_at: new Date().toISOString() });
}

async function handleHealth() {
  const t0 = Date.now();
  try {
    const r = await sb("/rest/v1/products?select=id&limit=1");
    const ms = Date.now() - t0;
    return json({ ok: r.ok, db: r.ok ? "up" : "down", status: r.status, ms, ts: new Date().toISOString() }, r.ok ? 200 : 503);
  } catch (e) {
    return json({ ok: false, db: "error", error: String(e), ts: new Date().toISOString() }, 503);
  }
}

async function usageData() {
  const r = await sb("/rest/v1/rpc/usage_month", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ p_month: null }),
  });
  if (!r.ok) throw new Error("usage " + r.status);
  return r.json();
}

async function handleUsage(req, ctx, env) {
  try {
    const d = await usageData();
    const tot = d.totals || {};
    const n = (k) => Number((tot[k] || {}).n || 0);
    const b = (k) => Number((tot[k] || {}).bytes || 0);
    const visits = n("catalog");
    const cap = Number(env.VISITS_CAP || DEFAULT_VISITS_CAP);
    return json({
      month: d.month,
      visits,
      cap,
      pct: cap ? Math.min(999, Math.round((visits / cap) * 1000) / 10) : 0,
      remaining: Math.max(0, cap - visits),
      supabase_reads: n("catalog_miss"),
      image_reads: n("img_miss"),
      image_requests: n("img"),
      purges: n("purge"),
      bytes_from_supabase: b("catalog_miss") + b("img_miss"),
      bytes_saved_estimate: Math.max(0, visits * 24000 - (b("catalog_miss") + b("img_miss"))),
      active_days: d.active_days,
      since: d.since,
      updated_at: new Date().toISOString(),
    });
  } catch (e) {
    return json({ error: String(e) }, 503);
  }
}

async function tg(env, text) {
  const r = await fetch("https://api.telegram.org/bot" + env.TG_TOKEN + "/sendMessage", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: env.TG_CHAT, text, disable_web_page_preview: true }),
  });
  const d = await r.json().catch(() => ({}));
  return { ok: r.ok && d.ok === true, message_id: d.result && d.result.message_id, description: d.description };
}

function cairoTime(d = new Date()) {
  return d.toLocaleString("ar-EG", { timeZone: "Africa/Cairo", hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" });
}

async function handleTgAlert(req, env, url) {
  if (url.searchParams.get("key") !== env.ALERT_KEY) return json({ error: "denied" }, 403);
  let p = {};
  const ct = req.headers.get("content-type") || "";
  if (ct.includes("json")) p = await req.json().catch(() => ({}));
  else if (req.method === "POST") {
    const fd = await req.formData().catch(() => null);
    if (fd) for (const [k, v] of fd) p[k] = String(v);
  }
  const type = String(p.alertType || p.alert_type || "");
  const name = p.monitorFriendlyName || p.monitor_name || "الموقع";
  const target = p.monitorURL || p.monitor_url || "";
  const details = (p.alertDetails || p.alert_details || "").toString().slice(0, 300);
  const down = type === "1" || /down/i.test(String(p.alertTypeFriendlyName || ""));
  const up = type === "2" || /up/i.test(String(p.alertTypeFriendlyName || ""));
  let text;
  if (down) {
    text = "⚠️ " + name + " واقع\nالساعة " + cairoTime() + "\n" + (details ? "السبب: " + details + "\n" : "") + target;
  } else if (up) {
    text = "✅ " + name + " رجع شغال\nالساعة " + cairoTime() + "\n" + target;
  } else {
    text = "ℹ️ " + name + "\n" + (p.alertTypeFriendlyName || "") + " " + (details || "") + "\n" + target;
  }
  const sent = await tg(env, text);
  return json({ ok: sent.ok, message_id: sent.message_id || null, kind: down ? "down" : up ? "up" : "info" });
}

async function handleTestAlert(req, env, url) {
  if (url.searchParams.get("key") !== env.ALERT_KEY) return json({ error: "denied" }, 403);
  const sent = await tg(env, "🔔 تجربة تنبيهات موقع السلطان — دي رسالة اختبار من إعداد المراقبة، مش عطل.\nالساعة " + cairoTime());
  return json({ ok: sent.ok, message_id: sent.message_id || null, description: sent.description || null });
}

async function runUsageAlerts(env) {
  let d;
  try { d = await usageData(); } catch (e) { return; }
  const tot = (d && d.totals) || {};
  const visits = Number((tot.catalog || {}).n || 0);
  const cap = Number(env.VISITS_CAP || DEFAULT_VISITS_CAP);
  if (!cap) return;
  const pct = Math.floor((visits / cap) * 100);
  const thresholds = [95, 85, 70];
  for (const th of thresholds) {
    if (pct < th) continue;
    const r = await sb("/rest/v1/rpc/claim_usage_alert", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ p_month: d.month, p_pct: th }),
    }).catch(() => null);
    if (!r || !r.ok) continue;
    const fresh = await r.json().catch(() => false);
    if (fresh !== true) continue;
    const lines = [
      th >= 95 ? "🚨 استهلاك الموقع وصل " + pct + "%" : th >= 85 ? "⚠️ استهلاك الموقع وصل " + pct + "%" : "📊 استهلاك الموقع وصل " + pct + "%",
      "شهر " + d.month,
      "الزيارات: " + visits + " من " + cap,
      "الفاضل: " + Math.max(0, cap - visits) + " زيارة",
      th >= 95 ? "لازم قرار دلوقتي: ترقية الخطة أو تقليل الاستهلاك." : th >= 85 ? "قربنا من السقف — خد بالك." : "ده وقت قرار الخطة المدفوعة لو الاستهلاك كمل بنفس المعدل.",
    ];
    await tg(env, lines.join("\n"));
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const p = url.pathname;
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    try {
      if (p === "/" || p === "/catalog") return withCors(await handleCatalog(request, ctx));
      if (p.startsWith("/img/")) return withCors(await handleImg(request, ctx, p.slice(5)));
      if (p === "/purge") return await handlePurge(request, ctx);
      if (p === "/health") return await handleHealth();
      if (p === "/usage") return await handleUsage(request, ctx, env);
      if (p === "/tg-alert") return await handleTgAlert(request, env, url);
      if (p === "/test-alert") return await handleTestAlert(request, env, url);
      return json({ error: "not found" }, 404);
    } catch (e) {
      return json({ error: String(e) }, 500);
    }
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runUsageAlerts(env));
  },
};

function withCors(res) {
  const h = new Headers(res.headers);
  for (const k of Object.keys(CORS)) h.set(k, CORS[k]);
  return new Response(res.body, { status: res.status, headers: h });
}
