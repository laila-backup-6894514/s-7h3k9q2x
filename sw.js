// Caches the page shell and the product photos only.
// Prices, products, orders and the admin page are always read live.
const C = "sultan-shell-v4";
const IMG = "sultan-photos-v1";
const API_HOST = "sultan-api.laila-dawry.workers.dev";
const SHELL = ["./", "index.html", "manifest.webmanifest", "icon.svg", "icon-192.png", "icon-512.png"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(C).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== C && k !== IMG).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", e => {
  if (e.request.method !== "GET") return;
  const u = new URL(e.request.url);

  // Product photos: cache first, kept for good (the API already sets a one-year cache).
  if (u.hostname === API_HOST && u.pathname.startsWith("/img/")) {
    e.respondWith((async () => {
      const c = await caches.open(IMG);
      const hit = await c.match(e.request);
      if (hit) return hit;
      try {
        const r = await fetch(e.request);
        if (r.ok || r.type === "opaque") c.put(e.request, r.clone());
        return r;
      } catch (err) {
        return hit || Response.error();
      }
    })());
    return;
  }

  if (u.origin !== location.origin) return;
  const p = u.pathname;
  if (p.endsWith("/admin.html") || p.endsWith("/orders.html") || p.endsWith("/meter.html")) return;

  e.respondWith(
    fetch(e.request)
      .then(r => {
        if (r.ok) {
          const copy = r.clone();
          caches.open(C).then(c => c.put(e.request, copy));
        }
        return r;
      })
      .catch(() => caches.match(e.request).then(r => r || caches.match("index.html")))
  );
});
