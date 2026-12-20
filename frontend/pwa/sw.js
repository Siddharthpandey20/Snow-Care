/* SnowCare service worker. Generated into dist/sw.js at build time; see vite.config.ts.
 *
 * - Install caches the CORE files: everything the field page and the console need to open with no
 *   signal (app shell, entry bundles, interface fonts). They are small, so a crew that opens a link
 *   and walks out of coverage soon after still has a working page.
 * - After activation the REST (map library, charts, bundled scenario, images) is cached in the
 *   background, one file at a time, so one failure does not undo the others. Pages are told when
 *   each stage is complete ("snowcare-offline" messages), so the interface can say when it is safe to
 *   lose signal.
 * - Navigations: network first, falling back to the cached shell when offline.
 * - Hashed build assets: cache first. Lookups ignore the Vary header: these are same-origin, immutable
 *   files, and a server that answers with "Vary: Origin" would otherwise make every module-script
 *   request (which carries an Origin header) miss the copy stored at install.
 * - Scenario reads (GET /api/scenarios...): network first, cached copy when offline.
 * - Session state and all writes go to the network only. Offline writes are queued by the app in
 *   IndexedDB, never by this worker.
 * - Map tiles are not cached (size and tile-usage policy).
 */
const VERSION = "__VERSION__";
const SHELL = `snowcare-shell-${VERSION}`;
const RUNTIME = "snowcare-runtime-v1";
const CORE = __CORE__;
const REST = __REST__;
const MATCH = { ignoreVary: true };

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(SHELL).then((c) => c.addAll(CORE)).then(() => self.skipWaiting()));
});

let restDone = null;
async function cacheRest() {
  const cache = await caches.open(SHELL);
  let missing = 0;
  for (const url of REST) {
    if (await cache.match(url, MATCH)) continue;
    try {
      const r = await fetch(url, { cache: "no-cache" });
      if (r.ok) await cache.put(url, r);
      else missing++;
    } catch {
      missing++;
    }
  }
  return missing;
}

async function status() {
  const cache = await caches.open(SHELL);
  const have = async (list) => (await Promise.all(list.map((u) => cache.match(u, MATCH)))).filter(Boolean).length;
  return { type: "snowcare-offline", version: VERSION, core: (await have(CORE)) === CORE.length, rest: (await have(REST)) === REST.length };
}

async function broadcast() {
  const msg = await status();
  for (const c of await self.clients.matchAll({ includeUncontrolled: true })) c.postMessage(msg);
}

function ensureRest() {
  if (!restDone) restDone = cacheRest().then(broadcast).finally(() => { restDone = null; });
  return restDone;
}

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("snowcare-shell-") && k !== SHELL).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
      .then(broadcast)
      .then(ensureRest),
  );
});

// A page asks for the current state when it starts, and again when signal returns (to finish the
// background download if it was interrupted).
self.addEventListener("message", (event) => {
  if (event.data !== "snowcare-offline?") return;
  event.waitUntil(status().then((s) => {
    event.source?.postMessage(s);
    if (!s.rest) return ensureRest();
  }));
});

async function networkFirst(request, cacheName, fallbackUrl) {
  const cache = await caches.open(cacheName);
  try {
    const response = await fetch(request);
    if (response.ok) cache.put(request, response.clone());
    return response;
  } catch (err) {
    const cached = (await cache.match(request, MATCH)) || (await caches.match(request, MATCH)) || (fallbackUrl && (await caches.match(fallbackUrl, MATCH)));
    if (cached) return cached;
    throw err;
  }
}

async function cacheFirst(request) {
  const cached = await caches.match(request, MATCH);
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
