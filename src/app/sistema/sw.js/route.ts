import { NextResponse } from "next/server";
import { getErpAppVersion, getErpAssetVersion } from "@/lib/erp/erp-version";

export const dynamic = "force-dynamic";
export const preferredRegion = "gru1";

export async function GET() {
  const assetVer = getErpAssetVersion();
  const appVer = getErpAppVersion();

  const body = `/* MiniSistema ERP Service Worker — ${appVer} */
const ASSET_VERSION = ${JSON.stringify(assetVer)};
const APP_VERSION = ${JSON.stringify(appVer)};
const CACHE_NAME = 'minisistema-erp-' + ASSET_VERSION;
const SHELL_CACHE_NAME = 'minisistema-shell-' + ASSET_VERSION;
const ACTIVE_CACHES = [CACHE_NAME, SHELL_CACHE_NAME];

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => !ACTIVE_CACHES.includes(key))
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
      .then(() =>
        self.clients
          .matchAll({ type: 'window', includeUncontrolled: true })
          .then((clients) => {
            clients.forEach((client) => {
              try {
                client.postMessage({
                  type: 'ERP_SW_ACTIVATED',
                  version: APP_VERSION,
                  assetVersion: ASSET_VERSION,
                });
              } catch (_e) {}
            });
          })
      )
  );
});

self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
    return;
  }
  if (data.type === 'CLEAR_ALL_CACHES') {
    event.waitUntil(
      caches
        .keys()
        .then((keys) => Promise.all(keys.map((key) => caches.delete(key))))
    );
  }
});

function fetchWithTimeout(request, timeoutMs, extraInit) {
  return new Promise((resolve, reject) => {
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = setTimeout(() => {
      if (controller) {
        try { controller.abort(); } catch (_e) {}
      }
      reject(new Error('SW_FETCH_TIMEOUT'));
    }, timeoutMs);

    const init = Object.assign({}, extraInit || {});
    if (controller) init.signal = controller.signal;

    fetch(request, init)
      .then((res) => {
        clearTimeout(timer);
        resolve(res);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  if (!request.url.startsWith(self.location.origin)) return;

  const url = new URL(request.url);
  if (
    url.pathname.includes('/api/') ||
    url.pathname.endsWith('/sw.js') ||
    url.pathname.endsWith('/version.json') ||
    url.pathname.endsWith('/manifest.webmanifest')
  ) {
    return;
  }

  const isHtmlNav =
    request.mode === 'navigate' ||
    (request.headers.get('accept') || '').includes('text/html');

  // 1. Navegación HTML del ERP: siempre red primero (cache: 'no-store'), caché solo como respaldo offline real
  if (isHtmlNav) {
    const shellKey = new Request(url.origin + url.pathname, { method: 'GET' });
    event.respondWith(
      fetchWithTimeout(request, 15000, { cache: 'no-store' })
        .then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            const clone = networkResponse.clone();
            caches.open(SHELL_CACHE_NAME).then((cache) => {
              cache.put(shellKey, clone).catch(() => {});
            });
            return networkResponse;
          }
          if (networkResponse && networkResponse.status >= 500) {
            return caches.open(SHELL_CACHE_NAME).then((cache) =>
              cache.match(shellKey).then((cached) => cached || networkResponse)
            );
          }
          return networkResponse;
        })
        .catch(() =>
          caches.open(SHELL_CACHE_NAME).then((cache) =>
            cache
              .match(shellKey)
              .then((cached) => cached || cache.match(new Request(url.origin + '/sistema')))
          )
        )
    );
    return;
  }

  // 2. Recursos estáticos JS/CSS versionados: red primero sin mezclar versiones distintas (?v= exacto)
  const isVersionedAsset = url.searchParams.has('v');
  event.respondWith(
    fetchWithTimeout(request, 45000, { cache: 'no-store' })
      .then((networkResponse) => {
        if (networkResponse && networkResponse.status === 200) {
          const responseClone = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(request, responseClone).catch(() => {});
          });
          return networkResponse;
        }
        if (networkResponse && networkResponse.status >= 500) {
          return caches
            .match(request)
            .then((hit) => hit || (isVersionedAsset ? null : caches.match(request, { ignoreSearch: true })))
            .then((hit) => hit || networkResponse);
        }
        return networkResponse;
      })
      .catch(() =>
        caches
          .match(request)
          .then((hit) => hit || (isVersionedAsset ? null : caches.match(request, { ignoreSearch: true })))
      )
  );
});
`;

  return new NextResponse(body, {
    status: 200,
    headers: {
      "Content-Type": "application/javascript; charset=utf-8",
      "Service-Worker-Allowed": "/",
      "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
      "CDN-Cache-Control": "no-store",
      "Vercel-CDN-Cache-Control": "no-store",
      Pragma: "no-cache",
      Expires: "0",
    },
  });
}
