/* ink. — service worker.
   Conservative by design:
   - Precaches only the app shell and static assets (CSS, JS, icons, logo).
   - Pages/documents are NETWORK-FIRST, so events and the directory never
     serve stale; a cached copy is only used when the network fails.
   - Third-party requests (AdSense, Google Analytics, fonts) are never
     intercepted, and /staff + /api/ are always live. */
var CACHE = 'ink-shell-v1';
var SHELL = [
  '/styles.css',
  '/app.js',
  '/ink-logo.png',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/maskable-512.png',
  '/icons/apple-touch-icon.png'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE).then(function (cache) { return cache.addAll(SHELL); })
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) { return k !== CACHE; })
        .map(function (k) { return caches.delete(k); }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return; /* ads/analytics/fonts: hands off */
  if (url.pathname.indexOf('/staff') === 0 || url.pathname.indexOf('/api/') === 0) return;

  var isDoc = req.mode === 'navigate' ||
    (req.headers.get('accept') || '').indexOf('text/html') !== -1;
  if (isDoc) {
    /* Network-first: fresh pages online, last-seen copy only when offline. */
    event.respondWith(
      fetch(req).then(function (res) {
        if (res && res.ok && !url.search) {
          var copy = res.clone();
          caches.open(CACHE).then(function (cache) { cache.put(req, copy); });
        }
        return res;
      }).catch(function () { return caches.match(req); })
    );
    return;
  }

  /* Static assets: cache-first, refreshed in the background. */
  event.respondWith(
    caches.match(req).then(function (hit) {
      var network = fetch(req).then(function (res) {
        if (res && res.ok) {
          var copy = res.clone();
          caches.open(CACHE).then(function (cache) { cache.put(req, copy); });
        }
        return res;
      }).catch(function () { return hit; });
      return hit || network;
    })
  );
});
