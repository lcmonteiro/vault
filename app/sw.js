// Keeps the app itself available offline. The network goes first, so an update is never
// held back; the shares are on other origins and are never cached.
const CACHE = 'vault-app';
const FILES = ['./', 'style.css', 'manifest.webmanifest', 'codec-share.wasm', 'icons/icon-192.png',
  ...['boot', 'ui', 'setup', 'connect', 'dom', 'vault', 'shares', 'crypto', 'codec', 'hosts', 'store', 'files', 'bytes'].map(n => `js/${n}.js`)];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const response = await fetch(e.request);
      if (response.ok) await cache.put(e.request, response.clone());
      return response;
    } catch (error) {
      return (await cache.match(e.request, { ignoreSearch: true })) ?? Promise.reject(error);
    }
  })());
});
