/* SnowCare service worker. Generated into dist/sw.js at build time; see vite.config.ts.
 *
 * - The app shell and the bundled primary scenario are precached at install.
 * - Navigations: network first, falling back to the cached shell when offline.
 * - Hashed build assets: cache first.
 * - Scenario reads (GET /api/scenarios...): network first, cached copy when offline.
 * - Session state and all writes go to the network only. Offline writes are queued
 *   by the app in IndexedDB, never by this worker.
 * - Map tiles are not cached (size and tile-usage policy).
 */
const VERSION = "__VERSION__";
const SHELL = `snowcare-shell-${VERSION}`;
const RUNTIME = "snowcare-runtime-v1";
const PRECACHE = __PRECACHE__;

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(SHELL).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("snowcare-shell-") && k !== SHELL).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

async function networkFirst(request, cacheName, fallbackUrl) {
  const cache = await caches.open(cacheName);
  try {
    const response = await fetch(request);
    if (response.ok) cache.put(request, response.clone());
    return response;
  } catch (err) {
    const cached = (await cache.match(request)) || (await caches.match(request)) || (fallbackUrl && (await caches.match(fallbackUrl)));
    if (cached) return cached;
    throw err;
  }
}

async function cacheFirst(request) {
  const cached = await caches.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) (await caches.open(RUNTIME)).put(request, response.clone());
  return response;
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (req.mode === "navigate") {
    event.respondWith(networkFirst(req, SHELL, "/index.html"));
  } else if (url.pathname.startsWith("/assets/") || url.pathname.startsWith("/data/") || url.pathname.startsWith("/icons/")) {
    event.respondWith(cacheFirst(req));
  } else if (url.pathname === "/api/scenarios" || /^\/api\/scenarios\/[^/]+$/.test(url.pathname)) {
    event.respondWith(networkFirst(req, RUNTIME));
  }
});
