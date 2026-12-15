const CACHE_NAME = 'makeup-calendar-6aae199a';
const META_CACHE_NAME = 'makeup-calendar-meta';
const ACTIVE_VERSION_URL = './__active_version__';
let pinnedCacheName = null;

async function readPinnedCacheName() {
  if (typeof caches?.open !== 'function') return null;
  try {
    const meta = await caches.open(META_CACHE_NAME);
    const res = await meta.match(ACTIVE_VERSION_URL);
    const name = res ? (await res.text()).trim() : '';
    return name || null;
  } catch (_) {
    return null;
  }
}

async function writePinnedCacheName(name) {
  pinnedCacheName = name;
  if (typeof caches?.open !== 'function' || typeof Response !== 'function') return;
  try {
    const meta = await caches.open(META_CACHE_NAME);
    await meta.put(ACTIVE_VERSION_URL, new Response(name, { headers: { 'Content-Type': 'text/plain' } }));
  } catch (_) {}
}

async function isValidShellCache(name) {
  if (!name || name === META_CACHE_NAME || typeof caches?.open !== 'function') return false;
  try {
    const cache = await caches.open(name);
    return Boolean((await cache.match('./index.html')) || (await cache.match('./')));
  } catch (_) {
    return false;
  }
}

async function resolveActiveCacheName() {
  if (pinnedCacheName) return pinnedCacheName;
  const saved = await readPinnedCacheName();
  if (saved === CACHE_NAME || (saved && (await isValidShellCache(saved)))) {
    pinnedCacheName = saved;
    return saved;
  }
  pinnedCacheName = CACHE_NAME;
  return CACHE_NAME;
}

async function purgeCachesKeeping(keepSet) {
  const keys = await caches.keys();
  await Promise.all(
    keys
      .filter((key) => key.startsWith('makeup-calendar-') && key !== META_CACHE_NAME && !keepSet.has(key))
      .map((key) => caches.delete(key))
  );
}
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
  } else if (event.data?.type === 'APPLY_UPDATE' || event.data?.type === 'SKIP_WAITING') {
    const port = event.ports?.[0];
    const done = (async () => {
      await writePinnedCacheName(CACHE_NAME);
      await purgeCachesKeeping(new Set([CACHE_NAME]));
      if (typeof self.skipWaiting === 'function') {
        await self.skipWaiting();
      }
      port?.postMessage({ ok: true, version: CACHE_NAME });
    })();
    if (typeof event.waitUntil === 'function') {
      event.waitUntil(done);
    }
  }
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      let target = await readPinnedCacheName();
      if (target && target !== CACHE_NAME && !(await isValidShellCache(target))) {
        target = null;
      }
      if (!target) {
        const keys = await caches.keys();
        const existingOld = keys.filter(
          (key) => key.startsWith('makeup-calendar-') && key !== META_CACHE_NAME && key !== CACHE_NAME
        );
        for (let i = existingOld.length - 1; i >= 0; i--) {
          if (await isValidShellCache(existingOld[i])) {
            target = existingOld[i];
            break;
          }
        }
      }
      if (!target) {
        target = CACHE_NAME;
      }
      await writePinnedCacheName(target);
      await purgeCachesKeeping(new Set([CACHE_NAME, target]));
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
    resolveActiveCacheName().then((activeCacheName) =>
      caches.open(activeCacheName).then(async (cache) => {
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
    )
  );
});
