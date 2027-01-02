const CACHE_NAME = "weread-zettel-pwa-v2.4.0-r35";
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

  // HTML / JS / CSS 统一网络优先（3 秒超时自动切本机缓存，解决地铁/电梯弱网启动白屏，同时后台静默更新）
  if (
    event.request.mode === "navigate" ||
    url.pathname === "/" ||
    /\.(?:html|js|css)$/.test(url.pathname)
  ) {
    const netPromise = fetch(event.request)
      .then((res) => {
        if (res && res.status === 200 && res.type === "basic") {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(event.request, clone));
        }
        return res;
      });
    const fallbackFromCache = () =>
      caches.match(event.request).then((c) => c || (event.request.mode === "navigate" ? caches.match("./index.html") : undefined));

    event.respondWith(
      new Promise((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
          fallbackFromCache().then((cached) => {
            if (!settled && cached) {
              settled = true;
              resolve(cached);
            }
          });
        }, 3000);

        netPromise.then(
          (res) => {
            clearTimeout(timer);
            if (!settled) {
              settled = true;
              resolve(res);
            }
          },
          (err) => {
            clearTimeout(timer);
            if (!settled) {
              fallbackFromCache().then((cached) => {
                settled = true;
                if (cached) resolve(cached);
                else reject(err);
              });
            }
          }
        );
      })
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
