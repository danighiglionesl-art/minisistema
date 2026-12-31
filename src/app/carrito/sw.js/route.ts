import { NextResponse } from "next/server";
import { getErpAppVersion, getErpAssetVersion } from "@/lib/erp/erp-version";

export const dynamic = "force-dynamic";
export const preferredRegion = "gru1";

export async function GET() {
  const assetVer = getErpAssetVersion();
  const appVer = getErpAppVersion();

  const body = `/* MiniSistema / Casa Nueva Carrito PWA Service Worker — ${appVer} */
const APP_BUILD_VERSION = ${JSON.stringify(assetVer)};
const APP_VERSION = ${JSON.stringify(appVer)};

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

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
    return;
  }
  if (data.type === 'CLEAR_ALL_CACHES') {
    event.waitUntil(
      caches.keys().then((keys) => Promise.all(keys.map((key) => caches.delete(key))))
    );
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
              client.postMessage({
                type: 'CARRITO_SW_ACTIVATED',
                version: APP_BUILD_VERSION,
                appVersion: APP_VERSION,
              });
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
    url.pathname.endsWith('/sw.js') ||
    url.pathname.endsWith('/version.json')
  ) {
    return;
  }

  event.respondWith(
    fetch(req, { cache: 'no-store' })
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
