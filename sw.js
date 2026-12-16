// Service worker: permette all'app di aprirsi anche offline.
const CACHE = "animeteca-v20";
const SHELL = [
  "./",
  "index.html",
  "style.css",
  "app.js",
  "fonts/archivo.woff2",
  "config.js",
  "sync-core.js",
  "mal-import.js",
  "manifest.webmanifest",
  "icons/icon.svg",
  "icons/icon-180.png",
  "icons/icon-192.png",
  "icons/icon-512.png",
];
const IMG_CACHE = "animeteca-img-v1";

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== IMG_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  // Copertine: prima dalla cache, così si vedono anche offline
  if ((url.hostname.endsWith("myanimelist.net") || url.hostname.endsWith("anilist.co")) && req.destination === "image") {
    e.respondWith(
      caches.open(IMG_CACHE).then(async (c) => {
        const hit = await c.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        c.put(req, res.clone());
        return res;
      })
    );
    return;
  }

  // File dell'app: rete prima (per avere gli aggiornamenti), cache se offline
  if (url.origin === self.location.origin) {
    e.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          if (!url.search) caches.open(CACHE).then((c) => c.put(req, copy));
          return res;
        })
        .catch(() => caches.match(req).then((r) => r || caches.match("index.html")))
    );
  }
});

// Notifiche: le manda il server (supabase/functions/notifiche) come { title, body, animeId }
self.addEventListener("push", (e) => {
  let d = {};
  try {
    d = e.data ? e.data.json() : {};
  } catch {
    d = { body: e.data ? e.data.text() : "" };
  }
  e.waitUntil(
    self.registration.showNotification(d.title || "Animeteca", {
      body: d.body || "",
      icon: "icons/icon-192.png",
      badge: "icons/icon-192.png",
      tag: "animeteca",
      data: { animeId: d.animeId || null },
    })
  );
});

// Tocco sulla notifica: apre l'app sulla scheda dell'anime
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const id = e.notification.data && e.notification.data.animeId;
  const url = new URL(id ? "./?anime=" + encodeURIComponent(id) : "./", self.registration.scope).href;
  e.waitUntil(
    (async () => {
      const open = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      if (open.length) {
        await open[0].focus();
        if (id) open[0].postMessage({ type: "open-anime", id });
        return;
      }
      await self.clients.openWindow(url);
    })()
  );
});
