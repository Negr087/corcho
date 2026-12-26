const STATIC_CACHE = "corcho-static-v2";
// lo que se compartio desde otra app, hasta que la pagina lo clava
const SHARE_CACHE = "corcho-share";
const STATIC_ASSETS = [
  "/manifest.webmanifest",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/logocorcho.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(STATIC_CACHE).then((cache) => cache.addAll(STATIC_ASSETS.map((u) => new Request(u, { cache: "reload" })))));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== STATIC_CACHE && k !== SHARE_CACHE).map((k) => caches.delete(k))))
  );
  self.clients.claim();
});

// "Compartir" desde otra app: el sistema manda un formulario a /share. Se
// guarda en el dispositivo y se abre el corcho, que lo clava (ver
// takeShared en app.js). Asi no se pierde aunque haya que iniciar sesion.
async function receiveShare(request) {
  try {
    const form = await request.formData();
    const id = Date.now() + "-" + Math.random().toString(36).slice(2, 8);
    const files = form.getAll("photos").filter((f) => f && typeof f !== "string" && f.size);
    const cache = await caches.open(SHARE_CACHE);
    for (let i = 0; i < files.length; i++) {
      await cache.put(`/__share/${id}/${i}`, new Response(files[i], { headers: { "Content-Type": files[i].type || "image/jpeg" } }));
    }
    const field = (k) => (typeof form.get(k) === "string" ? form.get(k) : "");
    const meta = { title: field("title"), text: field("text"), url: field("url"), files: files.length, at: Date.now() };
    await cache.put(`/__share/${id}/meta`, new Response(JSON.stringify(meta)));
    return Response.redirect("/?share=1", 303);
  } catch (e) {
    return Response.redirect("/?share=error", 303);
  }
}

// Solo cacheamos assets estaticos que no dependen de la sesion del usuario
// (logo, iconos, manifest). Las paginas y /api/* siempre van a la red: son
// datos privados por usuario, cachearlos podria mostrarle a alguien
// contenido de otra sesion en el mismo dispositivo.
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method === "POST" && url.origin === location.origin && url.pathname === "/share") {
    event.respondWith(receiveShare(event.request));
    return;
  }
  if (event.request.method !== "GET" || url.origin !== location.origin) return;
  if (!STATIC_ASSETS.includes(url.pathname)) return;

  event.respondWith(caches.match(event.request).then((cached) => cached || fetch(event.request)));
});

// --- notificaciones de recordatorios (Web Push) ---
self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (e) {}
  event.waitUntil(
    self.registration.showNotification(data.title || "⏰ Recordatorio", {
      body: data.body || "",
      icon: "/icons/icon-192.png",
      badge: "/icons/icon-192.png",
      tag: data.noteId ? `note-${data.noteId}` : undefined,
      renotify: true,
      data: { noteId: data.noteId },
      actions: data.noteId
        ? [
            { action: "done", title: "✓ Hecha" },
            { action: "snooze", title: "+1 hora" },
          ]
        : [],
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  const noteId = event.notification.data && event.notification.data.noteId;
  event.notification.close();
  const api = (path, body) =>
    fetch(`/api/notes/${encodeURIComponent(noteId)}/${path}`, {
      method: "PATCH",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  if (noteId && event.action === "done") {
    event.waitUntil(api("done", { done: true }));
    return;
  }
  if (noteId && event.action === "snooze") {
    event.waitUntil(api("snooze", { kind: "1h" }));
    return;
  }
  // click en la notificacion: abre (o enfoca) el corcho en esa nota
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((wins) => {
      const win = wins.find((w) => new URL(w.url).origin === location.origin);
      if (win) {
        if (noteId) win.postMessage({ type: "open-note", id: noteId });
        return win.focus();
      }
      return self.clients.openWindow(noteId ? `/?note=${encodeURIComponent(noteId)}` : "/");
    })
  );
});
