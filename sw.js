const CACHE_NAME = "weread-zettel-pwa-v2.4.0-r15";
const CORE_ASSETS = ["./", "./index.html", "./styles.css", "./app.js", "./manual.js", "./annual-report.js", "./ai-semantic.js", "./ai-semantic-worker.js", "./cloud-ai.js", "./tts-reader.js", "./sync-and-backup.js", "./usage-telemetry.js", "./feedback.js", "./dev-studio.js", "./manifest.json", "./icon-192.svg", "./icon-512.svg"];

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

  // HTML / JS / CSS 统一网络优先（离线回退缓存），确保部署新版后首次刷新立即生效，避免吃到旧版脚本导致新 UI 不出
  if (
    event.request.mode === "navigate" ||
    url.pathname === "/" ||
    /\.(?:html|js|css)$/.test(url.pathname)
  ) {
    event.respondWith(
      fetch(event.request)
        .then((res) => {
          if (res && res.status === 200 && res.type === "basic") {
            const clone = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(event.request, clone));
          }
          return res;
        })
        .catch(() => caches.match(event.request).then((c) => c || (event.request.mode === "navigate" ? caches.match("./index.html") : undefined)))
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
