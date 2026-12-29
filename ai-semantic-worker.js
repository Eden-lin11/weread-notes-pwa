// ==================== 本地 AI 语义向量推理 Worker（Transformers.js · WebGPU / WASM · 离线缓存） ====================
const MODEL_ID = "Xenova/bge-small-zh-v1.5";
const TRANSFORMERS_CDN_URLS = [
  "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.4.0",
  "https://unpkg.com/@huggingface/transformers@3.4.0/dist/transformers.min.js",
  "https://esm.sh/@huggingface/transformers@3.4.0"
];

let transformersMod = null;
let extractor = null;
let activeDevice = "";
let activeHost = "";
let loadingPromise = null;
let batchAbortFlag = false;

async function loadTransformersLibrary() {
  if (transformersMod) return transformersMod;
  let lastErr = null;
  for (const url of TRANSFORMERS_CDN_URLS) {
    try {
      self.postMessage({ type: "status", stage: "lib", message: "正在加载本地 AI 推理引擎（Transformers.js）..." });
      const mod = await import(url);
      if (mod && typeof mod.pipeline === "function") {
        transformersMod = mod;
        return mod;
      }
    } catch (err) {
      lastErr = err;
    }
  }
  throw new Error(`无法加载 Transformers.js 运行时：${lastErr ? lastErr.message : "网络不可达"}`);
}

async function detectWebGpuAvailable() {
  try {
    if (typeof navigator === "undefined" || !navigator.gpu) return false;
    const adapter = await navigator.gpu.requestAdapter();
    return !!adapter;
  } catch {
    return false;
  }
}

async function initPipeline({ useMirror = true, devicePref = "auto" } = {}) {
  if (extractor) {
    return { device: activeDevice, host: activeHost, model: MODEL_ID };
  }
  if (loadingPromise) return loadingPromise;

  loadingPromise = (async () => {
    const mod = await loadTransformersLibrary();
    const { pipeline, env } = mod;

    // 浏览器缓存配置：首次下载后永久缓存在 Browser CacheStorage (transformers-cache)，断网可用
    env.allowLocalModels = false;
    env.useBrowserCache = true;
    env.remotePathTemplate = "{model}/resolve/{revision}/";
    if (env.backends && env.backends.onnx && env.backends.onnx.wasm) {
      // 无 COOP/COEP 跨源隔离时锁定单线程 WASM，防止 SharedArrayBuffer 报错
      if (!self.crossOriginIsolated) {
        env.backends.onnx.wasm.numThreads = 1;
      }
    }

    const hostOrder = useMirror
      ? ["https://hf-mirror.com/", "https://huggingface.co/"]
      : ["https://huggingface.co/", "https://hf-mirror.com/"];

    const hasWebGpu = devicePref !== "wasm" && (await detectWebGpuAvailable());
    const deviceOrder = hasWebGpu ? ["webgpu", "wasm"] : ["wasm"];

    const fileProgressMap = new Map();
    const onProgress = (info) => {
      if (!info) return;
      const file = info.file || "";
      if (info.status === "progress" && file) {
        fileProgressMap.set(file, {
          loaded: Number(info.loaded || 0),
          total: Number(info.total || 0),
          progress: Number(info.progress || 0)
        });
        let totalLoaded = 0;
        let totalSize = 0;
        fileProgressMap.forEach((v) => {
          totalLoaded += v.loaded;
          totalSize += v.total;
        });
        const pct = totalSize > 0 ? Math.min(100, Math.round((totalLoaded / totalSize) * 100)) : Math.round(info.progress || 0);
        self.postMessage({
          type: "progress",
          file,
          loaded: totalLoaded,
          total: totalSize,
          pct
        });
      } else if (info.status === "initiate" || info.status === "done") {
        self.postMessage({
          type: "status",
          stage: info.status,
          file,
          message: info.status === "done" ? `已缓存组件：${file}` : `正在获取：${file}`
        });
      }
    };

    let lastError = null;
    for (const host of hostOrder) {
      env.remoteHost = host;
      for (const dev of deviceOrder) {
        try {
          self.postMessage({
            type: "status",
            stage: "loading",
            message: `正在初始化 ${MODEL_ID}（${dev.toUpperCase()} · ${host.includes("hf-mirror") ? "国内镜像" : "官方源"}）...`
          });
          extractor = await pipeline("feature-extraction", MODEL_ID, {
            device: dev,
            dtype: "q8",
            progress_callback: onProgress
          });
          activeDevice = dev;
          activeHost = host;
          return { device: activeDevice, host: activeHost, model: MODEL_ID };
        } catch (err) {
          lastError = err;
          extractor = null;
          // 如果是 WebGPU 后端不支持量化算子，立即回退到同源的 WASM，不浪费切源
          if (dev === "webgpu") {
            self.postMessage({
              type: "status",
              stage: "fallback",
              message: "当前设备 WebGPU 暂不支持该量化算子，已自动切换至 WASM 本地推理..."
            });
            continue;
          }
          break;
        }
      }
    }
    throw new Error(lastError ? String(lastError.message || lastError) : "本地语义模型初始化失败");
  })();

  try {
    return await loadingPromise;
  } finally {
    loadingPromise = null;
  }
}

