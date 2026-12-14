const CACHE = "meu-bolso-v6";
const FILES = ["./", "./index.html", "./styles.css", "./app.js", "./config.js", "./manifest.webmanifest"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(FILES)));
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key.startsWith("meu-bolso-") && key !== CACHE).map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET" || new URL(event.request.url).origin !== self.location.origin) return;
  event.respondWith((async () => {
    const cached = await caches.match(event.request, { ignoreSearch: event.request.mode === "navigate" });
    if (cached) return cached;
    return fetch(event.request);
  })());
});

self.addEventListener("push", (event) => {
  let payload = {};
  try { payload = event.data?.json() || {}; }
  catch { console.warn("Notificação recebida com conteúdo inválido."); }
  event.waitUntil(self.registration.showNotification(
    typeof payload.title === "string" ? payload.title : "Meu Bolso",
    { body: typeof payload.body === "string" ? payload.body : "Abra o Meu Bolso para conferir.", tag: "meu-bolso-lembrete" },
  ));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const url = new URL("./", self.registration.scope).href;
    const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const existing = clients.find((client) => client.url.startsWith(self.registration.scope));
    if (existing) await existing.focus();
    else await self.clients.openWindow(url);
  })());
});
