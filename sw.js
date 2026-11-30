// 只快取下列靜態資源。其他請求(含所有 LLM 請求)完全不攔截。
const CACHE = 'sop-recorder-v1';
const ASSETS = [
  './', 'index.html', 'style.css', 'app.js', 'capture.js', 'ticker.js', 'db.js', 'llm.js', 'sop.js', 'export.js',
  'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png',
];
const URLS = new Set(ASSETS.map((p) => new URL(p, self.location).href));

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS.map((p) => new Request(p, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('sop-recorder-') && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// network-first:開發時永遠拿到新版,離線時退回快取
self.addEventListener('fetch', (e) => {
  const { request } = e;
  if (request.method !== 'GET' || !URLS.has(request.url)) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await fetch(request, { cache: 'no-cache' });
      if (res.ok) await cache.put(request.url, res.clone());
      return res;
    } catch (err) {
      return (await cache.match(request.url)) || Response.error();
    }
  })());
});
