const CACHE_NAME = 'makeup-calendar-cd0546c2';
const APP_SHELL = [
  './',
  './index.html',
  './manifest.json',
  './css/styles.css',
  './js/app.js',
  './js/app-update.js',
  './js/mobile-inputs.js',
  './js/ui.js',
  './js/timezone.js',
  './js/lunar-vn.js',
  './js/holidays.js',
  './js/noel.js',
  './js/firebase-service.js',
  './js/push-config.js',
  './js/share-card.js',
  './js/qr.js',
  './icons/favicon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL.map(url => new Request(url, { cache: 'reload' }))))
  );
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'GET_APP_VERSION') {
    event.ports[0]?.postMessage({ version: CACHE_NAME });
  } else if (event.data?.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith('makeup-calendar-') && key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  if (url.origin !== self.location.origin || url.pathname.includes('/push/')) return;

  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      const cached = await cache.match(request, { ignoreSearch: true });
      if (cached) return cached;
      if (request.mode === 'navigate') {
        const shell = (await cache.match('./index.html')) || (await cache.match('./'));
        if (shell) return shell;
      }
      try {
        const response = await fetch(request, { cache: 'no-cache' });
        if (response && response.status === 200 && response.type === 'basic') {
          cache.put(request, response.clone());
        }
        return response;
      } catch (_) {
        if (request.mode === 'navigate') {
          return (await cache.match('./index.html')) || (await caches.match('./index.html')) || Response.error();
        }
        return Response.error();
      }
    })
  );
});
