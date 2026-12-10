// Argus service worker. It makes the app installable and shows a page of its own when Argus cannot
// be reached. It keeps only files that are the same for everyone: the app's code and styles (whose
// names change with each build), the icons, the built-in portrait and the offline page. Pages, the
// API and anything else that could hold the owner's data always go to the network and are never
// stored on the device.
const VERSION = "argus-v1";
const SHELL = ["/offline.html", "/icons/icon-192.png"];
const STATIC = /^\/(_next\/static\/|icons\/|avatar\/argus-portrait)/;

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(VERSION).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(names.filter((n) => n !== VERSION).map((n) => caches.delete(n))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    // Always the network; the offline page only when it cannot be reached.
    event.respondWith(fetch(request).catch(() => caches.match("/offline.html")));
    return;
  }
  if (STATIC.test(url.pathname)) {
    event.respondWith(
      caches.open(VERSION).then(async (cache) => {
        const hit = await cache.match(request);
        if (hit) return hit;
        const response = await fetch(request);
        if (response.ok && response.type === "basic") cache.put(request, response.clone());
        return response;
      }),
    );
  }
  // Everything else (the API, page data) is left to the browser, uncached.
});
