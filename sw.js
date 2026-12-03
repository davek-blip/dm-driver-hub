/* Dutch Meadows Pickup Scheduler service worker.
   Network first, so a new Netlify deploy shows up right away;
   falls back to the last saved copy when there's no signal. */
const CACHE = "dm-hub-v1";
const SHELL = ["./", "./index.html", "./manifest.webmanifest", "./driver.webmanifest",
  "./icons/app-192.png", "./icons/driver-192.png"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", e => {
  const req = e.request;
  const url = new URL(req.url);
  // Only handle this site's own files; Firebase and Google requests go straight to the network.
  if (req.method !== "GET" || url.origin !== self.location.origin) return;
  e.respondWith(
    fetch(req).then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
      return res;
    }).catch(() =>
      caches.match(req, { ignoreSearch: true }).then(hit => hit || caches.match("./index.html"))
    )
  );
});
