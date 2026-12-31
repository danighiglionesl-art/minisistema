const APP_BUILD_VERSION = 'v86-20261231170000';

const IS_PASEO_SW =
  self.location.hostname.includes('paseoalberdi') ||
  self.location.pathname.includes('/paseoalberdi/') ||
  self.location.pathname.includes('/_paseoalberdi/');

const IS_CASANUEVA_SW =
  self.location.hostname.includes('cn.com.ar') ||
  self.location.pathname.includes('/casanueva/');

const CACHE_NAME =
  (IS_PASEO_SW ? 'paseoalberdi-carrito-' : IS_CASANUEVA_SW ? 'casanueva-app-' : 'minisistema-carrito-') +
  APP_BUILD_VERSION;

const PRECACHE_URLS = IS_PASEO_SW
  ? [
      '/sistema/assets/img/paseo-alberdi/icon-192.png?v=1',
      '/sistema/assets/img/paseo-alberdi/icon-512.png?v=1',
      '/sistema/assets/img/paseo-alberdi/apple-touch-icon.png?v=1'
    ]
  : IS_CASANUEVA_SW
    ? [
        '/sistema/assets/img/casanueva/icon-192.png?v=26',
        '/sistema/assets/img/casanueva/icon-512.png?v=26',
        '/sistema/assets/img/casanueva/apple-touch-icon.png?v=26'
      ]
    : [
        '/sistema/assets/img/minisistema/icon-192.png?v=4',
        '/sistema/assets/img/minisistema/icon-512.png?v=4',
        '/sistema/assets/img/minisistema/apple-touch-icon.png?v=4'
      ];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_URLS).catch(() => {}))
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.map((key) => {
            if (key !== CACHE_NAME) {
              return caches.delete(key);
            }
            return null;
          })
        )
      )
      .then(() => self.clients.claim())
      .then(() =>
        self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
          clients.forEach((client) => {
            try {
              client.postMessage({ type: 'CARRITO_SW_ACTIVATED', version: APP_BUILD_VERSION });
            } catch (_e) {}
          });
        })
      )
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (
    url.pathname.includes('/api/') ||
    url.pathname.endsWith('/version.json') ||
    url.pathname.endsWith('/manifest.webmanifest') ||
    url.pathname.endsWith('/sw.js')
  ) {
    return;
  }

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((networkRes) => {
          if (networkRes && networkRes.status === 200 && networkRes.type === 'basic') {
            const clone = networkRes.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, clone)).catch(() => {});
          }
          return networkRes;
        })
        .catch(() =>
          caches
            .match(req)
            .then((cached) => cached || caches.match('/carrito?panel=1') || caches.match('/carrito'))
        )
    );
    return;
  }

  event.respondWith(
    fetch(req)
      .then((networkRes) => {
        if (networkRes && networkRes.status === 200) {
          const clone = networkRes.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone)).catch(() => {});
        }
        return networkRes;
      })
      .catch(() => caches.match(req))
  );
});