async function embedOne(text) {
  if (!extractor) throw new Error("模型尚未初始化");
  const clean = String(text || "").trim().slice(0, 480);
  if (!clean) return { vec: new Float32Array(0), ms: 0 };
  const t0 = performance.now();
  // BGE v1.5 官方规范：CLS pooling + L2 normalize -> 512 维单位向量
  const output = await extractor(clean, { pooling: "cls", normalize: true });
  const raw = output && output.data ? output.data : [];
  const vec = new Float32Array(raw.length);
  vec.set(raw);
  const ms = Math.max(1, Math.round(performance.now() - t0));
  return { vec, ms };
}

// 串行化 ONNX 推理调用，防止 embed 与 embedBatch 并发触发 Session already started
let inferQueue = Promise.resolve();
function runSerialized(fn) {
  const p = inferQueue.then(fn, fn);
  inferQueue = p.catch(() => {});
  return p;
}

self.addEventListener("message", async (e) => {
  const msg = e.data || {};
  const { id, type } = msg;

  if (type === "cancelBatch") {
    batchAbortFlag = true;
    return;
  }

  if (type === "unload") {
    extractor = null;
    activeDevice = "";
    loadingPromise = null;
    self.postMessage({ id, type: "unloaded" });
    return;
  }

  if (type === "init") {
    try {
      const info = await initPipeline({
        useMirror: msg.useMirror !== false,
        devicePref: msg.devicePref || "auto"
      });
      self.postMessage({ id, type: "ready", ...info });
    } catch (err) {
      self.postMessage({ id, type: "error", error: String(err?.message || err) });
    }
    return;
  }

  if (type === "embed") {
    try {
      if (!extractor) {
        await initPipeline({ useMirror: msg.useMirror !== false, devicePref: msg.devicePref || "auto" });
      }
      const { vec, ms } = await runSerialized(() => embedOne(msg.text || ""));
      self.postMessage({ id, type: "embedded", key: msg.key || "", hash: msg.hash || "", ms, vec }, [vec.buffer]);
    } catch (err) {
      self.postMessage({ id, type: "error", error: String(err?.message || err) });
    }
    return;
  }

  if (type === "embedBatch") {
    batchAbortFlag = false;
    try {
      if (!extractor) {
        await initPipeline({ useMirror: msg.useMirror !== false, devicePref: msg.devicePref || "auto" });
      }
      const items = Array.isArray(msg.items) ? msg.items : [];
      const total = items.length;
      let done = 0;
      for (const item of items) {
        if (batchAbortFlag) {
          self.postMessage({ id, type: "batchCancelled", done, total });
          return;
        }
        const { vec, ms } = await runSerialized(() => embedOne(item.text || ""));
        done++;
        self.postMessage(
          { id, type: "batchItem", key: item.key, kind: item.kind, itemId: item.itemId, hash: item.hash, done, total, ms, vec },
          [vec.buffer]
        );
      }
      self.postMessage({ id, type: "batchDone", done, total });
    } catch (err) {
      self.postMessage({ id, type: "error", error: String(err?.message || err) });
    }
  }
});
