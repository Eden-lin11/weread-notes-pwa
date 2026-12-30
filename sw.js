const CACHE_NAME = "weread-zettel-pwa-v2.4.0-r11";
const CORE_ASSETS = ["./", "./index.html", "./styles.css", "./app.js", "./manual.js", "./annual-report.js", "./ai-semantic.js", "./ai-semantic-worker.js", "./cloud-ai.js", "./sync-and-backup.js", "./usage-telemetry.js", "./feedback.js", "./dev-studio.js", "./manifest.json", "./icon-192.svg", "./icon-512.svg"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.all(
        CORE_ASSETS.map((asset) =>
          cache.add(new Request(asset, { cache: "reload" })).catch(() => cache.add(asset))
        )
      )
    )
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  // 绝不缓存 /api/ 同步接口、version.json 版本清单与非 GET 请求
  if (event.request.method !== "GET" || url.pathname.startsWith("/api/") || url.pathname.endsWith("/version.json")) {
    return;
  }

  // index.html 使用网络优先，确保手机端部署新版后首次打开立即生效，离线时自动回退缓存
  if (event.request.mode === "navigate" || url.pathname === "/" || url.pathname.endsWith("/index.html")) {
    event.respondWith(
      fetch(event.request)
        .then((res) => {
          if (res && res.status === 200 && res.type === "basic") {
            const clone = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(event.request, clone));
          }
          return res;
        })
        .catch(() => caches.match(event.request).then((c) => c || caches.match("./index.html")))
    );
    return;
  }

  event.respondWith(
    caches.match(event.request).then((cached) => {
      const networkFetch = fetch(event.request).then((res) => {
        if (res && res.status === 200 && res.type === "basic") {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(event.request, clone));
        }
        return res;
      }).catch(() => cached);
      return cached || networkFetch;
    })
  );
});
