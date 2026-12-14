const cacheName = 'pear-memory-jar-static-v1';
const pages = ['/index.html', '/styles.css', '/app.js', '/assets/jar-empty.jpg',
  '/assets/jar-full.jpg', '/assets/pears.jpg', '/assets/ChillZhuo.woff2'];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(pages))
    .then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

// Prefer live edits. Only fall back to this project's files on a connection failure.
self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  const path = url.pathname === '/' ? '/index.html' : url.pathname;
  if (request.method !== 'GET' || url.origin !== self.location.origin || !pages.includes(path)) return;
  event.respondWith((async () => {
    let response;
    try {
      response = await fetch(request);
    } catch (error) {
      const saved = await caches.match(path, { cacheName });
      if (saved) return saved;
      throw error;
    }
    if (response.status === 200 && !response.redirected) {
      const copy = response.clone();
      event.waitUntil(caches.open(cacheName).then(cache => cache.put(path, copy)));
    }
    return response;
  })());
});
