const V = 'ranec-v22';
const SHELL = ['./', 'index.html', 'manifest.webmanifest', 'sticker-v16.webp', 'globe-tex-v16.webp', 'globe-mask-v16.png', 'bg-morning.svg', 'bg-afternoon.svg', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/favicon.svg'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(V).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const fonts = url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com';
  if (url.origin !== location.origin && !fonts) return; // weather API always goes to the network
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/admin')) return; // login API and admin page: never cached
  if (req.mode === 'navigate' || /index\.html$/.test(url.pathname)) {
    // pages: network first so updates show up right away, cache only when offline
    e.respondWith(fetch(req).then(res => { const c = res.clone(); caches.open(V).then(ch => ch.put(req, c)); return res; })
      .catch(() => caches.open(V).then(ch => ch.match(req, { ignoreSearch: true }).then(h => h || ch.match('./') || ch.match('index.html')))));
    return;
  }
  e.respondWith(caches.open(V).then(async cache => {
    const hit = await cache.match(req, { ignoreSearch: true });
    const net = fetch(req).then(res => { if (res && (res.ok || res.type === 'opaque')) cache.put(req, res.clone()); return res; }).catch(() => null);
    if (hit) { net.catch(() => 0); return hit; }
    const res = await net;
    return res || (req.mode === 'navigate' ? cache.match('./') : Response.error());
  }));
});
// Tapping a reminder opens (or focuses) the app
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(cs => {
    for (const c of cs) { if ('focus' in c) return c.focus(); }
    return self.clients.openWindow('./');
  }));
});
