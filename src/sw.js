const prefix = 'kotonote-shell-';
const name = prefix + '__VERSION__';
const shell = /*SHELL*/[];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(name).then(cache => cache.addAll(shell)));
});
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith(prefix) && key !== name) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', event => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== location.origin || !shell.includes(url.pathname)) return;
  event.respondWith((async () => {
    // Prefer fresh HTML. Use only the small, matching shell as offline fallback.
    try {
      const response = await fetch(request);
      if (response.ok) return response;
      return await caches.match(url.pathname, { cacheName: name }) || response;
    } catch (err) {
      const cached = await caches.match(url.pathname, { cacheName: name });
      if (cached) return cached;
      throw err;
    }
  })());
});
