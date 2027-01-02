// Offline copy of the web app (PWA). Online, every file comes from the
// network (so an update shows at once) and the copy is refreshed; offline,
// the copy is used, so the installed app still opens. The
// Android app does not use this: its files are inside the APK.
const VERSION = "0.9.0";
const BUILD = "dev"; // replaced by scripts/build-web.sh with the build's id
const CACHE = `netadmin-${VERSION}-${BUILD}`; // a new build gets a new cache; activate removes the old ones
const FILES = [
  "./", "index.html", "manifest.webmanifest", "css/app.css", "icons/icon.svg", "icons/icon-192.png", "icons/icon-512.png", "icons/icon-maskable-512.png",
  "js/app.js", "js/discovery.js", "js/topology.js", "js/inventory.js", "js/diagnostics.js", "js/remote.js", "js/services.js", "js/host.js", "js/icons.js", "js/modules.js", "js/store.js", "js/version.js",
  "js/lib/core.js", "js/lib/scan.js", "wasm/netadmin_core.wasm", "build.json",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith("netadmin-") && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== self.location.origin) return; // never touch the local agent
  e.respondWith(caches.open(CACHE).then((c) =>
    fetch(e.request, { cache: "no-cache" })
      .then((r) => { if (r.ok) c.put(e.request, r.clone()); return r; })
      .catch(async () => (await c.match(e.request, { ignoreSearch: true })) ?? Response.error())));
});
