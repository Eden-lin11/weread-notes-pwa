// ==================== 本地 AI 智能双链主控模块（Transformers.js 语义向量 + IndexedDB 向量库 + 实时跨书共鸣/观点碰撞） ====================
(function () {
  const MODEL_ID = "Xenova/bge-small-zh-v1.5";
  const VEC_DB_NAME = "weread_semantic_vec_db";
  const VEC_DB_VER = 1;
  const VEC_STORE = "vectors";

  // BGE-small-zh-v1.5 余弦相似度阈值（512维 L2 归一化向量）
  const SIM_THRESHOLD_ZETTEL = 0.56;
  const SIM_THRESHOLD_NOTE = 0.55;
  const SIM_CONTRAST_THRESHOLD = 0.58;

  // 观点碰撞 / 反向视角识别词库（当两卡核心话题相通但立场/视角形成对照时标出「⚡ 观点碰撞」）
  const CONTRAST_CUES = [
    "并非", "并不是", "不是", "反过来", "相反", "反而", "然而", "误区", "陷阱",
    "警惕", "局限", "反例", "质疑", "错觉", "伪命题", "打破", "破除", "盲区",
    "而不是", "未必", "恰恰相反", "代价", "副作用"
  ];
  const POLAR_PAIRS = [
    ["快", "慢"], ["自由", "约束"], ["自由", "秩序"], ["专注", "分心"],
    ["长期", "短期"], ["掌控", "放手"], ["输入", "输出"], ["外部", "内在"],
    ["理性", "直觉"], ["稳定", "变化"], ["独处", "社交"], ["极简", "丰盛"],
    ["目标", "过程"], ["消费", "创造"], ["焦虑", "平静"], ["主动", "被动"]
  ];

  // 运行时状态
  const state = {
    worker: null,
    status: "idle", // idle | loading | ready | indexing | error
    device: "",
    host: "",
    statusText: "",
    downloadPct: 0,
    downloadLoaded: 0,
    downloadTotal: 0,
    indexDone: 0,
    indexTotal: 0,
    lastInferMs: 0,
    vecMap: new Map(), // key ("z:id" | "n:id") -> { kind, id, hash, vec: Float32Array }
    dbLoaded: false,
    pendingReqs: new Map(),
    reqSeq: 1,
    initPromise: null,
    draftTimer: null,
    draftSeq: 0,
    latestDraftKey: "",
    latestDraftZettelScores: new Map(), // zettelId -> { sim, relation, reason }
    latestDraftNoteScores: new Map() // noteId -> { sim, reason }
  };

  // ==================== 偏好读写 ====================
  function getAiPrefs() {
    if (typeof appPrefs !== "undefined" && appPrefs) {
      if (!appPrefs.localAi || typeof appPrefs.localAi !== "object") {
        appPrefs.localAi = { enabled: false, useMirror: true, devicePref: "auto", dismissedEditorTip: false };
      }
      return appPrefs.localAi;
    }
    return { enabled: false, useMirror: true, devicePref: "auto", dismissedEditorTip: false };
  }

  function persistAiPrefs() {
    if (typeof saveAppPrefs === "function") saveAppPrefs();
  }

  function isLocalAiEnabled() {
    return !!getAiPrefs().enabled;
  }

  // ==================== 文本规范化与快速哈希 ====================
  function hashText(str) {
    let h = 0x811c9dc5;
    const s = String(str || "");
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(36) + "_" + s.length;
  }

  function buildZettelEmbedText(c) {
    if (!c) return "";
    const parts = [];
    if (c.title) parts.push(String(c.title).trim());
    if (c.body) parts.push(String(c.body).trim());
    if (Array.isArray(c.tags) && c.tags.length) parts.push(`主题：${c.tags.join("、")}`);
    return parts.join("。").slice(0, 460);
  }

  function buildNoteEmbedText(n) {
    if (!n) return "";
    const parts = [];
    if (n.quote) parts.push(String(n.quote).trim());
    if (n.thought) parts.push(`思考：${String(n.thought).trim()}`);
    const extra = typeof noteEdits !== "undefined" && noteEdits && noteEdits[n.id]?.extra
      ? String(noteEdits[n.id].extra).trim()
      : "";
    if (extra) parts.push(`整理：${extra}`);
    return parts.join(" ").slice(0, 460);
  }

  // ==================== 独立 IndexedDB 向量库（零依赖、不膨胀 JSON 备份） ====================
  let _vecDbPromise = null;
  function openVecDb() {
    if (_vecDbPromise) return _vecDbPromise;
    _vecDbPromise = new Promise((resolve) => {
      try {
        if (typeof indexedDB === "undefined" || !indexedDB) return resolve(null);
        const req = indexedDB.open(VEC_DB_NAME, VEC_DB_VER);
        req.onupgradeneeded = (e) => {
          const db = e.target.result;
          if (!db.objectStoreNames.contains(VEC_STORE)) {
            db.createObjectStore(VEC_STORE, { keyPath: "key" });
          }
        };
        req.onsuccess = (e) => resolve(e.target.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    return _vecDbPromise;
  }

  async function loadAllVectorsFromDb() {
    if (state.dbLoaded) return state.vecMap.size;
    const db = await openVecDb();
    state.dbLoaded = true;
    if (!db) return 0;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(VEC_STORE, "readonly");
        const req = tx.objectStore(VEC_STORE).getAll();
        req.onsuccess = () => {
          const rows = Array.isArray(req.result) ? req.result : [];
          rows.forEach((r) => {
            if (!r || !r.key || !r.vec) return;
            if (r.model && r.model !== MODEL_ID) return;
            const vec = r.vec instanceof Float32Array ? r.vec : new Float32Array(r.vec);
            if (vec.length > 0) {
              state.vecMap.set(r.key, { kind: r.kind, id: r.id, hash: r.hash, vec });
            }
          });
          resolve(state.vecMap.size);
        };
        req.onerror = () => resolve(0);
      } catch {
        resolve(0);
      }
    });
  }

  async function saveVectorToDb(entry) {
    state.vecMap.set(entry.key, { kind: entry.kind, id: entry.id, hash: entry.hash, vec: entry.vec });
    const db = await openVecDb();
    if (!db) return;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(VEC_STORE, "readwrite");
        tx.objectStore(VEC_STORE).put({
          key: entry.key,
          kind: entry.kind,
          id: entry.id,
          hash: entry.hash,
          model: MODEL_ID,
          vec: entry.vec,
          updatedAt: Date.now()
        });
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  }

  async function saveVectorsBatchToDb(entries) {
    if (!entries || !entries.length) return 0;
    entries.forEach((entry) => {
      state.vecMap.set(entry.key, { kind: entry.kind, id: entry.id, hash: entry.hash, vec: entry.vec });
    });
    const db = await openVecDb();
    if (!db) return entries.length;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(VEC_STORE, "readwrite");
        const store = tx.objectStore(VEC_STORE);
        const now = Date.now();
        entries.forEach((entry) => {
          store.put({
            key: entry.key,
            kind: entry.kind,
            id: entry.id,
            hash: entry.hash,
            model: MODEL_ID,
            vec: entry.vec,
            updatedAt: now
          });
        });
        tx.oncomplete = () => resolve(entries.length);
        tx.onerror = () => resolve(0);
      } catch {
        resolve(0);
      }
    });
  }

  async function clearVectorDb() {
    state.vecMap.clear();
    const db = await openVecDb();
    if (!db) return;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(VEC_STORE, "readwrite");
        tx.objectStore(VEC_STORE).clear();
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  }

  async function saveVectorsBatchToDb(entries) {
    if (!entries || !entries.length) return 0;
    entries.forEach((entry) => {
      state.vecMap.set(entry.key, { kind: entry.kind, id: entry.id, hash: entry.hash, vec: entry.vec });
    });
    const db = await openVecDb();
    if (!db) return entries.length;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(VEC_STORE, "readwrite");
        const store = tx.objectStore(VEC_STORE);
        const now = Date.now();
        entries.forEach((entry) => {
          store.put({
            key: entry.key,
            kind: entry.kind,
            id: entry.id,
            hash: entry.hash,
            model: MODEL_ID,
            vec: entry.vec,
            updatedAt: now
          });
        });
        tx.oncomplete = () => resolve(entries.length);
        tx.onerror = () => resolve(0);
      } catch {
        resolve(0);
      }
    });
  }

  // ==================== 数学与语义关系判定 ====================
  function dotProduct(a, b) {
    if (!a || !b || a.length !== b.length || !a.length) return 0;
    let sum = 0;
    for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
    return sum;
  }

  function hasContrastCue(text) {
    const s = String(text || "");
    return CONTRAST_CUES.some((w) => s.includes(w));
  }

  function detectSemanticRelation(sourceText, targetText, sourceBook, targetBook, sim) {
    const isCrossBook = !!(sourceBook && targetBook && sourceBook !== targetBook);
    let isContrast = false;
    if (sim >= SIM_CONTRAST_THRESHOLD) {
      const sCue = hasContrastCue(sourceText);
      const tCue = hasContrastCue(targetText);
      if (sCue !== tCue) {
        isContrast = true;
      } else {
        for (const [a, b] of POLAR_PAIRS) {
          if ((sourceText.includes(a) && targetText.includes(b) && !sourceText.includes(b)) ||
              (sourceText.includes(b) && targetText.includes(a) && !sourceText.includes(a))) {
            isContrast = true;
            break;
          }
        }
      }
    }
    const pct = Math.min(99, Math.max(50, Math.round(sim * 100)));
    if (isContrast) {
      return {
        relation: "contrast",
        badge: `⚡ 观点碰撞 ${pct}%`,
        reason: `${isCrossBook ? "跨书" : ""}反向视角 / 思想碰撞（本地 AI 语义 ${pct}%）`,
        isCrossBook
      };
    }
    if (isCrossBook) {
      return {
        relation: "cross",
        badge: `🌌 跨书共鸣 ${pct}%`,
        reason: `跨书思想内核相通（本地 AI 语义 ${pct}%）`,
        isCrossBook: true
      };
    }
    return {
      relation: "resonance",
      badge: `🧠 内核相通 ${pct}%`,
      reason: `本地 AI 语义共鸣 ${pct}%`,
      isCrossBook: false
    };
  }

  // ==================== Worker 通信管理 ====================
  function ensureWorker() {
    if (state.worker) return state.worker;
    // 允许自动化测试注入可控轻量引擎以验证全链路 UI 与向量计算
    if (typeof window.__AI_SEMANTIC_MOCK_ENGINE__ === "object" && window.__AI_SEMANTIC_MOCK_ENGINE__) {
      return null;
    }
    if (typeof Worker === "undefined") {
      throw new Error("当前浏览器不支持 Web Worker");
    }
    const w = new Worker("./ai-semantic-worker.js", { type: "module" });
    w.onmessage = handleWorkerMessage;
    w.onerror = (err) => {
      const reason = new Error(`推理线程异常：${err?.message || "加载失败"}`);
      state.status = "error";
      state.statusText = reason.message;
      state.pendingReqs.forEach((p) => p.reject(reason));
      state.pendingReqs.clear();
      try { w.terminate(); } catch {}
      state.worker = null;
      refreshLocalAiSettingsUI();
      renderEditorSemanticPanel();
    };
    state.worker = w;
    return w;
  }

  function handleWorkerMessage(e) {
    const msg = e.data || {};
    if (msg.type === "progress") {
      state.status = "loading";
      state.downloadPct = Number(msg.pct || 0);
      state.downloadLoaded = Number(msg.loaded || 0);
      state.downloadTotal = Number(msg.total || 0);
      const mbLoaded = (state.downloadLoaded / (1024 * 1024)).toFixed(1);
      const mbTotal = state.downloadTotal > 0 ? (state.downloadTotal / (1024 * 1024)).toFixed(1) : "~24";
      state.statusText = `正在下载本地中文语义模型：${state.downloadPct}%（${mbLoaded} / ${mbTotal} MB）`;
      refreshLocalAiSettingsUI();
      renderEditorSemanticPanel();
      return;
    }
    if (msg.type === "status") {
      if (state.status !== "ready" && state.status !== "indexing") {
        state.status = "loading";
      }
      if (msg.message) state.statusText = msg.message;
      refreshLocalAiSettingsUI();
      return;
    }
    if (msg.type === "batchItem") {
      state.indexDone = msg.done;
      state.indexTotal = msg.total;
      state.lastInferMs = msg.ms || state.lastInferMs;
      const vec = msg.vec instanceof Float32Array ? msg.vec : new Float32Array(msg.vec);
      if (vec.length) {
        saveVectorToDb({ key: msg.key, kind: msg.kind, id: msg.itemId, hash: msg.hash, vec });
      }
      if (msg.done % 3 === 0 || msg.done === msg.total) {
        refreshLocalAiSettingsUI();
      }
      return;
    }
    if (msg.type === "batchDone" || msg.type === "batchCancelled") {
      state.status = "ready";
      const pending = state.pendingReqs.get(msg.id);
      if (pending) {
        state.pendingReqs.delete(msg.id);
        pending.resolve(msg);
      }
      refreshLocalAiSettingsUI();
      if (typeof renderZettelEditorBacklinksAndUnlinked === "function") renderZettelEditorBacklinksAndUnlinked();
      if (typeof renderZettelNoteRecommendations === "function") renderZettelNoteRecommendations();
      return;
    }
    const pending = msg.id ? state.pendingReqs.get(msg.id) : null;
    if (pending) {
      state.pendingReqs.delete(msg.id);
      if (msg.type === "error") pending.reject(new Error(msg.error || "本地 AI 推理失败"));
      else pending.resolve(msg);
    }
  }

  function callWorker(payload) {
    // 仅在自动化测试环境注入 mock 引擎时走此分支；生产环境始终走真实 Transformers.js Worker
    if (typeof window.__AI_SEMANTIC_MOCK_ENGINE__ === "object" && window.__AI_SEMANTIC_MOCK_ENGINE__) {
      return runMockEngineCall(payload);
    }
    const w = ensureWorker();
    const id = state.reqSeq++;
    return new Promise((resolve, reject) => {
      state.pendingReqs.set(id, { resolve, reject });
      w.postMessage({ ...payload, id });
    });
  }

  async function runMockEngineCall(payload) {
    const mock = window.__AI_SEMANTIC_MOCK_ENGINE__;
    if (payload.type === "init") {
      return { type: "ready", device: mock.device || "webgpu", host: "https://hf-mirror.com/", model: MODEL_ID };
    }
    if (payload.type === "embed") {
      const vec = mock.embed(payload.text || "");
      return { type: "embedded", key: payload.key || "", hash: payload.hash || "", ms: 18, vec };
    }
    if (payload.type === "embedBatch") {
      const items = payload.items || [];
      let done = 0;
      for (const item of items) {
        const vec = mock.embed(item.text || "");
        done++;
        state.indexDone = done;
        state.indexTotal = items.length;
        await saveVectorToDb({ key: item.key, kind: item.kind, id: item.itemId, hash: item.hash, vec });
      }
      state.status = "ready";
      refreshLocalAiSettingsUI();
      return { type: "batchDone", done, total: items.length };
    }
    if (payload.type === "unload") return { type: "unloaded" };
    return {};
  }

  // ==================== 初始化与全库增量索引 ====================
  async function initLocalAiEngine(opts = {}) {
    await loadAllVectorsFromDb();
    if (state.status === "ready") {
      return { device: state.device, host: state.host, model: MODEL_ID };
    }
    if (state.initPromise) return state.initPromise;
    const prefs = getAiPrefs();
    state.status = "loading";
    state.downloadPct = 0;
    state.statusText = "正在准备本地中文语义模型（首次约 24MB，后续断网秒开）...";
    refreshLocalAiSettingsUI();
    renderEditorSemanticPanel();

    const p = (async () => {
      try {
        const res = await callWorker({
          type: "init",
          useMirror: prefs.useMirror !== false,
          devicePref: prefs.devicePref || "auto"
        });
        // 下载期间用户可能已关闭本地 AI 开关，避免覆盖关闭状态
        if (!isLocalAiEnabled()) return res;
        state.status = "ready";
        state.device = res.device || "wasm";
        state.host = res.host || "";
        state.downloadPct = 100;
        state.statusText = `已就绪（${state.device.toUpperCase()} · 已缓存在本机，断网可用）`;
        refreshLocalAiSettingsUI();
        renderEditorSemanticPanel();

        if (opts.autoIndex !== false) {
          rebuildLocalAiIndex({ silentIfUpToDate: true });
        }
        return res;
      } catch (err) {
        state.status = "error";
        state.statusText = `模型加载失败：${err?.message || err}（可切换镜像源后重试）`;
        refreshLocalAiSettingsUI();
        renderEditorSemanticPanel();
        throw err;
      } finally {
        state.initPromise = null;
      }
    })();
    state.initPromise = p;
    return p;
  }

  function collectStaleItems(forceAll = false) {
    const tasks = [];
    const curZettels = typeof zettelCards !== "undefined" && Array.isArray(zettelCards) ? zettelCards : [];
    const curNotes = typeof notes !== "undefined" && Array.isArray(notes) ? notes : [];

    // 优先索引永久卡（高价值、数量精炼，几秒内即可全部算完）
    for (const c of curZettels) {
      if (!c || !c.id) continue;
      const text = buildZettelEmbedText(c);
      if (text.length < 4) continue;
      const key = `z:${c.id}`;
      const hash = hashText(text);
      const cached = state.vecMap.get(key);
      if (forceAll || !cached || cached.hash !== hash) {
        tasks.push({ key, kind: "zettel", itemId: c.id, hash, text });
      }
    }

    // 接着索引未静音的书摘（带想法优先，最多全量增量索引）
    const activeNotes = curNotes.filter((n) => n && n.id && !(typeof isNoteMuted === "function" && isNoteMuted(n.id)));
    activeNotes.sort((a, b) => ((b.thought || "").trim() ? 1 : 0) - ((a.thought || "").trim() ? 1 : 0));
    for (const n of activeNotes) {
      const text = buildNoteEmbedText(n);
      if (text.length < 6) continue;
      const key = `n:${n.id}`;
      const hash = hashText(text);
      const cached = state.vecMap.get(key);
      if (forceAll || !cached || cached.hash !== hash) {
        tasks.push({ key, kind: "note", itemId: n.id, hash, text });
      }
    }
    return tasks;
  }

  async function rebuildLocalAiIndex(opts = {}) {
    if (!isLocalAiEnabled()) {
      if (!opts.silentIfUpToDate && typeof showToast === "function") {
        showToast("请先开启「本地 AI 智能双链」");
      }
      return;
    }
    if (state.status === "indexing") return;
    if (state.status !== "ready") {
      try {
        await initLocalAiEngine({ autoIndex: false });
      } catch {
        return;
      }
    }
    const tasks = collectStaleItems(!!opts.forceAll);
    if (!tasks.length) {
      if (!opts.silentIfUpToDate && typeof showToast === "function") {
        showToast("✅ 所有永久卡与书摘均已完成本地语义索引");
      }
      refreshLocalAiSettingsUI();
      return;
    }

    state.status = "indexing";
    state.indexDone = 0;
    state.indexTotal = tasks.length;
    state.statusText = `正在本地计算语义向量（0 / ${tasks.length}）...`;
    refreshLocalAiSettingsUI();

    try {
      const res = await callWorker({ type: "embedBatch", items: tasks });
      state.status = "ready";
      if (res && res.type === "batchCancelled") {
        state.statusText = `已暂停索引（已完成 ${res.done} / ${res.total}，已保存）`;
      } else {
        state.statusText = `已就绪（${(state.device || "WASM").toUpperCase()} · 断网可用）`;
        if (!opts.silentIfUpToDate && typeof showToast === "function") {
          showToast(`🧠 本地语义索引完成（新增 ${tasks.length} 条向量）`);
        }
      }
      refreshLocalAiSettingsUI();
      scheduleDraftSemanticRecs(true);
    } catch (err) {
      state.status = "error";
      state.statusText = `索引中断：${err?.message || err}`;
      refreshLocalAiSettingsUI();
    }
  }

  function stopLocalAiIndex() {
    if (state.worker && state.status === "indexing") {
      state.worker.postMessage({ type: "cancelBatch" });
    }
  }

  async function queueSingleCardEmbed(card) {
    if (!isLocalAiEnabled() || !card || !card.id) return;
    const text = buildZettelEmbedText(card);
    if (text.length < 4) return;
    const key = `z:${card.id}`;
    const hash = hashText(text);
    const existing = state.vecMap.get(key);
    if (existing && existing.hash === hash) return;
    if (state.status !== "ready") return;
    try {
      const res = await callWorker({ type: "embed", key, hash, text });
      if (res && res.vec && res.vec.length) {
        const vec = res.vec instanceof Float32Array ? res.vec : new Float32Array(res.vec);
        state.lastInferMs = res.ms || state.lastInferMs;
        await saveVectorToDb({ key, kind: "zettel", id: card.id, hash, vec });
        refreshLocalAiSettingsUI();
      }
    } catch {}
  }

  async function queueSingleNoteEmbed(note) {
    if (!isLocalAiEnabled() || !note || !note.id) return;
    const text = buildNoteEmbedText(note);
    if (text.length < 6) return;
    const key = `n:${note.id}`;
    const hash = hashText(text);
    const existing = state.vecMap.get(key);
    if (existing && existing.hash === hash) return;
    if (state.status !== "ready") return;
    try {
      const res = await callWorker({ type: "embed", key, hash, text });
      if (res && res.vec && res.vec.length) {
        const vec = res.vec instanceof Float32Array ? res.vec : new Float32Array(res.vec);
        state.lastInferMs = res.ms || state.lastInferMs;
        await saveVectorToDb({ key, kind: "note", id: note.id, hash, vec });
        refreshLocalAiSettingsUI();
      }
    } catch {}
  }

  // ==================== 同步检索：供 findUnlinkedMentions / 卡片叠栈 / 永久卡列表零延迟调用 ====================
  function getSemanticZettelMatchesForCard(cardLike, limit = 4) {
    if (!isLocalAiEnabled() || !cardLike || !state.vecMap.size) return [];
    const selfId = cardLike.id || "";
    const selfVecEntry = selfId ? state.vecMap.get(`z:${selfId}`) : null;
    if (!selfVecEntry || !selfVecEntry.vec || !selfVecEntry.vec.length) return [];
    return computeSemanticZettelMatchesFromVec(selfVecEntry.vec, cardLike, limit);
  }

  // 为单条书摘零延迟匹配已索引的语义相似永久卡（供挂入弹窗与提炼智能改挂使用）
  function getSemanticZettelMatchesForNote(note, limit = 4) {
    if (!isLocalAiEnabled() || !note || !note.id || !state.vecMap.size) return [];
    const noteVecEntry = state.vecMap.get(`n:${note.id}`);
    if (!noteVecEntry || !noteVecEntry.vec || !noteVecEntry.vec.length) return [];
    const curZettels = typeof zettelCards !== "undefined" && Array.isArray(zettelCards) ? zettelCards : [];
    const hits = [];
    for (const z of curZettels) {
      if (!z || !z.id) continue;
      const entry = state.vecMap.get(`z:${z.id}`);
      if (!entry || !entry.vec || entry.vec.length !== noteVecEntry.vec.length) continue;
      const sim = dotProduct(noteVecEntry.vec, entry.vec);
      if (sim < SIM_THRESHOLD_NOTE) continue;
      const pct = Math.min(99, Math.round(sim * 100));
      hits.push({ card: z, sim, pct, reason: `🧠 AI 语义 ${pct}%` });
    }
    hits.sort((a, b) => b.sim - a.sim);
    return hits.slice(0, limit);
  }

  function computeSemanticZettelMatchesFromVec(queryVec, cardLike, limit = 5) {
    if (!queryVec || !queryVec.length) return [];
    const curZettels = typeof zettelCards !== "undefined" && Array.isArray(zettelCards) ? zettelCards : [];
    const selfId = cardLike?.id || "";
    const selfCode = cardLike?.code || "";
    const selfParent = cardLike?.parentCode || "";
    const selfBook = String(cardLike?.sourceBook || "").trim();
    const selfText = `${cardLike?.title || ""} ${cardLike?.body || ""}`;

    const excluded = new Set([...(cardLike?.links || []), ...(cardLike?.sourceNoteIds || [])]);
    if (selfId) {
      excluded.add(selfId);
      curZettels.forEach((other) => {
        if ((other.links || []).includes(selfId)) excluded.add(other.id);
      });
    }

    const hits = [];
    for (const other of curZettels) {
      if (!other || excluded.has(other.id)) continue;
      if (selfCode && other.parentCode === selfCode) continue;
      if (selfParent && other.code === selfParent) continue;
      const entry = state.vecMap.get(`z:${other.id}`);
      if (!entry || !entry.vec || entry.vec.length !== queryVec.length) continue;
      const sim = dotProduct(queryVec, entry.vec);
      if (sim < SIM_THRESHOLD_ZETTEL) continue;
      const otherText = `${other.title || ""} ${other.body || ""}`;
      const rel = detectSemanticRelation(selfText, otherText, selfBook, other.sourceBook || "", sim);
      hits.push({
        type: "zettel",
        isSemantic: true,
        card: other,
        sim,
        score: Math.round(sim * 40),
        relation: rel.relation,
        semanticBadge: rel.badge,
        directionHint: rel.reason,
        isCrossBook: rel.isCrossBook,
        snippetHtml: typeof escapeHtml === "function"
          ? escapeHtml((other.body || other.title || "").slice(0, 68) + ((other.body || "").length > 68 ? "…" : ""))
          : String(other.body || other.title || "").slice(0, 68).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[ch]))
      });
    }
    hits.sort((a, b) => b.sim - a.sim);
    return hits.slice(0, limit);
  }

  function computeSemanticNoteMatchesFromVec(queryVec, excludedIds, limit = 12) {
    if (!queryVec || !queryVec.length) return [];
    const curNotes = typeof notes !== "undefined" && Array.isArray(notes) ? notes : [];
    const hits = [];
    for (const n of curNotes) {
      if (!n || !n.id || excludedIds.has(n.id)) continue;
      if (typeof isNoteMuted === "function" && isNoteMuted(n.id)) continue;
      const entry = state.vecMap.get(`n:${n.id}`);
      if (!entry || !entry.vec || entry.vec.length !== queryVec.length) continue;
      const sim = dotProduct(queryVec, entry.vec);
      if (sim < SIM_THRESHOLD_NOTE) continue;
      const pct = Math.min(99, Math.round(sim * 100));
      hits.push({ note: n, sim, reason: `🧠 AI 语义 ${pct}%` });
    }
    hits.sort((a, b) => b.sim - a.sim);
    return hits.slice(0, limit);
  }

  // ==================== 永久卡编辑器实时语义联想（写新卡几十毫秒推送内核相通/相反旧卡） ====================
  function scheduleDraftSemanticRecs(immediate = false) {
    clearTimeout(state.draftTimer);
    renderEditorSemanticPanel();
    if (!isLocalAiEnabled()) return;

    const modal = document.getElementById("zettelModal");
    if (!modal || modal.classList.contains("hidden")) return;

    const run = async () => {
      const titleVal = (document.getElementById("zettelTitleInput")?.value || "").trim();
      const bodyVal = (document.getElementById("zettelBodyInput")?.value || "").trim();
      const sourceBookVal = (document.getElementById("zettelSourceBookInput")?.value || "").trim();
      const parentVal = (document.getElementById("zettelParentSelect")?.value || "").trim();
      const codeVal = (document.getElementById("zettelCodeInput")?.value || "").trim();
      const draftText = `${titleVal}。${bodyVal}`.trim();

      if (draftText.length < 6) {
        state.latestDraftKey = "";
        state.latestDraftZettelScores.clear();
        state.latestDraftNoteScores.clear();
        renderEditorSemanticPanel();
        return;
      }

      if (state.status !== "ready" && state.status !== "indexing") {
        // 如果已开启但模型仍在冷启动中，先尝试静默加载缓存模型
        if (state.status === "idle") {
          initLocalAiEngine({ autoIndex: false }).then(() => scheduleDraftSemanticRecs(true)).catch(() => {});
        }
        return;
      }

      const seq = ++state.draftSeq;
      try {
        const res = await callWorker({ type: "embed", key: "draft", text: draftText });
        if (seq !== state.draftSeq) return; // 已有更新的输入
        if (!res || !res.vec || !res.vec.length) return;
        const vec = res.vec instanceof Float32Array ? res.vec : new Float32Array(res.vec);
        state.lastInferMs = res.ms || state.lastInferMs;

        const cardLike = {
          id: typeof editingZettelId !== "undefined" ? editingZettelId : "",
          code: codeVal,
          parentCode: parentVal,
          title: titleVal,
          body: bodyVal,
          sourceBook: sourceBookVal,
          tags: typeof draftZettelTags !== "undefined" ? draftZettelTags : [],
          links: typeof draftZettelLinks !== "undefined" ? draftZettelLinks : [],
          sourceNoteIds: typeof draftZettelSourceNoteIds !== "undefined" ? draftZettelSourceNoteIds : []
        };

        const zHits = computeSemanticZettelMatchesFromVec(vec, cardLike, 6);
        const excludedNotes = new Set([
          ...(typeof draftZettelSourceNoteIds !== "undefined" ? draftZettelSourceNoteIds : []),
          ...(typeof draftZettelLinks !== "undefined" ? draftZettelLinks : [])
        ]);
        const nHits = computeSemanticNoteMatchesFromVec(vec, excludedNotes, 12);

        state.latestDraftKey = hashText(draftText);
        state.latestDraftZettelScores = new Map(zHits.map((h) => [h.card.id, h]));
        state.latestDraftNoteScores = new Map(nHits.map((h) => [h.note.id, h]));

        renderEditorSemanticPanel(zHits, res.ms || 0);
        if (typeof renderZettelNoteRecommendations === "function") renderZettelNoteRecommendations();
      } catch {
        // 静默失败，不影响普通写作
      }
    };

    if (immediate) run();
    else state.draftTimer = setTimeout(run, 420);
  }

  function renderEditorSemanticPanel(explicitHits = null, elapsedMs = 0) {
    const box = document.getElementById("zettelEditorSemanticBox");
    if (!box) return;
    const prefs = getAiPrefs();
    const esc = typeof escapeHtml === "function" ? escapeHtml : (s) => String(s || "");
    const eAttr = typeof escAttr === "function" ? escAttr : (s) => encodeURIComponent(String(s || ""));

    if (!prefs.enabled) {
      if (prefs.dismissedEditorTip) {
        box.classList.add("hidden");
        box.replaceChildren();
        return;
      }
      box.classList.remove("hidden");
      box.innerHTML = `
        <div class="ai-sem-promo-row">
          <span class="ai-sem-promo-text">🧠 开启「本地 AI 智能双链」：下载 24MB 小模型一次，断网也能发现<b>零字重合但内核相通/相反</b>的跨书旧卡</span>
          <div class="row" style="gap: 4px; flex-shrink: 0;">
            <button type="button" class="ai-sem-mini-btn primary" onclick="openLocalAiSettingsFromEditor()">去开启</button>
            <button type="button" class="ai-sem-mini-btn ghost" onclick="dismissEditorLocalAiTip()" aria-label="关闭提示">✕</button>
          </div>
        </div>
      `;
      return;
    }

    if (state.status === "loading") {
      box.classList.remove("hidden");
      box.innerHTML = `
        <div class="ai-sem-status-strip">
          <span>🧠 ${esc(state.statusText || "正在加载本地中文语义模型...")}</span>
          <div class="ai-sem-mini-bar"><div class="ai-sem-mini-fill" style="width:${state.downloadPct || 12}%;"></div></div>
        </div>
      `;
      return;
    }

    const hits = Array.isArray(explicitHits)
      ? explicitHits
      : Array.from(state.latestDraftZettelScores.values());

    const activeLinks = new Set(typeof draftZettelLinks !== "undefined" ? draftZettelLinks : []);
    const visibleHits = hits.filter((h) => h && h.card && !activeLinks.has(h.card.id)).slice(0, 4);

    if (!visibleHits.length) {
      const zIndexed = countIndexedByKind("zettel");
      if (zIndexed === 0 && (typeof zettelCards !== "undefined" && zettelCards.length > 0)) {
        box.classList.remove("hidden");
        box.innerHTML = `
          <div class="ai-sem-status-strip between">
            <span>🧠 本地 AI 已就绪，尚未为已有 ${zettelCards.length} 张永久卡建立语义索引</span>
            <button type="button" class="ai-sem-mini-btn primary" onclick="rebuildLocalAiIndex()">⚡ 立即索引</button>
          </div>
        `;
      } else {
        box.classList.add("hidden");
        box.replaceChildren();
      }
      return;
    }

    const msBadge = (elapsedMs || state.lastInferMs) ? `${elapsedMs || state.lastInferMs}ms · ` : "";
    box.classList.remove("hidden");
    box.innerHTML = `
      <div class="ai-sem-head">
        <span>🧠 本地 AI 智能双链（${visibleHits.length} 张语义共鸣/碰撞）</span>
        <span class="ai-sem-meta">${esc(msBadge)}${esc((state.device || "WASM").toUpperCase())} 本机离线</span>
      </div>
      <div class="ai-sem-list">
        ${visibleHits.map((m) => {
          const compassPrefix = m.relation === "contrast" ? "➡️ 碰撞：" : "⬅️ 类比：";
          const prefillReason = `${compassPrefix}${m.directionHint || ""}`;
          return `
          <div class="ai-sem-item ${m.relation === "contrast" ? "is-contrast" : ""}">
            <div class="ai-sem-info" onclick="openCardPreview('zettel', '${eAttr(m.card.id)}', true)">
              <div class="ai-sem-title-row">
                <span class="ai-sem-title">${m.card.cardKind === "concept" ? "📘" : "🧬"} ${esc(m.card.code)} ${esc(m.card.title || "未命名观点")}</span>
                <span class="ai-sem-badge ${m.relation === "contrast" ? "contrast" : (m.isCrossBook ? "cross" : "")}">${esc(m.semanticBadge)}</span>
              </div>
              <div class="ai-sem-snippet">${m.card.sourceBook ? `<span class="ai-sem-book">《${esc(m.card.sourceBook)}》</span>` : ""}${m.snippetHtml}</div>
            </div>
            <button type="button" class="unlinked-quick-btn ai-sem-link-btn" onclick="addUnlinkedToZettelDraft('${eAttr(m.card.id)}', '${eAttr(prefillReason)}'); scheduleDraftSemanticRecs(true);">＋ 关联</button>
          </div>
        `;
        }).join("")}
      </div>
    `;
  }

  function getDraftSemanticScores() {
    return {
      enabled: isLocalAiEnabled(),
      zettels: state.latestDraftZettelScores,
      notes: state.latestDraftNoteScores
    };
  }

  function countIndexedByKind(kind) {
    let n = 0;
    state.vecMap.forEach((v) => { if (v.kind === kind) n++; });
    return n;
  }

  // ==================== 设置页控制与状态刷新 ====================
  function refreshLocalAiSettingsUI() {
    const prefs = getAiPrefs();
    const toggle = document.getElementById("prefLocalAiEnabled");
    const mirrorChk = document.getElementById("prefLocalAiMirror");
    const badgeEl = document.getElementById("localAiStatusBadge");
    const detailEl = document.getElementById("localAiStatusDetail");
    const progWrap = document.getElementById("localAiProgressWrap");
    const progFill = document.getElementById("localAiProgressFill");
    const progText = document.getElementById("localAiProgressText");
    const actionsRow = document.getElementById("localAiActionsRow");
    const stopBtn = document.getElementById("localAiStopBtn");
    const indexBtn = document.getElementById("localAiIndexBtn");

    if (toggle) toggle.checked = !!prefs.enabled;
    if (mirrorChk) mirrorChk.checked = prefs.useMirror !== false;

    const zTotal = typeof zettelCards !== "undefined" ? zettelCards.length : 0;
    const nTotal = typeof notes !== "undefined" ? notes.length : 0;
    const zDone = countIndexedByKind("zettel");
    const nDone = countIndexedByKind("note");

    if (badgeEl) {
      if (!prefs.enabled) {
        badgeEl.className = "ai-status-pill off";
        badgeEl.textContent = "未开启";
      } else if (state.status === "loading") {
        badgeEl.className = "ai-status-pill loading";
        badgeEl.textContent = `下载/加载中 ${state.downloadPct}%`;
      } else if (state.status === "indexing") {
        badgeEl.className = "ai-status-pill loading";
        badgeEl.textContent = `索引中 ${state.indexDone}/${state.indexTotal}`;
      } else if (state.status === "ready") {
        badgeEl.className = "ai-status-pill ready";
        badgeEl.textContent = `已就绪 · ${(state.device || "WASM").toUpperCase()}`;
      } else if (state.status === "error") {
        badgeEl.className = "ai-status-pill error";
        badgeEl.textContent = "加载异常";
      } else {
        badgeEl.className = "ai-status-pill ready";
        badgeEl.textContent = "已开启（待唤醒）";
      }
    }

    if (detailEl) {
      if (!prefs.enabled) {
        detailEl.textContent = "开启后首次下载约 24MB 量化版中文语义模型（bge-small-zh-v1.5），永久缓存在本机浏览器，断网可用、0 费用、笔记绝不上传。";
      } else {
        const extra = state.statusText ? `${state.statusText} · ` : "";
        detailEl.textContent = `${extra}已索引永久卡 ${zDone}/${zTotal} 张、书摘 ${nDone}/${nTotal} 条。`;
      }
    }

    const showProg = prefs.enabled && (state.status === "loading" || state.status === "indexing");
    if (progWrap) progWrap.classList.toggle("hidden", !showProg);
    if (showProg && progFill && progText) {
      if (state.status === "loading") {
        progFill.style.width = `${Math.max(6, state.downloadPct)}%`;
        progText.textContent = state.statusText || `正在下载模型 ${state.downloadPct}%`;
      } else {
        const pct = state.indexTotal > 0 ? Math.round((state.indexDone / state.indexTotal) * 100) : 0;
        progFill.style.width = `${Math.max(4, pct)}%`;
        progText.textContent = `正在本机计算语义向量：${state.indexDone} / ${state.indexTotal}（${pct}%）`;
      }
    }

    if (actionsRow) actionsRow.classList.toggle("hidden", !prefs.enabled);
    if (stopBtn) stopBtn.classList.toggle("hidden", state.status !== "indexing");
    if (indexBtn) indexBtn.disabled = state.status === "loading" || state.status === "indexing";
  }

  async function toggleLocalAiSemantic(checked) {
    const prefs = getAiPrefs();
    prefs.enabled = !!checked;
    if (checked) prefs.dismissedEditorTip = false;
    persistAiPrefs();
    refreshLocalAiSettingsUI();

    if (checked) {
      try {
        await initLocalAiEngine({ autoIndex: true });
        if (typeof showToast === "function") showToast("🧠 本地 AI 智能双链已开启，模型已缓存至本机");
      } catch (err) {
        if (typeof showToast === "function") showToast(`⚠️ 本地 AI 模型加载失败：${err?.message || "请检查网络或切换镜像"}`, 4200);
      }
    } else {
      stopLocalAiIndex();
      state.latestDraftZettelScores.clear();
      state.latestDraftNoteScores.clear();
      if (state.worker) {
        try { state.worker.postMessage({ type: "unload" }); } catch {}
      }
      state.status = "idle";
      state.statusText = "";
      refreshLocalAiSettingsUI();
      renderEditorSemanticPanel();
      if (typeof showToast === "function") showToast("已关闭本地 AI 智能双链（已缓存模型仍保留，下次秒开）");
    }
  }

  function setLocalAiMirror(useMirror) {
    const prefs = getAiPrefs();
    prefs.useMirror = !!useMirror;
    persistAiPrefs();
    refreshLocalAiSettingsUI();
    if (typeof showToast === "function") {
      showToast(useMirror ? "已切换为国内镜像源（hf-mirror.com）" : "已切换为 HuggingFace 官方源");
    }
  }

  async function clearLocalAiCache() {
    stopLocalAiIndex();
    await clearVectorDb();
    state.latestDraftZettelScores.clear();
    state.latestDraftNoteScores.clear();
    try {
      if (typeof caches !== "undefined") {
        await caches.delete("transformers-cache");
      }
    } catch {}
    if (state.worker) {
      try { state.worker.postMessage({ type: "unload" }); } catch {}
    }
    state.status = "idle";
    state.device = "";
    state.downloadPct = 0;
    state.statusText = "已清空本地模型文件与向量索引";
    refreshLocalAiSettingsUI();
    renderEditorSemanticPanel();
    if (typeof showToast === "function") showToast("🗑️ 已清空本地 AI 模型缓存与语义向量库");
  }

  async function exportLocalAiVectors() {
    await loadAllVectorsFromDb();
    if (!state.vecMap.size) {
      if (typeof showToast === "function") showToast("暂无可导出的向量缓存，请先索引卡片与书摘");
      return;
    }
    const vectors = [];
    let dim = 0;
    state.vecMap.forEach((entry, key) => {
      if (!entry || !entry.vec || !entry.vec.length) return;
      if (!dim) dim = entry.vec.length;
      const arr = new Array(entry.vec.length);
      for (let i = 0; i < entry.vec.length; i++) {
        arr[i] = Math.round(entry.vec[i] * 1e5) / 1e5;
      }
      vectors.push({
        key,
        kind: entry.kind || (String(key).startsWith("z:") ? "zettel" : "note"),
        id: entry.id || String(key).slice(2),
        hash: entry.hash || "",
        vec: arr
      });
    });
    const payload = {
      schema: "weread-semantic-vectors/v1",
      model: MODEL_ID,
      dim,
      exportedAt: new Date().toISOString(),
      count: vectors.length,
      vectors
    };
    const d = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    const filename = `weread-local-ai-vectors-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.json`;
    const blob = new Blob([JSON.stringify(payload)], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    if (typeof showToast === "function") {
      showToast(`📤 已导出 ${vectors.length} 条向量缓存（${(blob.size / 1024 / 1024).toFixed(2)} MB）`);
    }
  }

  async function importLocalAiVectors(event) {
    const file = event && event.target && event.target.files ? event.target.files[0] : null;
    if (event && event.target) event.target.value = "";
    if (!file) return;
    let parsed = null;
    try {
      const text = await file.text();
      parsed = JSON.parse(text);
    } catch {
      if (typeof showToast === "function") showToast("❌ 读取失败：文件不是有效的 JSON");
      return;
    }
    if (!parsed || parsed.schema !== "weread-semantic-vectors/v1" || !Array.isArray(parsed.vectors)) {
      if (typeof showToast === "function") showToast("❌ 文件格式不匹配，请选择从本应用导出的向量缓存 JSON");
      return;
    }
    if (parsed.model && parsed.model !== MODEL_ID) {
      if (typeof showToast === "function") showToast(`⚠️ 模型版本不一致（文件为 ${parsed.model}，当前为 ${MODEL_ID}），无法混用`);
      return;
    }
    await loadAllVectorsFromDb();
    const validEntries = [];
    let skipped = 0;
    for (const item of parsed.vectors) {
      if (!item || !item.key || !Array.isArray(item.vec) || !item.vec.length) {
        skipped++;
        continue;
      }
      validEntries.push({
        key: String(item.key),
        kind: item.kind === "note" ? "note" : "zettel",
        id: String(item.id || String(item.key).slice(2)),
        hash: String(item.hash || ""),
        vec: new Float32Array(item.vec)
      });
    }
    const imported = await saveVectorsBatchToDb(validEntries);
    state.statusText = `已导入 ${imported} 条向量缓存`;
    refreshLocalAiSettingsUI();
    if (typeof renderZettelEditorBacklinksAndUnlinked === "function") renderZettelEditorBacklinksAndUnlinked();
    if (typeof scheduleDraftSemanticRecs === "function") scheduleDraftSemanticRecs(true);
    if (typeof showToast === "function") {
      showToast(`📥 已导入 ${imported} 条语义向量缓存${skipped ? `（跳过 ${skipped} 条无效项）` : ""}`);
    }
  }

  function dismissEditorLocalAiTip() {
    const prefs = getAiPrefs();
    prefs.dismissedEditorTip = true;
    persistAiPrefs();
    renderEditorSemanticPanel();
  }

  function openLocalAiSettingsFromEditor() {
    if (typeof openSettingsModal === "function") {
      openSettingsModal("tools");
      setTimeout(() => {
        const el = document.getElementById("localAiSettingsSection");
        if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
      }, 120);
    }
  }

  // 启动时静默预载已缓存的向量库（零网络请求、几毫秒完成）
  window.addEventListener("load", () => {
    setTimeout(async () => {
      await loadAllVectorsFromDb();
      refreshLocalAiSettingsUI();
      // 若用户之前已开启过本地 AI，静默从浏览器缓存唤醒推理 Worker（断网也秒开）
      if (isLocalAiEnabled()) {
        initLocalAiEngine({ autoIndex: true }).catch(() => {});
      }
    }, 600);
  });

  // 暴露全局接口
  window.isLocalAiEnabled = isLocalAiEnabled;
  window.toggleLocalAiSemantic = toggleLocalAiSemantic;
  window.setLocalAiMirror = setLocalAiMirror;
  window.rebuildLocalAiIndex = rebuildLocalAiIndex;
  window.stopLocalAiIndex = stopLocalAiIndex;
  window.clearLocalAiCache = clearLocalAiCache;
  window.exportLocalAiVectors = exportLocalAiVectors;
  window.importLocalAiVectors = importLocalAiVectors;
  window.refreshLocalAiSettingsUI = refreshLocalAiSettingsUI;
  window.scheduleDraftSemanticRecs = scheduleDraftSemanticRecs;
  window.renderEditorSemanticPanel = renderEditorSemanticPanel;
  window.getSemanticZettelMatchesForCard = getSemanticZettelMatchesForCard;
  window.getSemanticZettelMatchesForNote = getSemanticZettelMatchesForNote;
  window.getDraftSemanticScores = getDraftSemanticScores;
  window.queueSingleCardEmbed = queueSingleCardEmbed;
  window.queueSingleNoteEmbed = queueSingleNoteEmbed;
  window.dismissEditorLocalAiTip = dismissEditorLocalAiTip;
  window.openLocalAiSettingsFromEditor = openLocalAiSettingsFromEditor;
  window.__getLocalAiState = () => ({
    status: state.status,
    device: state.device,
    vecCount: state.vecMap.size,
    zettelCount: countIndexedByKind("zettel"),
    noteCount: countIndexedByKind("note"),
    lastInferMs: state.lastInferMs
  });
})();
