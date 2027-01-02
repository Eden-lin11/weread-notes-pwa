const _memStore = {};
let _quotaWarnedAt = 0;
function notifyStorageQuotaExceeded() {
  const now = Date.now();
  if (now - _quotaWarnedAt < 8000) return;
  _quotaWarnedAt = now;
  if (typeof showToast === "function") {
    showToast("⚠️ 浏览器本地存储空间已满！请立即去「⚙️ 设置」导出全量备份 (.json)", 5200);
  }
}

const safeStorage = {
  getItem(k) {
    try { return window.localStorage.getItem(k); } catch (e) { return k in _memStore ? _memStore[k] : null; }
  },
  setItem(k, v) {
    _memStore[k] = String(v);
    try {
      window.localStorage.setItem(k, String(v));
      return true;
    } catch (e) {
      if (e && (e.name === "QuotaExceededError" || e.code === 22 || e.code === 1014)) {
        notifyStorageQuotaExceeded();
      }
      return false;
    }
  },
  removeItem(k) {
    delete _memStore[k];
    try { window.localStorage.removeItem(k); } catch (e) {}
  }
};

// --- 零依赖 IndexedDB 大容量本地存储（11 项核心数据全进大仓库，突破 5MB 上限 + 读写故障保护 + 代次裁决） ---
const IDB_LARGE_KEYS = [
  "wr_books", "wr_notes", "wr_note_edits", "wr_book_edits",
  "wr_trash_books", "wr_trash_notes",
  "wr_zettel_cards", "wr_moc_cards", "wr_zettel_drafts",
  "wr_trash_zettels", "wr_trash_mocs"
];
const STORAGE_GEN_KEY = "wr_storage_gen_v1";
let _storageReadErrorGuard = false;
let _writeFailWarnedAt = 0;

function notifyStorageWriteFailed(detail = "") {
  const now = Date.now();
  if (now - _writeFailWarnedAt < 6000) return;
  _writeFailWarnedAt = now;
  if (typeof showToast === "function") {
    showToast(`⚠️ 保存失败（${detail || "浏览器存储空间不足或权限受限"}）！请立即去「⚙️ 设置」导出备份 (.json)`, 5600);
  }
}

function _readStorageGenMap() {
  try {
    const raw = window.localStorage.getItem(STORAGE_GEN_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function _markStorageGen(key, tier) {
  try {
    const map = _readStorageGenMap();
    const cur = map[key] && typeof map[key] === "object" ? map[key] : {};
    cur[tier] = Date.now();
    map[key] = cur;
    window.localStorage.setItem(STORAGE_GEN_KEY, JSON.stringify(map));
  } catch {}
}

function clearStorageReadErrorGuard() {
  _storageReadErrorGuard = false;
}
window.clearStorageReadErrorGuard = clearStorageReadErrorGuard;

const idbStore = (() => {
  let dbPromise = null;
  let available = false;
  let openFailed = false;
  function open() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve) => {
      try {
        if (typeof indexedDB === "undefined" || !indexedDB) { resolve(null); return; }
        const req = indexedDB.open("weread_zettel_db", 1);
        req.onupgradeneeded = (e) => {
          const db = e.target.result;
          if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv");
        };
        req.onsuccess = (e) => { available = true; openFailed = false; resolve(e.target.result); };
        req.onerror = () => { available = false; openFailed = true; resolve(null); };
      } catch (err) {
        available = false;
        openFailed = true;
        resolve(null);
      }
    });
    return dbPromise;
  }
  async function getWithStatus(key) {
    const db = await open();
    if (!db) return { status: openFailed ? "error" : "unavailable", value: undefined };
    return new Promise((resolve) => {
      try {
        const tx = db.transaction("kv", "readonly");
        const req = tx.objectStore("kv").get(key);
        req.onsuccess = () => {
          if (req.result === undefined) resolve({ status: "missing", value: undefined });
          else resolve({ status: "ok", value: req.result });
        };
        req.onerror = (err) => resolve({ status: "error", value: undefined, error: err });
      } catch (err) {
        resolve({ status: "error", value: undefined, error: err });
      }
    });
  }
  async function get(key) {
    const res = await getWithStatus(key);
    return res.status === "ok" ? res.value : undefined;
  }
  async function set(key, val) {
    const db = await open();
    if (!db) return false;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction("kv", "readwrite");
        tx.objectStore("kv").put(val, key);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch { resolve(false); }
    });
  }
  return { open, get, getWithStatus, set, isAvailable: () => available, didOpenFail: () => openFailed };
})();
const WORDS_PER_MIN_WAN = 0.04;

const PREFILLED_CATALOG = {
  "老友、爱人和大麻烦：《老友记》“钱德勒”唯一亲笔自传": { words: 15.1, douban: "7.9" },
  "居里夫人自传": { words: 3.2, douban: "8.8" },
  "鲁滨逊漂流记": { words: 18.0, douban: "8.1" },
  "巴托比（果麦经典）": { words: 3.0, douban: "8.1" },
  "我走不出我的黑夜": { words: "", douban: "8.1" },
  "失明症漫记（罗翔推荐）": { words: 10.0, douban: "9.0" },
  "在轮下（果麦经典）": { words: "", douban: "8.6" },
  "作家榜名著：月亮与六便士": { words: 14.9, douban: "8.8" },
  "悉达多（知书经典）": { words: 8.3, douban: "9.3" },
  "西西弗神话": { words: 7.1, douban: "" },
  "面纱": { words: 7.5, douban: "8.8" },
  "伊甸之东": { words: "", douban: "9.0" },
  "偷书贼": { words: 22.5, douban: "8.8" },
  "堂吉诃德（全2册）": { words: 62.3, douban: "8.8" },
  "流俗地 ([马来西亚] 黎紫书)": { words: "", douban: "9.1" },
  "我与地坛（插图版）": { words: 13.6, douban: "9.3" },
  "琥珀+恋爱的犀牛": { words: "", douban: "8.8" },
  "刀锋": { words: 19.0, douban: "9.0" },
  "过于喧嚣的孤独·底层的珍珠": { words: 12.6, douban: "8.8" },
  "黄色墙纸：吉尔曼女性小说选（果麦经典）": { words: "", douban: "8.4" },
  "朗读者": { words: 8.9, douban: "8.4" },
  "献给阿尔吉侬的花束": { words: 14.0, douban: "9.1" },
  "我可能错了": { words: 9.6, douban: "8.3" },
  "地狱变（轻经典）": { words: 2.0, douban: "8.1" },
  "圣经的故事（果麦经典）": { words: "", douban: "7.4" },
  "贪婪的多巴胺": { words: 15.5, douban: "7.7" },
  "掌控习惯：如何养成好习惯并戒除坏习惯（《原子习惯》中文版）（新版）": { words: 18.0, douban: "8.3" },
  "万千微尘纷坠心田：文学阅读的生命化": { words: "", douban: "8.6" },
  "轻松主义：让关键的事情变得容易做": { words: 11.7, douban: "7.4" },
  "逻辑女孩——论辩篇：我们是如何变得更聪明的？": { words: 12.1, douban: "7.8" },
  "银、剑、石：拉丁美洲的三重烙印": { words: 29.1, douban: "9.0" },
  "中国文化课": { words: 33.0, douban: "8.3" },
  "未发现的自我": { words: "", douban: "7.8" },
  "高敏感心理学：敏感也是天赋": { words: 4.6, douban: "6.0" },
  "纳瓦尔宝典": { words: "", douban: "8.3" },
  "麦田里的守望者（塞林格作品）": { words: 11.9, douban: "8.1" },
  "当下的力量（珍藏版）": { words: "", douban: "8.5" },
  "活在此时此刻": { words: "", douban: "8.8" },
  "当下的力量实践手册": { words: 4.1, douban: "8.4" },
  "浮士德（第一部）": { words: "", douban: "8.8" },
  "六祖坛经（白话版）": { words: "", douban: "8.8" },
  "毛泽东选集（全四卷）": { words: "", douban: "9.9" },
  "人生借阅室（打开一种人生）": { words: 10.7, douban: "7.9" },
  "对我无害之人": { words: 13.1, douban: "8.1" },
  "1984": { words: "", douban: "9.4" },
  "马可·波罗游记（经典世界名著）": { words: "", douban: "7.2" },
  "易中天带你读懂中国（套装共5册）": { words: "", douban: "8.1" },
  "鲁迅精选9册": { words: "", douban: "9.5" },
  "越过内心那座山：12个普遍心理问题的自我疗愈": { words: 11.0, douban: "8.0" },
  "如何为爱立界限": { words: 13.9, douban: "7.6" },
  "胡思乱想消除指南：用认知行为策略走出情绪困境": { words: 18.9, douban: "8.1" },
  "感恩日记": { words: 16.6, douban: "8.3" },
  "沉思录": { words: "", douban: "" },
  "生命之书：365天的静心冥想": { words: 14.1, douban: "8.7" },
  "容忍与自由": { words: "", douban: "8.5" },
  "刘擎西方现代思想讲义": { words: "", douban: "9.2" },
  "要么孤独要么庸俗": { words: "", douban: "8.3" },
  "两地书": { words: "", douban: "8.5" },
  "赌徒": { words: "", douban: "9.0" },
  "简单的逻辑学：清晰思考的起点": { words: 5.3, douban: "7.5" },
  "拖延心理学：越拖越慌？救急指南": { words: 18.0, douban: "8.2" },
  "为什么没人早点告诉我？": { words: 13.2, douban: "7.4" },
  "打开心智": { words: 14.6, douban: "8.5" },
  "病隙碎笔": { words: 9.6, douban: "8.8" },
  "克拉多克太太（毛姆文集）": { words: "", douban: "8.9" },
  "人性的优点：如何停止忧虑，开创人生（果麦经典）": { words: "", douban: "8.0" },
  "潜规则：中国历史中的真实游戏": { words: "", douban: "8.3" },
  "爱的艺术": { words: 6.7, douban: "8.9" },
  "幸福之路（果麦经典）": { words: "", douban: "8.9" },
  "心理类型": { words: "", douban: "9.1" },
  "福格行为模型：你会越来越有能量": { words: "", douban: "8.7" },
  "游戏改变人生": { words: 22.7, douban: "7.2" },
  "第二性 合卷本": { words: "", douban: "8.7" },
  "西游记（全本无删减版，生僻字注音注解，人物关系图）": { words: "", douban: "9.5" },
  "尘埃落定（同名电视剧原著）": { words: 48.1, douban: "8.6" },
  "荒原狼": { words: "", douban: "8.6" },
  "飞鸟集": { words: "", douban: "7.9" },
  "韧性练习：达成目标的思维与行动指南": { words: "", douban: "7.2" },
  "小妇人（经典译林）": { words: 26.0, douban: "8.4" },
  "变形记（马尔克斯：卡夫卡教会我写真正的小说）": { words: "", douban: "8.3" },
  "像水一样吧，朋友：我从父亲李小龙身上获得的智慧、哲思和勇气": { words: "", douban: "8.4" },
  "儿童教育心理学": { words: "", douban: "8.1" },
  "心流：最优体验心理学": { words: "", douban: "8.1" },
  "诗里特别有禅": { words: "", douban: "8.4" },
  "中国哲学简史（插图修订版）": { words: 18.0, douban: "" },
  "如何结交比你更优秀的人：把高端人脉变为优质人生资源": { words: "", douban: "7.5" },
  "众神的样子：希腊神话与西方艺术": { words: "", douban: "8.7" },
  "毓老师说老子": { words: "", douban: "8.7" },
  "你一生的故事（译林幻系列）": { words: "", douban: "8.6" },
  "老子的智慧（纪念典藏版）": { words: "", douban: "8.5" },
  "思辨力35讲：像辩手一样思考": { words: "", douban: "8.1" },
  "亲密关系（第8版）": { words: 35.5, douban: "9.0" },
  "好的心理治愈只需一次：《了凡四训》的心理学解读": { words: "", douban: "8.1" },
  "也许你该找个人聊聊自助练习手册": { words: "", douban: "7.5" },
  "幸福的要素": { words: "", douban: "7.1" },
  "理想国：新译与导读": { words: "", douban: "8.9" },
  "乱世佳人（套装上下册）（译文名著精选）": { words: "", douban: "9.4" },
  "追忆似水年华（全集）": { words: "", douban: "9.2" },
  "鲁迅全集（全十八卷）": { words: "", douban: "9.3" },
  "名人传": { words: "", douban: "8.4" },
  "荣格自传：回忆、梦与思考": { words: "", douban: "8.1" },
  "钢铁是怎样炼成的（名家译、深度注释、人物关系图）当你觉得撑不下去时，这本书就是一记耳光加拥抱。": { words: "", douban: "8.4" }
};

function readJsonStorage(key, fallback) {
  try {
    const raw = safeStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

let books = readJsonStorage("wr_books", []);
let notes = readJsonStorage("wr_notes", []);
let noteEdits = readJsonStorage("wr_note_edits", {});
let bookEdits = readJsonStorage("wr_book_edits", {});
let seenNoteIds = readJsonStorage("wr_seen_notes", []);
let deletedBooks = readJsonStorage("wr_deleted_books", []);
let deletedNotes = readJsonStorage("wr_deleted_notes", []);
let droppedBooks = readJsonStorage("wr_dropped_books", []);
let customTags = readJsonStorage("wr_custom_tags", []);
let modifiedBooks = readJsonStorage("wr_modified_books", []);
let modifiedNotes = readJsonStorage("wr_modified_notes", []);
let trashBooks = readJsonStorage("wr_trash_books", []);
let trashNotes = readJsonStorage("wr_trash_notes", []);
let trashZettels = readJsonStorage("wr_trash_zettels", []);
let trashMocs = readJsonStorage("wr_trash_mocs", []);
let zettelCards = readJsonStorage("wr_zettel_cards", []);
let mocCards = readJsonStorage("wr_moc_cards", []);
let zettelDrafts = readJsonStorage("wr_zettel_drafts", []);
const DEFAULT_APP_PREFS = {
  autoSaveOnClose: false,
  zettelFilter: "all",
  shelfViewMode: "list",
  reviewThoughtOnly: false,
  localAi: {
    enabled: false,
    useMirror: true,
    devicePref: "auto",
    dismissedEditorTip: false
  },
  habitLog: {},
  sorts: {
    zettel: { field: "code", dir: "asc" },
    moc: { field: "updatedAt", dir: "desc" },
    lit: { field: "updatedAt", dir: "desc" },
    shelf: { field: "date", dir: "desc" },
    books: { field: "finishDate", dir: "desc" }
  }
};
let appPrefs = (() => {
  try {
    const raw = JSON.parse(safeStorage.getItem("wr_app_prefs") || "null");
    if (!raw || typeof raw !== "object") return structuredClone(DEFAULT_APP_PREFS);
    const mergedSorts = { ...DEFAULT_APP_PREFS.sorts, ...(raw.sorts || {}) };
    if (mergedSorts.shelf && mergedSorts.shelf.field === "default") {
      mergedSorts.shelf = { field: "date", dir: "desc" };
    }
    return {
      ...DEFAULT_APP_PREFS,
      ...raw,
      localAi: { ...DEFAULT_APP_PREFS.localAi, ...(raw.localAi && typeof raw.localAi === "object" ? raw.localAi : {}) },
      habitLog: (raw.habitLog && typeof raw.habitLog === "object") ? raw.habitLog : {},
      sorts: mergedSorts
    };
  } catch {
    return structuredClone(DEFAULT_APP_PREFS);
  }
})();

function nowStamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function ensureTimestampsAll() {
  const ts = nowStamp();
  let changed = false;
  (zettelCards || []).forEach((c) => {
    if (!c.createdAt) { c.createdAt = c.updatedAt || ts; changed = true; }
    if (!c.updatedAt) { c.updatedAt = c.createdAt || ts; changed = true; }
  });
  (mocCards || []).forEach((m) => {
    if (!m.createdAt) { m.createdAt = m.updatedAt || ts; changed = true; }
    if (!m.updatedAt) { m.updatedAt = m.createdAt || ts; changed = true; }
  });
  (notes || []).forEach((n) => {
    if (!n.createdAt) { n.createdAt = n.updatedAt || ts; changed = true; }
    if (!n.updatedAt) { n.updatedAt = n.createdAt || ts; changed = true; }
    const ne = noteEdits[n.id];
    if (ne && ne.updatedAt && ne.updatedAt > n.updatedAt) { n.updatedAt = ne.updatedAt; }
  });
  (books || []).forEach((b) => {
    if (!b.createdAt) { b.createdAt = b.finishDate || ts; changed = true; }
    if (!b.updatedAt) { b.updatedAt = b.createdAt || ts; changed = true; }
  });
  if (changed) saveAll();
}

function syncAutoSavePrefUI() {
  const cb = document.getElementById("prefAutoSaveOnClose");
  if (cb) cb.checked = !!appPrefs.autoSaveOnClose;
}

function toggleAutoSaveOnClosePref(checked) {
  appPrefs.autoSaveOnClose = !!checked;
  saveAll();
  showToast(checked ? "已开启：编辑器修改后关闭将自动保存 ✓" : "已关闭：编辑器修改后关闭将弹窗提醒保存");
}

function getTodayDateKey() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function ensureTodayHabitEntry() {
  if (!appPrefs.habitLog || typeof appPrefs.habitLog !== "object") appPrefs.habitLog = {};
  const key = getTodayDateKey();
  if (!appPrefs.habitLog[key] || typeof appPrefs.habitLog[key] !== "object") {
    appPrefs.habitLog[key] = { notes: [], zettels: 0, links: 0, celebrated: false };
  }
  const entry = appPrefs.habitLog[key];
  if (!Array.isArray(entry.notes)) entry.notes = [];
  entry.zettels = Number(entry.zettels || 0);
  entry.links = Number(entry.links || 0);
  return entry;
}

function pruneOldHabitLogs() {
  if (!appPrefs.habitLog) return;
  const keys = Object.keys(appPrefs.habitLog).sort();
  if (keys.length > 35) {
    keys.slice(0, keys.length - 35).forEach((k) => delete appPrefs.habitLog[k]);
  }
}

function recordHabitAction(kind, refId = "", count = 1) {
  const entry = ensureTodayHabitEntry();
  const wasDone = entry.notes.length >= 5 || entry.zettels >= 1;
  if (kind === "note") {
    const id = refId || `act_${Date.now()}`;
    if (!entry.notes.includes(id)) entry.notes.push(id);
  } else if (kind === "zettel") {
    entry.zettels += Math.max(1, count);
  } else if (kind === "link") {
    entry.links += Math.max(1, count);
  }
  const isNowDone = entry.notes.length >= 5 || entry.zettels >= 1;
  if (isNowDone && !wasDone && !entry.celebrated) {
    entry.celebrated = true;
    setTimeout(() => showToast("🎉 今日轻目标达成！小胜即大胜，继续保持节奏～"), 280);
  }
  pruneOldHabitLogs();
  savePrefsOnly();
  renderHabitBar();
}

function getWeeklyHabitStats() {
  const log = appPrefs.habitLog || {};
  const now = new Date();
  let zettels = 0;
  let links = 0;
  let notesDone = 0;
  for (let i = 0; i < 7; i++) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    const pad = (n) => String(n).padStart(2, "0");
    const k = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const rec = log[k];
    if (rec) {
      zettels += Number(rec.zettels || 0);
      links += Number(rec.links || 0);
      notesDone += Array.isArray(rec.notes) ? rec.notes.length : 0;
    }
  }
  return { zettels, links, notesDone };
}

function toggleReviewHabitDetail() {
  const box = document.getElementById("habitProgressBar");
  const btn = document.getElementById("reviewHabitMiniPill");
  if (!box || !btn) return;
  const opening = box.classList.contains("hidden");
  box.classList.toggle("hidden", !opening);
  btn.setAttribute("aria-expanded", opening ? "true" : "false");
  renderHabitBar();
}

function toggleReviewFilterDrawer() {
  const box = document.getElementById("reviewFilterDrawer");
  const btn = document.getElementById("reviewFilterToggleBtn");
  if (!box || !btn) return;
  const opening = box.classList.contains("hidden");
  box.classList.toggle("hidden", !opening);
  btn.classList.toggle("open", opening);
  btn.setAttribute("aria-expanded", opening ? "true" : "false");
}

function onReviewTagFilterChange() {
  renderReviewPoolKpi();
  pickFiveNotes();
}

function renderReviewPoolKpi() {
  const box = document.getElementById("reviewPoolKpiStrip");
  if (!box) return;
  const activeNotes = (notes || []).filter((n) => !isNoteMuted(n.id));
  const mutedCnt = Math.max(0, (notes || []).length - activeNotes.length);
  const untaggedCnt = activeNotes.filter((n) => !(noteEdits[n.id]?.tags?.length)).length;
  const thoughtCnt = activeNotes.filter((n) => (n.thought && n.thought.trim() !== "") || (noteEdits[n.id]?.extra && noteEdits[n.id].extra.trim() !== "")).length;
  const filterVal = document.getElementById("reviewTagFilter")?.value || "ALL";
  const thoughtOnly = !!(appPrefs && appPrefs.reviewThoughtOnly);

  const toolsBtn = document.getElementById("reviewFilterToggleBtn");
  if (toolsBtn) {
    const isCustomTag = filterVal !== "ALL" && filterVal !== "UNTAGGED";
    toolsBtn.textContent = isCustomTag ? `标签·已选 ▾` : "标签 ▾";
  }

  const items = [
    { key: "thought", label: "带个人想法", sub: "高价值", count: thoughtCnt, dot: "#7c3aed", active: thoughtOnly },
    { key: "all", label: "新鲜优先", sub: mutedCnt > 0 ? `不含 ${mutedCnt} 随记` : "全部书摘", count: activeNotes.length, dot: "#2563eb", active: filterVal === "ALL" && !thoughtOnly },
    { key: "untagged", label: "仅未打标", sub: "待分流", count: untaggedCnt, dot: "#f59e0b", active: filterVal === "UNTAGGED" && !thoughtOnly },
    { key: "collision", label: "双卡碰撞", sub: "灵感组合", count: "⚡", dot: "#0d9488", active: false }
  ];

  box.innerHTML = `
    <div class="vault-kpi-strip" role="region" aria-label="随机回顾书摘池看板" tabindex="0">
      ${items.map((it) => `
        <button type="button" class="vault-kpi-card ${it.active ? "active" : ""}" onclick="selectReviewPoolKpi('${it.key}')" aria-pressed="${it.active ? "true" : "false"}">
          <div class="vault-kpi-top">
            <span class="vault-kpi-dot" style="background: ${it.dot};"></span>
            <span class="vault-kpi-num">${it.count}</span>
          </div>
          <div class="vault-kpi-label">${it.label}</div>
          <div class="vault-kpi-sub">${it.sub}</div>
        </button>
      `).join("")}
    </div>
  `;
}

function selectReviewPoolKpi(key) {
  if (key === "collision") {
    openCollisionModal();
    return;
  }
  const sel = document.getElementById("reviewTagFilter");
  if (key === "all") {
    if (sel) sel.value = "ALL";
    appPrefs.reviewThoughtOnly = false;
  } else if (key === "untagged") {
    if (sel) sel.value = "UNTAGGED";
    appPrefs.reviewThoughtOnly = false;
  } else if (key === "thought") {
    if (sel && sel.value === "UNTAGGED") sel.value = "ALL";
    appPrefs.reviewThoughtOnly = !appPrefs.reviewThoughtOnly;
  }
  savePrefsOnly();
  syncReviewThoughtOnlyUI();
  renderReviewPoolKpi();
  pickFiveNotes();
}

function renderHabitBar() {
  const box = document.getElementById("habitProgressBar");
  const pill = document.getElementById("reviewHabitMiniPill");
  const entry = ensureTodayHabitEntry();
  const noteCnt = entry.notes.length;
  const zCnt = entry.zettels;
  const targetNotes = 5;
  const done = noteCnt >= targetNotes || zCnt >= 1;
  const pct = done ? 100 : Math.min(100, Math.round((noteCnt / targetNotes) * 100));
  const wk = getWeeklyHabitStats();
  if (pill) {
    const isOpen = box && !box.classList.contains("hidden");
    pill.classList.toggle("done", done);
    pill.textContent = `${done ? "✅ 今日达成" : `🌱 今日 ${noteCnt}/${targetNotes}`} ${isOpen ? "▴" : "▾"}`;
  }
  if (!box) return;
  box.classList.toggle("done", done);
  box.innerHTML = `
    <div class="habit-top">
      <span>${done ? "✅ 今日轻目标已达成！" : "🌱 今日轻目标：处理 5 条书摘 或 写 1 张永久卡"}</span>
      <span style="font-size:12px;color:${done ? "#15803d" : "#4338ca"};">书摘 ${noteCnt}/${targetNotes} · 永久卡 ${zCnt}/1</span>
    </div>
    <div class="habit-track"><div class="habit-fill" style="width:${pct}%;"></div></div>
    <div class="habit-sub">
      <span>📊 本周已沉淀 <b>${wk.zettels}</b> 张卡片 · 连出 <b>${wk.links}</b> 条双链</span>
      <span class="muted" style="font-size:11px;">打标签 / 🔇 随记 / 📎 挂入 / 🧬 提炼均计入</span>
    </div>
  `;
  renderReviewPoolKpi();
}

function toggleReviewThoughtOnly() {
  appPrefs.reviewThoughtOnly = !appPrefs.reviewThoughtOnly;
  savePrefsOnly();
  syncReviewThoughtOnlyUI();
  renderReviewPoolKpi();
  pickFiveNotes();
}

function syncReviewThoughtOnlyUI() {
  const btn = document.getElementById("reviewThoughtOnlyBtn");
  if (btn) btn.classList.toggle("active", !!appPrefs.reviewThoughtOnly);
}

const PENDING_CONVERT_TAGS = ["洞察/观点", "方法/实践", "知识/事实"];
function isNotePendingConvert(n) {
  if (!n || isNoteMuted(n.id)) return false;
  if (getLinkedZettelsForNote(n.id).length > 0) return false;
  const e = noteEdits[n.id] || { tags: [], extra: "" };
  const activeConvertTagSet = new Set(PENDING_CONVERT_TAGS);
  if (typeof getAllPurposeTags === "function") {
    getAllPurposeTags().forEach((t) => {
      if (t && t.name && !t.mute && t.name !== "金句/文采") activeConvertTagSet.add(t.name);
    });
  }
  const hasConvertTag = (e.tags || []).some((t) => activeConvertTagSet.has(t));
  return hasConvertTag || !!(e.extra || "").trim();
}

function countPendingConvertNotes() {
  return getOrganizedNotes().filter(isNotePendingConvert).length;
}

function renderWeeklyPipeline() {
  const box = document.getElementById("weeklyPipelineBar");
  if (!box) return;
  const hideForMode = typeof currentVaultMode !== "undefined" && (currentVaultMode === "moc" || currentVaultMode === "graph" || currentVaultMode === "lit");
  box.classList.toggle("hidden", hideForMode);
  if (hideForMode) return;
  const totalCnt = (zettelCards || []).length;
  const seedCnt = (zettelCards || []).filter((c) => !!c.isSeed).length;
  const draftCnt = (zettelDrafts || []).length;
  const pendingCnt = countPendingConvertNotes();
  const orphanCnt = (zettelCards || []).filter((c) => getZettelLinkCount(c) === 0).length;
  const unindexedCnt = (zettelCards || []).filter((c) => !isZettelInAnyMoc(c)).length;
  const conceptCnt = (zettelCards || []).filter((c) => c.cardKind === "concept").length;
  const insightCnt = Math.max(0, totalCnt - conceptCnt);
  const allZero = (seedCnt + draftCnt + pendingCnt + orphanCnt + unindexedCnt) === 0 && totalCnt > 0;

  const curFilter = (appPrefs && appPrefs.zettelFilter) || "all";
  const isZettel = typeof currentVaultMode === "undefined" || currentVaultMode === "zettel";
  const isLitPending = typeof currentVaultMode !== "undefined" && currentVaultMode === "lit" && document.getElementById("vaultTagFilter")?.value === "PENDING_CONVERT";

  const items = [
    { key: "all", label: "全部卡片", sub: `📘${conceptCnt} 概念 · 💡${insightCnt} 观点`, count: totalCnt, dot: "#2563eb", active: isZettel && (curFilter === "all" || curFilter === "insight" || curFilter === "concept") },
    { key: "seeds", label: "雏形待完善", sub: seedCnt > 0 ? "需补充" : "已清零", count: seedCnt, dot: "#f59e0b", active: isZettel && curFilter === "seed" },
    { key: "orphan", label: "孤立未连", sub: orphanCnt > 0 ? "补双链" : "已清零", count: orphanCnt, dot: "#e11d48", active: isZettel && curFilter === "orphan" },
    { key: "unindexed", label: "未归主题", sub: unindexedCnt > 0 ? "待归类" : "已清零", count: unindexedCnt, dot: "#0d9488", active: isZettel && curFilter === "unindexed" },
    { key: "pending", label: "待转化书摘", sub: pendingCnt > 0 ? "待提炼" : "已清零", count: pendingCnt, dot: "#6366f1", active: isLitPending }
  ];

  box.innerHTML = `
    <div class="vault-kpi-head">
      <span class="vault-kpi-title">本周整理看板（点卡片快速筛选）</span>
      <div class="row" style="gap: 6px; flex-shrink: 0;">
        ${allZero ? `<span class="vault-kpi-done-pill">✨ 待办已清零</span>` : ""}
        <button type="button" id="zettelDraftBoxBtn" class="vault-kpi-draft-btn ${draftCnt === 0 ? "empty" : ""}" onclick="jumpWeeklyPipeline('drafts')">📝 草稿箱 <span id="zettelDraftCountBadge">${draftCnt ? `(${draftCnt})` : ""}</span></button>
      </div>
    </div>
    <div class="vault-kpi-strip" role="region" aria-label="本周整理看板指标卡" tabindex="0">
      ${items.map((it) => `
        <button type="button" class="vault-kpi-card ${it.active ? "active" : ""}" onclick="jumpWeeklyPipeline('${it.key}')" aria-pressed="${it.active ? "true" : "false"}">
          <div class="vault-kpi-top">
            <span class="vault-kpi-dot" style="background: ${it.dot};"></span>
            <span class="vault-kpi-num">${it.count}</span>
          </div>
          <div class="vault-kpi-label">${it.label}</div>
          <div class="vault-kpi-sub">${it.sub}</div>
        </button>
      `).join("")}
    </div>
  `;
}

function jumpWeeklyPipeline(step) {
  if (step === "all") {
    switchVaultMode("zettel");
    setZettelFilter("all");
  } else if (step === "seeds") {
    switchVaultMode("zettel");
    setZettelFilter("seed");
  } else if (step === "drafts") {
    switchVaultMode("zettel");
    toggleZettelDraftBox();
  } else if (step === "pending") {
    switchVaultMode("lit");
    const sel = document.getElementById("vaultTagFilter");
    if (sel) sel.value = "PENDING_CONVERT";
    renderVault();
    renderWeeklyPipeline();
  } else if (step === "orphan") {
    switchVaultMode("zettel");
    setZettelFilter("orphan");
  } else if (step === "unindexed") {
    switchVaultMode("zettel");
    setZettelFilter("unindexed");
  } else if (step === "trunk") {
    switchVaultMode("zettel");
    setZettelFilter("trunk");
  }
}

function getSuggestedStarterParents() {
  const catCounts = new Map();
  (books || []).forEach((b) => {
    const raw = (b.category || "").trim();
    if (!raw) return;
    const top = raw.split(/[-/·\s]/)[0].trim();
    if (top && top.length >= 2) catCounts.set(top, (catCounts.get(top) || 0) + 1);
  });
  const picks = [];
  const used = new Set();
  Array.from(catCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .forEach(([cat, cnt]) => {
      used.add(cat);
      picks.push({ title: `${cat} · 核心认知`, desc: `来自你书架的高频分类（共 ${cnt} 本相关书籍）` });
    });
  if (picks.length < 3 && notes.length > 0 && typeof extractMeaningfulKeywords === "function") {
    const kwCounts = new Map();
    notes.slice(0, 200).forEach((n) => {
      extractMeaningfulKeywords(n).forEach((k) => {
        if (k && k.length >= 2 && !used.has(k)) kwCounts.set(k, (kwCounts.get(k) || 0) + 1);
      });
    });
    Array.from(kwCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3 - picks.length)
      .forEach(([kw, cnt]) => {
        used.add(kw);
        picks.push({ title: `${kw}与思考`, desc: `来自你书摘的高频主题词（出现 ${cnt} 次）` });
      });
  }
  const fallbacks = [
    { title: "思维与认知", desc: "通用起手父卡：存放底层规律、心理模型与反直觉洞见" },
    { title: "方法与行动", desc: "通用起手父卡：存放可复用的习惯、工具、沟通与工作法" },
    { title: "人物与故事", desc: "通用起手父卡：存放触动你的人物传记、历史案例与文学表达" }
  ];
  for (const fb of fallbacks) {
    if (picks.length >= 3) break;
    if (!used.has(fb.title)) {
      used.add(fb.title);
      picks.push(fb);
    }
  }
  return picks;
}

let cachedStarterSuggestions = [];
function createSelectedStarterParents() {
  const checks = document.querySelectorAll('input[name="starterParentChk"]:checked');
  if (!checks.length) {
    showToast("请先至少勾选 1 个起手父卡");
    return;
  }
  const nowTs = nowStamp();
  let created = 0;
  checks.forEach((cb) => {
    const idx = Number(cb.value);
    const item = cachedStarterSuggestions[idx];
    if (!item) return;
    const code = generateNextZettelCode("");
    zettelCards.push({
      id: `z_${Date.now()}_${Math.random().toString(36).slice(2, 6)}_${idx}`,
      code,
      parentCode: "",
      title: item.title,
      body: `【本主题核心问题】我想围绕「${item.title}」持续积累哪些关键洞见与案例？`,
      tags: [],
      links: [],
      sourceNoteIds: [],
      sourceBook: "起手主干父卡",
      createdAt: nowTs,
      updatedAt: nowTs
    });
    created++;
  });
  if (created > 0) {
    saveZettelsOnly();
    recordHabitAction("zettel", "", created);
    refreshAllCardViews();
    showToast(`已为你生成 ${created} 张起手主干父卡 🌳`);
  }
}

function appendZettelPrompt(prefix) {
  const ta = document.getElementById("zettelBodyInput");
  if (!ta) return;
  const cur = ta.value;
  ta.value = cur.trim() ? `${cur.trimEnd()}\n${prefix} ` : `${prefix} `;
  ta.focus();
  try { ta.setSelectionRange(ta.value.length, ta.value.length); } catch (_) {}
  saveZettelDraft();
}

function syncZettelCodeDisplay() {
  const val = (document.getElementById("zettelCodeInput")?.value || "").trim() || "1";
  const b1 = document.getElementById("zettelAutoCodeBadge");
  const b2 = document.getElementById("zettelCodeSummaryVal");
  const b3 = document.getElementById("zettelTopCodeBadge");
  if (b1) b1.textContent = val;
  if (b2) b2.textContent = val;
  if (b3) b3.textContent = val;
  if (typeof syncZettelArchiveSummary === "function") syncZettelArchiveSummary();
}

function refreshAllCardViews() {
  updateSummary();
  updateZettelBadge();
  updateMocBadge();
  updateVaultOverviewCount();
  renderHabitBar();
  renderWeeklyPipeline();
  renderCarousel();
  if ((document.getElementById("reviewNoteSearch")?.value || "").trim()) renderReviewNoteSearch();
  renderVault();
  if (cardEditorNoteId && !document.getElementById("cardEditorModal")?.classList.contains("hidden")) {
    renderCardEditorModalBody();
  }
  const detailEl = document.getElementById("shelfDetailView");
  const detailHeader = document.getElementById("detailBookHeader");
  if (detailEl && !detailEl.classList.contains("hidden") && detailHeader && detailHeader.dataset.title) {
    const prevY = window.scrollY || 0;
    openBookDetail(detailHeader.dataset.title, bookDetailReturnContext);
    requestAnimationFrame(() => window.scrollTo({ top: prevY, behavior: "auto" }));
  }
  if (currentVaultMode === "graph" && typeof refreshGraphPreservingPositions === "function") {
    refreshGraphPreservingPositions();
  }
  if (currentTabName === "review" && currentReviewMode === "zettel" && typeof renderRevisitZettelCard === "function") {
    renderRevisitZettelCard();
  }
  if (currentTabName === "review" && currentReviewMode === "muted" && typeof renderMutedNotesList === "function") {
    renderMutedNotesList();
  }
  if (typeof updateMutedCountBadge === "function") updateMutedCountBadge();
  if (typeof renderImportDiffModal === "function" && !document.getElementById("importDiffModal")?.classList.contains("hidden")) {
    renderImportDiffModal();
  }
}

function getRememberedSortDir(scope, field, defaultDir = "desc") {
  const dirs = appPrefs.sortDirs && appPrefs.sortDirs[scope];
  if (dirs && (dirs[field] === "asc" || dirs[field] === "desc")) return dirs[field];
  const cur = appPrefs.sorts && appPrefs.sorts[scope];
  if (cur && cur.field === field && (cur.dir === "asc" || cur.dir === "desc")) return cur.dir;
  return defaultDir || "desc";
}

function toggleSortPref(scope, field, defaultDir = "desc") {
  if (!appPrefs.sorts) appPrefs.sorts = structuredClone(DEFAULT_APP_PREFS.sorts);
  if (!appPrefs.sortDirs) appPrefs.sortDirs = {};
  if (!appPrefs.sortDirs[scope]) appPrefs.sortDirs[scope] = {};
  const cur = appPrefs.sorts[scope] || { field, dir: defaultDir };
  if (cur.field === field) {
    // 再次点击当前排序项才切换升/降序
    cur.dir = cur.dir === "asc" ? "desc" : "asc";
  } else {
    // 首次点击其他排序项，直接按该按键当前显示的方向排序
    const nextDir = getRememberedSortDir(scope, field, defaultDir);
    cur.field = field;
    cur.dir = nextDir;
  }
  appPrefs.sortDirs[scope][field] = cur.dir;
  appPrefs.sorts[scope] = cur;
  saveAll();
  if (scope === "zettel") renderZettelBox();
  else if (scope === "moc") renderMocBox();
  else if (scope === "lit") renderVault();
  else if (scope === "shelf") renderShelf();
  else if (scope === "books") renderBooks();
}

function renderSortBar(containerId, scope, options) {
  const box = document.getElementById(containerId);
  if (!box) return;
  const cur = (appPrefs.sorts && appPrefs.sorts[scope]) || { field: options[0].field, dir: options[0].defaultDir || "desc" };
  box.innerHTML = `<span class="muted" style="font-size:11px; margin-right:2px;">排序：</span>` + options.map((opt) => {
    const active = cur.field === opt.field;
    const shownDir = active ? cur.dir : getRememberedSortDir(scope, opt.field, opt.defaultDir || "desc");
    const arrow = shownDir === "asc" ? " ↑" : " ↓";
    return `<button type="button" class="sort-chip ${active ? "active" : ""}" onclick="toggleSortPref('${scope}','${opt.field}','${opt.defaultDir || "desc"}')" title="${active ? "再点一次切换升/降序" : `点击按${opt.label}${shownDir === "asc" ? "升序" : "降序"}排列`}">${opt.label}${arrow}</button>`;
  }).join("");
}

function renderSortTriggerHtml(label, dir, hasExtraFilter = false) {
  const arrow = dir === "asc" ? "↑" : "↓";
  const sortSvg = `<span class="sort-trigger-ico-wrap" aria-hidden="true"><svg class="sort-trigger-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M5 2.5v11M5 13.5L2.5 11M5 13.5L7.5 11M11 13.5v-11M11 2.5L8.5 5M11 2.5L13.5 5"/></svg></span>`;
  const dot = hasExtraFilter ? `<span class="sort-filter-dot" aria-hidden="true"></span>` : "";
  return `${sortSvg}<span class="sort-trigger-lbl">${escapeHtml(label || "排序")}</span><span class="sort-trigger-dir">${arrow}</span>${dot}`;
}

function setZettelFilter(mode) {
  appPrefs.zettelFilter = mode || "all";
  saveAll();
  renderZettelBox();
}

function isZettelInAnyMoc(z) {
  const inDirect = mocCards.some((m) => (m.cardIds || []).includes(z.id));
  if (inDirect) return true;
  // 若其父卡/祖先卡已在某主题索引中，也视为已归主题
  const codeMap = new Map(zettelCards.map((x) => [x.code, x]));
  let cur = z.parentCode || "";
  const guard = new Set();
  while (cur && !guard.has(cur)) {
    guard.add(cur);
    const anc = codeMap.get(cur);
    if (!anc) break;
    if (mocCards.some((m) => (m.cardIds || []).includes(anc.id))) return true;
    cur = anc.parentCode || "";
  }
  return false;
}
let activeTrashTab = "dropped";
const BATCH_SIZE = 10;
let editingBookOrigTitle = "";
let editingBookCustomCover = "";
let editingNoteId = "";
const NOTE_PURPOSE_TAGS = [
  { name: "洞察/观点", icon: "💡", desc: "点破人性、心理、社会规律或颠覆认知的话——最适合提炼成新永久卡的原料" },
  { name: "方法/实践", icon: "🚀", desc: "可直接照着做的技巧、原则、行为模型（如微习惯、沟通方式）——以后想找行动指南一筛就有" },
  { name: "知识/事实", icon: "📚", desc: "概念定义、历史事件、科学原理、理论框架——最适合挂入已有永久卡当论据" },
  { name: "金句/文采", icon: "✨", desc: "纯粹写得美、戳心窝或适合引用的文学表达——纯粹留着欣赏或写作引用" },
  { name: "阅读随记", icon: "🔇", mute: true, desc: "完整保留在「书架 → 本书详情页」，自动移出随机回顾、双卡碰撞与智能推荐，不算作已整理成果" }
];
const NOTE_MUTE_TAG = "阅读随记";
const DEFAULT_TAGS = NOTE_PURPOSE_TAGS.filter((t) => !t.mute).map((t) => t.name);
const PRESET_TOPIC_TAGS = [
  "心理学", "情绪疗愈", "亲密关系", "哲学思辨", "禅意与当下", "文学与人性",
  "习惯与行动", "认知与逻辑", "历史与社会", "个人成长", "人物传记", "孤独与自由"
];
const TAG_COLLAPSE_LIMIT = 8;

const APP_VERSION = "v2.4.0";
const APP_BUILD = "20270102-r36";
window.APP_VERSION = APP_VERSION;
window.APP_BUILD = APP_BUILD;

function syncVersionBadges() {
  const shortBuild = String(APP_BUILD || "").split("-").pop() || APP_BUILD;
  const label = `${APP_VERSION} · ${shortBuild}`;
  const full = `${APP_VERSION} · ${APP_BUILD}`;
  ["settingsVersionBadge", "changelogVersionBadge"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) {
      el.textContent = label;
      el.title = `当前完整版本：${full}（点击查看更新日志）`;
    }
  });
}

function getAllPurposeTags() {
  if (appPrefs && Array.isArray(appPrefs.notePurposeTags) && appPrefs.notePurposeTags.length) {
    const list = appPrefs.notePurposeTags.map((item) => ({
      name: String(item?.name || "").trim(),
      icon: String(item?.icon || "🏷️").trim(),
      desc: String(item?.desc || "").trim(),
      mute: !!item?.mute,
      hidden: !!item?.hidden
    })).filter((x) => x.name);
    if (!list.some((x) => x.name === NOTE_MUTE_TAG)) {
      list.push({ name: NOTE_MUTE_TAG, icon: "🔇", mute: true, desc: "完整保留在书架详情页，自动移出随机回顾与推荐", hidden: false });
    }
    return list;
  }
  return NOTE_PURPOSE_TAGS.map((x) => ({ ...x, hidden: false }));
}

function getVisiblePurposeTags() {
  return getAllPurposeTags().filter((t) => !t.hidden);
}

function formatBookAuthor(note) {
  if (!note) return "";
  const title = String(note.book || "").trim();
  let author = String(note.author || "").trim();
  if (!author && title && typeof books !== "undefined" && Array.isArray(books)) {
    const matched = books.find((b) => b && b.title === title && b.author);
    if (matched) author = String(matched.author).trim();
  }
  if (!title) return author;
  return author ? `《${title}》${author}` : `《${title}》`;
}

function formatNoteSource(note, opts = {}) {
  if (!note) return "";
  const bookAuthor = formatBookAuthor(note);
  const chapter = String(note.chapter || "").trim();
  if (opts.contentFirst) {
    const q = String(note.quote || "").trim();
    const maxLen = opts.maxQuoteLen || 0;
    const shown = (maxLen > 0 && q.length > maxLen) ? `${q.slice(0, maxLen)}…` : q;
    return bookAuthor ? `${shown}——${bookAuthor}` : shown;
  }
  if (chapter) {
    return bookAuthor ? `${bookAuthor} · ${chapter}` : chapter;
  }
  return bookAuthor;
}

function isNoteMuted(noteId) {
  const tags = noteEdits[noteId]?.tags || [];
  return tags.includes(NOTE_MUTE_TAG);
}

function getNoteTagIcon(t) {
  const found = getAllPurposeTags().find((x) => x.name === t);
  if (found && found.icon) return escapeHtml(found.icon) + " ";
  if (t === "金句") return "✨ ";
  if (t === "启发") return "💡 ";
  if (t === "待实践") return "🚀 ";
  return "🏷️ ";
}

function getAllAvailableTags(includeHidden = false) {
  const seen = new Set();
  const result = [];
  const hiddenSet = new Set((appPrefs && Array.isArray(appPrefs.hiddenZettelTags)) ? appPrefs.hiddenZettelTags : []);
  const deletedPresetSet = new Set((appPrefs && Array.isArray(appPrefs.deletedPresetTopicTags)) ? appPrefs.deletedPresetTopicTags : []);
  const zettelUsed = [];
  (zettelCards || []).forEach((z) => (z.tags || []).forEach((t) => zettelUsed.push(t)));
  const presets = PRESET_TOPIC_TAGS.filter((t) => !deletedPresetSet.has(t));
  [...customTags, ...zettelUsed, ...presets].forEach((t) => {
    const clean = String(t || "").trim();
    if (!clean || seen.has(clean)) return;
    if (!includeHidden && hiddenSet.has(clean)) return;
    seen.add(clean);
    result.push(clean);
  });
  return result;
}
let expandedTagSlides = {};

let currentBatch = [];
let currentSlideIdx = 0;
let touchStartX = 0;
let pendingCoverBookTitle = "";
let isPeriodExpanded = false;

function persistLargeKey(key, value) {
  // 若启动时底层数据库读取报错，拒绝静默覆盖磁盘原数据，直到用户刷新或主动导入备份
  if (_storageReadErrorGuard) {
    notifyStorageWriteFailed("处于只读保护模式，请刷新或恢复备份");
    return false;
  }
  if (idbStore.isAvailable()) {
    idbStore.set(key, value).then((ok) => {
      if (ok) {
        _markStorageGen(key, "idb");
        safeStorage.removeItem(key);
      } else {
        const lsOk = safeStorage.setItem(key, JSON.stringify(value));
        if (lsOk) _markStorageGen(key, "ls");
        else notifyStorageWriteFailed(key);
      }
    });
    return true;
  }
  const lsOk = safeStorage.setItem(key, JSON.stringify(value));
  if (lsOk) _markStorageGen(key, "ls");
  else notifyStorageWriteFailed(key);
  return lsOk;
}

function saveDraftsOnly() {
  return persistLargeKey("wr_zettel_drafts", zettelDrafts);
}

let _ensuredAutoSnapshotDate = "";
function scheduleFirstDayAutoSnapshot() {
  const today = getTodayDateKey();
  if (_ensuredAutoSnapshotDate === today) return;
  _ensuredAutoSnapshotDate = today;
  setTimeout(() => {
    if (typeof runDailyAutoSnapshotIfNeeded === "function") runDailyAutoSnapshotIfNeeded(false);
  }, 400);
}

function saveZettelsOnly() {
  const ok1 = persistLargeKey("wr_zettel_cards", zettelCards);
  const ok2 = persistLargeKey("wr_trash_zettels", trashZettels);
  if (zettelCards.length > 0) scheduleFirstDayAutoSnapshot();
  return ok1 && ok2;
}

// ==================== 隐形 AI 语义标签（领域 · 概念词）读写与自动继承工具 ====================
function parseHiddenAiTerms(raw, maxItems = 10) {
  if (typeof parseAiTagListInput === "function") return parseAiTagListInput(raw, maxItems);
  const parts = String(raw || "").split(/[,，、;；\n]+/).map((s) => s.replace(/^#+/, "").trim()).filter((s) => s.length >= 2);
  const seen = new Set();
  const out = [];
  for (const p of parts) {
    const low = p.toLowerCase();
    if (seen.has(low)) continue;
    seen.add(low);
    out.push(p.slice(0, 18));
    if (out.length >= maxItems) break;
  }
  return out;
}

function mergeHiddenAiTerms(baseArr, addArr, maxItems = 12) {
  return parseHiddenAiTerms([...(Array.isArray(baseArr) ? baseArr : []), ...(Array.isArray(addArr) ? addArr : [])].join(","), maxItems);
}

function collectHiddenMetaFromNoteIds(noteIds) {
  let domains = [];
  let keywords = [];
  (Array.isArray(noteIds) ? noteIds : []).forEach((nid) => {
    const ne = noteEdits && noteEdits[nid];
    if (!ne) return;
    if (Array.isArray(ne.aiDomains) && ne.aiDomains.length) domains = mergeHiddenAiTerms(domains, ne.aiDomains, 8);
    if (Array.isArray(ne.aiKeywords) && ne.aiKeywords.length) keywords = mergeHiddenAiTerms(keywords, ne.aiKeywords, 12);
  });
  return { domains, keywords };
}

function syncZettelAiMetaInputs(domains = [], keywords = []) {
  const dEl = document.getElementById("zettelAiDomainsInput");
  const kEl = document.getElementById("zettelAiKeywordsInput");
  const badge = document.getElementById("zettelAiMetaBadge");
  const fold = document.getElementById("zettelAiMetaFold");
  const dArr = mergeHiddenAiTerms([], domains, 8);
  const kArr = mergeHiddenAiTerms([], keywords, 12);
  if (dEl) dEl.value = dArr.join(", ");
  if (kEl) kEl.value = kArr.join(", ");
  if (badge) {
    badge.textContent = (dArr.length || kArr.length)
      ? `（${dArr.length} 领域 · ${kArr.length} 概念词）`
      : "（尚未生成，仅用于推荐）";
  }
  if (fold) fold.open = false;
}

function mergeNoteHiddenMetaIntoEditor(noteId) {
  const ne = noteEdits && noteEdits[noteId];
  if (!ne) return;
  const dEl = document.getElementById("zettelAiDomainsInput");
  const kEl = document.getElementById("zettelAiKeywordsInput");
  const curD = parseHiddenAiTerms(dEl?.value || "", 8);
  const curK = parseHiddenAiTerms(kEl?.value || "", 12);
  const nextD = mergeHiddenAiTerms(curD, ne.aiDomains || [], 8);
  const nextK = mergeHiddenAiTerms(curK, ne.aiKeywords || [], 12);
  if (dEl) dEl.value = nextD.join(", ");
  if (kEl) kEl.value = nextK.join(", ");
  const badge = document.getElementById("zettelAiMetaBadge");
  if (badge && (nextD.length || nextK.length)) {
    badge.textContent = `（${nextD.length} 领域 · ${nextK.length} 概念词）`;
  }
}

function syncHiddenMetaFromNoteToZettelCard(zCard, noteId) {
  if (!zCard || !noteId) return;
  const ne = noteEdits && noteEdits[noteId];
  if (!ne) return;
  if (Array.isArray(ne.aiDomains) && ne.aiDomains.length) {
    zCard.aiDomains = mergeHiddenAiTerms(zCard.aiDomains || [], ne.aiDomains, 8);
  }
  if (Array.isArray(ne.aiKeywords) && ne.aiKeywords.length) {
    zCard.aiKeywords = mergeHiddenAiTerms(zCard.aiKeywords || [], ne.aiKeywords, 12);
  }
}

function saveMocsOnly() {
  const ok1 = persistLargeKey("wr_moc_cards", mocCards);
  const ok2 = persistLargeKey("wr_trash_mocs", trashMocs);
  return ok1 && ok2;
}

function savePrefsOnly() {
  if (_storageReadErrorGuard) return false;
  const ok = safeStorage.setItem("wr_app_prefs", JSON.stringify(appPrefs));
  if (!ok) notifyStorageWriteFailed("偏好设置");
  return ok;
}
window.saveAppPrefs = savePrefsOnly;

function saveCustomTagsOnly() {
  if (_storageReadErrorGuard) return false;
  const ok = safeStorage.setItem("wr_custom_tags", JSON.stringify(customTags));
  if (!ok) notifyStorageWriteFailed("自定义标签");
  return ok;
}

function saveNoteEditsOnly() {
  const ok1 = persistLargeKey("wr_note_edits", noteEdits);
  const ok2 = persistLargeKey("wr_notes", notes);
  return ok1 && ok2;
}

function saveAll() {
  if (_storageReadErrorGuard) {
    notifyStorageWriteFailed("只读保护模式");
    return false;
  }
  // 全部核心内容集合（含永久卡、主题索引、草稿箱、书库、书摘与回收站）统一写入 IndexedDB 大仓库，彻底解除 5MB 上限
  let allOk = true;
  const largePairs = [
    ["wr_zettel_cards", zettelCards],
    ["wr_moc_cards", mocCards],
    ["wr_zettel_drafts", zettelDrafts],
    ["wr_trash_zettels", trashZettels],
    ["wr_trash_mocs", trashMocs],
    ["wr_books", books],
    ["wr_notes", notes],
    ["wr_note_edits", noteEdits],
    ["wr_book_edits", bookEdits],
    ["wr_trash_books", trashBooks],
    ["wr_trash_notes", trashNotes]
  ];
  largePairs.forEach(([k, v]) => {
    if (!persistLargeKey(k, v)) allOk = false;
  });
  // 极轻量配置与名单保留在 localStorage 并严格检查写入返回值，失败明确报错
  const smallPairs = [
    ["wr_app_prefs", appPrefs],
    ["wr_seen_notes", seenNoteIds],
    ["wr_deleted_books", deletedBooks],
    ["wr_deleted_notes", deletedNotes],
    ["wr_dropped_books", droppedBooks],
    ["wr_custom_tags", customTags],
    ["wr_modified_books", modifiedBooks],
    ["wr_modified_notes", modifiedNotes]
  ];
  smallPairs.forEach(([k, v]) => {
    if (!safeStorage.setItem(k, JSON.stringify(v))) allOk = false;
  });
  if (!allOk) notifyStorageWriteFailed("部分数据未能写入");
  return allOk;
}

function getBookDate(b) {
  return b.status === "读完" ? (b.finishDate || "") : (b.startDate || "");
}

function getBookDateDisplay(b) {
  if (b.status === "读完") {
    return b.finishDate ? `读完 ${b.finishDate}` : "读完 未填日期";
  }
  return b.startDate ? `开读 ${b.startDate}` : "开读 未填日期";
}

let bookDetailReturnContext = null;


function isMobileClient() {
  if (typeof isMobileDevice === "function") return isMobileDevice();
  const ua = (typeof navigator !== "undefined" && navigator.userAgent) ? navigator.userAgent : "";
  return /Android|iPhone|iPad|iPod|Mobile|HarmonyOS|MicroMessenger/i.test(ua);
}

function openExternalAppWithFallback(schemeUrl, fallbackUrl) {
  if (!isMobileClient() || !schemeUrl) {
    window.open(fallbackUrl, "_blank", "noopener");
    return;
  }
  let fellBack = false;
  const startTs = Date.now();
  const cleanup = () => {
    document.removeEventListener("visibilitychange", onVis);
    window.removeEventListener("pagehide", onHide);
    window.removeEventListener("blur", onHide);
  };
  const onHide = () => { fellBack = true; clearTimeout(timer); cleanup(); };
  const onVis = () => { if (document.hidden) onHide(); };
  document.addEventListener("visibilitychange", onVis);
  window.addEventListener("pagehide", onHide);
  window.addEventListener("blur", onHide);

  const timer = setTimeout(() => {
    cleanup();
    if (!fellBack && !document.hidden && Date.now() - startTs < 3200) {
      window.open(fallbackUrl, "_blank", "noopener");
    }
  }, 1800);

  try {
    window.location.href = schemeUrl;
  } catch (_) {
    clearTimeout(timer);
    cleanup();
    window.open(fallbackUrl, "_blank", "noopener");
  }
}

function _cleanBookSearchTitle(title) {
  const t = String(title || "").trim();
  const stripped = t.replace(/[（(][^）)]*[）)]/g, "").replace(/[【\[][^】\]]*[】\]]/g, "").trim();
  return stripped || t;
}

function _safeDecodeTitle(encodedTitle) {
  const raw = String(encodedTitle || "");
  try {
    return decodeURIComponent(raw);
  } catch (_) {
    return raw;
  }
}

function openBookInWeRead(encodedTitle) {
  const title = _safeDecodeTitle(encodedTitle);
  const b = books.find((x) => x && x.title === title);
  const cleanTitle = _cleanBookSearchTitle(title);
  const rawUrl = String((b && b.wereadUrl) || "").trim();
  const webFallback = /^https?:\/\//i.test(rawUrl)
    ? rawUrl
    : `https://weread.qq.com/web/search/books?keyword=${encodeURIComponent(cleanTitle)}`;
  if (!isMobileClient()) {
    window.open(webFallback, "_blank", "noopener");
    return;
  }
  // 1. 若接口直接返回了官方 weread:// 跳转链接，优先使用
  if (/^weread:\/\//i.test(rawUrl)) {
    openExternalAppWithFallback(rawUrl, webFallback);
    return;
  }
  // 2. 有 bookId 时使用官方阅读器 Scheme（bId 参数），直接打开该书阅读页
  if (b && b.bookId) {
    const scheme = `weread://reading?bId=${encodeURIComponent(String(b.bookId))}`;
    openExternalAppWithFallback(scheme, webFallback);
    return;
  }
  // 3. 无 bookId 时使用官方书城搜索 Scheme（参数名为 key，而非 keyword）
  const scheme = `weread://search?key=${encodeURIComponent(cleanTitle)}`;
  openExternalAppWithFallback(scheme, webFallback);
}

const DOUBAN_NO_RATING = "无评分";

function _normalizeBookIsbn(raw) {
  const cleaned = String(raw || "").toUpperCase().replace(/[^0-9X]/g, "");
  if (/^\d{13}$/.test(cleaned)) return cleaned;
  if (/^\d{9}[\dX]$/.test(cleaned)) return cleaned;
  return "";
}

function isDoubanNoRating(val) {
  const s = String(val ?? "").trim().toUpperCase();
  return s === "无评分" || s === "暂无评分" || s === "无" || s === "NONE";
}

function hasValidDoubanScore(val) {
  if (val === "" || val === undefined || val === null || isDoubanNoRating(val)) return false;
  const num = parseFloat(String(val).trim());
  return !isNaN(num) && num > 0 && num <= 10;
}

function isMissingDouban(val) {
  return !isDoubanNoRating(val) && !hasValidDoubanScore(val);
}

function openBookInDouban(encodedTitle, options = {}) {
  const title = decodeURIComponent(encodedTitle || "");
  const b = books.find((x) => x && x.title === title);
  const cleanTitle = _cleanBookSearchTitle(title);
  const cleanIsbn = _normalizeBookIsbn(b && b.isbn);
  // 全平台（电脑网页 / 手机豆瓣 App / 手机网页）严格优先使用 ISBN；仅无 ISBN 或已确认 ISBN 查无时才回退书名
  const searchKey = (!options.preferTitle && cleanIsbn) ? cleanIsbn : cleanTitle;
  if (!isMobileClient()) {
    const pcUrl = `https://search.douban.com/book/subject_search?search_text=${encodeURIComponent(searchKey)}`;
    window.open(pcUrl, "_blank", "noopener");
    return;
  }
  const scheme = `douban://douban.com/search?q=${encodeURIComponent(searchKey)}&type=book`;
  const mobileWeb = `https://m.douban.com/search/?query=${encodeURIComponent(searchKey)}&type=book`;
  openExternalAppWithFallback(scheme, mobileWeb);
}

const PENDING_DOUBAN_KEY = "weread_pending_douban_score_v1";
let pendingDoubanLookup = null;
let _doubanLookupInFlight = false;

function _savePendingDouban(obj) {
  pendingDoubanLookup = obj;
  try {
    if (obj) sessionStorage.setItem(PENDING_DOUBAN_KEY, JSON.stringify(obj));
    else sessionStorage.removeItem(PENDING_DOUBAN_KEY);
  } catch {}
}

function _loadPendingDouban() {
  if (pendingDoubanLookup) return pendingDoubanLookup;
  try {
    const raw = sessionStorage.getItem(PENDING_DOUBAN_KEY);
    if (raw) {
      pendingDoubanLookup = JSON.parse(raw);
      return pendingDoubanLookup;
    }
  } catch {}
  return null;
}

function _consumePendingDoubanReturn(forceAllowShort = false) {
  const p = _loadPendingDouban();
  if (!p || !p.title) return;
  const elapsed = Date.now() - (p.ts || 0);
  if (elapsed > 10 * 60 * 1000) {
    _savePendingDouban(null);
    return;
  }
  if (!p.left && !forceAllowShort && elapsed < 1200) return;
  const targetTitle = p.title;
  _savePendingDouban(null);
  setTimeout(() => {
    if (typeof openQuickScoreDialog === "function") {
      openQuickScoreDialog(encodeURIComponent(targetTitle), "douban");
      showToast("已返回，可直接输入豆瓣评分或标记无评分");
    } else if (typeof openBookEditModal === "function") {
      openBookEditModal(encodeURIComponent(targetTitle), "douban");
      showToast("已返回，可直接输入豆瓣评分");
    }
  }, 120);
}

async function fetchDoubanRatingFromServer(book) {
  if (!book) return { ok: false, status: "bad_request", isbnNotFound: false };
  const cleanIsbn = _normalizeBookIsbn(book.isbn);
  const qs = new URLSearchParams();
  if (cleanIsbn) qs.set("isbn", cleanIsbn);
  if (book.title) qs.set("title", book.title);
  if (book.author) qs.set("author", book.author);

  const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), 8000) : null;
  try {
    const res = await fetch(`./api/douban-rating?${qs.toString()}`, {
      cache: "no-store",
      signal: ctrl ? ctrl.signal : undefined
    });
    if (timer) clearTimeout(timer);
    if (!res.ok) return { ok: false, status: "error", isbnNotFound: false };
    const data = await res.json();
    return (data && typeof data === "object") ? data : { ok: false, status: "error", isbnNotFound: false };
  } catch (_) {
    if (timer) clearTimeout(timer);
    return { ok: false, status: "error", isbnNotFound: false };
  }
}

let _doubanPopupTimer = null;
let _doubanPopupCtx = null;
let _batchDoubanRunning = false;
let _batchDoubanStopRequested = false;

function _formatDoubanMetaSummary(book, res) {
  const parts = [];
  const t = String(res?.matchedTitle || book?.title || "").trim();
  if (t) parts.push(`《${t}》`);
  const a = String(res?.matchedAuthor || book?.author || "").trim();
  if (a) parts.push(a);
  const pub = String(res?.matchedPublisher || book?.publisher || "").trim();
  parts.push(pub || "出版社未标注");
  if (res?.status === "matched") {
    const cnt = Number(res?.ratingCount || 0);
    parts.push(cnt > 0 ? `${cnt.toLocaleString("zh-CN")} 人评分` : "已获取评分");
  } else if (res?.status === "no_rating") {
    parts.push("豆瓣评价人数不足 / 暂无评分");
  }
  return parts.join(" · ");
}

function _applyDoubanLookupToBook(book, res) {
  if (!book || !res || !res.ok) return res?.status || "error";
  const isMatched = res.status === "matched" && hasValidDoubanScore(res.rating);
  const isNoRating = res.status === "no_rating";
  if (!isMatched && !isNoRating) return res.status || "error";

  if (!bookEdits[book.title]) bookEdits[book.title] = { words: "", douban: "", myScore: "" };
  bookEdits[book.title].douban = isMatched ? parseFloat(res.rating).toFixed(1) : DOUBAN_NO_RATING;
  bookEdits[book.title].doubanMatchType = isMatched ? (res.matchedBy === "isbn" ? "isbn" : "title") : "isbn";

  // 若本地书籍尚无出版社，顺手补全豆瓣返回的出版社
  const pub = String(res.matchedPublisher || "").trim();
  if (pub && !String(book.publisher || "").trim()) {
    book.publisher = pub;
  }

  book.updatedAt = nowStamp();
  [book.title, book.origTitle].forEach((k) => {
    if (k && !modifiedBooks.includes(k)) modifiedBooks.push(k);
  });
  saveAll();
  return isMatched ? "matched" : "no_rating";
}

function _refreshViewsAfterDoubanFill(bookTitle) {
  renderShelf();
  const detailView = document.getElementById("shelfDetailView");
  const headerEl = document.getElementById("detailBookHeader");
  if (detailView && !detailView.classList.contains("hidden") && headerEl?.dataset.title === bookTitle) {
    openBookDetail(bookTitle, bookDetailReturnContext);
  }
  const aiBox = document.getElementById("aiHelperBox");
  if (aiBox && !aiBox.classList.contains("hidden")) {
    renderAiMissingList();
  }
}

function closeDoubanResultPopup() {
  if (_doubanPopupTimer) {
    clearTimeout(_doubanPopupTimer);
    _doubanPopupTimer = null;
  }
  document.getElementById("doubanResultPopup")?.classList.add("hidden");
}

function showDoubanResultPopup({ title, badge = "", meta = "", variant = "match", bookTitle = "", autoResult = null, durationMs = 6800 } = {}) {
  const box = document.getElementById("doubanResultPopup");
  if (!box) return;
  if (_doubanPopupTimer) {
    clearTimeout(_doubanPopupTimer);
    _doubanPopupTimer = null;
  }
  _doubanPopupCtx = bookTitle ? { bookTitle, autoResult } : null;

  box.classList.toggle("variant-warn", variant === "warn");
  const titleEl = document.getElementById("doubanResultTitle");
  if (titleEl) titleEl.textContent = title || "";
  const badgeEl = document.getElementById("doubanResultBadge");
  if (badgeEl) {
    badgeEl.textContent = badge || "";
    badgeEl.classList.toggle("hidden", !badge);
  }
  const metaEl = document.getElementById("doubanResultMeta");
  if (metaEl) metaEl.textContent = meta || "";

  const editBtn = document.getElementById("doubanResultEditBtn");
  if (editBtn) editBtn.classList.toggle("hidden", !bookTitle);
  const openBtn = document.getElementById("doubanResultOpenBtn");
  if (openBtn) openBtn.classList.toggle("hidden", !bookTitle);

  box.classList.remove("hidden");
  if (durationMs > 0) {
    _doubanPopupTimer = setTimeout(() => {
      closeDoubanResultPopup();
    }, durationMs);
  }
}

function openDoubanResultEdit() {
  const ctx = _doubanPopupCtx;
  closeDoubanResultPopup();
  if (!ctx || !ctx.bookTitle) return;
  openQuickScoreDialog(encodeURIComponent(ctx.bookTitle), "douban", { autoResult: ctx.autoResult || null });
}

function openDoubanResultExternal() {
  const ctx = _doubanPopupCtx;
  closeDoubanResultPopup();
  if (!ctx || !ctx.bookTitle) return;
  _savePendingDouban({ title: ctx.bookTitle, ts: Date.now(), left: false });
  openBookInDouban(encodeURIComponent(ctx.bookTitle), { preferTitle: Boolean(ctx.autoResult?.isbnNotFound) });
}

function openDoubanAndAutoEdit(encodedTitle) {
  const title = decodeURIComponent(encodedTitle || "");
  if (!title) return;
  const b = books.find((x) => x && x.title === title);
  if (!b) return;
  // 单本「📱 查豆瓣评分」直接按 ISBN 优先跳转豆瓣，切回本页后自动弹出豆瓣快捷打分窗
  _savePendingDouban({ title, ts: Date.now(), left: false });
  openBookInDouban(encodeURIComponent(title));
}

function stopBatchDoubanLookup() {
  if (!_batchDoubanRunning) return;
  _batchDoubanStopRequested = true;
  const stopBtn = document.getElementById("batchDoubanStopBtn");
  if (stopBtn) {
    stopBtn.disabled = true;
    stopBtn.textContent = "停止中...";
  }
}

async function startBatchDoubanLookup() {
  if (_batchDoubanRunning) {
    stopBatchDoubanLookup();
    return;
  }
  const targets = getActiveBooks().filter((b) => isMissingDouban(bookEdits[b.title]?.douban));
  if (!targets.length) {
    showToast("✅ 所有书籍都已有豆瓣评分或已标为暂无评分");
    return;
  }

  _batchDoubanRunning = true;
  _batchDoubanStopRequested = false;

  const bar = document.getElementById("batchDoubanBar");
  const titleEl = document.getElementById("batchDoubanTitle");
  const fillEl = document.getElementById("batchDoubanFill");
  const statsEl = document.getElementById("batchDoubanStats");
  const lastEl = document.getElementById("batchDoubanLast");
  const stopBtn = document.getElementById("batchDoubanStopBtn");
  const triggerBtn = document.getElementById("batchDoubanBtn");

  if (bar) bar.classList.remove("hidden");
  if (lastEl) { lastEl.textContent = ""; lastEl.classList.add("hidden"); }
  if (stopBtn) { stopBtn.disabled = false; stopBtn.textContent = "停止"; }
  if (triggerBtn) { triggerBtn.disabled = true; triggerBtn.textContent = "⏳ 查询中..."; }

  let doneCount = 0;
  let matchedCount = 0;
  let isbnExactCount = 0;
  let nonExactCount = 0;
  let noRatingCount = 0;
  let skippedCount = 0;
  let consecutiveBlocked = 0;
  let stoppedByBlock = false;
  const total = targets.length;

  const updateProgress = (currentBookTitle = "") => {
    const pct = total > 0 ? Math.round((doneCount / total) * 100) : 0;
    if (fillEl) fillEl.style.width = `${pct}%`;
    if (titleEl) {
      titleEl.textContent = currentBookTitle
        ? `🔍 批量查豆瓣 (${Math.min(doneCount + 1, total)}/${total})：《${currentBookTitle}》`
        : `🔍 批量查豆瓣 (${doneCount}/${total})`;
    }
    if (statsEl) {
      statsEl.textContent = `✅ 已填 ${matchedCount}（ISBN精准 ${isbnExactCount} · 书名匹配 ${nonExactCount}）· 🚫 暂无评分 ${noRatingCount} · ⏭️ 未匹配 ${skippedCount}`;
    }
  };

  try {
    for (let i = 0; i < total; i++) {
      if (_batchDoubanStopRequested) break;
      const b = targets[i];
      updateProgress(b.title);

      const res = await fetchDoubanRatingFromServer(b);
      doneCount++;

      const outcome = _applyDoubanLookupToBook(b, res);
      if (outcome === "matched") {
        matchedCount++;
        const isIsbnExact = res.matchedBy === "isbn";
        if (isIsbnExact) isbnExactCount++;
        else nonExactCount++;
        consecutiveBlocked = 0;
        if (lastEl) {
          const matchBadge = isIsbnExact ? "[ISBN精准匹配]" : "[非精准·书名匹配（紫色标识）]";
          lastEl.textContent = `最新填入：${parseFloat(res.rating).toFixed(1)} 分 ${matchBadge} · ${_formatDoubanMetaSummary(b, res)}`;
          lastEl.classList.remove("hidden");
        }
        renderShelf();
      } else if (outcome === "no_rating") {
        noRatingCount++;
        consecutiveBlocked = 0;
        if (lastEl) {
          const matchBadge = res.matchedBy === "isbn" ? "[ISBN精准]" : "[书名匹配]";
          lastEl.textContent = `最新标记：暂无评分 ${matchBadge} · ${_formatDoubanMetaSummary(b, res)}`;
          lastEl.classList.remove("hidden");
        }
        renderShelf();
      } else {
        skippedCount++;
        if (res && res.status === "blocked") {
          consecutiveBlocked++;
          if (consecutiveBlocked >= 3) {
            stoppedByBlock = true;
            break;
          }
        } else {
          consecutiveBlocked = 0;
        }
      }

      updateProgress("");
      if (!_batchDoubanStopRequested && i < total - 1) {
        await new Promise((r) => setTimeout(r, 480));
      }
    }
  } finally {
    _batchDoubanRunning = false;
    if (bar) bar.classList.add("hidden");
    if (triggerBtn) { triggerBtn.disabled = false; triggerBtn.textContent = "🔍 批量查豆瓣"; }
    if (stopBtn) { stopBtn.disabled = false; stopBtn.textContent = "停止"; }
    renderShelf();
    const aiBox = document.getElementById("aiHelperBox");
    if (aiBox && !aiBox.classList.contains("hidden")) renderAiMissingList();

    const summaryTitle = stoppedByBlock
      ? "⏸️ 豆瓣触发限流，已暂停批量查分"
      : _batchDoubanStopRequested
        ? "⏹️ 已停止批量查豆瓣"
        : "✅ 批量查豆瓣完成";
    const summaryMeta = `共处理 ${doneCount}/${total} 本：填入 ${matchedCount} 本（ISBN精准 ${isbnExactCount} · 非精准紫色标 ${nonExactCount}）· 暂无评分 ${noRatingCount} 本 · 未匹配 ${skippedCount} 本${stoppedByBlock ? "（可稍后再点继续）" : ""}`;
    showDoubanResultPopup({
      title: summaryTitle,
      badge: `${doneCount}/${total} 本`,
      meta: summaryMeta,
      variant: stoppedByBlock ? "warn" : "match",
      durationMs: 8500
    });
  }
}

document.addEventListener("visibilitychange", () => {
  const p = _loadPendingDouban();
  if (!p) return;
  if (document.visibilityState === "hidden") {
    p.left = true;
    _savePendingDouban(p);
  } else if (document.visibilityState === "visible") {
    _consumePendingDoubanReturn(false);
  }
});
window.addEventListener("blur", () => {
  const p = _loadPendingDouban();
  if (p) {
    p.left = true;
    _savePendingDouban(p);
  }
});
window.addEventListener("focus", () => {
  _consumePendingDoubanReturn(false);
});
window.addEventListener("pageshow", () => {
  _consumePendingDoubanReturn(true);
});

function openBookFromAnywhere(encodedTitle) {
  const title = decodeURIComponent(encodedTitle);
  const prevTab = currentTabName;
  const prevCtx = prevTab !== "shelf"
    ? { tab: prevTab, scrollY: window.scrollY || 0, slideIdx: currentSlideIdx, vaultMode: typeof currentVaultMode !== "undefined" ? currentVaultMode : "zettel" }
    : null;
  switchTab("shelf");
  openBookDetail(title, prevCtx);
  requestAnimationFrame(() => { window.scrollTo({ top: 0, behavior: "auto" }); updateBackToTopVisibility(); });
}

function isDropped(book) {
  return droppedBooks.includes(book.title);
}

function getActiveBooks() {
  return books.filter((b) => !isDropped(b));
}

function toggleDropBook(encodedTitle) {
  const title = decodeURIComponent(encodedTitle);
  const idx = droppedBooks.indexOf(title);
  if (idx === -1) {
    droppedBooks.push(title);
  } else {
    droppedBooks.splice(idx, 1);
  }
  const b = books.find((x) => x.title === title);
  if (b) b.updatedAt = nowStamp();
  saveAll();
  updateSummary();
  renderShelf();
  renderBooks();
  const detailHeader = document.getElementById("detailBookHeader");
  if (!document.getElementById("shelfDetailView").classList.contains("hidden") && detailHeader.dataset.title === title) {
    openBookDetail(title);
  }
}


function parseDurationMins(durStr) {
  if (!durStr) return 0;
  let mins = 0;
  const h = durStr.match(/(\d+)\s*小?时/);
  const m = durStr.match(/(\d+)\s*分/);
  if (h) mins += Number(h[1]) * 60;
  if (m) mins += Number(m[1]);
  return mins;
}

function parseWordCountWan(rawStr, keyHint = "") {
  if (!rawStr) return "";
  const s = String(rawStr).replace(/,/g, "").replace(/\s+/g, "").trim();
  const mWan = s.match(/(\d+(?:\.\d+)?)\s*万/);
  if (mWan) return Number(parseFloat(mWan[1]).toFixed(1));
  const mNum = s.match(/(\d+(?:\.\d+)?)/);
  if (!mNum) return "";
  const n = parseFloat(mNum[1]);
  if (isNaN(n) || n <= 0) return "";
  if (keyHint.includes("万") || (n < 1000 && !s.includes("字"))) {
    return Number(n.toFixed(1));
  }
  if (n >= 1000 || s.includes("字")) {
    return Number((n / 10000).toFixed(1));
  }
  return Number(n.toFixed(1));
}

function calcBookProgress(book) {
  const edit = bookEdits[book.title] || {};
  const mins = book.durationMins ?? parseDurationMins(book.duration);
  const totalWords = parseFloat(edit.words);

  if (book.status === "读完") {
    return {
      progress: 100,
      readWordsWan: !isNaN(totalWords) && totalWords > 0 ? totalWords : mins * WORDS_PER_MIN_WAN
    };
  }

  const speedReadWords = mins * WORDS_PER_MIN_WAN;
  if (edit.progress !== undefined && edit.progress !== "") {
    const p = Math.min(100, Math.max(0, Number(edit.progress)));
    const rw = !isNaN(totalWords) && totalWords > 0 ? totalWords * (p / 100) : speedReadWords;
    return { progress: p, readWordsWan: rw };
  }

  if (!isNaN(totalWords) && totalWords > 0) {
    const p = Math.min(99, Math.round((speedReadWords / totalWords) * 100));
    return { progress: p, readWordsWan: Math.min(totalWords, speedReadWords) };
  }
  return { progress: "", readWordsWan: speedReadWords };
}

function applyPrefilledCatalog() {
  books.forEach((b) => {
    const cur = bookEdits[b.title] || { words: "", douban: "", myScore: "" };
    const preset = PREFILLED_CATALOG[b.title];
    if (preset) {
      if ((cur.words === "" || cur.words === undefined) && preset.words !== "") {
        cur.words = preset.words;
      }
      if ((cur.douban === "" || cur.douban === undefined) && preset.douban !== "") {
        cur.douban = preset.douban;
      }
    }
    bookEdits[b.title] = cur;
  });
}

function getBookNoteCounts(title) {
  let highlights = 0;
  let thoughts = 0;
  notes.forEach((n) => {
    if (n.book !== title) return;
    highlights++;
    if ((n.thought || "").trim() !== "") thoughts++;
  });
  return { highlights, thoughts };
}

// 面板内左右滑动切换：书架与年度切换顶部胶囊，随机回顾/卡片笔记盒切换当前面板顶部板块（不再跨底栏切换主面板）
(function initPanelSwipe() {
  const REVIEW_MODES = ["digest", "zettel", "muted"];
  const VAULT_MODES = ["zettel", "moc", "graph", "lit"];
  const EXCLUDED_SELECTOR = [
    "#noteCarousel",
    ".graph-canvas-wrap",
    "#shelfKpiStrip",
    ".vault-kpi-strip",
    ".annual-year-strip",
    ".lit-chip-strip",
    ".vault-mode-tabs",
    ".review-mode-pills",
    ".shelf-mode-pills",
    ".sort-bar",
    ".graph-legend-strip",
    "[role='region']",
    "[role='tablist']",
    "input",
    "textarea",
    "select",
    ".modal-backdrop",
    "dialog[open]",
    ".manual-overlay",
    "#devStudioRoot",
    "#devStudioPinLayer",
    ".score-grad-track",
    ".year-bar-track"
  ].join(", ");

  function isInsideHorizontalScroller(node) {
    let el = node && node.nodeType === 1 ? node : node?.parentElement;
    while (el && el !== document.body && el !== document.documentElement) {
      if (el.scrollWidth > el.clientWidth + 2) {
        const ox = window.getComputedStyle(el).overflowX;
        if (ox === "auto" || ox === "scroll" || ox === "overlay") return true;
      }
      el = el.parentElement;
    }
    return false;
  }

  let sx = 0, sy = 0, blocked = false;
  document.addEventListener("touchstart", (e) => {
    if (!e.touches || e.touches.length !== 1) { blocked = true; return; }
    const t = e.touches[0];
    sx = t.clientX;
    sy = t.clientY;
    const target = e.target;
    const hasOpenModal = !!getTopOpenModalId() || !!document.querySelector("dialog[open]");
    const detailEl = document.getElementById("shelfDetailView");
    const inDetail = detailEl && !detailEl.classList.contains("hidden");
    const inGraphFs = typeof graphFullscreen !== "undefined" && graphFullscreen;
    const inPageFs = !!(document.fullscreenElement || document.webkitFullscreenElement);
    const inExcluded = Boolean(target && target.closest && target.closest(EXCLUDED_SELECTOR));
    const inHorizScroll = isInsideHorizontalScroller(target);
    // 避开屏幕左右两侧 36px 系统边缘返回手势区
    const edgeZone = 36;
    const nearEdge = sx < edgeZone || sx > (window.innerWidth - edgeZone);
    blocked = hasOpenModal || inDetail || inGraphFs || inPageFs || inExcluded || inHorizScroll || nearEdge;
  }, { passive: true });
  document.addEventListener("touchend", (e) => {
    if (blocked || !e.changedTouches || !e.changedTouches.length) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - sx;
    const dy = t.clientY - sy;
    if (Math.abs(dx) < 64 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    const dir = dx < 0 ? 1 : -1;

    if (currentTabName === "shelf") {
      if (typeof stepShelfCapsuleBy === "function") stepShelfCapsuleBy(dir);
      return;
    }
    if (currentTabName === "review") {
      const cur = typeof currentReviewMode !== "undefined" ? currentReviewMode : "digest";
      const idx = REVIEW_MODES.indexOf(cur);
      const nextIdx = Math.max(0, Math.min(REVIEW_MODES.length - 1, (idx === -1 ? 0 : idx) + dir));
      if (nextIdx !== idx && typeof switchReviewMode === "function") {
        switchReviewMode(REVIEW_MODES[nextIdx]);
      }
      return;
    }
    if (currentTabName === "vault") {
      const cur = typeof currentVaultMode !== "undefined" ? currentVaultMode : "zettel";
      const idx = VAULT_MODES.indexOf(cur);
      const nextIdx = Math.max(0, Math.min(VAULT_MODES.length - 1, (idx === -1 ? 0 : idx) + dir));
      if (nextIdx !== idx && typeof switchVaultMode === "function") {
        switchVaultMode(VAULT_MODES[nextIdx]);
      }
    }
  }, { passive: true });
})();

let currentTabName = "review";
let isHandlingPopState = false;

function pushNavState(stateObj) {
  if (isHandlingPopState) return;
  try {
    history.pushState({ appNav: true, ...stateObj }, "");
  } catch {}
}

function getTopOpenModalId() {
  const order = ["annualReportAiModal", "annualReportOverlay", "helpPopoverModal", "usageStatsModal", "spawnSeedModal", "zettelRecModal", "tagManagerModal", "changelogModal", "manualOverlay", "helpGuideModal", "confirmModal", "feedbackModal", "backupRestoreModal", "trashModal", "settingsModal", "attachZettelModal", "quickCaptureModal", "collisionModal", "mocModal", "zettelModal", "cardEditorModal", "graphPreviewModal", "noteEditModal", "bookEditModal", "importDiffModal"];
  return order.find((id) => {
    const el = document.getElementById(id);
    return el && !el.classList.contains("hidden");
  }) || "";
}

function closeTopModalStep(fromPopState = false) {
  const topModal = getTopOpenModalId();
  if (!topModal) return false;
  if (topModal === "annualReportAiModal" && typeof closeAnnualReportAiModal === "function") { closeAnnualReportAiModal(); return true; }
  if (topModal === "annualReportOverlay" && typeof closeAnnualReportModal === "function") { closeAnnualReportModal(); return true; }
  if (topModal === "helpPopoverModal" && typeof closeHelpPopover === "function") { closeHelpPopover(); return true; }
  if (topModal === "usageStatsModal" && typeof closeUsageStatsModal === "function") { closeUsageStatsModal(); return true; }
  if (topModal === "spawnSeedModal" && typeof closeSpawnSeedModal === "function") { closeSpawnSeedModal(); return true; }
  if (topModal === "zettelRecModal" && typeof closeZettelRecModal === "function") { closeZettelRecModal(); return true; }
  if (topModal === "tagManagerModal" && typeof closeTagManagerModal === "function") { closeTagManagerModal(); return true; }
  if (topModal === "changelogModal" && typeof closeChangelogModal === "function") { closeChangelogModal(); return true; }
  if (topModal === "manualOverlay" && typeof closeHelpGuide === "function") { closeHelpGuide(); return true; }
  if (topModal === "helpGuideModal" && typeof closeHelpGuide === "function") { closeHelpGuide(); return true; }
  if (topModal === "confirmModal" && typeof closeConfirmModal === "function") { closeConfirmModal(); return true; }
  if (topModal === "feedbackModal" && typeof closeFeedbackModal === "function") { closeFeedbackModal(); return true; }
  if (topModal === "backupRestoreModal" && typeof closeBackupRestoreModal === "function") { closeBackupRestoreModal(); return true; }
  if (topModal === "settingsModal") {
    const modal = document.getElementById("settingsModal");
    const isMobile = typeof window !== "undefined" && window.innerWidth < 720;
    if (isMobile && modal && modal.dataset.mobileView === "detail" && typeof settingsMobileBack === "function") {
      settingsMobileBack(fromPopState);
      return true;
    }
    if (typeof closeSettingsModal === "function") closeSettingsModal(fromPopState);
    return true;
  }
  if (topModal === "attachZettelModal" && typeof closeAttachZettelModal === "function") { closeAttachZettelModal(); return true; }
  if (topModal === "quickCaptureModal" && typeof closeQuickCaptureModal === "function") { closeQuickCaptureModal(); return true; }
  if (topModal === "collisionModal" && typeof closeCollisionModal === "function") { closeCollisionModal(); return true; }
  if (topModal === "mocModal" && typeof closeMocModal === "function") { closeMocModal(); return true; }
  if (topModal === "zettelModal" && typeof closeZettelModal === "function") { closeZettelModal(); return true; }
  if (topModal === "cardEditorModal" && typeof closeCardEditorModal === "function") { closeCardEditorModal(); return true; }
  if (topModal === "graphPreviewModal" && typeof previewGoBack === "function") {
    if (typeof cardPreviewStack !== "undefined" && cardPreviewStack.length > 1) {
      previewGoBack();
      if (fromPopState) {
        try { history.pushState({ appNav: true, tab: currentTabName, view: "modal-graph-preview" }, ""); } catch {}
      }
      return true;
    }
    closeGraphPreviewModal();
    return true;
  }
  if (topModal === "noteEditModal" && typeof closeNoteEditModal === "function") { closeNoteEditModal(); return true; }
  if (topModal === "bookEditModal" && typeof closeBookEditModal === "function") { closeBookEditModal(); return true; }
  if (topModal === "importDiffModal" && typeof closeImportDiffModal === "function") { closeImportDiffModal(); return true; }
  if (topModal === "trashModal" && typeof closeTrashModal === "function") { closeTrashModal(); return true; }
  return false;
}

window.addEventListener("popstate", (e) => {
  if (typeof _ignoreNextSettingsPop !== "undefined" && _ignoreNextSettingsPop) {
    _ignoreNextSettingsPop = false;
    return;
  }
  if (getTopOpenModalId()) {
    isHandlingPopState = true;
    closeTopModalStep(true);
    isHandlingPopState = false;
    return;
  }

  if (typeof graphFullscreen !== "undefined" && graphFullscreen) {
    isHandlingPopState = true;
    toggleGraphFullscreen(false);
    isHandlingPopState = false;
    return;
  }

  const detailEl = document.getElementById("shelfDetailView");
  if (detailEl && !detailEl.classList.contains("hidden")) {
    isHandlingPopState = true;
    closeBookDetail();
    renderShelf();
    isHandlingPopState = false;
    return;
  }

  const targetTab = (e.state && e.state.tab) ? e.state.tab : (currentTabName !== "review" ? "review" : null);
  if (targetTab && targetTab !== currentTabName) {
    isHandlingPopState = true;
    switchTab(targetTab, true);
    isHandlingPopState = false;
  }
});

try {
  history.replaceState({ appNav: true, tab: "review", view: "home" }, "");
} catch {}

const tabScrollPos = { review: 0, shelf: 0, books: 0, vault: 0 };

function scrollToTopSmooth() {
  window.scrollTo({ top: 0, behavior: "smooth" });
}

let _backToTopHideTimer = null;
function updateBackToTopVisibility() {
  const btn = document.getElementById("backToTopBtn");
  if (!btn) return;
  const scrolled = (window.scrollY || 0) >= 160;
  clearTimeout(_backToTopHideTimer);
  if (!scrolled) {
    btn.classList.add("hidden");
    btn.classList.remove("is-faded");
    return;
  }
  btn.classList.remove("hidden", "is-faded");
  // 滑动时显现，静止 2.2 秒后自动隐藏不遮挡界面
  _backToTopHideTimer = setTimeout(() => {
    if (!btn.matches(":hover")) btn.classList.add("is-faded");
  }, 2200);
}
window.addEventListener("scroll", updateBackToTopVisibility, { passive: true });

function syncFullscreenBtnIcon() {
  const btn = document.getElementById("fullscreenToggleBtn");
  if (!btn) return;
  const isFs = !!(document.fullscreenElement || document.webkitFullscreenElement);
  btn.textContent = isFs ? "⤓" : "⛶";
  btn.title = isFs ? "退出全屏" : "全屏模式";
  btn.style.background = isFs ? "#e0e7ff" : "";
  btn.style.color = isFs ? "#4338ca" : "";
  btn.style.borderColor = isFs ? "#a5b4fc" : "";
}
document.addEventListener("fullscreenchange", syncFullscreenBtnIcon);
document.addEventListener("webkitfullscreenchange", syncFullscreenBtnIcon);

let currentSettingsTab = "sync";
const SETTINGS_SECTIONS = [
  { k: "sync", btn: "settingsNavSyncBtn", pane: "settingsPaneSync", title: "微信读书导入与同步" },
  { k: "backup", btn: "settingsNavBackupBtn", pane: "settingsPaneBackup", title: "数据备份与恢复" },
  { k: "reading", btn: "settingsNavReadingBtn", pane: "settingsPaneReading", title: "朗读与编辑偏好" },
  { k: "ai", btn: "settingsNavAiBtn", pane: "settingsPaneAi", title: "离线智能联想" },
  { k: "manage", btn: "settingsNavManageBtn", pane: "settingsPaneManage", title: "书库与标签整理" },
  { k: "creator", btn: "settingsNavCreatorBtn", pane: "settingsPaneCreator", title: "创作者实验室" },
  { k: "about", btn: "settingsNavAboutBtn", pane: "settingsPaneAbout", title: "使用手册与关于" }
];

function _normalizeSettingsSection(tab = "sync") {
  if (tab === "tools") return "ai";
  if (tab === "creator" && typeof isCreatorModeEnabled === "function" && !isCreatorModeEnabled()) {
    return "sync";
  }
  return SETTINGS_SECTIONS.some((s) => s.k === tab) ? tab : "sync";
}

function refreshSettingsNavSummaries() {
  const syncEl = document.getElementById("iosNavSyncSub");
  const lastSyncEl = document.getElementById("wereadLastSyncLabel");
  if (syncEl && lastSyncEl) {
    const raw = String(lastSyncEl.textContent || "").replace(/^上次同步：/, "").trim();
    syncEl.textContent = raw && raw !== "尚未同步" ? raw : "未同步";
  }

  const backupEl = document.getElementById("iosNavBackupSub");
  if (backupEl) {
    let lastExt = 0;
    try { lastExt = Number(window.localStorage.getItem("wr_last_external_backup_at") || 0); } catch {}
    if (!lastExt) {
      backupEl.textContent = "未导出";
    } else {
      const days = Math.floor((Date.now() - lastExt) / 86400000);
      backupEl.textContent = days === 0 ? "今天已备" : `${days}天前`;
    }
  }

  const readingEl = document.getElementById("iosNavReadingSub");
  const rateEl = document.getElementById("ttsRateValue");
  if (readingEl && rateEl) {
    readingEl.textContent = rateEl.textContent || "1.0x";
  }

  const aiEl = document.getElementById("iosNavAiSub");
  const aiChk = document.getElementById("prefLocalAiEnabled");
  if (aiEl && aiChk) {
    aiEl.textContent = aiChk.checked ? "已开启" : "未开启";
  }

  const manageEl = document.getElementById("iosNavManageSub");
  const trashBadge = document.getElementById("trashBadgeCount");
  if (manageEl && trashBadge) {
    const m = String(trashBadge.textContent || "").match(/\d+/);
    manageEl.textContent = m ? `回收站 ${m[0]}` : "";
  }
}

let _settingsDetailHistoryPushed = false;
let _ignoreNextSettingsPop = false;

function switchSettingsTab(tab = "sync", enterMobileDetail = false, skipPushHistory = false) {
  currentSettingsTab = _normalizeSettingsSection(tab);
  let activeTitle = "设置";
  SETTINGS_SECTIONS.forEach((it) => {
    const active = it.k === currentSettingsTab;
    if (active) activeTitle = it.title;
    const b = document.getElementById(it.btn);
    const p = document.getElementById(it.pane);
    if (b) {
      b.classList.toggle("active", active);
      b.setAttribute("aria-selected", active ? "true" : "false");
    }
    if (p) p.classList.toggle("hidden", !active);
  });

  const detailTitleEl = document.getElementById("iosSettingsDetailTitle");
  if (detailTitleEl) detailTitleEl.textContent = activeTitle;

  const modal = document.getElementById("settingsModal");
  if (modal && enterMobileDetail) {
    const wasDetail = modal.dataset.mobileView === "detail";
    modal.dataset.mobileView = "detail";
    const detailScroll = modal.querySelector(".ios-detail-scroll");
    if (detailScroll) detailScroll.scrollTop = 0;
    const isMobile = typeof window !== "undefined" && window.innerWidth < 720;
    if (isMobile && !wasDetail && !skipPushHistory) {
      pushNavState({ tab: currentTabName, view: "modal-settings-detail", section: currentSettingsTab });
      _settingsDetailHistoryPushed = true;
    }
  }
}

function settingsMobileBack(fromPopState = false) {
  const modal = document.getElementById("settingsModal");
  if (modal) modal.dataset.mobileView = "root";
  refreshSettingsNavSummaries();
  if (_settingsDetailHistoryPushed) {
    _settingsDetailHistoryPushed = false;
    if (!fromPopState) {
      _ignoreNextSettingsPop = true;
      try { history.back(); } catch { _ignoreNextSettingsPop = false; }
    }
  }
}
window.settingsMobileBack = settingsMobileBack;

function openSettingsModal(initialTab = "") {
  if (typeof syncSyncTokenToUI === "function") syncSyncTokenToUI();
  if (typeof refreshLocalDirBackupUI === "function") refreshLocalDirBackupUI();
  if (typeof updateSummary === "function") updateSummary();
  if (typeof syncDevModeSettingsUI === "function") syncDevModeSettingsUI();
  if (typeof refreshLocalAiSettingsUI === "function") refreshLocalAiSettingsUI();
  if (typeof refreshCloudAiSettingsUI === "function") refreshCloudAiSettingsUI();
  if (typeof refreshTtsSettingsUI === "function") refreshTtsSettingsUI();
  if (typeof syncCreatorModeUI === "function") syncCreatorModeUI();
  if (typeof refreshSampleKeepOptionUI === "function") refreshSampleKeepOptionUI();
  refreshSettingsNavSummaries();

  const modal = document.getElementById("settingsModal");
  const hasExplicitTab = Boolean(initialTab);
  const targetTab = _normalizeSettingsSection(initialTab || currentSettingsTab || "sync");
  _settingsDetailHistoryPushed = false;
  if (modal) modal.dataset.mobileView = "root";

  pushNavState({ tab: currentTabName, view: "modal-settings" });
  switchSettingsTab(targetTab, hasExplicitTab, false);

  if (targetTab === "sync" && typeof switchWeReadImportMode === "function") {
    const hasKey = Boolean(
      (typeof getWeReadApiKey === "function" && getWeReadApiKey()) ||
      (typeof getWeReadSyncToken === "function" && getWeReadSyncToken())
    );
    switchWeReadImportMode(hasKey ? "sync" : "paste");
  }
  modal?.classList.remove("hidden");
}
function closeSettingsModal() {
  const modal = document.getElementById("settingsModal");
  if (modal) {
    modal.classList.add("hidden");
    modal.dataset.mobileView = "root";
  }
  _settingsDetailHistoryPushed = false;
}
const APP_UPDATE_ATTEMPT_TS_KEY = "weread_pwa_update_attempt_ts";

function _resetAppUpdateBtnState() {
  _appUpdateReloading = false;
  const btn = document.getElementById("appUpdateNowBtn");
  if (btn) {
    btn.disabled = false;
    btn.textContent = "🔄 立即更新";
  }
}

function _triggerHardReload() {
  try {
    window.location.reload();
  } catch (_) {
    try { window.location.href = window.location.href; } catch (__) {}
  }
  // 极端情况（如浏览器拦截自动刷新）下 3.5 秒后恢复按钮可点，绝不永久锁死在“更新中...”
  setTimeout(_resetAppUpdateBtnState, 3500);
}

async function forceRefreshApp() {
  if (typeof showToast === "function") {
    showToast("🔄 正在刷新页面并切换到最新版本...");
  }
  try { sessionStorage.setItem(APP_UPDATE_ATTEMPT_TS_KEY, String(Date.now())); } catch (_) {}

  // 总清理限时 1.8 秒：无论 SW 更新或清缓存多慢，到点立刻放行刷新，绝不阻塞卡死
  const cleanupTask = (async () => {
    let canReachServer = false;
    if (typeof navigator === "undefined" || navigator.onLine !== false) {
      try {
        const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
        const timer = ctrl ? setTimeout(() => ctrl.abort(), 1200) : null;
        const res = await fetch(`./version.json?refresh=${Date.now()}`, {
          cache: "no-store",
          signal: ctrl ? ctrl.signal : undefined
        });
        if (timer) clearTimeout(timer);
        canReachServer = Boolean(res && res.ok);
      } catch (_) {
        canReachServer = false;
      }
    }
    if (canReachServer) {
      try {
        if ("serviceWorker" in navigator) {
          const regs = await navigator.serviceWorker.getRegistrations();
          await Promise.all(regs.map((r) => {
            if (r.waiting) {
              try { r.waiting.postMessage({ type: "SKIP_WAITING" }); } catch (_) {}
            }
            return r.update().catch(() => {});
          }));
        }
        if ("caches" in window) {
          const keys = await caches.keys();
          await Promise.all(keys.map((k) => caches.delete(k).catch(() => {})));
        }
      } catch (_) {}
    }
  })();

  await Promise.race([
    cleanupTask,
    new Promise((resolve) => setTimeout(resolve, 1800))
  ]);
  _triggerHardReload();
}

// --- 应用新版本自动检测与更新提醒（version.json + Service Worker 双重检测） ---
const APP_UPDATE_DISMISS_KEY = "weread_pwa_update_dismissed_build";
let _appSwRegistration = null;
let _pendingAppUpdate = null;
let _appUpdateLastCheckTs = 0;
let _appUpdateReloading = false;
let _appUpdateCheckerInited = false;

function _markUpdateAvailableBadge(hasUpdate) {
  const settingsBtn = document.getElementById("topSettingsBtn");
  if (settingsBtn) settingsBtn.classList.toggle("has-update-dot", Boolean(hasUpdate));
  const stateEl = document.getElementById("settingsCheckUpdateState");
  if (stateEl) {
    stateEl.textContent = hasUpdate ? "发现新版本" : "点击检查";
    stateEl.classList.toggle("has-update", Boolean(hasUpdate));
  } else {
    const checkBtn = document.getElementById("settingsCheckUpdateBtn");
    if (checkBtn) {
      checkBtn.textContent = hasUpdate ? "🆕 发现新版本 · 点此更新" : "🔄 检查新版本";
    }
  }
  const navAboutSub = document.getElementById("iosNavAboutSub");
  if (navAboutSub) {
    navAboutSub.textContent = hasUpdate ? "有新版本" : "";
    navAboutSub.classList.toggle("has-update", Boolean(hasUpdate));
  }
}

function showAppUpdateBanner(info = {}, forceShow = false) {
  const version = String(info.version || APP_VERSION).trim();
  const build = String(info.build || "new").trim();
  const summary = String(info.summary || "包含最新功能与体验优化，更新后不会丢失任何本地笔记").trim();
  _pendingAppUpdate = { version, build, summary };
  _markUpdateAvailableBadge(true);

  if (!forceShow) {
    try {
      if (sessionStorage.getItem(APP_UPDATE_DISMISS_KEY) === build) return;
      // 防死循环熔断：若 20 秒内刚点过立即更新并重载完成，仍命中旧缓存则暂停自动弹条，避免反复锁死
      const lastAttempt = Number(sessionStorage.getItem(APP_UPDATE_ATTEMPT_TS_KEY) || 0);
      if (lastAttempt && Date.now() - lastAttempt < 20000) return;
    } catch (_) {}
  }

  const banner = document.getElementById("appUpdateBanner");
  const titleEl = document.getElementById("appUpdateBannerTitle");
  const subEl = document.getElementById("appUpdateBannerSub");
  if (!banner) return;
  if (titleEl) {
    titleEl.textContent = version !== APP_VERSION
      ? `✨ 发现新版本 ${version}（当前 ${APP_VERSION}）`
      : `✨ 发现应用更新（${version}）`;
  }
  if (subEl) subEl.textContent = summary;
  banner.classList.remove("hidden");
}

function dismissAppUpdateBanner() {
  const banner = document.getElementById("appUpdateBanner");
  if (banner) banner.classList.add("hidden");
  if (_pendingAppUpdate && _pendingAppUpdate.build) {
    try { sessionStorage.setItem(APP_UPDATE_DISMISS_KEY, _pendingAppUpdate.build); } catch (_) {}
  }
}

async function applyAppUpdate() {
  if (_appUpdateReloading) return;
  _appUpdateReloading = true;
  const btn = document.getElementById("appUpdateNowBtn");
  if (btn) {
    btn.disabled = true;
    btn.textContent = "更新中...";
  }
  if (typeof showToast === "function") {
    showToast("🔄 正在更新到最新版本，本地笔记数据完全保留...");
  }
  try {
    sessionStorage.removeItem(APP_UPDATE_DISMISS_KEY);
    sessionStorage.setItem(APP_UPDATE_ATTEMPT_TS_KEY, String(Date.now()));
  } catch (_) {}

  // 硬熔断兜底：无论 SW 或网络状态如何，最多 2.5 秒必执行页面刷新，杜绝卡在“更新中...”
  setTimeout(_triggerHardReload, 2500);

  const waiting = _appSwRegistration && _appSwRegistration.waiting;
  if (waiting) {
    try { waiting.postMessage({ type: "SKIP_WAITING" }); } catch (_) {}
    setTimeout(() => {
      forceRefreshApp();
    }, 1000);
    return;
  }
  await forceRefreshApp();
}

async function checkForAppUpdate(manual = false, bypassThrottle = false) {
  const now = Date.now();
  if (!manual && !bypassThrottle && now - _appUpdateLastCheckTs < 180000) return false;
  _appUpdateLastCheckTs = now;

  if (manual && typeof showToast === "function") {
    showToast("🔍 正在检查是否有新版本...");
  }

  let swHasWaiting = false;
  if (_appSwRegistration) {
    try { await _appSwRegistration.update(); } catch (_) {}
    swHasWaiting = Boolean(_appSwRegistration.waiting);
  }

  let remote = null;
  let fetchOk = false;
  if (typeof navigator === "undefined" || navigator.onLine !== false) {
    try {
      const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), 3000) : null;
      const res = await fetch(`./version.json?t=${Date.now()}`, {
        cache: "no-store",
        signal: ctrl ? ctrl.signal : undefined
      });
      if (timer) clearTimeout(timer);
      if (res && res.ok) {
        const data = await res.json();
        if (data && typeof data === "object" && (data.build || data.version)) {
          remote = data;
          fetchOk = true;
        }
      }
    } catch (_) {
      fetchOk = false;
    }
  }

  const versionChanged = Boolean(
    remote && (
      (remote.build && String(remote.build) !== APP_BUILD) ||
      (remote.version && String(remote.version) !== APP_VERSION)
    )
  );

  if (versionChanged) {
    if (manual) closeSettingsModal();
    showAppUpdateBanner(remote, manual);
    return true;
  }

  if (fetchOk) {
    // 当前页面代码已与服务端 version.json 一致：若新 SW 正处于 waiting 状态（因网络优先已提前拉到新版 JS），直接静默激活旧缓存清理，不再弹出误报更新条
    if (swHasWaiting && _appSwRegistration && _appSwRegistration.waiting) {
      try { _appSwRegistration.waiting.postMessage({ type: "SKIP_WAITING" }); } catch (_) {}
    }
    _markUpdateAvailableBadge(false);
    document.getElementById("appUpdateBanner")?.classList.add("hidden");
  }

  if (manual) {
    if (fetchOk) {
      showToast(`✅ 当前已是最新版本（${APP_VERSION} · ${APP_BUILD}）`);
    } else {
      showToast("⚠️ 暂时无法连接服务器检查更新，请稍后再试");
    }
  }
  return false;
}

function initAppUpdateChecker() {
  if (_appUpdateCheckerInited) return;
  _appUpdateCheckerInited = true;

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (_appUpdateReloading) {
        window.location.reload();
      }
    });

    navigator.serviceWorker.register("./sw.js").then((reg) => {
      _appSwRegistration = reg;
      const notifyWaiting = () => {
        checkForAppUpdate(false, true);
      };
      if (reg.waiting && navigator.serviceWorker.controller) {
        notifyWaiting();
      }
      reg.addEventListener("updatefound", () => {
        const installing = reg.installing;
        if (!installing) return;
        installing.addEventListener("statechange", () => {
          if (installing.state === "installed" && navigator.serviceWorker.controller) {
            notifyWaiting();
          }
        });
      });
    }).catch(() => {});
  }

  // 启动 1.5 秒后静默检查一次；切回前台时节流检查；每 15 分钟巡检一次
  setTimeout(() => { checkForAppUpdate(false); }, 1500);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") checkForAppUpdate(false);
  });
  setInterval(() => {
    if (document.visibilityState === "visible") checkForAppUpdate(false);
  }, 15 * 60 * 1000);
}

function updateEmptyWelcomeCard() {
  const el = document.getElementById("emptyWelcomeCard");
  if (el) el.classList.toggle("hidden", books.length > 0 || notes.length > 0);
  if (typeof refreshQuickStartGuideUI === "function") refreshQuickStartGuideUI();
  if (typeof refreshSampleKeepOptionUI === "function") refreshSampleKeepOptionUI();
}

let currentShelfSubMode = "unified";

function switchTab(name, fromPop = false) {
  if (typeof stopNoteTts === "function") stopNoteTts();
  let requestedAnnual = false;
  if (name === "books") {
    name = "shelf";
    requestedAnnual = true;
  }
  const fabEl = document.getElementById("quickCaptureFab");
  if (fabEl) fabEl.classList.toggle("hidden", name === "vault" && currentVaultMode === "graph");
  const topTitleMap = { review: "🎲 随机回顾", shelf: "📚 书架与年度", vault: "🗂️ 卡片笔记盒" };
  const topEl = document.getElementById("appTopTitle");
  if (topEl && topTitleMap[name]) topEl.textContent = topTitleMap[name];
  const tabOrder = ["review", "shelf", "vault"];
  const oldIdx = tabOrder.indexOf(currentTabName);
  const newIdx = tabOrder.indexOf(name);
  const nowMs = Date.now();
  const changed = name !== currentTabName;
  if (!changed && !fromPop && !requestedAnnual) {
    if (window._lastTabTapName === name && nowMs - (window._lastTabTapTime || 0) < 380) {
      scrollToTopSmooth();
      window._lastTabTapTime = 0;
    } else {
      window._lastTabTapName = name;
      window._lastTabTapTime = nowMs;
    }
    return;
  }
  window._lastTabTapName = name;
  window._lastTabTapTime = nowMs;
  if (changed) {
    const detailEl = document.getElementById("shelfDetailView");
    const inShelfDetail = currentTabName === "shelf" && detailEl && !detailEl.classList.contains("hidden");
    if (!inShelfDetail) {
      tabScrollPos[currentTabName] = window.scrollY || 0;
    }
  }
  currentTabName = name;
  document.querySelectorAll(".tab").forEach((b) => {
    b.classList.toggle("active", b.dataset.tab === name);
  });
  const panelMap = {
    review: document.getElementById("tabReview"),
    shelf: document.getElementById("tabShelf"),
    vault: document.getElementById("tabVault")
  };
  Object.entries(panelMap).forEach(([key, el]) => {
    if (!el) return;
    el.classList.remove("tab-anim-right", "tab-anim-left");
    const isTarget = key === name;
    el.classList.toggle("hidden", !isTarget);
    if (isTarget && changed && oldIdx !== -1 && newIdx !== -1) {
      void el.offsetWidth;
      el.classList.add(newIdx > oldIdx ? "tab-anim-right" : "tab-anim-left");
    }
  });

  if (changed && !fromPop) {
    pushNavState({ tab: name, view: "tab" });
  }

  if (name === "shelf") {
    closeBookDetail();
    renderShelf();
  }
  if (name === "vault") renderVault();
  if (changed) {
    requestAnimationFrame(() => {
      window.scrollTo({ top: tabScrollPos[name] || 0, behavior: "auto" });
      updateBackToTopVisibility();
    });
  }
}

let pendingConfirmCallback = null;
let toastTimer = null;

function escAttr(str) {
  return encodeURIComponent(String(str || "")).replace(/'/g, "%27");
}

function safeDecodeAttr(str) {
  const raw = String(str ?? "");
  if (!raw.includes("%")) return raw;
  try { return decodeURIComponent(raw); } catch { return raw; }
}

function setAppLoadingOverlay(show, text = "正在处理数据，请稍候…") {
  const el = document.getElementById("appLoadingOverlay");
  const txt = document.getElementById("appLoadingText");
  if (txt && text) txt.textContent = text;
  if (el) el.classList.toggle("hidden", !show);
}
window.setAppLoadingOverlay = setAppLoadingOverlay;

let _toastActionFn = null;
function triggerToastAction() {
  const fn = _toastActionFn;
  _toastActionFn = null;
  document.getElementById("toastBar")?.classList.add("hidden");
  if (typeof fn === "function") fn();
}

function showToast(msg, duration = 2200, actionOpt = null) {
  const el = document.getElementById("toastBar");
  if (!el) return;
  clearTimeout(toastTimer);
  _toastActionFn = (actionOpt && typeof actionOpt.onClick === "function") ? actionOpt.onClick : null;
  if (_toastActionFn && actionOpt.label) {
    el.classList.add("has-action");
    el.innerHTML = `<span>${escapeHtml(msg)}</span><button type="button" class="toast-action-btn" onclick="triggerToastAction()">${escapeHtml(actionOpt.label)}</button>`;
  } else {
    el.classList.remove("has-action");
    el.textContent = msg;
  }
  el.classList.remove("hidden");
  const ms = Number(duration) > 0 ? Number(duration) : (_toastActionFn ? 3600 : 2200);
  toastTimer = setTimeout(() => {
    el.classList.add("hidden");
    _toastActionFn = null;
  }, ms);
}

let pendingCancelCallback = null;

function openConfirmModal(title, msg, onOk, okText = "确定删除", cancelText = "取消", onCancel = null, okColor = "#dc2626") {
  document.getElementById("confirmModalTitle").textContent = title;
  document.getElementById("confirmModalMsg").textContent = msg;
  const okBtn = document.getElementById("confirmModalOkBtn");
  okBtn.textContent = okText;
  okBtn.style.background = okColor;
  const cancelBtn = document.getElementById("confirmModalCancelBtn");
  if (cancelBtn) cancelBtn.textContent = cancelText;
  pendingConfirmCallback = onOk;
  pendingCancelCallback = onCancel;
  document.getElementById("confirmModal").classList.remove("hidden");
  pushNavState({ tab: currentTabName, view: "modal-confirm" });
}

function closeConfirmModal() {
  pendingConfirmCallback = null;
  pendingCancelCallback = null;
  document.getElementById("confirmModal").classList.add("hidden");
}

function runConfirmCancel() {
  const cb = pendingCancelCallback;
  closeConfirmModal();
  if (cb) cb();
}

function runConfirmAction() {
  const cb = pendingConfirmCallback;
  closeConfirmModal();
  if (cb) cb();
}

function upsertTrashBook(book) {
  if (!book) return;
  const idx = trashBooks.findIndex((b) => b.title === book.title || (book.origTitle && b.origTitle === book.origTitle));
  if (idx === -1) trashBooks.unshift(book);
  else trashBooks[idx] = book;
}

function upsertTrashNote(note) {
  if (!note) return;
  const idx = trashNotes.findIndex((n) => n.id === note.id);
  if (idx === -1) trashNotes.unshift(note);
  else trashNotes[idx] = note;
}

// --- 删除书籍 & 删除笔记（移入回收站，再导入也会自动归入回收站，随时可恢复） ---
function deleteBook(encodedTitle) {
  const title = decodeURIComponent(encodedTitle);
  openConfirmModal(
    "移入回收站",
    `确定将《${title}》及其所有笔记移入回收站吗？下次重新导入时也会自动放到回收站，随时可恢复。`,
    () => {
      const target = books.find((b) => b.title === title);
      if (target) upsertTrashBook(target);
      notes.filter((n) => n.book === title).forEach((n) => upsertTrashNote(n));

      if (!deletedBooks.includes(title)) deletedBooks.push(title);
      if (target?.origTitle && !deletedBooks.includes(target.origTitle)) {
        deletedBooks.push(target.origTitle);
      }
      modifiedBooks = modifiedBooks.filter((k) => k !== title && k !== target?.origTitle);
      droppedBooks = droppedBooks.filter((k) => k !== title);
      books = books.filter((b) => b.title !== title);
      notes = notes.filter((n) => n.book !== title);
      currentBatch = currentBatch.filter((n) => n.book !== title);
      lastDeletedTrashTab = "books";

      saveAll();
      updateSummary();
      closeBookDetail();
      renderShelf();
      renderBooks();
      renderVault();
      if (currentBatch.length === 0 && notes.length > 0) pickFiveNotes();
      else if (notes.length === 0) {
        document.getElementById("carouselSection").classList.add("hidden");
        document.getElementById("noteEmpty").classList.remove("hidden");
      } else {
        currentSlideIdx = Math.min(currentSlideIdx, Math.max(0, currentBatch.length - 1));
        renderCarousel();
      }
      if (!document.getElementById("trashModal").classList.contains("hidden")) renderTrashModal();
      showToast(`已移入回收站：《${title}》`);
    },
    "移入回收站"
  );
}

function deleteNoteById(encodedId) {
  const id = decodeURIComponent(encodedId);
  openConfirmModal(
    "移入回收站",
    "确定将这条笔记移入回收站吗？下次重新导入时也会自动归入回收站，随时可恢复。",
    () => {
      const target = notes.find((n) => n.id === id);
      if (target) upsertTrashNote(target);
      if (!deletedNotes.includes(id)) deletedNotes.push(id);
      modifiedNotes = modifiedNotes.filter((x) => x !== id);
      notes = notes.filter((n) => n.id !== id);
      currentBatch = currentBatch.filter((n) => n.id !== id);
      lastDeletedTrashTab = "notes";
      saveAll();
      updateSummary();

      if (currentBatch.length === 0 && notes.length > 0) pickFiveNotes();
      else if (notes.length === 0) {
        document.getElementById("carouselSection").classList.add("hidden");
        document.getElementById("noteEmpty").classList.remove("hidden");
      } else {
        currentSlideIdx = Math.min(currentSlideIdx, currentBatch.length - 1);
        renderCarousel();
      }
      renderVault();
      const detailHeader = document.getElementById("detailBookHeader");
      if (!document.getElementById("shelfDetailView").classList.contains("hidden") && detailHeader.dataset.title) {
        openBookDetail(detailHeader.dataset.title);
      }
      showToast("已移入回收站");
    },
    "移入回收站"
  );
}

// --- 回收站弹窗与一键恢复 ---
let lastDeletedTrashTab = "";
function openTrashModal(tab) {
  if (tab) {
    activeTrashTab = tab;
  } else if (lastDeletedTrashTab) {
    activeTrashTab = lastDeletedTrashTab;
  } else if (trashZettels.length) {
    activeTrashTab = "zettels";
  } else if (trashMocs.length) {
    activeTrashTab = "mocs";
  } else {
    activeTrashTab = "dropped";
  }
  document.getElementById("trashModal").classList.remove("hidden");
  renderTrashModal();
  pushNavState({ tab: currentTabName, view: "modal-trash" });
}

function closeTrashModal() {
  document.getElementById("trashModal").classList.add("hidden");
}

function switchTrashTab(tab) {
  activeTrashTab = tab;
  renderTrashModal();
}

function renderTrashModal() {
  const droppedList = books.filter((b) => isDropped(b));
  const delBookTitles = new Set(trashBooks.map((b) => b.title));
  const standaloneTrashNotes = trashNotes.filter((n) => !delBookTitles.has(n.book));

  document.getElementById("trashTab-zettels").textContent = `🧬 永久卡 (${trashZettels.length})`;
  document.getElementById("trashTab-mocs").textContent = `🗺️ 主题索引 (${trashMocs.length})`;
  document.getElementById("trashTab-dropped").textContent = `🚫 已弃读书籍 (${droppedList.length})`;
  document.getElementById("trashTab-books").textContent = `📚 已删除书籍 (${trashBooks.length})`;
  document.getElementById("trashTab-notes").textContent = `📝 已删除笔记 (${standaloneTrashNotes.length})`;

  ["zettels", "mocs", "dropped", "books", "notes"].forEach((t) => {
    document.getElementById(`trashTab-${t}`)?.classList.toggle("active", activeTrashTab === t);
  });

  const container = document.getElementById("trashListContainer");
  container.replaceChildren();

  if (activeTrashTab === "zettels") {
    if (!trashZettels.length) {
      container.innerHTML = `<div class="muted" style="padding: 16px 0;">回收站里暂无已删除的永久卡片。</div>`;
      return;
    }
    trashZettels.forEach((rec, idx) => {
      const c = rec.card || rec;
      const snap = rec.restoreSnapshot || {};
      const relInfo = [
        (snap.incomingLinkIds || []).length ? `${snap.incomingLinkIds.length} 条反链` : "",
        (snap.mocRefs || []).length ? `${snap.mocRefs.length} 个主题索引` : "",
        (snap.reparentedChildIds || []).length ? `${snap.reparentedChildIds.length} 张子卡` : ""
      ].filter(Boolean).join(" · ");
      const item = document.createElement("div");
      item.className = "organized-item";
      item.innerHTML = `
        <div class="between" style="gap: 8px;">
          <div style="min-width: 0; flex: 1;">
            <div style="font-weight: 700; font-size: 14px;"><span class="zettel-code-badge" style="margin-right:4px;">${escapeHtml(c.code || "")}</span>${escapeHtml(c.title || "未命名观点")}</div>
            <div class="muted" style="font-size: 12px; margin-top: 3px;">删除于 ${escapeHtml(rec.deletedAt || "近期")}${relInfo ? ` · 可无损还原：${escapeHtml(relInfo)}` : ""}</div>
          </div>
          <div class="row" style="gap: 6px; flex-shrink: 0;">
            <button class="secondary" style="padding: 5px 10px; font-size: 12px;" onclick="restoreTrashZettel(${idx})">♻️ 无损恢复</button>
            <button class="danger-ghost" style="padding: 4px 7px; font-size: 12px;" onclick="purgeTrashZettel(${idx})" title="彻底删除">🗑️</button>
          </div>
        </div>
      `;
      container.appendChild(item);
    });
  } else if (activeTrashTab === "mocs") {
    if (!trashMocs.length) {
      container.innerHTML = `<div class="muted" style="padding: 16px 0;">回收站里暂无已删除的主题索引。</div>`;
      return;
    }
    trashMocs.forEach((rec, idx) => {
      const m = rec.moc || rec;
      const item = document.createElement("div");
      item.className = "organized-item";
      item.innerHTML = `
        <div class="between" style="gap: 8px;">
          <div style="min-width: 0; flex: 1;">
            <div style="font-weight: 700; font-size: 14px;">🗺️ ${escapeHtml(m.title || "未命名索引")}</div>
            <div class="muted" style="font-size: 12px; margin-top: 3px;">含 ${(m.cardIds || []).length} 张卡片 · 删除于 ${escapeHtml(rec.deletedAt || "近期")}</div>
          </div>
          <div class="row" style="gap: 6px; flex-shrink: 0;">
            <button class="secondary" style="padding: 5px 10px; font-size: 12px;" onclick="restoreTrashMoc(${idx})">♻️ 恢复索引</button>
            <button class="danger-ghost" style="padding: 4px 7px; font-size: 12px;" onclick="purgeTrashMoc(${idx})" title="彻底删除">🗑️</button>
          </div>
        </div>
      `;
      container.appendChild(item);
    });
  } else if (activeTrashTab === "dropped") {
    if (!droppedList.length) {
      container.innerHTML = `<div class="muted" style="padding: 16px 0;">暂无已弃读书籍。</div>`;
      return;
    }
    droppedList.forEach((b) => {
      const item = document.createElement("div");
      item.className = "organized-item";
      item.innerHTML = `
        <div class="between">
          <div>
            <div style="font-weight: 700; font-size: 14px;">《${escapeHtml(b.title)}》</div>
            <div class="muted">${escapeHtml(b.author || "未知作者")} · 时长 ${escapeHtml(b.duration || "-")} · ${escapeHtml(getBookDateDisplay(b))}</div>
          </div>
          <div class="row" style="gap: 6px;">
            <button class="secondary" style="padding: 5px 10px; font-size: 12px;" onclick="restoreDroppedBook('${escAttr(b.title)}')">↩️ 恢复阅读</button>
            <button class="danger-ghost" onclick="deleteBook('${escAttr(b.title)}')">🗑️ 删除</button>
          </div>
        </div>
      `;
      container.appendChild(item);
    });
  } else if (activeTrashTab === "books") {
    if (!trashBooks.length) {
      container.innerHTML = `<div class="muted" style="padding: 16px 0;">回收站里暂无已删除的书籍。</div>`;
      return;
    }
    trashBooks.forEach((b) => {
      const nCount = trashNotes.filter((n) => n.book === b.title).length;
      const item = document.createElement("div");
      item.className = "organized-item";
      item.innerHTML = `
        <div class="between">
          <div>
            <div style="font-weight: 700; font-size: 14px;">《${escapeHtml(b.title)}》</div>
            <div class="muted">${escapeHtml(b.author || "未知作者")} · 时长 ${escapeHtml(b.duration || "-")} · 含 ${nCount} 条笔记</div>
          </div>
          <button class="secondary" style="padding: 5px 10px; font-size: 12px;" onclick="restoreDeletedBook('${escAttr(b.title)}')">↩️ 恢复到书架</button>
        </div>
      `;
      container.appendChild(item);
    });
  } else {
    if (!standaloneTrashNotes.length) {
      container.innerHTML = `<div class="muted" style="padding: 16px 0;">回收站里暂无单独删除的笔记。</div>`;
      return;
    }
    standaloneTrashNotes.forEach((n) => {
      const item = document.createElement("div");
      item.className = "organized-item";
      item.innerHTML = `
        <div class="between" style="margin-bottom: 6px;">
          <span class="muted" style="font-weight: 600;">《${escapeHtml(n.book)}》${n.chapter ? "· " + escapeHtml(n.chapter) : ""}</span>
          <button class="secondary" style="padding: 4px 10px; font-size: 12px;" onclick="restoreDeletedNote('${escAttr(n.id)}')">↩️ 恢复笔记</button>
        </div>
        <div class="muted" style="color: #374151; line-height: 1.5;">${escapeHtml(n.quote.slice(0, 120))}${n.quote.length > 120 ? "..." : ""}</div>
      `;
      container.appendChild(item);
    });
  }
}

function restoreDroppedBook(encodedTitle) {
  const title = decodeURIComponent(encodedTitle);
  droppedBooks = droppedBooks.filter((t) => t !== title);
  saveAll();
  updateSummary();
  renderShelf();
  renderBooks();
  renderTrashModal();
  showToast(`已恢复阅读：《${title}》`);
}

function restoreDeletedBook(encodedTitle) {
  const title = decodeURIComponent(encodedTitle);
  const book = trashBooks.find((b) => b.title === title);
  if (!book) return;

  deletedBooks = deletedBooks.filter((t) => t !== title && t !== book.origTitle);
  trashBooks = trashBooks.filter((b) => b.title !== title);
  if (!books.some((b) => b.title === book.title)) books.push(book);

  const bookTrashNotes = trashNotes.filter((n) => n.book === title && !deletedNotes.includes(n.id));
  bookTrashNotes.forEach((n) => {
    if (!notes.some((x) => x.id === n.id)) notes.push(n);
  });
  trashNotes = trashNotes.filter((n) => n.book !== title || deletedNotes.includes(n.id));

  applyPrefilledCatalog();
  saveAll();
  updateSummary();
  renderShelf();
  renderBooks();
  renderVault();
  renderTrashModal();
  if (currentBatch.length === 0 && notes.length > 0) pickFiveNotes();
  showToast(`已恢复书籍：《${title}》`);
}

function restoreTrashZettel(idx) {
  const rec = trashZettels[idx];
  if (!rec) return;
  const c = rec.card || rec;
  const snap = rec.restoreSnapshot || {};
  // 若编号已被占用，自动生成不冲突的新编号
  if (zettelCards.some((x) => x.code === c.code)) {
    c.code = generateNextZettelCode(c.parentCode || "");
  }
  if (!zettelCards.some((x) => x.id === c.id)) {
    zettelCards.push(c);
  }
  // 无损还原其他永久卡的反链
  (snap.incomingLinkIds || []).forEach((otherId) => {
    const oz = zettelCards.find((x) => x.id === otherId);
    if (oz) {
      oz.links = oz.links || [];
      if (!oz.links.includes(c.id)) oz.links.push(c.id);
    }
  });
  // 无损还原所在主题索引位置
  (snap.mocRefs || []).forEach(({ mocId, index }) => {
    const m = mocCards.find((x) => x.id === mocId);
    if (m) {
      m.cardIds = m.cardIds || [];
      if (!m.cardIds.includes(c.id)) {
        const pos = Math.min(Math.max(0, index), m.cardIds.length);
        m.cardIds.splice(pos, 0, c.id);
      }
    }
  });
  // 无损还原曾被自动提升的直属子卡
  (snap.reparentedChildIds || []).forEach(({ childId }) => {
    const ch = zettelCards.find((x) => x.id === childId);
    if (ch) ch.parentCode = c.code;
  });
  trashZettels.splice(idx, 1);
  saveZettelsOnly();
  saveMocsOnly();
  renderTrashModal();
  refreshAllCardViews();
  showToast(`已无损恢复永久卡 [${c.code}] ♻️`);
}

function purgeTrashZettel(idx) {
  trashZettels.splice(idx, 1);
  saveZettelsOnly();
  renderTrashModal();
  updateSummary();
  showToast("已彻底删除该永久卡");
}

function restoreTrashMoc(idx) {
  const rec = trashMocs[idx];
  if (!rec) return;
  const m = rec.moc || rec;
  if (!mocCards.some((x) => x.id === m.id)) mocCards.unshift(m);
  trashMocs.splice(idx, 1);
  saveMocsOnly();
  renderTrashModal();
  refreshAllCardViews();
  showToast(`已恢复主题索引「${m.title}」♻️`);
}

function purgeTrashMoc(idx) {
  trashMocs.splice(idx, 1);
  saveMocsOnly();
  renderTrashModal();
  updateSummary();
  showToast("已彻底删除该主题索引");
}

function restoreDeletedNote(encodedId) {
  const id = decodeURIComponent(encodedId);
  const note = trashNotes.find((n) => n.id === id);
  if (!note) return;

  deletedNotes = deletedNotes.filter((x) => x !== id);
  trashNotes = trashNotes.filter((n) => n.id !== id);
  if (!notes.some((n) => n.id === note.id)) notes.push(note);

  saveAll();
  updateSummary();
  renderVault();
  renderTrashModal();
  if (currentBatch.length === 0 && notes.length > 0) pickFiveNotes();
  showToast("已恢复该条笔记");
}

// --- 解析单本微信读书 Markdown（过滤已删除名单） ---
function parseMarkdownBook(filename, text) {
  const title = filename.split("/").pop().replace(/\.md$/i, "");
  if (text.includes("导出失败：")) return null;
  const isBookDeleted = deletedBooks.includes(title);

  const splitIdx = text.indexOf("\n# ");
  const header = splitIdx !== -1 ? text.slice(0, splitIdx) : text;
  const body = splitIdx !== -1 ? text.slice(splitIdx + 3) : "";

  const getField = (key) => {
    const m = header.match(new RegExp(`^${key}[ \\t]*[:：][ \\t]*(.+)$`, "m"));
    return m ? m[1].replace(/^["']|["']$/g, "").trim() : "";
  };

  const status = getField("状态");
  const duration = getField("阅读时长");
  const durationMins = parseDurationMins(duration);

  if (durationMins <= 10 && status !== "读完") return null;

  const rawLink = getField("原书链接");
  const linkMatch = rawLink.match(/\((https?:\/\/[^)]+)\)/);
  const rawCover = getField("封面");
  const coverMatch = rawCover.match(/https?:\/\/[^\s"')>]+/);
  const rawWords = getField("全书字数") || getField("总字数") || getField("字数") || getField("书籍字数") || getField("totalWords") || getField("wordCount");
  const importedWords = parseWordCountWan(rawWords, rawWords.includes("万") ? "万" : "");

  const book = {
    title,
    origTitle: title,
    author: getField("作者"),
    category: getField("分类"),
    status,
    duration,
    durationMins,
    finishDate: getField("读完日期").slice(0, 10),
    startDate: "",
    isbn: getField("ISBN"),
    wereadUrl: linkMatch ? linkMatch[1] : "",
    coverUrl: coverMatch ? coverMatch[0] : "",
    importedWords
  };

  const parsedNotes = [];
  // 去掉第一行书名，按空行切分成完整段落块，避免划线或想法内的单次回车被误拆成多条笔记
  const firstNewline = body.search(/\r?\n/);
  const contentBody = firstNewline !== -1 ? body.slice(firstNewline + 1) : "";
  const blocks = contentBody.split(/\r?\n[ \t]*\r?\n/);

  let chapter = "";
  let noteSeq = 0;
  for (const rawBlock of blocks) {
    const block = rawBlock.trim();
    if (!block || block === "#微信读书笔记") continue;

    const blockLines = block.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (!blockLines.length) continue;

    if (blockLines[0].startsWith("#")) {
      chapter = blockLines[0].replace(/^#+\s*/, "").trim();
      // 兼容标题后紧跟正文没有空行的情况
      const rest = blockLines.slice(1).join("\n").trim();
      if (rest && rest !== "#微信读书笔记") {
        const id = `${title}::${noteSeq++}`;
        parsedNotes.push({
          id,
          book: title,
          chapter,
          quote: rest,
          thought: "",
          _trashed: isBookDeleted || deletedNotes.includes(id)
        });
      }
    } else if (blockLines[0].startsWith(">")) {
      // 整个想法块（含内部回车换行）统一归属到上一条划线笔记
      const thought = blockLines.map((l) => l.replace(/^>\s*/, "")).join("\n").trim();
      if (parsedNotes.length > 0) {
        const last = parsedNotes[parsedNotes.length - 1];
        last.thought = last.thought ? last.thought + "\n" + thought : thought;
      }
    } else {
      // 连续非空行（含划线内部回车）合并为同一条划线笔记
      const quote = blockLines.join("\n");
      const id = `${title}::${noteSeq++}`;
      parsedNotes.push({
        id,
        book: title,
        chapter,
        quote,
        thought: "",
        _trashed: isBookDeleted || deletedNotes.includes(id)
      });
    }
  }

  return {
    book,
    isBookDeleted,
    activeNotes: parsedNotes.filter((n) => !n._trashed).map(({ _trashed, ...n }) => n),
    trashedNotes: parsedNotes.filter((n) => n._trashed).map(({ _trashed, ...n }) => n)
  };
}

// --- 兼容「多书汇总 / 分书导出」Markdown 格式解析 ---
function isSummaryFormatMarkdown(text) {
  return (/^##\s+\d+\.\s+/m.test(text) && /\*\*作者\*\*[:：]/.test(text)) ||
    (/-\s+\*\*作者\*\*[:：]/.test(text) && /\*\*累计阅读时长\*\*[:：]/.test(text));
}

function normalizeForDedup(str) {
  return String(str || "")
    .replace(/\[插图\]/g, "")
    .replace(/[\s　"'“”‘’。，、！？；：…—.,!?;:()（）【】\[\]]+/g, "")
    .toLowerCase();
}

function makeNoteFingerprint(bookTitle, quote) {
  return `${String(bookTitle || "").trim()}::${normalizeForDedup(quote)}`;
}

function parseSummaryMarkdown(text) {
  // 按 "## 1. 书名" 拆分成单本书段落
  const chunks = text.split(/(?=^##\s+\d+\.\s+)/m);
  const results = [];

  for (const chunk of chunks) {
    const titleMatch = chunk.match(/^##\s+\d+\.\s+(.+)$/m);
    if (!titleMatch) continue;

    const title = titleMatch[1].trim();
    const isBookDeleted = deletedBooks.includes(title);

    const authorM = chunk.match(/\*\*作者\*\*[:：]\s*([^｜|\r\n]+)/);
    const catM = chunk.match(/\*\*分类\*\*[:：]\s*([^｜|\r\n]+)/);
    const durM = chunk.match(/\*\*累计阅读时长\*\*[:：]\s*([^｜|\r\n]+)/);
    const statusLineM = chunk.match(/\*\*阅读状态\*\*[:：]\s*([^｜|\r\n]+)/);
    const urlM = chunk.match(/\[打开阅读\]\((https?:\/\/[^)]+)\)/);
    const coverImgM = chunk.match(/(?:!\[[^\]]*\]\(|<img[^>]+src=["']|封面[:：]\s*)(https?:\/\/[^\s"')>]+)/i);
    const firstDateM = chunk.match(/首次阅读[:：]\s*(\d{4}-\d{2}-\d{2})/);
    const wordsM = chunk.match(/\*\*(?:全书字数|总字数|字数|书籍字数)\*\*[:：]\s*([^｜|\r\n]+)/);
    const importedWords = wordsM ? parseWordCountWan(wordsM[1], wordsM[0]) : "";

    const duration = durM ? durM[1].trim() : "";
    const durationMins = parseDurationMins(duration);

    const statusStr = statusLineM ? statusLineM[1] : "";
    const finishDateM = statusStr.match(/已读完[:：]\s*(\d{4}-\d{2}-\d{2})/);
    const progM = statusStr.match(/进度\s*(\d+)%/);
    const isFinished = !!finishDateM || statusStr.includes("已读完");
    const status = isFinished ? "读完" : "在读";

    if (durationMins <= 10 && status !== "读完") continue;

    const book = {
      title,
      origTitle: title,
      author: authorM ? authorM[1].trim() : "",
      category: catM ? catM[1].trim() : "",
      status,
      duration,
      durationMins,
      finishDate: finishDateM ? finishDateM[1] : "",
      startDate: firstDateM ? firstDateM[1] : "",
      isbn: "",
      wereadUrl: urlM ? urlM[1] : "",
      coverUrl: coverImgM ? coverImgM[1] : "",
      importedProgress: progM ? Number(progM[1]) : "",
      importedWords
    };

    // 逐行解析章节、> 划线、- **想法** / - **划线想法** / - **整本书评** / - **章节点评**
    const lines = chunk.split(/\r?\n/);
    let chapter = "";
    let noteSeq = 0;
    const parsedNotes = [];
    let mode = "none"; // "quote" | "thought" | "none"

    for (let i = 1; i < lines.length; i++) {
      const rawLine = lines[i];
      const trimmed = rawLine.trim();

      if (!trimmed || trimmed === "---") {
        mode = "none";
        continue;
      }
      // 跳过书头元数据行与纯书签提示
      if (/^-\s+\*\*(作者|分类|累计阅读时长|阅读日期|笔记统计|书签说明)\*\*/.test(trimmed)) {
        mode = "none";
        continue;
      }
      const hlDateM = trimmed.match(/^\*划线\s*·\s*(\d{4}-\d{2}-\d{2}(?:\s+\d{2}:\d{2})?)\*$/);
      if (hlDateM) {
        if (parsedNotes.length > 0) {
          const last = parsedNotes[parsedNotes.length - 1];
          last.createdAt = hlDateM[1];
          if (!last.updatedAt) last.updatedAt = hlDateM[1];
        }
        mode = "none";
        continue;
      }
      if (trimmed.startsWith("### ")) {
        chapter = trimmed.replace(/^###\s+/, "").trim();
        mode = "none";
        continue;
      }

      // 划线块 (> ...)
      if (trimmed.startsWith(">")) {
        const qText = trimmed.replace(/^>\s*/, "").trim();
        if (!qText || (qText.includes("本书仅包含") && qText.includes("位置书签"))) {
          mode = "none";
          continue;
        }
        if (mode === "quote" && parsedNotes.length > 0) {
          parsedNotes[parsedNotes.length - 1].quote += "\n" + qText;
        } else {
          const id = `${title}::sum::${noteSeq++}`;
          parsedNotes.push({
            id,
            book: title,
            chapter,
            quote: qText,
            thought: "",
            _trashed: isBookDeleted || deletedNotes.includes(id)
          });
          mode = "quote";
        }
        continue;
      }

      // 划线想法 / 想法（保留精确时间）
      const thoughtM = trimmed.match(/^-\s+\*\*(?:划线想法|想法)\*\*（([^）]*)）[:：]\s*(.*)$/);
      if (thoughtM) {
        const tMeta = (thoughtM[1] || "").trim();
        const tDateM = tMeta.match(/(\d{4}-\d{2}-\d{2}(?:\s+\d{2}:\d{2})?)/);
        const tText = thoughtM[2].trim();
        if (parsedNotes.length > 0) {
          const last = parsedNotes[parsedNotes.length - 1];
          if (tText) {
            last.thought = last.thought ? last.thought + "\n" + tText : tText;
          }
          if (tDateM) {
            last.thoughtCreatedAt = tDateM[1];
            last.updatedAt = tDateM[1];
          }
          mode = "thought";
        }
        continue;
      }

      // 整本书评 / 章节点评（跳过没有文字内容的读完打卡）
      const reviewM = trimmed.match(/^-\s+\*\*(整本书评|章节点评)\*\*(?:（[^）]*）)*[:：]\s*(.+)$/);
      if (reviewM) {
        const rType = reviewM[1];
        const rText = reviewM[2].trim();
        if (rText) {
          const id = `${title}::sum::${noteSeq++}`;
          parsedNotes.push({
            id,
            book: title,
            chapter: chapter || rType,
            quote: `【${rType}】${rText}`,
            thought: "",
            _trashed: isBookDeleted || deletedNotes.includes(id)
          });
          mode = "quote";
        }
        continue;
      }
      if (/^-\s+\*\*读完打卡\*\*/.test(trimmed)) {
        mode = "none";
        continue;
      }

      // 多行想法或书评的续行
      if (mode === "thought" && parsedNotes.length > 0) {
        const last = parsedNotes[parsedNotes.length - 1];
        last.thought = last.thought ? last.thought + "\n" + trimmed : trimmed;
      } else if (mode === "quote" && parsedNotes.length > 0) {
        parsedNotes[parsedNotes.length - 1].quote += "\n" + trimmed;
      }
    }

    results.push({
      book,
      isBookDeleted,
      activeNotes: parsedNotes.filter((n) => !n._trashed).map(({ _trashed, ...n }) => n),
      trashedNotes: parsedNotes.filter((n) => n._trashed).map(({ _trashed, ...n }) => n)
    });
  }
  return results;
}

async function extractMdFromZip(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const view = new DataView(arrayBuffer);
  const decoder = new TextDecoder("utf-8");

  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd === -1) throw new Error("无效的 ZIP 文件");

  const cdCount = view.getUint16(eocd + 10, true);
  let offset = view.getUint32(eocd + 16, true);
  const results = [];

  for (let i = 0; i < cdCount; i++) {
    if (view.getUint32(offset, true) !== 0x02014b50) break;
    const method = view.getUint16(offset + 10, true);
    const compSize = view.getUint32(offset + 20, true);
    const nameLen = view.getUint16(offset + 28, true);
    const extraLen = view.getUint16(offset + 30, true);
    const commentLen = view.getUint16(offset + 32, true);
    const localOffset = view.getUint32(offset + 42, true);
    const filename = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLen));
    offset += 46 + nameLen + extraLen + commentLen;

    if (!filename.toLowerCase().endsWith(".md")) continue;
    const lNameLen = view.getUint16(localOffset + 26, true);
    const lExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const compData = bytes.subarray(dataStart, dataStart + compSize);

    let text = "";
    if (method === 0) {
      text = decoder.decode(compData);
    } else if (method === 8) {
      const ds = new DecompressionStream("deflate-raw");
      text = await new Response(new Blob([compData]).stream().pipeThrough(ds)).text();
    }
    if (text) results.push({ filename, text });
  }
  return results;
}

async function handleImport(event) {
  const files = Array.from(event.target.files || []);
  if (!files.length) return;

  if (files.length === 1 && files[0].name.toLowerCase().endsWith(".json")) {
    try {
      const fileName = files[0].name;
      const data = JSON.parse(await files[0].text());
      event.target.value = "";
      if (typeof restoreJsonBackupWithConfirm === "function") {
        restoreJsonBackupWithConfirm(data, fileName);
      } else {
        showToast("备份模块未就绪，请刷新页面重试");
      }
      return;
    } catch (err) {
      showToast("备份文件解析失败，请检查 JSON 文件是否完整");
      event.target.value = "";
      return;
    }
  }

  const incomingBooks = [];
  const incomingNotes = [];

  const collectParsed = (res) => {
    if (!res) return;
    if (res.isBookDeleted) {
      upsertTrashBook(res.book);
      res.trashedNotes.forEach((n) => upsertTrashNote(n));
    } else {
      incomingBooks.push(res.book);
      incomingNotes.push(...res.activeNotes);
      res.trashedNotes.forEach((n) => upsertTrashNote(n));
    }
  };

  const processMarkdownText = (filename, text) => {
    if (isSummaryFormatMarkdown(text)) {
      const list = parseSummaryMarkdown(text);
      list.forEach((res) => collectParsed(res));
    } else {
      collectParsed(parseMarkdownBook(filename, text));
    }
  };

  for (const file of files) {
    if (file.name.toLowerCase().endsWith(".zip")) {
      const entries = await extractMdFromZip(await file.arrayBuffer());
      entries.forEach(({ filename, text }) => processMarkdownText(filename, text));
    } else if (file.name.toLowerCase().endsWith(".md")) {
      processMarkdownText(file.name, await file.text());
    }
  }

  // 若已加载 sync-and-backup.js，直接复用统一增量合并 + 变更清单报告
  if (typeof mergeIncrementalBooksAndNotes === "function") {
    const merged = mergeIncrementalBooksAndNotes(incomingBooks, incomingNotes);
    migrateZettelsToV24Compass(true);
    ensureTimestampsAll();
    applyPrefilledCatalog();
    saveAll();
    scheduleFirstDayAutoSnapshot();
    updateSummary();
    pickFiveNotes();
    renderShelf();
    renderBooks();
    renderVault();
    if (typeof renderTrash === "function") renderTrash();
    const detailEl = document.getElementById("shelfDetailView");
    const detailHeader = document.getElementById("detailBookHeader");
    if (detailEl && !detailEl.classList.contains("hidden") && detailHeader && detailHeader.dataset.title && typeof openBookDetail === "function") {
      openBookDetail(detailHeader.dataset.title, typeof bookDetailReturnContext !== "undefined" ? bookDetailReturnContext : null);
    }
    event.target.value = "";
    const msgParts = [`新增 ${merged.addedBookCount} 本书`];
    if (merged.enrichedBookCount > 0) msgParts.push(`补全 ${merged.enrichedBookCount} 本已有书信息`);
    msgParts.push(`新增 ${merged.addedNoteCount} 条笔记`);
    if (merged.enrichedNoteCount > 0) msgParts.push(`补全 ${merged.enrichedNoteCount} 条想法/章节`);
    msgParts.push(`跳过 ${merged.skippedDupNotes} 条重复`);
    showToast(`导入完成：${msgParts.join("，")}`);
    if (typeof recordAndShowImportDiffReport === "function") {
      recordAndShowImportDiffReport({
        source: "文件导入 (.zip / .md)",
        bookDiffs: merged.bookDiffs || [],
        noteDiffs: merged.noteDiffs || []
      }, true);
    }
    return;
  }

  // 1. 增量合并书籍：保留已有内容与编辑记录，同时为已有书籍补齐之前缺失的字段（封面、开读/读完时间、ISBN、链接、更长阅读时长、进度等）
  let addedBookCount = 0;
  let enrichedBookCount = 0;
  const existingByTitle = new Map();
  const existingByNormTitle = new Map();
  const existingByUrl = new Map();

  const indexBook = (b) => {
    if (!b) return;
    if (b.title) {
      existingByTitle.set(b.title, b);
      existingByNormTitle.set(normalizeForDedup(b.title), b);
    }
    if (b.origTitle) {
      existingByTitle.set(b.origTitle, b);
      existingByNormTitle.set(normalizeForDedup(b.origTitle), b);
    }
    if (b.wereadUrl) {
      existingByUrl.set(b.wereadUrl.trim(), b);
    }
  };
  books.forEach(indexBook);

  incomingBooks.forEach((nb) => {
    const exist =
      existingByTitle.get(nb.title) ||
      (nb.wereadUrl && existingByUrl.get(nb.wereadUrl.trim())) ||
      existingByNormTitle.get(normalizeForDedup(nb.title));

    if (exist) {
      if (nb.title && nb.title !== exist.title) existingByTitle.set(nb.title, exist);
      const isMod = modifiedBooks.includes(exist.title) || (exist.origTitle && modifiedBooks.includes(exist.origTitle));
      let changed = false;

      // 之前为空/缺失的字段：即使该书曾编辑过，也自动补齐（不覆盖已有内容）
      if (!(exist.author || "").trim() && nb.author) { exist.author = nb.author; changed = true; }
      if (!(exist.category || "").trim() && nb.category) { exist.category = nb.category; changed = true; }
      if (!(exist.coverUrl || "").trim() && nb.coverUrl) { exist.coverUrl = nb.coverUrl; changed = true; }
      if (!(exist.isbn || "").trim() && nb.isbn) { exist.isbn = nb.isbn; changed = true; }
      if (!(exist.wereadUrl || "").trim() && nb.wereadUrl) {
        exist.wereadUrl = nb.wereadUrl;
        existingByUrl.set(nb.wereadUrl.trim(), exist);
        changed = true;
      }
      if (!(exist.startDate || "").trim() && nb.startDate) { exist.startDate = nb.startDate; changed = true; }
      if (!(exist.finishDate || "").trim() && nb.finishDate) {
        exist.finishDate = nb.finishDate;
        if (!isMod) exist.status = "读完";
        changed = true;
      }

      // 未手动锁定状态/时长的书籍，同步更新更高的阅读时长与读完状态
      if (!isMod) {
        if (exist.status !== "读完" && nb.status === "读完") {
          exist.status = "读完";
          changed = true;
        }
        if ((nb.durationMins || 0) > (exist.durationMins || 0)) {
          exist.duration = nb.duration;
          exist.durationMins = nb.durationMins;
          changed = true;
        }
      }

      // 补齐导入文件自带的全书字数（不覆盖已有字数）
      if (nb.importedWords !== undefined && nb.importedWords !== "") {
        bookEdits[exist.title] = bookEdits[exist.title] || { words: "", douban: "", myScore: "" };
        if (bookEdits[exist.title].words === "" || bookEdits[exist.title].words === undefined) {
          bookEdits[exist.title].words = nb.importedWords;
          changed = true;
        }
      }

      // 补齐或推进官方阅读进度百分比；已读完（含手动标记读完）始终锁定 100%，再次导入不改变
      const existingEdit = bookEdits[exist.title];
      if (exist.status === "读完" || (existingEdit && existingEdit.manualFinished)) {
        exist.status = "读完";
        bookEdits[exist.title] = bookEdits[exist.title] || { words: "", douban: "", myScore: "" };
        if (bookEdits[exist.title].progress !== "100") {
          bookEdits[exist.title].progress = "100";
        }
      } else if (nb.importedProgress !== undefined && nb.importedProgress !== "") {
        bookEdits[exist.title] = bookEdits[exist.title] || { words: "", douban: "", myScore: "" };
        const curProg = Number(bookEdits[exist.title].progress || 0);
        const newProg = Number(nb.importedProgress || 0);
        if (!bookEdits[exist.title].progress || (!isMod && newProg > curProg)) {
          bookEdits[exist.title].progress = String(nb.importedProgress);
          changed = true;
        }
      }

      if (changed) enrichedBookCount++;
    } else if (!modifiedBooks.includes(nb.title)) {
      const { importedProgress, importedWords, ...cleanBook } = nb;
      books.push(cleanBook);
      indexBook(cleanBook);
      if (importedWords !== undefined && importedWords !== "") {
        bookEdits[cleanBook.title] = bookEdits[cleanBook.title] || { words: "", douban: "", myScore: "" };
        if (bookEdits[cleanBook.title].words === "" || bookEdits[cleanBook.title].words === undefined) {
          bookEdits[cleanBook.title].words = importedWords;
        }
      }
      if (cleanBook.status === "读完") {
        bookEdits[cleanBook.title] = bookEdits[cleanBook.title] || { words: "", douban: "", myScore: "" };
        bookEdits[cleanBook.title].progress = "100";
      } else if (importedProgress !== undefined && importedProgress !== "") {
        bookEdits[cleanBook.title] = bookEdits[cleanBook.title] || { words: "", douban: "", myScore: "" };
        if (!bookEdits[cleanBook.title].progress) {
          bookEdits[cleanBook.title].progress = String(importedProgress);
        }
      }
      addedBookCount++;
    }
  });

  // 2. 增量合并笔记 + 内容指纹去重（重复笔记不重复导入，但自动补齐之前缺失的想法/章节）
  const existingNoteByFp = new Map();
  const existingNoteById = new Map();
  notes.forEach((n) => {
    existingNoteById.set(n.id, n);
    existingNoteByFp.set(makeNoteFingerprint(n.book, n.quote), n);
  });
  const trashedNoteFps = new Set();
  trashNotes.forEach((n) => {
    trashedNoteFps.add(makeNoteFingerprint(n.book, n.quote));
  });

  let addedNoteCount = 0;
  let enrichedNoteCount = 0;
  let skippedDupNotes = 0;

  incomingNotes.forEach((nn) => {
    // 如果该书已被改名或通过 URL/标准化书名合并，归到对应书名下
    const mappedBook =
      existingByTitle.get(nn.book) ||
      existingByNormTitle.get(normalizeForDedup(nn.book));
    const targetBookTitle = mappedBook ? mappedBook.title : nn.book;
    const fp = makeNoteFingerprint(targetBookTitle, nn.quote);

    if (deletedNotes.includes(nn.id) || trashedNoteFps.has(fp)) {
      skippedDupNotes++;
      return;
    }
    const existNote = existingNoteByFp.get(fp) || existingNoteById.get(nn.id);
    if (existNote) {
      let noteChanged = false;
      if (!(existNote.thought || "").trim() && (nn.thought || "").trim()) {
        existNote.thought = nn.thought;
        noteChanged = true;
      }
      if (!(existNote.chapter || "").trim() && (nn.chapter || "").trim()) {
        existNote.chapter = nn.chapter;
        noteChanged = true;
      }
      if (noteChanged) enrichedNoteCount++;
      skippedDupNotes++;
      return;
    }

    const newNote = { ...nn, book: targetBookTitle };
    notes.push(newNote);
    existingNoteById.set(newNote.id, newNote);
    existingNoteByFp.set(fp, newNote);
    addedNoteCount++;
  });

  applyPrefilledCatalog();
  saveAll();
  updateSummary();
  pickFiveNotes();
  renderShelf();
  renderBooks();
  renderVault();
  if (typeof renderTrash === "function") renderTrash();
  if (typeof selectedBook !== "undefined" && selectedBook && typeof renderBookDetail === "function") {
    renderBookDetail();
  }
  event.target.value = "";
  const msgParts = [`新增 ${addedBookCount} 本书`];
  if (enrichedBookCount > 0) msgParts.push(`补全 ${enrichedBookCount} 本已有书信息`);
  msgParts.push(`新增 ${addedNoteCount} 条笔记`);
  if (enrichedNoteCount > 0) msgParts.push(`补全 ${enrichedNoteCount} 条想法/章节`);
  msgParts.push(`跳过 ${skippedDupNotes} 条重复`);
  showToast(`导入完成：${msgParts.join("，")}`);
}

function exportFullBackup() {
  const backup = {
    app: "weread-notes-backup",
    exportedAt: new Date().toISOString(),
    books,
    notes,
    noteEdits,
    bookEdits,
    deletedBooks,
    deletedNotes,
    droppedBooks,
    customTags,
    modifiedBooks,
    modifiedNotes,
    trashBooks,
    trashNotes,
    trashZettels,
    trashMocs,
    zettelCards,
    mocCards,
    zettelDrafts,
    appPrefs,
    readingStats: typeof getWeReadReadingStats === "function" ? getWeReadReadingStats() : null
  };
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = typeof buildTimestampedBackupFilename === "function"
    ? buildTimestampedBackupFilename()
    : `weread-notes-backup_${new Date().toISOString().replace(/[:T]/g, "-").slice(0, 19)}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

const BUILTIN_SAMPLE_BOOK_TITLES = new Set([
  // 兼容旧版示例书目清理
  "老友、爱人和大麻烦：《老友记》“钱德勒”唯一亲笔自传",
  "悉达多（知书经典）",
  "1984",
  // 新版方法论官方示例书目
  "卡片笔记写作法",
  "原子习惯",
  "如何阅读一本书",
  "打造第二大脑",
  "深度工作"
]);

const CREATOR_MODE_KEY = "wr_creator_mode_v1";
const KEEP_SAMPLE_IMPORT_KEY = "wr_keep_sample_on_import_v1";
const QUICKSTART_STATE_KEY = "wr_quickstart_guide_v1";
const INAPP_DISMISS_KEY = "wr_inapp_banner_dismissed_v1";

function _makeSampleBookCoverSvg(title, subtitle, author, bg1, bg2, accent) {
  const esc = (s) => String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="360" height="500" viewBox="0 0 360 500">
    <defs>
      <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="${bg1}"/>
        <stop offset="100%" stop-color="${bg2}"/>
      </linearGradient>
    </defs>
    <rect width="360" height="500" rx="18" fill="url(#g)"/>
    <rect x="22" y="22" width="316" height="456" rx="12" fill="none" stroke="rgba(255,255,255,0.28)" stroke-width="1.5"/>
    <rect x="40" y="54" width="52" height="5" rx="2.5" fill="${accent}"/>
    <text x="40" y="92" fill="rgba(255,255,255,0.78)" font-size="16" font-family="sans-serif" letter-spacing="2">${esc(subtitle)}</text>
    <text x="40" y="176" fill="#ffffff" font-size="34" font-weight="700" font-family="sans-serif">${esc(title.slice(0, 6))}</text>
    ${title.length > 6 ? `<text x="40" y="224" fill="#ffffff" font-size="34" font-weight="700" font-family="sans-serif">${esc(title.slice(6, 12))}</text>` : ""}
    <circle cx="290" cy="340" r="56" fill="${accent}" fill-opacity="0.22"/>
    <circle cx="265" cy="368" r="32" fill="#ffffff" fill-opacity="0.12"/>
    <line x1="40" y1="402" x2="320" y2="402" stroke="rgba(255,255,255,0.25)" stroke-width="1"/>
    <text x="40" y="438" fill="rgba(255,255,255,0.9)" font-size="17" font-family="sans-serif">${esc(author)}</text>
    <text x="320" y="438" text-anchor="end" fill="rgba(255,255,255,0.62)" font-size="13" font-family="sans-serif">拾页盒 · 示例书</text>
  </svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

// ==================== 创作者模式暗门（连点设置页版本号 5 次解锁） ====================
let _verBadgeClickCount = 0;
let _verBadgeClickTimer = null;
let _verBadgeSingleOpenTimer = null;

function isCreatorModeEnabled() {
  try {
    const params = new URLSearchParams(window.location.search || "");
    if (params.get("dev") === "1" || params.get("admin") === "1") {
      safeStorage.setItem(CREATOR_MODE_KEY, "1");
      return true;
    }
    const stored = safeStorage.getItem(CREATOR_MODE_KEY);
    if (stored === "1") return true;
    if (stored === "0") return false;
    // 兼容老设备：已配置过私人云端 AI 口令或自建同步口令的创作者设备默认保持开启
    const hasPersonalSecret = Boolean(
      (window.localStorage && (window.localStorage.getItem("wr_cloud_ai_key") || window.localStorage.getItem("wr_weread_sync_token")))
    );
    if (hasPersonalSecret) {
      safeStorage.setItem(CREATOR_MODE_KEY, "1");
      return true;
    }
  } catch {}
  return false;
}

function syncCreatorModeUI() {
  const on = isCreatorModeEnabled();
  document.querySelectorAll(".creator-only-block").forEach((el) => {
    el.classList.toggle("hidden", !on);
  });
  const verBtn = document.getElementById("settingsVersionBadge");
  if (verBtn) {
    verBtn.title = on ? "创作者模式已解锁（点击看更新日志，连点5次可切换）" : "查看更新日志";
  }
}

function setCreatorMode(enabled, silent = false) {
  safeStorage.setItem(CREATOR_MODE_KEY, enabled ? "1" : "0");
  syncCreatorModeUI();
  if (!enabled && currentSettingsTab === "creator") {
    switchSettingsTab("sync", false);
    const modal = document.getElementById("settingsModal");
    if (modal) modal.dataset.mobileView = "root";
  }
  if (!silent && typeof showToast === "function") {
    showToast(enabled ? "🔓 已开启创作者模式（创作者实验室已显示）" : "👁️ 已切回普通访客视图（连点版本号 5 次可重新呼出）");
  }
}

function handleVersionBadgeClick() {
  _verBadgeClickCount += 1;
  if (_verBadgeSingleOpenTimer) {
    clearTimeout(_verBadgeSingleOpenTimer);
    _verBadgeSingleOpenTimer = null;
  }
  if (_verBadgeClickTimer) clearTimeout(_verBadgeClickTimer);
  _verBadgeClickTimer = setTimeout(() => {
    _verBadgeClickCount = 0;
  }, 2200);

  if (_verBadgeClickCount === 1) {
    _verBadgeSingleOpenTimer = setTimeout(() => {
      _verBadgeSingleOpenTimer = null;
      if (_verBadgeClickCount === 1 && typeof openChangelogModal === "function") {
        openChangelogModal();
      }
    }, 450);
    return;
  }

  const remain = 5 - _verBadgeClickCount;
  if (remain > 0 && remain <= 2) {
    if (typeof showToast === "function") showToast(`再连点 ${remain} 次切换创作者模式`, 1200);
    return;
  }

  if (_verBadgeClickCount >= 5) {
    _verBadgeClickCount = 0;
    if (_verBadgeClickTimer) { clearTimeout(_verBadgeClickTimer); _verBadgeClickTimer = null; }
    setCreatorMode(!isCreatorModeEnabled(), false);
  }
}
window.isCreatorModeEnabled = isCreatorModeEnabled;
window.syncCreatorModeUI = syncCreatorModeUI;
window.setCreatorMode = setCreatorMode;
window.handleVersionBadgeClick = handleVersionBadgeClick;

// ==================== 微信/小红书内置浏览器检测 + 7天未备份提醒 ====================
function isInAppWebViewBrowser() {
  const ua = (typeof navigator !== "undefined" ? navigator.userAgent : "") || "";
  return /MicroMessenger|Xiaohongshu|xhs|aweme|BytedanceWebview|Weibo|QQ\//i.test(ua);
}

function initInAppBrowserBanner() {
  const el = document.getElementById("inAppBrowserBanner");
  if (!el) return;
  const dismissed = safeStorage.getItem(INAPP_DISMISS_KEY) === "1";
  el.classList.toggle("hidden", dismissed || !isInAppWebViewBrowser());
}

function dismissInAppBrowserBanner() {
  safeStorage.setItem(INAPP_DISMISS_KEY, "1");
  document.getElementById("inAppBrowserBanner")?.classList.add("hidden");
}
window.isInAppWebViewBrowser = isInAppWebViewBrowser;
window.initInAppBrowserBanner = initInAppBrowserBanner;
window.dismissInAppBrowserBanner = dismissInAppBrowserBanner;

// ==================== 3 步快捷上手体验条（仅示例体验阶段展示，随时可关） ====================
function _readQuickStartState() {
  try {
    const raw = safeStorage.getItem(QUICKSTART_STATE_KEY);
    if (raw) return JSON.parse(raw);
  } catch {}
  return { dismissed: false, s1: false, s2: false, s3: false };
}

function _writeQuickStartState(st) {
  try { safeStorage.setItem(QUICKSTART_STATE_KEY, JSON.stringify(st)); } catch {}
}

function refreshQuickStartGuideUI() {
  const strip = document.getElementById("quickStartGuideStrip");
  if (!strip) return;
  const st = _readQuickStartState();
  const hasAnySample = hasSampleDataInLibrary();
  const hasRealBook = (books || []).some((b) => b && b.isSample !== true && !BUILTIN_SAMPLE_BOOK_TITLES.has(b.title));
  const shouldShow = hasAnySample && !hasRealBook && !st.dismissed;
  strip.classList.toggle("hidden", !shouldShow);
  if (!shouldShow) return;

  [1, 2, 3].forEach((n) => {
    const done = Boolean(st[`s${n}`]);
    const btn = document.getElementById(`qsStep${n}Btn`);
    const mark = document.getElementById(`qsStep${n}Mark`);
    if (btn) btn.classList.toggle("done", done);
    if (mark) mark.textContent = done ? "✓" : String(n);
  });
}

function markQuickStartStepDone(stepNum) {
  if (!hasSampleDataInLibrary()) return;
  const st = _readQuickStartState();
  if (st.dismissed || st[`s${stepNum}`]) return;
  st[`s${stepNum}`] = true;
  _writeQuickStartState(st);
  refreshQuickStartGuideUI();
  if (st.s1 && st.s2 && st.s3 && typeof showToast === "function") {
    showToast("🎉 3 步核心体验已完成！点「📥 导入我的笔记」就能开启自己的书库", 4200);
  }
}

function runQuickStartStep(stepNum) {
  if (stepNum === 1) {
    if (typeof switchTab === "function") switchTab("review");
    if (typeof switchReviewMode === "function") switchReviewMode("digest");
    showToast("👇 点卡片下方任意一个用途标签（如「💡 洞察/观点」）即可完成第 1 步");
  } else if (stepNum === 2) {
    markQuickStartStepDone(2);
    if (typeof openAnnualReportModal === "function") openAnnualReportModal("2026");
  } else if (stepNum === 3) {
    markQuickStartStepDone(3);
    if (typeof switchTab === "function") switchTab("vault");
    if (typeof switchVaultMode === "function") switchVaultMode("graph");
  }
}

function dismissQuickStartGuide() {
  const st = _readQuickStartState();
  st.dismissed = true;
  _writeQuickStartState(st);
  refreshQuickStartGuideUI();
}

function openImportForNewUser() {
  if (typeof openSettingsModal === "function") openSettingsModal("sync");
}

window.refreshQuickStartGuideUI = refreshQuickStartGuideUI;
window.markQuickStartStepDone = markQuickStartStepDone;
window.runQuickStartStep = runQuickStartStep;
window.dismissQuickStartGuide = dismissQuickStartGuide;
window.openImportForNewUser = openImportForNewUser;

// ==================== 示例数据检测、自选保留与清理 ====================
function hasSampleDataInLibrary() {
  const hasBook = (books || []).some((b) => b && (b.isSample === true || BUILTIN_SAMPLE_BOOK_TITLES.has(b.title)));
  const hasNote = (notes || []).some((n) => n && (n.isSample === true || String(n.id || "").startsWith("sample::")));
  const hasZettel = (zettelCards || []).some((z) => z && (z.isSample === true || String(z.id || "").startsWith("sample_z_")));
  const hasMoc = (mocCards || []).some((m) => m && (m.isSample === true || String(m.id || "").startsWith("sample_moc_")));
  return hasBook || hasNote || hasZettel || hasMoc;
}

function shouldKeepSampleOnImport() {
  return safeStorage.getItem(KEEP_SAMPLE_IMPORT_KEY) === "1";
}

function onKeepSampleImportPrefChange(checked) {
  safeStorage.setItem(KEEP_SAMPLE_IMPORT_KEY, checked ? "1" : "0");
  if (typeof showToast === "function") {
    showToast(checked ? "已设为：导入真实笔记时保留官方示例" : "已设为：导入真实笔记时自动清理官方示例");
  }
}

function refreshSampleKeepOptionUI() {
  const hasSample = hasSampleDataInLibrary();
  const bar = document.getElementById("sampleKeepOptionBar");
  if (bar) bar.classList.toggle("hidden", !hasSample);
  const chk = document.getElementById("keepSampleOnImportChk");
  if (chk) chk.checked = shouldKeepSampleOnImport();
  const tileBtn = document.getElementById("settingsSampleManageBtn");
  if (tileBtn) {
    tileBtn.textContent = hasSample ? "清理示例" : "载入示例";
  }
}

function manualCleanupSampleData() {
  const res = cleanupUntouchedSampleData(false, { force: true, keepSample: false });
  if (!res || (res.removedBooks === 0 && res.removedNotes === 0 && res.removedZettels === 0 && res.removedMocs === 0)) {
    showToast("当前书库中已没有未编辑的官方示例数据");
    refreshSampleKeepOptionUI();
    return;
  }
  saveAll();
  updateSummary();
  renderShelf();
  renderBooks();
  renderVault();
  pickFiveNotes();
  refreshSampleKeepOptionUI();
  refreshQuickStartGuideUI();
}

function handleSampleManageTileClick() {
  if (hasSampleDataInLibrary()) {
    manualCleanupSampleData();
  } else {
    closeSettingsModal();
    loadSampleData();
  }
}
window.hasSampleDataInLibrary = hasSampleDataInLibrary;
window.shouldKeepSampleOnImport = shouldKeepSampleOnImport;
window.onKeepSampleImportPrefChange = onKeepSampleImportPrefChange;
window.refreshSampleKeepOptionUI = refreshSampleKeepOptionUI;
window.manualCleanupSampleData = manualCleanupSampleData;
window.handleSampleManageTileClick = handleSampleManageTileClick;

function cleanupUntouchedSampleData(silent = false, opts = {}) {
  const keepPref = opts && typeof opts.keepSample === "boolean"
    ? opts.keepSample
    : (!opts?.force && shouldKeepSampleOnImport());
  if (keepPref) {
    return { removedBooks: 0, removedNotes: 0, removedZettels: 0, removedMocs: 0, keptByUser: true };
  }

  const isSampleZettel = (z) => Boolean(z && (z.isSample === true || String(z.id || "").startsWith("sample_z_")));
  const isSampleMoc = (m) => Boolean(m && (m.isSample === true || String(m.id || "").startsWith("sample_moc_")));
  const isSampleNote = (n) => Boolean(n && (n.isSample === true || String(n.id || "").startsWith("sample::")));

  // 1. 先清理未编辑过的示例主题索引卡
  const removedMocIds = [];
  const keptMocs = [];
  (mocCards || []).forEach((m) => {
    const edited = Boolean(m && m.sampleEdited === true);
    if (isSampleMoc(m) && (opts.force || !edited)) {
      removedMocIds.push(m.id);
    } else {
      keptMocs.push(m);
    }
  });

  // 2. 再清理未被真实主题卡引用且未编辑过的示例永久卡
  const referencedByRealMoc = new Set();
  keptMocs.forEach((m) => (m.cardIds || []).forEach((id) => referencedByRealMoc.add(id)));

  const removedZettelIds = [];
  const keptZettels = [];
  (zettelCards || []).forEach((z) => {
    const edited = Boolean(z && z.sampleEdited === true);
    if (isSampleZettel(z) && (opts.force || (!edited && !referencedByRealMoc.has(z.id)))) {
      removedZettelIds.push(z.id);
    } else {
      keptZettels.push(z);
    }
  });

  // 3. 收集仍然存活的卡片所引用的书摘 ID
  const linkedNoteIds = new Set();
  keptZettels.forEach((z) => {
    (z.sourceNoteIds || []).forEach((id) => linkedNoteIds.add(id));
    (z.links || []).forEach((id) => linkedNoteIds.add(id));
  });
  keptMocs.forEach((m) => {
    (m.cardIds || []).forEach((id) => linkedNoteIds.add(id));
  });

  const isSampleNoteEdited = (n) => {
    if (!n) return true;
    if (opts.force) return false;
    if (modifiedNotes.includes(n.id)) return true;
    if (linkedNoteIds.has(n.id)) return true;
    const ne = noteEdits[n.id];
    if (ne && ne.isSampleDefault !== true && ((Array.isArray(ne.tags) && ne.tags.length > 0) || (ne.extra && ne.extra.trim() !== ""))) {
      return true;
    }
    return false;
  };

  const booksWithSampleNotes = new Set(notes.filter(isSampleNote).map((n) => n.book));
  const removedNoteIds = [];
  const keptNotes = [];
  notes.forEach((n) => {
    if (isSampleNote(n) && !isSampleNoteEdited(n)) {
      removedNoteIds.push(n.id);
    } else {
      keptNotes.push(n);
    }
  });

  const survivingNoteBooks = new Set(keptNotes.map((n) => n.book));
  const isSampleBook = (b) => Boolean(
    b && (b.isSample === true || (BUILTIN_SAMPLE_BOOK_TITLES.has(b.title) && booksWithSampleNotes.has(b.title)))
  );
  const isSampleBookEdited = (b) => {
    if (!b) return true;
    if (opts.force) return false;
    if (modifiedBooks.includes(b.title)) return true;
    if (survivingNoteBooks.has(b.title)) return true;
    const be = bookEdits[b.title];
    if (be && be.isSampleDefault !== true && ((be.myScore !== undefined && String(be.myScore).trim() !== "") || (be.review && be.review.trim() !== "") || be.customCover)) {
      return true;
    }
    return false;
  };

  const removedBookTitles = [];
  const keptBooks = [];
  books.forEach((b) => {
    if (isSampleBook(b) && !isSampleBookEdited(b)) {
      removedBookTitles.push(b.title);
    } else {
      keptBooks.push(b);
    }
  });

  if (!removedBookTitles.length && !removedNoteIds.length && !removedZettelIds.length && !removedMocIds.length) {
    return { removedBooks: 0, removedNotes: 0, removedZettels: 0, removedMocs: 0 };
  }

  mocCards = keptMocs;
  zettelCards = keptZettels;
  notes = keptNotes;
  books = keptBooks;
  removedNoteIds.forEach((id) => { delete noteEdits[id]; });
  removedBookTitles.forEach((t) => {
    delete bookEdits[t];
    const dIdx = droppedBooks.indexOf(t);
    if (dIdx !== -1) droppedBooks.splice(dIdx, 1);
  });

  if (!silent && typeof showToast === "function") {
    const parts = [];
    if (removedBookTitles.length) parts.push(`${removedBookTitles.length} 本示例书`);
    if (removedZettelIds.length) parts.push(`${removedZettelIds.length} 张示例卡`);
    if (removedMocIds.length) parts.push(`${removedMocIds.length} 个示例主题`);
    showToast(`🧹 已清理官方示例：${parts.join("、") || "已清空"}`);
  }
  return {
    removedBooks: removedBookTitles.length,
    removedNotes: removedNoteIds.length,
    removedZettels: removedZettelIds.length,
    removedMocs: removedMocIds.length
  };
}
window.cleanupUntouchedSampleData = cleanupUntouchedSampleData;

function loadSampleData() {
  const ts = nowStamp();
  const sampleBooks = [
    {
      title: "卡片笔记写作法",
      author: "[德]申克·阿伦斯",
      category: "笔记管理",
      status: "读完",
      duration: "4时20分",
      durationMins: 260,
      words: 14.5,
      progress: 100,
      startDate: "2026-03-04",
      finishDate: "2026-03-18",
      coverUrl: _makeSampleBookCoverSvg("卡片笔记写作法", "ZETTELKASTEN", "申克·阿伦斯", "#1e3a8a", "#312e81", "#60a5fa"),
      isSample: true
    },
    {
      title: "原子习惯",
      author: "[美]詹姆斯·克利尔",
      category: "习惯养成",
      status: "读完",
      duration: "3时50分",
      durationMins: 230,
      words: 16.0,
      progress: 100,
      startDate: "2026-05-06",
      finishDate: "2026-05-22",
      coverUrl: _makeSampleBookCoverSvg("原子习惯", "ATOMIC HABITS", "詹姆斯·克利尔", "#065f46", "#064e3b", "#34d399"),
      isSample: true
    },
    {
      title: "如何阅读一本书",
      author: "[美]莫提默·艾德勒",
      category: "阅读方法",
      status: "读完",
      duration: "5时45分",
      durationMins: 345,
      words: 28.0,
      progress: 100,
      startDate: "2026-07-20",
      finishDate: "2026-08-14",
      coverUrl: _makeSampleBookCoverSvg("如何阅读一本书", "HOW TO READ", "莫提默·艾德勒", "#9a3412", "#7c2d12", "#fbbf24"),
      isSample: true
    },
    {
      title: "打造第二大脑",
      author: "[美]蒂亚戈·福特",
      category: "知识管理",
      status: "读完",
      duration: "3时30分",
      durationMins: 210,
      words: 15.2,
      progress: 100,
      startDate: "2026-09-26",
      finishDate: "2026-10-09",
      coverUrl: _makeSampleBookCoverSvg("打造第二大脑", "SECOND BRAIN", "蒂亚戈·福特", "#4c1d95", "#3b0764", "#c084fc"),
      isSample: true
    },
    {
      title: "深度工作",
      author: "[美]卡尔·纽波特",
      category: "专注与效率",
      status: "在读",
      duration: "2时40分",
      durationMins: 160,
      words: 17.0,
      progress: 65,
      startDate: "2026-12-02",
      finishDate: "",
      coverUrl: _makeSampleBookCoverSvg("深度工作", "DEEP WORK", "卡尔·纽波特", "#1e293b", "#0f172a", "#38bdf8"),
      isSample: true
    }
  ];

  const sampleNotes = [
    // 前 5 条已分流并作为下方 5 张示例永久卡的来源书摘
    {
      id: "sample::1",
      book: "卡片笔记写作法",
      chapter: "第 2 章 · 写下永久笔记",
      quote: "笔记的价值不在于你囤了多少条摘抄，而在于你用自己的语言把观点写清，并让它与过去的思考建立连接。",
      thought: "这正是用卡片盒替代纯高亮列表的原因：每张卡片只讲清一个核心念头。",
      createdAt: "2026-03-10 21:15",
      isSample: true
    },
    {
      id: "sample::2",
      book: "原子习惯",
      chapter: "第 11 章 · 慢步前行但绝不后退",
      quote: "把好习惯的启动动作缩小到两分钟以内，减少环境阻力，比每天靠意志力硬扛有效得多。",
      thought: "对应到读书复盘：每天只消化 3～5 条书摘，轻松无压力反而能坚持一整年。",
      createdAt: "2026-05-14 08:40",
      isSample: true
    },
    {
      id: "sample::3",
      book: "如何阅读一本书",
      chapter: "第 5 章 · 如何做一个自我要求的读者",
      quote: "主动阅读的核心是向书本提问并在空白处作答；如果不经消化直接翻页，读过的书很快就会从记忆里蒸发。",
      thought: "只划线不整理，本质上是给自己制造了“我已经学过”的囤积幻觉。",
      createdAt: "2026-08-03 22:05",
      isSample: true
    },
    {
      id: "sample::4",
      book: "打造第二大脑",
      chapter: "第 6 章 · 渐进式总结",
      quote: "好的笔记系统应该像滤网一样逐层提纯：先收集原文，再标出重点，最后浓缩成一眼能看懂的个人摘要。",
      thought: "原始划线 → 用途标签 → 永久卡片，正好构成三层提纯漏斗。",
      createdAt: "2026-10-03 19:30",
      isSample: true
    },
    {
      id: "sample::5",
      book: "深度工作",
      chapter: "第一部分 · 理论",
      quote: "高质量的知识产出等于投入的时间乘以专注度；频繁切换注意力会留下注意力残留，打断深层思考。",
      thought: "通勤时适合刷卡打标，但把几张卡串成一篇主题思考还是需要整块安静时间。",
      createdAt: "2026-12-08 20:50",
      isSample: true
    },
    // 后 5 条故意保持未整理状态，留给新用户在「🎲 随机回顾」亲手试玩打标与提炼
    {
      id: "sample::6",
      book: "卡片笔记写作法",
      chapter: "第 8 章 · 让想法自然涌现",
      quote: "不要先空想写作大纲再去硬找素材，而是平时持续积累卡片，等某个主题下的卡片变厚时，文章结构会自然浮现。",
      thought: "主题索引（MOC）就是等卡片自然聚拢后，顺手把它们串成脉络。",
      createdAt: "2026-03-16 21:42",
      isSample: true
    },
    {
      id: "sample::7",
      book: "原子习惯",
      chapter: "第 2 章 · 身份认同塑造习惯",
      quote: "真正持久的改变来自身份认同：不是逼自己“我要去整理笔记”，而是把自己当成“会沉淀思考的阅读者”。",
      thought: "每次整理完一条书摘，都是在给新的自己投一票。",
      createdAt: "2026-05-19 22:18",
      isSample: true
    },
    {
      id: "sample::8",
      book: "如何阅读一本书",
      chapter: "第 20 章 · 主题阅读",
      quote: "最高层次的阅读是主题阅读：同时围绕同一个问题，让不同作者的观点在同一张桌子上对话与碰撞。",
      thought: "跨书双链和「⚡ 双卡碰撞」就是为了促成不同书之间的隔空对话。",
      createdAt: "2026-08-11 15:20",
      isSample: true
    },
    {
      id: "sample::9",
      book: "打造第二大脑",
      chapter: "第 1 章 · 第二大脑的起点",
      quote: "大脑天生擅长产生灵感和做判断，而不是死记硬背；把记忆交给外部可靠系统，头脑才能腾出空间去创造。",
      thought: "所有书摘存进自己的本地知识库，需要用时随时搜出来。",
      createdAt: "2026-10-06 11:10",
      isSample: true
    },
    {
      id: "sample::10",
      book: "深度工作",
      chapter: "第二部分 · 准则",
      quote: "给每一天安排固定的收尾仪式，把未完成的念头记录到靠谱的地方，休息时大脑才能真正关机。",
      thought: "睡前 5 分钟用右下角「＋ 闪念」记下当天的想法，明天再连入卡片盒。",
      createdAt: "2026-12-18 23:05",
      isSample: true
    }
  ];

  const sampleBookEdits = {
    "卡片笔记写作法": { words: "14.5", douban: "8.4", myScore: "9.2", review: "卡片盒方法的最佳入门书，核心是把划线变成可复用的永久卡片。", isSampleDefault: true },
    "原子习惯": { words: "16.0", douban: "8.3", myScore: "9.0", review: "降低行动门槛的“两分钟法则”非常实用，适合养成每天刷 5 张书摘卡的习惯。", isSampleDefault: true },
    "如何阅读一本书": { words: "28.0", douban: "8.4", myScore: "8.8", review: "主题阅读那一章最启发人——多本书围绕同一议题对话才是深度阅读。", isSampleDefault: true },
    "打造第二大脑": { words: "15.2", douban: "7.7", myScore: "8.6", review: "渐进式总结很契合电子书摘整理流程：收集 → 筛选 → 提炼 → 表达。", isSampleDefault: true },
    "深度工作": { words: "17.0", douban: "8.3", myScore: "", review: "", isSampleDefault: true }
  };

  const sampleNoteEdits = {
    "sample::1": { tags: ["方法/实践"], extra: "已提炼为 #1 概念卡", updatedAt: ts, isSampleDefault: true },
    "sample::2": { tags: ["方法/实践"], extra: "已提炼为 #2 观点卡", updatedAt: ts, isSampleDefault: true },
    "sample::3": { tags: ["洞察/观点"], extra: "已提炼为 #3 观点卡", updatedAt: ts, isSampleDefault: true },
    "sample::4": { tags: ["知识/事实"], extra: "已提炼为 #4 概念卡", updatedAt: ts, isSampleDefault: true },
    "sample::5": { tags: ["洞察/观点"], extra: "已提炼为 #5 观点卡", updatedAt: ts, isSampleDefault: true }
  };

  const sampleZettels = [
    {
      id: "sample_z_1",
      code: "1",
      parentCode: "",
      cardKind: "concept",
      title: "一卡一念：写给未来自己的永久卡片",
      body: "每张永久卡片只讲清一个独立、完整的念头：用自己的大白话写出「核心观点 + 为什么」，让它即便脱离原书上下文，半年后回看也能一秒看懂并直接复用进写作与思考中。",
      tags: ["卡片笔记", "笔记管理"],
      links: ["sample_z_4"],
      linkReasons: {
        "sample_z_4": "⬅️ 类比：都是把厚书逐层浓缩为可复用知识模块",
        "sample::1": "📊 论据：明确指出笔记价值来自重写与连接而非囤积"
      },
      sourceNoteIds: ["sample::1"],
      sourceBook: "卡片笔记写作法",
      aiDomains: ["知识管理", "学习方法"],
      aiKeywords: ["永久卡片", "原子化笔记", "知识连接"],
      isSeed: false,
      isSample: true,
      createdAt: "2026-03-18 20:00",
      updatedAt: "2026-03-18 20:00"
    },
    {
      id: "sample_z_2",
      code: "2",
      parentCode: "",
      cardKind: "insight",
      title: "复盘习惯靠“降低摩擦”，而不是靠意志力",
      body: "很多人放弃整理读书笔记，不是不想学，而是一次想整理完一整本书压力太大。把动作拆小到“每天打开随机回顾只刷 3～5 张卡、花 2 分钟打标签”，启动阻力降到零，长期复利才会发生。",
      tags: ["习惯养成", "阅读方法"],
      links: ["sample_z_3"],
      linkReasons: {
        "sample_z_3": "⬇️ 延伸：用每天 2 分钟微习惯落地主动消化，破除划线吃灰",
        "sample::2": "📊 论据：两分钟法则通过降低环境阻力建立长期行为"
      },
      sourceNoteIds: ["sample::2"],
      sourceBook: "原子习惯",
      aiDomains: ["行为心理学", "个人效能"],
      aiKeywords: ["微习惯", "降低摩擦", "长期主义"],
      isSeed: false,
      isSample: true,
      createdAt: "2026-05-22 21:10",
      updatedAt: "2026-05-22 21:10"
    },
    {
      id: "sample_z_3",
      code: "3",
      parentCode: "",
      cardKind: "insight",
      title: "只划线不整理，本质上是“囤积幻觉”",
      body: "在电子书里顺手划线只需 1 秒，大脑却会误以为已经学会了。真正把书读薄需要主动加工：删掉水句、保留启发、用自己的话重述并连到已有观点上。",
      tags: ["阅读方法", "笔记管理"],
      links: ["sample_z_1", "sample_z_2"],
      linkReasons: {
        "sample_z_1": "⬆️ 溯源：破除囤积幻觉的标准出口是把划线改写为永久卡",
        "sample_z_2": "⬇️ 延伸：靠每日随机刷 5 张卡的微习惯把整理变成日常",
        "sample::3": "📊 论据：主动阅读要求读者持续提问与消化"
      },
      sourceNoteIds: ["sample::3"],
      sourceBook: "如何阅读一本书",
      aiDomains: ["学习方法", "认知科学"],
      aiKeywords: ["主动阅读", "囤积幻觉", "内化输出"],
      isSeed: false,
      isSample: true,
      createdAt: "2026-08-14 21:30",
      updatedAt: "2026-08-14 21:30"
    },
    {
      id: "sample_z_4",
      code: "4",
      parentCode: "",
      cardKind: "concept",
      title: "渐进式总结：把厚书读薄的三层漏斗",
      body: "笔记不需要一次做到完美，而是分三层逐步提纯：第 1 层导入原始划线；第 2 层用「洞察/方法/知识/金句」标签快速分流、把水句归入阅读随记；第 3 层仅把最精华的 10% 提炼为永久卡片。",
      tags: ["笔记管理", "知识管理"],
      links: ["sample_z_1"],
      linkReasons: {
        "sample_z_1": "⬅️ 类比：与卢曼卡片盒的“闪念→文献→永久卡”异曲同工",
        "sample::4": "📊 论据：逐层过滤让高价值信息自然浮到顶层"
      },
      sourceNoteIds: ["sample::4"],
      sourceBook: "打造第二大脑",
      aiDomains: ["知识管理", "信息架构"],
      aiKeywords: ["渐进式总结", "信息提纯", "第二大脑"],
      isSeed: false,
      isSample: true,
      createdAt: "2026-10-09 20:45",
      updatedAt: "2026-10-09 20:45"
    },
    {
      id: "sample_z_5",
      code: "5",
      parentCode: "",
      cardKind: "insight",
      title: "碎片时间刷卡分流，整块时间深度织网",
      body: "笔记整理不是非黑即白：通勤和排队时的 3 分钟碎片时间，非常适合刷随机回顾、听书摘语音和打标签；但把几张跨书观点卡连成主题脉络，仍需要每周留出 30 分钟不受打扰的深度时间。",
      tags: ["习惯养成", "知识管理"],
      links: ["sample_z_2", "sample_z_4"],
      linkReasons: {
        "sample_z_2": "➡️ 碰撞：微习惯解决启动和分流，但深度串联仍离不开整块专注时间",
        "sample_z_4": "⬆️ 溯源：不同提纯阶段对应不同的注意力深度要求",
        "sample::5": "📊 论据：注意力残留会显著拉低深度思考质量"
      },
      sourceNoteIds: ["sample::5"],
      sourceBook: "深度工作",
      aiDomains: ["时间管理", "认知科学"],
      aiKeywords: ["深度工作", "碎片时间", "注意力管理"],
      isSeed: false,
      isSample: true,
      createdAt: "2026-12-10 21:20",
      updatedAt: "2026-12-10 21:20"
    }
  ];

  const sampleMocs = [
    {
      id: "sample_moc_1",
      title: "让读书划线不再吃灰的实战闭环",
      desc: "一条完整的电子书消化流水线：破除只划不看的囤积幻觉 → 用三层漏斗筛选 → 写成一卡一念的永久卡片。",
      cardIds: ["sample_z_3", "sample_z_1", "sample_z_4"],
      isSample: true,
      createdAt: "2026-10-12 20:00",
      updatedAt: "2026-10-12 20:00"
    },
    {
      id: "sample_moc_2",
      title: "微习惯与深度思考的平衡术",
      desc: "示范同一张卡片如何跨主题复用：日常用 2 分钟微习惯降阻力，周末用 30 分钟整块专注把零散卡片织成网。",
      cardIds: ["sample_z_2", "sample_z_5", "sample_z_3"],
      isSample: true,
      createdAt: "2026-12-12 20:30",
      updatedAt: "2026-12-12 20:30"
    }
  ];

  // 追加（不覆盖已有真实书目，同时去重）
  const existBookSet = new Set((books || []).map((b) => b.title));
  sampleBooks.forEach((b) => {
    if (!existBookSet.has(b.title) && !deletedBooks.includes(b.title)) {
      books.push(b);
    }
  });
  Object.entries(sampleBookEdits).forEach(([title, ed]) => {
    if (!bookEdits[title]) bookEdits[title] = { ...ed };
  });

  const existNoteSet = new Set((notes || []).map((n) => n.id));
  sampleNotes.forEach((n) => {
    if (!existNoteSet.has(n.id) && !deletedBooks.includes(n.book) && !deletedNotes.includes(n.id)) {
      notes.push(n);
    }
  });
  Object.entries(sampleNoteEdits).forEach(([nid, ed]) => {
    if (!noteEdits[nid]) noteEdits[nid] = { ...ed };
  });

  const existZettelSet = new Set((zettelCards || []).map((z) => z.id));
  sampleZettels.forEach((z) => {
    if (!existZettelSet.has(z.id)) zettelCards.push(z);
  });

  const existMocSet = new Set((mocCards || []).map((m) => m.id));
  sampleMocs.forEach((m) => {
    if (!existMocSet.has(m.id)) mocCards.push(m);
  });

  // 重置 3 步体验条为未关闭状态，便于新用户跟着体验
  _writeQuickStartState({ dismissed: false, s1: false, s2: false, s3: false });

  applyPrefilledCatalog();
  syncVaultTagOptions();
  saveAll();
  updateZettelBadge();
  updateMocBadge();
  updateSummary();
  pickFiveNotes();
  renderShelf();
  renderBooks();
  renderVault();
  refreshQuickStartGuideUI();
  refreshSampleKeepOptionUI();
  if (typeof showToast === "function") {
    showToast("🧪 已载入 5 本官方示例书、5 张互链永久卡与 2 个主题索引，跟着顶部 3 步体验吧！");
  }
}

function updateSummary() {
  if (typeof updateEmptyWelcomeCard === 'function') updateEmptyWelcomeCard();
  const active = getActiveBooks();
  const finished = active.filter((b) => b.status === "读完").length;
  const reading = active.length - finished;
  const droppedCount = books.length - active.length;
  document.getElementById("dataSummary").textContent = books.length
    ? `书单 ${active.length} 本（读完 ${finished} · 在读 ${reading}${droppedCount ? ` · 已弃读 ${droppedCount}` : ""}），共 ${notes.length} 条划线笔记`
    : "仅导入阅读超过 10 分钟或已读完的书籍";

  const stB = document.getElementById("settingsStatBooks");
  const stN = document.getElementById("settingsStatNotes");
  const stZ = document.getElementById("settingsStatZettels");
  if (stB) stB.textContent = String(active.length);
  if (stN) stN.textContent = String(notes.length);
  if (stZ) stZ.textContent = String((typeof zettelCards !== "undefined" ? zettelCards.length : 0));

  const droppedCountNow = books.filter((b) => isDropped(b)).length;
  const delBookTitles = new Set(trashBooks.map((b) => b.title));
  const standaloneDelNotes = trashNotes.filter((n) => !delBookTitles.has(n.book)).length;
  const trashZCount = Array.isArray(trashZettels) ? trashZettels.length : 0;
  const trashMCount = Array.isArray(trashMocs) ? trashMocs.length : 0;
  const totalTrash = droppedCountNow + trashBooks.length + standaloneDelNotes + trashZCount + trashMCount;
  const badgeEl = document.getElementById("trashBadgeCount");
  if (badgeEl) badgeEl.textContent = totalTrash > 0 ? `(${totalTrash})` : "";

  const delEl = document.getElementById("deletedSummary");
  const parts = [];
  if (totalTrash > 0) {
    const tParts = [];
    if (trashZCount) tParts.push(`${trashZCount} 张永久卡`);
    if (trashMCount) tParts.push(`${trashMCount} 个主题索引`);
    if (droppedCountNow) tParts.push(`${droppedCountNow} 本弃读`);
    if (trashBooks.length) tParts.push(`${trashBooks.length} 本已删书`);
    if (standaloneDelNotes) tParts.push(`${standaloneDelNotes} 条已删笔记`);
    parts.push(`回收站内有 ${tParts.join(" · ")} <button class="secondary" style="padding:2px 8px; font-size:12px;" onclick="openTrashModal()">打开回收站恢复</button>`);
  }
  if (modifiedBooks.length || modifiedNotes.length) {
    parts.push(`已保护 ${modifiedBooks.length} 本已编辑书籍 · ${modifiedNotes.length} 条已编辑笔记（重导入不覆盖）`);
  }
  delEl.innerHTML = parts.join(" &nbsp;|&nbsp; ");
}

// --- 精选有意义主题词库 + 标签加权 + 全库轮转抽选 10 张 ---
const THEME_CONCEPTS = [
  "孤独", "自由", "爱情", "亲密关系", "婚姻", "家庭", "父母", "童年", "友谊", "陪伴",
  "痛苦", "快乐", "幸福", "焦虑", "恐惧", "愤怒", "悲伤", "嫉妒", "羞耻", "情绪",
  "自我", "意识", "潜意识", "人格", "性格", "记忆", "遗忘", "时间", "死亡", "生命",
  "意义", "灵魂", "精神", "信仰", "宗教", "上帝", "真理", "智慧", "理性", "逻辑",
  "思考", "思维", "认知", "偏见", "独立", "批判", "怀疑", "洞察", "直觉", "想象",
  "欲望", "多巴胺", "上瘾", "习惯", "自律", "拖延", "专注", "心流", "行动", "目标",
  "选择", "决策", "勇气", "坚持", "放弃", "改变", "成长", "学习", "阅读", "写作",
  "善良", "温柔", "尊重", "边界", "宽容", "理解", "共情", "信任", "真诚", "感恩",
  "社会", "历史", "文化", "权力", "政治", "文明", "制度", "道德", "正义", "尊严",
  "金钱", "财富", "复利", "效率", "工作", "职业", "成功", "失败", "命运", "梦想",
  "艺术", "文学", "小说", "诗歌", "美", "自然", "宇宙", "科学", "哲学", "心理",
  "禅", "当下", "冥想", "觉察", "平静", "接纳", "放下", "执念", "虚无", "存在",
  "创伤", "疗愈", "抑郁", "压力", "能量", "健康", "身体", "睡眠", "关系", "沟通",
  "希望", "绝望", "孤独感", "安全感", "控制", "依恋", "原生家庭", "人性", "本质", "创造",
  "耐心", "谦卑", "幽默", "悲剧", "英雄", "革命", "和平", "战争", "教育", "孩子"
];

const FUNC_CHAR_RE = /[的得地了着过是在有和与及或但而却就都也还又再很最更太不没无非未别莫要会能可该应让把被给向往从自以因所如虽仅只凡这那哪谁什怎几每各某其一二三四五六七八九十百千万个些种次条件事点上下前后左右里外中内间时分秒年月日天]/;

function extractMeaningfulKeywords(note) {
  const text = `${note.quote || ""} ${note.thought || ""} ${note.chapter || ""}`;
  const matched = new Set();

  // 1. 优先匹配精选有意义概念词库
  THEME_CONCEPTS.forEach((word) => {
    if (text.includes(word)) matched.add(word);
  });

  // 2. 如果概念词库未命中，仅提取不含虚词/助词的干净 2-3 字实词片段作为兜底
  if (matched.size === 0) {
    const segs = text.match(/[\u4e00-\u9fa5]{2,3}/g) || [];
    segs.forEach((seg) => {
      if (!FUNC_CHAR_RE.test(seg)) matched.add(seg);
    });
  }
  return matched;
}

function pickFiveNotes() {
  if (!notes.length) return;

  const filterVal = document.getElementById("reviewTagFilter")?.value || "ALL";
  const activeNotes = notes.filter((n) => !isNoteMuted(n.id));
  let pool = activeNotes;
  if (filterVal === "UNTAGGED") {
    pool = activeNotes.filter((n) => !(noteEdits[n.id]?.tags?.length));
  } else if (filterVal !== "ALL") {
    pool = activeNotes.filter((n) => (noteEdits[n.id]?.tags || []).includes(filterVal));
  }
  if (appPrefs.reviewThoughtOnly) {
    pool = pool.filter((n) => (n.thought && n.thought.trim() !== "") || (noteEdits[n.id]?.extra && noteEdits[n.id].extra.trim() !== ""));
  }

  if (!pool.length) {
    currentBatch = [];
    document.getElementById("carouselSection").classList.add("hidden");
    document.getElementById("noteEmpty").textContent = appPrefs.reviewThoughtOnly
      ? "当前筛选下暂无带个人想法的书摘，可点上方取消「💭 仅看带个人想法」查看全部。"
      : "当前标签筛选下暂无笔记，请切换筛选条件或先给笔记打标签。";
    document.getElementById("noteEmpty").classList.remove("hidden");
    document.getElementById("themeBadge").classList.add("hidden");
    return;
  }

  const bookCatMap = {};
  books.forEach((b) => { bookCatMap[b.title] = (b.category || "").split("-")[0]; });

  const seenSet = new Set(seenNoteIds);
  let unseen = pool.filter((n) => !seenSet.has(n.id));
  const targetSize = Math.min(BATCH_SIZE, pool.length);

  // 如果未看过的不足一批，重置当前池的轮转记录，保证所有笔记都能滚动到
  if (unseen.length < targetSize) {
    if (filterVal === "ALL") seenNoteIds = [];
    else {
      const poolIds = new Set(pool.map((n) => n.id));
      seenNoteIds = seenNoteIds.filter((id) => !poolIds.has(id));
    }
    unseen = [...pool];
  }

  // 整理状态权重：未整理（尤其带个人想法）权重最高；已打标签/备注降权；已挂入/提炼进永久卡大幅降权（保留少量间隔复习概率）
  const linkedNoteIds = new Set();
  zettelCards.forEach((z) => {
    (z.sourceNoteIds || []).forEach((id) => linkedNoteIds.add(id));
    (z.links || []).forEach((id) => linkedNoteIds.add(id));
  });
  const topFunnelTag = (getVisiblePurposeTags().find((t) => !t.mute) || {}).name || "洞察/观点";
  const getReviewWeight = (n) => {
    const isLinked = linkedNoteIds.has(n.id);
    const e = noteEdits[n.id];
    if (!isLinked && e && Array.isArray(e.tags) && e.tags.includes(topFunnelTag)) {
      return 12; // 漏斗高价值「洞察/观点」未转化书摘优先推到最前面
    }
    const isEdited = !!(e && ((e.tags && e.tags.length > 0) || (e.extra && e.extra.trim() !== "")));
    const hasThought = !!(n.thought && n.thought.trim() !== "");
    if (filterVal !== "ALL" && filterVal !== "UNTAGGED") {
      return isLinked ? 0.45 : (hasThought ? 1.4 : 1.0);
    }
    if (isLinked) return 0.18;
    if (isEdited) return 0.38;
    return hasThought ? 1.75 : 1.0;
  };
  const pickWeightedFrom = (arr) => {
    let total = 0;
    const weights = arr.map((n) => {
      const w = getReviewWeight(n);
      total += w;
      return w;
    });
    let r = Math.random() * total;
    for (let i = 0; i < arr.length; i++) {
      r -= weights[i];
      if (r <= 0) return arr.splice(i, 1)[0];
    }
    return arr.pop();
  };

  // 1. 按权重抽种子：优先未整理的新鲜书摘（尤其带个人想法的）
  const seed = pickWeightedFrom(unseen);

  const seedTags = new Set(noteEdits[seed.id]?.tags || []);
  const seedKeys = extractMeaningfulKeywords(seed);
  const seedCat = bookCatMap[seed.book] || "";

  // 2. 综合打分：相同标签 (+6/个) > 有意义主题词 (+3/个) > 同大类书籍 (+1)，再乘以新鲜度系数（已整理卡片降权）
  const scored = unseen.map((n) => {
    const nTags = noteEdits[n.id]?.tags || [];
    const sharedTags = nTags.filter((t) => seedTags.has(t));
    const nKeys = extractMeaningfulKeywords(n);
    const sharedKeys = [];
    seedKeys.forEach((k) => { if (nKeys.has(k)) sharedKeys.push(k); });
    const sameCat = seedCat && bookCatMap[n.book] === seedCat ? 1 : 0;
    const rawScore = sharedTags.length * 6 + sharedKeys.length * 3 + sameCat;
    const freshMul = linkedNoteIds.has(n.id) ? 0.45 : (getReviewWeight(n) < 0.6 ? 0.65 : 1.15);
    return { note: n, rawScore, score: rawScore * freshMul, sharedTags, sharedKeys };
  }).filter((x) => x.rawScore >= 3);

  scored.sort((a, b) => b.score - a.score);

  const chosen = [seed];
  const bookPickCount = { [seed.book]: 1 };
  const matchedTags = new Set();
  const matchedKeywords = new Set();

  const relatedTarget = Math.min(5, targetSize - 1);
  for (let i = 0; i < scored.length && chosen.length < 1 + relatedTarget; i++) {
    const cand = scored[i];
    const bCount = bookPickCount[cand.note.book] || 0;
    if (bCount >= 2 && unseen.length > targetSize) continue;

    chosen.push(cand.note);
    bookPickCount[cand.note.book] = bCount + 1;
    cand.sharedTags.forEach((t) => matchedTags.add(t));
    cand.sharedKeys.slice(0, 2).forEach((k) => matchedKeywords.add(k));
    const rmIdx = unseen.indexOf(cand.note);
    if (rmIdx !== -1) unseen.splice(rmIdx, 1);
  }

  // 3. 剩下的名额按新鲜度加权随机补满 10 张（已整理卡片出现概率更低）
  while (chosen.length < targetSize && unseen.length > 0) {
    chosen.push(pickWeightedFrom(unseen));
  }

  chosen.forEach((n) => {
    if (!seenNoteIds.includes(n.id)) seenNoteIds.push(n.id);
  });
  saveAll();

  currentBatch = chosen;
  currentSlideIdx = 0;

  const badge = document.getElementById("themeBadge");
  const badgeParts = [];
  if (matchedTags.size > 0) {
    badgeParts.push(`🏷️ 标签权重关联：${Array.from(matchedTags).slice(0, 3).join(" / ")}`);
  }
  if (matchedKeywords.size > 0) {
    badgeParts.push(`🔗 主题词：${Array.from(matchedKeywords).slice(0, 4).join(" / ")}`);
  }
  if (badgeParts.length > 0) {
    badge.textContent = badgeParts.join("  ·  ");
  } else {
    badge.textContent = "🎲 本组无明显重合主题，已为你纯随机漫步抽取";
  }
  badge.classList.remove("hidden");

  const seenInPool = pool.filter((n) => seenNoteIds.includes(n.id)).length;
  document.getElementById("reviewPoolInfo").textContent =
    `已轮转 ${seenInPool} / ${pool.length} 条笔记（支持 1↔${chosen.length} 循环滑动）`;

  renderCarousel();
}

let cardEditorNoteId = "";
let cardEditorTagsExpanded = false;

function highlightText(text, tokens) {
  const raw = String(text || "");
  const arr = [...new Set((Array.isArray(tokens) ? tokens : String(tokens || "").trim().toLowerCase().split(/\s+/)).filter(Boolean))]
    .sort((a, b) => b.length - a.length);
  if (!arr.length || !raw) return escapeHtml(raw);
  const escaped = arr.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const re = new RegExp(`(${escaped.join("|")})`, "gi");
  return raw.split(re).map((part, i) => (i % 2 === 1 ? `<mark class="hl-match">${escapeHtml(part)}</mark>` : escapeHtml(part))).join("");
}

let _reviewSearchTimer = null;
function scheduleReviewNoteSearch() {
  const inp = document.getElementById("reviewNoteSearch");
  const clrBtn = document.getElementById("reviewNoteSearchClear");
  if (clrBtn && inp) clrBtn.classList.toggle("hidden", !inp.value.trim());
  clearTimeout(_reviewSearchTimer);
  if (!inp || !inp.value.trim()) {
    renderReviewNoteSearch();
    return;
  }
  _reviewSearchTimer = setTimeout(renderReviewNoteSearch, 180);
}

let _vaultSearchTimer = null;
function scheduleVaultSearch() {
  clearTimeout(_vaultSearchTimer);
  _vaultSearchTimer = setTimeout(renderVault, 180);
}

function clearReviewNoteSearch() {
  const inp = document.getElementById("reviewNoteSearch");
  if (inp) inp.value = "";
  renderReviewNoteSearch();
}

function renderReviewNoteSearch() {
  const inp = document.getElementById("reviewNoteSearch");
  const box = document.getElementById("reviewNoteSearchResults");
  const clrBtn = document.getElementById("reviewNoteSearchClear");
  if (!inp || !box) return;
  const kw = inp.value.trim().toLowerCase();
  if (clrBtn) clrBtn.classList.toggle("hidden", !kw);
  if (!kw) {
    box.classList.add("hidden");
    box.replaceChildren();
    return;
  }
  const tokens = kw.split(/\s+/).filter(Boolean);
  const matches = notes.filter((n) => {
    const e = noteEdits[n.id] || { tags: [], extra: "" };
    const hay = `${n.book} ${n.chapter || ""} ${n.quote || ""} ${n.thought || ""} ${e.extra || ""} ${(e.tags || []).join(" ")}`.toLowerCase();
    return tokens.every((tk) => hay.includes(tk));
  });
  box.classList.remove("hidden");
  if (!matches.length) {
    box.innerHTML = `<div class="muted" style="padding: 6px;">没有找到包含「${escapeHtml(inp.value.trim())}」的笔记卡片。</div>`;
    return;
  }
  const shown = matches.slice(0, 30);
  box.innerHTML = `<div class="muted" style="font-size: 12px; padding: 0 2px;">找到 <b>${matches.length}</b> 条笔记${matches.length > 30 ? "（显示前 30 条，点击可编辑）" : "（点击可编辑）"}</div>` +
    shown.map((n) => {
      const e = noteEdits[n.id] || { tags: [], extra: "" };
      const tagsHtml = (e.tags || []).slice(0, 3).map((t) => `<span class="tag-btn active" style="font-size: 11px; padding: 2px 7px;">${highlightText(t, tokens)}</span>`).join(" ");
      const thSnippet = n.thought ? (n.thought.slice(0, 90) + (n.thought.length > 90 ? "…" : "")) : "";
      return `<div class="note-search-item" onclick="openNoteEditModal('${escAttr(n.id)}')">
        <div class="between" style="gap: 6px;">
          <span class="muted" style="font-weight: 600; font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">《${highlightText(n.book, tokens)}》${n.chapter ? " · " + highlightText(n.chapter, tokens) : ""}</span>
          <span class="row" style="gap: 4px; flex-shrink: 0;">
            ${renderNoteLinkedBadgeHtml(n.id)}
            ${tagsHtml}
            <button type="button" class="ghost" style="padding: 2px 6px; font-size: 11px;" onclick="event.stopPropagation();openAttachZettelModal('${escAttr(n.id)}')">📎 挂入</button>
            <button type="button" class="ghost" style="padding: 2px 6px; font-size: 11px;" onclick="event.stopPropagation();openZettelFromNote('${escAttr(n.id)}')">🧬 提炼</button>
          </span>
        </div>
        <div class="note-search-snippet">${highlightText(n.quote, tokens)}</div>
        ${thSnippet ? `<div class="muted" style="font-size: 12px; margin-top: 3px; color: #4b5563;">💭 ${highlightText(thSnippet, tokens)}</div>` : ""}
      </div>`;
    }).join("");
}

function openCardEditorModal(encodedId) {
  const id = decodeURIComponent(encodedId);
  const n = notes.find((x) => x.id === id);
  if (!n) return;
  cardEditorNoteId = id;
  cardEditorTagsExpanded = false;
  renderCardEditorModalBody();
  document.getElementById("cardEditorModal").classList.remove("hidden");
  pushNavState({ tab: currentTabName, view: "modal-card-editor" });
}

function closeCardEditorModal() {
  document.getElementById("cardEditorModal").classList.add("hidden");
  cardEditorNoteId = "";
}

function renderCardEditorModalBody() {
  const n = notes.find((x) => x.id === cardEditorNoteId);
  if (!n) { closeCardEditorModal(); return; }
  const edit = noteEdits[n.id] || { tags: [], extra: "" };

  const titleEl = document.getElementById("ceBookTitle");
  titleEl.textContent = `《${n.book}》${n.chapter ? " · " + n.chapter : ""}`;
  titleEl.onclick = () => { closeCardEditorModal(); openBookFromAnywhere(escAttr(n.book)); };

  document.getElementById("ceAttachBtn").onclick = () => openAttachZettelModal(escAttr(n.id));
  document.getElementById("ceDistillBtn").onclick = () => openZettelFromNote(escAttr(n.id));
  document.getElementById("ceEditOrigBtn").onclick = () => openNoteEditModal(escAttr(n.id));
  document.getElementById("ceDeleteBtn").onclick = () => {
    closeCardEditorModal();
    deleteNoteById(escAttr(n.id));
  };

  document.getElementById("ceQuote").textContent = n.quote;
  const thEl = document.getElementById("ceThought");
  if (n.thought) {
    thEl.textContent = `💭 当时想法：${n.thought}`;
    thEl.classList.remove("hidden");
  } else {
    thEl.classList.add("hidden");
  }

  document.getElementById("ceExtra").value = edit.extra || "";
  document.getElementById("ceSaveMsg").textContent = "";
  const blRow = document.getElementById("ceBacklinksRow");
  if (blRow) {
    const linkedZ = zettelCards.filter((z) => (z.sourceNoteIds || []).includes(n.id) || (z.links || []).includes(n.id));
    if (linkedZ.length) {
      blRow.classList.remove("hidden");
      blRow.innerHTML = `<div class="muted" style="font-size:12px;margin-bottom:4px;">🔗 关联/提炼的永久卡：</div><div class="row" style="gap:6px;">` +
        linkedZ.map((z) => `<span class="zettel-link-pill backlink" onclick="jumpToZettelCard('${escAttr(z.id)}')">🧬 ${escapeHtml(z.code)} ${escapeHtml((z.title || z.body || "").slice(0, 14))}</span>`).join("") +
        `</div>`;
    } else {
      blRow.classList.add("hidden");
      blRow.replaceChildren();
    }
  }

  const tagButtons = getVisiblePurposeTags().map((item) => {
    const active = (edit.tags || []).includes(item.name) ? "active" : "";
    const muteCls = item.mute ? "mute-tag" : "";
    return `<button type="button" class="tag-btn ${muteCls} ${active}" title="${escapeHtml(item.desc)}" onclick="toggleCardEditorTag('${encodeURIComponent(item.name)}')">${escapeHtml(item.icon)} ${escapeHtml(item.name)}</button>`;
  }).join("");
  document.getElementById("ceTagsRow").innerHTML = `<span class="muted">用途标签：</span>${tagButtons}`;
}

function toggleCardEditorTag(encodedTag) {
  if (!cardEditorNoteId) return;
  const tag = decodeURIComponent(encodedTag);
  noteEdits[cardEditorNoteId] = noteEdits[cardEditorNoteId] || { tags: [], extra: "" };
  const tags = noteEdits[cardEditorNoteId].tags || [];
  const i = tags.indexOf(tag);
  if (i === -1) tags.push(tag); else tags.splice(i, 1);
  noteEdits[cardEditorNoteId].tags = tags;
  saveAll();
  renderCardEditorModalBody();
  renderReviewNoteSearch();
  renderVault();
}

function saveCardEditorExtra() {
  if (!cardEditorNoteId) return;
  noteEdits[cardEditorNoteId] = noteEdits[cardEditorNoteId] || { tags: [], extra: "" };
  noteEdits[cardEditorNoteId].extra = document.getElementById("ceExtra").value.trim();
  saveAll();
  if (typeof queueSingleNoteEmbed === "function") {
    const noteObj = notes.find((x) => x.id === cardEditorNoteId);
    if (noteObj) queueSingleNoteEmbed(noteObj);
  }
  document.getElementById("ceSaveMsg").textContent = "已保存到整理本 ✅";
  renderReviewNoteSearch();
  renderVault();
  showToast("整理备注已保存");
}

const expandedReviewExtraIds = new Set();
function openReviewExtraBox(idx, noteId) {
  if (noteId) expandedReviewExtraIds.add(noteId);
  const promptBtn = document.getElementById(`extraPrompt-${idx}`);
  const wrap = document.getElementById(`extraWrap-${idx}`);
  if (promptBtn) promptBtn.classList.add("hidden");
  if (wrap) {
    wrap.classList.remove("hidden");
    const ta = document.getElementById(`extra-${idx}`);
    if (ta) ta.focus();
  }
}

function renderCarousel() {
  document.getElementById("noteEmpty").classList.add("hidden");
  document.getElementById("carouselSection").classList.remove("hidden");
  if (typeof renderReviewPoolKpi === "function") renderReviewPoolKpi();

  const carousel = document.getElementById("noteCarousel");
  const dots = document.getElementById("carouselDots");
  carousel.replaceChildren();
  dots.replaceChildren();

  currentBatch.forEach((note, idx) => {
    const edit = noteEdits[note.id] || { tags: [], extra: "" };
    const hasExtra = !!(edit.extra && edit.extra.trim()) || expandedReviewExtraIds.has(note.id);
    const slide = document.createElement("div");
    slide.className = "note-slide";
    slide.dataset.dblAction = "card-editor";
    slide.dataset.dblId = escAttr(note.id);

    const tagButtons = getVisiblePurposeTags().map((item) => {
      const active = (edit.tags || []).includes(item.name) ? "active" : "";
      const muteCls = item.mute ? "mute-tag" : "";
      return `<button type="button" class="tag-btn ${muteCls} ${active}" title="${escapeHtml(item.desc)}" onclick="toggleCardTag(${idx}, '${encodeURIComponent(item.name)}')">${escapeHtml(item.icon)} ${escapeHtml(item.name)}</button>`;
    }).join("");

    const thoughtHtml = note.thought
      ? `<div class="thought-box">💭 当时想法${note.thoughtCreatedAt ? `<span class="thought-time-badge">🕒 ${escapeHtml(note.thoughtCreatedAt)}</span>` : ""}：${escapeHtml(note.thought)}</div>`
      : "";
    const timeRowHtml = (note.createdAt || note.thoughtCreatedAt)
      ? `<div class="note-time-row">${note.createdAt ? `<span>🕒 划线：${escapeHtml(note.createdAt)}</span>` : ""}${note.thoughtCreatedAt && note.thoughtCreatedAt !== note.createdAt ? `<span>💭 想法：${escapeHtml(note.thoughtCreatedAt)}</span>` : ""}</div>`
      : "";

    slide.innerHTML = `
      <div class="review-slide-header">
        <span class="review-slide-source clickable-title" onclick="openBookFromAnywhere('${escAttr(note.book)}')">
          📖 ${escapeHtml(formatNoteSource(note))}
        </span>
        <div class="row" style="gap: 4px; flex-shrink: 0;">
          ${renderNoteLinkedBadgeHtml(note.id)}
        </div>
      </div>
      ${timeRowHtml}
      <div class="quote-box">${escapeHtml(note.quote)}</div>
      ${thoughtHtml}
      <div class="review-tags-row">${tagButtons}${typeof renderNoteTtsButtonHtml === "function" ? renderNoteTtsButtonHtml(note.id, "tts-push-right") : ""}</div>
      <button type="button" id="extraPrompt-${idx}" class="review-extra-prompt ${hasExtra ? "hidden" : ""}" onclick="openReviewExtraBox(${idx}, '${escAttr(note.id)}')">✏️ 补充一句现在的想法或整理备注...</button>
      <div id="extraWrap-${idx}" class="review-extra-box ${hasExtra ? "" : "hidden"}">
        <textarea id="extra-${idx}" placeholder="补充一句现在的想法或整理备注（输入完点击别处自动保存）..." onblur="saveCardExtra(${idx}, true)">${escapeHtml(edit.extra || "")}</textarea>
        <div class="between" style="gap: 8px;">
          <span class="muted" id="saveMsg-${idx}" style="font-size: 12px;"></span>
          <button type="button" class="secondary" style="padding: 5px 12px; font-size: 12.5px;" onclick="saveCardExtra(${idx})">保存备注</button>
        </div>
      </div>
      <div class="review-slide-footer">
        <button type="button" class="review-act-primary" onclick="openZettelFromNote('${escAttr(note.id)}')">🧬 提炼永久卡</button>
        <button type="button" class="review-act-secondary" onclick="openAttachZettelModal('${escAttr(note.id)}')">📎 挂入</button>
        <button type="button" class="review-act-danger" onclick="deleteNoteById('${escAttr(note.id)}')" title="删除该书摘" aria-label="删除书摘">🗑️</button>
      </div>
    `;
    carousel.appendChild(slide);

    const dot = document.createElement("div");
    dot.className = "dot" + (idx === currentSlideIdx ? " active" : "");
    dot.onclick = () => goToSlide(idx);
    dots.appendChild(dot);
  });

  // 无缝循环首尾克隆：末尾右滑到第一张、第一张左滑到末尾保持完全一致的平滑动画
  if (currentBatch.length > 1) {
    const makeClone = (node) => {
      const clone = node.cloneNode(true);
      clone.setAttribute("aria-hidden", "true");
      clone.dataset.clone = "true";
      clone.querySelectorAll("[id]").forEach((el) => el.removeAttribute("id"));
      return clone;
    };
    const firstReal = carousel.firstElementChild;
    const lastReal = carousel.lastElementChild;
    carousel.insertBefore(makeClone(lastReal), firstReal);
    carousel.appendChild(makeClone(firstReal));
  }

  carousel.ontouchstart = null;
  carousel.ontouchend = null;

  // 瞬间定位到真实卡片位置（带首尾克隆时偏移 +1）
  requestAnimationFrame(() => {
    const slideWidth = carousel.clientWidth + 12;
    const offset = currentBatch.length > 1 ? 1 : 0;
    instantJumpCarousel(carousel, (currentSlideIdx + offset) * slideWidth);
    updateSlideIndicator();
  });
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function toggleCardTag(idx, encodedTag) {
  const tag = decodeURIComponent(encodedTag);
  const note = currentBatch[idx];
  if (!note) return;
  const edit = noteEdits[note.id] || { tags: [], extra: "" };
  const extraInp = document.getElementById(`extra-${idx}`);
  if (extraInp) edit.extra = extraInp.value.trim();
  const pos = edit.tags.indexOf(tag);
  let turnedOnMute = false;
  if (pos === -1) {
    edit.tags.push(tag);
    if (tag === NOTE_MUTE_TAG) {
      turnedOnMute = true;
      showToast("已标为「🔇 阅读随记」并自动保存，切至下一张");
    }
  } else {
    edit.tags.splice(pos, 1);
  }
  const ts = nowStamp();
  edit.updatedAt = ts;
  if (edit.isSampleDefault) delete edit.isSampleDefault;
  note.updatedAt = ts;
  noteEdits[note.id] = edit;
  saveNoteEditsOnly();
  if (pos === -1) {
    recordHabitAction("note", note.id);
    if (typeof markQuickStartStepDone === "function") markQuickStartStepDone(1);
  }
  if (typeof updateMutedCountBadge === "function") updateMutedCountBadge();
  if (typeof renderReviewPoolKpi === "function") renderReviewPoolKpi();
  renderWeeklyPipeline();
  renderCarousel();
  const msgEl = document.getElementById(`saveMsg-${idx}`);
  if (msgEl) msgEl.textContent = "已自动保存 ✓";
  if (typeof updateVaultOverviewCount === "function") updateVaultOverviewCount();
  if (turnedOnMute && currentBatch.length > 1) {
    setTimeout(() => slideBy(1), 240);
  }
}

function syncVaultTagOptions() {
  const tagOptionsHtml = getVisiblePurposeTags().filter((t) => !t.mute)
    .map((t) => `<option value="${escapeHtml(t.name)}">${escapeHtml(t.icon)} ${escapeHtml(t.name)}</option>`)
    .join("");

  const sel = document.getElementById("vaultTagFilter");
  if (sel) {
    const prev = sel.value;
    sel.innerHTML = `<option value="ALL">全部已整理</option><option value="PENDING_CONVERT">⏳ 待转化为永久卡</option><option value="ZETTEL_LINKED">🧬 已关联永久卡</option>${tagOptionsHtml}<option value="NOTE_ONLY">仅含新备注</option>`;
    if (Array.from(sel.options).some((o) => o.value === prev)) sel.value = prev;
  }

  const revSel = document.getElementById("reviewTagFilter");
  if (revSel) {
    const prevR = revSel.value;
    revSel.innerHTML = `<option value="ALL">全部笔记(标签加权)</option><option value="UNTAGGED">仅未打标签</option>${tagOptionsHtml}`;
    if (Array.from(revSel.options).some((o) => o.value === prevR)) revSel.value = prevR;
  }
}

function saveCardExtra(idx, isAuto = false) {
  const note = currentBatch[idx];
  if (!note) return;
  const inp = document.getElementById(`extra-${idx}`);
  if (!inp) return;
  const val = inp.value.trim();
  const edit = noteEdits[note.id] || { tags: [], extra: "" };
  if (isAuto && edit.extra === val) return;
  edit.extra = val;
  const ts = nowStamp();
  edit.updatedAt = ts;
  note.updatedAt = ts;
  noteEdits[note.id] = edit;
  saveNoteEditsOnly();
  const msgEl = document.getElementById(`saveMsg-${idx}`);
  if (msgEl) msgEl.textContent = isAuto ? "已自动保存 ✓" : "已保存 ✅";
  if (typeof updateVaultOverviewCount === "function") updateVaultOverviewCount();
}

function goToSlide(idx) {
  const len = currentBatch.length;
  if (!len) return;
  const carousel = document.getElementById("noteCarousel");
  const slideWidth = carousel.clientWidth + 12;
  const hasClones = len > 1;
  const offset = hasClones ? 1 : 0;

  // 支持从末尾顺滑往右到“第1张克隆”，或从第1张顺滑往左到“末尾克隆”
  if (hasClones && idx === len) {
    carousel.scrollTo({ left: (len + 1) * slideWidth, behavior: "smooth" });
    currentSlideIdx = 0;
    updateSlideIndicator();
    return;
  }
  if (hasClones && idx === -1) {
    carousel.scrollTo({ left: 0, behavior: "smooth" });
    currentSlideIdx = len - 1;
    updateSlideIndicator();
    return;
  }

  const target = ((idx % len) + len) % len;
  carousel.scrollTo({ left: (target + offset) * slideWidth, behavior: "smooth" });
  currentSlideIdx = target;
  updateSlideIndicator();
}

// 无缝循环切换：1 的上一张平滑向左滑到末尾，末尾下一张平滑向右滑到 1
function slideBy(delta) {
  if (typeof stopNoteTts === "function") stopNoteTts();
  goToSlide(currentSlideIdx + delta);
}

function instantJumpCarousel(carousel, leftPx) {
  const prevBehavior = carousel.style.scrollBehavior;
  const prevSnap = carousel.style.scrollSnapType;
  carousel.style.scrollBehavior = "auto";
  carousel.style.scrollSnapType = "none";
  carousel.scrollLeft = leftPx;
  void carousel.offsetWidth;
  carousel.style.scrollBehavior = prevBehavior;
  carousel.style.scrollSnapType = prevSnap;
}

let carouselScrollTimer = null;
function onCarouselScroll() {
  const carousel = document.getElementById("noteCarousel");
  const len = currentBatch.length;
  if (!len) return;
  const slideWidth = carousel.clientWidth + 12;
  if (slideWidth <= 0) return;

  const rawIdx = Math.round(carousel.scrollLeft / slideWidth);
  const hasClones = len > 1;

  if (hasClones) {
    const realIdx = rawIdx === 0 ? len - 1 : (rawIdx === len + 1 ? 0 : rawIdx - 1);
    if (realIdx !== currentSlideIdx && realIdx >= 0 && realIdx < len) {
      if (typeof stopNoteTts === "function") stopNoteTts();
      currentSlideIdx = realIdx;
      updateSlideIndicator();
    }
    clearTimeout(carouselScrollTimer);
    carouselScrollTimer = setTimeout(() => {
      const curLeft = carousel.scrollLeft;
      const settled = Math.round(curLeft / slideWidth);
      // 仅在滑动真正停稳在克隆页时无感瞬移回真实页，绝不触发第二次动画
      if (settled === 0 && Math.abs(curLeft - 0) < 3) {
        instantJumpCarousel(carousel, len * slideWidth);
      } else if (settled === len + 1 && Math.abs(curLeft - (len + 1) * slideWidth) < 3) {
        instantJumpCarousel(carousel, 1 * slideWidth);
      }
    }, 100);
  } else {
    if (rawIdx !== currentSlideIdx && rawIdx >= 0 && rawIdx < len) {
      currentSlideIdx = rawIdx;
      updateSlideIndicator();
    }
  }
}

function updateSlideIndicator() {
  document.getElementById("slideCounter").textContent =
    `${currentSlideIdx + 1} / ${currentBatch.length}`;
  document.querySelectorAll("#carouselDots .dot").forEach((d, i) => {
    d.classList.toggle("active", i === currentSlideIdx);
  });
}

function triggerEditModalCoverUpload() {
  const input = document.getElementById("coverUploadInput");
  input.value = "";
  input.click();
}

function handleCoverUpload(event) {
  const file = event.target.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = (e) => {
    const img = new Image();
    img.onload = () => {
      const maxW = 180;
      const scale = Math.min(1, maxW / img.width);
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      editingBookCustomCover = canvas.toDataURL("image/jpeg", 0.8);
      document.getElementById("editBookCoverUrl").value = "";
      refreshEditCoverPreview();
    };
    img.src = e.target.result;
  };
  reader.readAsDataURL(file);
}

function onCoverImgError(imgEl, isLarge) {
  const cls = isLarge ? " large" : "";
  const div = document.createElement("div");
  div.className = `book-cover-fallback${cls}`;
  div.innerHTML = `<span style="font-size:${isLarge ? 22 : 18}px;">📖</span>`;
  imgEl.replaceWith(div);
}

function renderCoverHtml(book, isLarge = false, clickToOpen = false) {
  const cls = isLarge ? " large" : "";
  const src = bookEdits[book.title]?.customCover || book.coverUrl || "";
  const clickAttr = clickToOpen ? ` onclick=\"openBookFromAnywhere('${escAttr(book.title)}')\"` : "";
  if (src) {
    return `<img class="book-cover${cls}" src="${escapeHtml(src)}" alt="封面" referrerpolicy="no-referrer" loading="lazy" decoding="async"${clickAttr}
      onerror="onCoverImgError(this, ${isLarge})" />`;
  }
  return `<div class="book-cover-fallback${cls}"${clickAttr}><span style="font-size:${isLarge ? 22 : 18}px;">📖</span></div>`;
}

// --- 书籍编辑弹窗 ---
function openBookEditModal(encodedTitle, focusField = "") {
  const title = decodeURIComponent(encodedTitle);
  const b = books.find((x) => x.title === title);
  if (!b) return;
  editingBookOrigTitle = b.title;
  editingBookCustomCover = bookEdits[b.title]?.customCover || "";

  document.getElementById("editBookTitle").value = b.title || "";
  document.getElementById("editBookAuthor").value = b.author || "";
  document.getElementById("editBookCategory").value = b.category || "";
  document.getElementById("editBookStatus").value = isDropped(b) ? "弃读" : (b.status === "读完" ? "读完" : "在读");
  document.getElementById("editBookDuration").value = b.duration || "";
  document.getElementById("editBookPublisher").value = b.publisher || "";
  document.getElementById("editBookPublishTime").value = b.publishTime || "";
  document.getElementById("editBookIsbn").value = b.isbn || "";
  const wordsEl = document.getElementById("editBookWords");
  if (wordsEl) wordsEl.value = bookEdits[b.title]?.words ?? "";
  const myScoreEl = document.getElementById("editBookMyScore");
  if (myScoreEl) myScoreEl.value = bookEdits[b.title]?.myScore ?? "";
  const curDouban = bookEdits[b.title]?.douban ?? "";
  const isDbNone = isDoubanNoRating(curDouban);
  const dbInputEl = document.getElementById("editBookDouban");
  const dbNoneChk = document.getElementById("editBookDoubanNone");
  if (dbNoneChk) dbNoneChk.checked = isDbNone;
  if (dbInputEl) {
    dbInputEl.value = isDbNone ? "" : curDouban;
    dbInputEl.disabled = isDbNone;
    dbInputEl.placeholder = isDbNone ? "已标为豆瓣暂无评分" : "请输入";
  }
  document.getElementById("editBookCoverUrl").value = b.coverUrl || "";

  updateEditDateLabel();
  document.getElementById("editBookDate").value = b.status === "读完" ? (b.finishDate || "") : (b.startDate || "");
  const progInput = document.getElementById("editBookProgress");
  if (b.status === "读完") {
    progInput.value = "100";
    progInput.disabled = true;
  } else {
    const calcP = calcBookProgress(b).progress;
    progInput.value = (bookEdits[b.title]?.progress !== undefined && bookEdits[b.title]?.progress !== "")
      ? bookEdits[b.title].progress
      : (calcP !== "" ? calcP : "");
    progInput.disabled = false;
  }
  refreshEditCoverPreview();
  bookEditInitialSnap = getBookEditModalSnapshot();
  document.getElementById("bookEditModal").classList.remove("hidden");
  pushNavState({ tab: currentTabName, view: "modal-book-edit" });

  if (focusField === "douban" || focusField === "myScore") {
    const targetId = focusField === "douban" ? "editBookDouban" : "editBookMyScore";
    const targetEl = document.getElementById(targetId);
    if (targetEl && !targetEl.closest(".hidden") && !targetEl.disabled) {
      setTimeout(() => {
        try { targetEl.scrollIntoView({ behavior: "smooth", block: "center" }); } catch {}
        targetEl.focus();
        try { targetEl.select(); } catch {}
        targetEl.classList.remove("field-focus-flash");
        void targetEl.offsetWidth;
        targetEl.classList.add("field-focus-flash");
      }, 80);
    }
  }
}

function onEditBookDoubanNoneToggle() {
  const chk = document.getElementById("editBookDoubanNone");
  const inp = document.getElementById("editBookDouban");
  if (!chk || !inp) return;
  if (chk.checked) {
    inp.value = "";
    inp.disabled = true;
    inp.placeholder = "已标为豆瓣暂无评分";
  } else {
    inp.disabled = false;
    inp.placeholder = "请输入";
    inp.focus();
  }
}

function onEditBookDoubanInput() {
  const chk = document.getElementById("editBookDoubanNone");
  const inp = document.getElementById("editBookDouban");
  if (chk && inp && inp.value.trim() !== "") {
    chk.checked = false;
    inp.disabled = false;
  }
}

let bookEditInitialSnap = "";
function getBookEditModalSnapshot() {
  return JSON.stringify({
    t: document.getElementById("editBookTitle")?.value || "",
    a: document.getElementById("editBookAuthor")?.value || "",
    c: document.getElementById("editBookCategory")?.value || "",
    s: document.getElementById("editBookStatus")?.value || "",
    d: document.getElementById("editBookDuration")?.value || "",
    pub: document.getElementById("editBookPublisher")?.value || "",
    pubT: document.getElementById("editBookPublishTime")?.value || "",
    i: document.getElementById("editBookIsbn")?.value || "",
    w: document.getElementById("editBookWords")?.value || "",
    ms: document.getElementById("editBookMyScore")?.value || "",
    db: document.getElementById("editBookDouban")?.value || "",
    dbNone: Boolean(document.getElementById("editBookDoubanNone")?.checked),
    cu: document.getElementById("editBookCoverUrl")?.value || "",
    dt: document.getElementById("editBookDate")?.value || "",
    p: document.getElementById("editBookProgress")?.value || "",
    cc: editingBookCustomCover || ""
  });
}

function updateEditDateLabel() {
  const st = document.getElementById("editBookStatus").value;
  document.getElementById("editBookDateLabel").textContent = st === "读完" ? "读完时间" : "开始读的时间";
  const myScoreWrap = document.getElementById("editBookMyScoreWrap");
  if (myScoreWrap) {
    myScoreWrap.classList.toggle("hidden", st !== "读完" && st !== "弃读");
  }
  const progInput = document.getElementById("editBookProgress");
  if (progInput) {
    if (st === "读完") {
      progInput.value = "100";
      progInput.disabled = true;
    } else {
      progInput.disabled = false;
    }
  }
}

function refreshEditCoverPreview() {
  const box = document.getElementById("editBookCoverPreview");
  const urlVal = document.getElementById("editBookCoverUrl").value.trim();
  const src = editingBookCustomCover || urlVal;
  if (src) {
    box.innerHTML = `<img class="book-cover" src="${escapeHtml(src)}" referrerpolicy="no-referrer" onerror="onCoverImgError(this, false)" />`;
  } else {
    box.innerHTML = `<div class="book-cover-fallback" onclick="triggerEditModalCoverUpload()"><span>🖼️</span><span>+ 封面</span></div>`;
  }
}

function closeBookEditModal(force = false) {
  if (!force && bookEditInitialSnap && getBookEditModalSnapshot() !== bookEditInitialSnap) {
    if (appPrefs.autoSaveOnClose) {
      saveBookEditModal();
      return;
    }
    openConfirmModal(
      "未保存的修改",
      "当前书籍信息有尚未保存的修改，关闭前要保存吗？",
      () => { saveBookEditModal(); },
      "保存并关闭",
      "放弃修改",
      () => { closeBookEditModal(true); }
    );
    return;
  }
  bookEditInitialSnap = "";
  document.getElementById("bookEditModal").classList.add("hidden");
}

function saveBookEditModal() {
  const b = books.find((x) => x.title === editingBookOrigTitle);
  if (!b) return;
  const oldTitle = b.title;
  const newTitle = document.getElementById("editBookTitle").value.trim();
  if (!newTitle) { showToast("书名不能为空"); return; }

  const newStatus = document.getElementById("editBookStatus").value;
  const dateVal = document.getElementById("editBookDate").value;
  const durStr = document.getElementById("editBookDuration").value.trim();
  const coverUrlVal = document.getElementById("editBookCoverUrl").value.trim();

  // 书名变更时校验重名并同步迁移关联数据
  if (newTitle !== oldTitle) {
    if (books.some((x) => x !== b && x.title === newTitle)) {
      showToast(`书架中已存在《${newTitle}》，请换一个书名`);
      return;
    }
    notes.forEach((n) => { if (n.book === oldTitle) n.book = newTitle; });
    zettelCards.forEach((z) => { if (z.sourceBook === oldTitle) z.sourceBook = newTitle; });
    trashNotes.forEach((n) => { if (n && n.book === oldTitle) n.book = newTitle; });
    if (bookEdits[oldTitle]) {
      bookEdits[newTitle] = bookEdits[oldTitle];
      delete bookEdits[oldTitle];
    }
    const dIdx = droppedBooks.indexOf(oldTitle);
    if (dIdx !== -1) droppedBooks[dIdx] = newTitle;
  }

  if (!b.origTitle) b.origTitle = oldTitle;
  b.title = newTitle;
  b.author = document.getElementById("editBookAuthor").value.trim();
  b.category = document.getElementById("editBookCategory").value.trim();
  b.duration = durStr;
  b.durationMins = parseDurationMins(durStr);
  b.publisher = (document.getElementById("editBookPublisher")?.value || "").trim();
  b.publishTime = (document.getElementById("editBookPublishTime")?.value || "").trim();
  b.isbn = document.getElementById("editBookIsbn").value.trim();
  b.coverUrl = coverUrlVal;

  if (newStatus === "弃读") {
    b.status = "在读";
    b.startDate = dateVal;
    if (!droppedBooks.includes(newTitle)) droppedBooks.push(newTitle);
  } else {
    b.status = newStatus;
    const dropPos = droppedBooks.indexOf(newTitle);
    if (dropPos !== -1) droppedBooks.splice(dropPos, 1);
    if (newStatus === "读完") b.finishDate = dateVal;
    else b.startDate = dateVal;
  }

  bookEdits[newTitle] = bookEdits[newTitle] || { words: "", douban: "", myScore: "" };
  const rawWords = (document.getElementById("editBookWords")?.value || "").trim();
  if (rawWords === "") {
    bookEdits[newTitle].words = "";
  } else {
    const wNum = Math.max(0, Number(rawWords));
    bookEdits[newTitle].words = isNaN(wNum) ? "" : String(wNum);
  }
  if (newStatus === "读完" || newStatus === "弃读") {
    const rawMyScore = (document.getElementById("editBookMyScore")?.value || "").trim();
    const prevMyScore = String(bookEdits[newTitle].myScore ?? "").trim();
    if (rawMyScore === "") {
      bookEdits[newTitle].myScore = "";
      if (prevMyScore) bookEdits[newTitle].myScoreSource = "cleared";
    } else {
      const mNum = Math.min(10, Math.max(0, Number(rawMyScore)));
      if (!isNaN(mNum)) {
        bookEdits[newTitle].myScore = mNum.toFixed(1);
        bookEdits[newTitle].myScoreSource = "manual";
      }
    }
  }
  const isDbNoneChecked = Boolean(document.getElementById("editBookDoubanNone")?.checked);
  const rawDouban = document.getElementById("editBookDouban").value.trim();
  if (isDbNoneChecked) {
    bookEdits[newTitle].douban = DOUBAN_NO_RATING;
    bookEdits[newTitle].doubanMatchType = "manual";
  } else if (rawDouban === "") {
    bookEdits[newTitle].douban = "";
    delete bookEdits[newTitle].doubanMatchType;
  } else {
    const dNum = Math.min(10, Math.max(0, Number(rawDouban)));
    bookEdits[newTitle].douban = isNaN(dNum) ? "" : dNum.toFixed(1);
    bookEdits[newTitle].doubanMatchType = isNaN(dNum) ? "" : "manual";
  }
  const rawProg = document.getElementById("editBookProgress").value.trim();
  if (newStatus === "读完") {
    bookEdits[newTitle].progress = "100";
    bookEdits[newTitle].manualFinished = true;
  } else {
    delete bookEdits[newTitle].manualFinished;
    if (rawProg === "") {
      bookEdits[newTitle].progress = "";
    } else {
      const pNum = Math.min(100, Math.max(0, Math.round(Number(rawProg))));
      bookEdits[newTitle].progress = isNaN(pNum) ? "" : String(pNum);
    }
  }
  if (editingBookCustomCover) {
    bookEdits[newTitle].customCover = editingBookCustomCover;
  } else if (coverUrlVal) {
    delete bookEdits[newTitle].customCover;
  }

  // 标记为已修改，下次导入不被重复导入或覆盖
  [b.origTitle, oldTitle, newTitle].forEach((k) => {
    if (k && !modifiedBooks.includes(k)) modifiedBooks.push(k);
  });

  b.updatedAt = nowStamp();
  saveAll();
  closeBookEditModal(true);
  updateSummary();
  renderShelf();
  renderBooks();
  renderCarousel();
  if (!document.getElementById("shelfDetailView").classList.contains("hidden")) {
    openBookDetail(newTitle);
  }
}

function focusInputAtOffset(el, offset) {
  if (!el) return;
  requestAnimationFrame(() => {
    el.focus();
    const len = (el.value || "").length;
    const pos = typeof offset === "number" && offset >= 0 ? Math.min(offset, len) : len;
    try { el.setSelectionRange(pos, pos); } catch (e) {}
  });
}

// --- 笔记编辑弹窗 ---
let draftNoteEditTags = [];
let noteEditInitialSnap = "";

function getNoteEditSnap() {
  return JSON.stringify({
    c: (document.getElementById("editNoteChapter")?.value || "").trim(),
    q: (document.getElementById("editNoteQuote")?.value || "").trim(),
    t: (document.getElementById("editNoteThought")?.value || "").trim(),
    e: (document.getElementById("editNoteExtra")?.value || "").trim(),
    tags: draftNoteEditTags.toSorted()
  });
}

function renderEditNoteTagsRow() {
  const row = document.getElementById("editNoteTagsRow");
  if (!row) return;
  row.innerHTML = getVisiblePurposeTags().map((item) => {
    const active = draftNoteEditTags.includes(item.name) ? "active" : "";
    const muteCls = item.mute ? "mute-tag" : "";
    return `<button type="button" class="tag-btn ${muteCls} ${active}" title="${escapeHtml(item.desc)}" onclick="toggleNoteEditDraftTag('${encodeURIComponent(item.name)}')">${escapeHtml(item.icon)} ${escapeHtml(item.name)}</button>`;
  }).join("");
}

function toggleNoteEditDraftTag(encodedTag) {
  const tag = decodeURIComponent(encodedTag);
  const i = draftNoteEditTags.indexOf(tag);
  if (i === -1) draftNoteEditTags.push(tag);
  else draftNoteEditTags.splice(i, 1);
  renderEditNoteTagsRow();
  if (appPrefs.autoSaveOnClose) autoSaveNoteEditModal();
}

function openNoteEditModal(encodedId, focusField = "", caretOffset = -1) {
  const id = decodeURIComponent(encodedId);
  const n = notes.find((x) => x.id === id);
  if (!n) return;
  editingNoteId = id;
  const ne = noteEdits[id] || { tags: [], extra: "" };
  document.getElementById("editNoteChapter").value = n.chapter || "";
  document.getElementById("editNoteQuote").value = n.quote || "";
  document.getElementById("editNoteThought").value = n.thought || "";
  const extraEl = document.getElementById("editNoteExtra");
  if (extraEl) extraEl.value = ne.extra || "";
  const aiDomEl = document.getElementById("editNoteAiDomains");
  const aiKwEl = document.getElementById("editNoteAiKeywords");
  const aiBadge = document.getElementById("editNoteAiMetaBadge");
  const aiFold = document.getElementById("editNoteAiMetaFold");
  const dArr = Array.isArray(ne.aiDomains) ? ne.aiDomains : [];
  const kArr = Array.isArray(ne.aiKeywords) ? ne.aiKeywords : [];
  if (aiDomEl) aiDomEl.value = dArr.join(", ");
  if (aiKwEl) aiKwEl.value = kArr.join(", ");
  if (aiBadge) {
    aiBadge.textContent = (dArr.length || kArr.length)
      ? `（${dArr.length} 领域 · ${kArr.length} 概念词）`
      : "（平时隐藏，仅用于推荐与继承）";
  }
  if (aiFold) aiFold.open = false;
  draftNoteEditTags = [...(ne.tags || [])];
  renderEditNoteTagsRow();
  noteEditInitialSnap = getNoteEditSnap();
  document.getElementById("noteEditModal").classList.remove("hidden");
  pushNavState({ tab: currentTabName, view: "modal-note-edit" });
  if (focusField) {
    const map = { chapter: "editNoteChapter", quote: "editNoteQuote", thought: "editNoteThought", extra: "editNoteExtra" };
    focusInputAtOffset(document.getElementById(map[focusField] || "editNoteQuote"), caretOffset);
  }
}

function closeNoteEditModal(forceDiscard = false) {
  const modal = document.getElementById("noteEditModal");
  if (!modal || modal.classList.contains("hidden")) return;
  if (!forceDiscard && editingNoteId && getNoteEditSnap() !== noteEditInitialSnap) {
    if (appPrefs.autoSaveOnClose) {
      saveNoteEditModal(true);
      return;
    }
    openConfirmModal(
      "尚未保存笔记修改",
      "这条书摘有未保存的改动，是否保存后再关闭？",
      () => saveNoteEditModal(false),
      "保存并关闭",
      "放弃修改",
      () => closeNoteEditModal(true),
      "#4f46e5"
    );
    return;
  }
  modal.classList.add("hidden");
  editingNoteId = "";
}

function saveNoteEditModal(isAuto = false) {
  const n = notes.find((x) => x.id === editingNoteId);
  if (!n) return;
  const newQuote = document.getElementById("editNoteQuote").value.trim();
  if (!newQuote) { showToast("划线原文不能为空"); return; }

  n.chapter = document.getElementById("editNoteChapter").value.trim();
  n.quote = newQuote;
  n.thought = document.getElementById("editNoteThought").value.trim();
  n.updatedAt = nowStamp();
  const extraEl = document.getElementById("editNoteExtra");
  noteEdits[n.id] = noteEdits[n.id] || { tags: [], extra: "" };
  if (extraEl) noteEdits[n.id].extra = extraEl.value.trim();
  noteEdits[n.id].tags = [...draftNoteEditTags];
  noteEdits[n.id].aiTaggedAuto = false;
  const aiDomEl = document.getElementById("editNoteAiDomains");
  const aiKwEl = document.getElementById("editNoteAiKeywords");
  if (aiDomEl) noteEdits[n.id].aiDomains = parseHiddenAiTerms(aiDomEl.value, 6);
  if (aiKwEl) noteEdits[n.id].aiKeywords = parseHiddenAiTerms(aiKwEl.value, 8);

  if (!modifiedNotes.includes(n.id)) modifiedNotes.push(n.id);

  saveAll();
  noteEditInitialSnap = getNoteEditSnap();
  closeNoteEditModal(true);
  refreshAllCardViews();
  if (isAuto) showToast("已自动保存 ✓");
}

function attachZettelFromNoteEdit() {
  const id = editingNoteId;
  if (!id) return;
  saveNoteEditModal();
  openAttachZettelModal(escAttr(id));
}

function refineZettelFromNoteEdit() {
  const id = editingNoteId;
  if (!id) return;
  saveNoteEditModal();
  openZettelFromNote(escAttr(id));
}

function autoSaveNoteEditModal() {
  if (!appPrefs.autoSaveOnClose || !editingNoteId) return;
  const n = notes.find((x) => x.id === editingNoteId);
  if (!n) return;
  const newQuote = (document.getElementById("editNoteQuote")?.value || "").trim();
  if (!newQuote) return;
  n.chapter = (document.getElementById("editNoteChapter")?.value || "").trim();
  n.quote = newQuote;
  n.thought = (document.getElementById("editNoteThought")?.value || "").trim();
  const extraEl = document.getElementById("editNoteExtra");
  if (extraEl) {
    noteEdits[n.id] = noteEdits[n.id] || { tags: [], extra: "" };
    noteEdits[n.id].extra = extraEl.value.trim();
  }
  if (!modifiedNotes.includes(n.id)) modifiedNotes.push(n.id);
  saveAll();
  renderCarousel();
  renderVault();
  renderReviewNoteSearch();
  const detailHeader = document.getElementById("detailBookHeader");
  if (detailHeader && !document.getElementById("shelfDetailView").classList.contains("hidden") && detailHeader.dataset.title) {
    openBookDetail(detailHeader.dataset.title, bookDetailReturnContext);
  }
}

function autoSaveZettelOnBlur() {
  if (!appPrefs.autoSaveOnClose) { if (!editingZettelId && typeof saveZettelDraft === "function") saveZettelDraft(); return; }
  if (!editingZettelId) {
    if (typeof saveZettelDraft === "function") saveZettelDraft();
    return;
  }
  const card = zettelCards.find((c) => c.id === editingZettelId);
  if (!card) return;
  const title = (document.getElementById("zettelTitleInput")?.value || "").trim();
  const body = (document.getElementById("zettelBodyInput")?.value || "").trim();
  if (!title && !body) return;
  card.code = (document.getElementById("zettelCodeInput")?.value || "").trim() || card.code;
  card.parentCode = (document.getElementById("zettelParentSelect")?.value || "").trim();
  card.title = title;
  card.body = body;
  card.sourceBook = (document.getElementById("zettelSourceBookInput")?.value || "").trim();
  card.tags = [...draftZettelTags];
  card.links = [...draftZettelLinks];
  card.updatedAt = nowStamp();
  zettelInitialSnap = getZettelModalSnapshot();
  saveAll();
  refreshAllCardViews();
}

function autoSaveMocOnBlur() {
  if (!appPrefs.autoSaveOnClose || !editingMocId) return;
  const m = mocCards.find((x) => x.id === editingMocId);
  if (!m) return;
  const title = (document.getElementById("mocTitleInput")?.value || "").trim();
  if (!title) return;
  m.title = title;
  m.desc = (document.getElementById("mocDescInput")?.value || "").trim();
  m.cardIds = [...draftMocCardIds];
  m.updatedAt = nowStamp();
  mocInitialSnap = getMocModalSnapshot();
  saveAll();
  refreshAllCardViews();
}

function autoSaveBookReviewOnBlur(encodedTitle) {
  setTimeout(() => {
    const editor = document.getElementById("bookReviewEditor");
    if (!editor || editor.classList.contains("hidden")) return;
    const active = document.activeElement;
    if (active && editor.contains(active)) return;
    saveBookReview(encodedTitle);
  }, 120);
}

function toggleBookReviewEdit(forceShow, caretOffset = -1) {
  const disp = document.getElementById("bookReviewDisplay");
  const editor = document.getElementById("bookReviewEditor");
  const btn = document.getElementById("editReviewToggleBtn");
  if (!disp || !editor) return;
  const show = forceShow !== undefined ? forceShow : editor.classList.contains("hidden");
  editor.classList.toggle("hidden", !show);
  disp.classList.toggle("hidden", show);
  if (btn) btn.classList.toggle("hidden", show);
  if (show) {
    const ta = document.getElementById("bookReviewTextarea");
    if (ta) focusInputAtOffset(ta, caretOffset);
  }
}

function saveBookReview(encodedTitle) {
  const title = decodeURIComponent(encodedTitle);
  const ta = document.getElementById("bookReviewTextarea");
  if (!ta) return;
  const val = ta.value.trim();
  bookEdits[title] = bookEdits[title] || { words: "", douban: "", myScore: "" };
  bookEdits[title].review = val;
  const b = books.find((x) => x.title === title);
  if (b) b.updatedAt = nowStamp();
  saveAll();
  const disp = document.getElementById("bookReviewDisplay");
  if (disp) {
    disp.textContent = val || "还没有写下对这本书的评价，点击右上角「编辑评价」记录你的感受吧。";
    disp.style.color = val ? "#1f2937" : "#9ca3af";
  }
  toggleBookReviewEdit(false);
  showToast("书评已保存");
}

// --- 书架与搜索排序 ---
function toggleShelfSortDrawer() {
  const box = document.getElementById("shelfSortDrawer");
  const btn = document.getElementById("shelfSortToggleBtn");
  if (!box || !btn) return;
  const opening = box.classList.contains("hidden");
  box.classList.toggle("hidden", !opening);
  btn.classList.toggle("open", opening);
  btn.setAttribute("aria-expanded", opening ? "true" : "false");
}

let _shelfSearchTimer = null;
function onShelfSearchInput() {
  const inp = document.getElementById("shelfSearch");
  const clr = document.getElementById("shelfSearchClear");
  if (clr && inp) clr.classList.toggle("hidden", !inp.value.trim());
  clearTimeout(_shelfSearchTimer);
  if (!inp || !inp.value.trim()) {
    renderShelf();
    return;
  }
  _shelfSearchTimer = setTimeout(renderShelf, 180);
}

function clearShelfSearch() {
  const inp = document.getElementById("shelfSearch");
  if (inp) inp.value = "";
  onShelfSearchInput();
}

function canRateMyScore(b) {
  return Boolean(b) && (isDropped(b) || b.status === "读完");
}

function selectShelfStatus(val) {
  const sel = document.getElementById("shelfStatusFilter");
  if (sel) sel.value = val || "ALL";
  renderShelf();
}

function renderShelfKpi(periodAllBooks, curStatus) {
  const box = document.getElementById("shelfKpiStrip");
  if (!box) return;
  const scopeBooks = Array.isArray(periodAllBooks) ? periodAllBooks : (books || []);
  const activeBooks = scopeBooks.filter((b) => !isDropped(b));
  const doneCnt = activeBooks.filter((b) => b.status === "读完").length;
  const readingCnt = activeBooks.length - doneCnt;
  const droppedCnt = scopeBooks.length - activeBooks.length;

  const items = [
    { key: "ALL", label: "全部在架", sub: "不含弃读", count: activeBooks.length, dot: "#2563eb", active: curStatus === "ALL" },
    { key: "读完", label: "已读完", sub: "完本沉淀", count: doneCnt, dot: "#10b981", active: curStatus === "读完" },
    { key: "在读", label: "在读中", sub: "持续推进", count: readingCnt, dot: "#f59e0b", active: curStatus === "在读" },
    { key: "弃读", label: "已弃读", sub: "归档存放", count: droppedCnt, dot: "#64748b", active: curStatus === "弃读" }
  ];

  box.innerHTML = `
    <div class="vault-kpi-strip" role="region" aria-label="书架状态看板" tabindex="0">
      ${items.map((it) => `
        <button type="button" class="vault-kpi-card ${it.active ? "active" : ""}" onclick="selectShelfStatus('${it.key}')" aria-pressed="${it.active ? "true" : "false"}">
          <div class="vault-kpi-top">
            <span class="vault-kpi-dot" style="background: ${it.dot};"></span>
            <span class="vault-kpi-num">${it.count}</span>
          </div>
          <div class="vault-kpi-label">${it.label}</div>
          <div class="vault-kpi-sub">${it.sub}</div>
        </button>
      `).join("")}
    </div>
  `;
}

function markBookAsFinished(encodedTitle) {
  let title = encodedTitle || "";
  try { title = decodeURIComponent(title); } catch {}
  const b = books.find((x) => x.title === title);
  if (!b) return;
  if (!isDropped(b) && b.status === "读完" && bookEdits[b.title]?.progress === "100" && bookEdits[b.title]?.manualFinished) {
    showToast("这本书已经是已读完（进度 100%）");
    return;
  }

  b.status = "读完";
  const dropPos = droppedBooks.indexOf(b.title);
  if (dropPos !== -1) droppedBooks.splice(dropPos, 1);

  if (!(b.finishDate || "").trim()) {
    const now = new Date();
    const yyyy = now.getFullYear();
    const mm = String(now.getMonth() + 1).padStart(2, "0");
    const dd = String(now.getDate()).padStart(2, "0");
    b.finishDate = `${yyyy}-${mm}-${dd}`;
  }

  bookEdits[b.title] = bookEdits[b.title] || { words: "", douban: "", myScore: "" };
  bookEdits[b.title].progress = "100";
  bookEdits[b.title].manualFinished = true;

  [b.origTitle, b.title].forEach((k) => {
    if (k && !modifiedBooks.includes(k)) modifiedBooks.push(k);
  });
  b.updatedAt = nowStamp();

  saveAll();
  updateSummary();
  renderShelf();
  const detailView = document.getElementById("shelfDetailView");
  if (detailView && !detailView.classList.contains("hidden")) {
    openBookDetail(b.title, bookDetailReturnContext);
  }
  showToast("已标记为已读完，进度已锁定为 100% ✅");
}

// --- 评分来源（手动 / 微信自动 / 未评分）与快捷滑动评分弹窗 ---
let currentShelfScoreFilter = "ALL";
let _quickScoreState = { title: "", field: "myScore" };
let _quickScoreDialogBound = false;

function getBookMyScoreCategory(b) {
  if (!canRateMyScore(b)) return "ineligible";
  const edit = bookEdits[b.title] || {};
  const hasScore = edit.myScore !== "" && edit.myScore !== undefined && edit.myScore !== null;
  if (!hasScore) return "unrated";
  return edit.myScoreSource === "weread" ? "weread" : "manual";
}

function setShelfScoreFilter(val) {
  currentShelfScoreFilter = val || "ALL";
  renderShelf();
}

function renderShelfScoreFilterBar(statusBooks) {
  const box = document.getElementById("shelfScoreFilterBar");
  if (!box) return;
  let autoCnt = 0;
  let unratedCnt = 0;
  let missingDoubanCnt = 0;
  (statusBooks || []).forEach((b) => {
    const cat = getBookMyScoreCategory(b);
    if (cat === "weread") autoCnt++;
    else if (cat === "unrated") unratedCnt++;
    if (isMissingDouban(bookEdits[b.title]?.douban)) missingDoubanCnt++;
  });
  if (currentShelfScoreFilter === "manual" || (currentShelfScoreFilter === "weread" && autoCnt === 0)) {
    currentShelfScoreFilter = "ALL";
  }
  const items = [
    { key: "ALL", label: "全部" }
  ];
  if (autoCnt > 0) {
    items.push({ key: "weread", label: `🤖 导入自动评分 (${autoCnt})` });
  }
  items.push({ key: "unrated", label: `☆ 未评分 (${unratedCnt})` });
  items.push({ key: "missingDouban", label: `☆ 缺豆瓣 (${missingDoubanCnt})` });
  box.innerHTML = `<span class="shelf-score-filter-lbl">筛选：</span>` + items.map((it) => `
    <button type="button" class="shelf-score-filter-pill ${currentShelfScoreFilter === it.key ? "active" : ""}" onclick="setShelfScoreFilter('${it.key}')" aria-pressed="${currentShelfScoreFilter === it.key ? "true" : "false"}">${it.label}</button>
  `).join("");
}

function _bindQuickScoreDialogOnce() {
  if (_quickScoreDialogBound) return;
  const dlg = document.getElementById("quickScoreDialog");
  if (!dlg) return;
  _quickScoreDialogBound = true;

  if (typeof HTMLDialogElement !== "undefined" && !("closedBy" in HTMLDialogElement.prototype)) {
    let pressedOutside = false;
    const isOutside = (e) => {
      const r = dlg.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    dlg.addEventListener("pointerdown", (e) => { pressedOutside = isOutside(e); });
    dlg.addEventListener("pointerup", (e) => {
      if (pressedOutside && isOutside(e) && dlg.open) dlg.close();
    });
  }

  const slider = document.getElementById("quickScoreSlider");
  const section = document.getElementById("quickScoreSliderSection");
  if (slider) {
    slider.addEventListener("input", onQuickScoreSliderInput);
    slider.addEventListener("change", onQuickScoreSliderInput);
    const setDragging = (active) => {
      if (section) section.classList.toggle("is-dragging", Boolean(active));
    };
    slider.addEventListener("pointerdown", () => setDragging(true));
    slider.addEventListener("touchstart", () => setDragging(true), { passive: true });
    ["pointerup", "pointercancel", "touchend", "touchcancel", "blur"].forEach((evt) => {
      slider.addEventListener(evt, () => setDragging(false));
    });
  }
}

function _getQuickScoreMood(num, valid) {
  if (!valid) return { text: "拖动滑块、点数字或点击上方直接输入", cls: "tier-empty" };
  if (num >= 9.0) return { text: "力荐 · 值得反复重读", cls: "tier-high" };
  if (num >= 8.0) return { text: "推荐 · 很有收获", cls: "tier-high" };
  if (num >= 7.0) return { text: "还行 · 值得一读", cls: "tier-good" };
  if (num >= 6.0) return { text: "一般 · 褒贬参半", cls: "tier-mid" };
  return { text: "较差 · 不太推荐", cls: "tier-low" };
}

function _syncQuickScoreUI(num, valid, source = "input") {
  const inp = document.getElementById("quickScoreInput");
  const slider = document.getElementById("quickScoreSlider");
  const section = document.getElementById("quickScoreSliderSection");
  const bubble = document.getElementById("quickScoreBubble");
  const starFill = document.getElementById("quickScoreStarFill");
  const moodEl = document.getElementById("quickScoreMoodBadge");

  const displayNum = valid ? Math.round(num * 10) / 10 : NaN;
  const formatted = valid ? displayNum.toFixed(1) : "";

  if (inp && source !== "input") {
    inp.value = formatted;
  }

  if (starFill) {
    starFill.style.width = valid ? `${getStarPct(displayNum)}%` : "0%";
  }

  if (moodEl) {
    const mood = _getQuickScoreMood(displayNum, valid);
    moodEl.textContent = mood.text;
    moodEl.className = `quick-score-mood-badge ${mood.cls}`;
  }

  const sliderPos = valid ? Math.min(10, Math.max(4, displayNum)) : 8;
  const ratio = (sliderPos - 4) / 6;
  const pctStr = `${(ratio * 100).toFixed(2)}%`;

  if (slider) {
    // 关键：由滑块拖动触发时绝不回写 slider.value，避免手机浏览器中断原生拖动
    if (source !== "slider") {
      slider.value = sliderPos.toFixed(1);
    }
    slider.style.setProperty("--pct", pctStr);
    slider.style.setProperty("--ratio", ratio.toFixed(4));
    slider.setAttribute("aria-valuetext", valid ? `${formatted} 分（满分 10 分）` : "尚未评分");
  }
  if (section) {
    section.style.setProperty("--pct", pctStr);
    section.style.setProperty("--ratio", ratio.toFixed(4));
  }
  if (bubble) {
    bubble.textContent = valid ? formatted : "8.0";
  }

  document.querySelectorAll("#quickScorePresets .quick-score-preset").forEach((btn) => {
    const pv = parseFloat(btn.dataset.score || btn.textContent);
    btn.classList.toggle("active", valid && Math.abs(pv - displayNum) < 0.05);
  });
}

function _setQuickScoreHint(text = "", variant = "") {
  const hintEl = document.getElementById("quickScoreSourceHint");
  if (!hintEl) return;
  hintEl.classList.remove("douban-match", "douban-warn");
  if (variant) hintEl.classList.add(variant);
  if (text) {
    hintEl.textContent = text;
    hintEl.classList.remove("hidden");
  } else {
    hintEl.textContent = "";
    hintEl.classList.add("hidden");
  }
}

function _applyDoubanAutoResultToDialog(res, autoSaved = false) {
  if (!res || typeof res !== "object") return;
  _quickScoreState.isbnNotFound = Boolean(res.isbnNotFound);
  _quickScoreState.matchedUrl = res.url || "";
  const byLabel = res.matchedBy === "isbn" ? "ISBN 精准匹配" : "书名匹配";
  const matchedBook = res.matchedTitle ? `《${res.matchedTitle}》` : "";
  const authorPart = res.matchedAuthor ? ` · ${res.matchedAuthor}` : "";
  const pubPart = res.matchedPublisher ? ` · ${res.matchedPublisher}` : "";
  const countPart = res.ratingCount ? `（${Number(res.ratingCount).toLocaleString("zh-CN")} 人评）` : "";

  if (res.ok && res.status === "matched" && hasValidDoubanScore(res.rating)) {
    const num = parseFloat(res.rating);
    _syncQuickScoreUI(num, true, "preset");
    _setQuickScoreHint(
      `✅ ${byLabel}：${matchedBook}${authorPart}${pubPart}，豆瓣 ${num.toFixed(1)} 分${countPart}${autoSaved ? "（已自动填入，可继续微调）" : ""}`,
      "douban-match"
    );
    const submitBtn = document.getElementById("quickScoreSubmitBtn");
    if (submitBtn) submitBtn.textContent = "保存评分";
    const clrBtn = document.getElementById("quickScoreClearBtn");
    if (clrBtn) clrBtn.classList.remove("hidden");
    const noneBtn = document.getElementById("quickScoreDoubanNoneBtn");
    if (noneBtn) noneBtn.classList.remove("active");
    return;
  }

  if (res.ok && res.status === "no_rating") {
    _syncQuickScoreUI(NaN, false, "init");
    _setQuickScoreHint(
      `🚫 ${byLabel}：${matchedBook}${authorPart}${pubPart} 在豆瓣当前暂无评分${autoSaved ? "（已自动标为无评分）" : "，可点上方「🚫 无评分」标记"}`,
      "douban-warn"
    );
    const noneBtn = document.getElementById("quickScoreDoubanNoneBtn");
    if (noneBtn) noneBtn.classList.add("active");
    const clrBtn = document.getElementById("quickScoreClearBtn");
    if (clrBtn) clrBtn.classList.remove("hidden");
    return;
  }

  const tip = res.isbnNotFound
    ? "⚠️ ISBN 在豆瓣查无条目，点「📱 去豆瓣」将自动改用书名搜索"
    : (res.reason || "豆瓣暂限制云端自动查分，可点「📱 去豆瓣」手动查看");
  _setQuickScoreHint(tip, "douban-warn");
}

function openQuickScoreDialog(encodedTitle, field = "myScore", options = {}) {
  let title = encodedTitle || "";
  try { title = decodeURIComponent(title); } catch {}
  const b = books.find((x) => x.title === title);
  if (!b) return;
  const isDouban = field === "douban";
  if (!isDouban && !canRateMyScore(b)) {
    showToast("在读书目暂不打分，读完或弃读后可评「我的评分」");
    return;
  }

  const dlg = document.getElementById("quickScoreDialog");
  if (!dlg) return;
  _bindQuickScoreDialogOnce();

  _quickScoreState = {
    title: b.title,
    field: isDouban ? "douban" : "myScore",
    isbnNotFound: Boolean(options?.autoResult?.isbnNotFound),
    matchedUrl: options?.autoResult?.url || ""
  };
  const edit = bookEdits[b.title] || {};
  const curRaw = isDouban ? (edit.douban ?? "") : (edit.myScore ?? "");
  const curVal = curRaw !== "" && curRaw !== undefined && curRaw !== null ? String(curRaw).trim() : "";
  const isAutoWeRead = !isDouban && Boolean(curVal) && edit.myScoreSource === "weread";
  const isDbNone = isDouban && isDoubanNoRating(curVal);

  const titleEl = document.getElementById("quickScoreTitle");
  if (titleEl) titleEl.textContent = isDouban ? "⭐ 豆瓣评分" : "⭐ 我的评分";
  const nameEl = document.getElementById("quickScoreBookName");
  if (nameEl) nameEl.textContent = `《${b.title}》`;

  const doubanToolsEl = document.getElementById("quickScoreDoubanTools");
  if (doubanToolsEl) doubanToolsEl.classList.toggle("hidden", !isDouban);
  const doubanNoneBtn = document.getElementById("quickScoreDoubanNoneBtn");
  if (doubanNoneBtn) doubanNoneBtn.classList.toggle("active", isDbNone);
  const doubanAutoBtn = document.getElementById("quickScoreDoubanAutoBtn");
  if (doubanAutoBtn) {
    doubanAutoBtn.disabled = false;
    doubanAutoBtn.textContent = "🔍 自动查分";
  }

  const isNonExactDouban = isDouban && hasValidDoubanScore(curVal) && edit.doubanMatchType === "title";
  const submitBtn = document.getElementById("quickScoreSubmitBtn");
  if (submitBtn) submitBtn.textContent = (isAutoWeRead || isNonExactDouban) ? "确认并保存" : "保存评分";

  const clrBtn = document.getElementById("quickScoreClearBtn");
  if (clrBtn) clrBtn.classList.toggle("hidden", !curVal);

  const section = document.getElementById("quickScoreSliderSection");
  if (section) section.classList.remove("is-dragging");

  if (isAutoWeRead) {
    _setQuickScoreHint("🤖 导入自动评分（推荐 8 / 一般 6 / 不行 4），微调或直接确认即转为手动评分");
  } else if (isNonExactDouban && !options.autoResult) {
    _setQuickScoreHint("🟣 非 ISBN 精准匹配（按书名查得），建议核对后点「确认并保存」转为精准状态", "douban-non-exact");
  } else if (isDbNone && !options.autoResult) {
    _setQuickScoreHint("🚫 当前已标为「豆瓣暂无评分」，可重新自动查分或滑动/输入新分值", "douban-warn");
  } else {
    _setQuickScoreHint("");
  }

  const parsed = isDbNone ? NaN : parseFloat(curVal);
  const valid = !isDbNone && curVal !== "" && !isNaN(parsed) && parsed >= 0 && parsed <= 10;
  _syncQuickScoreUI(parsed, valid, "init");

  if (isDouban && options.autoResult) {
    _applyDoubanAutoResultToDialog(options.autoResult);
  }

  if (!dlg.open) {
    if (typeof dlg.showModal === "function") dlg.showModal();
    else dlg.setAttribute("open", "");
  }
}

async function fetchDoubanRatingInDialog() {
  if (_quickScoreState.field !== "douban" || !_quickScoreState.title) return;
  const b = books.find((x) => x.title === _quickScoreState.title);
  if (!b) return;
  const btn = document.getElementById("quickScoreDoubanAutoBtn");
  if (btn) {
    btn.disabled = true;
    btn.textContent = "查询中...";
  }
  try {
    const res = await fetchDoubanRatingFromServer(b);
    const outcome = _applyDoubanLookupToBook(b, res);
    const autoSaved = outcome === "matched" || outcome === "no_rating";
    if (autoSaved) {
      _refreshViewsAfterDoubanFill(b.title);
    }
    _applyDoubanAutoResultToDialog(res, autoSaved);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "🔍 自动查分";
    }
  }
}

function markQuickScoreDoubanNone() {
  if (_quickScoreState.field !== "douban" || !_quickScoreState.title) return;
  _applyQuickScoreValue(DOUBAN_NO_RATING);
  showToast("已标为豆瓣暂无评分");
}

function openQuickScoreDoubanExternal() {
  const title = _quickScoreState.title;
  if (!title) return;
  closeQuickScoreDialog();
  _savePendingDouban({ title, ts: Date.now(), left: false });
  openBookInDouban(encodeURIComponent(title), { preferTitle: Boolean(_quickScoreState.isbnNotFound) });
}

function closeQuickScoreDialog() {
  const dlg = document.getElementById("quickScoreDialog");
  if (dlg && dlg.open) dlg.close();
}

function onQuickScoreInputChange() {
  const inp = document.getElementById("quickScoreInput");
  const raw = (inp?.value || "").trim();
  const num = parseFloat(raw);
  const valid = raw !== "" && !isNaN(num) && num >= 0 && num <= 10;
  _syncQuickScoreUI(num, valid, "input");
}

function onQuickScoreSliderInput() {
  const slider = document.getElementById("quickScoreSlider");
  if (!slider) return;
  const num = parseFloat(slider.value);
  if (isNaN(num)) return;
  _syncQuickScoreUI(num, true, "slider");
}

function stepQuickScore(delta) {
  const inp = document.getElementById("quickScoreInput");
  const raw = (inp?.value || "").trim();
  const cur = parseFloat(raw);
  const base = raw !== "" && !isNaN(cur) ? cur : 8.0;
  const minBound = base < 4.0 ? 0.0 : 4.0;
  const next = Math.min(10.0, Math.max(minBound, Math.round((base + delta) * 10) / 10));
  _syncQuickScoreUI(next, true, "preset");
}

function setQuickScorePreset(val) {
  const num = parseFloat(val);
  if (isNaN(num)) return;
  _syncQuickScoreUI(num, true, "preset");
}

function _applyQuickScoreValue(valStr) {
  const { title, field } = _quickScoreState;
  if (!title) return;
  const b = books.find((x) => x.title === title);
  if (!b) return;
  if (!bookEdits[title]) bookEdits[title] = { words: "", douban: "", myScore: "" };
  bookEdits[title][field] = valStr;
  if (field === "myScore") {
    bookEdits[title].myScoreSource = valStr === "" ? "cleared" : "manual";
  } else if (field === "douban") {
    if (valStr === "") delete bookEdits[title].doubanMatchType;
    else bookEdits[title].doubanMatchType = "manual";
  }
  b.updatedAt = nowStamp();
  [b.title, b.origTitle].forEach((k) => {
    if (k && !modifiedBooks.includes(k)) modifiedBooks.push(k);
  });
  saveAll();
  renderShelf();
  const detailView = document.getElementById("shelfDetailView");
  const headerEl = document.getElementById("detailBookHeader");
  if (detailView && !detailView.classList.contains("hidden") && headerEl?.dataset.title === title) {
    openBookDetail(title, bookDetailReturnContext);
  }
  closeQuickScoreDialog();
}

function clearQuickScoreValue() {
  _applyQuickScoreValue("");
  showToast("已清空评分");
}

function submitQuickScoreDialog(e) {
  if (e) e.preventDefault();
  const inp = document.getElementById("quickScoreInput");
  const raw = (inp?.value || "").trim();
  if (!raw) {
    clearQuickScoreValue();
    return;
  }
  const num = parseFloat(raw);
  if (isNaN(num) || num < 0 || num > 10) {
    showToast("请输入 0 ~ 10 之间的有效评分");
    if (inp) inp.focus();
    return;
  }
  const formatted = num.toFixed(1);
  const label = _quickScoreState.field === "douban" ? "豆瓣评分" : "我的评分";
  _applyQuickScoreValue(formatted);
  showToast(`${label}已保存为 ${formatted} 分`);
}

function renderUnifiedBookCardHtml(b, noteCountMap, thoughtCountMap) {
  const noteCount = noteCountMap[b.title] || 0;
  const thoughtCount = thoughtCountMap[b.title] || 0;
  const { progress, readWordsWan } = calcBookProgress(b);
  const edit = bookEdits[b.title] || {};
  const dropped = isDropped(b);
  const isDone = !dropped && b.status === "读完";
  const rateable = canRateMyScore(b);
  const pctNum = progress !== "" ? Math.max(0, Math.min(100, Number(progress))) : (isDone ? 100 : null);

  const badge = dropped
    ? `<span class="status-badge dropped">弃读</span>`
    : isDone
      ? `<span class="status-badge done">读完</span>`
      : `<span class="status-badge reading">在读</span>`;

  const hasMyScore = rateable && edit.myScore !== "" && edit.myScore !== undefined;
  const isAutoScore = hasMyScore && edit.myScoreSource === "weread";
  const myScoreBtn = rateable
    ? (hasMyScore
      ? (isAutoScore
        ? `<button type="button" class="book-my-score-btn auto" onclick="event.stopPropagation(); openQuickScoreDialog('${escAttr(b.title)}', 'myScore')" title="微信读书自动换算分，点击确认或修改">微信评 <b>${Number(edit.myScore).toFixed(1)}</b> ${renderStarsHtml(edit.myScore, 13)}</button>`
        : `<button type="button" class="book-my-score-btn" onclick="event.stopPropagation(); openQuickScoreDialog('${escAttr(b.title)}', 'myScore')" title="点击快速修改我的评分">我的 <b>${Number(edit.myScore).toFixed(1)}</b> ${renderStarsHtml(edit.myScore, 13)}</button>`)
      : `<button type="button" class="book-my-score-btn empty" onclick="event.stopPropagation(); openQuickScoreDialog('${escAttr(b.title)}', 'myScore')" title="点击打分">＋ 评我的分</button>`)
    : "";

  const doubanIsNone = isDoubanNoRating(edit.douban);
  const doubanHasNum = hasValidDoubanScore(edit.douban);
  const doubanNonExact = doubanHasNum && edit.doubanMatchType === "title";
  const doubanBtn = doubanHasNum
    ? `<button type="button" class="book-douban-chip ${doubanNonExact ? "non-exact" : ""}" onclick="event.stopPropagation(); openQuickScoreDialog('${escAttr(b.title)}', 'douban')" title="${doubanNonExact ? "非 ISBN 精准匹配（按书名查得），建议点击核对确认" : "点击快速修改豆瓣评分"}">豆瓣 <b>${escapeHtml(edit.douban)}</b> ${renderStarsHtml(edit.douban, 13)}</button>`
    : doubanIsNone
      ? `<button type="button" class="book-douban-chip no-rating" onclick="event.stopPropagation(); openQuickScoreDialog('${escAttr(b.title)}', 'douban')" title="已标为豆瓣暂无评分，点击可重新查分或修改">豆瓣 暂无评分</button>`
      : `<button type="button" class="book-douban-lookup-btn" onclick="event.stopPropagation(); openDoubanAndAutoEdit('${escAttr(b.title)}')" title="优先按 ISBN 直接跳转豆瓣查分，返回自动弹打分窗">📱 查豆瓣评分</button>`;

  return `
    <div class="book-flex">
      ${renderCoverHtml(b, false)}
      <div style="flex: 1; min-width: 0;">
        <div class="shelf-book-title">${badge}${escapeHtml(b.title)}</div>
        <div class="shelf-book-meta">${escapeHtml(b.author || "未知作者")}${b.publisher ? ` · ${escapeHtml(b.publisher)}` : ""}</div>
        <div class="shelf-book-meta sub">${escapeHtml(b.duration || "-")} · ${escapeHtml(getBookDateDisplay(b))}</div>
        ${pctNum !== null ? `
          <div class="shelf-mini-prog">
            <div class="shelf-mini-track"><div class="shelf-mini-fill ${isDone ? "done" : ""}" style="width: ${pctNum}%;"></div></div>
            <span style="font-size: 11px; font-weight: 700; color: ${isDone ? "#059669" : "#2563eb"}; white-space: nowrap;">${pctNum}%</span>
          </div>
        ` : `<div class="muted" style="margin-top: 6px; font-size: 11.5px;">已读约 ${readWordsWan.toFixed(1)} 万字</div>`}
      </div>
    </div>
    <div class="book-score-row">
      <div class="book-score-group">
        ${myScoreBtn}
        ${doubanBtn}
      </div>
      <span class="muted" style="font-size: 11.5px; white-space: nowrap;">✏️ ${noteCount} 划线 · 💭 ${thoughtCount} 想法</span>
    </div>
    <div class="book-card-actions">
      <button type="button" class="book-weread-btn" onclick="event.stopPropagation(); openBookInWeRead('${escAttr(b.title)}')">📱 原文直达</button>
      <span class="muted" style="font-size: 11.5px;">查看详情 ›</span>
    </div>
  `;
}

const BOOK_COVER_PALETTES = [
  ["#1e3a8a", "#3b82f6"],
  ["#0f766e", "#14b8a6"],
  ["#7c2d12", "#ea580c"],
  ["#4338ca", "#818cf8"],
  ["#991b1b", "#ef4444"],
  ["#312e81", "#6366f1"],
  ["#78350f", "#d97706"],
  ["#1e293b", "#475569"],
  ["#065f46", "#10b981"],
  ["#581c87", "#9333ea"]
];

function getBookFallbackPalette(title) {
  const s = String(title || "");
  let hash = 0;
  for (let i = 0; i < s.length; i++) hash = ((hash << 5) - hash + s.charCodeAt(i)) | 0;
  return BOOK_COVER_PALETTES[Math.abs(hash) % BOOK_COVER_PALETTES.length];
}

function getBookCoverUrl(b) {
  if (!b) return "";
  return (bookEdits[b.title]?.customCover || b.coverUrl || "").trim();
}

function setShelfViewMode(mode) {
  const next = mode === "wall" ? "wall" : "list";
  appPrefs.shelfViewMode = next;
  saveAll();
  renderShelf();
}

function renderShelfCoverWallCardHtml(b) {
  const { progress } = calcBookProgress(b);
  const edit = bookEdits[b.title] || {};
  const dropped = isDropped(b);
  const isDone = !dropped && b.status === "读完";
  const rateable = canRateMyScore(b);
  const pctNum = progress !== "" ? Math.max(0, Math.min(100, Number(progress))) : (isDone ? 100 : null);
  const coverSrc = getBookCoverUrl(b);
  const [c1, c2] = getBookFallbackPalette(b.title);

  const statusTag = dropped
    ? `<span class="wall-status-tag dropped">弃</span>`
    : isDone
      ? `<span class="wall-status-tag done">✓</span>`
      : `<span class="wall-status-tag reading">${pctNum !== null ? `${pctNum}%` : "在读"}</span>`;

  const hasMyScore = rateable && edit.myScore !== "" && edit.myScore !== undefined;
  const isAutoScore = hasMyScore && edit.myScoreSource === "weread";
  const doubanHasNum = hasValidDoubanScore(edit.douban);
  let scoreTag = "";
  if (hasMyScore) {
    scoreTag = `<span class="wall-score-tag ${isAutoScore ? "auto" : "my"}">★ ${Number(edit.myScore).toFixed(1)}</span>`;
  } else if (doubanHasNum) {
    scoreTag = `<span class="wall-score-tag douban">豆 ${escapeHtml(edit.douban)}</span>`;
  }

  const coverVisual = coverSrc
    ? `<img class="wall-cover-img" src="${escapeHtml(coverSrc)}" alt="${escapeHtml(b.title)}" referrerpolicy="no-referrer" loading="lazy" onerror="this.style.display='none'; if(this.nextElementSibling) this.nextElementSibling.classList.remove('hidden');" />
       <div class="wall-cover-typo hidden" style="background:linear-gradient(145deg,${c1},${c2});">
         <div class="wall-cover-typo-title">${escapeHtml(b.title)}</div>
         <div class="wall-cover-typo-author">${escapeHtml(b.author || "")}</div>
       </div>`
    : `<div class="wall-cover-typo" style="background:linear-gradient(145deg,${c1},${c2});">
         <div class="wall-cover-typo-title">${escapeHtml(b.title)}</div>
         <div class="wall-cover-typo-author">${escapeHtml(b.author || "")}</div>
       </div>`;

  return `
    <div class="wall-cover-frame">
      ${coverVisual}
      <div class="wall-cover-spine-glare" aria-hidden="true"></div>
      <div class="wall-cover-top">${statusTag}</div>
      ${scoreTag ? `<div class="wall-cover-bottom">${scoreTag}</div>` : ""}
    </div>
    <div class="wall-book-title">${escapeHtml(b.title)}</div>
    <div class="wall-book-sub">${escapeHtml(b.author || b.publisher || "")}</div>
  `;
}

function renderShelf() {
  syncYearFilterOptions();
  updateBookStats();

  const st = document.getElementById("shelfStatusFilter")?.value || "ALL";
  const periodAll = getPeriodBooks(true);
  renderShelfKpi(periodAll, st);

  if (appPrefs.sorts && appPrefs.sorts.shelf && appPrefs.sorts.shelf.field === "default") {
    appPrefs.sorts.shelf = { field: "date", dir: "desc" };
  }

  const kw = (document.getElementById("shelfSearch")?.value || "").trim().toLowerCase();
  renderSortBar("shelfSortBar", "shelf", [
    { field: "date", label: "阅读日期", defaultDir: "desc" },
    { field: "updatedAt", label: "编辑时间", defaultDir: "desc" },
    { field: "duration", label: "阅读时长", defaultDir: "desc" },
    { field: "notes", label: "笔记数", defaultDir: "desc" },
    { field: "words", label: "字数", defaultDir: "desc" },
    { field: "douban", label: "豆瓣评分", defaultDir: "desc" },
    { field: "myScore", label: "我的评分", defaultDir: "desc" },
    { field: "title", label: "书名", defaultDir: "asc" }
  ]);
  const shelfSortPref = (appPrefs.sorts && appPrefs.sorts.shelf) || { field: "date", dir: "desc" };
  const sortBy = shelfSortPref.field === "default" ? "date" : shelfSortPref.field;
  const sortMul = shelfSortPref.dir === "asc" ? 1 : -1;
  const sortBtn = document.getElementById("shelfSortToggleBtn");
  if (sortBtn) {
    const labelMap = { date: "阅读日期", updatedAt: "编辑时间", duration: "阅读时长", notes: "笔记数", words: "字数", douban: "豆瓣评分", myScore: "我的评分", title: "书名" };
    sortBtn.innerHTML = renderSortTriggerHtml(labelMap[sortBy] || "阅读日期", shelfSortPref.dir, currentShelfScoreFilter !== "ALL");
  }

  const viewMode = appPrefs.shelfViewMode === "wall" ? "wall" : "list";
  const listViewBtn = document.getElementById("shelfViewListBtn");
  const wallViewBtn = document.getElementById("shelfViewWallBtn");
  if (listViewBtn) listViewBtn.classList.toggle("active", viewMode === "list");
  if (wallViewBtn) wallViewBtn.classList.toggle("active", viewMode === "wall");

  const noteCountMap = {};
  const thoughtCountMap = {};
  notes.forEach((n) => {
    noteCountMap[n.book] = (noteCountMap[n.book] || 0) + 1;
    if ((n.thought || "").trim() !== "") thoughtCountMap[n.book] = (thoughtCountMap[n.book] || 0) + 1;
  });

  const statusFiltered = periodAll.filter((b) => {
    const dropped = isDropped(b);
    if (st === "弃读") {
      if (!dropped) return false;
    } else {
      if (dropped) return false;
      if (st === "读完" && b.status !== "读完") return false;
      if (st === "在读" && b.status === "读完") return false;
    }
    return true;
  });

  renderShelfScoreFilterBar(statusFiltered);

  const filtered = statusFiltered.filter((b) => {
    if (currentShelfScoreFilter === "missingDouban") {
      if (!isMissingDouban(bookEdits[b.title]?.douban)) return false;
    } else if (currentShelfScoreFilter !== "ALL") {
      if (getBookMyScoreCategory(b) !== currentShelfScoreFilter) return false;
    }
    if (kw) {
      const hay = `${b.title} ${b.author} ${b.category}`.toLowerCase();
      if (!hay.includes(kw)) return false;
    }
    return true;
  });

  if (sortBy === "date" || sortBy === "dateDesc" || sortBy === "dateAsc") {
    filtered.sort((a, b) => sortMul * ((getBookDate(a) || "").localeCompare(getBookDate(b) || "")));
  } else if (sortBy === "updatedAt") {
    const uVal = (bk) => String(bk.updatedAt || bk.createdAt || getBookDate(bk) || "");
    filtered.sort((a, b) => sortMul * uVal(a).localeCompare(uVal(b)));
  } else if (sortBy === "duration") {
    filtered.sort((a, b) => sortMul * ((a.durationMins || 0) - (b.durationMins || 0)));
  } else if (sortBy === "notes") {
    filtered.sort((a, b) => sortMul * ((noteCountMap[a.title] || 0) - (noteCountMap[b.title] || 0)));
  } else if (sortBy === "words") {
    filtered.sort((a, b) => sortMul * ((parseFloat(bookEdits[a.title]?.words) || 0) - (parseFloat(bookEdits[b.title]?.words) || 0)));
  } else if (sortBy === "douban") {
    filtered.sort((a, b) => sortMul * ((parseFloat(bookEdits[a.title]?.douban) || 0) - (parseFloat(bookEdits[b.title]?.douban) || 0)));
  } else if (sortBy === "myScore") {
    const sVal = (bk) => (canRateMyScore(bk) && bookEdits[bk.title]?.myScore !== "" && bookEdits[bk.title]?.myScore !== undefined) ? Number(bookEdits[bk.title].myScore) : -1;
    filtered.sort((a, b) => sortMul * (sVal(a) - sVal(b)));
  } else if (sortBy === "title") {
    filtered.sort((a, b) => sortMul * a.title.localeCompare(b.title, "zh-CN"));
  }

  const y = document.getElementById("bookYearFilter")?.value || "ALL";
  const m = document.getElementById("bookMonthFilter")?.value || "ALL";
  const countEl = document.getElementById("shelfCount");
  if (countEl) {
    let timeTxt = "全部年份";
    if (/^\d{4}$/.test(y) && m !== "ALL") timeTxt = `${y}年${Number(m)}月`;
    else if (/^\d{4}$/.test(y)) timeTxt = `${y}年`;
    const stMap = { ALL: "", "读完": "已读完", "在读": "在读中", "弃读": "已弃读" };
    const scMap = { ALL: "", weread: "导入自动评分", unrated: "未评分", missingDouban: "缺豆瓣评分" };
    const parts = [timeTxt, stMap[st], scMap[currentShelfScoreFilter], `${filtered.length} 本`].filter(Boolean);
    countEl.textContent = parts.join(" · ");
  }
  const resetBtn = document.getElementById("annualResetDateBtn");
  if (resetBtn) {
    resetBtn.classList.toggle("hidden", y === "ALL" && m === "ALL" && st === "ALL" && currentShelfScoreFilter === "ALL");
  }

  const grid = document.getElementById("shelfGrid");
  if (!grid) return;
  grid.classList.toggle("is-cover-wall", viewMode === "wall");
  grid.replaceChildren();

  if (!filtered.length) {
    grid.innerHTML = `<div class="muted" style="grid-column: 1 / -1; text-align: center; padding: 24px 8px;">当前筛选下暂无书籍，可切换上方年份、状态看板或评分筛选查看。</div>`;
    return;
  }

  filtered.forEach((b) => {
    const card = document.createElement("div");
    card.className = viewMode === "wall" ? "shelf-wall-card" : "shelf-card";
    card.dataset.dblAction = "book-edit";
    card.dataset.dblId = escAttr(b.title);
    card.onclick = () => openBookDetail(b.title);
    card.innerHTML = viewMode === "wall"
      ? renderShelfCoverWallCardHtml(b)
      : renderUnifiedBookCardHtml(b, noteCountMap, thoughtCountMap);
    grid.appendChild(card);
  });
}

function openBookDetail(title, returnCtx = null) {
  bookDetailReturnContext = returnCtx || null;
  const backBtn = document.getElementById("bookDetailBackBtn");
  if (backBtn) {
    backBtn.textContent = bookDetailReturnContext ? "◀ 返回上一步" : "◀ 返回书架";
  }
  const b = books.find((x) => x.title === title);
  if (!b) return;
  if (currentTabName === "shelf" && !document.getElementById("shelfListView").classList.contains("hidden")) {
    tabScrollPos.shelf = window.scrollY || 0;
  }
  document.getElementById("shelfListView").classList.add("hidden");
  document.getElementById("shelfDetailView").classList.remove("hidden");
  pushNavState({ tab: "shelf", view: "detail", book: title });
  requestAnimationFrame(() => {
    window.scrollTo({ top: 0, behavior: "auto" });
    updateBackToTopVisibility();
  });

  const headerEl = document.getElementById("detailBookHeader");
  headerEl.dataset.title = title;
  document.getElementById("detailEditBookBtn").onclick = () => openBookEditModal(encodeURIComponent(b.title));
  const dropBtn = document.getElementById("detailDropBookBtn");
  dropBtn.textContent = isDropped(b) ? "↩️ 恢复" : "🚫 弃读";
  dropBtn.onclick = () => toggleDropBook(encodeURIComponent(b.title));
  document.getElementById("detailDeleteBookBtn").onclick = () => deleteBook(encodeURIComponent(b.title));

  const edit = bookEdits[b.title] || {};
  const { progress, readWordsWan } = calcBookProgress(b);
  const { highlights: hCount, thoughts: tCount } = getBookNoteCounts(b.title);
  const dropped = isDropped(b);
  const isDone = !dropped && b.status === "读完";
  const rateable = canRateMyScore(b);
  const pctNum = progress !== "" ? Math.max(0, Math.min(100, Number(progress))) : (isDone ? 100 : null);
  const statusBadge = dropped
    ? `<span class="status-badge dropped">已弃读</span>`
    : isDone
      ? `<span class="status-badge done">已读完</span>`
      : `<span class="status-badge reading">在读</span>`;

  const metaLine1Parts = [
    b.author ? escapeHtml(b.author) : "",
    b.translator ? `译：${escapeHtml(b.translator)}` : "",
    b.category ? escapeHtml(b.category) : "",
    b.publisher ? escapeHtml(b.publisher) : ""
  ].filter(Boolean);
  const dateDetailParts = [];
  if (b.startDate) dateDetailParts.push(`开读 ${escapeHtml(b.startDate)}`);
  if (b.finishDate) dateDetailParts.push(`读完 ${escapeHtml(b.finishDate)}`);
  if (b.lastReadDate && b.lastReadDate !== b.finishDate) dateDetailParts.push(`最近 ${escapeHtml(b.lastReadDate)}`);
  if (!dateDetailParts.length) dateDetailParts.push(escapeHtml(getBookDateDisplay(b)));

  const hasMyScore = rateable && edit.myScore !== "" && edit.myScore !== undefined;
  const isAutoScore = hasMyScore && edit.myScoreSource === "weread";
  const doubanHasNum = hasValidDoubanScore(edit.douban);
  const doubanIsNone = isDoubanNoRating(edit.douban);
  const doubanNonExact = doubanHasNum && edit.doubanMatchType === "title";
  let scoreMain = "";
  let scoreSub = "";
  let scoreTileClick = "";
  if (rateable) {
    scoreMain = hasMyScore
      ? `${isAutoScore ? "导入评" : "我的"} ${Number(edit.myScore).toFixed(1)} ${renderStarsHtml(edit.myScore, 13)}`
      : "＋ 评我的分";
    scoreSub = doubanHasNum
      ? `<span class="${doubanNonExact ? "detail-douban-non-exact" : ""}" onclick="event.stopPropagation(); openQuickScoreDialog('${escAttr(b.title)}', 'douban')" style="text-decoration:underline;text-underline-offset:2px;cursor:pointer;" title="${doubanNonExact ? "非 ISBN 精准匹配（按书名查得），点击核对确认" : "点击快速修改豆瓣评分"}">豆瓣 ${escapeHtml(edit.douban)}${doubanNonExact ? "(书名匹配)" : ""} ${renderStarsHtml(edit.douban, 11)}</span>`
      : doubanIsNone
        ? `<span onclick="event.stopPropagation(); openQuickScoreDialog('${escAttr(b.title)}', 'douban')" style="text-decoration:underline;text-underline-offset:2px;cursor:pointer;" title="已标为豆瓣暂无评分，点击可重新查分或修改">豆瓣 暂无评分</span>`
        : `<span onclick="event.stopPropagation(); openQuickScoreDialog('${escAttr(b.title)}', 'douban')" style="text-decoration:underline;text-underline-offset:2px;cursor:pointer;">点此填豆瓣分</span>`;
    scoreTileClick = `onclick="openQuickScoreDialog('${escAttr(b.title)}', 'myScore')" style="cursor:pointer;"`;
  } else {
    scoreMain = doubanHasNum
      ? `<span class="${doubanNonExact ? "detail-douban-non-exact" : ""}">豆瓣 ${escapeHtml(edit.douban)} ${renderStarsHtml(edit.douban, 13)}</span>`
      : doubanIsNone
        ? "豆瓣 暂无评分"
        : "未填豆瓣分";
    scoreSub = (doubanHasNum || doubanIsNone)
      ? (doubanNonExact ? "非 ISBN 精准匹配 · 点此核对确认" : (b.wereadRating ? `微信推荐 ${escapeHtml(b.wereadRating)} · 点此改分` : "点此修改或重查 · 读完/弃读可评我的分"))
      : "点此输入豆瓣分";
    scoreTileClick = `onclick="openQuickScoreDialog('${escAttr(b.title)}', 'douban')" style="cursor:pointer;"`;
  }

  const detailDoubanBtnHtml = (doubanHasNum || doubanIsNone)
    ? `<button type="button" class="link-pill" style="border:none; cursor:pointer; min-height: 32px; padding: 5px 11px; font-weight: 600;" onclick="openBookInDouban('${escAttr(b.title)}')">${isMobileClient() ? "📱 豆瓣" : "豆瓣 ↗"}</button>`
    : `<button type="button" class="book-douban-lookup-btn" style="min-height: 32px; padding: 5px 12px;" onclick="openDoubanAndAutoEdit('${escAttr(b.title)}')">📱 查豆瓣评分</button>`;

  const detailFinishBtnHtml = isDone
    ? `<button type="button" id="detailFinishBookBtn" class="book-finish-btn done" disabled aria-label="已读完">✅ 已读完</button>`
    : `<button type="button" id="detailFinishBookBtn" class="book-finish-btn" onclick="markBookAsFinished('${escAttr(b.title)}')">✅ 标记已读完</button>`;

  headerEl.innerHTML = `
    <div class="book-flex">
      ${renderCoverHtml(b, true)}
      <div style="flex: 1; min-width: 0;">
        <div style="font-size: 17px; font-weight: 800; color: #0f172a; line-height: 1.38; overflow-wrap: break-word;">${statusBadge}${escapeHtml(b.title)}</div>
        <div class="muted" style="margin-top: 5px; line-height: 1.5; font-size: 12.5px;">${metaLine1Parts.join(" · ") || "未知作者"}</div>
        <div class="muted" style="margin-top: 3px; font-size: 12px;">${dateDetailParts.join(" · ")}</div>
        <div class="row" style="gap: 6px; margin-top: 10px; flex-wrap: wrap;">
          ${detailFinishBtnHtml}
          <button type="button" class="book-weread-btn" style="min-height: 32px;" onclick="openBookInWeRead('${escAttr(b.title)}')">📱 原文直达</button>
          ${detailDoubanBtnHtml}
        </div>
      </div>
    </div>
    <div class="detail-stats-grid">
      <div class="detail-stat-tile">
        <div class="detail-stat-k">阅读进度</div>
        <div class="detail-stat-v">${pctNum !== null ? `${pctNum}%` : `${readWordsWan.toFixed(1)} 万字`}</div>
        <div class="detail-stat-sub">已读 ${readWordsWan.toFixed(1)} 万${edit.words ? ` / ${escapeHtml(String(edit.words))} 万` : "字"}</div>
      </div>
      <div class="detail-stat-tile">
        <div class="detail-stat-k">阅读时长</div>
        <div class="detail-stat-v">${escapeHtml(b.duration || "-")}</div>
        <div class="detail-stat-sub">${b.readDays ? `共读 ${escapeHtml(String(b.readDays))} 天` : "累计阅读"}</div>
      </div>
      <div class="detail-stat-tile">
        <div class="detail-stat-k">划线与想法</div>
        <div class="detail-stat-v">${hCount} 条划线</div>
        <div class="detail-stat-sub">${tCount} 条个人想法</div>
      </div>
      <div class="detail-stat-tile" ${scoreTileClick}>
        <div class="detail-stat-k">${rateable ? "我的评分与豆瓣" : "豆瓣评分"}</div>
        <div class="detail-stat-v">${scoreMain}</div>
        <div class="detail-stat-sub">${scoreSub}</div>
      </div>
    </div>
    ${b.intro ? `<details class="detail-intro-fold"><summary>📖 查看书籍简介</summary><div class="tts-inline-bar"><span class="muted" style="font-size:11.5px;">原书内容简介</span>${typeof renderTtsTargetButtonHtml === "function" ? renderTtsTargetButtonHtml("book_intro", b.title, "朗读简介") : ""}</div><div style="margin-top:6px; line-height:1.65; white-space:pre-wrap; color:#334155;">${escapeHtml(b.intro)}</div></details>` : ""}
  `;

  const bookNotes = notes.filter((n) => n.book === b.title);
  const bookNoteIdSet = new Set(bookNotes.map((n) => n.id));
  const bookZettels = zettelCards.filter((z) =>
    z && (
      z.sourceBook === b.title ||
      (z.sourceNoteIds || []).some((nid) => bookNoteIdSet.has(nid)) ||
      (z.links || []).some((lid) => bookNoteIdSet.has(lid))
    )
  );
  const notesEl = document.getElementById("detailBookNotes");
  notesEl.replaceChildren();

  // 整书文献枢纽：自动汇总本书已孵化的永久卡（含概念卡/观点卡），点击直达实体纸卡叠栈
  const hubCard = document.createElement("div");
  hubCard.className = "book-zettel-hub";
  hubCard.innerHTML = `
    <div class="book-zettel-hub-head">
      <span style="font-weight: 700; font-size: 13.5px; color: #1e293b;">🧬 本书已孵化 ${bookZettels.length} 张永久卡</span>
      <button type="button" class="vault-subtle-btn" onclick="openZettelFromBookHub('${escAttr(b.title)}')">＋ 提炼全书卡</button>
    </div>
    ${bookZettels.length ? `
      <div class="book-zettel-hub-list">
        ${bookZettels.map((z) => `
          <button type="button" class="book-zettel-hub-chip ${z.cardKind === "concept" ? "concept" : ""}" onclick="openCardPreview('zettel', '${escAttr(z.id)}', true)">
            <span>${z.cardKind === "concept" ? "📘" : "🧬"}</span>
            <span style="font-family: ui-monospace, monospace; opacity: 0.78;">${escapeHtml(z.code)}</span>
            <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap; max-width:210px;">${escapeHtml(z.title || z.body || "未命名观点")}</span>
          </button>
        `).join("")}
      </div>
    ` : `<div class="muted" style="font-size: 12px;">还没有从这本书孵化永久卡，可以从下方某条划线提炼，或点右上角写一张整书观点/概念卡。</div>`}
  `;
  notesEl.appendChild(hubCard);

  // 书籍评价卡片（放在划线/想法笔记上方，可随时编辑）
  const reviewText = (edit.review || "").trim();
  const reviewCard = document.createElement("div");
  reviewCard.className = "detail-note-card";
  reviewCard.style.background = "#f8fafc";
  reviewCard.innerHTML = `
    <div class="between" style="margin-bottom: 8px;">
      <span style="font-weight: 700; font-size: 14px; color: #0f172a;">✍️ 我的书评与读后感</span>
      <button type="button" class="vault-subtle-btn" id="editReviewToggleBtn" onclick="toggleBookReviewEdit()">✏️ 编辑评价</button>
    </div>
    <div id="bookReviewDisplay" data-dbl-action="book-review" data-dbl-id="book-review" data-dbl-field="review" style="white-space: pre-wrap; line-height: 1.68; font-size: 14px; cursor: text; color: ${reviewText ? "#1f2937" : "#94a3b8"};">${reviewText ? escapeHtml(reviewText) : "还没有写下对这本书的评价，点击右上角「编辑评价」记录你的感受吧。"}</div>
    <div id="bookReviewEditor" class="hidden" style="margin-top: 8px;">
      <textarea id="bookReviewTextarea" placeholder="写下你对这本书的整体评价、收获或推荐理由（输入完点击别处自动保存）..." style="min-height: 90px;" onblur="autoSaveBookReviewOnBlur('${escAttr(title)}')">${escapeHtml(edit.review || "")}</textarea>
      <div class="row" style="margin-top: 8px; gap: 8px; justify-content: flex-end;">
        <button type="button" class="ghost" style="padding: 6px 12px; font-size: 13px;" onclick="toggleBookReviewEdit(false)">取消</button>
        <button type="button" style="padding: 6px 14px; font-size: 13px;" onclick="saveBookReview('${escAttr(b.title)}')">保存评价</button>
      </div>
    </div>
  `;
  notesEl.appendChild(reviewCard);

  // 单书 AI 全书划线脉络摘要（默认折叠展示，独立于手写书评绝不覆盖）
  if (b.aiDigest && b.aiDigest.summary) {
    const digWrap = document.createElement("details");
    digWrap.className = "book-ai-digest-fold";
    const topicsHtml = Array.isArray(b.aiDigest.topics) && b.aiDigest.topics.length
      ? `<div style="margin-top:7px;"><div class="muted" style="font-size:11px;margin-bottom:4px;">💡 可继续提炼为永久卡的议题：</div>${b.aiDigest.topics.map((tp) => `<div style="font-size:12px;color:#334155;padding:2px 0;">• ${escapeHtml(tp)}</div>`).join("")}</div>`
      : "";
    const domHtml = Array.isArray(b.aiDigest.domains) && b.aiDigest.domains.length
      ? `<div class="muted" style="font-size:11px;margin-top:6px;">领域：${escapeHtml(b.aiDigest.domains.join(" · "))}</div>`
      : "";
    digWrap.innerHTML = `
      <summary><span>📖 AI 全书划线脉络摘要（基于 ${Number(b.aiDigest.noteCount || bookNotes.length)} 条划线）</span><span class="muted" style="font-size:11px;font-weight:500;">展开查看 ▾</span></summary>
      <div class="tts-inline-bar"><span class="muted" style="font-size:11.5px;">全书核心脉络与议题</span>${typeof renderTtsTargetButtonHtml === "function" ? renderTtsTargetButtonHtml("book_digest", b.title, "朗读摘要") : ""}</div>
      <div style="margin-top:7px;line-height:1.62;color:#1e293b;white-space:pre-wrap;">${escapeHtml(b.aiDigest.summary)}</div>
      ${topicsHtml}
      ${domHtml}
    `;
    notesEl.appendChild(digWrap);
  }

  if (!bookNotes.length) {
    const emptyDiv = document.createElement("div");
    emptyDiv.className = "muted";
    emptyDiv.style.textAlign = "center";
    emptyDiv.style.padding = "16px 8px";
    emptyDiv.textContent = "这本书暂无导出划线或想法。";
    notesEl.appendChild(emptyDiv);
    return;
  }

  bookNotes.forEach((n) => {
    const ne = noteEdits[n.id] || { tags: [], extra: "" };
    const tagsHtml = (ne.tags || []).map((t) => `<span class="tag-btn active" style="font-size:11.5px; padding:2px 8px;">${escapeHtml(t)}</span>`).join(" ");
    const item = document.createElement("div");
    item.className = "detail-note-card note-card-collapsible";
    item.dataset.dblAction = "note-edit";
    item.dataset.dblId = escAttr(n.id);
    item.onclick = (ev) => {
      if (ev.target && ev.target.closest("button, a, input, textarea, .zettel-link-pill, .expand-toggle-btn")) return;
      item.classList.toggle("is-actions-open");
    };
    item.innerHTML = `
      <div class="between" style="gap: 6px;">
        <span class="muted" style="font-weight: 600; font-size: 12.5px;">${escapeHtml(n.chapter || "正文")}</span>
        <div class="row" style="gap: 5px; justify-content: flex-end; align-items: center;">
          ${renderNoteLinkedBadgeHtml(n.id)}
          ${tagsHtml}
          ${typeof renderNoteTtsButtonHtml === "function" ? renderNoteTtsButtonHtml(n.id) : ""}
        </div>
      </div>
      <div class="quote-box">${escapeHtml(n.quote)}</div>
      ${n.thought ? `<div class="thought-box">💭 当时想法${n.thoughtCreatedAt ? `<span class="thought-time-badge">🕒 ${escapeHtml(n.thoughtCreatedAt)}</span>` : ""}：${escapeHtml(n.thought)}</div>` : ""}
      ${ne.extra ? `<div class="muted" style="color: #1d4ed8; font-size: 13px; margin-bottom: 6px;">✍️ 整理备注：${escapeHtml(ne.extra)}</div>` : ""}
      <div class="card-time-meta">${n.createdAt ? `<span>🕒 划线 ${escapeHtml(n.createdAt)}</span>` : ""}${n.thoughtCreatedAt && n.thoughtCreatedAt !== n.createdAt ? `<span>💭 想法 ${escapeHtml(n.thoughtCreatedAt)}</span>` : ""}<span class="note-card-fold-hint">点卡片展开操作 ▾</span></div>
      <div class="review-slide-footer">
        <button type="button" class="review-act-primary" onclick="openZettelFromNote('${escAttr(n.id)}')">🧬 提炼永久卡</button>
        <button type="button" class="review-act-secondary" onclick="openAttachZettelModal('${escAttr(n.id)}')">📎 挂入</button>
        <button type="button" class="review-act-danger" onclick="deleteNoteById('${escAttr(n.id)}')" title="删除该划线" aria-label="删除划线">🗑️</button>
      </div>
    `;
    notesEl.appendChild(item);
  });
}

function closeBookDetail() {
  if (typeof stopNoteTts === "function") stopNoteTts();
  document.getElementById("shelfDetailView").classList.add("hidden");
  document.getElementById("shelfListView").classList.remove("hidden");
  const ctx = bookDetailReturnContext;
  bookDetailReturnContext = null;
  const backBtn = document.getElementById("bookDetailBackBtn");
  if (backBtn) backBtn.textContent = "◀ 返回书架";
  if (ctx && ctx.tab && ctx.tab !== "shelf") {
    switchTab(ctx.tab);
    if (ctx.tab === "vault" && ctx.vaultMode && typeof switchVaultMode === "function") {
      switchVaultMode(ctx.vaultMode);
    }
    if (ctx.tab === "review" && typeof ctx.slideIdx === "number" && currentBatch.length) {
      requestAnimationFrame(() => {
        goToSlide(Math.min(ctx.slideIdx, currentBatch.length - 1));
        window.scrollTo({ top: ctx.scrollY || 0, behavior: "auto" });
        updateBackToTopVisibility();
      });
      return;
    }
    requestAnimationFrame(() => {
      window.scrollTo({ top: ctx.scrollY || 0, behavior: "auto" });
      updateBackToTopVisibility();
    });
    return;
  }
  requestAnimationFrame(() => {
    window.scrollTo({ top: tabScrollPos.shelf || 0, behavior: "auto" });
    updateBackToTopVisibility();
  });
}

// --- 书架与年度合并统计、胶囊筛选与五星 ---
function getStarPct(scoreStr) {
  const num = parseFloat(scoreStr);
  if (isNaN(num)) return 0;
  return Math.min(100, Math.max(0, (num / 10) * 100));
}

function renderStarsHtml(score, fontSize = 13) {
  const pct = getStarPct(score);
  return `<span class="star-rating" style="font-size:${fontSize}px;" aria-hidden="true">★★★★★<span class="star-fill" style="width:${pct}%;">★★★★★</span></span>`;
}

function syncYearFilterOptions() {
  const sel = document.getElementById("bookYearFilter");
  if (!sel) return;
  const prev = sel.value || "ALL";
  const mSel = document.getElementById("bookMonthFilter");
  const curMonth = mSel?.value || "ALL";

  const years = new Set();
  (books || []).forEach((b) => {
    const d = getBookDate(b);
    if (d && /^\d{4}/.test(d)) {
      years.add(d.slice(0, 4));
    }
  });
  const officialStats = typeof getWeReadReadingStats === "function" ? getWeReadReadingStats() : null;
  if (officialStats && officialStats.years) {
    Object.keys(officialStats.years).forEach((yk) => {
      if (/^\d{4}$/.test(yk) && Number(officialStats.years[yk]?.totalReadTime || 0) > 0) {
        years.add(yk);
      }
    });
  }
  const sortedYears = Array.from(years).sort((a, b) => b.localeCompare(a));
  sel.innerHTML = `
    <option value="ALL">全部年份</option>
    ${sortedYears.map((y) => `<option value="${y}">${y} 年</option>`).join("")}
  `;
  if (Array.from(sel.options).some((o) => o.value === prev)) sel.value = prev;
  else sel.value = "ALL";

  const strip = document.getElementById("annualYearPillsStrip");
  if (strip) {
    const curVal = sel.value || "ALL";
    const pills = [
      { val: "ALL", label: "全部年份" },
      ...sortedYears.map((y) => ({
        val: y,
        label: (curVal === y && curMonth !== "ALL") ? `${y} 年 ${Number(curMonth)} 月` : `${y} 年`
      }))
    ];
    strip.innerHTML = pills.map((p) => `
      <button type="button" class="annual-year-pill ${curVal === p.val ? "active" : ""}" data-val="${p.val}" onclick="selectAnnualYear('${p.val}')" aria-pressed="${curVal === p.val ? "true" : "false"}">${p.label}</button>
    `).join("");
  }
}

function selectAnnualYear(y) {
  const sel = document.getElementById("bookYearFilter");
  const mSel = document.getElementById("bookMonthFilter");
  const target = y || "ALL";
  if (sel) sel.value = target;
  if (mSel) {
    mSel.value = "ALL";
    mSel.disabled = !/^\d{4}$/.test(target);
  }
  isPeriodExpanded = false;
  renderShelf();
  requestAnimationFrame(() => {
    const activePill = document.querySelector("#annualYearPillsStrip .annual-year-pill.active");
    if (activePill && typeof activePill.scrollIntoView === "function") {
      activePill.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
    }
  });
}

function stepShelfCapsuleBy(dir) {
  const pills = Array.from(document.querySelectorAll("#annualYearPillsStrip .annual-year-pill"));
  if (pills.length < 2) return;
  const curVal = document.getElementById("bookYearFilter")?.value || "ALL";
  let curIdx = pills.findIndex((p) => p.dataset.val === curVal);
  if (curIdx === -1) curIdx = 0;
  const nextIdx = Math.max(0, Math.min(pills.length - 1, curIdx + dir));
  if (nextIdx === curIdx) return;
  const nextVal = pills[nextIdx].dataset.val;
  if (nextVal) selectAnnualYear(nextVal);
}

function onYearFilterChange() {
  const y = document.getElementById("bookYearFilter")?.value || "ALL";
  const mSel = document.getElementById("bookMonthFilter");
  if (mSel) {
    if (!/^\d{4}$/.test(y)) mSel.value = "ALL";
    mSel.disabled = !/^\d{4}$/.test(y);
  }
  isPeriodExpanded = false;
  renderShelf();
}

function onMonthFilterChange() {
  isPeriodExpanded = false;
  renderShelf();
}

function resetDateFilters() {
  const ySel = document.getElementById("bookYearFilter");
  const mSel = document.getElementById("bookMonthFilter");
  const sSel = document.getElementById("shelfStatusFilter");
  if (ySel) ySel.value = "ALL";
  if (mSel) {
    mSel.value = "ALL";
    mSel.disabled = true;
  }
  if (sSel) sSel.value = "ALL";
  currentShelfScoreFilter = "ALL";
  isPeriodExpanded = false;
  renderShelf();
}

function getPeriodBooks(includeDropped = false) {
  const y = document.getElementById("bookYearFilter")?.value || "ALL";
  const m = document.getElementById("bookMonthFilter")?.value || "ALL";
  const pool = includeDropped ? (books || []) : getActiveBooks();
  if (/^\d{4}$/.test(y)) {
    return pool.filter((b) => {
      const d = getBookDate(b);
      if (!d || d.slice(0, 4) !== y) return false;
      if (m !== "ALL" && d.slice(5, 7) !== m) return false;
      return true;
    });
  }
  return pool;
}

function calcPeriodDays(list) {
  const y = document.getElementById("bookYearFilter")?.value || "ALL";
  const m = document.getElementById("bookMonthFilter")?.value || "ALL";
  const now = new Date();
  const curY = now.getFullYear();
  const curM = now.getMonth() + 1;
  const curD = now.getDate();

  if (/^\d{4}$/.test(y)) {
    const yNum = Number(y);
    if (m !== "ALL") {
      const mNum = Number(m);
      if (yNum === curY && mNum === curM) return Math.max(1, curD);
      return new Date(yNum, mNum, 0).getDate();
    }
    if (yNum === curY) {
      const start = new Date(yNum, 0, 1);
      return Math.max(1, Math.floor((now - start) / 86400000) + 1);
    }
    return (yNum % 4 === 0 && (yNum % 100 !== 0 || yNum % 400 === 0)) ? 366 : 365;
  }

  const dates = list
    .map((b) => getBookDate(b))
    .filter((d) => d && /^\d{4}-\d{2}-\d{2}$/.test(d))
    .sort();
  if (dates.length > 0) {
    const first = new Date(dates[0] + "T00:00:00");
    const diff = Math.floor((now - first) / 86400000) + 1;
    return Math.max(1, diff);
  }
  return 30;
}

function renderYearlyStats() {
  const selectedYear = document.getElementById("bookYearFilter")?.value || "ALL";
  const selectedMonth = document.getElementById("bookMonthFilter")?.value || "ALL";
  const wrap = document.getElementById("periodChartWrap");
  const titleEl = document.getElementById("periodChartTitle");
  const container = document.getElementById("yearlyStats");
  if (!container) return;
  container.replaceChildren();

  const officialStats = typeof getWeReadReadingStats === "function" ? getWeReadReadingStats() : null;
  const isMonthlyMode = /^\d{4}$/.test(selectedYear);

  if (isMonthlyMode) {
    if (wrap) wrap.classList.remove("hidden");
    const monthMap = {};
    let yearTotal = { count: 0, done: 0, reading: 0, words: 0, mins: 0 };
    for (let i = 1; i <= 12; i++) {
      const mk = String(i).padStart(2, "0");
      monthMap[mk] = { count: 0, done: 0, reading: 0, words: 0, mins: 0 };
    }
    const fmtCountTag = (g) => g.reading > 0 ? `${g.count} 本 · 读完${g.done}/在读${g.reading}` : `${g.count} 本`;

    getActiveBooks().forEach((b) => {
      const d = getBookDate(b);
      if (!d || d.slice(0, 4) !== selectedYear) return;
      const mk = d.slice(5, 7);
      const { readWordsWan } = calcBookProgress(b);
      const mins = b.durationMins ?? parseDurationMins(b.duration);
      const isDone = b.status === "读完";
      if (monthMap[mk]) {
        monthMap[mk].count++;
        if (isDone) monthMap[mk].done++; else monthMap[mk].reading++;
        monthMap[mk].words += readWordsWan;
        monthMap[mk].mins += mins;
      }
      yearTotal.count++;
      if (isDone) yearTotal.done++; else yearTotal.reading++;
      yearTotal.words += readWordsWan;
      yearTotal.mins += mins;
    });

    const offYear = officialStats && officialStats.years && officialStats.years[selectedYear];
    const getMonthHours = (mk) => {
      if (offYear && offYear.monthly && Number(offYear.monthly[`${selectedYear}-${mk}`] || 0) > 0) {
        return Number(offYear.monthly[`${selectedYear}-${mk}`]) / 3600;
      }
      if (offYear && offYear.daily) {
        const prefix = `${selectedYear}-${mk}-`;
        let secSum = 0;
        Object.keys(offYear.daily).forEach((k) => {
          if (k.startsWith(prefix)) secSum += Number(offYear.daily[k] || 0);
        });
        if (secSum > 0) return secSum / 3600;
      }
      return (monthMap[mk]?.mins || 0) / 60;
    };
    const yearTotalHours = (offYear && Number(offYear.totalReadTime || 0) > 0)
      ? Number(offYear.totalReadTime) / 3600
      : yearTotal.mins / 60;

    if (titleEl) {
      titleEl.textContent = `📅 ${selectedYear} 年月度阅读分布`;
    }

    if (!isPeriodExpanded) {
      const row = document.createElement("div");
      row.className = "year-row clickable";
      row.style.borderColor = "#2563eb";
      row.onclick = () => { isPeriodExpanded = true; renderYearlyStats(); };

      if (selectedMonth === "ALL") {
        row.innerHTML = `
          <div class="between">
            <span style="font-weight: 600; font-size: 13.5px;">📅 ${selectedYear} 年全年（${fmtCountTag(yearTotal)}）</span>
            <span class="muted">展开 12 个月 ▼</span>
          </div>
          <div class="year-bar-track"><div class="year-bar-fill" style="width: 100%;"></div></div>
        `;
      } else {
        const g = monthMap[selectedMonth] || { count: 0, done: 0, reading: 0, words: 0, mins: 0 };
        const mHours = getMonthHours(selectedMonth);
        const pct = yearTotal.words > 0
          ? Math.max(4, Math.round((g.words / yearTotal.words) * 100))
          : (yearTotalHours > 0 ? Math.max(4, Math.round((mHours / yearTotalHours) * 100)) : 0);
        row.innerHTML = `
          <div class="between">
            <span style="font-weight: 600; font-size: 13.5px;">📅 ${selectedYear} 年 ${Number(selectedMonth)} 月（${fmtCountTag(g)}）</span>
            <span class="muted">展开 12 个月 ▼</span>
          </div>
          <div class="year-bar-track"><div class="year-bar-fill" style="width: ${pct}%;"></div></div>
        `;
      }
      container.appendChild(row);
      return;
    }

    const allRow = document.createElement("div");
    allRow.className = "year-row clickable";
    if (selectedMonth === "ALL") allRow.style.borderColor = "#2563eb";
    allRow.onclick = () => {
      const mEl = document.getElementById("bookMonthFilter");
      if (mEl) mEl.value = "ALL";
      isPeriodExpanded = false;
      renderShelf();
    };
    allRow.innerHTML = `
      <div class="between">
        <span style="font-weight: 600; font-size: 13.5px;">📌 ${selectedYear} 年全部月份（${fmtCountTag(yearTotal)}）</span>
        <span class="muted">${yearTotal.words.toFixed(1)} 万字 · ${yearTotalHours.toFixed(1)} 小时 · 收起 ▲</span>
      </div>
    `;
    container.appendChild(allRow);

    const maxWords = Math.max(1, ...Object.values(monthMap).map((x) => x.words));
    const maxHours = Math.max(0.1, ...Object.keys(monthMap).map((mk) => getMonthHours(mk)));
    for (let i = 1; i <= 12; i++) {
      const mk = String(i).padStart(2, "0");
      const g = monthMap[mk];
      const mHours = getMonthHours(mk);
      const pct = g.words > 0
        ? Math.max(3, Math.round((g.words / maxWords) * 100))
        : (mHours > 0 ? Math.max(3, Math.round((mHours / maxHours) * 100)) : 0);
      const row = document.createElement("div");
      row.className = "year-row clickable";
      if (selectedMonth === mk) row.style.borderColor = "#2563eb";
      row.onclick = () => {
        const mEl = document.getElementById("bookMonthFilter");
        if (mEl) mEl.value = mk;
        isPeriodExpanded = false;
        renderShelf();
      };
      row.innerHTML = `
        <div class="between">
          <span style="font-weight: 600; font-size: 13px;">${selectedYear} 年 ${i} 月（${fmtCountTag(g)}）</span>
          <span class="muted">已读 ${g.words.toFixed(1)} 万字 · ${mHours.toFixed(1)} 小时</span>
        </div>
        <div class="year-bar-track">
          <div class="year-bar-fill" style="width: ${pct}%;"></div>
        </div>
      `;
      container.appendChild(row);
    }
    return;
  }

  // 全部年份模式：仅统计有明确年份的书目，去除无书目信息的“早年读完”
  const groups = {};
  getActiveBooks().forEach((b) => {
    const d = getBookDate(b);
    if (!d || !/^\d{4}/.test(d)) return;
    const key = d.slice(0, 4);
    if (!groups[key]) groups[key] = { count: 0, done: 0, reading: 0, words: 0, mins: 0 };
    const { readWordsWan } = calcBookProgress(b);
    groups[key].count++;
    if (b.status === "读完") groups[key].done++; else groups[key].reading++;
    groups[key].words += readWordsWan;
    groups[key].mins += (b.durationMins ?? parseDurationMins(b.duration));
  });

  if (officialStats && officialStats.years) {
    Object.keys(officialStats.years).forEach((yk) => {
      if (/^\d{4}$/.test(yk) && Number(officialStats.years[yk]?.totalReadTime || 0) > 0 && !groups[yk]) {
        groups[yk] = { count: 0, done: 0, reading: 0, words: 0, mins: 0 };
      }
    });
  }

  const keys = Object.keys(groups).sort((a, b) => b.localeCompare(a));
  if (!keys.length) {
    if (wrap) wrap.classList.add("hidden");
    return;
  }
  if (wrap) wrap.classList.remove("hidden");

  const totalDatedBooks = keys.reduce((s, k) => s + groups[k].count, 0);
  const maxWords = Math.max(1, ...keys.map((k) => groups[k].words));

  // 默认收起：只展示 1 条紧凑摘要栏，点击展开各年分布
  if (!isPeriodExpanded) {
    const summaryRow = document.createElement("div");
    summaryRow.className = "year-row clickable";
    summaryRow.onclick = () => { isPeriodExpanded = true; renderYearlyStats(); };
    summaryRow.innerHTML = `
      <div class="between">
        <span style="font-weight: 600; font-size: 13.5px;">📅 年度阅读分布（${keys.length} 个年份 · ${totalDatedBooks} 本）</span>
        <span class="muted">展开各年 ▼</span>
      </div>
      <div class="year-bar-track"><div class="year-bar-fill" style="width: 100%;"></div></div>
    `;
    container.appendChild(summaryRow);
    return;
  }

  // 展开状态：顶部收起栏 + 各真实年份条
  const collapseRow = document.createElement("div");
  collapseRow.className = "year-row clickable";
  collapseRow.style.borderColor = "#2563eb";
  collapseRow.onclick = () => { isPeriodExpanded = false; renderYearlyStats(); };
  collapseRow.innerHTML = `
    <div class="between">
      <span style="font-weight: 600; font-size: 13.5px;">📌 年度阅读分布（点击年份查看月度与书单）</span>
      <span class="muted">收起 ▲</span>
    </div>
  `;
  container.appendChild(collapseRow);

  keys.forEach((k) => {
    const g = groups[k];
    const offY = officialStats && officialStats.years && officialStats.years[k];
    const displayHours = (offY && Number(offY.totalReadTime || 0) > 0)
      ? Number(offY.totalReadTime) / 3600
      : g.mins / 60;
    const pct = g.words > 0 ? Math.max(3, Math.round((g.words / maxWords) * 100)) : (displayHours > 0 ? 12 : 0);
    const row = document.createElement("div");
    row.className = "year-row clickable";
    row.onclick = () => selectAnnualYear(k);
    row.innerHTML = `
      <div class="between">
        <span style="font-weight: 600; font-size: 13.5px;">${k} 年（${g.reading > 0 ? `${g.count} 本 · 读完${g.done}/在读${g.reading}` : `${g.count} 本`}）</span>
        <span class="muted">已读 ${g.words.toFixed(1)} 万字 · ${displayHours.toFixed(1)} 小时</span>
      </div>
      <div class="year-bar-track">
        <div class="year-bar-fill" style="width: ${pct}%;"></div>
      </div>
    `;
    container.appendChild(row);
  });
}

function updateBookStats() {
  const y = document.getElementById("bookYearFilter")?.value || "ALL";
  const m = document.getElementById("bookMonthFilter")?.value || "ALL";
  const list = getPeriodBooks(false);
  const periodAll = getPeriodBooks(true);
  const finishedCount = list.filter((b) => b.status === "读完").length;
  let totalReadWords = 0;
  let totalMins = 0;
  let scoreSum = 0;
  let scoreCount = 0;

  list.forEach((b) => {
    const { readWordsWan } = calcBookProgress(b);
    totalReadWords += readWordsWan;
    totalMins += (b.durationMins ?? parseDurationMins(b.duration));
  });
  periodAll.forEach((b) => {
    const edit = bookEdits[b.title] || {};
    if (canRateMyScore(b) && edit.myScore !== undefined && edit.myScore !== "") {
      scoreSum += Number(edit.myScore);
      scoreCount++;
    }
  });

  const days = calcPeriodDays(list);
  let displayHours = totalMins / 60;
  let displayDailyMins = totalMins / days;
  let dailyLabel = `日均(按${days}天)`;

  const officialStats = typeof getWeReadReadingStats === "function" ? getWeReadReadingStats() : null;
  if (officialStats) {
    if (/^\d{4}$/.test(y) && officialStats.years && officialStats.years[y]) {
      const yStat = officialStats.years[y];
      if (m !== "ALL") {
        const ymKey = `${y}-${m}`;
        let monthSec = Number((yStat.monthly && yStat.monthly[ymKey]) || 0);
        let monthReadDays = 0;
        if (yStat.daily) {
          let dailySum = 0;
          Object.keys(yStat.daily).forEach((dk) => {
            if (dk.startsWith(`${ymKey}-`)) {
              const s = Number(yStat.daily[dk] || 0);
              if (s >= 60) monthReadDays++;
              dailySum += s;
            }
          });
          if (!monthSec && dailySum > 0) monthSec = dailySum;
        }
        if (monthSec > 0) {
          displayHours = monthSec / 3600;
          displayDailyMins = (monthSec / 60) / days;
          dailyLabel = monthReadDays > 0 ? `读${monthReadDays}天 日均` : "日均";
        }
      } else if (Number(yStat.totalReadTime || 0) > 0) {
        displayHours = Number(yStat.totalReadTime) / 3600;
        displayDailyMins = Number(yStat.dayAverageReadTime || 0) > 0
          ? Number(yStat.dayAverageReadTime) / 60
          : (Number(yStat.totalReadTime) / 60) / days;
        dailyLabel = yStat.readDays ? `读${yStat.readDays}天 日均` : "日均";
      }
    } else if (y === "ALL" && officialStats.overall && Number(officialStats.overall.totalReadTime || 0) > 0) {
      const ov = officialStats.overall;
      displayHours = Number(ov.totalReadTime) / 3600;
      const ovDays = Number(ov.readDays || 0);
      if (Number(ov.dayAverageReadTime || 0) > 0) {
        displayDailyMins = Number(ov.dayAverageReadTime) / 60;
      } else if (ovDays > 0) {
        displayDailyMins = (Number(ov.totalReadTime) / 60) / ovDays;
      }
      dailyLabel = ovDays > 0 ? `累计读${ovDays}天 日均` : "日均";
    }
  }

  const booksCountEl = document.getElementById("statBooksCount");
  if (booksCountEl) {
    booksCountEl.textContent = `${finishedCount} / ${list.length}`;
  }
  const wordsEl = document.getElementById("statTotalWords");
  if (wordsEl) wordsEl.textContent = totalReadWords.toFixed(1);
  const hoursEl = document.getElementById("statTotalHours");
  if (hoursEl) hoursEl.textContent = displayHours.toFixed(1);
  const dailyMinsEl = document.getElementById("statDailyMins");
  if (dailyMinsEl) {
    dailyMinsEl.textContent = displayDailyMins >= 60
      ? `${(displayDailyMins / 60).toFixed(1)}h`
      : `${Math.round(displayDailyMins)}m`;
  }
  const dailyLblEl = document.getElementById("statDailyLbl");
  if (dailyLblEl) dailyLblEl.textContent = dailyLabel;
  const avgValStr = scoreCount > 0 ? (scoreSum / scoreCount).toFixed(1) : "-";
  const avgScoreEl = document.getElementById("statAvgScore");
  if (avgScoreEl) avgScoreEl.textContent = avgValStr;
  const avgStarsEl = document.getElementById("statAvgStars");
  if (avgStarsEl) {
    avgStarsEl.innerHTML = scoreCount > 0 ? renderStarsHtml(avgValStr, 12) : "";
  }

  const periodLabelEl = document.getElementById("statPeriodLabel");
  if (periodLabelEl) {
    const droppedAllCnt = Math.max(0, books.length - getActiveBooks().length);
    const noYearCnt = getActiveBooks().filter((b) => {
      const d = getBookDate(b);
      return !d || !/^\d{4}/.test(d);
    }).length;
    if (/^\d{4}$/.test(y) && m !== "ALL") periodLabelEl.textContent = `${y} 年 ${Number(m)} 月`;
    else if (/^\d{4}$/.test(y)) periodLabelEl.textContent = `${y} 年全年`;
    else {
      const notesPart = [
        droppedAllCnt > 0 ? `不含 ${droppedAllCnt} 本弃读` : "",
        noYearCnt > 0 ? `${noYearCnt} 本无日期` : ""
      ].filter(Boolean).join(" · ");
      periodLabelEl.textContent = notesPart ? `全部年份（${notesPart}）` : "全部年份";
    }
  }

  renderYearlyStats();
}

function renderBooks() {
  renderShelf();
}




function isMissingMetric(val) {
  if (val === "" || val === undefined || val === null) return true;
  const num = parseFloat(String(val).trim());
  return isNaN(num) || num <= 0;
}

function getMissingDataBooks() {
  const chkW = document.getElementById("chkMissWords")?.checked ?? true;
  const chkD = document.getElementById("chkMissDouban")?.checked ?? true;
  return getActiveBooks().filter((b) => {
    const e = bookEdits[b.title] || {};
    const noWords = isMissingMetric(e.words);
    const noDouban = isMissingDouban(e.douban);
    return (chkW && noWords) || (chkD && noDouban);
  });
}

function renderAiMissingList() {
  const missing = getMissingDataBooks();
  document.getElementById("aiMissingCount").textContent = `筛出 ${missing.length} 本待补全`;
  const container = document.getElementById("aiBookChecklist");
  if (!missing.length) {
    container.innerHTML = `<div class="muted">当前条件下没有缺少数据的书籍 ✅</div>`;
    return;
  }
  container.innerHTML = missing.map((b, i) => {
    const e = bookEdits[b.title] || {};
    const lack = [];
    if (isMissingMetric(e.words)) lack.push("字数");
    if (isMissingDouban(e.douban)) lack.push("豆瓣");
    return `<label style="display:flex; align-items:center; gap:6px; padding:3px 0; cursor:pointer;">
      <input type="checkbox" class="ai-book-chk" value="${escapeHtml(b.title)}" checked />
      <span style="flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${i + 1}. ${escapeHtml(b.title)}</span>
      <span class="muted" style="font-size:11px; flex-shrink:0;">缺: ${lack.join("/")}</span>
    </label>`;
  }).join("");
}

function toggleAllAiBooks(checked) {
  document.querySelectorAll(".ai-book-chk").forEach((el) => { el.checked = checked; });
}

function toggleAiHelper() {
  const box = document.getElementById("aiHelperBox");
  box.classList.toggle("hidden");
  if (!box.classList.contains("hidden")) {
    renderAiMissingList();
  }
}

function buildAiPromptText() {
  const selectedTitles = new Set(
    Array.from(document.querySelectorAll(".ai-book-chk:checked")).map((el) => el.value)
  );
  const targetBooks = getActiveBooks().filter((b) => selectedTitles.has(b.title));
  if (!targetBooks.length) return "";
  const lines = [
    "请帮我联网查询以下书籍的「全书字数（单位：万字，只填数字，保留1位小数）」和「豆瓣评分（优先按 ISBN 查询，保留1位小数；若豆瓣确实暂无评分请填 \"无评分\"）」。",
    "请严格只输出一个 JSON 数组，不要多余解释，格式如下：",
    '[{"title": "书名(保持原样)", "words": 15.1, "douban": "8.6"}]',
    "",
    "需要补全的书单："
  ];
  targetBooks.forEach((b, i) => {
    const e = bookEdits[b.title] || {};
    const lack = [];
    if (isMissingMetric(e.words)) lack.push("字数");
    if (isMissingDouban(e.douban)) lack.push("豆瓣评分");
    lines.push(`${i + 1}. 书名：${b.title} | 作者：${b.author || "未知"} | ISBN：${b.isbn || "无"} | 缺少：${lack.join("、")}`);
  });
  return lines.join("\n");
}

async function copyAiPrompt() {
  const text = buildAiPromptText();
  const msgEl = document.getElementById("aiCopyMsg");
  if (!text) {
    msgEl.textContent = "请至少勾选 1 本书！";
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    msgEl.textContent = "已复制 ✅ 直接粘贴发给 AI 即可";
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    document.body.removeChild(ta);
    msgEl.textContent = "已复制 ✅ 直接粘贴发给 AI 即可";
  }
}

function exportMissingListTxt() {
  const text = buildAiPromptText();
  if (!text) {
    showToast("请至少勾选 1 本书！");
    return;
  }
  const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "缺数据书单_发给AI.txt";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

async function importAiJsonFile(event) {
  const file = event.target.files?.[0];
  if (!file) return;
  document.getElementById("aiImportInput").value = await file.text();
  importAiJson();
  event.target.value = "";
}

function importAiJson() {
  const raw = document.getElementById("aiImportInput").value.trim();
  const msgEl = document.getElementById("aiImportMsg");
  if (!raw) {
    msgEl.textContent = "请先粘贴 AI 返回的 JSON 数据";
    return;
  }
  try {
    const cleaned = raw.replace(/```json\s*/gi, "").replace(/```/g, "").trim();
    const match = cleaned.match(/\[[\s\S]*\]/);
    const arr = JSON.parse(match ? match[0] : cleaned);
    if (!Array.isArray(arr)) throw new Error("格式不是数组");

    let updated = 0;
    arr.forEach((item) => {
      if (!item || !item.title) return;
      const book = books.find((b) => b.title === item.title) ||
                   books.find((b) => b.title.includes(item.title) || item.title.includes(b.title));
      if (!book) return;

      const cur = bookEdits[book.title] || { words: "", douban: "", myScore: "" };
      let changed = false;
      if (item.words !== undefined && item.words !== "" && !isNaN(parseFloat(item.words))) {
        cur.words = parseFloat(item.words);
        if (book.status !== "读完" && cur.words > 0) {
          const mins = book.durationMins ?? parseDurationMins(book.duration);
          cur.progress = String(Math.min(99, Math.round(((mins * WORDS_PER_MIN_WAN) / cur.words) * 100)));
        }
        changed = true;
      }
      if (item.douban !== undefined && String(item.douban).trim() !== "") {
        const rawDb = String(item.douban).trim();
        cur.douban = isDoubanNoRating(rawDb) ? DOUBAN_NO_RATING : rawDb;
        changed = true;
      }
      if (changed) {
        bookEdits[book.title] = cur;
        book.updatedAt = nowStamp();
        updated++;
      }
    });

    saveAll();
    renderBooks();
    renderShelf();
    renderAiMissingList();
    msgEl.textContent = `成功补全 ${updated} 本书的数据 ✅`;
  } catch (err) {
    msgEl.textContent = "解析失败，请确认粘贴的是完整的 JSON 数组 [...]";
  }
}

// --- 卢曼卡片笔记法（第一步）：文献卡 → 永久卡提炼 + 自然流水号 ---
let editingZettelId = "";
let activeZettelDraftId = "";
let draftZettelSourceNoteId = "";
let draftZettelTags = [];
let draftZettelLinks = [];
let zettelTagsExpanded = false;
let currentVaultMode = "zettel";

let draftZettelPendingMocId = "";

function getSmartZettelTagRecs(allTags, selectedSet) {
  const title = (document.getElementById("zettelTitleInput")?.value || "").trim();
  const body = (document.getElementById("zettelBodyInput")?.value || "").trim();
  const srcBook = (document.getElementById("zettelSourceBookInput")?.value || "").trim();
  const parentCode = (document.getElementById("zettelParentSelect")?.value || "").trim();
  const parentCard = parentCode ? zettelCards.find((c) => c.code === parentCode) : null;
  const ctx = `${title} ${body} ${srcBook} ${parentCard ? (parentCard.title + " " + parentCard.body) : ""}`;
  if (!ctx.trim()) return [];
  const scored = [];
  allTags.forEach((t) => {
    if (selectedSet.has(t)) return;
    let sc = 0;
    if (parentCard && (parentCard.tags || []).includes(t)) sc += 8;
    if (ctx.includes(t)) sc += 7;
    // 拆2字词匹配
    for (let i = 0; i <= t.length - 2; i++) {
      const seg = t.slice(i, i + 2);
      if (seg.length === 2 && ctx.includes(seg)) sc += 3;
    }
    // 同源/相似永久卡共现标签
    zettelCards.forEach((z) => {
      if (z.id === editingZettelId) return;
      if (!(z.tags || []).includes(t)) return;
      if (srcBook && z.sourceBook && z.sourceBook === srcBook) sc += 4;
      if (selectedSet.size && (z.tags || []).some((st) => selectedSet.has(st))) sc += 2;
    });
    if (sc > 0) scored.push({ tag: t, sc });
  });
  scored.sort((a, b) => b.sc - a.sc || a.tag.localeCompare(b.tag, "zh-CN"));
  return scored.slice(0, 3).map((x) => x.tag);
}

function renderZettelTagPicker() {
  const row = document.getElementById("zettelTagsRow");
  if (!row) return;
  const allTags = getAllAvailableTags();
  const selectedSet = new Set(draftZettelTags);
  // P2-2: 固定标签顺序绝不因点击而动态洗牌；✨ 智能推荐拆为上方独立一行，融合云端 AI 推荐主题词
  const aiTags = (typeof getCloudAiSuggestedTags === "function" ? getCloudAiSuggestedTags() : [])
    .filter((t) => t && !selectedSet.has(t));
  const aiSet = new Set(aiTags);
  const localRecTags = getSmartZettelTagRecs(allTags, selectedSet).filter((t) => !aiSet.has(t));
  const mergedRecs = [
    ...aiTags.map((t) => ({ tag: t, isAi: true })),
    ...localRecTags.map((t) => ({ tag: t, isAi: false }))
  ].slice(0, 4);
  const recHtml = mergedRecs.length
    ? `<div class="zettel-tag-rec-row">
        <span class="muted" style="font-size:11px; flex-shrink:0;">${aiTags.length ? "☁️ AI 推荐：" : "✨ 推荐："}</span>
        ${mergedRecs.map(({ tag: t, isAi }) => `<button type="button" class="tag-btn rec-tag" style="padding:3px 9px;font-size:11.5px;" title="${isAi ? "云端 AI 结合你的主题词库推荐（点击一键添加）" : "根据当前内容智能推荐"}" onclick="toggleZettelDraftTag('${encodeURIComponent(t)}')">${isAi ? "☁️" : "✨"} ${escapeHtml(t)}</button>`).join("")}
      </div>`
    : "";

  const visible = zettelTagsExpanded ? allTags : allTags.slice(0, TAG_COLLAPSE_LIMIT);
  const hiddenCount = allTags.length - visible.length;

  const btns = visible.map((t) => {
    const isSel = selectedSet.has(t);
    return `<button type="button" class="tag-btn ${isSel ? "active" : ""}" onclick="toggleZettelDraftTag('${encodeURIComponent(t)}')">🏷️ ${escapeHtml(t)}</button>`;
  }).join("");
  const collapseBtn = hiddenCount > 0
    ? `<button type="button" class="tag-toggle-btn" onclick="zettelTagsExpanded=!zettelTagsExpanded;renderZettelTagPicker();">${zettelTagsExpanded ? "收起标签 ▲" : `+${hiddenCount} 更多标签 ▼`}</button>`
    : (zettelTagsExpanded && allTags.length > TAG_COLLAPSE_LIMIT ? `<button type="button" class="tag-toggle-btn" onclick="zettelTagsExpanded=false;renderZettelTagPicker();">收起标签 ▲</button>` : "");
  const addHtml = `
    <span class="tag-add-wrap">
      <input type="text" id="zettelNewTagInput" list="zettelTagDatalist" class="tag-add-input" placeholder="输入或选主题词..."
        onkeydown="if(event.key==='Enter'){event.preventDefault();addZettelCustomTag();}" />
      <button type="button" class="ghost" style="padding: 5px 12px; font-size: 12px; border-radius: 999px; white-space: nowrap; flex-shrink: 0;" onclick="addZettelCustomTag()">添加</button>
    </span>
  `;
  row.innerHTML = recHtml + btns + collapseBtn + addHtml;
  const dl = document.getElementById("zettelTagDatalist");
  if (dl) {
    dl.innerHTML = allTags.map((t) => `<option value="${escapeHtml(t)}"></option>`).join("");
  }
}

function populateBookTitleDatalist() {
  const dl = document.getElementById("bookTitleDatalist");
  if (!dl) return;
  const titles = new Set();
  books.forEach((b) => { if (b.title) titles.add(b.title); });
  notes.forEach((n) => { if (n.book) titles.add(n.book); });
  zettelCards.forEach((z) => { if (z.sourceBook) titles.add(z.sourceBook); });
  dl.innerHTML = Array.from(titles).sort((a, b) => a.localeCompare(b, "zh-CN"))
    .map((t) => `<option value="${escapeHtml(t)}"></option>`).join("");
}

let zettelBookRecBlurTimer = null;
function syncZettelArchiveSummary() {
  const el = document.getElementById("zettelArchiveSummaryText");
  if (!el) return;
  const code = (document.getElementById("zettelCodeInput")?.value || "").trim() || "1";
  const srcBook = (document.getElementById("zettelSourceBookInput")?.value || "").trim();
  const bookPart = srcBook ? `《${srcBook.slice(0, 14)}${srcBook.length > 14 ? "…" : ""}》` : "来源书目未填";
  el.textContent = `📖 编号 #${code} · ${bookPart}`;
}

// ==================== 东西南北罗盘、书摘关系与概念卡轻分类（单一真相源） ====================
const LINK_COMPASS_DIRS = {
  N: { key: "N", icon: "⬆️", label: "溯源", full: "⬆️ 溯源", inverse: "S", cls: "dir-n", placeholder: "可补一句：底层原理 / 前置原因 / 名词定义…", colorLight: "#4f46e5", colorDark: "#818cf8" },
  S: { key: "S", icon: "⬇️", label: "延伸", full: "⬇️ 延伸", inverse: "N", cls: "dir-s", placeholder: "可补一句：具体案例 / 推论结果 / 行动落地…", colorLight: "#059669", colorDark: "#34d399" },
  W: { key: "W", icon: "⬅️", label: "类比", full: "⬅️ 类比", inverse: "W", cls: "dir-w", placeholder: "可补一句：跨界同构 / 异曲同工 / 概念辨析…", colorLight: "#7c3aed", colorDark: "#a78bfa" },
  E: { key: "E", icon: "➡️", label: "碰撞", full: "➡️ 碰撞", inverse: "E", cls: "dir-e", placeholder: "可补一句：适用边界 / 反例 / 观点冲突…", colorLight: "#d97706", colorDark: "#fbbf24" }
};
const NOTE_LINK_RELATIONS = {
  EVIDENCE: { key: "EVIDENCE", icon: "📊", label: "论据", full: "📊 论据", placeholder: "可补一句：这段原文支撑或印证了哪一点…" },
  CRITIQUE: { key: "CRITIQUE", icon: "⚡", label: "批判", full: "⚡ 批判", placeholder: "可补一句：为什么不同意或限定了什么边界…" },
  SPARK:    { key: "SPARK",    icon: "💡", label: "灵感", full: "💡 灵感", placeholder: "可补一句：读到这句话由此联想到了什么…" }
};

function parseLinkReason(raw) {
  const s = String(raw || "").trim();
  if (!s) return { dir: "", noteRel: "", text: "", raw: "" };
  for (const d of Object.values(LINK_COMPASS_DIRS)) {
    const re = new RegExp(`^(?:${d.icon}\\s*(?:${d.label}|北|南|西|东|边界|原理|案例|共鸣)?|\\[${d.key}\\])\\s*[:：]?\\s*(.*)$`);
    const m = s.match(re);
    if (m) return { dir: d.key, noteRel: "", text: (m[1] || "").trim(), raw: s };
  }
  for (const r of Object.values(NOTE_LINK_RELATIONS)) {
    const re = new RegExp(`^${r.icon}\\s*(?:${r.label})?\\s*[:：]?\\s*(.*)$`);
    const m = s.match(re);
    if (m) return { dir: "", noteRel: r.key, text: (m[1] || "").trim(), raw: s };
  }
  return { dir: "", noteRel: "", text: s, raw: s };
}

function formatLinkReason(tagKey, text, isNote = false) {
  const cleanText = String(text || "").trim();
  const meta = isNote ? NOTE_LINK_RELATIONS[tagKey] : LINK_COMPASS_DIRS[tagKey];
  if (!meta) return cleanText;
  return cleanText ? `${meta.full}：${cleanText}` : meta.full;
}

function renderLinkReasonBadgeHtml(raw, invertCompass = false) {
  const parsed = parseLinkReason(raw);
  if (parsed.dir) {
    const dirKey = invertCompass ? LINK_COMPASS_DIRS[parsed.dir].inverse : parsed.dir;
    const meta = LINK_COMPASS_DIRS[dirKey];
    const badge = `<span class="compass-badge ${meta.cls}">${meta.full}</span>`;
    return parsed.text ? `${badge} <span class="link-reason-text">${escapeHtml(parsed.text)}</span>` : badge;
  }
  if (parsed.noteRel) {
    const meta = NOTE_LINK_RELATIONS[parsed.noteRel];
    const badge = `<span class="compass-badge note-rel">${meta.full}</span>`;
    return parsed.text ? `${badge} <span class="link-reason-text">${escapeHtml(parsed.text)}</span>` : badge;
  }
  return parsed.text ? `<span class="link-reason-text">${escapeHtml(parsed.text)}</span>` : "";
}

// 统一东西南北 4 象限关系聚合器：彻底取消“主动连出/反向引用”割裂，站在当前卡视角合并去重
function getZettelCompassNeighbors(z) {
  const buckets = { N: [], S: [], W: [], E: [], OTHER: [] };
  if (!z) return buckets;
  const seen = new Set();
  const pushItem = (dirKey, card, rawReason, invert) => {
    if (!card || card.id === z.id || seen.has(card.id)) return;
    seen.add(card.id);
    const parsed = parseLinkReason(rawReason || "");
    const resolvedDir = dirKey || (parsed.dir ? (invert ? LINK_COMPASS_DIRS[parsed.dir].inverse : parsed.dir) : "");
    const bucketKey = (resolvedDir && buckets[resolvedDir]) ? resolvedDir : "OTHER";
    buckets[bucketKey].push({
      card,
      dir: resolvedDir,
      text: parsed.text || "",
      rawReason: rawReason || "",
      reasonHtml: rawReason ? renderLinkReasonBadgeHtml(rawReason, invert) : ""
    });
  };
  const lrMap = z.linkReasons || {};
  (z.links || []).forEach((tid) => {
    const tz = zettelCards.find((x) => x.id === tid);
    if (tz) pushItem("", tz, lrMap[tid] || "", false);
  });
  zettelCards.forEach((other) => {
    if (!other || other.id === z.id || !(other.links || []).includes(z.id)) return;
    const rawBr = (other.linkReasons && other.linkReasons[z.id]) ? other.linkReasons[z.id] : "";
    pushItem("", other, rawBr, true);
  });
  return buckets;
}

let draftZettelKind = "insight"; // "insight" | "concept"
function setDraftZettelKind(kind) {
  draftZettelKind = kind === "concept" ? "concept" : "insight";
  const insBtn = document.getElementById("zettelKindInsightBtn");
  const conBtn = document.getElementById("zettelKindConceptBtn");
  const hintEl = document.getElementById("zettelKindHint");
  const titleLbl = document.getElementById("zettelTitleFieldLabel");
  const titleInp = document.getElementById("zettelTitleInput");
  const bodyInp = document.getElementById("zettelBodyInput");
  if (insBtn) insBtn.classList.toggle("active", draftZettelKind === "insight");
  if (conBtn) {
    conBtn.classList.add("concept");
    conBtn.classList.toggle("active", draftZettelKind === "concept");
  }
  if (draftZettelKind === "concept") {
    if (hintEl) hintEl.textContent = "公共地基词条：主要供其他观点卡通过「⬆️ 溯源」引用";
    if (titleLbl) titleLbl.textContent = "核心概念名称";
    if (titleInp) titleInp.placeholder = "例如：反脆弱 / 自我损耗 / 负反馈回路";
    if (bodyInp) bodyInp.placeholder = "用自己的话定义这个概念是什么、核心特征与常见误区；保存后它可作为公共地基供多张观点卡「⬆️ 溯源」引用。";
  } else {
    if (hintEl) hintEl.textContent = "记录一个独立判断、原理或经验";
    if (titleLbl) titleLbl.textContent = "一句话观点标题（核心结论）";
    if (titleInp) titleInp.placeholder = "例如：真正的自由源于内在秩序而非外部选择无限";
    if (bodyInp) bodyInp.placeholder = "脱离原书语境，用自己的话讲清：结论是什么？为什么成立？下次什么场景能用上？";
  }
}

function openZettelFromBookHub(encodedTitle) {
  const title = decodeURIComponent(encodedTitle || "");
  if (!title) return;
  openZettelModal("", "");
  const sbInp = document.getElementById("zettelSourceBookInput");
  if (sbInp) sbInp.value = title;
  const review = (bookEdits[title]?.review || "").trim();
  const bodyInp = document.getElementById("zettelBodyInput");
  if (bodyInp && review && !bodyInp.value.trim()) bodyInp.value = review;
  syncZettelArchiveSummary();
  zettelInitialSnap = getZettelModalSnapshot();
}

function toggleZettelArchiveFold(forceOpen) {
  const body = document.getElementById("zettelArchiveBody");
  const btn = document.getElementById("zettelArchiveToggleBtn");
  const chev = document.getElementById("zettelArchiveChev");
  if (!body) return;
  const open = forceOpen !== undefined ? Boolean(forceOpen) : body.classList.contains("hidden");
  body.classList.toggle("hidden", !open);
  if (btn) btn.setAttribute("aria-expanded", open ? "true" : "false");
  if (chev) chev.textContent = open ? "收起 ▴" : "展开设置 ▾";
}

function renderZettelSourceBookRecs() {
  if (zettelBookRecBlurTimer) { clearTimeout(zettelBookRecBlurTimer); zettelBookRecBlurTimer = null; }
  const inp = document.getElementById("zettelSourceBookInput");
  const box = document.getElementById("zettelSourceBookRecs");
  if (!inp || !box) return;
  const kw = (inp.value || "").trim().toLowerCase();
  const tokens = kw ? kw.split(/\s+/).filter(Boolean) : [];

  const noteCountMap = {};
  notes.forEach((n) => {
    if (n.book) noteCountMap[n.book] = (noteCountMap[n.book] || 0) + 1;
  });

  const seen = new Set();
  const candidates = [];
  // 优先从书架中读取（未弃读排前）
  books.forEach((b) => {
    if (!b || !b.title || seen.has(b.title)) return;
    seen.add(b.title);
    candidates.push({
      title: b.title,
      author: b.author || "",
      category: b.category || "",
      status: isDropped(b) ? "弃读" : (b.status === "读完" ? "读完" : "在读"),
      date: getBookDate(b) || "",
      noteCount: noteCountMap[b.title] || 0,
      fromShelf: true
    });
  });
  notes.forEach((n) => {
    if (!n || !n.book || seen.has(n.book)) return;
    seen.add(n.book);
    candidates.push({ title: n.book, author: "", category: "", status: "", date: "", noteCount: noteCountMap[n.book] || 0, fromShelf: false });
  });

  if (!candidates.length) {
    box.classList.add("hidden");
    box.replaceChildren();
    return;
  }

  const scored = [];
  candidates.forEach((c) => {
    const titleLow = c.title.toLowerCase();
    const hay = `${c.title} ${c.author} ${c.category}`.toLowerCase();
    if (tokens.length && !tokens.every((tk) => hay.includes(tk))) return;
    // 如果已完全输入精准书名且没有其他更长匹配，可不打扰，但保留列表便于确认
    let score = 0;
    if (kw) {
      if (titleLow === kw) score += 200;
      else if (titleLow.startsWith(kw)) score += 120;
      else if (titleLow.includes(kw)) score += 80;
      else score += 40;
    }
    if (c.fromShelf && c.status !== "弃读") score += 25;
    if (c.status === "在读") score += 10;
    score += Math.min(20, c.noteCount);
    scored.push({ ...c, score });
  });

  scored.sort((a, b) => (b.score - a.score) || b.date.localeCompare(a.date) || a.title.localeCompare(b.title, "zh-CN"));
  const top = scored.slice(0, kw ? 8 : 6);
  if (!top.length) {
    box.classList.add("hidden");
    box.replaceChildren();
    return;
  }

  const headTxt = kw
    ? `📚 书架匹配到 ${scored.length} 本书（点选填入）`
    : `📚 我书架上的书目推荐（点击一键填入）`;

  box.innerHTML = `
    <div class="zettel-book-recs-head">${headTxt}</div>
    ${top.map((c) => {
      const badge = c.status === "读完"
        ? `<span class="status-badge done" style="margin-right:4px;">读完</span>`
        : c.status === "在读"
          ? `<span class="status-badge reading" style="margin-right:4px;">在读</span>`
          : "";
      const metaParts = [c.author, c.noteCount ? `${c.noteCount}划线` : ""].filter(Boolean);
      return `<button type="button" class="zettel-book-rec-opt" onmousedown="event.preventDefault()" onclick="selectZettelSourceBook('${escAttr(c.title)}')">
        <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${badge}${highlightText(c.title, tokens)}</span>
        <span class="zettel-book-rec-meta">${escapeHtml(metaParts.join(" · "))}</span>
      </button>`;
    }).join("")}
  `;
  box.classList.remove("hidden");
}

function selectZettelSourceBook(encodedTitle) {
  const title = decodeURIComponent(encodedTitle || "");
  const inp = document.getElementById("zettelSourceBookInput");
  const box = document.getElementById("zettelSourceBookRecs");
  if (inp) inp.value = title;
  if (box) box.classList.add("hidden");
  syncZettelArchiveSummary();
  saveZettelDraft();
  scheduleZettelNoteRecs();
}

function hideZettelSourceBookRecsDelayed() {
  if (zettelBookRecBlurTimer) clearTimeout(zettelBookRecBlurTimer);
  zettelBookRecBlurTimer = setTimeout(() => {
    const box = document.getElementById("zettelSourceBookRecs");
    if (box) box.classList.add("hidden");
  }, 160);
}

function renderZettelMocHint() {
  const row = document.getElementById("zettelMocHintRow");
  if (!row) return;
  if (!mocCards.length) { row.classList.add("hidden"); return; }
  const title = (document.getElementById("zettelTitleInput")?.value || "").trim();
  const body = (document.getElementById("zettelBodyInput")?.value || "").trim();
  const parentCode = (document.getElementById("zettelParentSelect")?.value || "").trim();
  const parentCard = parentCode ? zettelCards.find((c) => c.code === parentCode) : null;
  const ctx = `${title} ${body}`;
  const ctxTags = new Set(draftZettelTags);

  let best = null;
  mocCards.forEach((m) => {
    if (editingZettelId && (m.cardIds || []).includes(editingZettelId)) return;
    let sc = 0;
    if (parentCard && (m.cardIds || []).includes(parentCard.id)) sc += 10;
    const mText = `${m.title || ""} ${m.desc || ""}`;
    const mCards = (m.cardIds || []).map((cid) => zettelCards.find((z) => z.id === cid)).filter(Boolean);
    mCards.forEach((mc) => {
      (mc.tags || []).forEach((t) => { if (ctxTags.has(t)) sc += 3; });
    });
    THEME_CONCEPTS.forEach((w) => { if (ctx.includes(w) && mText.includes(w)) sc += 4; });
    if (sc >= 4 && (!best || sc > best.sc)) best = { moc: m, sc };
  });

  if (!best) {
    row.classList.add("hidden");
    row.replaceChildren();
    return;
  }
  const m = best.moc;
  const isPending = draftZettelPendingMocId === m.id;
  row.classList.remove("hidden");
  row.innerHTML = `
    <span class="muted" style="font-size:12px;">🗺️ 顺手归入索引：<strong>${escapeHtml(m.title)}</strong></span>
    <button type="button" class="${isPending ? "secondary" : "ghost"}" style="padding:3px 9px;font-size:11.5px;border-radius:999px;" onclick="quickAddZettelToMoc('${escAttr(m.id)}')">
      ${editingZettelId ? "＋ 立刻加入" : (isPending ? "✓ 保存时自动加入" : "＋ 保存时加入")}
    </button>
  `;
}

function quickAddZettelToMoc(encodedMocId) {
  const mocId = decodeURIComponent(encodedMocId);
  const m = mocCards.find((x) => x.id === mocId);
  if (!m) return;
  if (editingZettelId) {
    m.cardIds = m.cardIds || [];
    if (!m.cardIds.includes(editingZettelId)) {
      m.cardIds.push(editingZettelId);
      m.updatedAt = nowStamp();
      saveAll();
      updateMocBadge();
      if (currentVaultMode === "moc") renderMocBox();
      showToast(`已顺手加入索引「${m.title}」🗺️`);
    }
    renderZettelMocHint();
  } else {
    draftZettelPendingMocId = draftZettelPendingMocId === mocId ? "" : mocId;
    renderZettelMocHint();
  }
}

function toggleZettelDraftTag(encodedTag) {
  const tag = decodeURIComponent(encodedTag);
  const i = draftZettelTags.indexOf(tag);
  if (i === -1) draftZettelTags.push(tag); else draftZettelTags.splice(i, 1);
  renderZettelTagPicker();
  saveZettelDraft();
}

function addZettelCustomTag() {
  const inp = document.getElementById("zettelNewTagInput");
  if (!inp) return;
  const tag = inp.value.trim().replace(/^#+/, "");
  if (!tag) return;
  if (!["金句", "启发", "待实践"].includes(tag)) {
    const idx = customTags.indexOf(tag);
    if (idx !== -1) customTags.splice(idx, 1);
    customTags.unshift(tag);
    syncVersionBadges();
  syncVaultTagOptions();
  }
  if (!draftZettelTags.includes(tag)) draftZettelTags.push(tag);
  saveAll();
  renderZettelTagPicker();
}

function getLinkTargetLabel(id) {
  const z = zettelCards.find((c) => c.id === id);
  if (z) {
    const icon = z.cardKind === "concept" ? "📘" : (z.isSeed ? "🌱" : "💡");
    return { isZettel: true, label: `${icon} ${z.code} ${(z.title || z.body || "").slice(0, 14)}` };
  }
  const n = notes.find((x) => x.id === id);
  if (n) return { isZettel: false, label: `📖 《${n.book}》${n.quote.slice(0, 12)}` };
  return null;
}

let draftZettelLinkReasons = {};

function toggleDraftCompassDir(encodedId, dirKey) {
  const id = decodeURIComponent(encodedId);
  const parsed = parseLinkReason(draftZettelLinkReasons[id] || "");
  const nextDir = parsed.dir === dirKey ? "" : dirKey;
  const formatted = formatLinkReason(nextDir, parsed.text, false);
  if (formatted) draftZettelLinkReasons[id] = formatted;
  else delete draftZettelLinkReasons[id];
  renderZettelSelectedLinks();
  saveZettelDraft();
}

function toggleDraftNoteRel(encodedId, relKey) {
  const id = decodeURIComponent(encodedId);
  const parsed = parseLinkReason(draftZettelLinkReasons[id] || "");
  const nextRel = parsed.noteRel === relKey ? "" : relKey;
  const formatted = formatLinkReason(nextRel, parsed.text, true);
  if (formatted) draftZettelLinkReasons[id] = formatted;
  else delete draftZettelLinkReasons[id];
  renderZettelSourcePreview();
  saveZettelDraft();
}

function updateDraftLinkReasonText(encodedId, textVal, isNote = false) {
  const id = decodeURIComponent(encodedId);
  const parsed = parseLinkReason(draftZettelLinkReasons[id] || "");
  const activeKey = isNote ? parsed.noteRel : parsed.dir;
  const formatted = formatLinkReason(activeKey, textVal, isNote);
  if (formatted) draftZettelLinkReasons[id] = formatted;
  else delete draftZettelLinkReasons[id];
  saveZettelDraft();
}

function renderZettelSelectedLinks() {
  const box = document.getElementById("zettelSelectedLinks");
  if (!box) return;
  const zettelLinkIds = (draftZettelLinks || []).filter((id) => zettelCards.some((x) => x.id === id));
  if (!zettelLinkIds.length) {
    box.innerHTML = `<span class="muted" style="font-size:12px;">暂未关联其他永久卡（搜卡关联后，点选东西南北即可标清关系）</span>`;
    return;
  }
  box.innerHTML = zettelLinkIds.map((id) => {
    const info = getLinkTargetLabel(id);
    if (!info) return "";
    const parsed = parseLinkReason((draftZettelLinkReasons && draftZettelLinkReasons[id]) || "");
    const activeDir = parsed.dir ? LINK_COMPASS_DIRS[parsed.dir] : null;
    const ph = activeDir ? activeDir.placeholder : "可选：先点上方方位，或直接写一句关联理由…";
    const chipsHtml = Object.values(LINK_COMPASS_DIRS).map((d) =>
      `<button type="button" class="compass-chip ${d.cls}${parsed.dir === d.key ? " active" : ""}" onclick="toggleDraftCompassDir('${escAttr(id)}', '${d.key}')">${d.full}</button>`
    ).join("");
    return `<div class="link-editor-card">
      <div class="link-editor-head">
        <span class="link-dir-flow">本卡 ──▶ <b>${escapeHtml(info.label)}</b></span>
        <button type="button" class="danger-ghost" style="padding:1px 6px;font-size:11px;flex-shrink:0;" onclick="removeZettelDraftLink('${escAttr(id)}')" title="移除关联">× 移除</button>
      </div>
      <div class="compass-chip-row">${chipsHtml}</div>
      <input type="text" class="link-reason-input" value="${escapeHtml(parsed.text)}" placeholder="${escapeHtml(ph)}" oninput="updateDraftLinkReasonText('${escAttr(id)}', this.value, false)" />
    </div>`;
  }).join("");
}

function removeZettelDraftLink(encodedId) {
  const id = decodeURIComponent(encodedId);
  draftZettelLinks = draftZettelLinks.filter((x) => x !== id);
  if (draftZettelLinkReasons) delete draftZettelLinkReasons[id];
  renderZettelSelectedLinks();
  if (typeof renderZettelEditorBacklinksAndUnlinked === "function") renderZettelEditorBacklinksAndUnlinked();
  saveZettelDraft();
}

function addZettelDraftLink(encodedId) {
  const id = decodeURIComponent(encodedId);
  const isNote = notes.some((n) => n.id === id);
  if (isNote && !draftZettelSourceNoteIds.includes(id)) draftZettelSourceNoteIds.push(id);
  if (!draftZettelLinks.includes(id)) draftZettelLinks.push(id);
  renderZettelSourcePreview();
  renderZettelSelectedLinks();
  renderZettelNoteRecommendations();
  if (typeof renderZettelEditorBacklinksAndUnlinked === "function") renderZettelEditorBacklinksAndUnlinked();
  saveZettelDraft();
  const inp = document.getElementById("zettelLinkSearch");
  if (inp) inp.value = "";
  renderZettelLinkSearch();
}

function renderZettelLinkSearch() {
  const inp = document.getElementById("zettelLinkSearch");
  const box = document.getElementById("zettelLinkResults");
  if (!inp || !box) return;
  const kw = inp.value.trim().toLowerCase();
  if (!kw) {
    box.classList.add("hidden");
    box.replaceChildren();
    return;
  }
  const tokens = kw.split(/\s+/).filter(Boolean);
  const zMatches = zettelCards
    .filter((c) => c.id !== editingZettelId && !draftZettelLinks.includes(c.id))
    .filter((c) => {
      const hay = `${c.code} ${c.title || ""} ${c.body || ""}`.toLowerCase();
      return tokens.every((tk) => hay.includes(tk));
    })
    .slice(0, 8)
    .map((c) => `<button type="button" class="zettel-link-opt" onclick="addZettelDraftLink('${escAttr(c.id)}')">🧬 <b>${highlightText(c.code, tokens)}</b> ${highlightText((c.title || c.body || "").slice(0, 28), tokens)}</button>`);

  const nMatches = notes
    .filter((n) => !draftZettelLinks.includes(n.id))
    .filter((n) => {
      const hay = `${n.book} ${n.quote || ""} ${n.thought || ""}`.toLowerCase();
      return tokens.every((tk) => hay.includes(tk));
    })
    .slice(0, 8)
    .map((n) => `<button type="button" class="zettel-link-opt" onclick="addZettelDraftLink('${escAttr(n.id)}')">📖 《${highlightText(n.book, tokens)}》${highlightText(n.quote.slice(0, 28), tokens)}</button>`);

  const all = [...zMatches, ...nMatches];
  box.classList.remove("hidden");
  box.innerHTML = all.length ? all.join("") : `<div class="muted" style="padding: 4px 6px;">没有找到匹配的卡片</div>`;
}

function jumpToZettelCard(rawId) {
  const id = zettelCards.some((z) => z.id === rawId) ? rawId : safeDecodeAttr(rawId);
  closeCardEditorModal();
  switchTab("vault");
  if (typeof expandedZettelIds !== "undefined") expandedZettelIds.add(id);
  if (appPrefs && appPrefs.zettelFilter && appPrefs.zettelFilter !== "all") {
    appPrefs.zettelFilter = "all";
  }
  const searchEl = document.getElementById("zettelSearch");
  if (searchEl && searchEl.value) searchEl.value = "";
  switchVaultMode("zettel");
  requestAnimationFrame(() => {
    const el = document.getElementById(`zcard-${id}`);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      el.classList.remove("zettel-flash");
      void el.offsetWidth;
      el.classList.add("zettel-flash");
    }
  });
}

function generateNextZettelCode() {
  // v2.4 起彻底移除父子嵌套编码，所有永久卡（含原历史子卡）统一采用自然正整数流水号
  const existing = new Set(zettelCards.map((c) => String(c.code || "").trim()));
  let maxNum = 0;
  zettelCards.forEach((c) => {
    const m = String(c.code || "").trim().match(/^(\d+)$/);
    if (m) maxNum = Math.max(maxNum, Number(m[1]));
  });
  let next = maxNum + 1;
  while (existing.has(String(next))) next++;
  return String(next);
}

function compareZettelCodes(a, b) {
  const tok = (s) => String(s || "").match(/\d+|[a-zA-Z]+|[^a-zA-Z\d]+/g) || [];
  const ta = tok(a);
  const tb = tok(b);
  const len = Math.max(ta.length, tb.length);
  for (let i = 0; i < len; i++) {
    if (ta[i] === undefined) return -1;
    if (tb[i] === undefined) return 1;
    const na = /^\d+$/.test(ta[i]);
    const nb = /^\d+$/.test(tb[i]);
    if (na && nb) {
      const diff = Number(ta[i]) - Number(tb[i]);
      if (diff !== 0) return diff;
    } else {
      const diff = ta[i].localeCompare(tb[i]);
      if (diff !== 0) return diff;
    }
  }
  return 0;
}

function switchVaultMode(mode) {
  currentVaultMode = mode;
  document.getElementById("vaultModeLitBtn").classList.toggle("active", mode === "lit");
  document.getElementById("vaultModeZetBtn").classList.toggle("active", mode === "zettel");
  document.getElementById("vaultModeMocBtn").classList.toggle("active", mode === "moc");
  document.getElementById("vaultModeGraphBtn").classList.toggle("active", mode === "graph");
  document.getElementById("vaultLitSection").classList.toggle("hidden", mode !== "lit");
  document.getElementById("vaultZettelSection").classList.toggle("hidden", mode !== "zettel");
  document.getElementById("vaultMocSection").classList.toggle("hidden", mode !== "moc");
  document.getElementById("vaultGraphSection").classList.toggle("hidden", mode !== "graph");
  const pipeBar = document.getElementById("weeklyPipelineBar");
  if (pipeBar) {
    pipeBar.classList.toggle("hidden", mode === "moc" || mode === "graph");
  }
  if (mode === "zettel") renderZettelBox();
  else if (typeof renderWeeklyPipeline === "function") renderWeeklyPipeline();
  if (mode === "moc") renderMocBox();
  if (mode === "graph") {
    requestAnimationFrame(() => renderZettelGraph(true));
    if (typeof markQuickStartStepDone === "function") markQuickStartStepDone(3);
  }
  // 图谱页自动隐藏「+ 闪念」悬浮球，避免压住底部图例与节点；离开即恢复
  const fab = document.getElementById("quickCaptureFab");
  if (fab) fab.classList.toggle("hidden", mode === "graph");
}

let zettelParentExcludeId = "";
function isDescendantCode(ancestorCode, candidateCode) {
  if (!ancestorCode || !candidateCode) return false;
  if (ancestorCode === candidateCode) return true;
  const map = new Map(zettelCards.map((x) => [x.code, x.parentCode || ""]));
  let cur = candidateCode;
  const guard = new Set();
  while (cur && !guard.has(cur)) {
    if (cur === ancestorCode) return true;
    guard.add(cur);
    cur = map.get(cur) || "";
  }
  return false;
}

function populateZettelParentOptions(selectedParent = "") {
  const hidden = document.getElementById("zettelParentSelect");
  if (hidden) hidden.value = selectedParent || "";
  if (typeof syncZettelArchiveSummary === "function") syncZettelArchiveSummary();
}

let zettelRecPage = 0;
let zettelRecMode = "notes"; // 'notes' | 'zettels'

function switchZettelRecMode(mode) {
  zettelRecMode = mode;
  zettelRecPage = 0;
  document.getElementById("recModeNotesBtn")?.classList.toggle("active", mode === "notes");
  document.getElementById("recModeZettelsBtn")?.classList.toggle("active", mode === "zettels");
  renderZettelNoteRecommendations();
  if (typeof autoLoadCloudAiForRecModal === "function") autoLoadCloudAiForRecModal();
}

function scoreZettelsForZettelDraft() {
  const parentCode = (document.getElementById("zettelParentSelect")?.value || "").trim();
  const parentCard = parentCode ? zettelCards.find((c) => c.code === parentCode) : null;
  const curTitle = (document.getElementById("zettelTitleInput")?.value || "").trim();
  const curBody = (document.getElementById("zettelBodyInput")?.value || "").trim();

  const ctxText = [
    parentCard ? `${parentCard.title || ""} ${parentCard.body || ""}` : "",
    curTitle,
    curBody
  ].join(" ");
  const ctxTags = new Set([...(parentCard?.tags || []), ...draftZettelTags]);
  const ctxConcepts = new Set(THEME_CONCEPTS.filter((w) => ctxText.includes(w)));
  const srcHidden = collectHiddenMetaFromNoteIds(draftZettelSourceNoteIds);
  const ctxDomains = new Set(
    mergeHiddenAiTerms(parseHiddenAiTerms(document.getElementById("zettelAiDomainsInput")?.value || "", 8), srcHidden.domains, 10)
      .map((x) => x.toLowerCase())
  );
  const ctxAiKws = new Set(
    mergeHiddenAiTerms(parseHiddenAiTerms(document.getElementById("zettelAiKeywordsInput")?.value || "", 12), srcHidden.keywords, 14)
      .map((x) => x.toLowerCase())
  );
  const excluded = new Set(draftZettelLinks);
  if (editingZettelId) excluded.add(editingZettelId);

  const semData = typeof getDraftSemanticScores === "function" ? getDraftSemanticScores() : null;
  const semZMap = semData && semData.enabled ? semData.zettels : null;

  const scored = [];
  for (const z of zettelCards) {
    if (excluded.has(z.id)) continue;
    if (parentCard && z.id === parentCard.id) continue;
    let score = 0;
    const reasons = [];
    const semHit = semZMap ? semZMap.get(z.id) : null;
    if (semHit) {
      score += Math.round(semHit.sim * 30);
      reasons.push(semHit.semanticBadge || `🧠 语义 ${Math.round(semHit.sim * 100)}%`);
    }
    // 隐形 AI 领域与隐性概念词跨书召回（0ms 本地零字重合命中）
    const sharedAiKws = (z.aiKeywords || []).filter((k) => ctxAiKws.has(String(k).toLowerCase()));
    if (sharedAiKws.length) {
      score += Math.min(24, sharedAiKws.length * 9);
      reasons.push(`概念:${sharedAiKws[0]}`);
    }
    const sharedAiDoms = (z.aiDomains || []).filter((d) => ctxDomains.has(String(d).toLowerCase()));
    if (sharedAiDoms.length) {
      score += Math.min(18, sharedAiDoms.length * 7);
      reasons.push(`领域:${sharedAiDoms[0]}`);
    }
    const zTags = z.tags || [];
    const sharedTags = zTags.filter((t) => ctxTags.has(t));
    if (sharedTags.length) {
      score += sharedTags.length * 6;
      reasons.push(`同标签:${sharedTags[0]}`);
    }
    const zText = `${z.title || ""} ${z.body || ""}`;
    const sharedConcepts = [];
    ctxConcepts.forEach((w) => { if (zText.includes(w)) sharedConcepts.push(w); });
    if (sharedConcepts.length) {
      score += Math.min(16, sharedConcepts.length * 4);
      reasons.push(`主题词:${sharedConcepts.slice(0, 2).join("/")}`);
    }
    if (parentCode && z.parentCode === parentCode) {
      score += 3;
      reasons.push("同父卡兄弟");
    }
    if (score === 0 && !ctxText.trim() && !ctxTags.size) {
      // 刚新建还没写字时，也可展示最新或高价值永久卡方便浏览
      score = 1;
      reasons.push("已有永久卡");
    }
    if (score > 0) scored.push({ z, score, reasons });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 20);
}

function addRecZettelAsLink(encodedId, encodedReason = "") {
  const id = decodeURIComponent(encodedId);
  const reason = encodedReason ? decodeURIComponent(encodedReason) : "";
  if (!draftZettelLinks.includes(id)) {
    draftZettelLinks.push(id);
    if (reason && !draftZettelLinkReasons[id]) draftZettelLinkReasons[id] = reason;
    renderZettelSelectedLinks();
    renderZettelNoteRecommendations();
    showToast("已建立永久卡双链 🔗");
  }
}
let zettelRecTimer = null;

function scheduleZettelNoteRecs() {
  clearTimeout(zettelRecTimer);
  zettelRecTimer = setTimeout(() => {
    zettelRecPage = 0;
    renderZettelNoteRecommendations();
    if (typeof renderZettelEditorBacklinksAndUnlinked === "function") renderZettelEditorBacklinksAndUnlinked();
    if (typeof scheduleAutoCloudAiForEditorZettels === "function") scheduleAutoCloudAiForEditorZettels(false);
    if (typeof scheduleDraftSemanticRecs === "function") scheduleDraftSemanticRecs();
  }, 220);
}

function rotateZettelNoteRecs() {
  zettelRecPage += 1;
  renderZettelNoteRecommendations();
}

function toggleInlineExpand(btn) {
  if (!btn) return;
  const box = btn.previousElementSibling;
  if (!box) return;
  const expanded = !box.classList.toggle("is-clamped");
  btn.textContent = expanded ? "收起 ▴" : "展开全文 ▾";
}

function renderExpandableTextHtml(text, threshold = 92, extraStyle = "") {
  const clean = String(text || "").trim();
  if (!clean) return "";
  if (clean.length <= threshold) {
    return `<div style="white-space:pre-wrap;${extraStyle}">${escapeHtml(clean)}</div>`;
  }
  return `<div class="expandable-text is-clamped" style="white-space:pre-wrap;${extraStyle}">${escapeHtml(clean)}</div><button type="button" class="expand-toggle-btn" onclick="event.stopPropagation();toggleInlineExpand(this)">展开全文 ▾</button>`;
}

function openZettelRecModal(mode) {
  if (mode) zettelRecMode = mode;
  renderZettelNoteRecommendations();
  const m = document.getElementById("zettelRecModal");
  if (m) {
    m.classList.remove("hidden");
    pushNavState({ tab: currentTabName, view: "modal-zettel-rec" });
  }
  if (typeof autoLoadCloudAiForRecModal === "function") autoLoadCloudAiForRecModal();
}

function closeZettelRecModal() {
  document.getElementById("zettelRecModal")?.classList.add("hidden");
}

function _extractChineseKeywords(text) {
  const stop = new Set(["这个", "那个", "一个", "我们", "你们", "他们", "自己", "因为", "所以", "如果", "但是", "而且", "就是", "不是", "可以", "应该", "需要", "没有", "已经", "其实", "非常", "如何", "什么", "为什么", "时候", "觉得", "认为", "通过", "进行", "核心", "结论", "原因", "例子", "应用", "场景"]);
  const segments = String(text || "").split(/[^\u4e00-\u9fa5A-Za-z0-9]+/).filter(Boolean);
  const kws = new Set();
  segments.forEach((seg) => {
    if (/^[A-Za-z0-9]{3,}$/.test(seg)) {
      kws.add(seg.toLowerCase());
      return;
    }
    if (seg.length >= 2 && seg.length <= 4 && !stop.has(seg)) {
      kws.add(seg);
    } else if (seg.length > 4) {
      for (let i = 0; i <= Math.min(seg.length - 2, 14); i += 2) {
        const bi = seg.slice(i, i + 2);
        if (!stop.has(bi)) kws.add(bi);
      }
    }
  });
  return Array.from(kws).slice(0, 18);
}

function scoreNotesForZettelDraft() {
  if (!notes.length) return [];
  const parentCode = (document.getElementById("zettelParentSelect")?.value || "").trim();
  const parentCard = parentCode ? zettelCards.find((c) => c.code === parentCode) : null;
  const curTitle = (document.getElementById("zettelTitleInput")?.value || "").trim();
  const curBody = (document.getElementById("zettelBodyInput")?.value || "").trim();
  const curSourceBook = (document.getElementById("zettelSourceBookInput")?.value || "").trim();

  const srcNotes = (draftZettelSourceNoteIds || []).map((id) => notes.find((n) => n.id === id)).filter(Boolean);
  const srcNoteText = srcNotes.map((n) => `${n.quote || ""} ${n.thought || ""}`).join(" ");

  const ctxText = [
    parentCard ? `${parentCard.title || ""} ${parentCard.body || ""} ${parentCard.sourceBook || ""}` : "",
    curTitle,
    curBody,
    curSourceBook,
    srcNoteText
  ].join(" ");
  const ctxTags = new Set([
    ...(parentCard?.tags || []),
    ...draftZettelTags
  ]);
  const ctxConcepts = new Set(THEME_CONCEPTS.filter((w) => ctxText.includes(w)));
  const ctxKeywords = _extractChineseKeywords(`${curTitle} ${Array.from(ctxTags).join(" ")} ${curBody.slice(0, 80)}`);
  const srcHiddenForNotes = collectHiddenMetaFromNoteIds(draftZettelSourceNoteIds);
  const ctxAiDomainsLow = new Set(
    mergeHiddenAiTerms(parseHiddenAiTerms(document.getElementById("zettelAiDomainsInput")?.value || "", 8), srcHiddenForNotes.domains, 10)
      .map((x) => x.toLowerCase())
  );
  const ctxAiKeywordsLow = new Set(
    mergeHiddenAiTerms(parseHiddenAiTerms(document.getElementById("zettelAiKeywordsInput")?.value || "", 12), srcHiddenForNotes.keywords, 14)
      .map((x) => x.toLowerCase())
  );
  const excluded = new Set([...(draftZettelLinks || []), ...(draftZettelSourceNoteIds || [])]);
  if (draftZettelSourceNoteId) excluded.add(draftZettelSourceNoteId);

  // B 方案传递：把来源书摘预制的跨书关联书摘 ID 聚合进推荐加权集合（0ms 瞬时置顶）
  const prelinkedNoteIdSet = new Set();
  (draftZettelSourceNoteIds || []).forEach((sid) => {
    const sne = noteEdits && noteEdits[sid];
    if (sne && Array.isArray(sne.aiRelatedNoteIds)) {
      sne.aiRelatedNoteIds.forEach((rid) => { if (rid && !excluded.has(rid)) prelinkedNoteIdSet.add(rid); });
    }
  });

  // 收集上下文涉及的所有书名与作者（不仅限于《》内，包含来源书目、父卡书目、溯源书摘书名）
  const mentionedBooks = new Set();
  const mentionedAuthors = new Set();
  const addBookCandidate = (raw) => {
    const clean = String(raw || "").trim().toLowerCase();
    if (clean.length >= 2) mentionedBooks.add(clean);
  };
  addBookCandidate(curSourceBook);
  if (parentCard && parentCard.sourceBook) addBookCandidate(parentCard.sourceBook);
  srcNotes.forEach((sn) => {
    addBookCandidate(sn.book);
    const au = String(sn.author || (books.find((b) => b.title === sn.book)?.author) || "").trim().toLowerCase();
    if (au.length >= 2) mentionedAuthors.add(au);
  });
  const bookMatches = ctxText.match(/《([^》]{2,30})》/g) || [];
  bookMatches.forEach((m) => addBookCandidate(m.slice(1, -1)));

  const bookMetaMap = new Map();
  (books || []).forEach((b) => {
    if (b && b.title) bookMetaMap.set(b.title, b);
  });
  const topFunnelTag = (getVisiblePurposeTags().find((t) => !t.mute) || {}).name || "洞察/观点";
  const hasAnySignal = !!(parentCard || curTitle || curBody || curSourceBook || ctxTags.size || srcNotes.length);

  const semData = typeof getDraftSemanticScores === "function" ? getDraftSemanticScores() : null;
  const semNMap = semData && semData.enabled ? semData.notes : null;

  const scored = [];
  for (const n of notes) {
    if (excluded.has(n.id) || isNoteMuted(n.id)) continue;
    let score = 0;
    const reasons = [];
    const semHit = semNMap ? semNMap.get(n.id) : null;
    if (semHit) {
      score += Math.round(semHit.sim * 26);
      reasons.push(semHit.reason || `🧠 语义 ${Math.round(semHit.sim * 100)}%`);
    }
    const bMeta = bookMetaMap.get(n.book) || {};
    const bLow = (n.book || "").toLowerCase();
    const bShort = bLow.split(/[（(:：]/)[0];
    const nAuthor = String(n.author || bMeta.author || "").trim().toLowerCase();
    const nCat = String(bMeta.category || "").toLowerCase();
    const nText = `${n.quote || ""} ${n.thought || ""} ${n.chapter || ""}`;
    const nTextLow = nText.toLowerCase();

    // 1. 同书 / 同作者匹配
    let bookHit = false;
    mentionedBooks.forEach((mb) => {
      if (!bookHit && bLow && (bLow.includes(mb) || (bShort.length >= 2 && mb.includes(bShort)))) bookHit = true;
    });
    if (bookHit) {
      score += 10;
      reasons.push("同书书摘");
    } else if (nAuthor && mentionedAuthors.has(nAuthor)) {
      score += 6;
      reasons.push("同作者");
    }

    // 2. 永久卡主题词标签 -> 匹配书摘正文/想法/书籍分类（解决标签解耦后召回下降问题）
    const topicHits = [];
    ctxTags.forEach((tag) => {
      const tLow = String(tag || "").toLowerCase();
      if (!tLow) return;
      const parts = tLow.split(/[与和及/、·]/).filter((p) => p.length >= 2);
      const textHit = nTextLow.includes(tLow) || parts.some((p) => nTextLow.includes(p));
      const catHit = nCat && (nCat.includes(tLow) || parts.some((p) => nCat.includes(p)));
      if (textHit) {
        score += 8;
        topicHits.push(tag);
      } else if (catHit) {
        score += 5;
        topicHits.push(tag);
      }
    });
    if (topicHits.length) {
      reasons.push(`契合#${topicHits[0]}`);
    }

    // 3. 概念词表匹配
    const sharedConcepts = [];
    ctxConcepts.forEach((w) => { if (nText.includes(w)) sharedConcepts.push(w); });
    if (sharedConcepts.length) {
      score += Math.min(16, sharedConcepts.length * 4);
      reasons.push(`主题词:${sharedConcepts.slice(0, 2).join("/")}`);
    }

    // 4. 轻量中文关键词匹配 + 隐形 AI 领域与隐性概念词 + 预制跨书摘关联（A+B）
    const nEditObj = noteEdits[n.id] || {};
    if (prelinkedNoteIdSet.has(n.id)) {
      score += 26;
      reasons.unshift("🔗 预制跨书关联");
    }
    const nAiKws = (nEditObj.aiKeywords || []).filter((k) => ctxAiKeywordsLow.has(String(k).toLowerCase()));
    if (nAiKws.length) {
      score += Math.min(24, nAiKws.length * 9);
      reasons.push(`概念:${nAiKws[0]}`);
    }
    const nAiDoms = (nEditObj.aiDomains || []).filter((d) => ctxAiDomainsLow.has(String(d).toLowerCase()));
    if (nAiDoms.length) {
      score += Math.min(16, nAiDoms.length * 6);
      if (!nAiKws.length) reasons.push(`领域:${nAiDoms[0]}`);
    }
    const kwHits = [];
    ctxKeywords.forEach((kw) => {
      if (nTextLow.includes(kw)) kwHits.push(kw);
    });
    if (kwHits.length) {
      score += Math.min(14, kwHits.length * 3);
      if (!sharedConcepts.length && !topicHits.length) {
        reasons.push(`关键词:${kwHits.slice(0, 2).join("/")}`);
      }
    }

    // 5. 若没有任何内容输入，也优先推荐高价值未转化书摘
    const nTags = noteEdits[n.id]?.tags || [];
    const isTopFunnel = nTags.includes(topFunnelTag);
    if (score === 0) {
      if (!hasAnySignal && (isTopFunnel || (n.thought || "").trim())) {
        score = isTopFunnel ? 4 : 2;
        reasons.push(isTopFunnel ? `高价值${topFunnelTag}` : "含个人想法");
      } else {
        continue;
      }
    } else if (isTopFunnel) {
      score += 3;
      reasons.push(topFunnelTag);
    }

    if ((n.thought || "").trim()) {
      score += 3;
      if (!reasons.includes("含个人想法")) reasons.push("含想法");
    }
    const linkedCount = getLinkedZettelsForNote(n.id).length;
    if (linkedCount === 0) score += 2;
    else score -= Math.min(3, linkedCount);

    scored.push({ note: n, score, reasons });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 36);
}

function addRecNoteAsLink(encodedId, encodedReason = "") {
  const id = decodeURIComponent(encodedId);
  const reason = encodedReason ? decodeURIComponent(encodedReason) : "";
  if (!draftZettelSourceNoteIds.includes(id)) {
    draftZettelSourceNoteIds.push(id);
  }
  if (!draftZettelLinks.includes(id)) {
    draftZettelLinks.push(id);
  }
  if (reason) {
    const curParsed = parseLinkReason(draftZettelLinkReasons[id] || "");
    if (!draftZettelLinkReasons[id] || !curParsed.noteRel) {
      draftZettelLinkReasons[id] = reason;
    }
  }
  mergeNoteHiddenMetaIntoEditor(id);
  renderZettelSourcePreview();
  renderZettelSelectedLinks();
  renderZettelNoteRecommendations();
  saveZettelDraft();
  const addedParsed = parseLinkReason(draftZettelLinkReasons[id] || "");
  const relMeta = addedParsed.noteRel ? NOTE_LINK_RELATIONS[addedParsed.noteRel] : null;
  showToast(relMeta ? `已加入顶部「📖 书摘来源」并自动标为 ${relMeta.full}` : "已加入顶部「📖 书摘来源」");
}

function insertRecNoteInspiration(encodedId) {
  const id = decodeURIComponent(encodedId);
  const n = notes.find((x) => x.id === id);
  if (!n) return;
  if (!draftZettelSourceNoteIds.includes(id)) {
    draftZettelSourceNoteIds.push(id);
  }
  if (!draftZettelLinks.includes(id)) {
    draftZettelLinks.push(id);
  }
  renderZettelSourcePreview();
  renderZettelSelectedLinks();
  const bodyEl = document.getElementById("zettelBodyInput");
  if (bodyEl) {
    const bookAuthor = formatBookAuthor(n);
    const qText = (n.quote || "").trim();
    const thText = (n.thought || "").trim();
    const mainLine = qText ? `${qText}——${bookAuthor}` : `——${bookAuthor}`;
    const snippet = thText ? `${mainLine}\n💭 ${thText}` : mainLine;
    bodyEl.value = bodyEl.value.trim() ? `${bodyEl.value.trim()}\n${snippet}` : snippet;
    saveZettelDraft();
  }
  renderZettelNoteRecommendations();
  showToast("已完整引用全文并加入顶部「📖 书摘来源」 ✨");
}

function renderZettelNoteRecommendations() {
  if (typeof renderCloudAiRecBar === "function") renderCloudAiRecBar();
  const listEl = document.getElementById("zettelNoteRecList");
  const titleEl = document.getElementById("zettelNoteRecTitle");
  const triggerBtn = document.getElementById("openZettelRecModalBtn");
  const notesTabBtn = document.getElementById("recModeNotesBtn");
  const zettelsTabBtn = document.getElementById("recModeZettelsBtn");

  const noteRecs = scoreNotesForZettelDraft();
  const zettelRecs = scoreZettelsForZettelDraft();

  if (triggerBtn) {
    const total = noteRecs.length + zettelRecs.length;
    triggerBtn.textContent = total > 0
      ? `✨ 智能推荐（书摘 ${noteRecs.length} · 卡片 ${zettelRecs.length}）`
      : "✨ 智能推荐";
  }
  if (notesTabBtn) {
    notesTabBtn.textContent = `📖 推荐书摘 (${noteRecs.length})`;
    notesTabBtn.classList.toggle("active", zettelRecMode === "notes");
  }
  if (zettelsTabBtn) {
    zettelsTabBtn.textContent = `🧬 推荐永久卡 (${zettelRecs.length})`;
    zettelsTabBtn.classList.toggle("active", zettelRecMode === "zettels");
  }

  if (!listEl) return;

  // 在线且云端 AI 主力模式正常、且当前草稿有内容时，把本机关键词列表收纳进折叠区，界面主看云端精选（断网/失败自动全展开）
  const draftLen = ((document.getElementById("zettelTitleInput")?.value || "") + (document.getElementById("zettelBodyInput")?.value || "")).trim().length;
  const collapseLocalFallback = typeof shouldSuppressLocalAiUi === "function" && shouldSuppressLocalAiUi("rec") && draftLen >= 4;
  const wrapLocalList = (innerHtml, labelText) => collapseLocalFallback
    ? `<details style="margin-top:4px;"><summary class="muted" style="cursor:pointer;font-size:11.5px;padding:4px 2px;">${labelText}（平时收起 · 点此展开 ▾）</summary><div style="display:flex;flex-direction:column;gap:8px;margin-top:6px;">${innerHtml}</div></details>`
    : innerHtml;

  if (zettelRecMode === "zettels") {
    if (!zettelRecs.length) {
      if (titleEl) titleEl.textContent = collapseLocalFallback ? "" : "暂未匹配到相关永久卡，可切回「📖 推荐书摘」或直接搜索。";
      listEl.innerHTML = collapseLocalFallback ? "" : `<div class="muted" style="font-size:12.5px;padding:12px;text-align:center;">暂无匹配的永久卡</div>`;
      return;
    }
    if (titleEl) titleEl.textContent = collapseLocalFallback ? "" : `找到 ${zettelRecs.length} 张可能相关的永久卡（含雏形卡），一键建立双链：`;
    const pageSize = 6;
    const totalPages = Math.max(1, Math.ceil(zettelRecs.length / pageSize));
    const page = zettelRecPage % totalPages;
    const slice = zettelRecs.slice(page * pageSize, page * pageSize + pageSize);
    const itemsHtml = slice.map(({ z, reasons }) => `
      <div style="background:#fff;border:1px ${z.isSeed ? "dashed #f59e0b" : "solid #e2e8f0"};border-radius:10px;padding:9px 11px;font-size:12.5px;">
        <div class="between" style="gap:6px;margin-bottom:4px;">
          <span style="font-weight:700;color:#1e293b;">${z.isSeed ? "🌱" : "🧬"} <b>${escapeHtml(z.code)}</b> ${escapeHtml(z.title || "未命名观点")}</span>
          <span style="font-size:10.5px;color:#4f46e5;background:#eef2ff;padding:1px 6px;border-radius:999px;flex-shrink:0;">${escapeHtml(reasons.slice(0, 2).join(" · "))}</span>
        </div>
        ${z.body ? renderExpandableTextHtml(z.body, 92, "color:#475569;line-height:1.5;") : ""}
        <div class="row" style="margin-top:7px;gap:6px;">
          <button type="button" class="secondary" style="padding:3px 9px;font-size:11.5px;" onclick="addRecZettelAsLink('${escAttr(z.id)}')">＋ 建立双链</button>
        </div>
      </div>
    `).join("");
    listEl.innerHTML = wrapLocalList(itemsHtml, `📂 本机关键词补充候选（${zettelRecs.length} 张）`);
    return;
  }

  const recs = noteRecs;
  if (!recs.length) {
    if (titleEl) titleEl.textContent = collapseLocalFallback ? "" : "当前还没有匹配的读书笔记，输入标题、正文、主题词或来源书目后会自动更新。";
    listEl.innerHTML = collapseLocalFallback ? "" : `<div class="muted" style="font-size:12.5px;padding:12px;text-align:center;">暂无匹配的书摘</div>`;
    return;
  }

  if (titleEl) {
    titleEl.textContent = collapseLocalFallback
      ? ""
      : `✨ 根据当前内容、书目与主题词推荐的相关书摘（共 ${recs.length} 条，长文本可原地展开）`;
  }

  const pageSize = 6;
  const totalPages = Math.max(1, Math.ceil(recs.length / pageSize));
  const page = zettelRecPage % totalPages;
  const slice = recs.slice(page * pageSize, page * pageSize + pageSize);

  const noteItemsHtml = slice.map(({ note: n, reasons }) => `
    <div style="background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:9px 11px;font-size:12.5px;">
      <div class="between" style="gap:6px;margin-bottom:4px;">
        <span style="font-weight:700;color:#1e293b;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtml(formatNoteSource(n))}">📖 ${escapeHtml(formatNoteSource(n))}</span>
        <span style="font-size:10.5px;color:#4f46e5;background:#eef2ff;padding:1px 6px;border-radius:999px;flex-shrink:0;">${escapeHtml(reasons.slice(0, 2).join(" · "))}</span>
      </div>
      ${renderExpandableTextHtml(formatNoteSource(n, { contentFirst: true }), 92, "color:#334155;line-height:1.55;")}
      ${n.thought ? renderExpandableTextHtml("💭 " + n.thought, 75, "color:#0f766e;margin-top:4px;line-height:1.45;") : ""}
      <div class="row" style="margin-top:7px;gap:5px;flex-wrap:wrap;">
        <button type="button" class="secondary" style="padding:3px 8px;font-size:11.5px;" onclick="addRecNoteAsLink('${escAttr(n.id)}')">＋ 加入书摘来源</button>
        <button type="button" class="ghost" style="padding:3px 8px;font-size:11.5px;" onclick="insertRecNoteInspiration('${escAttr(n.id)}')">📋 完整引用并关联</button>
        <button type="button" class="ghost" style="padding:3px 8px;font-size:11.5px;color:#92400e;" onclick="openSpawnSeedModal('note', '${escAttr(n.id)}')">🌱 升为雏形卡</button>
      </div>
    </div>
  `).join("");
  listEl.innerHTML = wrapLocalList(noteItemsHtml, `📂 本机关键词补充候选（${recs.length} 条）`);
}

function onZettelParentChange() {
  const parentCode = document.getElementById("zettelParentSelect").value;
  if (!editingZettelId) {
    document.getElementById("zettelCodeInput").value = generateNextZettelCode(parentCode);
    syncZettelCodeDisplay();
  }
  zettelRecPage = 0;
  renderZettelNoteRecommendations();
}

let draftZettelSourceNoteIds = [];
let zettelOpenedFromDraft = false;
let zettelDraftSaveTimer = null;

function _getAllDraftNoteSourceIds() {
  const noteIdSet = new Set(notes.map((n) => n.id));
  const merged = [];
  [...(draftZettelSourceNoteIds || []), ...(draftZettelLinks || [])].forEach((id) => {
    if (noteIdSet.has(id) && !merged.includes(id)) merged.push(id);
  });
  return merged;
}

let zettelSourceCollapsed = false;
function toggleZettelSourceFold() {
  zettelSourceCollapsed = !zettelSourceCollapsed;
  renderZettelSourcePreview();
}

function renderZettelSourcePreview() {
  const srcBox = document.getElementById("zettelSourcePreview");
  if (!srcBox) return;
  const validIds = _getAllDraftNoteSourceIds();
  draftZettelSourceNoteId = validIds[0] || "";
  if (!validIds.length) {
    srcBox.replaceChildren();
    srcBox.classList.add("hidden");
    return;
  }
  const foldHead = `
    <div class="zettel-src-fold-head">
      <span style="font-weight:700;font-size:12px;color:#92400e;">📖 书摘来源（${validIds.length} 条 · 对照改写）</span>
      <button type="button" class="prompt-chip" style="background:#fef3c7;border-color:#fde68a;color:#92400e;" onclick="toggleZettelSourceFold()">${zettelSourceCollapsed ? "展开原文 ▾" : "收起 ▴"}</button>
    </div>
  `;
  if (zettelSourceCollapsed) {
    srcBox.innerHTML = foldHead;
    srcBox.classList.remove("hidden");
    return;
  }
  srcBox.innerHTML = foldHead + validIds.map((nid) => {
    const n = notes.find((x) => x.id === nid);
    if (!n) return "";
    const parsed = parseLinkReason((draftZettelLinkReasons && draftZettelLinkReasons[nid]) || "");
    const activeRel = parsed.noteRel ? NOTE_LINK_RELATIONS[parsed.noteRel] : null;
    const ph = activeRel ? activeRel.placeholder : "可选：先点上方标签，或补一句关联理由…";
    const relChips = Object.values(NOTE_LINK_RELATIONS).map((r) =>
      `<button type="button" class="note-rel-chip${parsed.noteRel === r.key ? " active" : ""}" onclick="toggleDraftNoteRel('${escAttr(nid)}', '${r.key}')">${r.full}</button>`
    ).join("");
    return `<div class="zettel-source-item">
      <div class="between" style="gap:8px;align-items:flex-start;margin-bottom:4px;">
        <span style="font-weight:700;font-size:12px;color:#92400e;">📖 《${escapeHtml(n.book || "未知书目")}》</span>
        <button type="button" class="danger-ghost" style="padding:1px 7px;font-size:11px;flex-shrink:0;" onclick="removeDraftSourceNote('${escAttr(nid)}')" title="移除此书摘来源">× 移除</button>
      </div>
      ${renderExpandableTextHtml(formatNoteSource(n, { contentFirst: true }), 92, "color:#78350f;line-height:1.55;")}
      ${n.thought ? renderExpandableTextHtml("💭 " + n.thought, 75, "color:#0f766e;font-size:12px;margin-top:4px;line-height:1.45;") : ""}
      <div class="note-rel-chips" style="margin-top:6px;">${relChips}</div>
      <input type="text" class="link-reason-input" style="margin-top:5px;width:100%;" value="${escapeHtml(parsed.text)}" placeholder="${escapeHtml(ph)}" oninput="updateDraftLinkReasonText('${escAttr(nid)}', this.value, true)" />
    </div>`;
  }).join("");
  srcBox.classList.remove("hidden");
}

let zettelSimilarBannerExpanded = false;
function toggleZettelSimilarBanner() {
  zettelSimilarBannerExpanded = !zettelSimilarBannerExpanded;
  const body = document.getElementById("zettelSimilarAttachBody");
  const chev = document.getElementById("zettelSimilarAttachChev");
  if (body) body.classList.toggle("hidden", !zettelSimilarBannerExpanded);
  if (chev) chev.textContent = zettelSimilarBannerExpanded ? "收起 ▴" : "展开查看 ▾";
}

function renderZettelSimilarAttachBanner(note) {
  const box = document.getElementById("zettelSimilarAttachBanner");
  if (!box) return;
  zettelSimilarBannerExpanded = false;
  if (!note || editingZettelId || !zettelCards.length) {
    box.classList.add("hidden");
    box.classList.remove("is-compact");
    box.replaceChildren();
    return;
  }
  // 收紧阈值到 >=10，避免 2 字泛化词误报；默认收成 1 行胶囊不挤占标题/正文首屏
  const matches = zettelCards
    .filter((z) => !(z.sourceNoteIds || []).includes(note.id) && !(z.links || []).includes(note.id))
    .map((z) => ({ z, ...scoreZettelForNote(z, note) }))
    .filter((x) => x.score >= 10)
    .sort((a, b) => b.score - a.score)
    .slice(0, 2);
  if (!matches.length) {
    box.classList.add("hidden");
    box.classList.remove("is-compact");
    box.replaceChildren();
    return;
  }
  box.classList.remove("hidden");
  box.classList.add("is-compact");
  box.innerHTML = `
    <button type="button" class="zettel-similar-toggle-btn" onclick="toggleZettelSimilarBanner()">
      <span>💡 库里发现 ${matches.length} 张相似旧卡（可一键改挂防重）</span>
      <span id="zettelSimilarAttachChev" style="font-size:11px;flex-shrink:0;">展开查看 ▾</span>
    </button>
    <div id="zettelSimilarAttachBody" class="zettel-similar-attach-body hidden">
      ${matches.map(({ z, reason }) => `
        <div class="zettel-similar-attach-item">
          <div class="between" style="gap:6px;">
            <span style="font-weight:700;font-size:12.5px;color:#0f172a;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${z.cardKind === "concept" ? "📘" : "💡"} ${escapeHtml(z.code)} ${escapeHtml(z.title || "未命名观点")}</span>
            <span style="font-size:10.5px;color:#0369a1;background:#e0f2fe;padding:1px 6px;border-radius:999px;flex-shrink:0;">${escapeHtml(reason || "高相似")}</span>
          </div>
          ${z.body ? `<div class="muted" style="font-size:11.5px;line-height:1.45;">${escapeHtml(z.body.slice(0, 72))}${z.body.length > 72 ? "…" : ""}</div>` : ""}
          <div class="row" style="gap:6px;margin-top:2px;">
            <button type="button" class="secondary" style="padding:3px 9px;font-size:11.5px;" onclick="redirectDraftNoteToExistingZettel('${escAttr(z.id)}')">📎 直接改挂到此卡</button>
            <button type="button" class="ghost" style="padding:3px 9px;font-size:11.5px;" onclick="linkSimilarZettelInDraft('${escAttr(z.id)}')">🔗 仍建新卡并关联</button>
          </div>
        </div>
      `).join("")}
    </div>
  `;
}

function redirectDraftNoteToExistingZettel(encodedZId) {
  const zId = decodeURIComponent(encodedZId);
  const z = zettelCards.find((c) => c.id === zId);
  const nid = draftZettelSourceNoteIds[0] || draftZettelSourceNoteId;
  const n = nid ? notes.find((x) => x.id === nid) : null;
  if (!z || !n) return;
  z.sourceNoteIds = Array.isArray(z.sourceNoteIds) ? z.sourceNoteIds : [];
  if (!z.sourceNoteIds.includes(n.id)) z.sourceNoteIds.push(n.id);
  // 书摘挂入永久卡时，自动静默同步书摘的隐形学科/领域与概念词到目标永久卡
  syncHiddenMetaFromNoteToZettelCard(z, n.id);
  z.linkReasons = z.linkReasons || {};
  const chosenReason = (draftZettelLinkReasons && draftZettelLinkReasons[n.id]) || "📊 论据";
  z.linkReasons[n.id] = chosenReason;
  z.updatedAt = nowStamp();
  saveZettelsOnly();
  recordHabitAction("note", n.id);
  recordHabitAction("link", `${z.id}_${n.id}`, 1);
  closeZettelModal(true, true);
  refreshAllCardViews();
  if (currentTabName === "review") renderCarousel();
  if (typeof renderReviewNoteSearch === "function") renderReviewNoteSearch();
  showToast(`📎 已直接改挂到 [${z.code}] ${(z.title || "").slice(0, 14)}`);
  openCardPreview("zettel", z.id, true);
}

function linkSimilarZettelInDraft(encodedZId) {
  const zId = decodeURIComponent(encodedZId);
  if (!draftZettelLinks.includes(zId)) {
    draftZettelLinks.push(zId);
    if (!draftZettelLinkReasons[zId]) draftZettelLinkReasons[zId] = "⬅️ 类比";
    renderZettelSelectedLinks();
    saveZettelDraft();
  }
  const box = document.getElementById("zettelSimilarAttachBanner");
  if (box) { box.classList.add("hidden"); box.replaceChildren(); }
  showToast("🔗 已关联该旧卡（可点选东西南北调整关系）");
}

function removeDraftSourceNote(encodedId) {
  const nid = decodeURIComponent(encodedId);
  draftZettelSourceNoteIds = draftZettelSourceNoteIds.filter((x) => x !== nid);
  draftZettelLinks = draftZettelLinks.filter((x) => x !== nid);
  if (draftZettelLinkReasons) delete draftZettelLinkReasons[nid];
  renderZettelSourcePreview();
  renderZettelSelectedLinks();
  renderZettelNoteRecommendations();
  saveZettelDraft();
  showToast("已移除该书摘来源");
}

function resetZettelModalScroll() {
  const card = document.querySelector("#zettelModal .modal-card");
  if (card) card.scrollTop = 0;
}

function openZettelModal(rawZId = "", rawParentCode = "", focusField = "", caretOffset = -1) {
  const zId = (!rawZId || zettelCards.some((c) => c.id === rawZId)) ? rawZId : safeDecodeAttr(rawZId);
  const parentCode = (!rawParentCode || zettelCards.some((c) => c.code === rawParentCode)) ? rawParentCode : safeDecodeAttr(rawParentCode);
  editingZettelId = zId || "";
  zettelOpenedFromDraft = false;
  activeZettelDraftId = "";
  zettelSourceCollapsed = false;
  const existing = zId ? zettelCards.find((c) => c.id === zId) : null;
  draftZettelSourceNoteIds = existing ? [...(existing.sourceNoteIds || [])] : [];
  draftZettelSourceNoteId = draftZettelSourceNoteIds[0] || "";
  draftZettelPendingMocId = "";

  draftZettelLinkReasons = existing && existing.linkReasons ? { ...existing.linkReasons } : {};
  draftPendingSpawns = [];
  renderZettelSpawnQueueBox();
  const isEditingSeed = !!(existing && existing.isSeed);
  const queueLabel = activeSeedReviewQueue.length
    ? ` (${activeSeedReviewIndex + 1}/${activeSeedReviewQueue.length})`
    : "";
  document.getElementById("zettelModalTitle").textContent = isEditingSeed
    ? `🌱 完善雏形卡${queueLabel}`
    : (existing ? "✏️ 编辑永久卡片" : "🧬 新建永久卡片");
  const saveAsSeedBtn = document.getElementById("zettelSaveAsSeedBtn");
  const primarySaveBtn = document.getElementById("zettelPrimarySaveBtn");
  if (saveAsSeedBtn) saveAsSeedBtn.classList.toggle("hidden", !!(existing && !isEditingSeed));
  if (primarySaveBtn) primarySaveBtn.textContent = isEditingSeed ? "✨ 完善并转正" : "保存永久卡";
  populateZettelParentOptions("", zId);
  populateBookTitleDatalist();
  document.getElementById("zettelCodeInput").value = existing ? existing.code : generateNextZettelCode("");
  const advFold = document.getElementById("zettelCodeAdvanced");
  if (advFold) advFold.open = false;
  setDraftZettelKind(existing && existing.cardKind === "concept" ? "concept" : "insight");
  document.getElementById("zettelTitleInput").value = existing ? (existing.title || "") : "";
  document.getElementById("zettelBodyInput").value = existing ? (existing.body || "") : "";
  const sbInp = document.getElementById("zettelSourceBookInput");
  if (sbInp) sbInp.value = existing ? (existing.sourceBook || "") : "";
  document.getElementById("zettelSourceBookRecs")?.classList.add("hidden");
  syncZettelCodeDisplay();
  toggleZettelArchiveFold(focusField === "sourceBook" || focusField === "code");
  const initMeta = existing
    ? { domains: existing.aiDomains || [], keywords: existing.aiKeywords || [] }
    : collectHiddenMetaFromNoteIds(draftZettelSourceNoteIds);
  syncZettelAiMetaInputs(initMeta.domains, initMeta.keywords);
  draftZettelTags = existing ? [...(existing.tags || [])] : [];
  draftZettelLinks = existing ? [...(existing.links || [])] : [];
  // 兼容旧入口传入的 parentCode：自动转成一条「⬆️ 溯源」连线，彻底统一到东西南北体系
  if (!existing && parentCode) {
    const pCard = zettelCards.find((c) => c.code === parentCode);
    if (pCard && !draftZettelLinks.includes(pCard.id)) {
      draftZettelLinks.push(pCard.id);
      draftZettelLinkReasons[pCard.id] = "⬆️ 溯源";
    }
  }
  renderZettelSimilarAttachBanner(null);
  zettelTagsExpanded = false;
  renderZettelTagPicker();
  renderZettelSelectedLinks();
  const lInp = document.getElementById("zettelLinkSearch");
  if (lInp) lInp.value = "";
  renderZettelLinkSearch();
  zettelRecPage = 0;
  renderZettelNoteRecommendations();
  renderZettelMocHint();
  if (typeof renderZettelEditorBacklinksAndUnlinked === "function") renderZettelEditorBacklinksAndUnlinked();

  renderZettelSourcePreview();

  checkZettelDraftBanner();
  zettelInitialSnap = getZettelModalSnapshot();
  document.getElementById("zettelModal").classList.remove("hidden");
  resetZettelModalScroll();
  if (typeof scheduleAutoCloudAiForEditorZettels === "function") scheduleAutoCloudAiForEditorZettels(true);
  pushNavState({ tab: currentTabName, view: "modal-zettel" });
  if (focusField) {
    const map = { title: "zettelTitleInput", body: "zettelBodyInput", code: "zettelCodeInput", sourceBook: "zettelSourceBookInput" };
    focusInputAtOffset(document.getElementById(map[focusField] || "zettelBodyInput"), caretOffset);
  }
}

function openZettelFromNote(encodedNoteId) {
  const noteId = decodeURIComponent(encodedNoteId);
  const n = notes.find((x) => x.id === noteId);
  if (!n) return;
  editingZettelId = "";
  zettelOpenedFromDraft = false;
  activeZettelDraftId = "";
  zettelSourceCollapsed = false;
  draftZettelSourceNoteIds = [noteId];
  draftZettelSourceNoteId = noteId;
  draftZettelLinkReasons = {};
  draftPendingSpawns = [];
  renderZettelSpawnQueueBox();
  const ne = noteEdits[noteId] || { tags: [], extra: "" };

  draftZettelPendingMocId = "";
  document.getElementById("zettelModalTitle").textContent = "🧬 提炼为永久卡片";
  const saveAsSeedBtn = document.getElementById("zettelSaveAsSeedBtn");
  const primarySaveBtn = document.getElementById("zettelPrimarySaveBtn");
  if (saveAsSeedBtn) saveAsSeedBtn.classList.remove("hidden");
  if (primarySaveBtn) primarySaveBtn.textContent = "保存永久卡";
  populateZettelParentOptions("", "");
  populateBookTitleDatalist();
  document.getElementById("zettelCodeInput").value = generateNextZettelCode("");
  const advFold = document.getElementById("zettelCodeAdvanced");
  if (advFold) advFold.open = false;
  setDraftZettelKind("insight");
  document.getElementById("zettelTitleInput").value = "";
  document.getElementById("zettelBodyInput").value = [ne.extra, n.thought].filter(Boolean).join("\n");
  const sbInp = document.getElementById("zettelSourceBookInput");
  if (sbInp) sbInp.value = n.book || "";
  document.getElementById("zettelSourceBookRecs")?.classList.add("hidden");
  syncZettelCodeDisplay();
  toggleZettelArchiveFold(false);
  // 从书摘提炼永久卡时，自动静默继承书摘的隐形领域与隐性概念词
  syncZettelAiMetaInputs(ne.aiDomains || [], ne.aiKeywords || []);
  draftZettelTags = (ne.tags || []).filter((t) => !getAllPurposeTags().some((p) => p.name === t));
  draftZettelLinks = [];
  zettelTagsExpanded = false;
  renderZettelTagPicker();
  renderZettelMocHint();
  renderZettelSelectedLinks();
  const lInp = document.getElementById("zettelLinkSearch");
  if (lInp) lInp.value = "";
  renderZettelLinkSearch();
  zettelRecPage = 0;
  renderZettelNoteRecommendations();
  if (typeof renderZettelEditorBacklinksAndUnlinked === "function") renderZettelEditorBacklinksAndUnlinked();

  renderZettelSourcePreview();
  renderZettelSimilarAttachBanner(n);

  checkZettelDraftBanner();
  zettelInitialSnap = getZettelModalSnapshot();
  document.getElementById("zettelModal").classList.remove("hidden");
  resetZettelModalScroll();
  if (typeof scheduleAutoCloudAiForEditorZettels === "function") scheduleAutoCloudAiForEditorZettels(true);
  pushNavState({ tab: currentTabName, view: "modal-zettel" });
}

let zettelInitialSnap = "";
function getZettelModalSnapshot() {
  return JSON.stringify({
    code: document.getElementById("zettelCodeInput")?.value || "",
    parent: document.getElementById("zettelParentSelect")?.value || "",
    title: document.getElementById("zettelTitleInput")?.value || "",
    body: document.getElementById("zettelBodyInput")?.value || "",
    book: document.getElementById("zettelSourceBookInput")?.value || "",
    tags: [...(draftZettelTags || [])],
    links: [...(draftZettelLinks || [])],
    linkReasons: { ...(draftZettelLinkReasons || {}) },
    sourceNoteIds: [...(draftZettelSourceNoteIds || [])]
  });
}

function closeZettelModal(force = false, discardAutoDraft = false) {
  if (zettelDraftSaveTimer) {
    clearTimeout(zettelDraftSaveTimer);
    zettelDraftSaveTimer = null;
  }
  const isDirty = !force && zettelInitialSnap && getZettelModalSnapshot() !== zettelInitialSnap;
  if (isDirty) {
    const t = (document.getElementById("zettelTitleInput")?.value || "").trim();
    const b = (document.getElementById("zettelBodyInput")?.value || "").trim();
    if (appPrefs.autoSaveOnClose) {
      if (t || b) {
        saveZettelModal({ skipPreview: true });
        return;
      }
    } else {
      openConfirmModal(
        "未保存的修改",
        "当前永久卡片有尚未保存的修改，关闭前要保存吗？",
        () => {
          if (t || b) saveZettelModal({ skipPreview: true });
          else closeZettelModal(true, true);
        },
        "保存并关闭",
        "放弃修改",
        () => { closeZettelModal(true, true); }
      );
      return;
    }
  }
  if (discardAutoDraft && !editingZettelId && !zettelOpenedFromDraft && activeZettelDraftId) {
    zettelDrafts = zettelDrafts.filter((d) => d.id !== activeZettelDraftId);
    saveDraftsOnly();
    updateZettelDraftBadge();
    renderZettelDraftsDrawer();
  }
  zettelInitialSnap = "";
  document.getElementById("zettelModal").classList.add("hidden");
  editingZettelId = "";
  activeZettelDraftId = "";
  zettelOpenedFromDraft = false;
  draftZettelSourceNoteId = "";
  draftZettelSourceNoteIds = [];
  draftZettelLinkReasons = {};
  draftPendingSpawns = [];
  if (force !== "keepQueue") {
    activeSeedReviewQueue = [];
    activeSeedReviewIndex = 0;
  }
  renderZettelSpawnQueueBox();
}

function saveZettelModal(opts = {}) {
  const code = document.getElementById("zettelCodeInput").value.trim() || generateNextZettelCode("");
  const parentCode = (document.getElementById("zettelParentSelect")?.value || "").trim();
  const title = document.getElementById("zettelTitleInput").value.trim();
  const body = document.getElementById("zettelBodyInput").value.trim();
  const tags = [...draftZettelTags];
  const links = [...draftZettelLinks];

  if (!title && !body) {
    showToast("请至少填写观点标题或正文");
    return;
  }

  const dupCard = zettelCards.find((c) => c.code === code && c.id !== editingZettelId);
  if (dupCard) {
    showToast(`编号 ${code} 已被「${(dupCard.title || "未命名").slice(0, 12)}」占用，请换一个编号`);
    return;
  }

  const sourceBookVal = (document.getElementById("zettelSourceBookInput")?.value || "").trim();
  const inheritedFromSources = collectHiddenMetaFromNoteIds(draftZettelSourceNoteIds);
  const finalAiDomains = mergeHiddenAiTerms(parseHiddenAiTerms(document.getElementById("zettelAiDomainsInput")?.value || "", 8), inheritedFromSources.domains, 8);
  const finalAiKeywords = mergeHiddenAiTerms(parseHiddenAiTerms(document.getElementById("zettelAiKeywordsInput")?.value || "", 12), inheritedFromSources.keywords, 12);
  const nowTs = nowStamp();
  const wasNew = !editingZettelId;
  let savedId = editingZettelId;
  let touchedMoc = false;
  if (editingZettelId) {
    const card = zettelCards.find((c) => c.id === editingZettelId);
    if (card) {
      if (parentCode && isDescendantCode(card.code, parentCode)) {
        showToast("不能将自己或自己的子卡设为父卡（会形成循环）");
        return;
      }
      const oldCode = card.code;
      const kindChanged = card.cardKind !== draftZettelKind;
      card.code = code;
      card.parentCode = "";
      card.cardKind = draftZettelKind;
      if (kindChanged) card.aiKindChecked = true;
      card.title = title;
      card.body = body;
      card.tags = tags;
      card.links = links;
      card.linkReasons = { ...(draftZettelLinkReasons || {}) };
      card.sourceNoteIds = [...draftZettelSourceNoteIds];
      card.sourceBook = sourceBookVal;
      card.aiDomains = finalAiDomains;
      card.aiKeywords = finalAiKeywords;
      card.isSeed = !!opts.keepAsSeed;
      card.updatedAt = nowTs;
      if (oldCode && oldCode !== code) {
        zettelCards.forEach((child) => {
          if (child.parentCode === oldCode) {
            child.parentCode = code;
            child.updatedAt = nowTs;
          }
        });
        if (collapsedZettelCodes.has(oldCode)) {
          collapsedZettelCodes.delete(oldCode);
          collapsedZettelCodes.add(code);
        }
      }
    }
    showToast(opts.keepAsSeed ? `🌱 已暂存雏形卡 ${code}` : `已更新永久卡 ${code}`);
  } else {
    const srcNote = draftZettelSourceNoteIds[0] ? notes.find((n) => n.id === draftZettelSourceNoteIds[0]) : null;
    savedId = `z_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    zettelCards.push({
      id: savedId,
      code,
      parentCode: "",
      cardKind: draftZettelKind,
      title,
      body,
      tags,
      links,
      linkReasons: { ...(draftZettelLinkReasons || {}) },
      sourceNoteIds: [...draftZettelSourceNoteIds],
      sourceBook: sourceBookVal || (srcNote ? srcNote.book : ""),
      aiDomains: finalAiDomains,
      aiKeywords: finalAiKeywords,
      isSeed: !!opts.keepAsSeed,
      createdAt: nowTs,
      updatedAt: nowTs
    });
    if (draftZettelPendingMocId) {
      const pm = mocCards.find((m) => m.id === draftZettelPendingMocId);
      if (pm) {
        pm.cardIds = pm.cardIds || [];
        if (!pm.cardIds.includes(savedId)) pm.cardIds.push(savedId);
        pm.updatedAt = nowTs;
        touchedMoc = true;
      }
      draftZettelPendingMocId = "";
    }
    const createdLabel = opts.keepAsSeed
      ? `🌱 已暂存雏形卡 ${code}`
      : `已创建${draftZettelKind === "concept" ? "概念卡" : "永久卡"} ${code}`;
    showToast(
      createdLabel,
      3800,
      { label: "🃏 查看卡片", onClick: () => openCardPreview("zettel", escAttr(savedId), true) }
    );
  }

  if (zettelDraftSaveTimer) { clearTimeout(zettelDraftSaveTimer); zettelDraftSaveTimer = null; }
  safeStorage.removeItem(ZETTEL_DRAFT_KEY);
  if (activeZettelDraftId) { zettelDrafts = zettelDrafts.filter((d) => d.id !== activeZettelDraftId); activeZettelDraftId = ""; }
  saveZettelsOnly();
  saveDraftsOnly();
  if (touchedMoc) saveMocsOnly();
  if (wasNew) {
    recordHabitAction("zettel", savedId, 1);
    if (draftZettelSourceNoteIds.length) recordHabitAction("note", draftZettelSourceNoteIds[0]);
    if (links.length) recordHabitAction("link", savedId, links.length);
    if (typeof cleanupUntouchedSampleData === "function") {
      const cleaned = cleanupUntouchedSampleData(true);
      if (cleaned && (cleaned.removedBooks > 0 || cleaned.removedNotes > 0)) {
        saveAll();
        updateSummary();
        renderShelf();
        renderBooks();
        pickFiveNotes();
      }
    }
  }
  // 若存在待关联雏形卡队列，立即落库为无父子扁平雏形卡并建立东西南北双向关联
  const spawnedIds = [];
  if (draftPendingSpawns.length && savedId) {
    const curCard = zettelCards.find((x) => x.id === savedId);
    const curMocs = mocCards.filter((m) => (m.cardIds || []).includes(savedId));
    draftPendingSpawns.forEach((sp) => {
      const spId = `z_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const spCode = generateNextZettelCode();
      const srcN = sp.noteId ? notes.find((n) => n.id === sp.noteId) : null;
      const spTags = sp.inheritTopic && curCard ? [...(curCard.tags || [])] : [];
      const dirKey = LINK_COMPASS_DIRS[sp.compassDir] ? sp.compassDir : "S";
      const forwardReason = formatLinkReason(dirKey, sp.reason || "", false);
      const newSeed = {
        id: spId,
        code: spCode,
        parentCode: "",
        cardKind: sp.cardKind === "concept" ? "concept" : "insight",
        title: sp.title || (srcN ? (srcN.quote || "").slice(0, 26) : "待完善的雏形观点"),
        body: "",
        tags: spTags,
        links: [],
        linkReasons: {},
        sourceNoteIds: srcN ? [srcN.id] : [],
        sourceBook: srcN ? srcN.book : (curCard ? curCard.sourceBook || "" : ""),
        isSeed: true,
        createdAt: nowTs,
        updatedAt: nowTs
      };
      zettelCards.push(newSeed);
      if (curCard) {
        curCard.links = curCard.links || [];
        if (!curCard.links.includes(spId)) curCard.links.push(spId);
        curCard.linkReasons = curCard.linkReasons || {};
        curCard.linkReasons[spId] = forwardReason;
      }
      if (sp.inheritTopic && curMocs.length) {
        curMocs.forEach((m) => {
          m.cardIds = m.cardIds || [];
          if (!m.cardIds.includes(spId)) m.cardIds.push(spId);
          m.updatedAt = nowTs;
          touchedMoc = true;
        });
      }
      spawnedIds.push(spId);
    });
    saveZettelsOnly();
    if (touchedMoc) saveMocsOnly();
  }

  // 若已开启本地 AI 智能双链，后台自动增量计算刚保存卡片（及衍生雏形卡）的语义向量
  if (typeof queueSingleCardEmbed === "function") {
    const savedObj = savedId ? zettelCards.find((x) => x.id === savedId) : null;
    if (savedObj) queueSingleCardEmbed(savedObj);
    if (spawnedIds.length) {
      spawnedIds.forEach((sid) => {
        const spObj = zettelCards.find((x) => x.id === sid);
        if (spObj) queueSingleCardEmbed(spObj);
      });
    }
  }

  // 判断是否进入连续完善雏形卡队列
  let nextSeedIdToOpen = "";
  if (spawnedIds.length) {
    activeSeedReviewQueue = [...spawnedIds];
    activeSeedReviewIndex = 0;
    nextSeedIdToOpen = activeSeedReviewQueue[0];
  } else if (activeSeedReviewQueue.length && activeSeedReviewIndex + 1 < activeSeedReviewQueue.length) {
    activeSeedReviewIndex += 1;
    nextSeedIdToOpen = activeSeedReviewQueue[activeSeedReviewIndex];
  }

  closeZettelModal(nextSeedIdToOpen ? "keepQueue" : true);
  updateZettelDraftBadge();
  renderZettelDraftsDrawer();
  refreshAllCardViews();

  if (nextSeedIdToOpen) {
    setTimeout(() => {
      openZettelModal(nextSeedIdToOpen);
      showToast(`🌱 已自动打开第 ${activeSeedReviewIndex + 1}/${activeSeedReviewQueue.length} 张衍生雏形卡，退出也会自动保留`);
    }, 60);
  }
}

function deleteZettelCard(id) {
  const card = zettelCards.find((c) => c.id === id);
  if (!card) return;
  const directKids = zettelCards.filter((x) => x.parentCode === card.code);
  const kidNote = directKids.length
    ? `（其 ${directKids.length} 张直属子卡将自动提升挂到${card.parentCode ? `「${card.parentCode}」` : "主干父卡"}，删除后可在回收站无损恢复）`
    : "（移入回收站后，双链与所属索引均可无损恢复）";
  openConfirmModal(
    "移入回收站",
    `确定要删除永久卡「${card.code} ${card.title || ""}」吗？${kidNote}`,
    () => {
      const incomingLinkIds = [];
      zettelCards.forEach((x) => {
        if (x.id !== id && Array.isArray(x.links) && x.links.includes(id)) {
          incomingLinkIds.push(x.id);
          x.links = x.links.filter((tid) => tid !== id);
        }
      });
      const mocRefs = [];
      mocCards.forEach((m) => {
        const pos = (m.cardIds || []).indexOf(id);
        if (pos !== -1) {
          mocRefs.push({ mocId: m.id, index: pos });
          m.cardIds.splice(pos, 1);
        }
      });
      const reparentedChildIds = [];
      directKids.forEach((ch) => {
        reparentedChildIds.push({ childId: ch.id, oldParentCode: ch.parentCode });
        ch.parentCode = card.parentCode || "";
      });
      trashZettels.unshift({
        card: structuredClone(card),
        restoreSnapshot: { incomingLinkIds, mocRefs, reparentedChildIds },
        deletedAt: nowStamp()
      });
      lastDeletedTrashTab = "zettels";
      zettelCards = zettelCards.filter((c) => c.id !== id);
      saveZettelsOnly();
      saveMocsOnly();
      updateSummary();
      refreshAllCardViews();
      showToast(directKids.length
        ? `已移入回收站（${directKids.length} 张子卡已自动提升，可随时无损恢复）`
        : "已移入回收站，可随时无损恢复");
    },
    "移入回收站"
  );
}

function updateZettelBadge() {
  const el = document.getElementById("zettelCountBadge");
  if (el) el.textContent = zettelCards.length ? `(${zettelCards.length})` : "";
  if (typeof updateVaultOverviewCount === "function") updateVaultOverviewCount();
}

function toggleZettelToolsDrawer() {
  const drawer = document.getElementById("zettelToolsDrawer");
  const btn = document.getElementById("zettelToolsToggleBtn");
  if (!drawer || !btn) return;
  const isOpening = drawer.classList.contains("hidden");
  drawer.classList.toggle("hidden", !isOpening);
  btn.classList.toggle("open", isOpening);
  btn.setAttribute("aria-expanded", isOpening ? "true" : "false");
}

function clearZettelActiveFilter() {
  const searchEl = document.getElementById("zettelSearch");
  if (searchEl) searchEl.value = "";
  setZettelFilter("all");
}

function onZettelRowClick(event, id) {
  if (event && event.target && event.target.closest("button, a, input, select, textarea, .zettel-link-pill, .expand-toggle-btn, .zettel-backlink-ctx-card, .zettel-unlinked-pill, .zettel-unlinked-box, .zettel-hier-crumb, .zettel-child-tree-item")) {
    return;
  }
  if (expandedZettelIds.has(id)) expandedZettelIds.delete(id);
  else expandedZettelIds.add(id);
  renderZettelBox();
}

function renderZettelBox() {
  updateZettelBadge();
  updateZettelDraftBadge();
  const seedCnt = zettelCards.filter((c) => !!c.isSeed).length;
  const conceptCnt = zettelCards.filter((c) => c.cardKind === "concept").length;
  const insightCnt = zettelCards.length - conceptCnt;
  const orphanCnt = zettelCards.filter((c) => getZettelLinkCount(c) === 0).length;
  const unindexedCnt = zettelCards.filter((c) => !isZettelInAnyMoc(c)).length;
  const curFilter = (appPrefs.zettelFilter === "trunk" ? "all" : appPrefs.zettelFilter) || "all";
  renderSeedReminderBanner(seedCnt);

  const filterStrip = document.getElementById("zettelFilterStrip");
  if (filterStrip) {
    const showTypeChips = curFilter === "all" || curFilter === "insight" || curFilter === "concept";
    filterStrip.classList.toggle("hidden", !showTypeChips);
    if (showTypeChips) {
      // 仅保留观点卡与概念卡；回看全部直接点上方看板「全部卡片」，或再点一次当前激活胶囊取消筛选
      const filters = [
        { id: "insight", label: `💡 观点卡 ${insightCnt}` },
        { id: "concept", label: `📘 概念卡 ${conceptCnt}` }
      ];
      filterStrip.innerHTML = filters.map((f) => {
        const isActive = curFilter === f.id;
        const nextFilter = isActive ? "all" : f.id;
        return `<button type="button" class="lit-chip ${isActive ? "active" : ""}" onclick="setZettelFilter('${nextFilter}')" aria-pressed="${isActive ? "true" : "false"}">${f.label}</button>`;
      }).join("");
    } else {
      filterStrip.replaceChildren();
    }
  }
  renderSortBar("zettelSortBar", "zettel", [
    { field: "code", label: "编号", defaultDir: "asc" },
    { field: "updatedAt", label: "编辑时间", defaultDir: "desc" },
    { field: "createdAt", label: "创建时间", defaultDir: "desc" }
  ]);
  const zSort = (appPrefs.sorts && appPrefs.sorts.zettel) || { field: "code", dir: "asc" };
  const toolsBtn = document.getElementById("zettelToolsToggleBtn");
  if (toolsBtn) {
    const sortLabelMap = { code: "编号", updatedAt: "编辑时间", createdAt: "创建时间" };
    toolsBtn.innerHTML = renderSortTriggerHtml(sortLabelMap[zSort.field] || "排序", zSort.dir, curFilter !== "all");
  }
  const sortMul = zSort.dir === "asc" ? 1 : -1;

  const kw = (document.getElementById("zettelSearch")?.value || "").trim().toLowerCase();
  const tokens = kw ? kw.split(/\s+/).filter(Boolean) : [];
  const sorted = [...zettelCards]
    .filter((c) => {
      if (curFilter === "seed" && !c.isSeed) return false;
      if (curFilter === "concept" && c.cardKind !== "concept") return false;
      if (curFilter === "insight" && c.cardKind === "concept") return false;
      if (curFilter === "orphan" && getZettelLinkCount(c) > 0) return false;
      if (curFilter === "unindexed" && isZettelInAnyMoc(c)) return false;
      if (!tokens.length) return true;
      const hay = `${c.code} ${c.title || ""} ${c.body || ""} ${c.sourceBook || ""} ${(c.tags || []).join(" ")}`.toLowerCase();
      return tokens.every((tk) => hay.includes(tk));
    })
    .sort((a, b) => {
      if (zSort.field === "updatedAt") return sortMul * ((a.updatedAt || "").localeCompare(b.updatedAt || "")) || compareZettelCodes(a.code, b.code);
      if (zSort.field === "createdAt") return sortMul * ((a.createdAt || "").localeCompare(b.createdAt || "")) || compareZettelCodes(a.code, b.code);
      return sortMul * compareZettelCodes(a.code, b.code);
    });

  lastFilteredZettelIds = sorted.map((c) => c.id);
  const activeFilterBanner = document.getElementById("zettelActiveFilterBanner");
  if (activeFilterBanner) {
    activeFilterBanner.classList.add("hidden");
  }
  const batchMocBtn = document.getElementById("zettelBatchMocBtn");
  if (batchMocBtn) {
    batchMocBtn.classList.add("hidden");
  }

  const box = document.getElementById("zettelList");
  if (!box) return;
  renderWeeklyPipeline();
  if (!sorted.length) {
    if (zettelCards.length === 0 && curFilter === "all" && !tokens.length) {
      cachedStarterSuggestions = getSuggestedStarterParents();
      box.innerHTML = `
        <div class="starter-parents-card">
          <div style="font-weight:700;font-size:14.5px;color:#1e1b4b;margin-bottom:4px;">🌱 还没有永久卡？选 1~3 张起手概念卡开始吧</div>
          <div class="muted" style="font-size:12px;margin-bottom:8px;">已结合你的书架分类与高频主题词为你推荐（勾选后再生成，绝不强行写入）：</div>
          ${cachedStarterSuggestions.map((s, idx) => `
            <label class="starter-parent-opt">
              <input type="checkbox" name="starterParentChk" value="${idx}" checked />
              <div>
                <div style="font-weight:700;font-size:13.5px;color:#0f172a;">📘 ${escapeHtml(s.title)}</div>
                <div class="muted" style="font-size:11.5px;margin-top:2px;">${escapeHtml(s.desc)}</div>
              </div>
            </label>
          `).join("")}
          <div class="row" style="margin-top:10px;gap:8px;">
            <button type="button" style="flex:1;padding:8px 12px;font-size:13px;" onclick="createSelectedStarterParents()">✨ 一键生成选中的起手卡片</button>
            <button type="button" class="ghost" style="padding:8px 10px;font-size:12.5px;" onclick="openZettelModal()">＋ 手动新建</button>
          </div>
        </div>
      `;
      return;
    }
    const emptyMsg = curFilter === "seed"
      ? "太棒了！所有雏形卡都已完善。"
      : curFilter === "orphan"
        ? "太棒了！当前没有孤立卡，所有永久卡都已融入知识网络。"
        : curFilter === "unindexed"
          ? "所有永久卡都已归入主题索引 (MOC)！"
          : "还没有匹配的永久卡片。你可以点「＋ 新建」，或者在随机回顾中提炼你的第一个独立观点。";
    box.innerHTML = `<div class="muted" style="padding: 16px 8px; text-align: center;">${emptyMsg}</div>`;
    return;
  }

  // 扁平原子化列表（彻底卸载父子编码树缩进负担，改由东西南北双链 + MOC 索引构建知识结构）
  // 预建书摘 O(1) 索引，避免上百张卡片渲染时对全库数千条书摘反复线性扫描
  const noteById = new Map(notes.map((n) => [n.id, n]));
  const rowsHtml = sorted.map((c) => {
    const isExpanded = expandedZettelIds.has(c.id);
    const isConcept = c.cardKind === "concept";

    const allLinkedNoteIds = [];
    [...(c.sourceNoteIds || []), ...(c.links || [])].forEach((nid) => {
      if (noteById.has(nid) && !allLinkedNoteIds.includes(nid)) allLinkedNoteIds.push(nid);
    });
    const srcNote = allLinkedNoteIds.length ? noteById.get(allLinkedNoteIds[0]) : null;
    const lrMap = c.linkReasons || {};
    const totalLinkCount = getZettelLinkCount(c);
    const bookLabel = srcNote?.book || c.sourceBook || "";
    const shortDate = (c.updatedAt || c.createdAt || "").slice(5, 10);

    const previewText = c.body
      ? highlightText(c.body, tokens)
      : (srcNote ? `“${highlightText(srcNote.quote || "", tokens)}”` : (c.isSeed ? "尚未填写观点正文，点击下方「去完善」继续补充" : ""));

    const collapsedHtml = `
      ${previewText ? `<div class="outline-preview" data-dbl-field="body">${previewText}</div>` : ""}
      <div class="outline-meta-line">
        ${isConcept ? `<span class="zettel-concept-badge">📘 概念</span><span class="outline-meta-sep">·</span>` : ""}
        ${bookLabel ? `<span style="max-width: 165px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">📖 《${escapeHtml(bookLabel)}》</span><span class="outline-meta-sep">·</span>` : ""}
        <span>🔗 ${totalLinkCount}</span>${allLinkedNoteIds.length ? `<span class="outline-meta-sep">·</span><span>📝 ${allLinkedNoteIds.length} 摘</span>` : ""}
        ${(c.tags || []).slice(0, 2).map((t) => `<span class="outline-meta-sep">·</span><span>#${escapeHtml(t)}</span>`).join("")}
        ${c.isSeed ? `<span class="outline-meta-sep">·</span><span class="outline-meta-seed">🌱 待完善</span>` : ""}
        ${totalLinkCount === 0 ? `<span class="outline-meta-sep">·</span><span class="outline-meta-orphan">孤立</span>` : ""}
        ${shortDate ? `<span style="margin-left: auto; color: #94a3b8; font-size: 11px;">${escapeHtml(shortDate)}</span>` : ""}
      </div>
    `;

    let expandedHtml = "";
    if (isExpanded) {
      const tagsHtml = (c.tags || []).map((t) => `<span class="tag-btn active" style="font-size: 11.5px; padding: 3px 8px;">#${escapeHtml(t)}</span>`).join(" ");
      const srcHtml = allLinkedNoteIds.length
        ? `<div class="zettel-source-stack" style="margin-top:8px;margin-bottom:6px;">${allLinkedNoteIds.map((nid) => {
            const sn = noteById.get(nid);
            if (!sn) return "";
            const rBadge = lrMap[nid] ? renderLinkReasonBadgeHtml(lrMap[nid], false) : "";
            const rTxt = rBadge ? `<div style="margin-top:4px;font-size:11.5px;">${rBadge}</div>` : "";
            return `<div class="zettel-source-item" style="padding:8px 10px;font-size:12.5px;">
              <div style="font-weight:700;font-size:11.5px;color:#92400e;margin-bottom:2px;">📖 书摘来源</div>
              ${renderExpandableTextHtml(formatNoteSource(sn, { contentFirst: true }), 110, "color:#78350f;line-height:1.55;")}
              ${rTxt}
            </div>`;
          }).join("")}</div>`
        : (c.sourceBook ? `<div class="muted" data-dbl-field="sourceBook" style="font-size: 12px; margin-top: 6px;">📖 来源书目：《${escapeHtml(c.sourceBook)}》</div>` : "");
      const compass = getZettelCompassNeighbors(c);
      const compassOrder = ["N", "S", "W", "E", "OTHER"];
      const unifiedLinkPills = [];
      compassOrder.forEach((dk) => {
        (compass[dk] || []).forEach((it) => {
          const tz = it.card;
          const dm = it.dir ? LINK_COMPASS_DIRS[it.dir] : null;
          const dirCls = dm ? ` ${dm.cls}` : "";
          const prefix = dm ? `${dm.full} ` : "🔗 ";
          const subTxt = it.text ? `<span class="link-reason-text">(${escapeHtml(it.text)})</span>` : "";
          const viaDir = it.dir || "S";
          unifiedLinkPills.push(`<span class="zettel-link-pill${tz.isSeed ? " seed-pill" : ""}${dirCls}" onclick="event.stopPropagation(); openCardPreview('zettel', '${escAttr(tz.id)}', true, false, { originType: 'zettel', originId: '${escAttr(c.id)}', viaDir: '${viaDir}', viaLabel: '${escAttr((dm ? dm.full : "关联") + (it.text ? "·" + it.text.slice(0, 8) : ""))}', fromCode: '${escAttr(c.code)}' })">${prefix}${tz.cardKind === "concept" ? "📘 " : (tz.isSeed ? "🌱 " : "")}${escapeHtml(tz.code)} ${escapeHtml((tz.title || tz.body || "").slice(0, 12))}${subTxt}</span>`);
        });
      });
      const unlinkedList = findUnlinkedMentions(c, 4);
      const unlinkedOpen = expandedUnlinkedZettelIds.has(c.id);
      const unlinkedPillHtml = unlinkedList.length
        ? `<span class="zettel-unlinked-pill" onclick="event.stopPropagation(); toggleVaultUnlinkedBox('${escAttr(c.id)}')">🔍 发现 ${unlinkedList.length} 处潜在关联 ${unlinkedOpen ? "▴" : "▾"}</span>`
        : "";
      const unlinkedBoxHtml = (unlinkedList.length && unlinkedOpen)
        ? `<div class="zettel-unlinked-box" onclick="event.stopPropagation()">
            <div class="zettel-unlinked-head">
              <span>🔍 潜在未链接关联（点卡叠栈预览或一键补链）</span>
            </div>
            ${unlinkedList.map((u) => `
              <div class="zettel-unlinked-item">
                <div class="zettel-unlinked-info" onclick="openCardPreview('zettel', '${escAttr(u.card.id)}', true, false, { originType: 'zettel', originId: '${escAttr(c.id)}', viaDir: 'W', viaLabel: '${escAttr(u.directionHint)}', fromCode: '${escAttr(c.code)}' })">
                  <div class="zettel-unlinked-title">${u.card.cardKind === "concept" ? "📘" : "🧬"} ${escapeHtml(u.card.code)} ${escapeHtml(u.card.title || "未命名观点")}</div>
                  <div class="zettel-unlinked-snippet"><b>${escapeHtml(u.directionHint)}：</b>${u.snippetHtml}</div>
                </div>
                <button type="button" class="unlinked-quick-btn" onclick="event.stopPropagation(); quickAddUnlinkedMention('${escAttr(c.id)}', '${escAttr(u.card.id)}', '${escAttr(u.directionHint)}', 'vault')">＋ 补链</button>
              </div>
            `).join("")}
          </div>`
        : "";
      const linksHtml = (unifiedLinkPills.length || unlinkedPillHtml)
        ? `<div class="row" style="margin-top: 8px; gap: 5px;">${unifiedLinkPills.join("")}${unlinkedPillHtml}</div>`
        : "";
      const backLinksCtxHtml = "";
      const rolePill = c.isSeed
        ? `<span class="seed-badge">🌱 雏形待完善</span>`
        : (isConcept
          ? `<span class="zettel-concept-badge">📘 概念卡 · 公共地基</span>`
          : `<span class="zettel-role-pill parent">💡 观点卡</span>`);
      const fullBodyHtml = (!c.body && c.isSeed && srcNote)
        ? `<div data-dbl-field="body" style="margin-top: 6px; font-size: 13.5px; line-height: 1.6; color: #64748b; font-style: italic; white-space: pre-wrap;">“${escapeHtml(srcNote.quote)}”</div>`
        : (c.body ? `<div data-dbl-field="body" style="margin-top: 6px; font-size: 14px; line-height: 1.65; color: #334155; white-space: pre-wrap;">${highlightText(c.body, tokens)}</div>` : "");

      expandedHtml = `
        <div class="outline-expanded-body">
          <div class="between" style="gap: 6px; margin-bottom: 4px; align-items: center;">
            <div class="row" style="gap: 6px;">${rolePill}</div>
            ${typeof renderTtsTargetButtonHtml === "function" ? renderTtsTargetButtonHtml("zettel", c.id) : ""}
          </div>
          ${fullBodyHtml}
          ${srcHtml}
          ${tagsHtml ? `<div class="row" style="margin-top: 8px; gap: 5px;">${tagsHtml}</div>` : ""}
          ${linksHtml}
          ${unlinkedBoxHtml}
          ${backLinksCtxHtml}
          <div class="card-time-meta">
            ${c.createdAt ? `<span>创建 ${escapeHtml(c.createdAt)}</span>` : ""}
            ${c.updatedAt ? `<span>编辑 ${escapeHtml(c.updatedAt)}</span>` : ""}
          </div>
          <div class="outline-actions-bar">
            <button type="button" class="outline-act-primary${c.isSeed ? " seed" : ""}" onclick="event.stopPropagation(); openZettelModal('${escAttr(c.id)}')">${c.isSeed ? "✨ 去完善" : "✏️ 编辑 / 双链"}</button>
            <button type="button" class="outline-act-secondary" onclick="event.stopPropagation(); openCardPreview('zettel', '${escAttr(c.id)}', true)">🗂️ 叠栈漫游</button>
            <button type="button" class="outline-act-danger" onclick="event.stopPropagation(); deleteZettelCard('${escAttr(c.id)}')" title="删除卡片">🗑️ 删除</button>
          </div>
        </div>
      `;
    }

    return `<div class="zettel-card outline-row${c.isSeed ? " seed-card" : ""}${isExpanded ? " is-expanded" : ""}" id="zcard-${escapeHtml(c.id)}" data-dbl-action="zettel" data-dbl-id="${escapeHtml(c.id)}" style="padding-left: 14px;" onclick="onZettelRowClick(event, '${escAttr(c.id)}')">
      <div class="outline-row-inner">
        <div class="outline-code-col">
          <span class="zettel-code-badge">${highlightText(c.code, tokens)}</span>
        </div>
        <div class="outline-main-col">
          <div class="outline-title-line">
            <div class="card-full-title" data-dbl-field="title">${isConcept ? "📘 " : ""}${highlightText(c.title || "未命名观点", tokens)}</div>
            <div class="outline-right-ctrl">
              <span class="outline-chevron" aria-hidden="true">${isExpanded ? "▴" : "▾"}</span>
            </div>
          </div>
          ${isExpanded ? expandedHtml : collapsedHtml}
        </div>
      </div>
    </div>`;
  }).join("");

  box.innerHTML = `<div class="zettel-outline-list">${rowsHtml}</div>`;
}

const expandedZettelIds = new Set();
const expandedMocIds = new Set();

function toggleMocExpand(id) {
  if (expandedMocIds.has(id)) expandedMocIds.delete(id);
  else expandedMocIds.add(id);
  renderMocBox();
}

// --- 卢曼卡片笔记法（第三步）：主题索引卡 (MOC) 与脉络编排 ---
let editingMocId = "";
let draftMocCardIds = [];
let mocRecPage = 0;
let mocRecTimer = null;
const expandedMocSubtreeKeys = new Set();

function scheduleMocRecs() {
  clearTimeout(mocRecTimer);
  mocRecTimer = setTimeout(() => renderMocCardRecommendations(), 180);
}

function updateMocBadge() {
  const el = document.getElementById("mocCountBadge");
  if (el) el.textContent = mocCards.length ? `(${mocCards.length})` : "";
  if (typeof updateVaultOverviewCount === "function") updateVaultOverviewCount();
}

function openMocModal(id = "", focusField = "", caretOffset = -1) {
  editingMocId = id || "";
  mocRecPage = 0;
  const existing = id ? mocCards.find((m) => m.id === id) : null;
  document.getElementById("mocModalTitle").textContent = existing ? "✏️ 编辑主题索引" : "🗺️ 新建主题索引 (MOC)";
  document.getElementById("mocTitleInput").value = existing ? (existing.title || "") : "";
  document.getElementById("mocDescInput").value = existing ? (existing.desc || "") : "";
  draftMocCardIds = existing ? [...(existing.cardIds || [])] : [];
  renderMocSelectedList();
  const s = document.getElementById("mocCardSearch");
  if (s) s.value = "";
  renderMocCardSearch();
  renderMocCardRecommendations();
  mocInitialSnap = getMocModalSnapshot();
  document.getElementById("mocModal").classList.remove("hidden");
  pushNavState({ tab: currentTabName, view: "modal-moc" });
  if (focusField) {
    const map = { title: "mocTitleInput", desc: "mocDescInput" };
    focusInputAtOffset(document.getElementById(map[focusField] || "mocTitleInput"), caretOffset);
  }
}

let mocInitialSnap = "";
function getMocModalSnapshot() {
  return JSON.stringify({
    title: document.getElementById("mocTitleInput")?.value || "",
    desc: document.getElementById("mocDescInput")?.value || "",
    cardIds: [...(draftMocCardIds || [])]
  });
}

function closeMocModal(force = false) {
  if (!force && mocInitialSnap && getMocModalSnapshot() !== mocInitialSnap) {
    const t = (document.getElementById("mocTitleInput")?.value || "").trim();
    if (appPrefs.autoSaveOnClose) {
      if (t) { saveMocModal(); return; }
    } else {
      openConfirmModal(
        "未保存的修改",
        "当前主题索引有尚未保存的修改，关闭前要保存吗？",
        () => {
          if (t) saveMocModal();
          else closeMocModal(true);
        },
        "保存并关闭",
        "放弃修改",
        () => { closeMocModal(true); }
      );
      return;
    }
  }
  if (typeof _mocDragCleanup === "function") { _mocDragCleanup(); _mocDragCleanup = null; }
  mocInitialSnap = "";
  document.getElementById("mocModal").classList.add("hidden");
  editingMocId = "";
}

function renderMocSelectedList() {
  const box = document.getElementById("mocSelectedList");
  if (!box) return;
  if (!draftMocCardIds.length) {
    box.innerHTML = `<div class="muted" style="font-size:12px;">还没有加入卡片，可在下方搜索或从智能推荐一键加入。</div>`;
    return;
  }
  box.innerHTML = draftMocCardIds.map((cid, i) => {
    const info = getLinkTargetLabel(cid);
    const text = info ? info.label : "(已删除的卡片)";
    return `<div class="moc-editor-row" data-moc-idx="${i}">
      <div class="row" style="gap:3px; flex-shrink:0;">
        <span class="moc-drag-handle" data-drag-idx="${i}" title="按住上下拖动排序" style="touch-action:none;">☰</span>
        <button type="button" class="ghost" style="padding:2px 6px; font-size:11px;" ${i === 0 ? "disabled" : ""} onclick="moveMocDraftItem(${i}, -1)" title="上移">↑</button>
        <button type="button" class="ghost" style="padding:2px 6px; font-size:11px;" ${i === draftMocCardIds.length - 1 ? "disabled" : ""} onclick="moveMocDraftItem(${i}, 1)" title="下移">↓</button>
      </div>
      <span style="flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; padding:0 4px;"><b>${i + 1}.</b> ${escapeHtml(text)}</span>
      <button type="button" class="danger-ghost" style="padding:2px 7px; font-size:11px; flex-shrink:0;" onclick="confirmRemoveMocDraftItem(${i})" title="从索引移出">×</button>
    </div>`;
  }).join("");
  bindMocDragHandles(box);
}

let _mocDragCleanup = null;
function bindMocDragHandles(box) {
  if (typeof _mocDragCleanup === "function") { _mocDragCleanup(); _mocDragCleanup = null; }
  let dragIdx = -1;
  const onMove = (e) => {
    if (dragIdx < 0) return;
    const y = e.clientY;
    const rows = Array.from(box.querySelectorAll(".moc-editor-row"));
    let targetIdx = dragIdx;
    rows.forEach((r, idx) => {
      const rect = r.getBoundingClientRect();
      const mid = rect.top + rect.height / 2;
      if (idx < dragIdx && y < mid) targetIdx = Math.min(targetIdx, idx);
      if (idx > dragIdx && y > mid) targetIdx = Math.max(targetIdx, idx);
    });
    if (targetIdx !== dragIdx) {
      const [moved] = draftMocCardIds.splice(dragIdx, 1);
      draftMocCardIds.splice(targetIdx, 0, moved);
      dragIdx = targetIdx;
      renderMocSelectedList();
      const newRows = box.querySelectorAll(".moc-editor-row");
      if (newRows[dragIdx]) newRows[dragIdx].classList.add("dragging");
    }
  };
  const onUp = () => {
    box.querySelectorAll(".moc-editor-row.dragging").forEach((r) => r.classList.remove("dragging"));
    dragIdx = -1;
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onUp);
  };
  _mocDragCleanup = onUp;
  box.querySelectorAll(".moc-drag-handle").forEach((h) => {
    h.onpointerdown = (e) => {
      e.preventDefault();
      dragIdx = parseInt(h.dataset.dragIdx, 10);
      const dragRow = h.closest(".moc-editor-row");
      if (dragRow) dragRow.classList.add("dragging");
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    };
  });
}

function moveMocDraftItem(idx, delta) {
  const target = idx + delta;
  if (target < 0 || target >= draftMocCardIds.length) return;
  const tmp = draftMocCardIds[idx];
  draftMocCardIds[idx] = draftMocCardIds[target];
  draftMocCardIds[target] = tmp;
  renderMocSelectedList();
}

function confirmRemoveMocDraftItem(idx) {
  const cid = draftMocCardIds[idx];
  const info = getLinkTargetLabel(cid);
  const label = info ? info.label : "该卡片";
  openConfirmModal("移出主题索引", `确定将「${label}」从此主题索引中移出吗？（不会删除原卡片）`, () => {
    draftMocCardIds.splice(idx, 1);
    renderMocSelectedList();
    renderMocCardRecommendations();
  });
}

function addMocDraftItem(encodedId) {
  const id = decodeURIComponent(encodedId);
  if (!draftMocCardIds.includes(id)) draftMocCardIds.push(id);
  renderMocSelectedList();
  const s = document.getElementById("mocCardSearch");
  if (s) s.value = "";
  renderMocCardSearch();
  renderMocCardRecommendations();
}

function rotateMocRecs() {
  mocRecPage += 1;
  renderMocCardRecommendations();
}

function renderMocCardRecommendations() {
  const box = document.getElementById("mocRecBox");
  if (!box) return;
  const title = (document.getElementById("mocTitleInput")?.value || "").trim();
  const desc = (document.getElementById("mocDescInput")?.value || "").trim();
  const ctx = `${title} ${desc}`;
  const selectedSet = new Set(draftMocCardIds);
  const selectedZettels = draftMocCardIds.map((id) => zettelCards.find((z) => z.id === id)).filter(Boolean);
  const selectedCodes = new Set(selectedZettels.map((z) => z.code));
  const selectedTags = new Set();
  selectedZettels.forEach((z) => (z.tags || []).forEach((t) => selectedTags.add(t)));
  const ctxConcepts = new Set(THEME_CONCEPTS.filter((w) => ctx.includes(w)));

  const candidates = zettelCards.filter((z) => !selectedSet.has(z.id));
  if (!candidates.length) {
    box.classList.add("hidden");
    box.replaceChildren();
    return;
  }

  const scored = candidates.map((z) => {
    let sc = 0;
    const reasons = [];
    if (z.parentCode && selectedCodes.has(z.parentCode)) { sc += 9; reasons.push(`父卡 ${z.parentCode} 在列`); }
    if (selectedZettels.some((sz) => sz.parentCode === z.code)) { sc += 8; reasons.push("子卡已在列"); }
    const linkedHit = selectedZettels.some((sz) => (sz.links || []).includes(z.id) || (z.links || []).includes(sz.id));
    if (linkedHit) { sc += 7; reasons.push("双向关联"); }
    const sharedT = (z.tags || []).filter((t) => selectedTags.has(t));
    if (sharedT.length) { sc += sharedT.length * 5; reasons.push(`同标签 #${sharedT[0]}`); }
    const zText = `${z.title || ""} ${z.body || ""} ${z.sourceBook || ""}`;
    const sharedC = Array.from(ctxConcepts).filter((w) => zText.includes(w));
    if (sharedC.length) { sc += Math.min(12, sharedC.length * 4); reasons.push(`主题词:${sharedC[0]}`); }
    if (title && title.length >= 2) {
      for (let i = 0; i <= title.length - 2; i++) {
        const seg = title.slice(i, i + 2);
        if (zText.includes(seg)) { sc += 3; if (!reasons.length) reasons.push("标题相关"); break; }
      }
    }
    return { z, sc, reason: reasons[0] || "近期永久卡" };
  }).sort((a, b) => b.sc - a.sc || (b.z.updatedAt || "").localeCompare(a.z.updatedAt || ""));

  const pageSize = 4;
  const totalPages = Math.max(1, Math.ceil(scored.length / pageSize));
  const page = mocRecPage % totalPages;
  const slice = scored.slice(page * pageSize, page * pageSize + pageSize);

  box.classList.remove("hidden");
  box.innerHTML = `
    <div class="between" style="margin-bottom:6px;">
      <span style="font-size:12px; font-weight:700; color:#4f46e5;">✨ 推荐加入的永久卡</span>
      ${scored.length > pageSize ? `<button type="button" class="ghost" style="padding:2px 8px; font-size:11px;" onclick="rotateMocRecs()">🎲 换一批</button>` : ""}
    </div>
    <div style="display:flex; flex-direction:column; gap:5px;">
      ${slice.map(({ z, reason }) => `
        <div class="between" style="background:#fff; border:1px solid #e5e7eb; border-radius:8px; padding:6px 8px; gap:6px;">
          <div style="min-width:0; flex:1;">
            <div style="font-size:12.5px; font-weight:600; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${z.cardKind === "concept" ? "📘" : (z.isSeed ? "🌱" : "💡")} ${escapeHtml(z.code)} ${escapeHtml(z.title || z.body || "")}</div>
            <div class="muted" style="font-size:11px;">${escapeHtml(reason)}</div>
          </div>
          <button type="button" class="secondary" style="padding:3px 8px; font-size:11.5px; flex-shrink:0;" onclick="addMocDraftItem('${escAttr(z.id)}')">＋ 加入</button>
        </div>
      `).join("")}
    </div>
  `;
}

function getAllMocSubtreeKeys() {
  const keys = [];
  const codeMap = new Map(zettelCards.map((z) => [z.code, z]));
  const hasDescendants = (rootCode) => {
    for (const item of zettelCards) {
      let cur = item.parentCode || "";
      const guard = new Set();
      while (cur && !guard.has(cur)) {
        if (cur === rootCode) return true;
        guard.add(cur);
        cur = codeMap.get(cur)?.parentCode || "";
      }
    }
    return false;
  };
  mocCards.forEach((m) => {
    (m.cardIds || []).forEach((cid) => {
      const z = zettelCards.find((x) => x.id === cid);
      if (z && hasDescendants(z.code)) {
        keys.push(`${m.id}::${z.id}`);
      }
    });
  });
  return keys;
}

function toggleFoldAllMocs() {
  const allKeys = getAllMocSubtreeKeys();
  const allExpanded = mocCards.length > 0 &&
    mocCards.every((m) => expandedMocIds.has(m.id)) &&
    (!allKeys.length || allKeys.every((k) => expandedMocSubtreeKeys.has(k)));
  if (allExpanded) {
    expandedMocSubtreeKeys.clear();
    expandedMocIds.clear();
  } else {
    allKeys.forEach((k) => expandedMocSubtreeKeys.add(k));
    mocCards.forEach((m) => expandedMocIds.add(m.id));
  }
  renderMocBox();
}

function toggleMocSortDrawer() {
  const drawer = document.getElementById("mocSortDrawer");
  const btn = document.getElementById("mocSortToggleBtn");
  if (!drawer) return;
  const opening = drawer.classList.contains("hidden");
  drawer.classList.toggle("hidden", !opening);
  if (btn) btn.setAttribute("aria-expanded", opening ? "true" : "false");
}

function renderMocCardSearch() {
  const inp = document.getElementById("mocCardSearch");
  const box = document.getElementById("mocCardResults");
  if (!inp || !box) return;
  const kw = inp.value.trim().toLowerCase();
  if (!kw) {
    box.classList.add("hidden");
    box.replaceChildren();
    return;
  }
  const tokens = kw.split(/\s+/).filter(Boolean);
  const zHits = zettelCards
    .filter((c) => !draftMocCardIds.includes(c.id))
    .filter((c) => tokens.every((tk) => `${c.code} ${c.title || ""} ${c.body || ""}`.toLowerCase().includes(tk)))
    .slice(0, 8)
    .map((c) => `<button type="button" class="zettel-link-opt" onclick="addMocDraftItem('${escAttr(c.id)}')">🧬 <b>${highlightText(c.code, tokens)}</b> ${highlightText((c.title || c.body || "").slice(0, 28), tokens)}</button>`);
  const nHits = notes
    .filter((n) => !draftMocCardIds.includes(n.id))
    .filter((n) => tokens.every((tk) => `${n.book} ${n.quote || ""} ${n.thought || ""}`.toLowerCase().includes(tk)))
    .slice(0, 8)
    .map((n) => `<button type="button" class="zettel-link-opt" onclick="addMocDraftItem('${escAttr(n.id)}')">📖 《${highlightText(n.book, tokens)}》${highlightText(n.quote.slice(0, 28), tokens)}</button>`);
  const all = [...zHits, ...nHits];
  box.classList.remove("hidden");
  box.innerHTML = all.length ? all.join("") : `<div class="muted" style="padding:4px 6px;">没有找到匹配的卡片</div>`;
}

function saveMocModal() {
  const title = document.getElementById("mocTitleInput").value.trim();
  const desc = document.getElementById("mocDescInput").value.trim();
  if (!title) {
    showToast("请输入主题索引名称");
    return;
  }
  const nowTs = nowStamp();
  if (editingMocId) {
    const m = mocCards.find((x) => x.id === editingMocId);
    if (m) {
      m.title = title;
      m.desc = desc;
      m.cardIds = [...draftMocCardIds];
      m.updatedAt = nowTs;
    }
    showToast(`已更新索引「${title}」`);
  } else {
    mocCards.unshift({
      id: `moc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      title,
      desc,
      cardIds: [...draftMocCardIds],
      createdAt: nowTs,
      updatedAt: nowTs
    });
    showToast(`已创建索引「${title}」`);
  }
  saveAll();
  closeMocModal(true);
  refreshAllCardViews();
}

function deleteMocCard(id) {
  const m = mocCards.find((x) => x.id === id);
  if (!m) return;
  openConfirmModal("移入回收站", `确定删除主题索引「${m.title}」吗？（不会删除里面的卡片，可随时从回收站恢复）`, () => {
    trashMocs.unshift({ moc: structuredClone(m), deletedAt: nowStamp() });
    lastDeletedTrashTab = "mocs";
    mocCards = mocCards.filter((x) => x.id !== id);
    saveMocsOnly();
    updateSummary();
    refreshAllCardViews();
    showToast("主题索引已移入回收站");
  }, "移入回收站");
}

function exportMocMarkdown(id) {
  const m = mocCards.find((x) => x.id === id);
  if (!m) return;
  const lines = [`# 🗺️ ${m.title}\n`];
  if (m.desc) lines.push(`${m.desc}\n`);
  (m.cardIds || []).forEach((cid, i) => {
    const z = zettelCards.find((x) => x.id === cid);
    if (z) {
      lines.push(`## ${i + 1}. [${z.code}] ${z.title || "未命名观点"}`);
      if (z.body) lines.push(`${z.body}\n`);
      return;
    }
    const n = notes.find((x) => x.id === cid);
    if (n) {
      lines.push(`## ${i + 1}. 《${n.book}》`);
      lines.push(`> ${n.quote}`);
      if (n.thought) lines.push(`- 想法：${n.thought}`);
      lines.push("");
    }
  });
  const blob = new Blob([lines.join("\n")], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  const safeTitle = typeof sanitizeObsidianName === "function"
    ? sanitizeObsidianName(m.title)
    : String(m.title || "未命名").replace(/[\\/:*?"<>|]/g, "_");
  a.download = `主题索引_${safeTitle}.md`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function formatMocTitleWithIcon(title, tokens = []) {
  const raw = String(title || "未命名主题索引").trim();
  const hasLeadingEmoji = /^[\p{Extended_Pictographic}\u{1F300}-\u{1FAFF}]/u.test(raw);
  return hasLeadingEmoji ? highlightText(raw, tokens) : `🗺️ ${highlightText(raw, tokens)}`;
}

function renderMocBox() {
  updateMocBadge();
  renderMocEmergenceBanner();
  renderSortBar("mocSortBar", "moc", [
    { field: "updatedAt", label: "编辑时间", defaultDir: "desc" },
    { field: "createdAt", label: "创建时间", defaultDir: "desc" },
    { field: "count", label: "卡片数", defaultDir: "desc" },
    { field: "title", label: "标题", defaultDir: "asc" }
  ]);
  const mSort = (appPrefs.sorts && appPrefs.sorts.moc) || { field: "updatedAt", dir: "desc" };
  const sortMul = mSort.dir === "asc" ? 1 : -1;
  const sortBtn = document.getElementById("mocSortToggleBtn");
  if (sortBtn) {
    const labelMap = { updatedAt: "编辑时间", createdAt: "创建时间", count: "卡片数", title: "标题" };
    sortBtn.innerHTML = renderSortTriggerHtml(labelMap[mSort.field] || "排序", mSort.dir);
  }

  const kw = (document.getElementById("mocSearch")?.value || "").trim().toLowerCase();
  const tokens = kw ? kw.split(/\s+/).filter(Boolean) : [];
  const list = mocCards.filter((m) => {
    if (!tokens.length) return true;
    const innerText = (m.cardIds || []).map((cid) => (getLinkTargetLabel(cid)?.label || "")).join(" ");
    const hay = `${m.title} ${m.desc || ""} ${innerText}`.toLowerCase();
    return tokens.every((tk) => hay.includes(tk));
  }).sort((a, b) => {
    if (mSort.field === "createdAt") return sortMul * ((a.createdAt || "").localeCompare(b.createdAt || ""));
    if (mSort.field === "count") return sortMul * ((a.cardIds || []).length - (b.cardIds || []).length);
    if (mSort.field === "title") return sortMul * (a.title || "").localeCompare(b.title || "", "zh-CN");
    return sortMul * ((a.updatedAt || "").localeCompare(b.updatedAt || ""));
  });
  const box = document.getElementById("mocList");
  if (!box) return;
  if (!list.length) {
    box.innerHTML = `<div class="muted" style="text-align: center; padding: 20px 8px;">还没有主题索引卡。点右上角「＋ 新建」，把跨书的永久卡和书摘串成一条可复用的知识脉络。</div>`;
    return;
  }
  const mocNoteById = new Map(notes.map((n) => [n.id, n]));
  const mocZettelById = new Map(zettelCards.map((z) => [z.id, z]));
  box.innerHTML = list.map((m) => {
    const validIds = (m.cardIds || []).filter((cid) => mocZettelById.has(cid) || mocNoteById.has(cid));
    const isOpen = expandedMocIds.has(m.id) || tokens.length > 0;
    let bodyHtml = "";
    if (isOpen) {
      const topLevelHtml = validIds.map((cid, idx) => {
        const z = mocZettelById.get(cid);
        if (z) {
          const zIcon = z.cardKind === "concept" ? "📘" : (z.isSeed ? "🌱" : "💡");
          return `<div>
            <div class="moc-seq-item" onclick="event.stopPropagation(); openCardPreview('zettel', '${escAttr(z.id)}', true, false, { originType: 'moc', originId: '${escAttr(m.id)}', viaDir: 'moc', viaLabel: '主题脉络', fromCode: '🗺️ 主题' })">
              <span class="moc-seq-num">${idx + 1}</span>
              <span style="flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${zIcon} <b>${escapeHtml(z.code)}</b> ${highlightText(z.title || z.body || "", tokens)}</span>
            </div>
          </div>`;
        }
        const n = mocNoteById.get(cid);
        if (n) {
          return `<div class="moc-seq-item" onclick="event.stopPropagation(); openCardPreview('note', '${escAttr(n.id)}', true, false, { originType: 'moc', originId: '${escAttr(m.id)}', viaDir: 'lit', viaLabel: '主题书摘', fromCode: '🗺️ 主题' })">
            <span class="moc-seq-num">${idx + 1}</span>
            <span style="flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">📖 《${highlightText(n.book, tokens)}》${highlightText(n.quote.slice(0, 26), tokens)}</span>
          </div>`;
        }
        return "";
      }).filter(Boolean);

      const bloatHint = validIds.length > 12
        ? `<div class="muted" style="font-size:11px; color:#b45309; margin-top:7px;">💡 已超过 12 张，按卢曼原则可拆成 2 张更聚焦的子主题索引。</div>`
        : "";

      bodyHtml = `
        <div class="moc-outline-body">
          ${m.desc ? `<div class="moc-outline-desc" data-dbl-field="desc">${highlightText(m.desc, tokens)}</div>` : ""}
          <div style="display:flex; flex-direction:column; gap:6px;">
            ${topLevelHtml.join("") || `<div class="muted" style="font-size:12px;">暂未添加卡片，点击下方「✏️ 编排顺序」即可收录卡片。</div>`}
          </div>
          ${bloatHint}
          <div class="card-time-meta" style="margin-top:8px;">
            <span>共收录 ${validIds.length} 张卡片</span>
            ${m.updatedAt ? `<span>编辑 ${escapeHtml(m.updatedAt)}</span>` : ""}
          </div>
          <div class="review-slide-footer" style="margin-top:9px; padding-top:9px;">
            <button type="button" class="review-act-primary" onclick="event.stopPropagation(); openMocModal('${escAttr(m.id)}')">✏️ 编排顺序</button>
            <button type="button" class="review-act-secondary" onclick="event.stopPropagation(); exportMocMarkdown('${escAttr(m.id)}')">📤 导出大纲</button>
            <button type="button" class="review-act-danger" onclick="event.stopPropagation(); deleteMocCard('${escAttr(m.id)}')" title="删除主题索引" aria-label="删除主题索引">🗑️</button>
          </div>
        </div>
      `;
    }

    return `<div class="moc-outline-item ${isOpen ? "open" : ""}" data-dbl-action="moc" data-dbl-id="${escapeHtml(m.id)}">
      <button type="button" class="moc-outline-head-btn" onclick="toggleMocExpand('${escAttr(m.id)}')" aria-expanded="${isOpen ? "true" : "false"}">
        <span class="moc-outline-chev">${isOpen ? "▾" : "▸"}</span>
        <span class="moc-outline-title" data-dbl-field="title">${formatMocTitleWithIcon(m.title, tokens)}</span>
        <span class="moc-outline-count">${validIds.length} 张</span>
      </button>
      ${bodyHtml}
    </div>`;
  }).join("");

  const foldBtn = document.getElementById("mocFoldAllBtn");
  if (foldBtn) {
    const allKeys = getAllMocSubtreeKeys();
    const allExpanded = mocCards.length > 0 &&
      mocCards.every((m) => expandedMocIds.has(m.id)) &&
      (!allKeys.length || allKeys.every((k) => expandedMocSubtreeKeys.has(k)));
    foldBtn.textContent = allExpanded ? "折叠全部" : "展开全部";
  }
}

// --- 永久卡草稿箱（支持多份草稿 + 未保存自动存入） ---
const ZETTEL_DRAFT_KEY = "wr_zettel_draft";

// 兼容迁移旧版单条草稿
(function migrateSingleDraft() {
  try {
    const raw = safeStorage.getItem(ZETTEL_DRAFT_KEY);
    if (raw) {
      const d = JSON.parse(raw);
      if (d && (d.title || d.body)) {
        zettelDrafts.unshift({
          id: `draft_${d.savedAt || Date.now()}`,
          code: d.code || "",
          parentCode: d.parentCode || "",
          title: d.title || "",
          body: d.body || "",
          tags: Array.isArray(d.tags) ? d.tags : [],
          links: Array.isArray(d.links) ? d.links : [],
          sourceNoteId: d.sourceNoteId || "",
          updatedAt: new Date(d.savedAt || Date.now()).toLocaleString("zh-CN", { hour12: false })
        });
        safeStorage.removeItem(ZETTEL_DRAFT_KEY);
        saveAll();
      }
    }
  } catch {}
})();

function updateZettelDraftBadge() {
  const el = document.getElementById("zettelDraftCountBadge");
  if (el) el.textContent = zettelDrafts.length ? `(${zettelDrafts.length})` : "";
}

function upsertZettelDraftRecord(silent = false) {
  if (editingZettelId) return;
  const title = (document.getElementById("zettelTitleInput")?.value || "").trim();
  const body = (document.getElementById("zettelBodyInput")?.value || "").trim();
  const code = (document.getElementById("zettelCodeInput")?.value || "").trim();
  const parentCode = (document.getElementById("zettelParentSelect")?.value || "").trim();
  if (!title && !body && !draftZettelLinks.length) return;

  const nowStr = new Date().toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
  const draftId = activeZettelDraftId || `draft_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
  activeZettelDraftId = draftId;

  const sourceBook = (document.getElementById("zettelSourceBookInput")?.value || "").trim();
  const record = {
    id: draftId,
    code,
    parentCode,
    title,
    body,
    sourceBook,
    tags: [...draftZettelTags],
    links: [...draftZettelLinks],
    sourceNoteId: draftZettelSourceNoteId || "",
    updatedAt: nowStr
  };
  const idx = zettelDrafts.findIndex((d) => d.id === draftId);
  if (idx !== -1) zettelDrafts[idx] = record;
  else zettelDrafts.unshift(record);

  saveDraftsOnly();
  updateZettelDraftBadge();
  renderZettelDraftsDrawer();
  if (!silent) showToast("已保存到草稿箱");
}

function saveZettelDraft() {
  scheduleZettelNoteRecs();
  if (editingZettelId) return;
  if (zettelDraftSaveTimer) clearTimeout(zettelDraftSaveTimer);
  zettelDraftSaveTimer = setTimeout(() => {
    zettelDraftSaveTimer = null;
    if (editingZettelId) return;
    const modal = document.getElementById("zettelModal");
    if (!modal || modal.classList.contains("hidden")) return;
    const t = (document.getElementById("zettelTitleInput")?.value || "").trim();
    const b = (document.getElementById("zettelBodyInput")?.value || "").trim();
    if (t || b) upsertZettelDraftRecord(true);
  }, 500);
}

function saveCurrentToDraftBox() {
  if (editingZettelId) {
    showToast("编辑已有卡片请直接点「保存永久卡」");
    return;
  }
  const t = (document.getElementById("zettelTitleInput")?.value || "").trim();
  const b = (document.getElementById("zettelBodyInput")?.value || "").trim();
  if (!t && !b) {
    showToast("请先写点内容再存草稿");
    return;
  }
  upsertZettelDraftRecord(false);
  closeZettelModal(true);
}

function toggleZettelDraftBox() {
  const box = document.getElementById("zettelDraftsDrawer");
  if (!box) return;
  box.classList.toggle("hidden");
  if (!box.classList.contains("hidden")) renderZettelDraftsDrawer();
}

function renderZettelDraftsDrawer() {
  updateZettelDraftBadge();
  const box = document.getElementById("zettelDraftsDrawer");
  if (!box) return;
  if (!zettelDrafts.length) {
    box.innerHTML = `<div class="between"><span class="muted" style="font-size:12px;">📝 草稿箱为空</span><button type="button" class="ghost" style="padding:2px 8px;font-size:11px;" onclick="toggleZettelDraftBox()">收起</button></div>`;
    return;
  }
  box.innerHTML = `
    <div class="between" style="margin-bottom:8px;">
      <span style="font-weight:700;font-size:13px;color:#854d0e;">📝 草稿箱（${zettelDrafts.length} 张未完成卡片）</span>
      <button type="button" class="ghost" style="padding:2px 8px;font-size:11px;" onclick="toggleZettelDraftBox()">收起</button>
    </div>
    <div style="display:flex;flex-direction:column;gap:6px;">
      ${zettelDrafts.map((d) => `
        <div style="background:#fff;border:1px solid #fde68a;border-radius:8px;padding:9px 11px;">
          <div class="between" style="gap:6px;padding-bottom:5px;margin-bottom:5px;border-bottom:1px solid #fef3c7;">
            <div class="row" style="gap:6px;">
              ${d.code ? `<span class="zettel-code-badge" style="margin-right:0;">${escapeHtml(d.code)}</span>` : `<span class="zettel-role-pill">💡 闪念草稿</span>`}
              <span class="muted" style="font-size:11px;">${escapeHtml(d.updatedAt || "刚刚")}</span>
            </div>
            <div class="row" style="gap:4px;flex-shrink:0;">
              <button type="button" class="secondary" style="padding:3px 8px;font-size:11px;" onclick="openDraftInZettelModal('${escAttr(d.id)}')">继续编辑</button>
              <button type="button" class="danger-ghost" style="padding:2px 6px;font-size:11px;" onclick="deleteZettelDraft('${escAttr(d.id)}')">🗑️</button>
            </div>
          </div>
          <div style="font-weight:700;font-size:14px;line-height:1.4;color:#1f2937;word-break:break-word;">${escapeHtml(d.title || d.body.slice(0, 36) || "未命名草稿")}</div>
          ${d.body ? `<div class="muted" style="font-size:12px;margin-top:4px;line-height:1.45;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;">${escapeHtml(d.body)}</div>` : ""}
        </div>
      `).join("")}
    </div>
  `;
}

function openDraftInZettelModal(rawDraftId) {
  const draftId = zettelDrafts.some((x) => x.id === rawDraftId) ? rawDraftId : safeDecodeAttr(rawDraftId);
  const d = zettelDrafts.find((x) => x.id === draftId);
  if (!d) return;
  editingZettelId = "";
  zettelOpenedFromDraft = true;
  activeZettelDraftId = d.id;
  draftZettelPendingMocId = "";
  draftZettelSourceNoteIds = d.sourceNoteId ? [d.sourceNoteId] : [];
  draftZettelSourceNoteId = d.sourceNoteId || "";
  document.getElementById("zettelModalTitle").textContent = "📝 继续编辑草稿";
  populateZettelParentOptions(d.parentCode || "", "");
  populateBookTitleDatalist();
  document.getElementById("zettelCodeInput").value = d.code || generateNextZettelCode(d.parentCode || "");
  syncZettelCodeDisplay();
  const advFold = document.getElementById("zettelCodeAdvanced");
  if (advFold) advFold.open = false;
  document.getElementById("zettelTitleInput").value = d.title || "";
  document.getElementById("zettelBodyInput").value = d.body || "";
  const srcNote = draftZettelSourceNoteId ? notes.find((n) => n.id === draftZettelSourceNoteId) : null;
  const sbInp = document.getElementById("zettelSourceBookInput");
  if (sbInp) sbInp.value = d.sourceBook || (srcNote ? srcNote.book : "");
  draftZettelTags = [...(d.tags || [])];
  draftZettelLinks = [...(d.links || [])];
  zettelTagsExpanded = false;
  renderZettelTagPicker();
  renderZettelSelectedLinks();
  const lInp = document.getElementById("zettelLinkSearch");
  if (lInp) lInp.value = "";
  renderZettelLinkSearch();
  zettelRecPage = 0;
  renderZettelNoteRecommendations();
  renderZettelMocHint();
  renderZettelSourcePreview();
  const banner = document.getElementById("zettelDraftBanner");
  if (banner) banner.classList.add("hidden");
  zettelInitialSnap = getZettelModalSnapshot();
  document.getElementById("zettelModal").classList.remove("hidden");
  resetZettelModalScroll();
  pushNavState({ tab: currentTabName, view: "modal-zettel" });
}

function deleteZettelDraft(rawDraftId) {
  const draftId = zettelDrafts.some((d) => d.id === rawDraftId) ? rawDraftId : safeDecodeAttr(rawDraftId);
  zettelDrafts = zettelDrafts.filter((d) => d.id !== draftId);
  saveDraftsOnly();
  renderZettelDraftsDrawer();
  showToast("已删除草稿");
}

function checkZettelDraftBanner() {
  const banner = document.getElementById("zettelDraftBanner");
  if (banner) banner.classList.add("hidden");
}

function restoreZettelDraft() {}
function discardZettelDraft() {}

// --- 卢曼卡片笔记法（第四步）：Obsidian 风格交互式关系图谱 + 双卡碰撞 ---
let graphNodes = [];
let graphEdges = [];
let graphDraggingNode = null;
let graphPanning = false;
let graphDragMoved = false;
let graphPointerBound = false;
let graphFullscreen = false;
let graphLandscapeMode = false;
let graphLandscapeRotated = false;
let graphDrawerCollapsed = false;
let graphTrail = []; // 纯画布视觉溯源轨迹节点 ID 序列（最多 12 步）
let graphCamAnimFrame = 0;
let graphDarkTheme = true;
let graphSelectedId = "";
let graphLocalCenterId = "";
let graphLocalDepth = 1;
let graphSearchKw = "";
let graphCam = { x: 0, y: 0, scale: 1, angle: 0 };
let graphViewSize = { w: 660, h: 460 };
let graphLastTapTime = 0;
let graphLastTouchTime = 0;
let graphLastTapId = "";
let graphPinchStart = null;
let graphPanStart = null;
let graphPointerDownScreen = null;
let graphResizeBound = false;

function getGraphOptions() {
  return {
    showConcept: document.getElementById("graphOptConcept")?.checked !== false,
    showInsight: document.getElementById("graphOptInsight")?.checked !== false,
    showMoc: document.getElementById("graphOptMoc")?.checked !== false,
    showLit: document.getElementById("graphOptLit")?.checked !== false,
    showOrphan: document.getElementById("graphOptOrphan")?.checked !== false,
    showArrows: document.getElementById("graphOptArrows")?.checked !== false,
    repel: parseFloat(document.getElementById("graphOptRepel")?.value || "1.8") || 1.8,
    linkDist: parseFloat(document.getElementById("graphOptLinkDist")?.value || "145") || 145
  };
}

function isGraphLandscapeActive() {
  if (!graphFullscreen) return false;
  if (graphLandscapeMode) return true;
  return window.innerWidth > window.innerHeight && window.innerHeight <= 520;
}

function resizeGraphCanvas() {
  const wrap = document.getElementById("graphCanvasWrap");
  const canvas = document.getElementById("zettelGraphCanvas");
  if (!wrap || !canvas) return;
  // clientWidth/clientHeight 永远返回元素自身逻辑宽高（CSS rotate(90deg) 下也不翻转）
  const w = Math.max(260, Math.round(wrap.clientWidth || wrap.getBoundingClientRect().width || 660));
  const h = Math.max(240, Math.round(wrap.clientHeight || wrap.getBoundingClientRect().height || 460));
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  graphViewSize = { w, h };
}

function animateGraphCameraTo(targetX, targetY, targetScale = graphCam.scale, durationMs = 240) {
  if (graphCamAnimFrame) {
    cancelAnimationFrame(graphCamAnimFrame);
    graphCamAnimFrame = 0;
  }
  const startX = graphCam.x;
  const startY = graphCam.y;
  const startScale = graphCam.scale;
  const t0 = performance.now();
  const step = (now) => {
    const p = Math.min(1, (now - t0) / Math.max(80, durationMs));
    const ease = 1 - Math.pow(1 - p, 3);
    graphCam.x = startX + (targetX - startX) * ease;
    graphCam.y = startY + (targetY - startY) * ease;
    graphCam.scale = startScale + (targetScale - startScale) * ease;
    drawZettelGraph();
    if (p < 1) {
      graphCamAnimFrame = requestAnimationFrame(step);
    } else {
      graphCamAnimFrame = 0;
    }
  };
  graphCamAnimFrame = requestAnimationFrame(step);
}

function _syncGraphTrailControls() {
  const ctrl = document.getElementById("graphTrailControls");
  if (!ctrl) return;
  const validLen = graphTrail.filter((id) => graphNodes.some((n) => n.id === id)).length;
  ctrl.classList.toggle("hidden", validLen < 2);
}

function pushGraphTrail(nodeId) {
  if (!nodeId) return;
  const existIdx = graphTrail.indexOf(nodeId);
  if (existIdx >= 0) {
    // 回到轨迹中已踩过的节点时截断后续分支，方便从该点重新探索
    graphTrail = graphTrail.slice(0, existIdx + 1);
  } else {
    graphTrail.push(nodeId);
    if (graphTrail.length > 12) graphTrail.shift();
  }
  _syncGraphTrailControls();
}

function stepBackGraphTrail() {
  const valid = graphTrail.filter((id) => graphNodes.some((n) => n.id === id));
  if (valid.length < 2) return;
  valid.pop();
  graphTrail = valid;
  const prevId = graphTrail[graphTrail.length - 1];
  const target = graphNodes.find((n) => n.id === prevId);
  _syncGraphTrailControls();
  if (!target) return;
  selectGraphNode(target.id, true, { skipTrailPush: true, animate: true });
}

function fitGraphTrailToView() {
  const trailNodes = graphTrail.map((id) => graphNodes.find((n) => n.id === id)).filter(Boolean);
  if (trailNodes.length < 2) return;
  resizeGraphCanvas();
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  trailNodes.forEach((n) => {
    minX = Math.min(minX, n.x - n.r - 40);
    maxX = Math.max(maxX, n.x + n.r + 40);
    minY = Math.min(minY, n.y - n.r - 36);
    maxY = Math.max(maxY, n.y + n.r + 40);
  });
  const availW = isGraphLandscapeActive() && graphSelectedId && !graphDrawerCollapsed
    ? Math.max(180, graphViewSize.w * 0.62)
    : graphViewSize.w;
  const bw = Math.max(120, maxX - minX);
  const bh = Math.max(100, maxY - minY);
  const nextScale = Math.max(0.32, Math.min(1.5, Math.min((availW - 60) / bw, (graphViewSize.h - 110) / bh)));
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  animateGraphCameraTo(cx, cy, nextScale, 280);
}

function clearGraphTrail() {
  graphTrail = graphSelectedId ? [graphSelectedId] : [];
  _syncGraphTrailControls();
  drawZettelGraph();
}

function worldToScreen(wx, wy) {
  const dx = (wx - graphCam.x) * graphCam.scale;
  const dy = (wy - graphCam.y) * graphCam.scale;
  const ang = graphCam.angle || 0;
  if (!ang) {
    return {
      x: dx + graphViewSize.w / 2,
      y: dy + graphViewSize.h / 2
    };
  }
  const c = Math.cos(ang);
  const s = Math.sin(ang);
  return {
    x: dx * c - dy * s + graphViewSize.w / 2,
    y: dx * s + dy * c + graphViewSize.h / 2
  };
}

function screenToWorld(sx, sy) {
  const vx = sx - graphViewSize.w / 2;
  const vy = sy - graphViewSize.h / 2;
  const ang = graphCam.angle || 0;
  if (!ang) {
    return {
      x: vx / graphCam.scale + graphCam.x,
      y: vy / graphCam.scale + graphCam.y
    };
  }
  const c = Math.cos(-ang);
  const s = Math.sin(-ang);
  return {
    x: (vx * c - vy * s) / graphCam.scale + graphCam.x,
    y: (vx * s + vy * c) / graphCam.scale + graphCam.y
  };
}

function syncGraphAngleBtn() {
  const btn = document.getElementById("graphResetAngleBtn");
  if (!btn) return;
  const rawDeg = ((Math.round(((graphCam.angle || 0) * 180) / Math.PI) % 360) + 360) % 360;
  const isRotated = rawDeg !== 0 && rawDeg !== 360;
  btn.classList.toggle("hidden", !isRotated);
  if (isRotated) {
    btn.textContent = `${rawDeg}°`;
  }
}

function rotateGraphBy(deltaRad) {
  graphCam.angle = (graphCam.angle || 0) + (deltaRad || 0);
  syncGraphAngleBtn();
  drawZettelGraph();
}

function resetGraphAngle() {
  graphCam.angle = 0;
  syncGraphAngleBtn();
  drawZettelGraph();
}

function buildGraphData() {
  const opts = getGraphOptions();
  const nodesMap = new Map();
  const edges = [];
  const edgeSeen = new Set();
  const addEdge = (a, b, kind) => {
    if (!a || !b || a === b) return;
    const key = `${a}->${b}:${kind}`;
    if (edgeSeen.has(key)) return;
    edgeSeen.add(key);
    edges.push({ a, b, kind, compassDir: "" });
  };

  // 1. 永久卡节点（区分 📘 概念卡 与 💡 观点卡，支持点击图例单独显隐）
  const sortedZ = zettelCards.toSorted((a, b) => compareZettelCodes(a.code, b.code));
  const goldenAngle = 2.399963229728653;
  sortedZ.forEach((z, idx) => {
    const isConcept = z.cardKind === "concept";
    if (isConcept && !opts.showConcept) return;
    if (!isConcept && !opts.showInsight) return;
    const rad = (isConcept ? 105 : 165) + Math.sqrt(idx + 1) * 58;
    const ang = idx * goldenAngle;
    nodesMap.set(z.id, {
      id: z.id,
      type: isConcept ? "concept" : "zettel",
      code: z.code || "",
      title: z.title || "未命名观点",
      body: z.body || "",
      tags: z.tags || [],
      x: Math.cos(ang) * rad,
      y: Math.sin(ang) * rad,
      vx: 0,
      vy: 0,
      degree: 0,
      r: isConcept ? 14 : 11
    });
  });

  // 2. 主题索引 MOC 节点
  if (opts.showMoc) {
    mocCards.forEach((m, idx) => {
      const ang = (idx / Math.max(1, mocCards.length)) * Math.PI * 2 + 0.5;
      const rad = 240;
      nodesMap.set(m.id, {
        id: m.id,
        type: "moc",
        code: "MOC",
        title: m.title || "主题索引",
        body: m.desc || "",
        tags: [],
        x: Math.cos(ang) * rad,
        y: Math.sin(ang) * rad,
        vx: 0,
        vy: 0,
        degree: 0,
        r: 17
      });
    });
  }

  // 3. 永久卡的父子边、双链边与关联文献边（预建 O(1) Map 消除图谱构图期全表扫描）
  const graphNoteById = new Map(notes.map((n) => [n.id, n]));
  const graphZettelByCode = new Map(zettelCards.filter((p) => p && p.code).map((p) => [p.code, p]));
  zettelCards.forEach((z) => {
    if (z.parentCode) {
      const parent = graphZettelByCode.get(z.parentCode);
      if (parent && nodesMap.has(parent.id)) {
        addEdge(parent.id, z.id, "tree");
      }
    }
    (z.links || []).forEach((tid) => {
      if (nodesMap.has(tid)) {
        const beforeLen = edges.length;
        addEdge(z.id, tid, "link");
        if (edges.length > beforeLen) {
          const parsedR = parseLinkReason((z.linkReasons && z.linkReasons[tid]) || "");
          edges[edges.length - 1].compassDir = parsedR.dir || "";
        }
      } else if (opts.showLit) {
        const n = graphNoteById.get(tid);
        if (n) {
          if (!nodesMap.has(n.id)) {
            const zn = nodesMap.get(z.id);
            const ang = Math.random() * Math.PI * 2;
            nodesMap.set(n.id, {
              id: n.id,
              type: "lit",
              code: "文献",
              title: `《${n.book}》`,
              body: n.thought ? `${n.quote} / 想法：${n.thought}` : (n.quote || ""),
              tags: (noteEdits[n.id]?.tags || []),
              x: (zn ? zn.x : 0) + Math.cos(ang) * 120,
              y: (zn ? zn.y : 0) + Math.sin(ang) * 120,
              vx: 0,
              vy: 0,
              degree: 0,
              r: 9
            });
          }
          addEdge(z.id, n.id, "lit");
        }
      }
    });
    if (opts.showLit) {
      const srcIds = Array.isArray(z.sourceNoteIds) && z.sourceNoteIds.length
        ? z.sourceNoteIds
        : (z.sourceNoteId ? [z.sourceNoteId] : []);
      srcIds.forEach((sid) => {
        const n = graphNoteById.get(sid);
        if (!n) return;
        if (!nodesMap.has(n.id)) {
          const zn = nodesMap.get(z.id);
          const ang = Math.random() * Math.PI * 2;
          nodesMap.set(n.id, {
            id: n.id,
            type: "lit",
            code: "文献",
            title: `《${n.book}》`,
            body: n.thought ? `${n.quote} / 想法：${n.thought}` : (n.quote || ""),
            tags: (noteEdits[n.id]?.tags || []),
            x: (zn ? zn.x : 0) + Math.cos(ang) * 120,
            y: (zn ? zn.y : 0) + Math.sin(ang) * 120,
            vx: 0,
            vy: 0,
            degree: 0,
            r: 9
          });
        }
        addEdge(z.id, n.id, "lit");
      });
    }
  });

  // 4. MOC 成员边
  if (opts.showMoc) {
    mocCards.forEach((m) => {
      (m.cardIds || []).forEach((cid) => {
        if (nodesMap.has(cid)) {
          addEdge(m.id, cid, "moc");
        }
      });
    });
  }

  // 5. 计算度数并按节点类型调整半径（类似 Obsidian Hub 越大）
  edges.forEach((e) => {
    const na = nodesMap.get(e.a);
    const nb = nodesMap.get(e.b);
    if (na) na.degree += 1;
    if (nb) nb.degree += 1;
  });

  let nodes = Array.from(nodesMap.values());
  if (!opts.showOrphan) {
    nodes = nodes.filter((n) => n.degree > 0);
  }
  const keptIds = new Set(nodes.map((n) => n.id));
  const validEdges = edges.filter((e) => keptIds.has(e.a) && keptIds.has(e.b));

  nodes.forEach((n) => {
    const base = n.type === "moc" ? 15 : (n.type === "parent" ? 14 : (n.type === "zettel" ? 10 : 8));
    n.r = base + Math.min(11, n.degree * 1.45);
  });

  // 6. 局部图谱过滤（Obsidian Local Graph：仅保留中心节点及其 1~2 跳邻居）
  if (graphLocalCenterId && keptIds.has(graphLocalCenterId)) {
    const adj = new Map();
    validEdges.forEach((e) => {
      if (!adj.has(e.a)) adj.set(e.a, []);
      if (!adj.has(e.b)) adj.set(e.b, []);
      adj.get(e.a).push(e.b);
      adj.get(e.b).push(e.a);
    });
    const visited = new Set([graphLocalCenterId]);
    let frontier = [graphLocalCenterId];
    for (let d = 0; d < graphLocalDepth; d++) {
      const next = [];
      frontier.forEach((cur) => {
        (adj.get(cur) || []).forEach((nb) => {
          if (!visited.has(nb)) {
            visited.add(nb);
            next.push(nb);
          }
        });
      });
      frontier = next;
    }
    nodes = nodes.filter((n) => visited.has(n.id));
  }

  const finalIds = new Set(nodes.map((n) => n.id));
  const finalEdges = validEdges.filter((e) => finalIds.has(e.a) && finalIds.has(e.b));
  const byId = new Map(nodes.map((n) => [n.id, n]));

  // 7. 无界世界坐标力导向布局（更强斥力 + 碰撞防重叠 + 宽松边长）
  const repelStrength = 7200 * opts.repel;
  const linkDist = opts.linkDist;
  const minSep = 54 + opts.repel * 12;

  for (let step = 0; step < 160; step++) {
    const cooling = Math.max(0.18, 1 - step / 185);
    for (let i = 0; i < nodes.length; i++) {
      const ni = nodes[i];
      for (let j = i + 1; j < nodes.length; j++) {
        const nj = nodes[j];
        let dx = nj.x - ni.x;
        let dy = nj.y - ni.y;
        let dist = Math.hypot(dx, dy);
        if (dist < 0.5) {
          dx = (Math.random() - 0.5) * 4;
          dy = (Math.random() - 0.5) * 4;
          dist = Math.hypot(dx, dy) || 1;
        }
        let force = repelStrength / (dist * dist);
        if (dist < minSep) {
          force += (minSep - dist) * 0.45;
        }
        const fx = (dx / dist) * force;
        const fy = (dy / dist) * force;
        ni.vx -= fx; ni.vy -= fy;
        nj.vx += fx; nj.vy += fy;
      }
    }
    finalEdges.forEach((e) => {
      const na = byId.get(e.a);
      const nb = byId.get(e.b);
      if (!na || !nb) return;
      const dx = nb.x - na.x;
      const dy = nb.y - na.y;
      const dist = Math.max(1, Math.hypot(dx, dy));
      const targetLen = e.kind === "tree" ? linkDist * 0.85 : (e.kind === "moc" ? linkDist * 1.15 : linkDist);
      const force = (dist - targetLen) * 0.045;
      const fx = (dx / dist) * force;
      const fy = (dy / dist) * force;
      na.vx += fx; na.vy += fy;
      nb.vx -= fx; nb.vy -= fy;
    });
    nodes.forEach((n) => {
      // 轻微向心引力，避免孤立节点飘太远
      n.vx += (0 - n.x) * 0.0045;
      n.vy += (0 - n.y) * 0.0045;
      const maxStep = 28 * cooling;
      const vLen = Math.hypot(n.vx, n.vy);
      if (vLen > maxStep) {
        n.vx = (n.vx / vLen) * maxStep;
        n.vy = (n.vy / vLen) * maxStep;
      }
      n.x += n.vx;
      n.y += n.vy;
      n.vx *= 0.65;
      n.vy *= 0.65;
    });
  }

  return { nodes, edges: finalEdges };
}

function fitGraphToView(resetAngle = false) {
  resizeGraphCanvas();
  if (!graphNodes.length) {
    graphCam = { x: 0, y: 0, scale: 1, angle: resetAngle ? 0 : (graphCam.angle || 0) };
    syncGraphAngleBtn();
    drawZettelGraph();
    return;
  }
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  graphNodes.forEach((n) => {
    minX = Math.min(minX, n.x - n.r - 36);
    maxX = Math.max(maxX, n.x + n.r + 36);
    minY = Math.min(minY, n.y - n.r - 28);
    maxY = Math.max(maxY, n.y + n.r + 36);
  });
  const bw = Math.max(120, maxX - minX);
  const bh = Math.max(120, maxY - minY);
  const padX = 40;
  const padY = 64;
  const sx = (graphViewSize.w - padX * 2) / bw;
  const sy = (graphViewSize.h - padY * 2) / bh;
  graphCam.x = (minX + maxX) / 2;
  graphCam.y = (minY + maxY) / 2;
  graphCam.scale = Math.max(0.28, Math.min(1.45, Math.min(sx, sy)));
  if (resetAngle) graphCam.angle = 0;
  syncGraphAngleBtn();
  drawZettelGraph();
}

function zoomGraphBy(factor, centerSx, centerSy) {
  const sx = centerSx !== undefined ? centerSx : graphViewSize.w / 2;
  const sy = centerSy !== undefined ? centerSy : graphViewSize.h / 2;
  const before = screenToWorld(sx, sy);
  graphCam.scale = Math.max(0.22, Math.min(3.5, graphCam.scale * factor));
  const after = screenToWorld(sx, sy);
  graphCam.x += (before.x - after.x);
  graphCam.y += (before.y - after.y);
  drawZettelGraph();
}

// 定位/居中仅平移视角中心，保持用户当前的缩放比例与旋转方向（不重置 scale/angle）
function centerGraphView() {
  resizeGraphCanvas();
  if (!graphNodes.length) return;
  if (graphSelectedId) {
    const sel = graphNodes.find((n) => n.id === graphSelectedId);
    if (sel) {
      graphCam.x = sel.x;
      graphCam.y = sel.y;
      drawZettelGraph();
      return;
    }
  }
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  graphNodes.forEach((n) => {
    minX = Math.min(minX, n.x);
    maxX = Math.max(maxX, n.x);
    minY = Math.min(minY, n.y);
    maxY = Math.max(maxY, n.y);
  });
  graphCam.x = (minX + maxX) / 2;
  graphCam.y = (minY + maxY) / 2;
  drawZettelGraph();
}

function getGraphNodeColor(n) {
  // 4 类节点色相彻底拉开：MOC 翠绿 / 概念卡 靛紫 / 观点卡 经典蓝 / 书摘 暖琥珀（绝不混淆）
  if (n.type === "moc") return "#10b981";
  if (n.type === "concept") return "#8b5cf6";
  if (n.type === "parent" || n.type === "zettel") return "#3b82f6";
  return "#f59e0b";
}

function getGraphMatchSet() {
  const kw = (graphSearchKw || "").trim().toLowerCase();
  if (!kw) return null;
  const tokens = kw.split(/\s+/).filter(Boolean);
  const set = new Set();
  graphNodes.forEach((n) => {
    const hay = `${n.code || ""} ${n.title || ""} ${n.body || ""} ${(n.tags || []).join(" ")}`.toLowerCase();
    if (tokens.every((t) => hay.includes(t))) set.add(n.id);
  });
  return set;
}

function drawZettelGraph() {
  const canvas = document.getElementById("zettelGraphCanvas");
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  const w = graphViewSize.w;
  const h = graphViewSize.h;
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  // 背景微弱点阵网格（增加缩放平移空间感）
  const bg = graphDarkTheme ? "#0f172a" : "#f8fafc";
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  const gridStep = 48 * graphCam.scale;
  if (gridStep >= 16) {
    ctx.fillStyle = graphDarkTheme ? "rgba(148, 163, 184, 0.14)" : "rgba(100, 116, 139, 0.16)";
    const ox = ((-graphCam.x * graphCam.scale + w / 2) % gridStep + gridStep) % gridStep;
    const oy = ((-graphCam.y * graphCam.scale + h / 2) % gridStep + gridStep) % gridStep;
    for (let gx = ox; gx < w; gx += gridStep) {
      for (let gy = oy; gy < h; gy += gridStep) {
        ctx.fillRect(gx, gy, 1.5, 1.5);
      }
    }
  }

  if (!graphNodes.length) {
    ctx.fillStyle = graphDarkTheme ? "#94a3b8" : "#64748b";
    ctx.font = "14px -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("暂无可显示的节点", w / 2, h / 2 - 11);
    ctx.fillText("去永久卡新建卡片后即可生成关系网", w / 2, h / 2 + 13);
    ctx.restore();
    return;
  }

  const opts = getGraphOptions();
  const byId = new Map(graphNodes.map((n) => [n.id, n]));
  const matchSet = getGraphMatchSet();

  // 选中节点及其 1 跳邻居集合（Obsidian 高亮聚焦效果）
  const focusSet = new Set();
  if (graphSelectedId && byId.has(graphSelectedId)) {
    focusSet.add(graphSelectedId);
    graphEdges.forEach((e) => {
      if (e.a === graphSelectedId) focusSet.add(e.b);
      else if (e.b === graphSelectedId) focusSet.add(e.a);
    });
  }
  const hasFocus = focusSet.size > 0;

  // 1. 绘制连线（全图低透明保持干净克制，点选或聚焦时亮起清晰东西南北 4 色）
  graphEdges.forEach((e) => {
    const na = byId.get(e.a);
    const nb = byId.get(e.b);
    if (!na || !nb) return;
    const pa = worldToScreen(na.x, na.y);
    const pb = worldToScreen(nb.x, nb.y);
    const isFocusEdge = hasFocus && (e.a === graphSelectedId || e.b === graphSelectedId);
    const isSearchEdge = matchSet && (matchSet.has(e.a) && matchSet.has(e.b));
    const dirMeta = e.compassDir ? LINK_COMPASS_DIRS[e.compassDir] : null;
    const showCompassColor = isFocusEdge || Boolean(graphLocalCenterId);

    let alpha = graphDarkTheme ? 0.28 : 0.3;
    if (hasFocus) alpha = isFocusEdge ? 0.94 : 0.07;
    else if (matchSet) alpha = isSearchEdge ? 0.85 : 0.09;
    else if (graphLocalCenterId && dirMeta) alpha = 0.78;

    ctx.save();
    ctx.globalAlpha = alpha;
    if (e.kind === "tree") {
      ctx.strokeStyle = graphDarkTheme ? "#818cf8" : "#4f46e5";
      ctx.lineWidth = isFocusEdge ? 2.4 : 1.5;
    } else if (e.kind === "moc") {
      ctx.strokeStyle = graphDarkTheme ? "#2dd4bf" : "#0d9488";
      ctx.lineWidth = isFocusEdge ? 2.2 : 1.3;
    } else if (e.kind === "lit") {
      ctx.strokeStyle = graphDarkTheme ? "#fbbf24" : "#d97706";
      ctx.lineWidth = isFocusEdge ? 2.0 : 1.2;
    } else if (dirMeta && showCompassColor) {
      ctx.strokeStyle = graphDarkTheme ? dirMeta.colorDark : dirMeta.colorLight;
      ctx.lineWidth = isFocusEdge ? 2.5 : 1.7;
      if (e.compassDir === "E") ctx.setLineDash([6, 4]);
    } else {
      ctx.strokeStyle = dirMeta && e.compassDir === "E"
        ? (graphDarkTheme ? "#fbbf24" : "#d97706")
        : (dirMeta && e.compassDir === "W" ? (graphDarkTheme ? "#a78bfa" : "#7c3aed") : (graphDarkTheme ? "#94a3b8" : "#64748b"));
      ctx.lineWidth = isFocusEdge ? 2.2 : 1.35;
      if (e.compassDir === "E") ctx.setLineDash([5, 4]);
    }

    ctx.beginPath();
    ctx.moveTo(pa.x, pa.y);
    if (e.compassDir === "W") {
      // 类比/跨界连线用轻微弧线，一眼识别跨区连接
      const mx = (pa.x + pb.x) / 2 - (pb.y - pa.y) * 0.14;
      const my = (pa.y + pb.y) / 2 + (pb.x - pa.x) * 0.14;
      ctx.quadraticCurveTo(mx, my, pb.x, pb.y);
    } else {
      ctx.lineTo(pb.x, pb.y);
    }
    ctx.stroke();
    ctx.setLineDash([]);

    // 可选方向箭头（落在目标节点边缘）
    if (opts.showArrows && graphCam.scale >= 0.45) {
      const dx = pb.x - pa.x;
      const dy = pb.y - pa.y;
      const dist = Math.hypot(dx, dy);
      const targetR = nb.r * graphCam.scale + 4;
      if (dist > targetR + 12) {
        const ux = dx / dist;
        const uy = dy / dist;
        const tipX = pb.x - ux * targetR;
        const tipY = pb.y - uy * targetR;
        const aLen = Math.max(5, Math.min(9, 7 * graphCam.scale));
        ctx.beginPath();
        ctx.moveTo(tipX, tipY);
        ctx.lineTo(tipX - ux * aLen - uy * (aLen * 0.48), tipY - uy * aLen + ux * (aLen * 0.48));
        ctx.lineTo(tipX - ux * aLen + uy * (aLen * 0.48), tipY - uy * aLen - ux * (aLen * 0.48));
        ctx.closePath();
        ctx.fillStyle = ctx.strokeStyle;
        ctx.fill();
      }
    }
    ctx.restore();
  });

  // 1.5 纯画布发光星轨视觉溯源图层（零文字路径，时间越近越亮、越早越淡）
  const activeTrailNodes = graphTrail.map((id) => byId.get(id)).filter(Boolean);
  const trailStepMap = new Map();
  activeTrailNodes.forEach((tn, idx) => trailStepMap.set(tn.id, idx + 1));
  if (activeTrailNodes.length >= 2) {
    const segTotal = activeTrailNodes.length - 1;
    const trailColor = graphDarkTheme ? "#38bdf8" : "#4f46e5";
    for (let i = 0; i < segTotal; i++) {
      const na = activeTrailNodes[i];
      const nb = activeTrailNodes[i + 1];
      const pa = worldToScreen(na.x, na.y);
      const pb = worldToScreen(nb.x, nb.y);
      const recency = (i + 1) / segTotal; // 0 -> 1 越近越亮
      ctx.save();
      ctx.globalAlpha = 0.28 + recency * 0.68;
      ctx.strokeStyle = trailColor;
      ctx.lineWidth = 2.2 + recency * 1.8;
      ctx.shadowColor = trailColor;
      ctx.shadowBlur = graphDarkTheme ? (6 + recency * 8) : (3 + recency * 4);
      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y);
      const mx = (pa.x + pb.x) / 2 - (pb.y - pa.y) * 0.08;
      const my = (pa.y + pb.y) / 2 + (pb.x - pa.x) * 0.08;
      ctx.quadraticCurveTo(mx, my, pb.x, pb.y);
      ctx.stroke();
      // 星轨中段小方向箭头
      const dx = pb.x - mx;
      const dy = pb.y - my;
      const dist = Math.hypot(dx, dy);
      if (dist > 14) {
        const ux = dx / dist;
        const uy = dy / dist;
        const tipX = mx + ux * Math.min(dist * 0.45, 22);
        const tipY = my + uy * Math.min(dist * 0.45, 22);
        ctx.beginPath();
        ctx.moveTo(tipX, tipY);
        ctx.lineTo(tipX - ux * 7 - uy * 3.5, tipY - uy * 7 + ux * 3.5);
        ctx.lineTo(tipX - ux * 7 + uy * 3.5, tipY - uy * 7 - ux * 3.5);
        ctx.closePath();
        ctx.fillStyle = trailColor;
        ctx.fill();
      }
      ctx.restore();
    }
  }

  // 2. 绘制节点
  graphNodes.forEach((n) => {
    const p = worldToScreen(n.x, n.y);
    const sr = Math.max(5, n.r * graphCam.scale);
    const isSel = n.id === graphSelectedId;
    const isNeighbor = hasFocus && focusSet.has(n.id);
    const isMatch = matchSet && matchSet.has(n.id);
    const trailStep = trailStepMap.get(n.id) || 0;

    let alpha = 1;
    if (hasFocus && !isNeighbor) alpha = trailStep ? 0.78 : 0.16;
    else if (matchSet && !isMatch && !isSel) alpha = trailStep ? 0.72 : 0.18;

    ctx.save();
    ctx.globalAlpha = alpha;

    // 选中或搜索命中双层光环（搜索命中严格保持节点原色，不染黄！）
    if (isSel || isMatch) {
      const nodeColor = getGraphNodeColor(n);
      ctx.beginPath();
      ctx.arc(p.x, p.y, sr + (isSel ? 7 : 5.5), 0, Math.PI * 2);
      ctx.fillStyle = isSel ? "rgba(255, 255, 255, 0.28)" : "rgba(255, 255, 255, 0.2)";
      ctx.fill();
      ctx.beginPath();
      ctx.arc(p.x, p.y, sr + (isSel ? 4.5 : 3.5), 0, Math.PI * 2);
      ctx.strokeStyle = isSel ? "#ffffff" : nodeColor;
      ctx.lineWidth = isSel ? 2.4 : 2.2;
      ctx.stroke();
    }

    ctx.beginPath();
    ctx.arc(p.x, p.y, isMatch && !isSel ? sr + 1.2 : sr, 0, Math.PI * 2);
    ctx.fillStyle = getGraphNodeColor(n);
    ctx.fill();
    ctx.lineWidth = (isSel || isMatch) ? 2.4 : 1.6;
    ctx.strokeStyle = (isSel || isMatch) ? "#fff" : (graphDarkTheme ? "#1e293b" : "#fff");
    ctx.stroke();

    // 节点内短编号（足够大时显示）
    if (sr >= 10 && n.code && n.type !== "lit") {
      ctx.fillStyle = "#fff";
      const codeFont = Math.max(9, Math.min(12, Math.round(sr * 0.62)));
      ctx.font = `700 ${codeFont}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(n.code.slice(0, 4), p.x, p.y);
    }
    // 纯画布视觉溯源：节点右上角极小数字步标 ①②③（零文字路径）
    if (trailStep && activeTrailNodes.length >= 2) {
      const bx = p.x + sr * 0.76;
      const by = p.y - sr * 0.76;
      const br = 7;
      const isLatest = trailStep === activeTrailNodes.length;
      ctx.beginPath();
      ctx.arc(bx, by, br, 0, Math.PI * 2);
      ctx.fillStyle = isLatest ? "#0284c7" : (graphDarkTheme ? "#334155" : "#4f46e5");
      ctx.fill();
      ctx.lineWidth = 1.4;
      ctx.strokeStyle = "#ffffff";
      ctx.stroke();
      ctx.fillStyle = "#ffffff";
      ctx.font = "800 8.5px -apple-system, BlinkMacSystemFont, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(String(trailStep), bx, by + 0.4);
    }
    ctx.restore();
  });

  // 3. Obsidian 风格智能文字标签（缩放渐显 + 屏幕空间碰撞防重叠）
  const labelPriority = graphNodes.toSorted((a, b) => {
    const score = (n) => {
      if (n.id === graphSelectedId) return 1000;
      if (matchSet && matchSet.has(n.id)) return 900;
      if (hasFocus && focusSet.has(n.id)) return 750 + n.degree;
      if (n.type === "moc") return 500 + n.degree;
      if (n.type === "parent") return 400 + n.degree;
      return n.degree * 10;
    };
    return score(b) - score(a);
  });

  const placedRects = [];
  const fontSize = Math.max(10.5, Math.min(13.5, 11 + (graphCam.scale - 0.8) * 2.5));
  ctx.font = `600 ${fontSize}px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "top";

  labelPriority.forEach((n) => {
    const isSel = n.id === graphSelectedId;
    const isNeighbor = hasFocus && focusSet.has(n.id);
    const isMatch = matchSet && matchSet.has(n.id);

    // 缩得很小时只显示重点节点标签，放大后全部展开
    if (!isSel && !isMatch && !isNeighbor) {
      if (graphCam.scale < 0.52 && n.type !== "moc" && n.type !== "parent") return;
      if (graphCam.scale < 0.38 && n.degree < 2) return;
    }
    if (hasFocus && !isNeighbor) return;

    const p = worldToScreen(n.x, n.y);
    if (p.x < -80 || p.x > w + 80 || p.y < -40 || p.y > h + 40) return;

    const sr = Math.max(5, n.r * graphCam.scale);
    const maxChars = graphCam.scale >= 1.25 ? 16 : (graphCam.scale >= 0.85 ? 11 : 8);
    const rawTitle = n.type === "lit" ? n.title : (n.code && n.type !== "moc" ? `${n.code} ${n.title}` : n.title);
    const text = rawTitle.length > maxChars ? `${rawTitle.slice(0, maxChars)}…` : rawTitle;
    const tw = ctx.measureText(text).width;
    const padX = 5;
    const padY = 2;
    const rx = p.x - tw / 2 - padX;
    const ry = p.y + sr + 4;
    const rw = tw + padX * 2;
    const rh = fontSize + padY * 2 + 2;

    // 屏幕碰撞检测：如果与更高优先级标签重叠则隐藏（选中节点除外）
    if (!isSel) {
      const overlaps = placedRects.some((r) => !(rx + rw + 4 < r.x || rx - 4 > r.x + r.w || ry + rh + 2 < r.y || ry - 2 > r.y + r.h));
      if (overlaps) return;
    }
    placedRects.push({ x: rx, y: ry, w: rw, h: rh });

    ctx.save();
    ctx.globalAlpha = (matchSet && !isMatch && !isSel) ? 0.25 : 0.95;
    ctx.fillStyle = graphDarkTheme ? "rgba(15, 23, 42, 0.78)" : "rgba(255, 255, 255, 0.86)";
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(rx, ry, rw, rh, 4);
    else ctx.rect(rx, ry, rw, rh);
    ctx.fill();

    ctx.fillStyle = isSel
      ? (graphDarkTheme ? "#c7d2fe" : "#3730a3")
      : (graphDarkTheme ? "#e2e8f0" : "#1e293b");
    ctx.fillText(text, p.x, ry + padY + 1);
    ctx.restore();
  });

  ctx.restore();
}

let graphNodeCardCollapsed = false;

function toggleGraphNodeCardFold(ev) {
  if (ev) ev.stopPropagation();
  graphNodeCardCollapsed = !graphNodeCardCollapsed;
  renderGraphNodeCard();
}

function renderGraphNodeCard() {
  const box = document.getElementById("graphNodeCard");
  if (!box) return;
  const n = graphSelectedId ? graphNodes.find((x) => x.id === graphSelectedId) : null;
  if (!n) {
    box.classList.add("hidden");
    box.classList.remove("is-expanded");
    box.replaceChildren();
    return;
  }
  const badgeMap = {
    moc: `<span style="background:#10b981;color:#fff;padding:2px 7px;border-radius:999px;font-size:11px;font-weight:700;">🗺️ 主题索引</span>`,
    concept: `<span style="background:#8b5cf6;color:#fff;padding:2px 7px;border-radius:999px;font-size:11px;font-weight:700;">📘 概念卡 ${escapeHtml(n.code)}</span>`,
    parent: `<span style="background:#3b82f6;color:#fff;padding:2px 7px;border-radius:999px;font-size:11px;font-weight:700;">💡 观点卡 ${escapeHtml(n.code)}</span>`,
    zettel: `<span style="background:#3b82f6;color:#fff;padding:2px 7px;border-radius:999px;font-size:11px;font-weight:700;">💡 观点卡 ${escapeHtml(n.code)}</span>`,
    lit: `<span style="background:#f59e0b;color:#fff;padding:2px 7px;border-radius:999px;font-size:11px;font-weight:700;">📖 书摘</span>`
  };
  const isLocalThis = graphLocalCenterId === n.id;
  const expanded = !graphNodeCardCollapsed;
  box.classList.remove("hidden");
  box.classList.toggle("is-expanded", expanded);
  box.style.cursor = "default";
  box.onclick = null;

  // 展开态补充完整元信息（标签、来源书目、四向关联邻居芯片、直达飞跃）
  let extraFullHtml = "";
  if (expanded) {
    if (n.type === "concept" || n.type === "zettel" || n.type === "parent") {
      const z = zettelCards.find((x) => x.id === n.id);
      if (z) {
        const tagsPart = (z.tags || []).length
          ? `<div class="row" style="gap:4px;margin-top:6px;">${z.tags.map((t) => `<span style="font-size:11px;padding:1px 7px;border-radius:999px;background:rgba(148,163,184,0.2);">#${escapeHtml(t)}</span>`).join("")}</div>`
          : "";
        const bookPart = z.sourceBook ? `<div style="font-size:11.5px;opacity:0.78;margin-top:5px;">📖 来源：《${escapeHtml(z.sourceBook)}》</div>` : "";
        const compass = getZettelCompassNeighbors(z);
        const nbChips = [];
        ["N", "S", "W", "E", "OTHER"].forEach((dk) => {
          (compass[dk] || []).forEach((it) => {
            const dm = it.dir ? LINK_COMPASS_DIRS[it.dir] : null;
            nbChips.push(`<button type="button" class="compass-badge ${dm ? dm.cls : "note-rel"}" style="cursor:pointer;" onclick="event.stopPropagation(); flyToGraphNode('${escAttr(it.card.id)}')">${dm ? dm.icon : "🔗"} ${escapeHtml(it.card.code)} ${escapeHtml((it.card.title || "").slice(0, 10))}</button>`);
          });
        });
        // 同步列出所属主题索引 (MOC) 胶囊，使「关联 N 条连线」口径与可见胶囊完全对齐
        (mocCards || []).filter((m) => (m.cardIds || []).includes(z.id)).forEach((m) => {
          nbChips.push(`<button type="button" class="compass-badge dir-s" style="cursor:pointer;" onclick="event.stopPropagation(); flyToGraphNode('${escAttr(m.id)}')">🗺️ ${escapeHtml((m.title || "").slice(0, 10))}</button>`);
        });
        const srcNotes = (z.sourceNoteIds || []).map((sid) => notes.find((x) => x.id === sid)).filter(Boolean);
        const srcPart = srcNotes.length
          ? `<div style="margin-top:7px;font-size:12px;opacity:0.86;padding:6px 8px;border-radius:8px;background:rgba(245,158,11,0.12);border-left:2px solid #f59e0b;">📖 ${escapeHtml(srcNotes[0].book)}：“${escapeHtml((srcNotes[0].quote || "").slice(0, 90))}${(srcNotes[0].quote || "").length > 90 ? "…" : ""}”${srcNotes.length > 1 ? `（共 ${srcNotes.length} 条书摘）` : ""}</div>`
          : "";
        extraFullHtml = `${bookPart}${tagsPart}${srcPart}${nbChips.length ? `<div class="graph-node-card-neighbors">${nbChips.join("")}</div>` : ""}`;
      }
    } else if (n.type === "moc") {
      const m = mocCards.find((x) => x.id === n.id);
      if (m && (m.cardIds || []).length) {
        const chips = m.cardIds.map((cid) => {
          const z = zettelCards.find((x) => x.id === cid);
          return z ? `<button type="button" class="compass-badge dir-n" style="cursor:pointer;" onclick="event.stopPropagation(); flyToGraphNode('${escAttr(z.id)}')">${z.cardKind === "concept" ? "📘" : "💡"} ${escapeHtml(z.code)} ${escapeHtml((z.title || "").slice(0, 10))}</button>` : "";
        }).filter(Boolean);
        if (chips.length) extraFullHtml = `<div class="graph-node-card-neighbors">${chips.join("")}</div>`;
      }
    }
  }

  const inLandscape = isGraphLandscapeActive();
  box.classList.toggle("is-drawer-collapsed", inLandscape && graphDrawerCollapsed);
  box.innerHTML = `
    <button type="button" class="graph-drawer-mini-peek" onclick="toggleGraphDrawerCollapsed(event)" title="展开节点详情">◂ 详情</button>
    ${inLandscape ? "" : `<div class="graph-card-fold-bar"><button type="button" class="graph-card-fold-btn" onclick="toggleGraphNodeCardFold(event)" title="${expanded ? "收起为简要模式" : "展开查看全文"}">${expanded ? "▾" : "▴"}</button></div>`}
    <div class="between" style="gap: 6px; margin-bottom: 4px;">
      <div class="row" style="gap: 6px;">
        ${badgeMap[n.type] || ""}
        <span style="font-size: 11px; opacity: 0.75;">关联 ${n.degree} 条连线</span>
      </div>
      <div class="row" style="gap: 4px; flex-shrink: 0;">
        ${inLandscape ? `<button type="button" onclick="toggleGraphDrawerCollapsed(event)" title="贴边收起抽屉" style="background:rgba(148,163,184,0.22);border:none;color:inherit;font-size:12px;padding:1px 6px;border-radius:6px;">▸</button>` : ""}
        <button type="button" onclick="event.stopPropagation(); selectGraphNode('')" style="background:transparent;border:none;color:inherit;font-size:14px;padding:0 4px;opacity:0.75;">✕</button>
      </div>
    </div>
    <div style="font-weight: 700; font-size: 14.5px; line-height: 1.4;">${escapeHtml(n.title)}</div>
    ${n.body ? `<div class="${expanded ? "graph-node-card-fullbody" : "graph-node-card-sub"}">${escapeHtml(n.body)}</div>` : ""}
    ${extraFullHtml}
    <div class="between" style="margin-top: 8px; gap: 6px;">
      <div class="row" style="gap: 6px;">
        <button type="button" style="padding: 5px 10px; font-size: 12px; background: #0f766e; color: #fff; border: none;" onclick="event.stopPropagation(); editGraphNodeInPlace('${escAttr(n.id)}')">✏️ 原地编辑</button>
        <button type="button" style="padding: 5px 10px; font-size: 12px; background: ${isLocalThis ? "#d97706" : "rgba(148,163,184,0.22)"}; color: inherit; border: 1px solid rgba(148,163,184,0.35);" onclick="event.stopPropagation(); toggleGraphLocalForNode('${escAttr(n.id)}')">${isLocalThis ? "🌐 返回全图" : "🎯 聚焦关联"}</button>
      </div>
      <button type="button" style="padding: 4px 8px; font-size: 11.5px; background: transparent; color: inherit; border: 1px solid rgba(148,163,184,0.35); border-radius: 7px;" onclick="event.stopPropagation(); openGraphPreviewModal('${escAttr(n.id)}')">🗂️ 叠栈漫游</button>
    </div>
  `;
}

function toggleGraphDrawerCollapsed(ev) {
  if (ev) ev.stopPropagation();
  graphDrawerCollapsed = !graphDrawerCollapsed;
  renderGraphNodeCard();
  if (graphSelectedId) {
    const sel = graphNodes.find((x) => x.id === graphSelectedId);
    if (sel) panNodeToVisibleCenter(sel, true);
  }
}

function panNodeToVisibleCenter(node, animate = false) {
  if (!node || !graphViewSize.h || !graphViewSize.w) return;
  const inLandscape = isGraphLandscapeActive();
  let targetSx = graphViewSize.w / 2;
  let targetSy = graphViewSize.h / 2;
  let needShift = false;
  const curScreen = worldToScreen(node.x, node.y);

  if (inLandscape && !graphDrawerCollapsed) {
    // 横屏全屏右侧 37% 抽屉打开时，将目标节点居于左侧 63% 主画布正中
    targetSx = Math.round(graphViewSize.w * 0.31);
    targetSy = Math.round(graphViewSize.h * 0.5);
    if (curScreen.x > graphViewSize.w * 0.56 || curScreen.x < 44 || curScreen.y < 48 || curScreen.y > graphViewSize.h - 48) {
      needShift = true;
    }
  } else if (!inLandscape) {
    targetSx = graphViewSize.w / 2;
    targetSy = Math.max(82, Math.round(graphViewSize.h * 0.28));
    if (curScreen.y > graphViewSize.h * 0.45 || curScreen.y < 52 || curScreen.x < 36 || curScreen.x > graphViewSize.w - 36) {
      needShift = true;
    }
  } else {
    if (curScreen.x < 44 || curScreen.x > graphViewSize.w - 44 || curScreen.y < 48 || curScreen.y > graphViewSize.h - 48) {
      needShift = true;
    }
  }
  if (!needShift && !animate) return;
  const dxScreen = targetSx - graphViewSize.w / 2;
  const dyScreen = targetSy - graphViewSize.h / 2;
  const ang = graphCam.angle || 0;
  const c = Math.cos(-ang);
  const s = Math.sin(-ang);
  const nextX = node.x - (dxScreen * c - dyScreen * s) / graphCam.scale;
  const nextY = node.y - (dxScreen * s + dyScreen * c) / graphCam.scale;
  if (animate) {
    animateGraphCameraTo(nextX, nextY, graphCam.scale, 240);
  } else {
    graphCam.x = nextX;
    graphCam.y = nextY;
  }
}

function selectGraphNode(id, autoShift = true, opts = {}) {
  const changed = id !== graphSelectedId;
  graphSelectedId = id || "";
  if (changed && graphSelectedId) {
    graphNodeCardCollapsed = false; // 单击节点默认直接全文展开
    graphDrawerCollapsed = false;
    if (!opts.skipTrailPush) pushGraphTrail(graphSelectedId);
  }
  if (graphSelectedId && autoShift) {
    const selNode = graphNodes.find((x) => x.id === graphSelectedId);
    if (selNode) panNodeToVisibleCenter(selNode, Boolean(opts.animate));
  }
  if (!graphSelectedId && graphSearchDropOpen) {
    graphSearchDropOpen = false;
    _syncGraphSearchControls();
  }
  _syncGraphTrailControls();
  renderGraphNodeCard();
  if (!opts.animate) drawZettelGraph();
}

function flyToGraphNode(encodedId) {
  const id = decodeURIComponent(encodedId);
  closeGraphPreviewModal();
  const target = graphNodes.find((x) => x.id === id);
  if (!target) {
    showToast("该节点当前被筛选隐藏了");
    return;
  }
  const nextScale = Math.max(graphCam.scale, 1.15);
  graphCam.scale = nextScale;
  selectGraphNode(target.id, true, { animate: true });
}

function editGraphNodeInPlace(encodedId) {
  const id = decodeURIComponent(encodedId);
  const n = graphNodes.find((x) => x.id === id);
  if (!n) return;
  closeGraphPreviewModal();
  // 不退出全屏、不切页，直接在图谱上方弹出编辑弹窗
  if (n.type === "moc") {
    openMocModal(n.id);
  } else if (n.type === "lit") {
    openCardEditorModal(escAttr(n.id));
  } else {
    openZettelModal(n.id);
  }
}

let cardPreviewStack = [];
let cardPreviewFromGraph = false;
let cardPreviewAnimClass = "";
let cardPreviewSpinesExpanded = false;
let cardPreviewLayoutPref = "auto"; // "auto" | "vertical" | "andy"
let cardPreviewSwipeBound = false;

const UNLINKED_STOP_WORDS = new Set([
  "这个", "那个", "一个", "我们", "你们", "他们", "自己", "因为", "所以", "如果", "但是", "而且",
  "就是", "不是", "可以", "应该", "需要", "没有", "已经", "其实", "非常", "如何", "什么", "为什么",
  "时候", "觉得", "认为", "通过", "进行", "核心", "结论", "原因", "例子", "应用", "场景", "关于",
  "以及", "或者", "一种", "如何", "怎么", "本质", "问题", "方法", "思考", "观点", "关系", "影响",
  "真正", "重要", "往往", "总是", "很多", "所有", "任何", "其中", "之后", "之前", "不仅", "而是"
]);

function _extractCardMatchTerms(title, tags = []) {
  const out = [];
  const seen = new Set();
  const push = (term, weight) => {
    const clean = String(term || "").trim();
    if (clean.length < 2 || clean.length > 14) return;
    if (UNLINKED_STOP_WORDS.has(clean)) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ term: clean, key, weight });
  };
  const rawTitle = String(title || "").trim();
  // 引号/书名号内的专有概念权重最高
  const quotedRe = /[「“《【]([^」”》】]{2,12})[」”》】]/g;
  let m;
  while ((m = quotedRe.exec(rawTitle)) !== null) {
    push(m[1], 10);
  }
  // 完整短标题
  const plainTitle = rawTitle.replace(/[「」“”《》【】（）()：:，,。！？!?·—\-]/g, " ").trim();
  if (plainTitle.length >= 2 && plainTitle.length <= 10 && !plainTitle.includes(" ")) {
    push(plainTitle, 9);
  }
  // 标题按标点切分出的短语与词段
  rawTitle.split(/[^\u4e00-\u9fa5A-Za-z0-9]+/).filter(Boolean).forEach((seg) => {
    if (/^[A-Za-z0-9]{4,}$/.test(seg)) {
      push(seg, 7);
    } else if (seg.length >= 2 && seg.length <= 6) {
      push(seg, seg.length >= 3 ? 8 : 5);
    } else if (seg.length > 6) {
      // 从长段中取 3 字与 2 字有意义词
      if (typeof THEME_CONCEPTS !== "undefined") {
        THEME_CONCEPTS.forEach((c) => {
          if (seg.includes(c)) push(c, 7);
        });
      }
      for (let i = 0; i <= Math.min(seg.length - 3, 12); i += 2) {
        const tri = seg.slice(i, i + 3);
        if (!UNLINKED_STOP_WORDS.has(tri)) push(tri, 5);
      }
    }
  });
  // 自定义主题标签作为辅助信号
  (tags || []).forEach((t) => {
    const clean = String(t || "").trim();
    if (clean.length >= 2 && clean.length <= 8) push(clean, 4);
  });
  return out.sort((a, b) => b.weight - a.weight || b.term.length - a.term.length).slice(0, 12);
}

function extractMentionSnippetHtml(text, term, radius = 26) {
  const raw = String(text || "").replace(/\s+/g, " ").trim();
  if (!raw) return "";
  if (!term) {
    const slice = raw.length > radius * 2 ? `${raw.slice(0, radius * 2)}…` : raw;
    return escapeHtml(slice);
  }
  const idx = raw.toLowerCase().indexOf(String(term).toLowerCase());
  if (idx < 0) {
    const slice = raw.length > radius * 2 ? `${raw.slice(0, radius * 2)}…` : raw;
    return escapeHtml(slice);
  }
  const start = Math.max(0, idx - radius);
  const end = Math.min(raw.length, idx + term.length + radius);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < raw.length ? "…" : "";
  const before = escapeHtml(raw.slice(start, idx));
  const hit = escapeHtml(raw.slice(idx, idx + term.length));
  const after = escapeHtml(raw.slice(idx + term.length, end));
  return `${prefix}${before}<mark class="unlinked-mark">${hit}</mark>${after}${suffix}`;
}

function getBacklinkContextHtml(sourceCard, targetCard) {
  if (!sourceCard) return "";
  const body = String(sourceCard.body || "").replace(/\s+/g, " ").trim();
  if (!body) return sourceCard.sourceBook ? `来自《${escapeHtml(sourceCard.sourceBook)}》` : "（暂无正文摘要）";
  const targetTerms = targetCard ? _extractCardMatchTerms(targetCard.title || "", targetCard.tags || []) : [];
  const lowerBody = body.toLowerCase();
  const hit = targetTerms.find((t) => t.weight >= 5 && lowerBody.includes(t.key));
  if (hit) return extractMentionSnippetHtml(body, hit.term, 28);
  return escapeHtml(body.length > 68 ? `${body.slice(0, 68)}…` : body);
}

function findUnlinkedMentions(cardLike, limit = 5) {
  if (!cardLike) return [];
  const selfId = cardLike.id || "";
  const selfCode = cardLike.code || "";
  const selfParent = cardLike.parentCode || "";
  const selfTitle = String(cardLike.title || "").trim();
  const selfBody = String(cardLike.body || "").trim();
  const selfTags = Array.isArray(cardLike.tags) ? cardLike.tags : [];
  const selfHay = `${selfTitle} ${selfBody}`.toLowerCase();

  if (!selfTitle && !selfBody && !selfTags.length) return [];

  const linkedIds = new Set([...(cardLike.links || []), ...(cardLike.sourceNoteIds || [])]);
  if (selfId) {
    linkedIds.add(selfId);
    // 已有反向链接的也排除
    zettelCards.forEach((other) => {
      if ((other.links || []).includes(selfId)) linkedIds.add(other.id);
    });
  }

  const selfTerms = _extractCardMatchTerms(selfTitle, selfTags);
  const selfTagSet = new Set(selfTags);
  const selfConcepts = typeof THEME_CONCEPTS !== "undefined"
    ? THEME_CONCEPTS.filter((c) => selfHay.includes(c.toLowerCase()))
    : [];

  const results = [];

  zettelCards.forEach((other) => {
    if (!other || linkedIds.has(other.id)) return;
    if (selfCode && other.parentCode === selfCode) return;
    if (selfParent && other.code === selfParent) return;

    const otherTitle = String(other.title || "").trim();
    const otherBody = String(other.body || "").trim();
    const otherHay = `${otherTitle} ${otherBody}`.toLowerCase();
    if (!otherHay.trim()) return;

    let bestScore = 0;
    let bestTerm = "";
    let directionHint = "";
    let snippetSource = otherBody || otherTitle;

    // 1. 对方卡片正文/标题直接提到了本卡的核心词
    for (const t of selfTerms) {
      if (t.weight < 5) continue;
      if (otherHay.includes(t.key)) {
        const sc = t.weight * 3 + (otherTitle.toLowerCase().includes(t.key) ? 6 : 0);
        if (sc > bestScore) {
          bestScore = sc;
          bestTerm = t.term;
          directionHint = `对方提到「${t.term}」`;
          snippetSource = otherBody.toLowerCase().includes(t.key) ? otherBody : `${otherTitle}：${otherBody}`;
        }
      }
    }

    // 2. 本卡正文直接提到了对方卡片的标题/核心词
    const otherTerms = _extractCardMatchTerms(otherTitle, other.tags || []);
    for (const ot of otherTerms) {
      if (ot.weight < 5) continue;
      if (selfHay.includes(ot.key)) {
        const sc = ot.weight * 3 + 2;
        if (sc > bestScore) {
          bestScore = sc;
          bestTerm = ot.term;
          directionHint = `本卡提到「${ot.term}」`;
          snippetSource = selfBody.toLowerCase().includes(ot.key) ? selfBody : `${selfTitle}：${selfBody}`;
        }
      }
    }

    // 3. 隐形 AI 语义概念词与隐形领域共振（0ms 零字重合跨书召回）
    if (bestScore === 0) {
      const selfAiKws = new Set((cardLike.aiKeywords || []).map((k) => String(k).toLowerCase()));
      const selfAiDoms = new Set((cardLike.aiDomains || []).map((d) => String(d).toLowerCase()));
      const sharedAiKw = (other.aiKeywords || []).find((k) => selfAiKws.has(String(k).toLowerCase()));
      if (sharedAiKw) {
        bestScore = 15;
        bestTerm = sharedAiKw;
        directionHint = `隐性概念共振「${sharedAiKw}」`;
        snippetSource = otherBody || otherTitle;
      } else {
        const sharedAiDoms = (other.aiDomains || []).filter((d) => selfAiDoms.has(String(d).toLowerCase()));
        if (sharedAiDoms.length >= 2) {
          bestScore = 13;
          bestTerm = sharedAiDoms[0];
          directionHint = `同领域共振「${sharedAiDoms.slice(0, 2).join(" / ")}」`;
          snippetSource = otherBody || otherTitle;
        }
      }
    }

    // 4. 共同主题标签 + 共同核心概念共振（仅在无直接词命中时补充，且需双重命中防止噪音）
    if (bestScore === 0 && selfTagSet.size > 0 && Array.isArray(other.tags) && other.tags.length > 0) {
      const sharedTags = other.tags.filter((t) => selfTagSet.has(t));
      if (sharedTags.length > 0) {
        const sharedConcept = selfConcepts.find((c) => otherHay.includes(c.toLowerCase()));
        if (sharedConcept) {
          bestScore = 11 + sharedTags.length * 2;
          bestTerm = sharedConcept;
          directionHint = `同主题 #${sharedTags[0]} · 共现「${sharedConcept}」`;
          snippetSource = otherBody || otherTitle;
        }
      }
    }

    if (bestScore >= 11) {
      results.push({
        type: "zettel",
        card: other,
        score: bestScore,
        matchedTerm: bestTerm,
        directionHint,
        snippetHtml: extractMentionSnippetHtml(snippetSource, bestTerm, 26)
      });
    }
  });

  // 若已开启本地 AI 智能双链，同步融合本机向量库语义共鸣/观点碰撞结果（零字重合也能召回）
  if (typeof getSemanticZettelMatchesForCard === "function") {
    const semMatches = getSemanticZettelMatchesForCard(cardLike, limit);
    const existingMap = new Map(results.map((r) => [r.card.id, r]));
    semMatches.forEach((sm) => {
      const hit = existingMap.get(sm.card.id);
      if (hit) {
        hit.score = Math.max(hit.score, sm.score + 6);
        hit.isSemantic = true;
        hit.semanticBadge = sm.semanticBadge;
        hit.directionHint = `${sm.semanticBadge} · ${hit.directionHint}`;
      } else {
        results.push(sm);
      }
    });
  }

  results.sort((a, b) => b.score - a.score);
  return results.slice(0, limit);
}

function quickAddUnlinkedMention(encodedSourceId, encodedTargetId, encodedReasonHint = "", fromContext = "preview") {
  const sourceId = decodeURIComponent(encodedSourceId);
  const targetId = decodeURIComponent(encodedTargetId);
  const reasonHint = encodedReasonHint ? decodeURIComponent(encodedReasonHint) : "";
  const src = zettelCards.find((x) => x.id === sourceId);
  const tgt = zettelCards.find((x) => x.id === targetId);
  if (!src || !tgt || src.id === tgt.id) return;
  src.links = Array.isArray(src.links) ? src.links : [];
  if (!src.links.includes(tgt.id)) {
    src.links.push(tgt.id);
    if (reasonHint) {
      src.linkReasons = src.linkReasons || {};
      if (!src.linkReasons[tgt.id]) src.linkReasons[tgt.id] = reasonHint;
    }
    src.updatedAt = nowStamp();
    saveAll();
    if (typeof renderZettelBox === "function") renderZettelBox();
    if (typeof renderRevisitZettelCard === "function") renderRevisitZettelCard();
    if (typeof refreshGraphPreservingPositions === "function" && currentVaultMode === "graph") {
      refreshGraphPreservingPositions();
    }
    if (fromContext === "preview") {
      renderCurrentCardPreview();
    }
    showToast(`🔗 已一键补链：${src.code} ↗ ${tgt.code}`);
  }
}

function addUnlinkedToZettelDraft(encodedTargetId, encodedReasonHint = "") {
  const targetId = decodeURIComponent(encodedTargetId);
  const reasonHint = encodedReasonHint ? decodeURIComponent(encodedReasonHint) : "";
  if (!draftZettelLinks.includes(targetId)) {
    draftZettelLinks.push(targetId);
    if (reasonHint && !draftZettelLinkReasons[targetId]) {
      draftZettelLinkReasons[targetId] = reasonHint;
    }
    renderZettelSelectedLinks();
    renderZettelEditorBacklinksAndUnlinked();
    saveZettelDraft();
    showToast("🔗 已一键补链到当前草稿");
  }
}

function renderZettelEditorBacklinksAndUnlinked() {
  if (typeof renderCloudAiEditorBar === "function") renderCloudAiEditorBar();
  if (typeof renderEditorSemanticPanel === "function") renderEditorSemanticPanel();
  const unlinkedBox = document.getElementById("zettelEditorUnlinkedBox");
  const backlinksBox = document.getElementById("zettelEditorBacklinksBox");
  const titleVal = document.getElementById("zettelTitleInput")?.value || "";
  const bodyVal = document.getElementById("zettelBodyInput")?.value || "";
  const parentVal = document.getElementById("zettelParentSelect")?.value || "";
  const codeVal = document.getElementById("zettelCodeInput")?.value || "";

  if (unlinkedBox) {
    // 在线且云端 AI 正常时隐藏本机潜在关联块，由上方云端 AI 统一推荐；断网/云端报错/未解锁时自动接管
    const suppressLocalEditor = typeof shouldSuppressLocalAiUi === "function" && shouldSuppressLocalAiUi("editor");
    const mentions = suppressLocalEditor ? [] : findUnlinkedMentions({
      id: editingZettelId || "",
      code: codeVal,
      parentCode: parentVal,
      title: titleVal,
      body: bodyVal,
      tags: draftZettelTags || [],
      aiDomains: parseHiddenAiTerms(document.getElementById("zettelAiDomainsInput")?.value || "", 8),
      aiKeywords: parseHiddenAiTerms(document.getElementById("zettelAiKeywordsInput")?.value || "", 12),
      links: draftZettelLinks || [],
      sourceNoteIds: draftZettelSourceNoteIds || []
    }, 4);
    if (mentions.length) {
      unlinkedBox.classList.remove("hidden");
      unlinkedBox.innerHTML = `
        <div class="zettel-unlinked-head">
          <span>🔍 发现 ${mentions.length} 处潜在未链接关联</span>
          <span style="font-weight:400; font-size:11px; color:#7c3aed;">点「＋ 补链」直连</span>
        </div>
        ${mentions.map((m) => `
          <div class="zettel-unlinked-item">
            <div class="zettel-unlinked-info" onclick="openCardPreview('zettel', '${escAttr(m.card.id)}', true)">
              <div class="zettel-unlinked-title">🧬 ${escapeHtml(m.card.code)} ${escapeHtml(m.card.title || "未命名观点")}</div>
              <div class="zettel-unlinked-snippet"><b>${escapeHtml(m.directionHint)}：</b>${m.snippetHtml}</div>
            </div>
            <button type="button" class="unlinked-quick-btn" onclick="addUnlinkedToZettelDraft('${escAttr(m.card.id)}', '${escAttr(m.directionHint)}')">＋ 补链</button>
          </div>
        `).join("")}
      `;
    } else {
      unlinkedBox.classList.add("hidden");
      unlinkedBox.replaceChildren();
    }
  }

  if (backlinksBox) {
    const cur = editingZettelId ? zettelCards.find((x) => x.id === editingZettelId) : null;
    const bls = cur ? zettelCards.filter((x) => x.id !== cur.id && (x.links || []).includes(cur.id)) : [];
    if (bls.length) {
      backlinksBox.classList.remove("hidden");
      backlinksBox.innerHTML = `
        <details>
          <summary><span>↩ 谁引用了本卡（反向链接上下文 · ${bls.length}）</span><span style="font-size:11px; font-weight:500;">展开查看 ▾</span></summary>
          <div style="display:flex; flex-direction:column; gap:6px; margin-top:8px;">
            ${bls.map((bl) => {
              const reason = bl.linkReasons && bl.linkReasons[cur.id] ? bl.linkReasons[cur.id] : "";
              const ctx = getBacklinkContextHtml(bl, cur);
              return `
                <div class="zettel-backlink-ctx-card" onclick="openCardPreview('zettel', '${escAttr(bl.id)}', true)">
                  <div class="zettel-backlink-ctx-top">
                    <span>↩ ${escapeHtml(bl.code)} ${escapeHtml(bl.title || "未命名观点")}</span>
                    <span style="font-size:11px; font-weight:500; color:#0f766e;">查看 ↗</span>
                  </div>
                  ${reason ? `<div class="zettel-backlink-ctx-reason">💬 引用理由：${escapeHtml(reason)}</div>` : ""}
                  <div class="zettel-backlink-ctx-excerpt">${ctx}</div>
                </div>
              `;
            }).join("")}
          </div>
        </details>
      `;
    } else {
      backlinksBox.classList.add("hidden");
      backlinksBox.replaceChildren();
    }
  }
}

const expandedUnlinkedZettelIds = new Set();
function toggleVaultUnlinkedBox(encodedId) {
  const id = decodeURIComponent(encodedId);
  if (expandedUnlinkedZettelIds.has(id)) expandedUnlinkedZettelIds.delete(id);
  else expandedUnlinkedZettelIds.add(id);
  if (typeof renderZettelBox === "function") renderZettelBox();
}

// ==================== 方案 A · 改法 2：物理上下双端方向纸卡叠栈 ====================
let cardPreviewTop = [];
let cardPreviewCurrent = null;
let cardPreviewBottom = [];
let cardPreviewHistory = [];
let cardPreviewLastFromKey = "";
let cardPreviewTopExpanded = false;
let cardPreviewBottomExpanded = false;
const cardPreviewBacklinksOpenKeys = new Set();
const cardPreviewUnlinkedOpenKeys = new Set();

function _syncCardPreviewStack() {
  cardPreviewStack = [
    ...cardPreviewTop,
    ...(cardPreviewCurrent ? [cardPreviewCurrent] : []),
    ...cardPreviewBottom
  ];
}

function _isUpstreamDir(viaDir) {
  return viaDir === "N" || viaDir === "back" || viaDir === "parent";
}

function _getPreviewAnimForDir(viaDir) {
  if (isPreviewAndyActive()) return "deck-anim-right";
  if (viaDir === "W") return "deck-anim-slide-left";
  if (viaDir === "E") return "deck-anim-slide-right";
  return _isUpstreamDir(viaDir) ? "deck-anim-pull" : "deck-anim-push";
}

function _clonePreviewSnap() {
  return {
    top: cardPreviewTop.map((x) => ({ ...x })),
    current: cardPreviewCurrent ? { ...cardPreviewCurrent } : null,
    bottom: cardPreviewBottom.map((x) => ({ ...x })),
    lastFromKey: cardPreviewLastFromKey
  };
}

function _pushPreviewHistorySnap() {
  if (!cardPreviewCurrent) return;
  cardPreviewHistory.push(_clonePreviewSnap());
  if (cardPreviewHistory.length > 40) cardPreviewHistory.shift();
}

function getPreviewCardMeta(item) {
  if (!item) return { code: "卡片", title: "", kindCls: "" };
  if (item.type === "zettel") {
    const z = zettelCards.find((x) => x.id === item.id);
    return z
      ? { code: z.code || "永久卡", title: z.title || (z.body || "").slice(0, 18) || "未命名观点", kindCls: "" }
      : { code: "永久卡", title: "已删除", kindCls: "" };
  }
  if (item.type === "moc") {
    const m = mocCards.find((x) => x.id === item.id);
    return m
      ? { code: "🗺️ 主题", title: m.title || "主题索引", kindCls: "moc" }
      : { code: "🗺️ 主题", title: "已删除", kindCls: "moc" };
  }
  const n = notes.find((x) => x.id === item.id);
  return n
    ? { code: "📖 书摘", title: `《${n.book}》${(n.quote || "").slice(0, 14)}`, kindCls: "lit" }
    : { code: "📖 书摘", title: "已删除", kindCls: "lit" };
}

function isPreviewAndyActive() {
  const isWide = window.innerWidth >= 820;
  if (!isWide) return false;
  if (cardPreviewLayoutPref === "vertical") return false;
  if (cardPreviewLayoutPref === "andy") return true;
  return cardPreviewStack.length >= 2;
}

function togglePreviewDeckLayout() {
  if (isPreviewAndyActive()) {
    cardPreviewLayoutPref = "vertical";
  } else {
    cardPreviewLayoutPref = "andy";
  }
  cardPreviewAnimClass = "";
  renderCurrentCardPreview();
}

function togglePreviewTopSpinesExpand() {
  cardPreviewTopExpanded = !cardPreviewTopExpanded;
  cardPreviewAnimClass = "";
  renderCurrentCardPreview(true);
}

function togglePreviewBottomSpinesExpand() {
  cardPreviewBottomExpanded = !cardPreviewBottomExpanded;
  cardPreviewAnimClass = "";
  renderCurrentCardPreview(true);
}

function togglePreviewBacklinksDrawer(encodedKey) {
  const key = decodeURIComponent(encodedKey);
  if (cardPreviewBacklinksOpenKeys.has(key)) cardPreviewBacklinksOpenKeys.delete(key);
  else cardPreviewBacklinksOpenKeys.add(key);
  cardPreviewAnimClass = "";
  renderCurrentCardPreview(true);
}

function togglePreviewUnlinkedDrawer(encodedKey) {
  const key = decodeURIComponent(encodedKey);
  if (cardPreviewUnlinkedOpenKeys.has(key)) cardPreviewUnlinkedOpenKeys.delete(key);
  else cardPreviewUnlinkedOpenKeys.add(key);
  cardPreviewAnimClass = "";
  renderCurrentCardPreview(true);
}

function openCardPreview(type, encodedId, resetStack = false, fromGraph = false, navMeta = null) {
  const safeDec = (v) => {
    if (!v) return "";
    try { return decodeURIComponent(String(v)); } catch (_) { return String(v); }
  };
  const id = safeDec(encodedId);
  const modal = document.getElementById("graphPreviewModal");
  if (!modal) return;
  const wasHidden = modal.classList.contains("hidden");
  const cleanMeta = navMeta ? {
    originType: navMeta.originType || "",
    originId: safeDec(navMeta.originId),
    viaDir: navMeta.viaDir || "out",
    viaLabel: safeDec(navMeta.viaLabel),
    fromCode: safeDec(navMeta.fromCode)
  } : null;

  if (resetStack || wasHidden || !cardPreviewCurrent) {
    cardPreviewTopExpanded = false;
    cardPreviewBottomExpanded = false;
    cardPreviewBacklinksOpenKeys.clear();
    cardPreviewUnlinkedOpenKeys.clear();
    cardPreviewHistory = [];
    cardPreviewFromGraph = !!fromGraph;

    if (cleanMeta && cleanMeta.originType && cleanMeta.originId && (cleanMeta.originId !== id || cleanMeta.originType !== type)) {
      const originItem = { type: cleanMeta.originType, id: cleanMeta.originId, viaDir: "root", viaLabel: "起点卡片", fromCode: "" };
      const originMeta = getPreviewCardMeta(originItem);
      const targetItem = {
        type,
        id,
        viaDir: cleanMeta.viaDir || "out",
        viaLabel: cleanMeta.viaLabel || "",
        fromCode: cleanMeta.fromCode || originMeta.code
      };
      // 记录起点快照，点「← 翻回」可一步回到起点卡
      cardPreviewHistory = [{ top: [], current: { ...originItem }, bottom: [], lastFromKey: "" }];
      cardPreviewLastFromKey = `${originItem.type}:${originItem.id}`;

      if (_isUpstreamDir(targetItem.viaDir)) {
        // 往北溯源：起点卡落到底部书脊，上游地基卡居中
        cardPreviewTop = [];
        cardPreviewCurrent = targetItem;
        cardPreviewBottom = [{ ...originItem, edgeDir: targetItem.viaDir }];
        cardPreviewAnimClass = _getPreviewAnimForDir(targetItem.viaDir);
      } else {
        // 往南延伸或东西横向翻入：起点卡收到顶部书脊，区分左右横向动画
        cardPreviewTop = [{ ...originItem, edgeDir: targetItem.viaDir }];
        cardPreviewCurrent = targetItem;
        cardPreviewBottom = [];
        cardPreviewAnimClass = _getPreviewAnimForDir(targetItem.viaDir);
      }
    } else {
      cardPreviewTop = [];
      cardPreviewCurrent = { type, id, viaDir: "root", viaLabel: "起点卡片", fromCode: "" };
      cardPreviewBottom = [];
      cardPreviewLastFromKey = "";
      cardPreviewAnimClass = "deck-anim-push";
    }
  } else {
    // 站内叠栈继续翻卡
    if (cardPreviewCurrent.id === id && cardPreviewCurrent.type === type) {
      return;
    }
    const inTopIdx = cardPreviewTop.findIndex((x) => x.id === id && x.type === type);
    const inBottomIdx = cardPreviewBottom.findIndex((x) => x.id === id && x.type === type);

    if (inTopIdx >= 0) {
      previewJumpTop(inTopIdx);
      return;
    }
    if (inBottomIdx >= 0) {
      previewJumpBottom(inBottomIdx);
      return;
    }

    _pushPreviewHistorySnap();
    const prev = cardPreviewCurrent;
    const prevMeta = getPreviewCardMeta(prev);
    const viaDir = (cleanMeta && cleanMeta.viaDir) || "out";
    const targetItem = {
      type,
      id,
      viaDir,
      viaLabel: (cleanMeta && cleanMeta.viaLabel) || "",
      fromCode: (cleanMeta && cleanMeta.fromCode) || prevMeta.code
    };
    cardPreviewLastFromKey = `${prev.type}:${prev.id}`;

    if (_isUpstreamDir(viaDir)) {
      // ⬆️ 北向溯源：旧卡落到底部书脊
      cardPreviewBottom.unshift({ ...prev, edgeDir: viaDir });
      cardPreviewCurrent = targetItem;
      cardPreviewAnimClass = _getPreviewAnimForDir(viaDir);
    } else {
      // ⬇️ 南向延伸 / ⬅️ 西向类比 / ➡️ 东向碰撞：旧卡收顶部书脊，东西向各自带左右滑入动画
      cardPreviewTop.push({ ...prev, edgeDir: viaDir });
      cardPreviewCurrent = targetItem;
      cardPreviewAnimClass = _getPreviewAnimForDir(viaDir);
    }
  }

  _syncCardPreviewStack();
  renderCurrentCardPreview();
  if (wasHidden) {
    modal.classList.remove("hidden");
    bindPreviewDeckSwipeOnce();
    pushNavState({ tab: currentTabName, view: "modal-graph-preview" });
  }
}

function previewFlipFromPane(paneIdx, rType, encodedId, viaDir, encodedViaLabel) {
  const safeDec = (v) => {
    if (!v) return "";
    try { return decodeURIComponent(String(v)); } catch (_) { return String(v); }
  };
  const id = safeDec(encodedId);
  const viaLabel = safeDec(encodedViaLabel);
  const curIdx = cardPreviewTop.length;

  // 若在桌面端 Andy 模式下点击了非当前聚焦卡里的链接，先将那张卡切为当前卡
  if (paneIdx !== curIdx && paneIdx >= 0 && paneIdx < cardPreviewStack.length) {
    if (paneIdx < curIdx) {
      previewJumpTop(paneIdx, true);
    } else {
      previewJumpBottom(paneIdx - curIdx - 1, true);
    }
  }
  openCardPreview(rType, encodeURIComponent(id), false, cardPreviewFromGraph, { viaDir, viaLabel });
}

function previewJumpTop(idx, silent = false) {
  if (idx < 0 || idx >= cardPreviewTop.length) return;
  _pushPreviewHistorySnap();
  const prevCur = cardPreviewCurrent;
  const target = cardPreviewTop[idx];
  const poppedBetween = cardPreviewTop.slice(idx + 1);
  // 向上抽回顶部书脊：把跨过的卡按顺序落到下方，保留方向感且随时可再翻下去
  cardPreviewTop = cardPreviewTop.slice(0, idx);
  cardPreviewCurrent = { ...target };
  const newlyBelow = [...poppedBetween, ...(prevCur ? [prevCur] : [])].map((x) => ({ ...x, edgeDir: "back" }));
  // 去重保留顺序
  const seen = new Set([`${target.type}:${target.id}`]);
  cardPreviewBottom = [...newlyBelow, ...cardPreviewBottom].filter((x) => {
    const k = `${x.type}:${x.id}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  cardPreviewLastFromKey = prevCur ? `${prevCur.type}:${prevCur.id}` : "";
  cardPreviewAnimClass = "deck-anim-pull";
  _syncCardPreviewStack();
  if (!silent) renderCurrentCardPreview();
}

function previewJumpBottom(idx, silent = false) {
  if (idx < 0 || idx >= cardPreviewBottom.length) return;
  _pushPreviewHistorySnap();
  const prevCur = cardPreviewCurrent;
  const target = cardPreviewBottom[idx];
  const poppedBetween = cardPreviewBottom.slice(0, idx);
  cardPreviewBottom = cardPreviewBottom.slice(idx + 1);
  cardPreviewCurrent = { ...target };
  const newlyAbove = [...(prevCur ? [prevCur] : []), ...poppedBetween].map((x) => ({ ...x, edgeDir: "out" }));
  const seen = new Set([`${target.type}:${target.id}`]);
  cardPreviewTop = [...cardPreviewTop, ...newlyAbove].filter((x) => {
    const k = `${x.type}:${x.id}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  cardPreviewLastFromKey = prevCur ? `${prevCur.type}:${prevCur.id}` : "";
  cardPreviewAnimClass = "deck-anim-push";
  _syncCardPreviewStack();
  if (!silent) renderCurrentCardPreview();
}

function previewGoBack() {
  if (cardPreviewHistory.length > 0) {
    const snap = cardPreviewHistory.pop();
    cardPreviewTop = snap.top;
    cardPreviewCurrent = snap.current;
    cardPreviewBottom = snap.bottom;
    cardPreviewLastFromKey = snap.lastFromKey || "";
    cardPreviewAnimClass = "deck-anim-pull";
    _syncCardPreviewStack();
    renderCurrentCardPreview();
  } else {
    closeGraphPreviewModal();
  }
}

function previewGoHome() {
  if (cardPreviewHistory.length > 0) {
    const first = cardPreviewHistory[0];
    cardPreviewTop = first.top;
    cardPreviewCurrent = first.current;
    cardPreviewBottom = first.bottom;
    cardPreviewHistory = [];
    cardPreviewLastFromKey = "";
    cardPreviewTopExpanded = false;
    cardPreviewBottomExpanded = false;
    cardPreviewAnimClass = "deck-anim-pull";
    _syncCardPreviewStack();
    renderCurrentCardPreview();
  }
}

function previewJumpToIndex(idx) {
  const curIdx = cardPreviewTop.length;
  if (idx < curIdx) previewJumpTop(idx);
  else if (idx > curIdx) previewJumpBottom(idx - curIdx - 1);
}

function previewCloseFromPane(idx) {
  const curIdx = cardPreviewTop.length;
  if (cardPreviewStack.length <= 1) {
    closeGraphPreviewModal();
    return;
  }
  _pushPreviewHistorySnap();
  if (idx < curIdx) {
    cardPreviewTop.splice(idx, 1);
  } else if (idx > curIdx) {
    cardPreviewBottom.splice(idx - curIdx - 1, 1);
  } else {
    // 关闭当前聚焦卡：优先切到上方最近一张，否则切到下方最近一张
    if (cardPreviewTop.length) {
      cardPreviewCurrent = cardPreviewTop.pop();
    } else if (cardPreviewBottom.length) {
      cardPreviewCurrent = cardPreviewBottom.shift();
    } else {
      closeGraphPreviewModal();
      return;
    }
  }
  cardPreviewAnimClass = "deck-anim-pull";
  _syncCardPreviewStack();
  renderCurrentCardPreview();
}

function previewFocusAndyPane(idx) {
  const curIdx = cardPreviewTop.length;
  if (idx !== curIdx) {
    previewJumpToIndex(idx);
    return;
  }
  const track = document.getElementById("deckAndyTrack");
  if (!track) return;
  const panes = track.querySelectorAll(".deck-andy-pane");
  if (panes[idx]) {
    track.scrollTo({ left: Math.max(0, idx * 350), behavior: "smooth" });
  }
}

function bindPreviewDeckSwipeOnce() {
  if (cardPreviewSwipeBound) return;
  const stage = document.getElementById("cardDeckStage");
  if (!stage) return;
  cardPreviewSwipeBound = true;
  let sx = 0, sy = 0, tracking = false;
  stage.addEventListener("touchstart", (e) => {
    if (e.touches.length !== 1 || cardPreviewHistory.length === 0 || isPreviewAndyActive()) {
      tracking = false;
      return;
    }
    sx = e.touches[0].clientX;
    sy = e.touches[0].clientY;
    tracking = true;
  }, { passive: true });
  stage.addEventListener("touchend", (e) => {
    if (!tracking || !e.changedTouches.length) return;
    tracking = false;
    const dx = e.changedTouches[0].clientX - sx;
    const dy = e.changedTouches[0].clientY - sy;
    if (dx > 72 && Math.abs(dy) < 52) {
      previewGoBack();
    }
  }, { passive: true });
}

function _buildViaPillHtml(item) {
  if (!item || item.viaDir === "root") {
    return `<span class="deck-via-pill">起点卡片</span>`;
  }
  const dirMap = {
    N: { cls: "back", icon: "⬆️", text: "向上溯源" },
    S: { cls: "out", icon: "⬇️", text: "向下延伸" },
    W: { cls: "out", icon: "⬅️", text: "向左类比" },
    E: { cls: "lit", icon: "➡️", text: "向右碰撞" },
    back: { cls: "back", icon: "↩", text: "向上翻阅" },
    parent: { cls: "back", icon: "⬆️", text: "向上溯源" },
    out: { cls: "out", icon: "🔗", text: "关联翻入" },
    child: { cls: "out", icon: "⬇️", text: "向下延伸" },
    lit: { cls: "lit", icon: "📖", text: "书摘溯源" },
    moc: { cls: "out", icon: "🗺️", text: "主题脉络" }
  };
  const cfg = dirMap[item.viaDir] || dirMap.out;
  const cleanLabel = String(item.viaLabel || "").replace(/^(?:⬆️|⬇️|⬅️|➡️)\s*(?:溯源|延伸|类比|碰撞)\s*[·:：]?\s*/, "").trim();
  const extra = cleanLabel ? ` · ${cleanLabel}` : "";
  const fromTxt = item.fromCode ? `从 ${item.fromCode} ` : "";
  return `<span class="deck-via-pill ${cfg.cls}">${cfg.icon} ${escapeHtml(fromTxt)}${cfg.text}${escapeHtml(extra)}</span>`;
}

function _buildCardDeckBodyHtml(item, paneIdx) {
  let badgeHtml = "";
  let fullTitle = "";
  let fullBody = "";
  let tags = [];
  let zCode = "";
  let createdAtVal = "";
  let updatedAtVal = "";
  let thAtVal = "";

  let northItems = [];
  let southItems = [];
  let westItems = [];
  let eastItems = [];
  let otherRelItems = [];
  const litItems = [];
  let unlinkedItems = [];

  const inStackSet = new Set(cardPreviewStack.map((x) => `${x.type}:${x.id}`));
  const cardKey = `${item.type}:${item.id}`;

  if (item.type === "moc") {
    const m = mocCards.find((x) => x.id === item.id);
    if (!m) return null;
    badgeHtml = `<span class="moc-count-badge">🗺️ 主题索引 · ${(m.cardIds || []).length} 张</span>`;
    fullTitle = m.title || "未命名主题索引";
    createdAtVal = m.createdAt || "";
    updatedAtVal = m.updatedAt || "";
    fullBody = m.desc || "（点击下方收录卡片可按纸卡叠栈原地连续翻阅）";
    const seenMocItems = new Set();
    (m.cardIds || []).forEach((cid, i) => {
      if (seenMocItems.has(cid)) return;
      const z = zettelCards.find((x) => x.id === cid);
      if (z) {
        seenMocItems.add(z.id);
        southItems.push({
          rType: "zettel",
          rId: z.id,
          badge: `${z.cardKind === "concept" ? "📘" : "💡"} ${z.code}`,
          name: z.title || "未命名观点",
          reason: `主题脉络第 ${i + 1} 步`,
          excerpt: (z.body || "").replace(/\s+/g, " ").slice(0, 68),
          viaDir: "S",
          viaLabel: `第 ${i + 1} 步`
        });
      } else {
        const nt = notes.find((x) => x.id === cid);
        if (nt) {
          seenMocItems.add(nt.id);
          litItems.push({
            rType: "note",
            rId: nt.id,
            badge: "📖 书摘",
            name: `《${nt.book}》`,
            reason: "主题收录书摘",
            excerpt: (nt.quote || "").slice(0, 72),
            viaDir: "lit",
            viaLabel: "主题书摘"
          });
        }
      }
    });
  } else if (item.type === "note") {
    const note = notes.find((x) => x.id === item.id);
    if (!note) return null;
    const ne = noteEdits[note.id] || { tags: [], extra: "" };
    badgeHtml = `<span class="zettel-link-pill lit" style="cursor:default;">📖 书摘原文</span>`;
    fullTitle = formatNoteSource(note);
    createdAtVal = note.createdAt || "";
    thAtVal = note.thoughtCreatedAt || "";
    updatedAtVal = note.updatedAt || "";
    fullBody = `“${note.quote}”${note.thought ? `\n\n💭 当时想法：${note.thought}` : ""}${ne.extra ? `\n\n📝 整理备注：${ne.extra}` : ""}`;
    tags = ne.tags || [];
    zettelCards.forEach((z) => {
      if ((z.sourceNoteIds || []).includes(note.id) || (z.links || []).includes(note.id)) {
        const lr = (z.linkReasons && z.linkReasons[note.id]) ? z.linkReasons[note.id] : "";
        southItems.push({
          rType: "zettel",
          rId: z.id,
          badge: `${z.cardKind === "concept" ? "📘" : "💡"} ${z.code}`,
          name: z.title || "未命名观点",
          reason: lr || "以此书摘为素材孵化",
          reasonHtml: lr ? renderLinkReasonBadgeHtml(lr, false) : "",
          excerptHtml: getBacklinkContextHtml(z, null),
          viaDir: "S",
          viaLabel: "衍生永久卡"
        });
      }
    });
  } else {
    const z = zettelCards.find((x) => x.id === item.id);
    if (!z) return null;
    zCode = z.code;
    createdAtVal = z.createdAt || "";
    updatedAtVal = z.updatedAt || "";

    badgeHtml = `<span class="zettel-code-badge" style="margin-right:0;">${escapeHtml(z.code)}</span>` +
      (z.isSeed
        ? `<span class="seed-badge">🌱 雏形待完善</span>`
        : (z.cardKind === "concept"
          ? `<span class="zettel-concept-badge">📘 概念卡 · 公共地基</span>`
          : `<span class="zettel-role-pill parent">💡 观点卡</span>`));
    fullTitle = z.title || "未命名观点";
    fullBody = (z.body || "（暂无正文）") + (z.sourceBook ? `\n\n📖 来源书目：《${z.sourceBook}》` : "");
    tags = z.tags || [];

    const lrMap = z.linkReasons || {};
    const compass = getZettelCompassNeighbors(z);
    const mapRel = (it, viaDir) => ({
      rType: "zettel",
      rId: it.card.id,
      badge: `${it.card.cardKind === "concept" ? "📘 " : (it.card.isSeed ? "🌱 " : "")}${it.card.code}`,
      name: it.card.title || "未命名观点",
      reason: it.text || "",
      reasonHtml: it.reasonHtml || "",
      excerpt: (it.card.body || "").replace(/\s+/g, " ").slice(0, 72),
      viaDir,
      viaLabel: (LINK_COMPASS_DIRS[viaDir]?.full || "关联") + (it.text ? `·${it.text.slice(0, 8)}` : "")
    });

    northItems = compass.N.map((it) => mapRel(it, "N"));
    mocCards.filter((m) => (m.cardIds || []).includes(z.id)).forEach((m) => {
      northItems.push({
        rType: "moc",
        rId: m.id,
        badge: "🗺️ 主题",
        name: m.title || "主题索引",
        reason: `收录了本卡（共 ${(m.cardIds || []).length} 张）`,
        excerptHtml: escapeHtml((m.desc || "点击浏览整组主题卡片脉络").slice(0, 68)),
        viaDir: "N",
        viaLabel: "所属主题"
      });
    });
    southItems = compass.S.map((it) => mapRel(it, "S"));
    westItems = compass.W.map((it) => mapRel(it, "W"));
    eastItems = compass.E.map((it) => mapRel(it, "E"));
    otherRelItems = compass.OTHER.map((it) => mapRel(it, "S"));

    // 原书书摘来源
    const seenLit = new Set();
    [...(z.sourceNoteIds || []), ...(z.links || [])].forEach((nid) => {
      if (seenLit.has(nid)) return;
      const sn = notes.find((x) => x.id === nid);
      if (!sn) return;
      seenLit.add(nid);
      const sLr = lrMap[nid] || "";
      litItems.push({
        rType: "note",
        rId: sn.id,
        badge: "📖 书摘",
        name: `《${sn.book}》`,
        reason: sLr || "关联原书划线",
        reasonHtml: sLr ? renderLinkReasonBadgeHtml(sLr, false) : "",
        excerpt: (sn.quote || "").slice(0, 76),
        viaDir: "lit",
        viaLabel: "原书书摘"
      });
    });

    unlinkedItems = findUnlinkedMentions(z, 4);
  }

  const renderRelCard = (r, cls) => {
    const already = inStackSet.has(`${r.rType}:${r.rId}`);
    const cue = already
      ? "已在卡堆 ↺"
      : (r.viaDir === "N" ? "向上溯源 ↑" : (r.viaDir === "W" ? "向左类比 ←" : (r.viaDir === "E" ? "向右碰撞 →" : "向下延伸 ↓")));
    const excerptPart = r.excerptHtml
      ? `<div class="deck-rel-excerpt">${r.excerptHtml}</div>`
      : (r.excerpt ? `<div class="deck-rel-excerpt">${escapeHtml(r.excerpt)}</div>` : "");
    const reasonBlock = r.reasonHtml
      ? `<div class="deck-rel-reason">${r.reasonHtml}</div>`
      : (r.reason ? `<div class="deck-rel-reason">💬 ${escapeHtml(r.reason)}</div>` : "");
    return `
      <button type="button" class="deck-rel-card ${cls}" onclick="previewFlipFromPane(${paneIdx}, '${r.rType}', '${escAttr(r.rId)}', '${r.viaDir}', '${escAttr(r.viaLabel || "")}')">
        <div class="deck-rel-top">
          <div class="deck-rel-id-title">
            <span class="deck-rel-badge">${escapeHtml(r.badge)}</span>
            <span class="deck-rel-name">${escapeHtml(r.name)}</span>
          </div>
          <span class="deck-rel-cue">${cue}</span>
        </div>
        ${reasonBlock}
        ${excerptPart}
      </button>
    `;
  };

  // ===== 区域 1（顶部北向溯源区）：默认折叠为紧凑靛蓝条，不遮挡正文，点击向上翻入 ↑ =====
  let upstreamTopHtml = "";
  if (northItems.length) {
    const isBlOpen = cardPreviewBacklinksOpenKeys.has(cardKey);
    const previewNames = northItems.slice(0, 2).map((b) => `${b.badge} ${b.name.slice(0, 6)}`).join(" / ") + (northItems.length > 2 ? "…" : "");
    upstreamTopHtml += `
      <div class="deck-upstream-drawer ${isBlOpen ? "is-open" : ""}">
        <button type="button" class="deck-upstream-toggle" onclick="togglePreviewBacklinksDrawer('${escAttr(cardKey)}')">
          <span class="deck-upstream-toggle-left">
            <span class="deck-upstream-dot">⬆️</span>
            <span><b>溯源与归属（${northItems.length}）</b>：${escapeHtml(previewNames)}</span>
          </span>
          <span class="deck-upstream-toggle-right">${isBlOpen ? "收起 ▴" : "展开 ▾"}</span>
        </button>
        ${isBlOpen ? `<div class="deck-rel-list" style="margin-top:7px;">${northItems.map((r) => renderRelCard(r, "dir-n")).join("")}</div>` : ""}
      </div>
    `;
  }

  // ===== 区域 3（底部南/西/东三向对话区 + 书摘 + 潜在关联，有卡才显示） =====
  let downstreamHtml = "";
  if (southItems.length) {
    downstreamHtml += `
      <div>
        <div class="deck-section-head">
          <span class="deck-section-title" style="color:#065f46;">${item.type === "moc" ? `🗺️ 主题收录卡片（${southItems.length}）` : (item.type === "note" ? `🧬 由此孵化的永久卡（${southItems.length}）` : `⬇️ 延伸与应用（${southItems.length}）`)}</span>
          <span class="deck-section-sub">点击向下翻入 ↓</span>
        </div>
        <div class="deck-rel-list">${southItems.map((r) => renderRelCard(r, "dir-s")).join("")}</div>
      </div>
    `;
  }
  if (westItems.length) {
    downstreamHtml += `
      <div>
        <div class="deck-section-head">
          <span class="deck-section-title" style="color:#5b21b6;">⬅️ 类比与辨析（${westItems.length}）</span>
          <span class="deck-section-sub">点击向左滑入 ←</span>
        </div>
        <div class="deck-rel-list">${westItems.map((r) => renderRelCard(r, "dir-w")).join("")}</div>
      </div>
    `;
  }
  if (eastItems.length) {
    downstreamHtml += `
      <div>
        <div class="deck-section-head">
          <span class="deck-section-title" style="color:#b45309;">➡️ 碰撞与边界（${eastItems.length}）</span>
          <span class="deck-section-sub">点击向右滑入 →</span>
        </div>
        <div class="deck-rel-list">${eastItems.map((r) => renderRelCard(r, "dir-e")).join("")}</div>
      </div>
    `;
  }
  if (otherRelItems.length) {
    downstreamHtml += `
      <div>
        <div class="deck-section-head">
          <span class="deck-section-title out">🔗 其他关联（${otherRelItems.length}）</span>
          <span class="deck-section-sub">可点编辑补标东西南北</span>
        </div>
        <div class="deck-rel-list">${otherRelItems.map((r) => renderRelCard(r, "outlink")).join("")}</div>
      </div>
    `;
  }
  if (litItems.length) {
    downstreamHtml += `
      <div>
        <div class="deck-section-head">
          <span class="deck-section-title lit">📖 关联原书书摘（${litItems.length}）</span>
        </div>
        <div class="deck-rel-list">${litItems.map((r) => renderRelCard(r, "lit")).join("")}</div>
      </div>
    `;
  }
  const suppressLocalDeck = item.type === "zettel" && typeof shouldSuppressLocalAiUi === "function" && shouldSuppressLocalAiUi("deck", item.id);
  if (!suppressLocalDeck && unlinkedItems.length && item.type === "zettel") {
    const isUnlinkedOpen = cardPreviewUnlinkedOpenKeys.has(cardKey);
    const shownUnlinked = isUnlinkedOpen ? unlinkedItems : unlinkedItems.slice(0, 1);
    const toggleBtnHtml = unlinkedItems.length > 1
      ? `<button type="button" class="deck-unlinked-toggle-btn" onclick="togglePreviewUnlinkedDrawer('${escAttr(cardKey)}')">${isUnlinkedOpen ? "收起 ▴" : `展开全部 ${unlinkedItems.length} 条 ▾`}</button>`
      : `<span class="deck-section-sub">点卡翻阅或一键补链</span>`;
    downstreamHtml += `
      <div>
        <div class="deck-section-head">
          <span class="deck-section-title unlinked">🔍 发现潜在未链接关联（${unlinkedItems.length}）</span>
          ${toggleBtnHtml}
        </div>
        <div class="deck-rel-list">
          ${shownUnlinked.map((u) => `
            <div class="deck-rel-card unlinked">
              <div class="deck-rel-top" style="align-items:flex-start;">
                <div class="deck-rel-id-title" style="cursor:pointer;" onclick="previewFlipFromPane(${paneIdx}, 'zettel', '${escAttr(u.card.id)}', 'out', '${escAttr(u.directionHint)}')">
                  <span class="deck-rel-badge">🧬 ${escapeHtml(u.card.code)}</span>
                  <span class="deck-rel-name">${escapeHtml(u.card.title || "未命名观点")}</span>
                </div>
                <button type="button" class="unlinked-quick-btn" onclick="event.stopPropagation(); quickAddUnlinkedMention('${escAttr(item.id)}', '${escAttr(u.card.id)}', '${escAttr(u.directionHint)}', 'preview')">＋ 补链</button>
              </div>
              <div class="deck-rel-reason" style="cursor:pointer;" onclick="previewFlipFromPane(${paneIdx}, 'zettel', '${escAttr(u.card.id)}', 'out', '${escAttr(u.directionHint)}')">✨ <b>${escapeHtml(u.directionHint)}：</b>${u.snippetHtml}</div>
            </div>
          `).join("")}
        </div>
      </div>
    `;
  }

  if (item.type === "zettel" && typeof getCloudAiDeckSectionHtml === "function") {
    const curZettelObj = zettelCards.find((x) => x.id === item.id);
    if (curZettelObj) downstreamHtml += getCloudAiDeckSectionHtml(curZettelObj, paneIdx);
  }

  let metaHtml = "";
  if (item.type === "note") {
    if (createdAtVal || thAtVal || updatedAtVal) {
      metaHtml = `<div class="card-time-meta" style="margin-top:10px;">${createdAtVal ? `<span>🕒 划线 ${escapeHtml(createdAtVal)}</span>` : ""}${thAtVal && thAtVal !== createdAtVal ? `<span>💭 想法 ${escapeHtml(thAtVal)}</span>` : ""}${updatedAtVal && updatedAtVal !== createdAtVal && updatedAtVal !== thAtVal ? `<span>编辑 ${escapeHtml(updatedAtVal)}</span>` : ""}</div>`;
    }
  } else if (createdAtVal || updatedAtVal) {
    metaHtml = `<div class="card-time-meta" style="margin-top:10px;">${createdAtVal ? `<span>创建 ${escapeHtml(createdAtVal)}</span>` : ""}${updatedAtVal ? `<span>编辑 ${escapeHtml(updatedAtVal)}</span>` : ""}</div>`;
  }

  const tagsHtml = tags.length
    ? `<div class="row" style="margin-top: 10px; gap: 5px;">${tags.map((t) => `<span class="tag-pill">${getNoteTagIcon(t)}${escapeHtml(t)}</span>`).join("")}</div>`
    : "";

  const editAction = item.type === "zettel"
    ? `closeGraphPreviewModal(); openZettelModal('${escAttr(item.id)}')`
    : (item.type === "moc"
      ? `closeGraphPreviewModal(); openMocModal('${escAttr(item.id)}')`
      : `closeGraphPreviewModal(); openNoteEditModal('${escAttr(item.id)}')`);

  const isLocalThis = cardPreviewFromGraph && graphLocalCenterId === item.id;
  const actionsHtml = `
    <div class="deck-card-actions">
      <button type="button" style="flex:1; padding:8px 10px; font-size:13px;" onclick="${editAction}">✏️ 编辑</button>
      ${zCode ? `<button type="button" class="secondary" style="padding:8px 10px; font-size:12px;" onclick="closeGraphPreviewModal(); openZettelModal('', '${escAttr(zCode)}')" title="新建一张关联本卡的永久卡">＋ 关联卡</button>` : ""}
      ${cardPreviewFromGraph ? `<button type="button" class="ghost" style="padding:8px 10px; font-size:12px;" onclick="closeGraphPreviewModal(); toggleGraphLocalForNode('${escAttr(item.id)}')">${isLocalThis ? "🌐 返回全图" : "🎯 聚焦关联"}</button>` : ""}
      ${item.type === "zettel" ? `<button type="button" class="ghost" style="padding:8px 10px; font-size:12px;" onclick="closeGraphPreviewModal(); jumpToZettelCard('${escAttr(item.id)}')" title="定位到永久卡片盒列表">↗ 跳到列表</button>` : ""}
    </div>
  `;

  return `
    ${upstreamTopHtml ? `<div class="deck-upstream-zone">${upstreamTopHtml}</div>` : ""}
    <div class="deck-card-head">
      <div class="row" style="gap: 6px; align-items: center;">${badgeHtml}</div>
      <div class="row" style="gap: 6px; align-items: center; flex-shrink: 0;">
        ${_buildViaPillHtml(item)}
        ${typeof renderTtsTargetButtonHtml === "function" ? renderTtsTargetButtonHtml(item.type, item.id) : ""}
      </div>
    </div>
    <div class="deck-card-title">${escapeHtml(fullTitle)}</div>
    <div class="deck-card-body">${escapeHtml(fullBody)}</div>
    ${tagsHtml}
    ${metaHtml}
    ${downstreamHtml ? `<div class="deck-sections-wrap">${downstreamHtml}</div>` : ""}
    ${actionsHtml}
  `;
}

function renderCurrentCardPreview(preserveScroll = false) {
  _syncCardPreviewStack();
  const cur = cardPreviewCurrent;
  if (!cur) return;

  const shell = document.getElementById("cardDeckShell");
  const stage = document.getElementById("cardDeckStage");
  const backBtn = document.getElementById("previewBackBtn");
  const homeBtn = document.getElementById("previewHomeBtn");
  const depthChip = document.getElementById("previewDepthChip");
  const layoutBtn = document.getElementById("previewLayoutToggleBtn");
  const closeBtn = document.getElementById("previewCloseBtn");
  if (!stage) return;

  const prevScrollTop = preserveScroll ? (stage.querySelector(".deck-front-card")?.scrollTop || 0) : 0;

  const totalCount = cardPreviewStack.length;
  const hasHistory = cardPreviewHistory.length > 0;
  const isWide = window.innerWidth >= 820;
  const useAndy = isPreviewAndyActive();

  if (shell) shell.classList.toggle("is-andy", useAndy);
  if (backBtn) {
    backBtn.classList.toggle("hidden", !hasHistory);
    if (hasHistory) {
      const prevSnap = cardPreviewHistory[cardPreviewHistory.length - 1];
      const prevMeta = getPreviewCardMeta(prevSnap.current);
      backBtn.textContent = `← 翻回 (${prevMeta.code})`;
    }
  }
  if (homeBtn) homeBtn.classList.toggle("hidden", cardPreviewHistory.length <= 1);
  if (depthChip) {
    if (totalCount <= 1) {
      depthChip.textContent = "起点卡片";
    } else {
      const parts = [];
      if (cardPreviewTop.length) parts.push(`上${cardPreviewTop.length}`);
      if (cardPreviewBottom.length) parts.push(`下${cardPreviewBottom.length}`);
      depthChip.textContent = `共 ${totalCount} 张${parts.length ? ` (${parts.join("·")})` : ""}`;
    }
  }
  if (layoutBtn) {
    layoutBtn.classList.toggle("hidden", !isWide || totalCount <= 1);
    layoutBtn.textContent = useAndy ? "📱 纵向叠卡" : "💻 横向滑窗";
  }
  if (closeBtn) closeBtn.textContent = cardPreviewFromGraph ? "返回图谱" : "✕ 关闭";

  const curIdx = cardPreviewTop.length;

  if (useAndy) {
    // 电脑端 Andy 横向滑窗：左=上游(top)，中=当前聚焦卡，右=下游(bottom)
    const panesHtml = cardPreviewStack.map((item, idx) => {
      const m = getPreviewCardMeta(item);
      const bodyHtml = _buildCardDeckBodyHtml(item, idx);
      if (!bodyHtml) return "";
      const isFocused = idx === curIdx;
      const stickyLeft = Math.min(idx * 38, 220);
      const posLabel = idx < curIdx ? "上游" : (idx > curIdx ? "下游" : "当前");
      return `
        <div class="deck-andy-pane ${isFocused ? `is-focused ${cardPreviewAnimClass}` : ""}" style="left: ${stickyLeft}px; z-index: ${isFocused ? totalCount + 2 : idx + 1};">
          <div class="deck-andy-spine" onclick="previewFocusAndyPane(${idx})" title="点击聚焦到「${escapeHtml(m.title)}」">
            <span class="deck-spine-num">${posLabel}</span>
            <span class="deck-spine-code ${m.kindCls}" style="font-size:10px; padding:1px 4px;">${escapeHtml(m.code.slice(0, 6))}</span>
            <span class="deck-andy-spine-title">${escapeHtml(m.title)}</span>
          </div>
          <div class="deck-andy-pane-body">
            ${totalCount > 1 ? `<div style="display:flex; justify-content:flex-end; margin-bottom:4px;"><button type="button" class="ghost" style="padding:2px 7px; font-size:11px;" onclick="previewCloseFromPane(${idx})">移除此卡 ✕</button></div>` : ""}
            ${bodyHtml}
          </div>
        </div>
      `;
    }).join("");

    stage.innerHTML = `<div id="deckAndyTrack" class="deck-andy-track">${panesHtml}</div>`;
    requestAnimationFrame(() => {
      const track = document.getElementById("deckAndyTrack");
      if (track) {
        track.scrollLeft = Math.max(0, curIdx * 350 - 80);
      }
    });
  } else {
    // 手机端（及桌面纵向模式）：改法 2 —— 上下双端固定书脊 + 中间固定窗口内独立滚动
    const frontHtml = _buildCardDeckBodyHtml(cur, curIdx);
    if (!frontHtml) {
      closeGraphPreviewModal();
      return;
    }

    // 1) 顶部书脊（上游历史：点连出/子卡时旧卡收进顶部，默认最多露 2 张）
    let topSpinesHtml = "";
    const topLen = cardPreviewTop.length;
    if (topLen > 0) {
      const renderTopSpine = (item, idx) => {
        const m = getPreviewCardMeta(item);
        const depthFromCur = topLen - idx;
        const scale = Math.max(0.92, 1 - depthFromCur * 0.028);
        const opacity = Math.max(0.80, 1 - depthFromCur * 0.06);
        const isRecent = `${item.type}:${item.id}` === cardPreviewLastFromKey;
        const dirCls = item.edgeDir === "lit" ? "lit" : (item.edgeDir === "S" || item.edgeDir === "child" ? "tree" : "out");
        const dirText = (item.edgeDir === "S" || item.edgeDir === "child") ? "⬇️ 延伸" : (item.edgeDir === "W" ? "⬅️ 类比" : (item.edgeDir === "E" ? "➡️ 碰撞" : (item.edgeDir === "lit" ? "📖 书摘" : (item.edgeDir === "moc" ? "🗺️ 主题" : "🔗 关联"))));
        return `
          <div class="deck-spine deck-spine-top ${isRecent ? "is-recent" : ""}" style="transform: scale(${scale}); opacity: ${opacity}; z-index: ${idx + 1};" onclick="previewJumpTop(${idx})" title="点此将「${escapeHtml(m.title)}」抽回前台">
            <div class="deck-spine-left">
              <span class="deck-spine-num">↑${idx + 1}</span>
              <span class="deck-spine-code ${m.kindCls}">${escapeHtml(m.code)}</span>
              <span class="deck-spine-title">${escapeHtml(m.title)}</span>
            </div>
            <div class="deck-spine-right">
              ${isRecent ? `<span class="deck-spine-recent">刚才</span>` : `<span class="deck-spine-dir ${dirCls}">${dirText}</span>`}
              <span class="deck-spine-pull">抽回</span>
            </div>
          </div>
        `;
      };

      if (topLen > 2 && !cardPreviewTopExpanded) {
        const hiddenTop = topLen - 2;
        topSpinesHtml =
          renderTopSpine(cardPreviewTop[0], 0) +
          `<div class="deck-spine-ellipsis" style="z-index: 2;" onclick="togglePreviewTopSpinesExpand()">📚 上方已叠放 ${hiddenTop} 张上游卡 · 展开 ▾</div>` +
          renderTopSpine(cardPreviewTop[topLen - 1], topLen - 1);
      } else {
        topSpinesHtml = cardPreviewTop.map((item, idx) => renderTopSpine(item, idx)).join("");
      }
    }

    // 2) 底部书脊（下游历史：点反链/父卡向上游翻时，刚离开的旧卡落到底部，默认最多露 1 张）
    let bottomSpinesHtml = "";
    const botLen = cardPreviewBottom.length;
    if (botLen > 0) {
      const renderBottomSpine = (item, idx) => {
        const m = getPreviewCardMeta(item);
        const depthFromCur = idx + 1;
        const scale = Math.max(0.92, 1 - depthFromCur * 0.028);
        const opacity = Math.max(0.82, 1 - depthFromCur * 0.06);
        const isRecent = `${item.type}:${item.id}` === cardPreviewLastFromKey;
        const dirText = (item.edgeDir === "N" || item.edgeDir === "parent") ? "⬆️ 溯源" : "↩ 翻回";
        return `
          <div class="deck-spine deck-spine-bottom ${isRecent ? "is-recent" : ""}" style="transform: scale(${scale}); opacity: ${opacity}; z-index: ${15 - idx};" onclick="previewJumpBottom(${idx})" title="点此翻回下游卡「${escapeHtml(m.title)}」">
            <div class="deck-spine-left">
              <span class="deck-spine-num">↓${idx + 1}</span>
              <span class="deck-spine-code ${m.kindCls}">${escapeHtml(m.code)}</span>
              <span class="deck-spine-title">${escapeHtml(m.title)}</span>
            </div>
            <div class="deck-spine-right">
              ${isRecent ? `<span class="deck-spine-recent back">刚才</span>` : `<span class="deck-spine-dir back">${dirText}</span>`}
              <span class="deck-spine-pull">翻回</span>
            </div>
          </div>
        `;
      };

      if (botLen > 1 && !cardPreviewBottomExpanded) {
        const hiddenBot = botLen - 1;
        bottomSpinesHtml =
          renderBottomSpine(cardPreviewBottom[0], 0) +
          `<div class="deck-spine-ellipsis bottom" style="z-index: 12;" onclick="togglePreviewBottomSpinesExpand()">📚 下方还有 ${hiddenBot} 张下游卡 · 展开 ▾</div>`;
      } else {
        bottomSpinesHtml = cardPreviewBottom.map((item, idx) => renderBottomSpine(item, idx)).join("");
      }
    }

    stage.innerHTML = `
      ${topSpinesHtml ? `<div class="deck-spines-wrap top">${topSpinesHtml}</div>` : ""}
      <div class="deck-front-card ${cardPreviewAnimClass}">${frontHtml}</div>
      ${bottomSpinesHtml ? `<div class="deck-spines-wrap bottom">${bottomSpinesHtml}</div>` : ""}
    `;
    const frontCardEl = stage.querySelector(".deck-front-card");
    if (frontCardEl) frontCardEl.scrollTop = prevScrollTop;
  }

  cardPreviewAnimClass = "";
  if (cur && cur.type === "zettel" && typeof autoLoadCloudAiForDeckCard === "function") {
    autoLoadCloudAiForDeckCard(cur.id);
  }
}

function openGraphPreviewModal(encodedId) {
  const id = decodeURIComponent(encodedId);
  const n = graphNodes.find((x) => x.id === id);
  if (!n) return;
  const type = n.type === "moc" ? "moc" : (n.type === "lit" ? "note" : "zettel");
  openCardPreview(type, encodedId, true, true);
}

function closeGraphPreviewModal() {
  if (typeof stopNoteTts === "function") stopNoteTts();
  const el = document.getElementById("graphPreviewModal");
  if (el) el.classList.add("hidden");
  cardPreviewTop = [];
  cardPreviewCurrent = null;
  cardPreviewBottom = [];
  cardPreviewHistory = [];
  cardPreviewStack = [];
  cardPreviewLastFromKey = "";
  cardPreviewFromGraph = false;
  cardPreviewTopExpanded = false;
  cardPreviewBottomExpanded = false;
  cardPreviewBacklinksOpenKeys.clear();
  cardPreviewUnlinkedOpenKeys.clear();
}

function openSelectedGraphNode(encodedId) {
  // 双击节点时直接原地打开完整预览（不跳走、不退出图谱）
  openGraphPreviewModal(encodedId);
}

function refreshGraphPreservingPositions() {
  const oldPos = new Map(graphNodes.map((n) => [n.id, { x: n.x, y: n.y }]));
  const data = buildGraphData();
  data.nodes.forEach((n) => {
    const p = oldPos.get(n.id);
    if (p) { n.x = p.x; n.y = p.y; }
  });
  graphNodes = data.nodes;
  graphEdges = data.edges;
  if (graphSelectedId && !graphNodes.some((n) => n.id === graphSelectedId)) {
    graphSelectedId = "";
  }
  if (!graphSelectedId && graphSearchDropOpen) {
    graphSearchDropOpen = false;
    _syncGraphSearchControls();
  }
  renderGraphNodeCard();
  drawZettelGraph();
}

function toggleGraphLocalForNode(encodedId) {
  const id = decodeURIComponent(encodedId);
  if (graphLocalCenterId === id) {
    exitGraphLocalMode();
  } else {
    graphLocalCenterId = id;
    graphLocalDepth = 1;
    updateGraphLocalBanner();
    renderZettelGraph(true);
  }
}

function toggleGraphLocalDepth() {
  graphLocalDepth = graphLocalDepth === 1 ? 2 : 1;
  updateGraphLocalBanner();
  renderZettelGraph(true);
}

function exitGraphLocalMode() {
  graphLocalCenterId = "";
  updateGraphLocalBanner();
  renderZettelGraph(true);
}

function updateGraphLocalBanner() {
  const banner = document.getElementById("graphLocalBanner");
  const textEl = document.getElementById("graphLocalBannerText");
  const depthBtn = document.getElementById("graphLocalDepthBtn");
  if (!banner) return;
  if (!graphLocalCenterId) {
    banner.classList.add("hidden");
    return;
  }
  const z = zettelCards.find((x) => x.id === graphLocalCenterId);
  const m = mocCards.find((x) => x.id === graphLocalCenterId);
  const n = notes.find((x) => x.id === graphLocalCenterId);
  const label = z ? `${z.code} ${(z.title || "").slice(0, 8)}` : (m ? m.title.slice(0, 8) : (n ? `《${n.book.slice(0, 6)}》` : "当前节点"));
  if (textEl) textEl.textContent = `🎯 聚焦「${label}」`;
  if (depthBtn) {
    depthBtn.textContent = graphLocalDepth === 1 ? "仅看直接相连" : "扩大一层延伸";
    depthBtn.title = graphLocalDepth === 1
      ? "当前只显示与该卡直接相连的卡片；点击可再往外扩展一层间接关联"
      : "当前已向外多扩展一层间接关联；点击切回仅看直接相连";
  }
  banner.classList.remove("hidden");
}

function toggleGraphSettings(force) {
  const panel = document.getElementById("graphSettingsPanel");
  const btn = document.getElementById("graphSettingsBtn");
  if (!panel) return;
  const show = force !== undefined ? force : panel.classList.contains("hidden");
  panel.classList.toggle("hidden", !show);
  if (btn) btn.classList.toggle("active", show);
}

function toggleGraphTheme() {
  graphDarkTheme = !graphDarkTheme;
  const wrap = document.getElementById("graphCanvasWrap");
  const btn = document.getElementById("graphThemeBtn");
  const stat = document.getElementById("graphStatsText");
  if (wrap) wrap.classList.toggle("graph-light", !graphDarkTheme);
  if (stat) stat.classList.toggle("graph-light", !graphDarkTheme);
  if (btn) btn.textContent = graphDarkTheme ? "☀️" : "🌙";
  drawZettelGraph();
}

function _applyGraphLandscapeClasses() {
  const wrap = document.getElementById("graphCanvasWrap");
  const stat = document.getElementById("graphStatsText");
  const landBtn = document.getElementById("graphLandscapeBtn");
  const inlineLegend = document.getElementById("graphLandscapeInlineLegend");
  const inLand = isGraphLandscapeActive();
  if (wrap) {
    wrap.classList.toggle("graph-landscape-layout", inLand);
    wrap.classList.toggle("graph-landscape-rot", graphFullscreen && graphLandscapeRotated);
  }
  if (stat) {
    stat.classList.toggle("in-landscape", inLand);
    stat.classList.toggle("in-landscape-rot", graphFullscreen && graphLandscapeRotated);
  }
  if (inlineLegend) {
    inlineLegend.classList.toggle("hidden", !(graphFullscreen && graphLandscapeRotated));
  }
  if (landBtn) {
    landBtn.classList.toggle("hidden", !graphFullscreen);
    landBtn.textContent = graphLandscapeMode ? "📱 竖屏" : "📱 横屏";
  }
}

async function toggleGraphLandscape(force) {
  if (!graphFullscreen) return;
  const next = force !== undefined ? Boolean(force) : !graphLandscapeMode;
  graphLandscapeMode = next;
  graphDrawerCollapsed = false;

  if (next) {
    let lockedNative = false;
    try {
      if (document.documentElement.requestFullscreen && !document.fullscreenElement) {
        await document.documentElement.requestFullscreen().catch(() => {});
      }
      if (screen.orientation && typeof screen.orientation.lock === "function") {
        await screen.orientation.lock("landscape");
        lockedNative = true;
      }
    } catch (_) {
      lockedNative = false;
    }
    // 若浏览器不支持原生锁横屏（如 iOS Safari / 微信内置浏览器）或仍处于竖屏，启用 CSS 90° 横屏兜底
    graphLandscapeRotated = !(lockedNative && window.innerWidth > window.innerHeight) && (window.innerWidth <= window.innerHeight);
  } else {
    graphLandscapeRotated = false;
    try {
      if (screen.orientation && typeof screen.orientation.unlock === "function") {
        screen.orientation.unlock();
      }
      if (document.fullscreenElement && document.exitFullscreen) {
        await document.exitFullscreen().catch(() => {});
      }
    } catch (_) {}
  }

  _applyGraphLandscapeClasses();
  renderGraphLegendPills();
  renderGraphNodeCard();
  requestAnimationFrame(() => {
    resizeGraphCanvas();
    fitGraphToView();
  });
}

function toggleGraphFullscreen(force) {
  const wrap = document.getElementById("graphCanvasWrap");
  const btn = document.getElementById("graphFsBtn");
  const stat = document.getElementById("graphStatsText");
  if (!wrap) return;
  const next = force !== undefined ? force : !graphFullscreen;
  if (next === graphFullscreen) return;
  graphFullscreen = next;
  if (!graphFullscreen) {
    graphLandscapeMode = false;
    graphLandscapeRotated = false;
    graphDrawerCollapsed = false;
    try {
      if (screen.orientation && typeof screen.orientation.unlock === "function") screen.orientation.unlock();
      if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {});
    } catch (_) {}
  }
  wrap.classList.toggle("graph-fullscreen", graphFullscreen);
  if (stat) {
    stat.classList.toggle("in-fullscreen", graphFullscreen);
    stat.classList.toggle("graph-light", !graphDarkTheme);
  }
  if (btn) btn.textContent = graphFullscreen ? "✕ 退出" : "⛶ 全屏";
  document.body.style.overflow = graphFullscreen ? "hidden" : "";
  _applyGraphLandscapeClasses();
  if (graphFullscreen) {
    pushNavState({ tab: currentTabName, view: "graph-fullscreen" });
  }
  requestAnimationFrame(() => {
    resizeGraphCanvas();
    renderGraphLegendPills();
    renderGraphNodeCard();
    fitGraphToView();
  });
}

function onGraphOptionChange() {
  renderZettelGraph(true);
}

function onGraphArrowsOptionChange() {
  drawZettelGraph();
  renderGraphLegendPills();
}

function toggleGraphFilterPill(optId) {
  const chk = document.getElementById(optId);
  if (!chk) return;
  chk.checked = !chk.checked;
  if (optId === "graphOptArrows") {
    onGraphArrowsOptionChange();
  } else {
    onGraphOptionChange();
  }
}

function renderGraphLegendPills() {
  const stat = document.getElementById("graphStatsText");
  if (!stat) return;
  const showConcept = document.getElementById("graphOptConcept")?.checked !== false;
  const showInsight = document.getElementById("graphOptInsight")?.checked !== false;
  const showMoc = document.getElementById("graphOptMoc")?.checked !== false;
  const showLit = document.getElementById("graphOptLit")?.checked !== false;
  const showOrphan = document.getElementById("graphOptOrphan")?.checked !== false;
  const showArrows = document.getElementById("graphOptArrows")?.checked !== false;

  const pillsHtml = `
    <span class="muted" style="font-size:11.5px; font-weight:700; margin-right:2px; white-space:nowrap;">${graphNodes.length} 点 · ${graphEdges.length} 线</span>
    <button type="button" class="graph-legend-pill ${showConcept ? "" : "off"}" onclick="toggleGraphFilterPill('graphOptConcept')" aria-pressed="${showConcept}" title="点击隐藏或显示概念卡"><span class="graph-legend-dot" style="background:#8b5cf6;"></span>概念</button>
    <button type="button" class="graph-legend-pill ${showInsight ? "" : "off"}" onclick="toggleGraphFilterPill('graphOptInsight')" aria-pressed="${showInsight}" title="点击隐藏或显示观点卡"><span class="graph-legend-dot" style="background:#3b82f6;"></span>观点</button>
    <button type="button" class="graph-legend-pill ${showMoc ? "" : "off"}" onclick="toggleGraphFilterPill('graphOptMoc')" aria-pressed="${showMoc}" title="点击隐藏或显示主题索引"><span class="graph-legend-dot" style="background:#10b981;"></span>主题</button>
    <button type="button" class="graph-legend-pill ${showLit ? "" : "off"}" onclick="toggleGraphFilterPill('graphOptLit')" aria-pressed="${showLit}" title="点击隐藏或显示关联书摘"><span class="graph-legend-dot" style="background:#f59e0b;"></span>书摘</button>
    <button type="button" class="graph-legend-pill ${showOrphan ? "" : "off"}" onclick="toggleGraphFilterPill('graphOptOrphan')" aria-pressed="${showOrphan}" title="点击隐藏或显示孤立节点"><span class="graph-legend-dot" style="background:#94a3b8;"></span>孤立</button>
    <button type="button" class="graph-legend-pill ${showArrows ? "" : "off"}" onclick="toggleGraphFilterPill('graphOptArrows')" aria-pressed="${showArrows}" title="开关连线箭头">→</button>
    <button type="button" class="help-chip-btn" style="margin-left:auto;" onclick="openHelpGuide('graph')">ⓘ</button>
  `;
  stat.innerHTML = pillsHtml;
  const inlineLegend = document.getElementById("graphLandscapeInlineLegend");
  if (inlineLegend) {
    inlineLegend.innerHTML = pillsHtml;
    inlineLegend.classList.toggle("hidden", !(graphFullscreen && graphLandscapeRotated));
  }
}

let _graphForceTimer = null;
function onGraphForceChange() {
  const rEl = document.getElementById("graphRepelVal");
  const dEl = document.getElementById("graphLinkDistVal");
  const opts = getGraphOptions();
  if (rEl) rEl.textContent = `${opts.repel.toFixed(1)}x`;
  if (dEl) dEl.textContent = `${Math.round(opts.linkDist)}`;
  clearTimeout(_graphForceTimer);
  _graphForceTimer = setTimeout(() => renderZettelGraph(true), 120);
}

let graphSearchMatches = [];
let graphSearchIdx = -1;
let graphSearchDropOpen = false;

function _syncGraphSearchControls() {
  const stepper = document.getElementById("graphSearchStepper");
  const countBtn = document.getElementById("graphSearchCountBtn");
  const clearBtn = document.getElementById("graphSearchClearBtn");
  const drop = document.getElementById("graphSearchDropdown");
  const hasKw = Boolean((graphSearchKw || "").trim());
  const total = graphSearchMatches.length;

  if (clearBtn) clearBtn.classList.toggle("hidden", !hasKw);
  if (stepper) stepper.classList.toggle("hidden", total === 0);
  if (countBtn && total > 0) {
    const cur = graphSearchIdx >= 0 ? graphSearchIdx + 1 : 1;
    countBtn.textContent = `${cur}/${total}`;
  }
  if (drop) {
    if (!graphSearchDropOpen || total === 0) {
      drop.classList.add("hidden");
      drop.replaceChildren();
    } else {
      drop.classList.remove("hidden");
      drop.innerHTML = graphSearchMatches.map((n, i) => {
        const dotColor = getGraphNodeColor(n);
        const label = n.type === "lit" ? n.title : (n.code && n.type !== "moc" ? `${n.code} ${n.title}` : n.title);
        return `<button type="button" class="graph-search-drop-item${i === graphSearchIdx ? " active" : ""}" onclick="jumpToGraphSearchIndex(${i})">
          <span class="graph-search-drop-dot" style="background:${dotColor};"></span>
          <span class="graph-search-drop-title">${escapeHtml(label)}</span>
          <span style="font-size:10.5px;opacity:0.65;flex-shrink:0;">${n.degree}线</span>
        </button>`;
      }).join("");
    }
  }
}

function onGraphSearchInput() {
  const inp = document.getElementById("graphSearchInput");
  graphSearchKw = inp ? inp.value.trim() : "";
  const matchSet = getGraphMatchSet();
  graphSearchMatches = matchSet ? graphNodes.filter((n) => matchSet.has(n.id)) : [];
  graphSearchIdx = graphSearchMatches.length ? 0 : -1;
  graphSearchDropOpen = false;
  _syncGraphSearchControls();
  drawZettelGraph();
}

function toggleGraphSearchDropdown() {
  if (!graphSearchMatches.length) return;
  graphSearchDropOpen = !graphSearchDropOpen;
  _syncGraphSearchControls();
}

function jumpToGraphSearchIndex(idx) {
  if (!graphSearchMatches.length) return;
  const total = graphSearchMatches.length;
  graphSearchIdx = ((idx % total) + total) % total;
  const target = graphSearchMatches[graphSearchIdx];
  graphSearchDropOpen = false;
  _syncGraphSearchControls();
  if (!target) return;
  graphCam.scale = Math.max(graphCam.scale, 1.25);
  graphCam.x = target.x;
  graphCam.y = target.y;
  selectGraphNode(target.id, true);
}

function stepGraphSearchMatch(delta = 1) {
  if (!graphSearchMatches.length) return;
  const nextIdx = graphSearchSelectedSynced()
    ? graphSearchIdx + delta
    : (delta >= 0 ? 0 : graphSearchMatches.length - 1);
  jumpToGraphSearchIndex(nextIdx);
}

function graphSearchSelectedSynced() {
  return graphSearchIdx >= 0 && graphSearchMatches[graphSearchIdx] && graphSearchMatches[graphSearchIdx].id === graphSelectedId;
}

function clearGraphSearch() {
  const inp = document.getElementById("graphSearchInput");
  if (inp) inp.value = "";
  graphSearchKw = "";
  graphSearchMatches = [];
  graphSearchIdx = -1;
  graphSearchDropOpen = false;
  _syncGraphSearchControls();
  drawZettelGraph();
}

function hitTestGraphNode(sx, sy) {
  let best = null;
  let bestDist = Infinity;
  for (const n of graphNodes) {
    const p = worldToScreen(n.x, n.y);
    const hitR = Math.max(n.r * graphCam.scale + 14, 24);
    const d = Math.hypot(p.x - sx, p.y - sy);
    if (d <= hitR && d < bestDist) {
      bestDist = d;
      best = n;
    }
  }
  return best;
}

function renderZettelGraph(relayout = false) {
  const canvas = document.getElementById("zettelGraphCanvas");
  if (!canvas) return;
  resizeGraphCanvas();
  if (relayout || !graphNodes.length) {
    const data = buildGraphData();
    graphNodes = data.nodes;
    graphEdges = data.edges;
    if (graphSelectedId && !graphNodes.some((n) => n.id === graphSelectedId)) {
      graphSelectedId = "";
    }
    fitGraphToView();
  } else {
    drawZettelGraph();
  }
  updateGraphLocalBanner();
  if (graphSearchKw) {
    const matchSet = getGraphMatchSet();
    graphSearchMatches = matchSet ? graphNodes.filter((n) => matchSet.has(n.id)) : [];
    graphSearchIdx = graphSearchMatches.length ? Math.min(Math.max(0, graphSearchIdx), graphSearchMatches.length - 1) : -1;
    _syncGraphSearchControls();
  }
  renderGraphNodeCard();
  renderGraphLegendPills();

  if (!graphResizeBound) {
    graphResizeBound = true;
    window.addEventListener("resize", () => {
      const sec = document.getElementById("vaultGraphSection");
      if (sec && !sec.classList.contains("hidden")) {
        if (graphFullscreen && graphLandscapeMode && window.innerWidth > window.innerHeight) {
          graphLandscapeRotated = false;
        }
        _applyGraphLandscapeClasses();
        resizeGraphCanvas();
        renderGraphNodeCard();
        drawZettelGraph();
      }
    });
  }

  if (!graphPointerBound) {
    graphPointerBound = true;
    const getLocalPos = (clientX, clientY) => {
      const rect = canvas.getBoundingClientRect();
      // 当处于 iOS/不支持锁屏的 CSS 90° 旋转横屏模式时，将屏幕坐标精确逆映射回画布逻辑坐标
      if (graphFullscreen && graphLandscapeRotated) {
        return {
          x: (clientY - rect.top) * (graphViewSize.w / Math.max(1, rect.height)),
          y: (rect.right - clientX) * (graphViewSize.h / Math.max(1, rect.width))
        };
      }
      return { x: clientX - rect.left, y: clientY - rect.top };
    };

    // 鼠标交互（滚轮缩放、Shift+滚轮旋转视图、拖拽节点、拖拽平移画布）
    canvas.addEventListener("wheel", (e) => {
      e.preventDefault();
      if (e.shiftKey) {
        rotateGraphBy((e.deltaY > 0 ? 1 : -1) * 0.14);
        return;
      }
      const p = getLocalPos(e.clientX, e.clientY);
      const factor = e.deltaY < 0 ? 1.15 : 0.87;
      zoomGraphBy(factor, p.x, p.y);
    }, { passive: false });

    canvas.addEventListener("mousedown", (e) => {
      if (Date.now() - graphLastTouchTime < 650) return;
      if (graphCamAnimFrame) { cancelAnimationFrame(graphCamAnimFrame); graphCamAnimFrame = 0; }
      const p = getLocalPos(e.clientX, e.clientY);
      graphPointerDownScreen = p;
      graphDragMoved = false;
      const hit = hitTestGraphNode(p.x, p.y);
      if (hit) {
        graphDraggingNode = hit;
        graphPanning = false;
      } else {
        graphDraggingNode = null;
        graphPanning = true;
        graphPanStart = { sx: p.x, sy: p.y, camX: graphCam.x, camY: graphCam.y };
      }
    });

    window.addEventListener("mousemove", (e) => {
      if (!graphDraggingNode && !graphPanning) return;
      const p = getLocalPos(e.clientX, e.clientY);
      if (graphPointerDownScreen && Math.hypot(p.x - graphPointerDownScreen.x, p.y - graphPointerDownScreen.y) > 5) {
        graphDragMoved = true;
      }
      if (graphDraggingNode && graphDragMoved) {
        const wPos = screenToWorld(p.x, p.y);
        graphDraggingNode.x = wPos.x;
        graphDraggingNode.y = wPos.y;
        drawZettelGraph();
      } else if (graphPanning && graphPanStart) {
        const dsx = p.x - graphPanStart.sx;
        const dsy = p.y - graphPanStart.sy;
        const c = Math.cos(-(graphCam.angle || 0));
        const s = Math.sin(-(graphCam.angle || 0));
        graphCam.x = graphPanStart.camX - (dsx * c - dsy * s) / graphCam.scale;
        graphCam.y = graphPanStart.camY - (dsx * s + dsy * c) / graphCam.scale;
        drawZettelGraph();
      }
    });

    window.addEventListener("mouseup", () => {
      if (Date.now() - graphLastTouchTime < 650) return;
      if (!graphDraggingNode && !graphPanning) return;
      if (!graphDragMoved) {
        if (graphDraggingNode) {
          const now = Date.now();
          if (graphLastTapId === graphDraggingNode.id && now - graphLastTapTime < 340) {
            const tid = graphDraggingNode.id;
            graphLastTapId = "";
            graphDraggingNode = null;
            openSelectedGraphNode(escAttr(tid));
            return;
          }
          graphLastTapId = graphDraggingNode.id;
          graphLastTapTime = now;
          selectGraphNode(graphDraggingNode.id);
        } else if (graphPanning) {
          selectGraphNode("");
        }
      }
      graphDraggingNode = null;
      graphPanning = false;
      graphPanStart = null;
    });

    // 移动端触摸交互（单指点选/双击/拖节点/拖画布 + 双指捏合缩放与无极旋转，文字始终为正）
    canvas.addEventListener("touchstart", (e) => {
      graphLastTouchTime = Date.now();
      if (graphCamAnimFrame) { cancelAnimationFrame(graphCamAnimFrame); graphCamAnimFrame = 0; }
      if (e.touches.length === 2) {
        e.preventDefault();
        graphDraggingNode = null;
        graphPanning = false;
        const p1 = getLocalPos(e.touches[0].clientX, e.touches[0].clientY);
        const p2 = getLocalPos(e.touches[1].clientX, e.touches[1].clientY);
        const midX = (p1.x + p2.x) / 2;
        const midY = (p1.y + p2.y) / 2;
        graphPinchStart = {
          dist: Math.max(10, Math.hypot(p2.x - p1.x, p2.y - p1.y)),
          angle: Math.atan2(p2.y - p1.y, p2.x - p1.x),
          camAngle: graphCam.angle || 0,
          scale: graphCam.scale,
          midWorld: screenToWorld(midX, midY)
        };
        return;
      }
      if (e.touches.length === 1) {
        graphPinchStart = null;
        const p = getLocalPos(e.touches[0].clientX, e.touches[0].clientY);
        graphPointerDownScreen = p;
        graphDragMoved = false;
        const hit = hitTestGraphNode(p.x, p.y);
        if (hit) {
          graphDraggingNode = hit;
          graphPanning = false;
        } else {
          graphDraggingNode = null;
          graphPanning = true;
          graphPanStart = { sx: p.x, sy: p.y, camX: graphCam.x, camY: graphCam.y };
        }
      }
    }, { passive: false });

    canvas.addEventListener("touchmove", (e) => {
      if (e.touches.length === 2 && graphPinchStart) {
        e.preventDefault();
        const p1 = getLocalPos(e.touches[0].clientX, e.touches[0].clientY);
        const p2 = getLocalPos(e.touches[1].clientX, e.touches[1].clientY);
        const dist = Math.max(10, Math.hypot(p2.x - p1.x, p2.y - p1.y));
        const curTouchAngle = Math.atan2(p2.y - p1.y, p2.x - p1.x);
        const midX = (p1.x + p2.x) / 2;
        const midY = (p1.y + p2.y) / 2;
        const newScale = Math.max(0.22, Math.min(3.5, graphPinchStart.scale * (dist / graphPinchStart.dist)));
        const newAngle = graphPinchStart.camAngle + (curTouchAngle - graphPinchStart.angle);
        graphCam.scale = newScale;
        graphCam.angle = newAngle;
        const vx = midX - graphViewSize.w / 2;
        const vy = midY - graphViewSize.h / 2;
        const c = Math.cos(-newAngle);
        const s = Math.sin(-newAngle);
        graphCam.x = graphPinchStart.midWorld.x - (vx * c - vy * s) / newScale;
        graphCam.y = graphPinchStart.midWorld.y - (vx * s + vy * c) / newScale;
        syncGraphAngleBtn();
        drawZettelGraph();
        return;
      }
      if (e.touches.length === 1 && (graphDraggingNode || graphPanning)) {
        e.preventDefault();
        const p = getLocalPos(e.touches[0].clientX, e.touches[0].clientY);
        if (graphPointerDownScreen && Math.hypot(p.x - graphPointerDownScreen.x, p.y - graphPointerDownScreen.y) > 7) {
          graphDragMoved = true;
        }
        if (graphDraggingNode && graphDragMoved) {
          const wPos = screenToWorld(p.x, p.y);
          graphDraggingNode.x = wPos.x;
          graphDraggingNode.y = wPos.y;
          drawZettelGraph();
        } else if (graphPanning && graphPanStart) {
          const dsx = p.x - graphPanStart.sx;
          const dsy = p.y - graphPanStart.sy;
          const c = Math.cos(-(graphCam.angle || 0));
          const s = Math.sin(-(graphCam.angle || 0));
          graphCam.x = graphPanStart.camX - (dsx * c - dsy * s) / graphCam.scale;
          graphCam.y = graphPanStart.camY - (dsx * s + dsy * c) / graphCam.scale;
          drawZettelGraph();
        }
      }
    }, { passive: false });

    canvas.addEventListener("touchend", (e) => {
      graphLastTouchTime = Date.now();
      if (graphPinchStart) {
        if (e.touches.length < 2) graphPinchStart = null;
        return;
      }
      if (!graphDragMoved) {
        if (graphDraggingNode) {
          const now = Date.now();
          if (graphLastTapId === graphDraggingNode.id && now - graphLastTapTime < 360) {
            const tid = graphDraggingNode.id;
            graphLastTapId = "";
            graphDraggingNode = null;
            openSelectedGraphNode(escAttr(tid));
            return;
          }
          graphLastTapId = graphDraggingNode.id;
          graphLastTapTime = now;
          selectGraphNode(graphDraggingNode.id);
        } else if (graphPanning) {
          selectGraphNode("");
        }
      }
      graphDraggingNode = null;
      graphPanning = false;
      graphPanStart = null;
    });
  }
}

let collisionPair = []; // elements: { type: 'note'|'zettel', id, book, quote, thought, title, code }
let collisionReasonText = "";

function openCollisionModal() {
  const eligible = notes.filter((n) => !isNoteMuted(n.id));
  if (eligible.length < 2) {
    showToast("需要至少 2 条未设为随记的笔记才能进行双卡碰撞");
    return;
  }
  rollCollisionPair();
  document.getElementById("collisionInput").value = "";
  document.getElementById("collisionModal").classList.remove("hidden");
  pushNavState({ tab: currentTabName, view: "modal-collision" });
}

function closeCollisionModal() {
  document.getElementById("collisionModal").classList.add("hidden");
}

function getBookCategoryRoot(bookTitle) {
  const b = books.find((x) => x.title === bookTitle);
  if (!b || !b.category) return "";
  return b.category.split(/[-—/·\s]/)[0].trim();
}

function pickSmartCollisionPair(mode) {
  const rand = (arr) => arr[Math.floor(Math.random() * arr.length)];
  const eligibleNotes = notes.filter((n) => !isNoteMuted(n.id));
  const thoughtNotes = eligibleNotes.filter((n) => (n.thought || "").trim() !== "");
  const activePool = thoughtNotes.length >= 2 ? thoughtNotes : eligibleNotes;
  const thoughtTag = thoughtNotes.length >= 2 ? " · 优先带想法" : "";
  const noteConcepts = new Map();
  const getConcepts = (n) => {
    if (noteConcepts.has(n.id)) return noteConcepts.get(n.id);
    const text = `${n.quote || ""} ${n.thought || ""} ${n.chapter || ""}`;
    const hits = THEME_CONCEPTS.filter((w) => text.includes(w));
    noteConcepts.set(n.id, hits);
    return hits;
  };

  // 模式 1：永久卡 × 相关书摘
  if (mode === "ZETTEL" && zettelCards.length > 0) {
    const z = rand(zettelCards);
    const zText = `${z.title || ""} ${z.body || ""}`;
    const zWords = THEME_CONCEPTS.filter((w) => zText.includes(w));
    const zTags = z.tags || [];
    const scored = activePool
      .filter((n) => !(z.links || []).includes(n.id) && !(z.sourceNoteIds || []).includes(n.id))
      .map((n) => {
        const nt = noteEdits[n.id]?.tags || [];
        const sharedTags = zTags.filter((t) => nt.includes(t));
        const nc = getConcepts(n);
        const sharedW = zWords.filter((w) => nc.includes(w));
        return { n, score: sharedTags.length * 5 + sharedW.length * 3, sharedTags, sharedW };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score);
    if (scored.length) {
      const pick = rand(scored.slice(0, Math.min(8, scored.length)));
      const reason = pick.sharedTags.length
        ? `永久卡 ${z.code} × 同标签 #${pick.sharedTags[0]} 带想法书摘`
        : `永久卡 ${z.code} × 同主题【${pick.sharedW[0]}】带想法书摘`;
      return {
        reason,
        pair: [
          { type: "zettel", id: z.id, code: z.code, title: z.title, quote: z.body || z.title, book: `永久卡 ${z.code}` },
          { type: "note", id: pick.n.id, book: pick.n.book, quote: pick.n.quote, thought: pick.n.thought }
        ]
      };
    }
  }

  // 构建同主题词桶（跨书）
  const tryThemeBucket = (crossDisciplineOnly = false) => {
    const buckets = new Map();
    activePool.forEach((n) => {
      getConcepts(n).forEach((w) => {
        if (!buckets.has(w)) buckets.set(w, []);
        buckets.get(w).push(n);
      });
    });
    const validWords = [];
    buckets.forEach((arr, w) => {
      const uniqBooks = new Set(arr.map((n) => n.book));
      if (uniqBooks.size < 2) return;
      if (crossDisciplineOnly) {
        const uniqCats = new Set(arr.map((n) => getBookCategoryRoot(n.book)).filter(Boolean));
        if (uniqCats.size < 2) return;
      }
      validWords.push(w);
    });
    if (!validWords.length) return null;
    const w = rand(validWords);
    const arr = buckets.get(w);
    const a = rand(arr);
    const catA = getBookCategoryRoot(a.book);
    const candidates = arr.filter((n) => n.book !== a.book && (!crossDisciplineOnly || (getBookCategoryRoot(n.book) && getBookCategoryRoot(n.book) !== catA)));
    if (!candidates.length) return null;
    const b = rand(candidates);
    const catB = getBookCategoryRoot(b.book);
    return {
      reason: crossDisciplineOnly
        ? `跨学科同主题【${w}】 · ${catA} × ${catB}${thoughtTag}`
        : `同主题词【${w}】 · 跨书碰撞${thoughtTag}`,
      pair: [
        { type: "note", id: a.id, book: a.book, quote: a.quote, thought: a.thought },
        { type: "note", id: b.id, book: b.book, quote: b.quote, thought: b.thought }
      ]
    };
  };

  // 构建同标签桶（跨书）
  const tryTagBucket = () => {
    const buckets = new Map();
    activePool.forEach((n) => {
      (noteEdits[n.id]?.tags || []).forEach((t) => {
        if (!buckets.has(t)) buckets.set(t, []);
        buckets.get(t).push(n);
      });
    });
    const validTags = [];
    buckets.forEach((arr, t) => {
      if (new Set(arr.map((n) => n.book)).size >= 2) validTags.push(t);
    });
    if (!validTags.length) return null;
    const t = rand(validTags);
    const arr = buckets.get(t);
    const a = rand(arr);
    const b = rand(arr.filter((n) => n.book !== a.book));
    return {
      reason: `同标签 #${t} · 跨书碰撞${thoughtTag}`,
      pair: [
        { type: "note", id: a.id, book: a.book, quote: a.quote, thought: a.thought },
        { type: "note", id: b.id, book: b.book, quote: b.quote, thought: b.thought }
      ]
    };
  };

  // 构建同学科/分类桶（跨书）
  const tryCategoryBucket = () => {
    const buckets = new Map();
    activePool.forEach((n) => {
      const cat = getBookCategoryRoot(n.book);
      if (!cat) return;
      if (!buckets.has(cat)) buckets.set(cat, []);
      buckets.get(cat).push(n);
    });
    const validCats = [];
    buckets.forEach((arr, c) => {
      if (new Set(arr.map((n) => n.book)).size >= 2) validCats.push(c);
    });
    if (!validCats.length) return null;
    const c = rand(validCats);
    const arr = buckets.get(c);
    const a = rand(arr);
    const b = rand(arr.filter((n) => n.book !== a.book));
    return {
      reason: `同学科分类【${c}】 · 跨书碰撞${thoughtTag}`,
      pair: [
        { type: "note", id: a.id, book: a.book, quote: a.quote, thought: a.thought },
        { type: "note", id: b.id, book: b.book, quote: b.quote, thought: b.thought }
      ]
    };
  };

  if (mode === "THEME") return tryThemeBucket(false) || tryCategoryBucket();
  if (mode === "TAG") return tryTagBucket() || tryThemeBucket(false);
  if (mode === "CATEGORY") return tryCategoryBucket() || tryThemeBucket(false);
  if (mode === "CROSS_DISC") return tryThemeBucket(true) || tryThemeBucket(false);

  // SMART 默认：优先同主题词/同标签/同学科随机轮换，保证每次高度相关
  const strategies = [() => tryThemeBucket(false), tryTagBucket, () => tryThemeBucket(true), tryCategoryBucket];
  const order = strategies.sort(() => Math.random() - 0.5);
  for (const fn of order) {
    const res = fn();
    if (res) return res;
  }

  const a = rand(activePool);
  const diff = activePool.filter((n) => n.book !== a.book && n.id !== a.id);
  const b = diff.length ? rand(diff) : activePool.find((n) => n.id !== a.id);
  return {
    reason: "跨书随机探索（暂未匹配到同主题/标签）",
    pair: [a, b].filter(Boolean).map((n) => ({ type: "note", id: n.id, book: n.book, quote: n.quote, thought: n.thought }))
  };
}

function rollCollisionPair() {
  const mode = document.getElementById("collisionModeSelect")?.value || "SMART";
  const res = pickSmartCollisionPair(mode);
  collisionPair = res ? res.pair : [];
  collisionReasonText = res ? res.reason : "";

  const badge = document.getElementById("collisionReasonBadge");
  if (badge) badge.textContent = `✨ 碰撞依据：${collisionReasonText || "跨书关联"}`;

  const box = document.getElementById("collisionPairBox");
  if (!box) return;
  box.innerHTML = collisionPair.map((item, i) => `
    <div class="collision-card">
      <div class="muted" style="font-size:12px; font-weight:600; margin-bottom:4px;">
        ${item.type === "zettel" ? `🧬 卡片 ${i === 0 ? "A" : "B"} · ${escapeHtml(item.book)} · ${escapeHtml(item.title || "")}` : `📖 卡片 ${i === 0 ? "A" : "B"} · 《${escapeHtml(item.book)}》`}
      </div>
      <div style="color:#1f2937;">${escapeHtml((item.quote || "").slice(0, 150))}${(item.quote || "").length > 150 ? "…" : ""}</div>
      ${item.thought ? `<div class="muted" style="font-size:12px; margin-top:4px;">💭 ${escapeHtml(item.thought.slice(0, 80))}</div>` : ""}
    </div>
  `).join("");
}

function synthesizeCollisionCard() {
  const text = document.getElementById("collisionInput").value.trim();
  if (!text) {
    showToast("先写下你的连接洞察再继续哦");
    return;
  }
  // P1-3: 统一进入完整永久卡编辑器（预填两张碰撞素材与洞察正文），让用户起标题、选卡型并连旧卡，不再产出孤立卡
  const pairSnap = [...collisionPair];
  closeCollisionModal();
  openZettelModal("", "");
  const bodyInp = document.getElementById("zettelBodyInput");
  if (bodyInp) bodyInp.value = text;
  const firstNote = pairSnap.find((n) => n.type === "note");
  const sbInp = document.getElementById("zettelSourceBookInput");
  if (sbInp && firstNote && firstNote.book) sbInp.value = firstNote.book;
  draftZettelSourceNoteIds = pairSnap.filter((n) => n.type === "note").map((n) => n.id);
  draftZettelSourceNoteId = draftZettelSourceNoteIds[0] || "";
  draftZettelLinks = pairSnap.filter((n) => n.type === "zettel").map((n) => n.id);
  draftZettelLinkReasons = {};
  pairSnap.forEach((item) => {
    draftZettelLinkReasons[item.id] = item.type === "zettel" ? "⬆️ 溯源：双卡碰撞灵感来源" : "💡 灵感：双卡碰撞来源";
  });
  renderZettelSourcePreview();
  renderZettelSelectedLinks();
  renderZettelNoteRecommendations();
  syncZettelArchiveSummary();
  zettelInitialSnap = getZettelModalSnapshot();
  resetZettelModalScroll();
  showToast("✨ 已带入碰撞素材，请补充标题与关联卡后保存");
}

// --- 预制卢曼卡片框架（基于你的真实书单与 2359 条想法归纳） ---
const STARTER_ZETTEL_CARDS = [
  {
    id: "z_starter_1",
    code: "1",
    parentCode: "",
    title: "情绪疗愈与内在秩序（父卡）",
    body: "【本主题核心问题】面对焦虑、恐惧与失控感时，如何从情绪对抗转向接纳与当下觉察？\n\n可挂入书目：《当下的力量实践手册》《分析心理学的理论与实践》《我可能错了》《越过内心那座山》等。",
    tags: ["情绪疗愈", "禅意与当下", "心理学"],
    links: ["z_starter_2", "z_starter_3"],
    sourceNoteIds: [],
    sourceBook: "预制主题父卡",
    createdAt: "2026-12-17",
    updatedAt: "2026-12-17"
  },
  {
    id: "z_starter_1a",
    code: "1a",
    parentCode: "1",
    title: "痛苦往往来自对「无法控制之事」的执念",
    body: "情绪本身来去很快，真正让人长期内耗的，是对当下事实的抗拒以及对未知结果的强行控制。回到此刻能做的最小动作，焦虑就会松动。",
    tags: ["情绪疗愈", "禅意与当下"],
    links: ["z_starter_3a"],
    sourceNoteIds: [],
    sourceBook: "预制示例子卡",
    createdAt: "2026-12-17",
    updatedAt: "2026-12-17"
  },
  {
    id: "z_starter_2",
    code: "2",
    parentCode: "",
    title: "爱、亲密关系与他人边界（父卡）",
    body: "【本主题核心问题】如何在亲密关系里既保持真诚的共情与爱，又不丢失自我边界？\n\n可挂入书目：《亲密关系（第8版）》《我就是你啊》《爱的艺术》《如何为爱立界限》等。",
    tags: ["亲密关系", "心理学"],
    links: ["z_starter_1"],
    sourceNoteIds: [],
    sourceBook: "预制主题父卡",
    createdAt: "2026-12-17",
    updatedAt: "2026-12-17"
  },
  {
    id: "z_starter_2a",
    code: "2a",
    parentCode: "2",
    title: "成熟的爱是两个独立自我的彼此看见，而非控制或依附",
    body: "没有边界的付出容易变成隐性控制，真正的亲密需要同时具备「走进他人内心」的共情力和「守住自己课题」的清晰度。",
    tags: ["亲密关系", "孤独与自由"],
    links: ["z_starter_1a"],
    sourceNoteIds: [],
    sourceBook: "预制示例子卡",
    createdAt: "2026-12-17",
    updatedAt: "2026-12-17"
  },
  {
    id: "z_starter_3",
    code: "3",
    parentCode: "",
    title: "欲望、多巴胺与行动习惯（父卡）",
    body: "【本主题核心问题】为什么知道道理却做不到？如何顺应大脑奖赏机制建立可持续的好习惯？\n\n可挂入书目：《贪婪的多巴胺》《福格行为模型》《掌控习惯》《拖延心理学》《轻松主义》等。",
    tags: ["习惯与行动", "个人成长"],
    links: ["z_starter_1", "z_starter_4"],
    sourceNoteIds: [],
    sourceBook: "预制主题父卡",
    createdAt: "2026-12-17",
    updatedAt: "2026-12-17"
  },
  {
    id: "z_starter_3a",
    code: "3a",
    parentCode: "3",
    title: "多巴胺驱动的是「追求」而非「满足」，行动要靠降低阻力而非意志力",
    body: "欲望系统永远指向「下一个还没得到的东西」；想持续行动，关键不是逼自己自律，而是设计极低启动门槛的微习惯与即时正向反馈。",
    tags: ["习惯与行动", "认知与逻辑"],
    links: ["z_starter_1a"],
    sourceNoteIds: [],
    sourceBook: "预制示例子卡",
    createdAt: "2026-12-17",
    updatedAt: "2026-12-17"
  },
  {
    id: "z_starter_4",
    code: "4",
    parentCode: "",
    title: "存在意义、自由与理性思辨（父卡）",
    body: "【本主题核心问题】在荒诞、有限与不确定的人生里，人如何通过理性思考与主动选择赋予生活意义？\n\n可挂入书目：《西西弗神话》《苏菲的世界》《浮士德》《洞穴奇案》《刀锋》《月亮与六便士》等。",
    tags: ["哲学思辨", "孤独与自由", "认知与逻辑"],
    links: ["z_starter_5", "z_starter_3"],
    sourceNoteIds: [],
    sourceBook: "预制主题父卡",
    createdAt: "2026-12-17",
    updatedAt: "2026-12-17"
  },
  {
    id: "z_starter_4a",
    code: "4a",
    parentCode: "4",
    title: "自由不是随心所欲，而是在看清限制后依然清醒地做出选择",
    body: "无论是存在主义的「反抗荒诞」，还是现实里的价值权衡，人无法逃避选择的责任，但也正是在选择中确立了自己是谁。",
    tags: ["哲学思辨", "孤独与自由"],
    links: ["z_starter_5a"],
    sourceNoteIds: [],
    sourceBook: "预制示例子卡",
    createdAt: "2026-12-17",
    updatedAt: "2026-12-17"
  },
  {
    id: "z_starter_5",
    code: "5",
    parentCode: "",
    title: "文学人性、历史规律与社会结构（父卡）",
    body: "【本主题核心问题】个体命运如何被历史洪流与社会结构塑造？文学作品揭示了哪些共通的人性幽微？\n\n可挂入书目：《银、剑、石》《约翰·克里斯朵夫》《麦田里的守望者》《伊甸之东》《布鲁克林有棵树》等。",
    tags: ["文学与人性", "历史与社会"],
    links: ["z_starter_4"],
    sourceNoteIds: [],
    sourceBook: "预制主题父卡",
    createdAt: "2026-12-17",
    updatedAt: "2026-12-17"
  },
  {
    id: "z_starter_5a",
    code: "5a",
    parentCode: "5",
    title: "读历史看结构与周期，读文学看人在夹缝里的尊严与挣扎",
    body: "宏大历史解释群体为何反复陷入相似困局，而伟大文学让我们在具体人物的脆弱、执着与善意中理解人性的复杂。",
    tags: ["文学与人性", "历史与社会"],
    links: ["z_starter_4a"],
    sourceNoteIds: [],
    sourceBook: "预制示例子卡",
    createdAt: "2026-12-17",
    updatedAt: "2026-12-17"
  }
];

const STARTER_MOC_CARDS = [
  {
    id: "moc_starter_1",
    title: "内在秩序：情绪疗愈与自我掌控",
    desc: "从「觉察情绪与执念」到「理解欲望机制与行动阻力」，梳理如何让自己内心更稳、更有能量。",
    cardIds: ["z_starter_1", "z_starter_1a", "z_starter_3", "z_starter_3a"],
    updatedAt: "2026-12-17"
  },
  {
    id: "moc_starter_2",
    title: "关系与爱：共情、边界与独立",
    desc: "围绕亲密关系、他人理解与自我成长的跨书思考脉络。",
    cardIds: ["z_starter_2", "z_starter_2a", "z_starter_1"],
    updatedAt: "2026-12-17"
  },
  {
    id: "moc_starter_3",
    title: "生命意义：哲学思辨与文学人性",
    desc: "把哲学里的自由与意义追问，和文学、历史中的人性样本放在一起对照阅读。",
    cardIds: ["z_starter_4", "z_starter_4a", "z_starter_5", "z_starter_5a"],
    updatedAt: "2026-12-17"
  }
];

// --- 文献卡「已提炼 / 已关联」标记 ---
function getLinkedZettelsForNote(noteId) {
  return zettelCards.filter((z) => (z.sourceNoteIds || []).includes(noteId) || (z.links || []).includes(noteId));
}

function renderNoteLinkedBadgeHtml(noteId) {
  const linked = getLinkedZettelsForNote(noteId);
  if (!linked.length) return "";
  const first = linked[0];
  return `<span class="linked-status-pill" onclick="event.stopPropagation();openCardPreview('zettel', '${escAttr(first.id)}', true)" title="点击浮窗预览已关联的永久卡">🧬 已关联 ${linked.length}</span>`;
}

// --- 任意页面「＋ 随手记闪念 / 建父卡」 ---
let qcMode = "fleeting";
let qcTags = [];
let qcTagsExpanded = false;
let qcInitialSnap = "";

function getQcModalSnapshot() {
  return JSON.stringify({
    mode: qcMode,
    title: document.getElementById("qcTitleInput")?.value || "",
    body: document.getElementById("qcBodyInput")?.value || "",
    parent: document.getElementById("qcParentSelect")?.value || "",
    tags: [...qcTags]
  });
}

function openQuickCaptureModal() {
  qcMode = "fleeting";
  qcTags = [];
  qcTagsExpanded = false;
  document.getElementById("qcTitleInput").value = "";
  document.getElementById("qcBodyInput").value = "";
  const pHidden = document.getElementById("qcParentSelect");
  if (pHidden) pHidden.value = "";
  setQuickCaptureMode("fleeting");
  renderQcTagPicker();
  qcInitialSnap = getQcModalSnapshot();
  document.getElementById("quickCaptureModal").classList.remove("hidden");
  pushNavState({ tab: currentTabName, view: "modal-quick-capture" });
}

function closeQuickCaptureModal(force = false) {
  const isDirty = !force && qcInitialSnap && getQcModalSnapshot() !== qcInitialSnap;
  if (isDirty) {
    const t = (document.getElementById("qcTitleInput")?.value || "").trim();
    const b = (document.getElementById("qcBodyInput")?.value || "").trim();
    if (t || b) {
      if (appPrefs.autoSaveOnClose) {
        submitQuickCapture();
        return;
      }
      openConfirmModal(
        "未保存的闪念/观点",
        "当前输入框里还有未保存的内容，关闭前要保存吗？",
        () => { submitQuickCapture(); },
        "保存并关闭",
        "放弃关闭",
        () => { closeQuickCaptureModal(true); }
      );
      return;
    }
  }
  qcInitialSnap = "";
  document.getElementById("quickCaptureModal").classList.add("hidden");
}

let qcCardKind = "insight";
function setQcCardKind(kind) {
  qcCardKind = kind === "concept" ? "concept" : "insight";
  document.getElementById("qcKindInsightBtn")?.classList.toggle("active", qcCardKind === "insight");
  document.getElementById("qcKindConceptBtn")?.classList.toggle("active", qcCardKind === "concept");
  const hint = document.getElementById("qcKindHint");
  if (hint) hint.textContent = qcCardKind === "concept" ? "概念卡：作为公共地基供观点卡「⬆️ 溯源」引用" : "观点卡：自动分配下一个自然流水号";
}

function setQuickCaptureMode(mode) {
  if (mode === "permanent" || mode === "parent") {
    // P1-3: 「直接建永久卡」直接带上已输入的文字/标签打开完整永久卡编辑器（支持双链与来源书目，告别半残表单）
    const curTitle = (document.getElementById("qcTitleInput")?.value || "").trim();
    const curBody = (document.getElementById("qcBodyInput")?.value || "").trim();
    const curTags = [...(qcTags || [])];
    closeQuickCaptureModal(true);
    openZettelModal("", "");
    if (curTitle) document.getElementById("zettelTitleInput").value = curTitle;
    if (curBody) document.getElementById("zettelBodyInput").value = curBody;
    if (curTags.length) {
      draftZettelTags = [...curTags];
      renderZettelTagPicker();
    }
    zettelInitialSnap = getZettelModalSnapshot();
    resetZettelModalScroll();
    return;
  }
  qcMode = "fleeting";
  document.getElementById("qcModeFleetingBtn")?.classList.toggle("active", true);
  document.getElementById("qcModeParentBtn")?.classList.toggle("active", false);
  document.getElementById("qcKindRow")?.classList.add("hidden");
  const hintLbl = document.getElementById("qcHintLabel");
  if (hintLbl) hintLbl.textContent = "将保存到「永久卡片盒 → 草稿箱」，有空再整理";
  const subBtn = document.getElementById("qcSubmitBtn");
  if (subBtn) subBtn.textContent = "💾 存入草稿箱";
}

function applyQuickTemplate(type) {
  const ta = document.getElementById("qcBodyInput");
  if (!ta) return;
  let tpl = "";
  if (type === "idea") {
    tpl = "【核心判断】\n【触发场景】\n【我的解释】";
  } else if (type === "question") {
    tpl = "【我想弄清的问题】\n【目前的猜想】\n【待寻找的线索】";
  } else if (type === "concept" || type === "parent") {
    setQuickCaptureMode("permanent");
    setQcCardKind("concept");
    tpl = "【概念定义】它到底是什么？\n【核心特征】\n【常见误区】";
  }
  if (tpl) {
    ta.value = ta.value.trim() ? `${ta.value.trim()}\n\n${tpl}` : tpl;
  }
  ta.focus();
}

function renderQcTagPicker() {
  const row = document.getElementById("qcTagsRow");
  if (!row) return;
  const all = getAllAvailableTags();
  const vis = qcTagsExpanded ? all : all.slice(0, TAG_COLLAPSE_LIMIT);
  const hid = all.length - vis.length;
  row.innerHTML = vis.map((t) => {
    const active = qcTags.includes(t) ? "active" : "";
    return `<button type="button" class="tag-btn ${active}" onclick="toggleQcTag('${encodeURIComponent(t)}')">${escapeHtml(t)}</button>`;
  }).join("") + (hid > 0 || qcTagsExpanded
    ? `<button type="button" class="tag-toggle-btn" onclick="qcTagsExpanded=!qcTagsExpanded;renderQcTagPicker();">${qcTagsExpanded ? "收起 ▲" : `+${hid} 更多 ▼`}</button>`
    : "");
}

function toggleQcTag(enc) {
  const t = decodeURIComponent(enc);
  const i = qcTags.indexOf(t);
  if (i === -1) qcTags.push(t); else qcTags.splice(i, 1);
  renderQcTagPicker();
}

function submitQuickCapture() {
  const title = document.getElementById("qcTitleInput").value.trim();
  const body = document.getElementById("qcBodyInput").value.trim();
  if (!title && !body) {
    showToast("请先输入一点想法或标题哦");
    return;
  }
  if (qcMode === "fleeting") {
    const nowStr = new Date().toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
    zettelDrafts.unshift({
      id: `draft_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      code: "",
      parentCode: "",
      title,
      body,
      tags: [...qcTags],
      links: [],
      sourceNoteId: "",
      updatedAt: nowStr
    });
    saveDraftsOnly();
    updateZettelDraftBadge();
    renderZettelDraftsDrawer();
    closeQuickCaptureModal(true);
    showToast("闪念已存入草稿箱 💡");
  } else {
    const code = generateNextZettelCode();
    const nowTs = nowStamp();
    const newId = `z_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    zettelCards.push({
      id: newId,
      code,
      parentCode: "",
      cardKind: qcCardKind,
      title: title || body.slice(0, 18),
      body,
      tags: [...qcTags],
      links: [],
      linkReasons: {},
      sourceNoteIds: [],
      sourceBook: qcCardKind === "concept" ? "核心概念词条" : "自建观点卡",
      createdAt: nowTs,
      updatedAt: nowTs
    });
    saveZettelsOnly();
    recordHabitAction("zettel", newId, 1);
    refreshAllCardViews();
    closeQuickCaptureModal(true);
    showToast(`已创建${qcCardKind === "concept" ? "概念卡" : "永久卡"} [#${code}]`);
    openCardPreview("zettel", newId, true);
  }
}

// --- 📎 文献卡一键挂入已有永久卡（接入本地 AI 语义 + 中文分词，存入 sourceNoteIds + linkReasons 不污染正文） ---
let attachingNoteId = "";
let attachNoteSelectedRel = "EVIDENCE";

function toggleAttachNoteRel(relKey) {
  attachNoteSelectedRel = attachNoteSelectedRel === relKey ? "" : relKey;
  document.querySelectorAll("#attachNoteRelChips .note-rel-chip").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.rel === attachNoteSelectedRel);
  });
  const inp = document.getElementById("attachNoteComment");
  if (inp) {
    const meta = attachNoteSelectedRel ? NOTE_LINK_RELATIONS[attachNoteSelectedRel] : null;
    inp.placeholder = meta ? meta.placeholder : "可选：补一句具体理由（存为来源关联理由，绝不污染原卡正文）...";
  }
}

function openAttachZettelModal(encodedNoteId) {
  const noteId = decodeURIComponent(encodedNoteId);
  const n = notes.find((x) => x.id === noteId);
  if (!n) return;
  attachingNoteId = noteId;
  attachNoteSelectedRel = "EVIDENCE";
  document.getElementById("attachNotePreview").textContent = `待挂载书摘：《${n.book}》— ${n.quote.slice(0, 110)}${n.quote.length > 110 ? "…" : ""}`;
  document.getElementById("attachNoteComment").value = "";
  document.getElementById("attachZettelSearch").value = "";
  document.querySelectorAll("#attachNoteRelChips .note-rel-chip").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.rel === attachNoteSelectedRel);
  });
  renderAttachZettelList();
  if (typeof renderCloudAiAttachBar === "function") renderCloudAiAttachBar();
  document.getElementById("attachZettelModal").classList.remove("hidden");
  pushNavState({ tab: currentTabName, view: "modal-attach-zettel" });
  if (typeof autoLoadCloudAiForAttachNote === "function") autoLoadCloudAiForAttachNote();
}

function closeAttachZettelModal() {
  document.getElementById("attachZettelModal").classList.add("hidden");
  attachingNoteId = "";
}

function createNewZettelFromAttach() {
  const nid = attachingNoteId;
  closeAttachZettelModal();
  if (nid) openZettelFromNote(escAttr(nid));
}

function scoreZettelForNote(z, note) {
  let score = 0;
  const reasons = [];

  // 1. 断网或云端不可用时才融合本地 AI 语义向量相似度（在线走高速云端模型，省去本地重复扫描）
  const useLocalVec = !(typeof shouldSuppressLocalAiUi === "function" && shouldSuppressLocalAiUi("attach"));
  if (useLocalVec && typeof getSemanticZettelMatchesForNote === "function") {
    const semHits = getSemanticZettelMatchesForNote(note, 8);
    const hit = semHits.find((h) => h.card && h.card.id === z.id);
    if (hit) {
      score += Math.round(hit.sim * 26);
      reasons.push(hit.reason);
    }
  }

  // 1.5 隐形 AI 领域与隐性概念词匹配 + 预制挂靠建议（A 方案 0ms 置顶）
  const nEdit = noteEdits[note.id] || {};
  const presetAttach = Array.isArray(nEdit.aiAttachHints) ? nEdit.aiAttachHints.find((h) => h && h.id === z.id) : null;
  if (presetAttach) {
    score += 36;
    const relIcon = presetAttach.rel === "CRITIQUE" ? "⚡" : (presetAttach.rel === "SPARK" ? "💡" : "📊");
    reasons.unshift(`⚡ 预制推荐 ${relIcon} ${presetAttach.reason || ""}`.trim());
  }
  const nAiDomsLow = new Set((nEdit.aiDomains || []).map((d) => String(d).toLowerCase()));
  const nAiKwsLow = new Set((nEdit.aiKeywords || []).map((k) => String(k).toLowerCase()));
  const zSharedAiKws = (z.aiKeywords || []).filter((k) => nAiKwsLow.has(String(k).toLowerCase()));
  if (zSharedAiKws.length) {
    score += Math.min(26, zSharedAiKws.length * 10);
    reasons.push(`概念「${zSharedAiKws[0]}」`);
  }
  const zSharedAiDoms = (z.aiDomains || []).filter((d) => nAiDomsLow.has(String(d).toLowerCase()));
  if (zSharedAiDoms.length) {
    score += Math.min(18, zSharedAiDoms.length * 7);
    if (!zSharedAiKws.length) reasons.push(`领域「${zSharedAiDoms[0]}」`);
  }

  // 2. 中文分词关键词重合（过滤高频虚词/泛化词，避免“让我/在世/人性”等误报噪音）
  const noteText = `${note.quote || ""} ${note.thought || ""} ${note.chapter || ""}`;
  const zText = `${z.title || ""} ${z.body || ""} ${(z.tags || []).join(" ")}`;
  const zLow = zText.toLowerCase();
  const genericStop = new Set(["让我", "在世", "世界", "生活", "人生", "时候", "东西", "事情", "别人", "他人", "人们", "人类", "方式", "一种", "这样", "那样", "可以", "可能", "其实", "真正", "非常", "总是", "往往", "因为", "所以", "如果", "但是", "还是", "或者", "已经", "开始", "之后", "之前", "里面", "外面", "现在", "以后", "过去", "未来", "知道", "明白", "感觉", "觉得", "看到", "听到", "想到", "成为", "带来", "产生", "造成", "导致", "需要", "应该", "必须"]);
  const noteKws = typeof _extractChineseKeywords === "function" ? _extractChineseKeywords(noteText) : [];
  const hitKws = noteKws.filter((k) => k.length >= 2 && !genericStop.has(k) && !UNLINKED_STOP_WORDS.has(k) && zLow.includes(k.toLowerCase()));
  if (hitKws.length >= 2 || hitKws.some((k) => k.length >= 3)) {
    score += Math.min(18, hitKws.length * 4);
    reasons.push(`关键词「${hitKws.slice(0, 2).join("/")}」`);
  }

  // 3. 主题词与同书匹配
  const sharedConcepts = THEME_CONCEPTS.filter((w) => noteText.includes(w) && zText.includes(w));
  if (sharedConcepts.length) {
    score += sharedConcepts.length * 4;
    if (!reasons.length) reasons.push(`同主题【${sharedConcepts[0]}】`);
  }
  const cleanBook = String(note.book || "").split("（")[0].split("：")[0];
  if (cleanBook && (z.sourceBook === note.book || zText.includes(cleanBook))) {
    score += 5;
    reasons.push("同书相关");
  }

  return { score, reason: reasons.slice(0, 2).join(" · ") };
}

function renderAttachZettelList() {
  const box = document.getElementById("attachZettelList");
  const n = notes.find((x) => x.id === attachingNoteId);
  if (!box || !n) return;
  const kw = (document.getElementById("attachZettelSearch")?.value || "").trim().toLowerCase();
  const tokens = kw ? kw.split(/\s+/).filter(Boolean) : [];

  if (!zettelCards.length) {
    box.innerHTML = `<div class="muted" style="padding:8px;">还没有永久卡片，点左下角直接新建一张吧。</div>`;
    return;
  }

  let items = zettelCards.map((z) => {
    const already = (z.sourceNoteIds || []).includes(n.id) || (z.links || []).includes(n.id);
    const { score, reason } = scoreZettelForNote(z, n);
    return { z, already, score, reason };
  });

  if (tokens.length) {
    items = items.filter(({ z }) => tokens.every((tk) => `${z.code} ${z.title || ""} ${z.body || ""} ${(z.tags || []).join(" ")}`.toLowerCase().includes(tk)));
  }

  items.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return compareZettelCodes(a.z.code, b.z.code);
  });

  if (!items.length) {
    box.innerHTML = `<div class="muted" style="padding:8px;">没有匹配的永久卡，可以点左下角直接新建一张。</div>`;
    return;
  }

  box.innerHTML = items.map(({ z, already, score, reason }) => `
    <button type="button" class="attach-opt ${already ? "already" : (score > 0 ? "recommended" : "")}"
      onclick="confirmAttachNoteToZettel('${escAttr(z.id)}')">
      <div class="between" style="width:100%; gap:6px;">
        <span style="font-weight:700; font-size:13px;">
          <span class="zettel-code-badge">${highlightText(z.code, tokens)}</span>${z.cardKind === "concept" ? "📘 " : ""}${highlightText(z.title || "未命名观点", tokens)}
        </span>
        <span style="font-size:11px; flex-shrink:0; color:${already ? "#6b7280" : "#4f46e5"}; font-weight:600;">
          ${already ? "✅ 已挂入" : (score > 0 ? `✨ 推荐 · ${escapeHtml(reason)}` : "点此挂入")}
        </span>
      </div>
      ${z.body ? `<div class="muted" style="font-size:12px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; width:100%;">${highlightText(z.body.slice(0, 68), tokens)}</div>` : ""}
    </button>
  `).join("");
}

function confirmAttachNoteToZettel(rawZId) {
  const zId = zettelCards.some((c) => c.id === rawZId) ? rawZId : safeDecodeAttr(rawZId);
  const z = zettelCards.find((c) => c.id === zId);
  const n = notes.find((x) => x.id === attachingNoteId);
  if (!z || !n) return;
  z.sourceNoteIds = Array.isArray(z.sourceNoteIds) ? z.sourceNoteIds : [];
  z.links = Array.isArray(z.links) ? z.links : [];
  const already = z.sourceNoteIds.includes(n.id) || z.links.includes(n.id);
  if (!z.sourceNoteIds.includes(n.id)) z.sourceNoteIds.push(n.id);
  // 书摘挂入永久卡时，自动静默同步书摘的隐形学科/领域与概念词到目标永久卡
  syncHiddenMetaFromNoteToZettelCard(z, n.id);

  // 统一把书摘关系标签与备注写入 linkReasons，不再粗暴污染原卡正文 z.body
  const comment = (document.getElementById("attachNoteComment")?.value || "").trim();
  const formattedReason = formatLinkReason(attachNoteSelectedRel, comment, true);
  if (formattedReason) {
    z.linkReasons = z.linkReasons || {};
    z.linkReasons[n.id] = formattedReason;
  }
  z.updatedAt = nowStamp();

  saveZettelsOnly();
  recordHabitAction("note", n.id);
  if (!already) recordHabitAction("link", `${z.id}_${n.id}`, 1);
  closeAttachZettelModal();
  refreshAllCardViews();
  showToast(already ? `已更新挂入到 [${z.code}]` : `已挂入永久卡 [${z.code}] ${z.title || ""} 📎`);
}

// --- 笔记整理本汇总与导出 ---
function getOrganizedNotes() {
  const linkedSet = new Set();
  zettelCards.forEach((z) => {
    (z.sourceNoteIds || []).forEach((id) => linkedSet.add(id));
    (z.links || []).forEach((id) => linkedSet.add(id));
  });
  return notes.filter((n) => {
    if (isNoteMuted(n.id)) return false;
    const e = noteEdits[n.id];
    const hasEdit = !!(e && ((e.tags && e.tags.length > 0) || (e.extra && e.extra.trim() !== "")));
    return hasEdit || linkedSet.has(n.id);
  });
}

function updateVaultOverviewCount() {
  const el = document.getElementById("vaultCount");
  if (!el) return;
  const orgCount = getOrganizedNotes().length;
  el.textContent = `永久卡 ${zettelCards.length} · 主题索引 ${mocCards.length} · 已整理书摘 ${orgCount}`;
}

function selectLitTagFilter(val) {
  let decoded = val || "ALL";
  try { decoded = decodeURIComponent(decoded); } catch (_) {}
  const sel = document.getElementById("vaultTagFilter");
  if (sel) sel.value = decoded || "ALL";
  renderVault();
}

function toggleLitSortDrawer() {
  const drawer = document.getElementById("litSortDrawer");
  const btn = document.getElementById("litSortToggleBtn");
  if (!drawer) return;
  const opening = drawer.classList.contains("hidden");
  drawer.classList.toggle("hidden", !opening);
  if (btn) btn.setAttribute("aria-expanded", opening ? "true" : "false");
}

function renderLitFilterStrip(allOrg, tagFilter) {
  const strip = document.getElementById("litFilterStrip");
  const sel = document.getElementById("vaultTagFilter");
  if (!strip || !sel) return;
  const pendingCount = allOrg.filter(isNotePendingConvert).length;
  const linkedCount = allOrg.filter((n) => getLinkedZettelsForNote(n.id).length > 0).length;
  const noteOnlyCount = allOrg.filter((n) => !!(noteEdits[n.id]?.extra)).length;

  const options = Array.from(sel.options)
    .filter((o) => o.value !== "ALL") // 按修改单 #6 移除「全部」胶囊，聚焦待转化/已关联与用途标签
    .map((o) => {
      const val = o.value;
      let label = o.textContent.trim();
      let cnt = null;
      let extraCls = "";
      if (val === "PENDING_CONVERT") {
        label = "⏳ 待转化";
        cnt = pendingCount;
        if (pendingCount > 0 && tagFilter !== val) extraCls = "pending-hl";
      } else if (val === "ZETTEL_LINKED") {
        label = "🧬 已关联";
        cnt = linkedCount;
      } else if (val === "NOTE_ONLY") {
        label = "✍️ 仅备注";
        cnt = noteOnlyCount;
      } else {
        cnt = allOrg.filter((n) => ((noteEdits[n.id]?.tags) || []).includes(val)).length;
      }
      return { val, label, cnt, extraCls };
    });

  strip.innerHTML = options.map((it) => {
    const active = tagFilter === it.val;
    const countTxt = it.cnt !== null ? ` ${it.cnt}` : "";
    return `<button type="button" class="lit-chip ${active ? "active" : it.extraCls}" onclick="selectLitTagFilter('${escAttr(it.val)}')" aria-pressed="${active ? "true" : "false"}">${escapeHtml(it.label)}${countTxt}</button>`;
  }).join("");
}

function renderVault() {
  updateZettelBadge();
  updateMocBadge();
  updateVaultOverviewCount();
  if (currentVaultMode === "zettel") renderZettelBox();
  if (currentVaultMode === "moc") renderMocBox();

  const tagSel = document.getElementById("vaultTagFilter");
  let tagFilter = tagSel ? tagSel.value : "PENDING_CONVERT";
  if (!tagFilter || tagFilter === "ALL") {
    tagFilter = "PENDING_CONVERT";
    if (tagSel) tagSel.value = tagFilter;
  }
  const keyword = document.getElementById("vaultSearch").value.trim().toLowerCase();
  const allOrg = getOrganizedNotes();

  renderLitFilterStrip(allOrg, tagFilter);
  renderSortBar("litSortBar", "lit", [
    { field: "updatedAt", label: "编辑时间", defaultDir: "desc" },
    { field: "createdAt", label: "创建时间", defaultDir: "desc" },
    { field: "book", label: "书名", defaultDir: "asc" }
  ]);
  const lSort = (appPrefs.sorts && appPrefs.sorts.lit) || { field: "updatedAt", dir: "desc" };
  const lMul = lSort.dir === "asc" ? 1 : -1;
  const litSortBtn = document.getElementById("litSortToggleBtn");
  if (litSortBtn) {
    const labelMap = { updatedAt: "编辑时间", createdAt: "创建时间", book: "书名" };
    litSortBtn.innerHTML = renderSortTriggerHtml(labelMap[lSort.field] || "排序", lSort.dir);
  }

  const isPendingConvert = isNotePendingConvert;
  const pendingBanner = document.getElementById("vaultPendingBanner");
  if (pendingBanner) {
    pendingBanner.classList.add("hidden");
    pendingBanner.replaceChildren();
  }

  const filtered = allOrg.filter((n) => {
    const e = noteEdits[n.id] || { tags: [], extra: "" };
    const linked = getLinkedZettelsForNote(n.id).length > 0;
    if (tagFilter === "PENDING_CONVERT" && !isPendingConvert(n)) return false;
    if (tagFilter === "ZETTEL_LINKED" && !linked) return false;
    if (tagFilter === "NOTE_ONLY" && !e.extra) return false;
    if (tagFilter !== "ALL" && tagFilter !== "PENDING_CONVERT" && tagFilter !== "NOTE_ONLY" && tagFilter !== "ZETTEL_LINKED" && !(e.tags || []).includes(tagFilter)) return false;
    if (keyword) {
      const hay = `${n.book} ${n.quote} ${n.thought} ${e.extra}`.toLowerCase();
      if (!hay.includes(keyword)) return false;
    }
    return true;
  }).sort((a, b) => {
    if (tagFilter === "PENDING_CONVERT") {
      const topFunnel = (getVisiblePurposeTags().find((t) => !t.mute) || {}).name || "洞察/观点";
      const aPri = (noteEdits[a.id]?.tags || []).includes(topFunnel) ? 1 : 0;
      const bPri = (noteEdits[b.id]?.tags || []).includes(topFunnel) ? 1 : 0;
      if (aPri !== bPri) return bPri - aPri;
    }
    if (lSort.field === "book") return lMul * (a.book || "").localeCompare(b.book || "", "zh-CN");
    if (lSort.field === "createdAt") return lMul * ((a.createdAt || "").localeCompare(b.createdAt || ""));
    return lMul * ((a.updatedAt || "").localeCompare(b.updatedAt || ""));
  });

  const container = document.getElementById("vaultList");
  container.replaceChildren();

  if (filtered.length === 0) {
    container.innerHTML = `<div class="muted" style="text-align: center; padding: 20px 8px;">暂无匹配的已整理书摘，去「随机回顾」将书摘挂入永久卡、打标签或写备注后会自动归集到这里。</div>`;
    return;
  }

  const shouldFoldActions = tagFilter !== "PENDING_CONVERT";
  filtered.forEach((n) => {
    const e = noteEdits[n.id] || { tags: [], extra: "" };
    const div = document.createElement("div");
    div.className = shouldFoldActions ? "organized-item note-card-collapsible" : "organized-item";
    div.dataset.dblAction = "note-edit";
    div.dataset.dblId = escAttr(n.id);
    if (shouldFoldActions) {
      div.onclick = (ev) => {
        if (ev.target && ev.target.closest("button, a, input, textarea, .zettel-link-pill, .expand-toggle-btn")) return;
        div.classList.toggle("is-actions-open");
      };
    }
    const tagsHtml = (e.tags || []).map((t) => `<span class="tag-btn active">${escapeHtml(t)}</span>`).join(" ");
    const linkedBadge = renderNoteLinkedBadgeHtml(n.id);
    div.innerHTML = `
      <div class="lit-card-head">
        <span class="lit-card-source">📖 ${escapeHtml(formatNoteSource(n))}</span>
        <div class="lit-card-badges">
          ${linkedBadge}
          ${tagsHtml}
          ${typeof renderNoteTtsButtonHtml === "function" ? renderNoteTtsButtonHtml(n.id) : ""}
        </div>
      </div>
      <div class="quote-box" style="margin:8px 0;">${escapeHtml(n.quote)}</div>
      ${n.thought ? `<div class="thought-box">💭 当时想法${n.thoughtCreatedAt ? `<span class="thought-time-badge">🕒 ${escapeHtml(n.thoughtCreatedAt)}</span>` : ""}：${escapeHtml(n.thought)}</div>` : ""}
      ${e.extra ? `<div class="muted" style="color:#1d4ed8; font-size:13px; margin-bottom:6px;">✍️ 整理备注：${escapeHtml(e.extra)}</div>` : ""}
      <div class="card-time-meta">
        ${n.createdAt ? `<span>🕒 划线 ${escapeHtml(n.createdAt)}</span>` : ""}
        ${n.thoughtCreatedAt && n.thoughtCreatedAt !== n.createdAt ? `<span>💭 想法 ${escapeHtml(n.thoughtCreatedAt)}</span>` : ""}
        ${n.updatedAt && n.updatedAt !== n.createdAt && n.updatedAt !== n.thoughtCreatedAt ? `<span>编辑 ${escapeHtml(n.updatedAt)}</span>` : ""}
        ${shouldFoldActions ? `<span class="note-card-fold-hint">点卡片展开操作 ▾</span>` : ""}
      </div>
      <div class="review-slide-footer">
        <button type="button" class="review-act-primary" onclick="openZettelFromNote('${escAttr(n.id)}')">🧬 提炼永久卡</button>
        <button type="button" class="review-act-secondary" onclick="openAttachZettelModal('${escAttr(n.id)}')">📎 挂入</button>
        <button type="button" class="review-act-danger" onclick="deleteNoteById('${escAttr(n.id)}')" title="删除书摘" aria-label="删除书摘">🗑️</button>
      </div>
    `;
    container.appendChild(div);
  });
}

// --- 纯前端零依赖 UTF-8 ZIP 打包器（Store 模式 + IEEE CRC32，兼容 Windows/macOS/Android/Obsidian） ---
const _CRC32_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();

function _crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) c = _CRC32_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function buildZipBlob(entries) {
  const enc = new TextEncoder();
  const now = new Date();
  const dosTime = ((now.getHours() & 31) << 11) | ((now.getMinutes() & 63) << 5) | ((now.getSeconds() >> 1) & 31);
  const dosDate = (((Math.max(1980, now.getFullYear()) - 1980) & 127) << 9) | (((now.getMonth() + 1) & 15) << 5) | (now.getDate() & 31);

  const localParts = [];
  const centralParts = [];
  let offset = 0;

  entries.forEach(({ path: rawPath, content }) => {
    const nameBytes = enc.encode(rawPath);
    const dataBytes = content instanceof Uint8Array ? content : enc.encode(String(content ?? ""));
    const crc = _crc32(dataBytes);
    const size = dataBytes.length;

    const lh = new ArrayBuffer(30);
    const lv = new DataView(lh);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); // UTF-8 flag
    lv.setUint16(8, 0, true);      // Store
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    localParts.push(new Uint8Array(lh), nameBytes, dataBytes);

    const ch = new ArrayBuffer(46);
    const cv = new DataView(ch);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    centralParts.push(new Uint8Array(ch), nameBytes);

    offset += 30 + nameBytes.length + size;
  });

  const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
  const eocd = new ArrayBuffer(22);
  const ev = new DataView(eocd);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  return new Blob([...localParts, ...centralParts, new Uint8Array(eocd)], { type: "application/zip" });
}

function sanitizeObsidianName(raw, fallback = "未命名") {
  const cleaned = String(raw || "")
    .replace(/[\/:*?"<>|#^\[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+|\.+$/g, "")
    .slice(0, 60);
  return cleaned || fallback;
}

function yamlQuote(val) {
  return `"${String(val || "").replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, " ")}"`;
}

function makeBlockAnchor(noteId) {
  const clean = String(noteId || "").replace(/[^a-zA-Z0-9]/g, "");
  return "n" + (clean.slice(-8) || "0001");
}

function exportZettelKnowledgeBaseMd() {
  if (!zettelCards.length && !mocCards.length && !getOrganizedNotes().length) {
    showToast("知识库还是空的，先整理几条书摘或创建永久卡吧");
    return;
  }
  const today = new Date().toISOString().slice(0, 10);
  const todayCompact = today.replace(/-/g, "");
  const sortedZ = zettelCards.toSorted((a, b) => compareZettelCodes(a.code, b.code));
  const zById = new Map(zettelCards.map((c) => [c.id, c]));
  const zByCode = new Map(zettelCards.map((c) => [c.code, c]));
  const nById = new Map(notes.map((n) => [n.id, n]));

  // 为所有文件生成唯一且安全的 Obsidian 文件名（保证文件名与 [[双链]] 100% 一致）
  const zStemById = new Map();
  const usedZStems = new Set();
  sortedZ.forEach((z) => {
    let base = sanitizeObsidianName(`${z.code} ${z.title || "未命名观点"}`, z.code || "永久卡");
    let stem = base;
    let k = 2;
    while (usedZStems.has(stem)) { stem = `${base}_${k++}`; }
    usedZStems.add(stem);
    zStemById.set(z.id, stem);
  });

  const mocStemById = new Map();
  const usedMocStems = new Set();
  mocCards.forEach((m) => {
    let base = sanitizeObsidianName(m.title, "主题索引");
    let stem = base;
    let k = 2;
    while (usedMocStems.has(stem)) { stem = `${base}_${k++}`; }
    usedMocStems.add(stem);
    mocStemById.set(m.id, stem);
  });

  // 收集需要导出的文献书摘（所有已整理非静音书摘 + 被永久卡/MOC引用的非静音书摘）
  const exportNoteSet = new Set(getOrganizedNotes().map((n) => n.id));
  sortedZ.forEach((z) => {
    (z.sourceNoteIds || []).forEach((id) => { if (!isNoteMuted(id)) exportNoteSet.add(id); });
    (z.links || []).forEach((id) => { if (nById.has(id) && !isNoteMuted(id)) exportNoteSet.add(id); });
  });
  mocCards.forEach((m) => {
    (m.cardIds || []).forEach((id) => { if (nById.has(id) && !isNoteMuted(id)) exportNoteSet.add(id); });
  });

  const notesByBook = new Map();
  Array.from(exportNoteSet).forEach((nid) => {
    const n = nById.get(nid);
    if (!n) return;
    const bk = n.book || "未归类书目";
    if (!notesByBook.has(bk)) notesByBook.set(bk, []);
    notesByBook.get(bk).push(n);
  });

  const bookStemByTitle = new Map();
  const usedBookStems = new Set();
  Array.from(notesByBook.keys()).sort((a, b) => a.localeCompare(b, "zh-CN")).forEach((bk) => {
    let base = sanitizeObsidianName(bk, "文献笔记");
    let stem = base;
    let k = 2;
    while (usedBookStems.has(stem)) { stem = `${base}_${k++}`; }
    usedBookStems.add(stem);
    bookStemByTitle.set(bk, stem);
  });

  const zipEntries = [];

  // 1. 01_主题索引(MOC)/
  mocCards.forEach((m) => {
    const stem = mocStemById.get(m.id);
    const validIds = (m.cardIds || []).filter((cid) => zById.has(cid) || nById.has(cid));
    const inSet = new Set(validIds);
    const childrenByParent = new Map();
    const topIds = [];
    validIds.forEach((cid) => {
      const z = zById.get(cid);
      if (z) {
        let cur = z.parentCode || "";
        const guard = new Set();
        let ancId = "";
        while (cur && !guard.has(cur)) {
          guard.add(cur);
          const anc = zByCode.get(cur);
          if (!anc) break;
          if (inSet.has(anc.id)) { ancId = anc.id; break; }
          cur = anc.parentCode || "";
        }
        if (ancId) {
          if (!childrenByParent.has(ancId)) childrenByParent.set(ancId, []);
          childrenByParent.get(ancId).push(z);
          return;
        }
      }
      topIds.push(cid);
    });

    const md = [
      "---",
      "type: moc",
      `updated: ${m.updatedAt || today}`,
      `card_count: ${validIds.length}`,
      "---",
      "",
      `# 🗺️ ${m.title}`,
      ""
    ];
    if (m.desc) md.push(`> ${m.desc.replace(/\r?\n/g, "\n> ")}`, "");
    md.push("## 知识脉络", "");
    topIds.forEach((cid, i) => {
      const z = zById.get(cid);
      if (z) {
        md.push(`${i + 1}. [[${zStemById.get(z.id)}]]`);
        const kids = childrenByParent.get(z.id) || [];
        kids.forEach((kz) => md.push(`   - [[${zStemById.get(kz.id)}]]`));
      } else {
        const n = nById.get(cid);
        if (n) {
          const bStem = bookStemByTitle.get(n.book || "未归类书目");
          const anchor = makeBlockAnchor(n.id);
          md.push(`${i + 1}. ${bStem ? `[[${bStem}#^${anchor}|《${n.book}》]]` : `《${n.book}》`}：${n.quote.slice(0, 60)}${n.quote.length > 60 ? "…" : ""}`);
        }
      }
    });
    zipEntries.push({ path: `01_主题索引(MOC)/${stem}.md`, content: md.join("\n") + "\n" });
  });

  // 2. 02_永久卡片盒/
  sortedZ.forEach((c) => {
    const stem = zStemById.get(c.id);
    const parent = c.parentCode ? zByCode.get(c.parentCode) : null;
    const children = sortedZ.filter((x) => x.parentCode === c.code);
    const outZ = (c.links || []).map((id) => zById.get(id)).filter(Boolean);
    const outN = (c.links || []).map((id) => nById.get(id)).filter(Boolean);
    const backs = sortedZ.filter((x) => x.id !== c.id && (x.links || []).includes(c.id));
    const inMocs = mocCards.filter((m) => (m.cardIds || []).includes(c.id));

    const md = [
      "---",
      `id: ${yamlQuote(c.code)}`,
      "type: zettel",
      ...(parent ? [`parent: ${yamlQuote("[[" + zStemById.get(parent.id) + "]]")}`] : []),
      ...(c.sourceBook ? [`source_book: ${yamlQuote(c.sourceBook)}`] : []),
      ...(c.tags && c.tags.length ? ["tags:", ...c.tags.map((t) => `  - ${sanitizeObsidianName(t, "标签").replace(/\s+/g, "_")}`)] : []),
      "aliases:",
      `  - ${yamlQuote(c.code)}`,
      `created: ${c.createdAt || today}`,
      `updated: ${c.updatedAt || today}`,
      "---",
      "",
      `# ${c.code} ${c.title || "未命名观点"}`,
      ""
    ];
    if (c.body) md.push(c.body, "");

    const relLines = [];
    if (parent) relLines.push(`- **父卡**：[[${zStemById.get(parent.id)}]]`);
    if (children.length) relLines.push(`- **衍生子卡**：${children.map((ch) => `[[${zStemById.get(ch.id)}]]`).join("、")}`);
    if (outZ.length) relLines.push(`- **主动双链**：${outZ.map((tz) => `[[${zStemById.get(tz.id)}]]`).join("、")}`);
    if (backs.length) relLines.push(`- **反向引用**：${backs.map((bz) => `[[${zStemById.get(bz.id)}]]`).join("、")}`);
    if (inMocs.length) relLines.push(`- **所属主题索引**：${inMocs.map((m) => `[[${mocStemById.get(m.id)}]]`).join("、")}`);
    if (c.sourceBook) relLines.push(`- **来源书目**：《${c.sourceBook}》`);
    if (relLines.length) md.push("## 卡片脉络与双链", "", ...relLines, "");

    const srcIds = Array.from(new Set([...(c.sourceNoteIds || []), ...outN.map((n) => n.id)]));
    const srcNotes = srcIds.map((id) => nById.get(id)).filter(Boolean);
    if (srcNotes.length) {
      md.push("## 文献溯源", "");
      srcNotes.forEach((sn) => {
        const bStem = bookStemByTitle.get(sn.book || "未归类书目");
        const anchor = makeBlockAnchor(sn.id);
        const ref = bStem ? `[[${bStem}#^${anchor}|《${sn.book}》${sn.chapter ? " · " + sn.chapter : ""}]]` : `《${sn.book}》`;
        md.push(`- ${ref}`);
        md.push(`  > ${sn.quote.replace(/\r?\n/g, " ")}`);
      });
      md.push("");
    }

    zipEntries.push({ path: `02_永久卡片盒/${stem}.md`, content: md.join("\n") });
  });

  // 3. 03_关联文献书摘/
  notesByBook.forEach((bNotes, bk) => {
    const stem = bookStemByTitle.get(bk);
    const bookObj = books.find((b) => b.title === bk);
    const review = bookEdits[bk]?.review || "";
    const md = [
      "---",
      "type: literature",
      `book: ${yamlQuote(bk)}`,
      ...(bookObj?.author ? [`author: ${yamlQuote(bookObj.author)}`] : []),
      ...(bookObj?.status ? [`status: ${yamlQuote(bookObj.status)}`] : []),
      `updated: ${today}`,
      "---",
      "",
      `# 📚 《${bk}》`,
      ""
    ];
    if (review) {
      md.push("## 我的书评", "", review, "");
    }
    md.push("## 精选与关联书摘", "");
    bNotes.forEach((n) => {
      const ne = noteEdits[n.id] || { tags: [], extra: "" };
      const anchor = makeBlockAnchor(n.id);
      const tagStr = (ne.tags || []).filter((t) => t !== NOTE_MUTE_TAG).map((t) => `#${t.replace(/[\s/]+/g, "_")}`).join(" ");
      if (n.chapter) md.push(`### ${n.chapter}`);
      md.push(`> ${n.quote.replace(/\r?\n/g, "\n> ")} ^${anchor}`, "");
      if (tagStr) md.push(`- **用途标签**：${tagStr}`);
      if (n.thought) md.push(`- **当时想法**：${n.thought}`);
      if (ne.extra) md.push(`- **整理备注**：${ne.extra}`);
      const linkedZ = sortedZ.filter((z) => (z.sourceNoteIds || []).includes(n.id) || (z.links || []).includes(n.id));
      if (linkedZ.length) md.push(`- **关联永久卡**：${linkedZ.map((z) => `[[${zStemById.get(z.id)}]]`).join("、")}`);
      md.push("");
    });
    zipEntries.push({ path: `03_关联文献书摘/${stem}.md`, content: md.join("\n") });
  });

  // 4. 04_闪念草稿箱/
  (zettelDrafts || []).forEach((d, idx) => {
    const stem = sanitizeObsidianName(d.title || `草稿_${idx + 1}`, `草稿_${idx + 1}`);
    const md = [
      "---",
      "type: draft",
      `saved_at: ${new Date(d.savedAt || Date.now()).toISOString().slice(0, 10)}`,
      "---",
      "",
      `# 📝 ${d.title || "未命名闪念草稿"}`,
      "",
      d.body || "",
      ""
    ];
    zipEntries.push({ path: `04_闪念草稿箱/${stem}.md`, content: md.join("\n") });
  });

  // 5. 00_首页与总览.md
  const trunkZ = sortedZ.filter((z) => !z.parentCode);
  const homeMd = [
    "---",
    "type: home",
    `exported_at: ${today}`,
    "---",
    "",
    "# 🧬 我的卢曼卡片知识库（Obsidian 仓库）",
    "",
    `> 导出日期：${today} · 永久卡 **${sortedZ.length}** 张 · 主题索引 **${mocCards.length}** 张 · 文献书目 **${notesByBook.size}** 本 · 闪念草稿 **${(zettelDrafts || []).length}** 份`,
    "",
    "## 使用方法",
    "1. 将本压缩包解压为一个独立文件夹；",
    "2. 打开 Obsidian →「打开本地仓库」选择解压后的文件夹即可；",
    "3. 所有 `[[双链]]`、YAML 属性、块引用 `^nXXXX` 与关系图谱均已自动配置好，开箱即用。",
    "",
    "## 🗺️ 主题索引入口 (MOC)",
    ...(mocCards.length ? mocCards.map((m) => `- [[${mocStemById.get(m.id)}]]（${(m.cardIds || []).length} 张卡片）`) : ["- （暂无主题索引）"]),
    "",
    "## 🌳 主干永久卡一览",
    ...(trunkZ.length ? trunkZ.map((z) => `- [[${zStemById.get(z.id)}]]`) : ["- （暂无永久卡）"]),
    ""
  ];
  zipEntries.unshift({ path: "00_首页与总览.md", content: homeMd.join("\n") });

  const blob = buildZipBlob(zipEntries);
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `Obsidian_卢曼卡片知识库_${todayCompact}.zip`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  showToast(`已导出 Obsidian 知识库压缩包（共 ${zipEntries.length} 个文件）📦`);
}

function exportOrganizedMarkdown() {
  const allOrg = getOrganizedNotes();
  if (!allOrg.length) {
    showToast("还没有整理过任何笔记，先给几条笔记打标签或写备注吧。");
    return;
  }
  const lines = ["# 我的读书笔记整理汇总\n"];
  allOrg.forEach((n) => {
    const e = noteEdits[n.id];
    const tags = (e.tags || []).map((t) => `#${t}`).join(" ");
    lines.push(`## 《${n.book}》${n.chapter ? " - " + n.chapter : ""}`);
    if (tags) lines.push(`标签：${tags}`);
    lines.push(`> ${n.quote}`);
    if (n.thought) lines.push(`- 当时想法：${n.thought}`);
    if (e.extra) lines.push(`- 整理备注：${e.extra}`);
    lines.push("");
  });
  const blob = new Blob([lines.join("\n")], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "读书笔记整理汇总.md";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

applyPrefilledCatalog();
syncVaultTagOptions();
// --- 随机回顾三模式：消化新书摘 / 重温永久卡 / 🔇 阅读随记列表 ---
let currentReviewMode = "digest"; // 'digest' | 'zettel' | 'muted'
let currentRevisitZettelId = "";
let mutedNotesSortField = "createdAt"; // 'createdAt' | 'updatedAt' | 'book' | 'thought' | 'length'
let mutedNotesSortDesc = true;
let mutedNotesRenderLimit = 80;

function updateMutedCountBadge() {
  const badge = document.getElementById("reviewMutedCountBadge");
  if (!badge) return;
  const cnt = (notes || []).filter((n) => isNoteMuted(n.id)).length;
  badge.textContent = cnt > 0 ? ` ${cnt}` : "";
}

function setMutedNotesSort(field) {
  if (mutedNotesSortField === field) {
    mutedNotesSortDesc = !mutedNotesSortDesc;
  } else {
    mutedNotesSortField = field;
    mutedNotesSortDesc = field !== "book";
  }
  mutedNotesRenderLimit = 80;
  renderMutedNotesList();
}

function toggleMutedNotesSortDir() {
  mutedNotesSortDesc = !mutedNotesSortDesc;
  mutedNotesRenderLimit = 80;
  renderMutedNotesList();
}

function loadMoreMutedNotes() {
  mutedNotesRenderLimit += 120;
  renderMutedNotesList(true);
}

function unmuteNoteFromList(encodedId) {
  const id = decodeURIComponent(encodedId || "");
  const ne = noteEdits[id];
  if (!ne || !Array.isArray(ne.tags)) return;
  ne.tags = ne.tags.filter((t) => t !== NOTE_MUTE_TAG);
  ne.aiTaggedAuto = false;
  ne.updatedAt = nowStamp();
  saveNoteEditsOnly();
  updateMutedCountBadge();
  renderMutedNotesList(true);
  if (typeof renderReviewPoolKpi === "function") renderReviewPoolKpi();
  if (typeof renderWeeklyPipeline === "function") renderWeeklyPipeline();
  showToast("♻️ 已移出阅读随记，重新回到随机回顾池");
}

function renderMutedNotesList(keepLimit = false) {
  if (!keepLimit) mutedNotesRenderLimit = 80;
  updateMutedCountBadge();
  const listEl = document.getElementById("reviewMutedList");
  const sumEl = document.getElementById("reviewMutedSummary");
  const dirBtn = document.getElementById("mutedSortDirBtn");
  const sortBar = document.getElementById("reviewMutedSortBar");
  if (!listEl) return;

  if (dirBtn) dirBtn.textContent = mutedNotesSortDesc ? "↓" : "↑";
  if (sortBar) {
    sortBar.querySelectorAll("button[data-sort]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.sort === mutedNotesSortField);
    });
  }

  const kw = (document.getElementById("reviewMutedSearch")?.value || "").trim().toLowerCase();
  const tokens = kw ? kw.split(/\s+/).filter(Boolean) : [];
  let items = (notes || []).filter((n) => n && isNoteMuted(n.id));
  const totalMuted = items.length;

  if (tokens.length) {
    items = items.filter((n) => {
      const ne = noteEdits[n.id] || {};
      const hay = `${n.book || ""} ${n.chapter || ""} ${n.quote || ""} ${n.thought || ""} ${ne.extra || ""}`.toLowerCase();
      return tokens.every((tk) => hay.includes(tk));
    });
  }

  const dir = mutedNotesSortDesc ? -1 : 1;
  items.sort((a, b) => {
    const ea = noteEdits[a.id] || {};
    const eb = noteEdits[b.id] || {};
    if (mutedNotesSortField === "updatedAt") {
      // 优先取 noteEdits.updatedAt（实际标入随记或整理的时间），而非旧的 note.updatedAt
      return String(ea.updatedAt || ea.aiTaggedAt || a.updatedAt || "").localeCompare(String(eb.updatedAt || eb.aiTaggedAt || b.updatedAt || "")) * dir;
    }
    if (mutedNotesSortField === "book") {
      return String(a.book || "").localeCompare(String(b.book || ""), "zh-CN") * dir
        || String(b.createdAt || "").localeCompare(String(a.createdAt || ""));
    }
    if (mutedNotesSortField === "thought") {
      const ha = (a.thought && a.thought.trim()) || (ea.extra && ea.extra.trim()) ? 1 : 0;
      const hb = (b.thought && b.thought.trim()) || (eb.extra && eb.extra.trim()) ? 1 : 0;
      if (ha !== hb) return (ha - hb) * dir;
      return String(a.createdAt || "").localeCompare(String(b.createdAt || "")) * dir;
    }
    if (mutedNotesSortField === "length") {
      return ((a.quote || "").length - (b.quote || "").length) * dir;
    }
    return String(a.createdAt || "").localeCompare(String(b.createdAt || "")) * dir;
  });

  if (sumEl) {
    sumEl.textContent = kw
      ? `共 ${totalMuted} 条阅读随记 · 当前匹配 ${items.length} 条（移出随记后会回到随机回顾池）`
      : `共 ${totalMuted} 条阅读随记（已静默移出随机回顾；点「♻️ 移出随记」随时恢复）`;
  }

  if (!items.length) {
    listEl.innerHTML = `<div class="muted" style="text-align:center;padding:22px 8px;font-size:12.5px;">${totalMuted ? "没有匹配的阅读随记" : "暂无标记为「🔇 阅读随记」的书摘"}</div>`;
    return;
  }

  const visibleItems = items.slice(0, mutedNotesRenderLimit);
  const remainCount = items.length - visibleItems.length;
  listEl.innerHTML = visibleItems.map((n) => {
    const ne = noteEdits[n.id] || {};
    const timeMeta = [
      n.createdAt ? `🕒 划线 ${escapeHtml(n.createdAt)}` : "",
      (ne.updatedAt && ne.updatedAt !== n.createdAt) ? `🏷️ 整理 ${escapeHtml(ne.updatedAt)}` : ""
    ].filter(Boolean).join(" · ");
    return `
      <div class="muted-note-card" data-dbl-action="note-edit" data-dbl-id="${escAttr(n.id)}">
        <div class="between" style="gap:6px;margin-bottom:5px;align-items:center;">
          <span class="muted clickable-title" style="font-size:12px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" onclick="openBookFromAnywhere('${escAttr(n.book)}')">📖 ${escapeHtml(formatNoteSource(n))}</span>
          <div class="row" style="gap:5px;flex-shrink:0;align-items:center;">
            <button type="button" class="ghost" style="padding:2px 8px;font-size:11px;color:#0f766e;flex-shrink:0;" onclick="unmuteNoteFromList('${escAttr(n.id)}')">♻️ 移出随记</button>
            ${typeof renderNoteTtsButtonHtml === "function" ? renderNoteTtsButtonHtml(n.id) : ""}
          </div>
        </div>
        <div class="quote-box" style="margin:0 0 6px;">${escapeHtml(n.quote)}</div>
        ${n.thought ? `<div class="thought-box" style="margin-bottom:5px;">💭 当时想法：${escapeHtml(n.thought)}</div>` : ""}
        ${ne.extra ? `<div class="muted" style="color:#1d4ed8;font-size:12px;margin-bottom:5px;">✍️ 备注：${escapeHtml(ne.extra)}</div>` : ""}
        <div class="between" style="gap:6px;font-size:11px;color:#64748b;">
          <span>${timeMeta}</span>
          <div class="row" style="gap:4px;">
            <button type="button" class="ghost" style="padding:2px 7px;font-size:11px;" onclick="openNoteEditModal('${escAttr(n.id)}')">✏️ 编辑</button>
            <button type="button" class="ghost" style="padding:2px 7px;font-size:11px;color:#4f46e5;" onclick="openZettelFromNote('${escAttr(n.id)}')">🧬 提炼</button>
          </div>
        </div>
      </div>
    `;
  }).join("") + (remainCount > 0
    ? `<button type="button" class="secondary" style="width:100%;padding:8px;font-size:12px;margin-top:2px;" onclick="loadMoreMutedNotes()">展开更多阅读随记（剩余 ${remainCount} 条）</button>`
    : "");
}

function switchReviewMode(mode) {
  if (typeof stopNoteTts === "function") stopNoteTts();
  currentReviewMode = mode;
  document.getElementById("reviewModeDigestBtn")?.classList.toggle("active", mode === "digest");
  document.getElementById("reviewModeZettelBtn")?.classList.toggle("active", mode === "zettel");
  document.getElementById("reviewModeMutedBtn")?.classList.toggle("active", mode === "muted");
  document.getElementById("reviewDigestSection")?.classList.toggle("hidden", mode !== "digest");
  document.getElementById("reviewZettelSection")?.classList.toggle("hidden", mode !== "zettel");
  document.getElementById("reviewMutedSection")?.classList.toggle("hidden", mode !== "muted");
  updateMutedCountBadge();
  if (mode === "zettel") {
    if (!currentRevisitZettelId || !zettelCards.some((z) => z.id === currentRevisitZettelId)) {
      pickRevisitZettelCard();
    } else {
      renderRevisitZettelCard();
    }
  } else if (mode === "muted") {
    renderMutedNotesList();
  }
}

function getZettelLinkCount(z) {
  if (!z) return 0;
  // 统一口径：只统计永久卡间的四象限连线数（去重，不把原书书摘混算进卡片连线）
  const linkedZIds = new Set();
  const zIdSet = new Set(zettelCards.map((x) => x.id));
  (z.links || []).forEach((tid) => {
    if (tid !== z.id && zIdSet.has(tid)) linkedZIds.add(tid);
  });
  zettelCards.forEach((other) => {
    if (other && other.id !== z.id && (other.links || []).includes(z.id)) linkedZIds.add(other.id);
  });
  return linkedZIds.size;
}

function parseStampMs(str) {
  if (!str || typeof str !== "string") return 0;
  const iso = str.replace(" ", "T");
  const t = Date.parse(iso);
  return isNaN(t) ? 0 : t;
}

function markRevisitCardConsolidated(rawZId) {
  const zId = zettelCards.some((x) => x.id === rawZId) ? rawZId : safeDecodeAttr(rawZId);
  const c = zettelCards.find((x) => x.id === zId);
  if (!c) return;
  c.lastReviewedAt = nowStamp();
  c.reviewCount = Number(c.reviewCount || 0) + 1;
  saveZettelsOnly();
  showToast(`✓ 已标记「${c.code}」已巩固，过阵子再为你抽回`);
  pickRevisitZettelCard();
}

function pickRevisitZettelCard() {
  if (!zettelCards.length) {
    currentRevisitZettelId = "";
    renderRevisitZettelCard();
    return;
  }
  let pool = zettelCards.filter((z) => z.id !== currentRevisitZettelId);
  if (!pool.length) pool = [...zettelCards];

  const nowMs = Date.now();
  const weighted = pool.map((z) => {
    const deg = getZettelLinkCount(z);
    let w = deg === 0 ? 5.0 : (deg === 1 ? 3.5 : (deg === 2 ? 2.0 : 0.8));
    const revMs = parseStampMs(z.lastReviewedAt);
    if (revMs > 0) {
      const days = (nowMs - revMs) / 86400000;
      if (days < 3) w *= 0.12;
      else if (days < 7) w *= 0.35;
      else if (days >= 30) w *= 1.8;
      else if (days >= 14) w *= 1.4;
    } else {
      w *= 1.25;
    }
    return { z, w };
  });
  let total = weighted.reduce((s, x) => s + x.w, 0);
  let r = Math.random() * total;
  let picked = weighted[weighted.length - 1].z;
  for (const item of weighted) {
    r -= item.w;
    if (r <= 0) { picked = item.z; break; }
  }
  currentRevisitZettelId = picked.id;
  renderRevisitZettelCard();
}

function renderRevisitZettelCard() {
  const box = document.getElementById("zettelRevisitContainer");
  if (!box) return;
  const c = zettelCards.find((x) => x.id === currentRevisitZettelId);
  if (!c) {
    box.innerHTML = `<div class="muted" style="margin-top: 14px;">永久卡片盒里还没有卡片。可以先去「📖 消化新书摘」挑 1 条触动你的句子点「🧬 永久卡」，或在「⚙️ 设置 → 工具与维护 → 🌱 载入预制框架」体验示例卡片。</div>`;
    return;
  }
  const deg = getZettelLinkCount(c);
  const statusBadge = deg === 0
    ? `<span style="font-size:11px;font-weight:700;padding:2px 8px;border-radius:999px;background:#fef3c7;color:#92400e;">🏝️ 孤立卡（0 连线）</span>`
    : deg <= 2
      ? `<span style="font-size:11px;font-weight:700;padding:2px 8px;border-radius:999px;background:#e0e7ff;color:#3730a3;">🌱 弱连接卡（${deg} 连线）</span>`
      : `<span style="font-size:11px;font-weight:700;padding:2px 8px;border-radius:999px;background:#dcfce7;color:#166534;">🌐 已融入网络（${deg} 连线）</span>`;
  const tagsHtml = (c.tags || []).map((t) => `<span class="tag-btn active" style="font-size:11px;padding:2px 7px;">#${escapeHtml(t)}</span>`).join(" ");
  const allRevNoteIds = [];
  [...(c.sourceNoteIds || []), ...(c.links || [])].forEach((nid) => {
    if (notes.some((n) => n.id === nid) && !allRevNoteIds.includes(nid)) allRevNoteIds.push(nid);
  });
  const revLrMap = c.linkReasons || {};
  const srcHtml = allRevNoteIds.length
    ? `<div class="zettel-source-stack" style="margin-top:8px;margin-bottom:6px;">${allRevNoteIds.map((nid) => {
        const sn = notes.find((n) => n.id === nid);
        if (!sn) return "";
        const rTxt = revLrMap[nid] ? `<div class="muted" style="font-size:11px;margin-top:3px;">🔗 关联理由：${escapeHtml(revLrMap[nid])}</div>` : "";
        return `<div class="zettel-source-item" style="padding:7px 9px;font-size:12.5px;">
          <div style="font-weight:700;font-size:11.5px;color:#92400e;margin-bottom:2px;">📖 书摘来源</div>
          ${renderExpandableTextHtml(formatNoteSource(sn, { contentFirst: true }), 92, "color:#78350f;line-height:1.5;")}
          ${rTxt}
        </div>`;
      }).join("")}</div>`
    : (c.sourceBook ? `<div class="muted" style="font-size:12px;margin-top:8px;">📖 来源书目：《${escapeHtml(c.sourceBook)}》</div>` : "");
  const outLinks = (c.links || []).map((tid) => {
    const tz = zettelCards.find((x) => x.id === tid);
    if (!tz) return "";
    const rawR = revLrMap[tid] || "";
    const parsedR = parseLinkReason(rawR);
    const dirMeta = parsedR.dir ? LINK_COMPASS_DIRS[parsedR.dir] : null;
    const dirCls = dirMeta ? ` ${dirMeta.cls}` : "";
    const prefixIco = dirMeta ? `${dirMeta.icon} ` : "↗ ";
    const rHtml = parsedR.text ? `<span class="link-reason-text">(${escapeHtml(parsedR.text)})</span>` : "";
    return `<span class="zettel-link-pill${tz.isSeed ? " seed-pill" : ""}${dirCls}" onclick="openCardPreview('zettel', '${escAttr(tz.id)}', true, false, { originType: 'zettel', originId: '${escAttr(c.id)}', viaDir: 'out', viaLabel: '${escAttr(rawR.slice(0, 12))}', fromCode: '${escAttr(c.code)}' })">${prefixIco}${tz.cardKind === "concept" ? "📘 " : (tz.isSeed ? "🌱 " : "")}${escapeHtml(tz.code)} ${escapeHtml((tz.title || tz.body || "").slice(0, 12))}${rHtml}</span>`;
  }).filter(Boolean);
  const revBackCards = zettelCards.filter((x) => x.id !== c.id && (x.links || []).includes(c.id));
  const revBackHtml = revBackCards.length
    ? `<div class="zettel-backlink-ctx-wrap">
        <div class="zettel-backlink-ctx-head">↩ 反向引用上下文 (${revBackCards.length})</div>
        ${revBackCards.map((x) => {
          const rawBr = (x.linkReasons && x.linkReasons[c.id]) ? x.linkReasons[c.id] : "";
          const invReasonHtml = rawBr ? renderLinkReasonBadgeHtml(rawBr, true) : "";
          const ctxHtml = getBacklinkContextHtml(x, c);
          return `<div class="zettel-backlink-ctx-card" onclick="openCardPreview('zettel', '${escAttr(x.id)}', true, false, { originType: 'zettel', originId: '${escAttr(c.id)}', viaDir: 'back', viaLabel: '${escAttr(rawBr.slice(0, 12))}', fromCode: '${escAttr(c.code)}' })">
            <div class="zettel-backlink-ctx-top">
              <span>↩ ${x.cardKind === "concept" ? "📘 " : ""}${escapeHtml(x.code)} ${escapeHtml(x.title || "未命名观点")}</span>
              <span style="font-size:11px;font-weight:500;color:#0f766e;">叠卡查看 →</span>
            </div>
            ${invReasonHtml ? `<div class="zettel-backlink-ctx-reason">${invReasonHtml}</div>` : ""}
            <div class="zettel-backlink-ctx-excerpt">${ctxHtml}</div>
          </div>`;
        }).join("")}
      </div>`
    : "";
  const revUnlinked = findUnlinkedMentions(c, 3);
  const revUnlinkedHtml = revUnlinked.length
    ? `<div class="zettel-unlinked-box" style="margin-top:10px;">
        <div class="zettel-unlinked-head">
          <span>🔍 发现 ${revUnlinked.length} 处潜在未链接关联</span>
          <span style="font-weight:400;font-size:11px;color:#7c3aed;">点「＋ 补链」直连</span>
        </div>
        ${revUnlinked.map((u) => `
          <div class="zettel-unlinked-item">
            <div class="zettel-unlinked-info" onclick="openCardPreview('zettel', '${escAttr(u.card.id)}', true, false, { originType: 'zettel', originId: '${escAttr(c.id)}', viaDir: 'out', viaLabel: '${escAttr(u.directionHint)}', fromCode: '${escAttr(c.code)}' })">
              <div class="zettel-unlinked-title">🧬 ${escapeHtml(u.card.code)} ${escapeHtml(u.card.title || "未命名观点")}</div>
              <div class="zettel-unlinked-snippet"><b>${escapeHtml(u.directionHint)}：</b>${u.snippetHtml}</div>
            </div>
            <button type="button" class="unlinked-quick-btn" onclick="event.stopPropagation(); quickAddUnlinkedMention('${escAttr(c.id)}', '${escAttr(u.card.id)}', '${escAttr(u.directionHint)}', 'revisit')">＋ 补链</button>
          </div>
        `).join("")}
      </div>`
    : "";

  box.innerHTML = `
    <div class="zettel-revisit-card" data-dbl-action="zettel" data-dbl-id="${escapeHtml(c.id)}">
      <div class="card-meta-bar">
        <div class="card-meta-left">
          <span class="zettel-code-badge" style="margin-right:0;">${escapeHtml(c.code)}</span>
          ${statusBadge}
        </div>
        <div class="row" style="gap:6px;align-items:center;">
          <span class="muted" style="font-size:11px;">${c.lastReviewedAt ? `上次巩固 ${escapeHtml(c.lastReviewedAt.slice(5, 16))}` : `更新于 ${escapeHtml((c.updatedAt || "近期").slice(5, 16))}`}</span>
          ${typeof renderTtsTargetButtonHtml === "function" ? renderTtsTargetButtonHtml("zettel", c.id) : ""}
        </div>
      </div>
      <div class="card-full-title" style="font-size:16.5px;">${escapeHtml(c.title || "未命名观点")}</div>
      <div style="margin-top:8px;font-size:14.5px;line-height:1.7;color:#334155;white-space:pre-wrap;">${escapeHtml(c.body || "（暂无正文，点下方「补充/双链」完善你的思考）")}</div>
      ${srcHtml}
      ${tagsHtml ? `<div class="row" style="margin-top:10px;gap:5px;">${tagsHtml}</div>` : ""}
      ${outLinks.length ? `<div class="row" style="margin-top:10px;gap:5px;">${outLinks.join("")}</div>` : (!revBackCards.length && !revUnlinked.length ? `<div class="muted" style="margin-top:10px;font-size:12px;">💡 这张卡还没有横向双链，点下方「补充/双链」看看智能推荐的相关书摘或永久卡吧！</div>` : "")}
      ${revBackHtml}
      ${revUnlinkedHtml}
      <div class="review-slide-footer">
        <button type="button" class="review-act-primary" style="background:#059669;" onclick="markRevisitCardConsolidated('${escAttr(c.id)}')">✓ 已巩固</button>
        <button type="button" class="review-act-secondary" onclick="openZettelModal('${escAttr(c.id)}')">✏️ 补充/双链</button>
        <button type="button" class="outline-act-secondary" onclick="openCardPreview('zettel', '${escAttr(c.id)}', true)">🗂️ 叠栈漫游</button>
      </div>
    </div>
  `;
}

// --- 卢曼卡片法系统化可点击说明指南 ---
// --- 全屏可跳转《卢曼卡片法与本应用完整使用手册》 ---
const MANUAL_KEY_TO_SEC = {
  workflow: "sec-workflow",
  review: "sec-review",
  tags: "sec-tags",
  attach: "sec-attach",
  zettel: "sec-zettel",
  links: "sec-links",
  moc: "sec-moc",
  graph: "sec-graph",
  lit: "sec-lit",
  shortcuts: "sec-shortcuts",
  export: "sec-export",
  faq: "sec-faq",
  habit: "sec-habit",
  pipeline: "sec-pipeline",
  revisit: "sec-revisit-sr",
  storage: "sec-storage"
};
let manualScrollStack = [];

function updateManualBackBtn() {
  const btn = document.getElementById("manualBackBtn");
  if (btn) btn.classList.toggle("hidden", manualScrollStack.length === 0);
}

function toggleManualToc(forceShow) {
  const panel = document.getElementById("manualTocPanel");
  if (!panel) return;
  const show = typeof forceShow === "boolean" ? forceShow : panel.classList.contains("hidden");
  panel.classList.toggle("hidden", !show);
}

function jumpManualSection(secId, recordOrigin = true) {
  const scroller = document.getElementById("manualOverlay");
  const target = document.getElementById(secId);
  if (!scroller || !target) return;
  if (recordOrigin) {
    manualScrollStack.push(scroller.scrollTop);
    updateManualBackBtn();
  }
  toggleManualToc(false);
  const topBar = scroller.querySelector(".manual-topbar");
  const barH = topBar ? topBar.offsetHeight : 54;
  const topOffset = target.offsetTop - barH - 10;
  scroller.scrollTo({ top: Math.max(0, topOffset), behavior: "smooth" });
  target.classList.remove("flash");
  void target.offsetWidth;
  target.classList.add("flash");
  setTimeout(() => target.classList.remove("flash"), 1400);
}

function manualGoBack() {
  const scroller = document.getElementById("manualOverlay");
  if (!scroller || !manualScrollStack.length) return;
  const prevTop = manualScrollStack.pop();
  updateManualBackBtn();
  scroller.scrollTo({ top: prevTop, behavior: "smooth" });
}

const HELP_POPOVERS = {
  review: {
    title: "🎲 消化新书摘详细说明",
    html: `<p style="margin-top:0;"><b>定位</b>：每天打开应用的“原料筛选台”。系统优先推送未整理且带个人想法的新鲜书摘，已整理或已关联永久卡的会自动降权。</p>
      <div style="font-weight:700;color:#0f172a;margin:8px 0 4px;">🧭 看到一条书摘，按这 3 条路处理</div>
      <ul style="padding-left:18px;margin:4px 0 8px;">
        <li><b>① 📎 挂入（挂靠已有永久卡）</b>：这条书摘是某个已有观点的好例子、论据、补充或反例？<b>优先挂入</b>，不必另建新卡，让旧观点越长越扎实。</li>
        <li><b>② 🧬 提炼（新建永久卡）</b>：这是一个全新的核心洞见，值得用自己的话独立写下来？直接提炼成永久卡，原书摘会自动作为溯源证据附在下方。</li>
        <li><b>③ 🏷️ 5 个固定标签先分流</b>：当下没时间深写，先花 1 秒打上 <code>💡 洞察/观点</code>、<code>🚀 方法/实践</code>、<code>📚 知识/事实</code> 或 <code>✨ 金句/文采</code>；之后去「卢曼卡片笔记盒 → 书摘整理 → <b>⏳ 待转化为永久卡</b>」集中批量转化。</li>
      </ul>
      <div style="font-weight:700;color:#0f172a;margin:8px 0 4px;">⚡ 双卡碰撞怎么用</div>
      <p style="margin:4px 0 8px;">点 <b>⚡ 双卡碰撞</b> 随机并排展示两张跨书卡片，问自己“它们有什么共同点、矛盾点或因果关系？”，碰出灵感可直接一键提炼成跨界永久卡。</p>
      <div style="font-weight:700;color:#0f172a;margin:8px 0 4px;">🌱 今日轻目标与「💭 仅看带个人想法」</div>
      <p style="margin:4px 0 8px;">顶部进度条默认每天处理 <b>5 条书摘</b>（含打标签、标为 <code>🔇 阅读随记</code>、挂入或提炼）或写 <b>1 张永久卡</b>即达标；历史书摘多时，优先点开 <b>💭 仅看带个人想法</b>，快速产出第一批高质量永久卡。</p>
      <div style="font-weight:700;color:#0f172a;margin:8px 0 4px;">⚠️ 注意事项</div>
      <ul style="padding-left:18px;margin:4px 0 0;">
        <li><b>不要试图把每条书摘都变成永久卡</b>：真正值得沉淀的往往只有 10%~20%，其余大胆用 <code>🔇 阅读随记</code> 移出随机池，随机回顾才会越刷越有质量。</li>
        <li><b>宁可先打标签，也别草草照抄</b>：没想清楚时先标 <code>💡 洞察/观点</code> 留到周末集中消化，比仓促复制粘贴一段原文有用得多。</li>
      </ul>`
  },
  revisit: {
    title: "🧬 重温永久卡详细说明",
    html: `<p style="margin-top:0;"><b>定位</b>：对抗遗忘、让旧知识不断长出新连接的“温故知新台”。</p>
      <div style="font-weight:700;color:#0f172a;margin:8px 0 4px;">🧭 每次重温建议做这 3 件事</div>
      <ul style="padding-left:18px;margin:4px 0 8px;">
        <li><b>补双链</b>：读完这张旧卡，联想到最近读的新书或其他永久卡？双击打开补上双链。</li>
        <li><b>衍生子卡</b>：对原来的观点有了更细化的场景、反例或升级理解？点 <code>＋子卡</code> 往下延伸。</li>
        <li><b>✓ 已巩固（过阵子再看）</b>：觉得这张旧卡已经掌握或刚完善好，点一下底部绿色的 <code>✓ 已巩固</code>，系统会记录 <code>lastReviewedAt</code> 并在未来一周内大幅降权，避免反复抽到同一张，同时把超过两周未看的老卡温和拉回记忆曲线。</li>
        <li><b>批量排查孤岛</b>：要一次性清理全部孤立卡或未归主题卡，直接点「卢曼卡片笔记盒」顶部的<b>每周 10 分钟整理流水线</b>即可。</li>
      </ul>
      <div style="font-weight:700;color:#0f172a;margin:8px 0 4px;">⚠️ 注意事项</div>
      <p style="margin:4px 0 0;">如果重温时发现某张旧卡写得太长、塞了两三个不同观点，趁手把它拆成父卡＋子卡，卡片越原子化，以后越容易被复用。</p>`
  },
  tags: {
    title: "🏷️ 书摘漏斗标签与永久卡主题标签管理",
    html: `<p style="margin-top:0;"><b>定位</b>：两类标签各司其职——<b>书摘标签</b>负责 1 秒分流原料（不带入永久卡），<b>永久卡标签</b>负责跨书主题检索与自然涌现主题索引。</p>
      <div style="font-weight:700;color:#0f172a;margin:8px 0 4px;">📋 默认书摘漏斗标签（可在设置自定义）</div>
      <ul style="padding-left:18px;margin:4px 0 8px;">
        <li><b>💡 洞察/观点（自动置顶）</b>：点破规律的洞见——在随机回顾与「⏳ 待转化」中<b>自动优先推到最前面</b>。</li>
        <li><b>🚀 方法/实践</b>：可直接照着做的技巧与行动模型。</li>
        <li><b>📚 知识/事实</b>：概念定义、理论框架——最适合挂入已有永久卡当论据。</li>
        <li><b>✨ 金句/文采</b>：纯粹留着欣赏或写作引用。</li>
        <li><b>🔇 阅读随记</b>：保留在书架详情页，移出随机回顾与智能推荐。</li>
      </ul>
      <div style="font-weight:700;color:#0f172a;margin:8px 0 4px;">⚙️ 统一标签管理（安全改名 / 隐藏 / 合并）</div>
      <p style="margin:4px 0 0;">进入「⚙️ 设置 → <b>🏷️ 标签管理</b>」可同时管理<b>书摘标签</b>与<b>永久卡标签</b>。书摘标签建议保持 4~6 个（满 8 个会温和提醒）；改名或删除已有卡片使用的标签时，系统会列出受影响卡片，让你自由选择「仅从选项隐藏、保留历史记录」「合并到其他标签」或「同时清除」。</p>`
  },
  attach: {
    title: "📎 挂靠 / 挂入已有永久卡详细说明",
    html: `<p style="margin-top:0;"><b>定位</b>：把新读到的例子、数据、佐证或反例，直接“挂”到你已有的永久观点下面，避免重复造轮子。</p>
      <div style="font-weight:700;color:#0f172a;margin:8px 0 4px;">🧭 什么时候该用「挂入」而不是「提炼」？</div>
      <ul style="padding-left:18px;margin:4px 0 8px;">
        <li><b>用 📎 挂入</b>：核心道理你之前已经写过永久卡了，这条书摘只是换了一本书的说法、或补了一个生动案例。</li>
        <li><b>用 🧬 提炼</b>：它提出了全新的视角、或者足以推翻/细化你原有认知的新结论。</li>
      </ul>
      <div style="font-weight:700;color:#0f172a;margin:8px 0 4px;">🎨 挂入后的视觉变化</div>
      <ul style="padding-left:18px;margin:4px 0 8px;">
        <li>书摘卡片会出现 <span style="padding:1px 6px;border-radius:999px;background:#dcfce7;color:#15803d;font-size:11.5px;font-weight:700;">🧬 已关联</span> 绿色徽章，点击直接浮窗查看对应永久卡。</li>
        <li>对应永久卡底部会多出 <span style="padding:1px 6px;border-radius:999px;background:#fffbeb;color:#b45309;border:1px solid #fde68a;font-size:11.5px;font-weight:700;">↗ 暖琥珀色</span> 书摘胶囊，随时可回看原书证据。</li>
      </ul>
      <div style="font-weight:700;color:#0f172a;margin:8px 0 4px;">⚠️ 注意事项</div>
      <p style="margin:4px 0 0;">一条书摘可以挂入多张相关永久卡；挂入后若原永久卡表述不够全面，顺手点进绿色徽章补充两句，内化效果翻倍。</p>`
  },
  zettel: {
    title: "🧬 永久卡片详细说明",
    html: `<p style="margin-top:0;"><b>定位</b>：用<b>你自己的话</b>写下的独立原子观点（一卡一观点），是整个卢曼卡片笔记盒最核心的知识资产。</p>
      <div style="font-weight:700;color:#0f172a;margin:8px 0 4px;">🎨 关联胶囊不同颜色的含义</div>
      <ul style="padding-left:18px;margin:4px 0 8px;">
        <li><span style="padding:1px 6px;border-radius:999px;background:#eef2ff;color:#4338ca;font-size:11.5px;font-weight:700;">↗ 蓝紫色</span>：<b>主动双链</b>——你从本卡主动连出去的其他永久卡。</li>
        <li><span style="padding:1px 6px;border-radius:999px;background:#fdf2f8;color:#be185d;font-size:11.5px;font-weight:700;">↩ 紫红色</span>：<b>反向引用</b>——别的永久卡连向了本卡，系统自动回显。</li>
        <li><span style="padding:1px 6px;border-radius:999px;background:#fffbeb;color:#b45309;border:1px solid #fde68a;font-size:11.5px;font-weight:700;">↗/↩ 暖琥珀</span>：<b>文献来源 / 关联书摘</b>——原书划线证据，点击浮窗回看。</li>
        <li><span style="padding:1px 6px;border-radius:999px;background:#dcfce7;color:#15803d;font-size:11.5px;font-weight:700;">🧬 绿色徽章</span>：书摘卡片上的已关联状态，点击直达对应永久卡。</li>
      </ul>
      <div style="font-weight:700;color:#0f172a;margin:8px 0 4px;">🏷️ 标签的作用 &amp; 父卡/筛选</div>
      <ul style="padding-left:18px;margin:4px 0 8px;">
        <li><b>永久卡专属标签</b>：用于跨分支、跨书的“横切主题词”（如 <code>#习惯</code>、<code>#心理防御</code>），按「已选前置 → ✨ 智能推荐 → 使用频次」排序，建议每卡 1~3 个。</li>
        <li><b>父卡搜索与推荐</b>：编辑时可搜索或点选智能推荐的父卡来衍生子卡；不选则默认独立为 <code>🌳 主干父卡</code>。</li>
        <li><b>🌱 雏形卡 &amp; 连续衍生</b>：写卡时可点 <code>↳ 衍生下一张雏形卡</code> 或把推荐书摘点 <code>🌱 升为雏形卡</code>，设定为子卡或独立关联卡并继承主题词/MOC；保存当前卡后自动连续弹出下一张，退出也会以虚线卡片安全保留（满 5 张或周末温和提醒）。</li>
        <li><b>推荐书摘看全 &amp; 完整引用</b>：改为独立浮窗内滚动，长内容直接原地「展开全文 ▾」，并支持「📋 完整引用并关联」，统一按 <code>内容——《书名》作者</code> 格式展示。</li>
        <li><b>筛选与排序</b>：顶部可一键筛 <code>🌱 雏形卡</code> / <code>🏝️ 孤立卡</code> / <code>📂 未归主题</code> / <code>🌳 主干父卡</code>；排序标签再点一次即可切换正序 ↑ / 倒序 ↓。</li>
      </ul>
      <div style="font-weight:700;color:#0f172a;margin:8px 0 4px;">⚠️ 注意事项</div>
      <ul style="padding-left:18px;margin:4px 0 0;">
        <li>尽量用自己的话转述，别整段照抄原文（原文直接用 <code>📎 挂入</code> 保存即可）。</li>
        <li>每张卡只写一个核心观点，定期用 <code>🏝️ 孤立卡</code> 和 <code>📂 未归主题</code> 筛选补全网络。</li>
      </ul>`
  },
  links: {
    title: "🔗 编号、双链颜色与浮窗预览",
    html: `<p style="margin-top:0;"><b>定位</b>：树状编号（<code>1</code> → <code>1a</code> → <code>1a1</code>）表达上下级衍生脉络；双向链接把跨分支、跨书的想法横向连成网。</p>
      <div style="font-weight:700;color:#0f172a;margin:8px 0 4px;">🎨 关联胶囊颜色一览</div>
      <ul style="padding-left:18px;margin:4px 0 8px;">
        <li><span style="padding:1px 6px;border-radius:999px;background:#eef2ff;color:#4338ca;font-size:11.5px;font-weight:700;">↗ 蓝紫色</span>：本卡主动关联的永久卡。</li>
        <li><span style="padding:1px 6px;border-radius:999px;background:#fdf2f8;color:#be185d;font-size:11.5px;font-weight:700;">↩ 紫红色</span>：其他永久卡反向引用了本卡。</li>
        <li><span style="padding:1px 6px;border-radius:999px;background:#fffbeb;color:#92400e;border:1px dashed #f59e0b;font-size:11.5px;font-weight:700;">🌱 虚线琥珀</span>：尚未转正的雏形卡关联（同样参与双链与图谱）。</li>
        <li><span style="padding:1px 6px;border-radius:999px;background:#fffbeb;color:#b45309;border:1px solid #fde68a;font-size:11.5px;font-weight:700;">↗/↩ 暖琥珀</span>：关联的原书书摘来源（<code>内容——《书名》作者</code>）。</li>
        <li><b>一句话关联理由（可选）</b>：编辑卡片时可在每条关联旁顺手写一句理由（如“反例 / 补充论据”），直接显示在关联胶囊上。</li>
      </ul>
      <div style="font-weight:700;color:#0f172a;margin:8px 0 4px;">🧭 浮窗穿梭与注意事项</div>
      <ul style="padding-left:18px;margin:4px 0 0;">
        <li>点击任意胶囊会在<b>原地浮窗预览</b>打开，顶部提供 <b>← 上一张</b>、<b>面包屑路径</b> 与 <b>⌂ 回起点</b>，连续穿梭多层关联卡也不会迷路。</li>
        <li>连双链时优先连“有逻辑关系（因果、对比、互补）”的卡片，而不是仅仅因为出现同一个词就乱连。</li>
      </ul>`
  },
  moc: {
    title: "🗺️ 主题索引 (MOC) 详细说明",
    html: `<p style="margin-top:0;"><b>定位</b>：当永久卡积累到几十张后，用来俯瞰某个知识领域的“入口目录 / 思考大纲”。</p>
      <div style="font-weight:700;color:#0f172a;margin:8px 0 4px;">🧭 怎么编排与查看</div>
      <ul style="padding-left:18px;margin:4px 0 8px;">
        <li><b>主干标号 + 展开子卡</b>：索引只给主干父卡标号（1, 2, 3…）；只要父卡下面有衍生子卡，右侧会出现 <code>▶ N子卡</code>，点击即可原地展开查看并浮窗预览；顶部也支持一键「展开全部 / 折叠全部」。</li>
        <li><b>编排顺序</b>：编辑时可从 <b>✨ 智能推荐</b> 一键加卡，左侧 <code>☰</code> 拖动或 <code>↑↓</code> 调序，右侧 <code>×</code> 移出需二次确认。</li>
      </ul>
      <div style="font-weight:700;color:#0f172a;margin:8px 0 4px;">⚠️ 注意事项</div>
      <ul style="padding-left:18px;margin:4px 0 0;">
        <li><b>✨ 同主题词自然涌现</b>：同一主题词攒够 <b>3 张及以上卡片（含雏形卡）</b> 时，卡片盒顶部会自动提示一键生成主题卡；可点单卡上的 <code>×</code> 剔除不相关卡，点「暂不提示」后在有新卡加入前绝不反复打扰。</li>
        <li><b>控制单张体量</b>：每张索引建议放 5~12 张主干卡，超过 12 张时拆成两个更聚焦的子主题索引会更清晰。</li>
      </ul>`
  },
  graph: {
    title: "🕸️ 关系图谱详细说明",
    html: `<p style="margin-top:0;"><b>定位</b>：俯瞰整个认知网络的鸟瞰图，帮你一眼发现“知识孤岛”和意想不到的跨书集群。</p>
      <div style="font-weight:700;color:#0f172a;margin:8px 0 4px;">🎨 节点颜色与操作</div>
      <ul style="padding-left:18px;margin:4px 0 8px;">
        <li><b>靛蓝节点</b>：永久卡片（连线越多节点越大）；<b>青绿节点</b>：主题索引 (MOC)；<b>暖琥珀节点</b>：关联书摘。</li>
        <li>单击节点看底部速览条，双击或点速览打开原地浮窗预览；点 <b>🔍 局部</b> 可聚焦查看 1~2 跳直接邻居；支持单指拖拽、双指缩放与 <b>⛶ 全屏模式</b>。</li>
      </ul>
      <div style="font-weight:700;color:#0f172a;margin:8px 0 4px;">⚠️ 注意事项</div>
      <p style="margin:4px 0 0;">图谱适合用来“找断层”：发现飘在外围的孤立节点时，直接在底部速览点「原地编辑」补上双链或挂入父卡即可，无需切出图谱。</p>`
  },
  lit: {
    title: "📚 书摘整理与书架详细说明",
    html: `<p style="margin-top:0;"><b>定位</b>：连接“日常标签分流”与“永久卡片沉淀”的中转站，也是查看全部已整理书摘和导出 Markdown 的地方。</p>
      <div style="font-weight:700;color:#0f172a;margin:8px 0 4px;">🧭 怎么用好「书摘整理」</div>
      <ul style="padding-left:18px;margin:4px 0 8px;">
        <li><b>⏳ 待转化为永久卡</b>：集中筛出你在随机回顾里打过 <code>💡 洞察/观点</code>、<code>🚀 方法/实践</code>、<code>📚 知识/事实</code> 或写过备注、但还没关联永久卡的书摘，适合每周集中批量点 <code>📎 挂入</code> 或 <code>🧬 提炼</code>。</li>
        <li><b>按标签 / 状态筛选与排序</b>：可按 5 个用途标签或「已关联永久卡」筛选，并按编辑时间、创建时间、书名正倒序排列，也可点 <b>📤 导出书摘</b> 导出当前列表为 <code>.md</code>。</li>
        <li><b>与「📚 书架」的分工</b>：书摘整理只展示已整理的正向书摘（不含 <code>🔇 阅读随记</code>）；书架则保留每本书 100% 完整的原书划线与书评，且书本内同样支持挂入、提炼与编辑标签。</li>
      </ul>
      <div style="font-weight:700;color:#0f172a;margin:8px 0 4px;">⚠️ 注意事项</div>
      <p style="margin:4px 0 0;"><code>✨ 金句/文采</code> 纯粹用于收藏欣赏，不会计入「⏳ 待转化」清单，避免给你制造不必要的整理焦虑。</p>`
  },
  shortcuts: {
    title: "⚡ 交互手势、防丢保护与快捷键",
    html: `<ul style="padding-left:18px;margin:0;">
        <li><b>全站双击编辑</b>：双击（手机双点）任意书摘、永久卡、主题索引、书籍或书评即可直接编辑，光标自动落到双击位置。</li>
        <li><b>未保存防丢提醒</b>：修改后直接关闭会弹窗询问“保存并关闭”或“放弃修改”；可在右上角 <code>⚙️ 设置</code> 中切换为「关闭时自动保存」。</li>
        <li><b>页面内左右滑动</b>：底部 3 个大栏目通过底部导航切换；在<b>书架与年度</b>内左右滑可切换顶部年份胶囊，在<b>随机回顾</b>与<b>卡片笔记盒</b>内左右滑可切换当前页面的顶部板块（滑动横向胶囊条、状态看板或关系图谱时不会误触发）。</li>
        <li><b>返回上一步</b>：电脑按 <code>Esc</code>、手机边缘返回均按层级回退；从卡片点进书本详情后返回会回到原卡片。</li>
      </ul>`
  },
  export: {
    title: "📦 三种导出的区别与使用场景",
    html: `<p style="margin-top:0;">应用提供三种导出，分别对应「迁移到 Obsidian」「分享书摘文章」「本应用安全备份」三种需求：</p>
      <ul style="padding-left:18px;margin:8px 0;">
        <li><b>📦 导出知识库 (.zip)</b>（卡片盒右上角 &amp; ⚙️ 设置页）：生成标准多文件夹 <b>Obsidian 仓库</b>（<code>00_首页与总览.md</code>、<code>01_主题索引(MOC)/</code>、<code>02_永久卡片盒/</code>、<code>03_关联书摘/</code>、<code>04_闪念草稿箱/</code>）。解压后用 Obsidian「打开本地仓库」即可直接使用 <code>[[双链]]</code>、YAML 属性和关系图谱。</li>
        <li><b>📤 导出书摘 (.md)</b>（书摘整理子页）：仅把当前筛选出的已整理书摘导出为单个 Markdown 文档，适合发长文、粘贴到 Notion 或打印复盘。</li>
        <li><b>🕒 应用内 7 天自动快照（手机/电脑通用）</b>：每天首次打开自动静默保存 1 份（最多滚动保留 7 份），适合<b>误删、误改卡片时一键回滚</b>。</li>
        <li><b>💾 外部全量备份 (.json) / 电脑 7 份滚动文件夹</b>：文件名自动带时间戳；电脑端绑定目录后自动在 <code>weread-notes-backups</code> 内滚动保留最新 7 份并支持「⚡ 一键恢复最新备份」；手机端可直接导出单份 <code>.json</code> 存到手机文件或网盘。</li>
      </ul>
      <div style="font-weight:700;color:#0f172a;margin:8px 0 4px;">⚠️ 注意事项</div>
      <p style="margin:4px 0 0;">自动快照存在浏览器内部，<b>换设备、重装或清理浏览器缓存前</b>请务必保留一份外部 <b>.json</b> 备份；<code>.zip</code> 是给 Obsidian 阅读用的，恢复本应用数据请导入 <code>.json</code>。</p>`
  },
  shelf: {
    title: "📚 书架与年度统计功能说明",
    html: `<p style="margin-top:0;"><b>定位</b>：把「书架书单」与「年度/月度阅读统计」合并在同一页，上方按年份/月份统计，下方用独立状态看板与评分筛选细筛书单。</p>
      <ul style="padding-left:18px;margin:6px 0;">
        <li><b>顶部年份胶囊（支持页内左右滑切换）</b>：位于 4 格统计上方，按「全部年份 / 具体年份」切换；展开某年并选中具体月份后，胶囊会同步显示为该月份（如 <code>2026 年 12 月</code>）。</li>
        <li><b>4 格统计 + 默认收起年度分布</b>：实时汇总当前年份/月份的「读完/书架」「累计已读万字」「累计时长与日均（同步微信读书后自动采用官方累计阅读时长）」「我的均分（已读完/弃读均分）」。下方「📅 年度阅读分布」默认收起不占屏，点击可展开各年或 12 个月，点选后原地同步刷新。</li>
        <li><b>独立状态看板（随年份/月份联动）</b>：无论选「全部年份」、某一年还是某一月，下方都会显示对应的 <code>全部在架</code> / <code>已读完</code> / <code>在读中</code> / <code>已弃读</code> 看板卡片与数量，点选即可细筛书单。</li>
        <li><b>滑动快捷打分 &amp; 三态评分管理</b>：在读书目不提前打分；已读完和已弃读均支持评分。点评分按钮弹出 4~10 分滑动与快捷打分窗；蓝色 <code>我的 X.X</code> 为手动评分，虚线紫色 <code>微信评 X.X</code> 为微信读书评价自动换算分（推荐8 / 一般6 / 不行4，点开确认即转正，手动清空后不再被同步覆盖）；点右侧排序按钮可按 <code>时间 / 编辑时间 / 时长 / 评分</code> 排序，并一键按 <code>手动 / 微信自动 / 未评分</code> 筛选。</li>
        <li><b>查豆瓣评分 &amp; 微信读书直达</b>：缺豆瓣分时点绿色 <code>📱 查豆瓣评分</code> 跳转豆瓣搜索，返回本应用后自动弹出豆瓣快捷评分框；点 <code>📱 微信读书</code> 优先直接唤起微信读书 App 打开本书。</li>
      </ul>`
  },
  annual: {
    title: "📚 书架与年度统计功能说明",
    html: `<p style="margin-top:0;">书架与年度统计已合并至同一界面：顶部年份胶囊控制时间范围（选年度显示年度、选月份显示月份），年度阅读分布默认收起，下方独立保留「全部在架 / 已读完 / 在读中 / 已弃读」状态看板，并随当前年份/月份实时联动。</p>`
  },
  bookDetail: {
    title: "📖 单本书详情页说明",
    html: `<p style="margin-top:0;"><b>定位</b>：集中查看一本书的阅读进度、累计时长、我的书评以及本书所有划线与想法。</p>
      <ul style="padding-left:18px;margin:6px 0;">
        <li><b>一键「✅ 标记已读完」</b>：点击即可将本书标记为已读完并自动锁定进度为 <code>100%</code>，后续再次同步微信读书或导入文件也不会覆盖该进度。</li>
        <li><b>写书评与读后感</b>：点「✏️ 编辑评价」可随时记录整本书的收获，失去焦点自动保存。</li>
        <li><b>划线直接沉淀卡片</b>：每条划线下方都支持一键 <code>🧬 提炼永久卡</code> 或 <code>📎 挂入</code> 已有永久卡。</li>
        <li><b>快捷评分与书籍信息</b>：已读完或已弃读的书点「我的评分 / 微信评」或「豆瓣评分」直接弹出评分弹窗（支持 4~10 分拖动滑块、快捷分值或直接输入，微信自动换算分点击确认即转为你的手动评分）；如需改作者、字数、日期或标记弃读，点右上角「✏️ 编辑」即可。</li>
      </ul>`
  },
  reviewRevisit: {
    title: "🧠 重温永久卡说明",
    html: `<p style="margin-top:0;"><b>定位</b>：定期随机抽检你写过的永久卡片，通过间隔重温加深理解，顺手完善观点和补连新双链。</p>
      <ul style="padding-left:18px;margin:6px 0;">
        <li>点「换一批」抽取新的永久卡，点「✏️ 编辑」可顺手润色表述或增加关联卡片；在页面空白处左右滑可在「消化新书摘 ↔ 重温永久卡」之间切换。</li>
        <li>点下方原书书摘胶囊可在浮窗中回看原始出处，不打断重温节奏。</li>
      </ul>`
  },
  settings: {
    title: "⚙️ 设置与数据安全说明",
    html: `<p style="margin-top:0;"><b>定位</b>：统一管理微信读书同步、7 天自动快照、外部备份恢复与常用工具，分为 3 个标签页：</p>
      <ul style="padding-left:18px;margin:6px 0;">
        <li><b>📥 同步导入</b>：填写微信读书密钥（仅存本机）后，每天首次打开会自动检查是否有新数据并弹窗询问，也可随时点顶部 <code>🔄 导入最新</code> 一键同步书架进度、时长、笔记与官方累计时长；导入真实数据或新建卡片后，未编辑过的示例书目和划线会自动清理。</li>
        <li><b>💾 备份恢复</b>：内置每天自动保存的 7 天快照（防误删回滚），以及 <code>.json</code> 全量备份（换设备时推荐选「智能增量合并」无损汇总）。</li>
        <li><b>🛠️ 偏好工具</b>：开启编辑器自动保存、管理标签、进入回收站恢复误删内容，或查看完整使用手册。</li>
      </ul>`
  }
};

function openContextualHelp() {
  const settingsOpen = !document.getElementById("settingsModal")?.classList.contains("hidden");
  if (settingsOpen) {
    openHelpPopover("settings");
    return;
  }
  if (currentTabName === "review") {
    const isRevisit = typeof currentReviewMode !== "undefined" && currentReviewMode === "zettel";
    openHelpPopover(isRevisit ? "reviewRevisit" : "review");
    return;
  }
  if (currentTabName === "shelf") {
    const inDetail = !document.getElementById("shelfDetailView")?.classList.contains("hidden");
    openHelpPopover(inDetail ? "bookDetail" : "shelf");
    return;
  }
  if (currentTabName === "vault") {
    const modeMap = { zettel: "zettel", moc: "moc", graph: "graph", lit: "lit" };
    openHelpPopover(modeMap[currentVaultMode] || "zettel");
    return;
  }
  openHelpPopover("review");
}

function openHelpPopover(key = "review") {
  const item = (typeof buildManualPopover === "function" ? buildManualPopover(key) : null)
    || HELP_POPOVERS[key]
    || HELP_POPOVERS.review;
  const modal = document.getElementById("helpPopoverModal");
  if (!modal) return;
  document.getElementById("helpPopoverTitle").textContent = item.title;
  document.getElementById("helpPopoverBody").innerHTML = item.html;
  const inManual = !document.getElementById("manualOverlay")?.classList.contains("hidden");
  const secArg = item.secId ? `'${item.secId}'` : "''";
  const itemArg = item.firstItemId ? `'${item.firstItemId}'` : "''";
  document.getElementById("helpPopoverFoot").innerHTML = inManual
    ? `<span class="muted" style="font-size:12px;">关闭浮窗即可继续阅读原位置</span><button type="button" class="secondary" style="padding:5px 12px;font-size:12.5px;" onclick="closeHelpPopover()">知道了</button>`
    : `<button type="button" class="ghost" style="padding:5px 10px;font-size:12px;" onclick="closeHelpPopover(); openFullManual(${secArg}, ${itemArg});">📖 在完整手册中查看</button><button type="button" class="secondary" style="padding:5px 12px;font-size:12.5px;" onclick="closeHelpPopover()">知道了</button>`;
  modal.classList.remove("hidden");
  pushNavState({ tab: currentTabName, view: "modal-help-popover" });
}

function closeHelpPopover() {
  document.getElementById("helpPopoverModal")?.classList.add("hidden");
}

function openFullManual(targetSecId = "", targetItemId = "") {
  const overlay = document.getElementById("manualOverlay");
  if (!overlay) return;
  if (typeof renderFullManualDom === "function") renderFullManualDom();
  if (typeof clearManualSearch === "function") clearManualSearch();
  manualScrollStack = [];
  updateManualBackBtn();
  toggleManualToc(false);
  overlay.classList.remove("hidden");
  document.body.style.overflow = "hidden";
  pushNavState({ tab: currentTabName, view: "modal-help" });
  requestAnimationFrame(() => {
    if (targetItemId && typeof jumpManualToItem === "function") {
      jumpManualToItem(targetItemId, targetSecId, false);
    } else if (targetSecId && typeof jumpManualSection === "function") {
      jumpManualSection(targetSecId, false);
    } else {
      overlay.scrollTop = 0;
    }
  });
}

function openHelpGuide(key = "workflow") {
  if (!key || key === "workflow") {
    openFullManual();
  } else {
    openHelpPopover(key);
  }
}

function closeHelpGuide() {
  document.getElementById("manualOverlay")?.classList.add("hidden");
  if (!graphFullscreen) document.body.style.overflow = "";
  manualScrollStack = [];
  updateManualBackBtn();
}

// --- 电脑端全局 Esc 键退出当前对话框 / 全屏图谱 ---
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || e.isComposing) return;
  if (closeTopModalStep(false)) {
    e.preventDefault();
    return;
  }
  if (typeof graphFullscreen !== "undefined" && graphFullscreen && typeof toggleGraphFullscreen === "function") {
    toggleGraphFullscreen(false);
    e.preventDefault();
    return;
  }
  const detailEl = document.getElementById("shelfDetailView");
  if (detailEl && !detailEl.classList.contains("hidden") && typeof closeBookDetail === "function") {
    closeBookDetail();
    e.preventDefault();
  }
});

// --- 全局双击手势支持（兼容手机双点与电脑双击，精准定位输入框与光标位置） ---
(function initGlobalDoubleTap() {
  let lastTapTarget = null;
  let lastTapTime = 0;
  let lastTouchStartPos = null;
  let lastTouchEndTs = 0;

  const isInteractiveChild = (el) => {
    if (document.documentElement.classList.contains("ds-pick-active")) return true;
    return !!(el && el.closest && el.closest("button, a, input, textarea, select, label, #devStudioRoot, #devStudioPinLayer, .zettel-link-pill, .zettel-source-box, .moc-seq-item, .tag-btn, .clickable-title, .zettel-backlink-ctx-card, .zettel-unlinked-pill, .zettel-unlinked-box, .zettel-hier-crumb, .zettel-child-tree-item, .deck-rel-card, .deck-spine, .deck-ancestor-bar, .deck-upstream-drawer, canvas"));
  };

  const getCaretOffsetAtPoint = (x, y, fieldEl) => {
    if (!fieldEl || typeof x !== "number" || typeof y !== "number") return -1;
    try {
      let range = null;
      if (document.caretRangeFromPoint) {
        range = document.caretRangeFromPoint(x, y);
      } else if (document.caretPositionFromPoint) {
        const pos = document.caretPositionFromPoint(x, y);
        if (pos && pos.offsetNode) {
          range = document.createRange();
          range.setStart(pos.offsetNode, pos.offset);
          range.collapse(true);
        }
      }
      if (!range || !fieldEl.contains(range.startContainer)) return -1;
      const pre = document.createRange();
      pre.selectNodeContents(fieldEl);
      pre.setEnd(range.startContainer, range.startOffset);
      let txt = pre.toString();
      txt = txt.replace(/^(💭\s*当时想法：|📝\s*整理备注：|↩\s*来源书目：《?)/, "");
      return Math.max(0, txt.length);
    } catch (err) {
      return -1;
    }
  };

  const detectFieldAndOffset = (target, card, x, y) => {
    let fieldEl = target && target.closest ? target.closest("[data-dbl-field]") : null;
    let field = fieldEl ? fieldEl.dataset.dblField : "";
    if (!field && target && target.closest) {
      if (target.closest(".quote-box")) { fieldEl = target.closest(".quote-box"); field = "quote"; }
      else if (target.closest(".thought-box")) { fieldEl = target.closest(".thought-box"); field = "thought"; }
      else if (target.closest(".card-full-title")) { fieldEl = target.closest(".card-full-title"); field = "title"; }
    }
    const offset = fieldEl ? getCaretOffsetAtPoint(x, y, fieldEl) : -1;
    return { field, offset };
  };

  const triggerDblAction = (card, target, x, y) => {
    const act = card.dataset.dblAction;
    const id = card.dataset.dblId;
    if (!act || !id) return;
    const { field, offset } = detectFieldAndOffset(target, card, x, y);
    if (act === "zettel") openZettelModal(id, "", field || "body", offset);
    else if (act === "moc") openMocModal(id, field || "title", offset);
    else if (act === "card-editor" || act === "note-edit") openNoteEditModal(id, field || "quote", offset);
    else if (act === "book-edit") openBookEditModal(id);
    else if (act === "book-review") toggleBookReviewEdit(true, offset);
  };

  // 桌面端原生双击
  document.addEventListener("dblclick", (e) => {
    if (Date.now() - lastTouchEndTs < 700) return;
    if (isInteractiveChild(e.target)) return;
    const card = e.target.closest && e.target.closest("[data-dbl-action]");
    if (card) triggerDblAction(card, e.target, e.clientX, e.clientY);
  });

  // 手机端双点检测（防滚动误触）
  document.addEventListener("touchstart", (e) => {
    if (e.touches.length === 1) {
      lastTouchStartPos = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    } else {
      lastTouchStartPos = null;
    }
  }, { passive: true });

  document.addEventListener("touchend", (e) => {
    lastTouchEndTs = Date.now();
    if (!lastTouchStartPos || !e.changedTouches || !e.changedTouches.length) return;
    const t = e.changedTouches[0];
    if (Math.hypot(t.clientX - lastTouchStartPos.x, t.clientY - lastTouchStartPos.y) > 14) {
      lastTapTarget = null;
      return;
    }
    if (isInteractiveChild(e.target)) {
      lastTapTarget = null;
      return;
    }
    const card = e.target.closest && e.target.closest("[data-dbl-action]");
    if (!card) {
      lastTapTarget = null;
      return;
    }
    const now = Date.now();
    if (lastTapTarget === card && now - lastTapTime < 340) {
      lastTapTarget = null;
      lastTapTime = 0;
      triggerDblAction(card, e.target, t.clientX, t.clientY);
    } else {
      lastTapTarget = card;
      lastTapTime = now;
    }
  }, { passive: true });
})();


// ==================== v2.0.0 功能控制器：更新日志、书摘标签管理、衍生雏形卡、主题卡自然涌现 ====================

let draftPendingSpawns = [];
let activeSeedReviewQueue = [];
let activeSeedReviewIndex = 0;
let spawnModalContext = { sourceType: "blank", noteId: "" };
let lastFilteredZettelIds = [];

function openChangelogModal() {
  const m = document.getElementById("changelogModal");
  if (!m) return;
  m.classList.remove("hidden");
  pushNavState({ tab: currentTabName, view: "modal-changelog" });
}
function closeChangelogModal() {
  document.getElementById("changelogModal")?.classList.add("hidden");
}

// --- 统一标签管理（书摘漏斗标签 + 永久卡主题词标签） ---
let activeTagManagerTab = "note"; // "note" | "zettel"

function _ensureEditablePurposeTags() {
  if (!appPrefs.notePurposeTags || !Array.isArray(appPrefs.notePurposeTags) || !appPrefs.notePurposeTags.length) {
    appPrefs.notePurposeTags = NOTE_PURPOSE_TAGS.map((t) => ({ ...t, hidden: false }));
  }
  return appPrefs.notePurposeTags;
}

function _getNotesWithTag(tagName) {
  return notes.filter((n) => (noteEdits[n.id]?.tags || []).includes(tagName));
}

function _getZettelsWithTag(tagName) {
  return (zettelCards || []).filter((z) => (z.tags || []).includes(tagName));
}

function switchTagManagerTab(tab) {
  activeTagManagerTab = tab === "zettel" ? "zettel" : "note";
  const box = document.getElementById("tagManagerActionBox");
  if (box) { box.classList.add("hidden"); box.replaceChildren(); }
  const noteBtn = document.getElementById("tagMgrTabNoteBtn");
  const zetBtn = document.getElementById("tagMgrTabZettelBtn");
  if (noteBtn) noteBtn.classList.toggle("active", activeTagManagerTab === "note");
  if (zetBtn) zetBtn.classList.toggle("active", activeTagManagerTab === "zettel");
  const iconInp = document.getElementById("tagMgrNewIcon");
  const nameInp = document.getElementById("tagMgrNewName");
  if (iconInp) iconInp.classList.toggle("hidden", activeTagManagerTab === "zettel");
  if (nameInp) {
    nameInp.placeholder = activeTagManagerTab === "zettel"
      ? "新主题词标签（如：系统思维）"
      : "新书摘标签名（如：案例/故事）";
  }
  renderTagManagerModal();
}

function openTagManagerModal(initialTab = "note") {
  const m = document.getElementById("tagManagerModal");
  if (!m) return;
  switchTagManagerTab(initialTab);
  m.classList.remove("hidden");
  pushNavState({ tab: currentTabName, view: "modal-tag-manager" });
}

function closeTagManagerModal() {
  document.getElementById("tagManagerModal")?.classList.add("hidden");
}

function addTagFromManager() {
  if (activeTagManagerTab === "zettel") addCustomZettelTopicTag();
  else addCustomPurposeTag();
}

function renderTagManagerModal() {
  const listEl = document.getElementById("tagManagerList");
  const warnEl = document.getElementById("tagManagerLimitWarn");
  const descEl = document.getElementById("tagManagerDesc");
  if (!listEl) return;

  if (activeTagManagerTab === "zettel") {
    if (descEl) {
      descEl.innerHTML = "永久卡标签用于<b>跨书检索与主题自动涌现</b>（同一主题词攒够 3 张卡会自动提示归纳为主题索引）。改名、合并或删除时可查看受影响的永久卡列表。";
    }
    const hiddenSet = new Set((appPrefs && Array.isArray(appPrefs.hiddenZettelTags)) ? appPrefs.hiddenZettelTags : []);
    const allTopicTags = getAllAvailableTags(true);
    const activeTopicCount = allTopicTags.filter((t) => !hiddenSet.has(t)).length;
    if (warnEl) {
      if (activeTopicCount >= 18) {
        warnEl.classList.remove("hidden");
        warnEl.innerHTML = `💡 当前启用的永久卡主题词已有 <b>${activeTopicCount}</b> 个。把含义相近的词合并（例如“习惯养成”合并到“习惯与行动”），能让同主题卡片更容易攒够 3 张自然涌现主题索引。`;
      } else {
        warnEl.classList.add("hidden");
        warnEl.replaceChildren();
      }
    }
    if (!allTopicTags.length) {
      listEl.innerHTML = `<div class="muted" style="font-size:12.5px;padding:8px 0;">暂无永久卡标签，可在上方添加。</div>`;
      return;
    }
    listEl.innerHTML = allTopicTags.map((t) => {
      const usedCnt = _getZettelsWithTag(t).length;
      const isHidden = hiddenSet.has(t);
      const enc = escAttr(t);
      return `<div class="tag-mgr-row${isHidden ? " is-hidden" : ""}">
        <div style="min-width:0;flex:1;">
          <div style="font-weight:700;font-size:13px;color:#0f172a;">#${escapeHtml(t)} ${isHidden ? '<span class="muted" style="font-weight:400;">(已隐藏)</span>' : ""}</div>
          <div class="muted" style="font-size:11.5px;">已用于 ${usedCnt} 张永久卡（含雏形卡）</div>
        </div>
        <div class="row" style="gap:4px;flex-shrink:0;">
          <button type="button" class="ghost" style="padding:3px 7px;font-size:11.5px;" onclick="promptRenameZettelTopicTag('${enc}')">改名</button>
          <button type="button" class="ghost" style="padding:3px 7px;font-size:11.5px;" onclick="toggleHideZettelTopicTag('${enc}')">${isHidden ? "恢复显示" : "隐藏"}</button>
          <button type="button" class="danger-ghost" style="padding:3px 7px;font-size:11.5px;" onclick="promptDeleteZettelTopicTag('${enc}')">删除</button>
        </div>
      </div>`;
    }).join("");
    return;
  }

  if (descEl) {
    descEl.innerHTML = "书摘标签用来在回顾时 1 秒分流原料（不会带入永久卡）。建议保持在 <b>4~6 个</b>，便于快速筛选高价值洞察。";
  }
  const allTags = getAllPurposeTags();
  const activeCount = allTags.filter((t) => !t.hidden && !t.mute).length;
  if (warnEl) {
    if (activeCount >= 8) {
      warnEl.classList.remove("hidden");
      warnEl.innerHTML = `⚠️ 当前启用的书摘标签已有 <b>${activeCount}</b> 个。书摘标签的作用是“1 秒快速分流”，太多会导致打标纠结、漏斗失焦——建议将不常用的标签隐藏或合并，保持在 4~6 个最佳。`;
    } else {
      warnEl.classList.add("hidden");
      warnEl.replaceChildren();
    }
  }
  listEl.innerHTML = allTags.map((t) => {
    const usedCnt = _getNotesWithTag(t.name).length;
    const enc = escAttr(t.name);
    if (t.mute) {
      return `<div class="tag-mgr-row">
        <div><b>${escapeHtml(t.icon)} ${escapeHtml(t.name)}</b> <span class="muted" style="font-size:11.5px;">（系统静音标签 · ${usedCnt} 条书摘）</span></div>
        <span class="muted" style="font-size:11.5px;">内置保留</span>
      </div>`;
    }
    return `<div class="tag-mgr-row${t.hidden ? " is-hidden" : ""}">
      <div style="min-width:0;flex:1;">
        <div style="font-weight:700;font-size:13px;color:#0f172a;">${escapeHtml(t.icon)} ${escapeHtml(t.name)} ${t.hidden ? '<span class="muted" style="font-weight:400;">(已隐藏)</span>' : ""}</div>
        <div class="muted" style="font-size:11.5px;">已标记 ${usedCnt} 条书摘</div>
      </div>
      <div class="row" style="gap:4px;flex-shrink:0;">
        <button type="button" class="ghost" style="padding:3px 7px;font-size:11.5px;" onclick="promptRenamePurposeTag('${enc}')">改名</button>
        <button type="button" class="ghost" style="padding:3px 7px;font-size:11.5px;" onclick="toggleHidePurposeTag('${enc}')">${t.hidden ? "恢复显示" : "隐藏"}</button>
        <button type="button" class="danger-ghost" style="padding:3px 7px;font-size:11.5px;" onclick="promptDeletePurposeTag('${enc}')">删除</button>
      </div>
    </div>`;
  }).join("");
}

function _afterPurposeTagChanged() {
  savePrefsOnly();
  syncVersionBadges();
  syncVaultTagOptions();
  renderTagManagerModal();
  renderVault();
  if (currentBatch.length) renderCarousel();
}

function _afterZettelTopicTagChanged() {
  savePrefsOnly();
  saveCustomTagsOnly();
  saveZettelsOnly();
  renderTagManagerModal();
  renderZettelTagPicker();
  refreshAllCardViews();
}

function addCustomZettelTopicTag() {
  const nameEl = document.getElementById("tagMgrNewName");
  const name = (nameEl?.value || "").trim().replace(/^#+/, "");
  if (!name) { showToast("请输入新主题词标签"); return; }
  const existing = getAllAvailableTags(true);
  if (existing.includes(name)) {
    // 若之前被隐藏则恢复显示
    if (Array.isArray(appPrefs.hiddenZettelTags) && appPrefs.hiddenZettelTags.includes(name)) {
      appPrefs.hiddenZettelTags = appPrefs.hiddenZettelTags.filter((x) => x !== name);
      _afterZettelTopicTagChanged();
      showToast(`已恢复显示永久卡标签「#${name}」`);
      return;
    }
    showToast(`永久卡标签「#${name}」已存在`);
    return;
  }
  if (!customTags.includes(name)) customTags.push(name);
  if (Array.isArray(appPrefs.deletedPresetTopicTags)) {
    appPrefs.deletedPresetTopicTags = appPrefs.deletedPresetTopicTags.filter((x) => x !== name);
  }
  if (nameEl) nameEl.value = "";
  _afterZettelTopicTagChanged();
  showToast(`已添加永久卡标签「#${name}」`);
}

function toggleHideZettelTopicTag(encodedName) {
  const name = decodeURIComponent(encodedName);
  appPrefs.hiddenZettelTags = Array.isArray(appPrefs.hiddenZettelTags) ? appPrefs.hiddenZettelTags : [];
  const wasHidden = appPrefs.hiddenZettelTags.includes(name);
  if (wasHidden) {
    appPrefs.hiddenZettelTags = appPrefs.hiddenZettelTags.filter((x) => x !== name);
  } else {
    appPrefs.hiddenZettelTags.push(name);
  }
  _afterZettelTopicTagChanged();
  showToast(wasHidden ? `已恢复显示永久卡标签「#${name}」` : `已从选项隐藏「#${name}」，历史永久卡记录保持不变`);
}

function promptRenameZettelTopicTag(encodedName) {
  const oldName = decodeURIComponent(encodedName);
  const affected = _getZettelsWithTag(oldName);
  const box = document.getElementById("tagManagerActionBox");
  if (!box) return;
  const previewList = affected.slice(0, 6).map((z) => `<li>${z.isSeed ? "🌱 " : ""}${escapeHtml(z.code)} ${escapeHtml((z.title || "未命名").slice(0, 28))}</li>`).join("");
  box.classList.remove("hidden");
  box.innerHTML = `
    <div style="font-weight:700;font-size:13px;color:#92400e;margin-bottom:6px;">✏️ 重命名永久卡标签「#${escapeHtml(oldName)}」</div>
    <div class="row" style="gap:6px;margin-bottom:8px;">
      <input type="text" id="tagMgrRenameInput" value="${escapeHtml(oldName)}" style="flex:1;font-size:12.5px;background:#fff;" />
    </div>
    ${affected.length ? `
      <div style="font-size:12px;color:#78350f;margin-bottom:6px;">该标签下已有 <b>${affected.length}</b> 张永久卡：</div>
      <ul style="margin:0 0 8px;padding-left:18px;font-size:11.5px;color:#475569;max-height:110px;overflow:auto;">${previewList}${affected.length > 6 ? `<li>…等共 ${affected.length} 张</li>` : ""}</ul>
    ` : `<div class="muted" style="font-size:12px;margin-bottom:8px;">当前没有永久卡使用此标签，可直接改名。</div>`}
    <div class="row" style="gap:6px;flex-wrap:wrap;justify-content:flex-end;">
      <button type="button" class="ghost" style="padding:4px 9px;font-size:12px;" onclick="document.getElementById('tagManagerActionBox').classList.add('hidden')">取消</button>
      ${affected.length ? `<button type="button" class="secondary" style="padding:4px 9px;font-size:12px;" onclick="executeRenameZettelTopicTag('${escAttr(oldName)}', false)">仅改选项名（保留历史记录）</button>` : ""}
      <button type="button" style="padding:4px 10px;font-size:12px;" onclick="executeRenameZettelTopicTag('${escAttr(oldName)}', true)">${affected.length ? "确认并同步更新已有永久卡" : "确认改名"}</button>
    </div>
  `;
}

function executeRenameZettelTopicTag(encodedOld, syncCards) {
  const oldName = decodeURIComponent(encodedOld);
  const newName = (document.getElementById("tagMgrRenameInput")?.value || "").trim().replace(/^#+/, "");
  if (!newName || newName === oldName) { showToast("请输入不同的新标签名"); return; }
  if (!customTags.includes(newName)) customTags.push(newName);
  customTags = customTags.filter((x) => x !== oldName);
  if (PRESET_TOPIC_TAGS.includes(oldName)) {
    appPrefs.deletedPresetTopicTags = Array.isArray(appPrefs.deletedPresetTopicTags) ? appPrefs.deletedPresetTopicTags : [];
    if (!appPrefs.deletedPresetTopicTags.includes(oldName)) appPrefs.deletedPresetTopicTags.push(oldName);
  }
  if (syncCards) {
    (zettelCards || []).forEach((z) => {
      if (Array.isArray(z.tags) && z.tags.includes(oldName)) {
        z.tags = [...new Set(z.tags.map((t) => (t === oldName ? newName : t)))];
      }
    });
  }
  document.getElementById("tagManagerActionBox")?.classList.add("hidden");
  _afterZettelTopicTagChanged();
  showToast(`已将永久卡标签「#${oldName}」改名为「#${newName}」`);
}

function promptDeleteZettelTopicTag(encodedName) {
  const tagName = decodeURIComponent(encodedName);
  const affected = _getZettelsWithTag(tagName);
  const box = document.getElementById("tagManagerActionBox");
  if (!box) return;
  const otherTags = getAllAvailableTags(false).filter((t) => t !== tagName);
  const previewList = affected.slice(0, 6).map((z) => `<li>${z.isSeed ? "🌱 " : ""}${escapeHtml(z.code)} ${escapeHtml((z.title || "未命名").slice(0, 28))}</li>`).join("");
  box.classList.remove("hidden");
  box.innerHTML = `
    <div style="font-weight:700;font-size:13px;color:#b91c1c;margin-bottom:6px;">🗑️ 删除永久卡标签「#${escapeHtml(tagName)}」</div>
    ${affected.length ? `
      <div style="font-size:12px;color:#78350f;margin-bottom:6px;">有 <b>${affected.length}</b> 张永久卡正在使用该标签：</div>
      <ul style="margin:0 0 8px;padding-left:18px;font-size:11.5px;color:#475569;max-height:110px;overflow:auto;">${previewList}${affected.length > 6 ? `<li>…等共 ${affected.length} 张</li>` : ""}</ul>
      ${otherTags.length ? `
        <div class="row" style="gap:6px;margin-bottom:8px;">
          <span style="font-size:12px;">合并目标：</span>
          <select id="tagMgrMergeTarget" style="flex:1;font-size:12px;">
            ${otherTags.map((t) => `<option value="${escapeHtml(t)}">#${escapeHtml(t)}</option>`).join("")}
          </select>
          <button type="button" class="secondary" style="padding:4px 9px;font-size:12px;" onclick="executeDeleteZettelTopicTag('${escAttr(tagName)}', 'merge')">合并并删除</button>
        </div>
      ` : ""}
    ` : `<div class="muted" style="font-size:12px;margin-bottom:8px;">当前没有永久卡使用此标签，可直接安全删除。</div>`}
    <div class="row" style="gap:6px;flex-wrap:wrap;justify-content:flex-end;">
      <button type="button" class="ghost" style="padding:4px 9px;font-size:12px;" onclick="document.getElementById('tagManagerActionBox').classList.add('hidden')">取消</button>
      ${affected.length ? `<button type="button" class="secondary" style="padding:4px 9px;font-size:12px;" onclick="executeDeleteZettelTopicTag('${escAttr(tagName)}', 'hide')">仅从选项隐藏、保留历史卡片记录</button>` : ""}
      <button type="button" class="danger-ghost" style="padding:4px 10px;font-size:12px;border:1px solid #fecaca;" onclick="executeDeleteZettelTopicTag('${escAttr(tagName)}', 'clear')">${affected.length ? "删除并同时清除卡片标签" : "确认删除"}</button>
    </div>
  `;
}

function executeDeleteZettelTopicTag(encodedName, mode) {
  const tagName = decodeURIComponent(encodedName);
  if (mode === "hide") {
    appPrefs.hiddenZettelTags = Array.isArray(appPrefs.hiddenZettelTags) ? appPrefs.hiddenZettelTags : [];
    if (!appPrefs.hiddenZettelTags.includes(tagName)) appPrefs.hiddenZettelTags.push(tagName);
    document.getElementById("tagManagerActionBox")?.classList.add("hidden");
    _afterZettelTopicTagChanged();
    showToast(`已从选项隐藏「#${tagName}」，历史永久卡记录完整保留`);
    return;
  }
  const mergeTarget = mode === "merge" ? (document.getElementById("tagMgrMergeTarget")?.value || "") : "";
  if (mode === "clear" || (mode === "merge" && mergeTarget)) {
    (zettelCards || []).forEach((z) => {
      if (Array.isArray(z.tags) && z.tags.includes(tagName)) {
        if (mode === "merge" && mergeTarget) {
          z.tags = [...new Set(z.tags.map((t) => (t === tagName ? mergeTarget : t)))];
        } else {
          z.tags = z.tags.filter((t) => t !== tagName);
        }
      }
    });
  }
  customTags = customTags.filter((x) => x !== tagName);
  if (PRESET_TOPIC_TAGS.includes(tagName)) {
    appPrefs.deletedPresetTopicTags = Array.isArray(appPrefs.deletedPresetTopicTags) ? appPrefs.deletedPresetTopicTags : [];
    if (!appPrefs.deletedPresetTopicTags.includes(tagName)) appPrefs.deletedPresetTopicTags.push(tagName);
  }
  if (Array.isArray(appPrefs.hiddenZettelTags)) {
    appPrefs.hiddenZettelTags = appPrefs.hiddenZettelTags.filter((x) => x !== tagName);
  }
  document.getElementById("tagManagerActionBox")?.classList.add("hidden");
  _afterZettelTopicTagChanged();
  showToast(mode === "merge" ? `已将「#${tagName}」合并到「#${mergeTarget}」并删除` : `已删除永久卡标签「#${tagName}」`);
}

function addCustomPurposeTag() {
  const iconEl = document.getElementById("tagMgrNewIcon");
  const nameEl = document.getElementById("tagMgrNewName");
  const name = (nameEl?.value || "").trim();
  const icon = (iconEl?.value || "").trim() || "🏷️";
  if (!name) { showToast("请输入新标签名"); return; }
  const list = _ensureEditablePurposeTags();
  if (list.some((x) => x.name === name)) {
    showToast(`标签「${name}」已存在`);
    return;
  }
  const muteIdx = list.findIndex((x) => x.mute);
  const item = { name, icon, desc: "自定义书摘筛选标签", mute: false, hidden: false };
  if (muteIdx >= 0) list.splice(muteIdx, 0, item);
  else list.push(item);
  if (nameEl) nameEl.value = "";
  if (iconEl) iconEl.value = "";
  _afterPurposeTagChanged();
  const activeCount = list.filter((t) => !t.hidden && !t.mute).length;
  showToast(activeCount >= 8 ? `已添加「${name}」（当前已有 ${activeCount} 个，建议精简）` : `已添加书摘标签「${name}」`);
}

function toggleHidePurposeTag(encodedName) {
  const name = decodeURIComponent(encodedName);
  const list = _ensureEditablePurposeTags();
  const item = list.find((x) => x.name === name);
  if (!item || item.mute) return;
  item.hidden = !item.hidden;
  _afterPurposeTagChanged();
  showToast(item.hidden ? `已从选项隐藏「${name}」，历史书摘记录保持不变` : `已恢复显示「${name}」`);
}

function promptRenamePurposeTag(encodedName) {
  const oldName = decodeURIComponent(encodedName);
  const affected = _getNotesWithTag(oldName);
  const box = document.getElementById("tagManagerActionBox");
  if (!box) return;
  const previewList = affected.slice(0, 6).map((n) => `<li>${escapeHtml(formatNoteSource(n, { contentFirst: true, maxQuoteLen: 26 }))}</li>`).join("");
  box.classList.remove("hidden");
  box.innerHTML = `
    <div style="font-weight:700;font-size:13px;color:#92400e;margin-bottom:6px;">✏️ 重命名书摘标签「${escapeHtml(oldName)}」</div>
    <div class="row" style="gap:6px;margin-bottom:8px;">
      <input type="text" id="tagMgrRenameInput" value="${escapeHtml(oldName)}" style="flex:1;font-size:12.5px;background:#fff;" />
    </div>
    ${affected.length ? `
      <div style="font-size:12px;color:#78350f;margin-bottom:6px;">该标签下已有 <b>${affected.length}</b> 条书摘：</div>
      <ul style="margin:0 0 8px;padding-left:18px;font-size:11.5px;color:#475569;max-height:110px;overflow:auto;">${previewList}${affected.length > 6 ? `<li>…等共 ${affected.length} 条</li>` : ""}</ul>
    ` : `<div class="muted" style="font-size:12px;margin-bottom:8px;">当前没有书摘使用此标签，可直接改名。</div>`}
    <div class="row" style="gap:6px;flex-wrap:wrap;justify-content:flex-end;">
      <button type="button" class="ghost" style="padding:4px 9px;font-size:12px;" onclick="document.getElementById('tagManagerActionBox').classList.add('hidden')">取消</button>
      ${affected.length ? `<button type="button" class="secondary" style="padding:4px 9px;font-size:12px;" onclick="executeRenamePurposeTag('${escAttr(oldName)}', false)">仅改选项名（保留历史记录）</button>` : ""}
      <button type="button" style="padding:4px 10px;font-size:12px;" onclick="executeRenamePurposeTag('${escAttr(oldName)}', true)">${affected.length ? "确认并同步更新已有书摘" : "确认改名"}</button>
    </div>
  `;
}

function executeRenamePurposeTag(encodedOld, syncNotes) {
  const oldName = decodeURIComponent(encodedOld);
  const newName = (document.getElementById("tagMgrRenameInput")?.value || "").trim();
  if (!newName || newName === oldName) { showToast("请输入不同的新标签名"); return; }
  const list = _ensureEditablePurposeTags();
  if (list.some((x) => x.name === newName)) { showToast(`标签「${newName}」已存在`); return; }
  const item = list.find((x) => x.name === oldName);
  if (!item) return;
  item.name = newName;
  if (syncNotes) {
    notes.forEach((n) => {
      const e = noteEdits[n.id];
      if (e && Array.isArray(e.tags) && e.tags.includes(oldName)) {
        e.tags = [...new Set(e.tags.map((t) => (t === oldName ? newName : t)))];
      }
    });
    saveNoteEditsOnly();
  }
  document.getElementById("tagManagerActionBox")?.classList.add("hidden");
  _afterPurposeTagChanged();
  showToast(`已将「${oldName}」改名为「${newName}」`);
}

function promptDeletePurposeTag(encodedName) {
  const tagName = decodeURIComponent(encodedName);
  const affected = _getNotesWithTag(tagName);
  const box = document.getElementById("tagManagerActionBox");
  if (!box) return;
  const otherTags = getAllPurposeTags().filter((t) => !t.mute && !t.hidden && t.name !== tagName);
  const previewList = affected.slice(0, 6).map((n) => `<li>${escapeHtml(formatNoteSource(n, { contentFirst: true, maxQuoteLen: 26 }))}</li>`).join("");
  box.classList.remove("hidden");
  box.innerHTML = `
    <div style="font-weight:700;font-size:13px;color:#b91c1c;margin-bottom:6px;">🗑️ 删除书摘标签「${escapeHtml(tagName)}」</div>
    ${affected.length ? `
      <div style="font-size:12px;color:#78350f;margin-bottom:6px;">有 <b>${affected.length}</b> 条书摘正在使用该标签：</div>
      <ul style="margin:0 0 8px;padding-left:18px;font-size:11.5px;color:#475569;max-height:110px;overflow:auto;">${previewList}${affected.length > 6 ? `<li>…等共 ${affected.length} 条</li>` : ""}</ul>
      ${otherTags.length ? `
        <div class="row" style="gap:6px;margin-bottom:8px;">
          <span style="font-size:12px;">合并目标：</span>
          <select id="tagMgrMergeTarget" style="flex:1;font-size:12px;">
            ${otherTags.map((t) => `<option value="${escapeHtml(t.name)}">${escapeHtml(t.icon)} ${escapeHtml(t.name)}</option>`).join("")}
          </select>
          <button type="button" class="secondary" style="padding:4px 9px;font-size:12px;" onclick="executeDeletePurposeTag('${escAttr(tagName)}', 'merge')">合并并删除</button>
        </div>
      ` : ""}
    ` : `<div class="muted" style="font-size:12px;margin-bottom:8px;">当前没有书摘使用此标签，可直接安全删除。</div>`}
    <div class="row" style="gap:6px;flex-wrap:wrap;justify-content:flex-end;">
      <button type="button" class="ghost" style="padding:4px 9px;font-size:12px;" onclick="document.getElementById('tagManagerActionBox').classList.add('hidden')">取消</button>
      ${affected.length ? `<button type="button" class="secondary" style="padding:4px 9px;font-size:12px;" onclick="executeDeletePurposeTag('${escAttr(tagName)}', 'hide')">仅从选项隐藏、保留历史卡片记录</button>` : ""}
      <button type="button" class="danger-ghost" style="padding:4px 10px;font-size:12px;border:1px solid #fecaca;" onclick="executeDeletePurposeTag('${escAttr(tagName)}', 'clear')">${affected.length ? "删除并同时清除卡片标签" : "确认删除"}</button>
    </div>
  `;
}

function executeDeletePurposeTag(encodedName, mode) {
  const tagName = decodeURIComponent(encodedName);
  const list = _ensureEditablePurposeTags();
  if (mode === "hide") {
    const item = list.find((x) => x.name === tagName);
    if (item) item.hidden = true;
    document.getElementById("tagManagerActionBox")?.classList.add("hidden");
    _afterPurposeTagChanged();
    showToast(`已从选项隐藏「${tagName}」，历史书摘记录完整保留`);
    return;
  }
  const mergeTarget = mode === "merge" ? (document.getElementById("tagMgrMergeTarget")?.value || "") : "";
  if (mode === "clear" || (mode === "merge" && mergeTarget)) {
    notes.forEach((n) => {
      const e = noteEdits[n.id];
      if (e && Array.isArray(e.tags) && e.tags.includes(tagName)) {
        if (mode === "merge" && mergeTarget) {
          e.tags = [...new Set(e.tags.map((t) => (t === tagName ? mergeTarget : t)))];
        } else {
          e.tags = e.tags.filter((t) => t !== tagName);
        }
      }
    });
    saveNoteEditsOnly();
  }
  appPrefs.notePurposeTags = list.filter((x) => x.name !== tagName);
  document.getElementById("tagManagerActionBox")?.classList.add("hidden");
  _afterPurposeTagChanged();
  showToast(mode === "merge" ? `已将「${tagName}」合并到「${mergeTarget}」并删除` : `已删除书摘标签「${tagName}」`);
}

// --- 衍生下一张雏形卡队列 ---
function openSpawnSeedModal(sourceType, encodedNoteId, prefill = null) {
  const noteId = encodedNoteId ? decodeURIComponent(encodedNoteId) : "";
  spawnModalContext = { sourceType: sourceType || "blank", noteId };
  const previewEl = document.getElementById("spawnSeedSourcePreview");
  const titleInp = document.getElementById("spawnSeedTitleInput");
  const reasonInp = document.getElementById("spawnSeedReasonInput");
  const inheritChk = document.getElementById("spawnSeedInheritTopic");
  const hasPrefill = Boolean(prefill && typeof prefill === "object");
  if (titleInp) titleInp.value = hasPrefill && prefill.title ? String(prefill.title).trim() : "";
  if (reasonInp) reasonInp.value = hasPrefill && prefill.reason ? String(prefill.reason).trim() : "";
  if (inheritChk) inheritChk.checked = true;
  setSpawnSeedKind(hasPrefill && prefill.kind === "concept" ? "concept" : "insight");
  setSpawnSeedDir(hasPrefill && prefill.dir && LINK_COMPASS_DIRS[prefill.dir] ? prefill.dir : "S");

  if (previewEl) {
    if (noteId) {
      const n = notes.find((x) => x.id === noteId);
      const aiHint = hasPrefill ? `<div style="margin-top:4px;font-size:11.5px;color:#0f766e;">☁️ 已由云端 AI 预填方位、类型、标题与一句话联系，可直接确认或微调</div>` : "";
      previewEl.innerHTML = n
        ? `<b>🌱 由书摘升为雏形卡：</b>${escapeHtml(formatNoteSource(n))}<br/>“${escapeHtml((n.quote || "").slice(0, 120))}${(n.quote || "").length > 120 ? "…" : ""}”${aiHint}`
        : "🌱 顺手记下一张关联雏形卡";
      if (n && titleInp && !titleInp.value) titleInp.value = (n.quote || "").slice(0, 26);
    } else {
      previewEl.innerHTML = "🌱 保存当前永久卡后，将自动建立所选方位的双链并弹出这张雏形卡供你继续完善；随时可跳过留在卡片盒中。";
    }
  }
  document.getElementById("spawnSeedModal")?.classList.remove("hidden");
  pushNavState({ tab: currentTabName, view: "modal-spawn-seed" });
}

let _spawnSeedKind = "insight";
let _spawnSeedDir = "S";
function setSpawnSeedKind(kind) {
  _spawnSeedKind = kind === "concept" ? "concept" : "insight";
  document.getElementById("spawnKindInsightBtn")?.classList.toggle("active", _spawnSeedKind === "insight");
  document.getElementById("spawnKindConceptBtn")?.classList.toggle("active", _spawnSeedKind === "concept");
}
function setSpawnSeedDir(dir) {
  _spawnSeedDir = LINK_COMPASS_DIRS[dir] ? dir : "S";
  document.querySelectorAll("#spawnSeedCompassRow .compass-chip").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.dir === _spawnSeedDir);
  });
}

function closeSpawnSeedModal() {
  document.getElementById("spawnSeedModal")?.classList.add("hidden");
}

function confirmAddSpawnSeed() {
  const title = (document.getElementById("spawnSeedTitleInput")?.value || "").trim();
  const reason = (document.getElementById("spawnSeedReasonInput")?.value || "").trim();
  const inheritTopic = !!document.getElementById("spawnSeedInheritTopic")?.checked;
  draftPendingSpawns.push({
    cardKind: _spawnSeedKind,
    compassDir: _spawnSeedDir,
    title,
    reason,
    inheritTopic,
    noteId: spawnModalContext.noteId || ""
  });
  closeSpawnSeedModal();
  renderZettelSpawnQueueBox();
  showToast(`已加入关联雏形队列（保存当前卡后自动弹出完善）`);
}

function removePendingSpawn(idx) {
  draftPendingSpawns.splice(idx, 1);
  renderZettelSpawnQueueBox();
}

function renderZettelSpawnQueueBox() {
  const box = document.getElementById("zettelSpawnQueueBox");
  if (!box) return;
  if (!draftPendingSpawns.length) {
    box.classList.add("hidden");
    box.replaceChildren();
    return;
  }
  box.classList.remove("hidden");
  box.innerHTML = `
    <div style="font-weight:700;margin-bottom:4px;">🌱 待建关联雏形队列（保存当前卡后自动连线并弹出完善）：</div>
    ${draftPendingSpawns.map((sp, idx) => {
      const dm = LINK_COMPASS_DIRS[sp.compassDir] || LINK_COMPASS_DIRS.S;
      return `
      <div class="between" style="gap:6px;padding:3px 0;font-size:12px;">
        <span>${dm.full} · ${sp.cardKind === "concept" ? "📘 概念" : "💡 观点"} · ${escapeHtml(sp.title || "未命名雏形")}${sp.reason ? `（${escapeHtml(sp.reason)}）` : ""}</span>
        <button type="button" class="ghost" style="padding:1px 6px;font-size:11px;" onclick="removePendingSpawn(${idx})">移除</button>
      </div>
    `;
    }).join("")}
  `;
}

// --- 雏形卡满 5 张 / 周末温和提醒 ---
function _getCurrentWeekendKey() {
  const d = new Date();
  const day = d.getDay(); // 0=Sun, 6=Sat
  if (day !== 0 && day !== 6) return "";
  const sat = new Date(d);
  if (day === 0) sat.setDate(d.getDate() - 1);
  return `${sat.getFullYear()}-${String(sat.getMonth() + 1).padStart(2, "0")}-${String(sat.getDate()).padStart(2, "0")}`;
}

function dismissWeekendSeedReminder() {
  const wk = _getCurrentWeekendKey();
  if (wk) {
    appPrefs.dismissedWeekendSeedKey = wk;
    savePrefsOnly();
  }
  renderZettelBox();
}

function renderSeedReminderBanner(seedCnt) {
  const box = document.getElementById("seedReminderBanner");
  if (!box) return;
  const wk = _getCurrentWeekendKey();
  const showWeekend = seedCnt > 0 && wk && appPrefs.dismissedWeekendSeedKey !== wk;
  const showFive = seedCnt >= 5;
  if (!showFive && !showWeekend) {
    box.classList.add("hidden");
    box.replaceChildren();
    return;
  }
  const msg = showFive
    ? `🌱 你已攒下 <b>${seedCnt}</b> 张待完善的雏形卡，趁着记忆还热，挑 1~2 张完善转正吧（仍可继续新建，不会限制你）。`
    : `🌤️ 周末轻松回顾：当前有 <b>${seedCnt}</b> 张雏形卡等待完善，花 5 分钟把它们转正成你的永久观点吧。`;
  box.classList.remove("hidden");
  box.innerHTML = `
    <div class="between" style="gap:8px;flex-wrap:wrap;">
      <span>${msg}</span>
      <div class="row" style="gap:6px;">
        <button type="button" class="secondary" style="padding:3px 9px;font-size:11.5px;" onclick="setZettelFilter('seed')">去完善雏形卡 →</button>
        ${showWeekend && !showFive ? `<button type="button" class="ghost" style="padding:3px 8px;font-size:11.5px;" onclick="dismissWeekendSeedReminder()">本周末不再提醒</button>` : ""}
      </div>
    </div>
  `;
}

// --- 同主题词自动涌现主题卡 (MOC) + 单卡剔除 + 组合签名防打扰 ---
function getMocEmergenceCandidates() {
  const tagMap = new Map();
  (zettelCards || []).forEach((c) => {
    (c.tags || []).forEach((t) => {
      const clean = String(t || "").trim();
      if (!clean) return;
      if (!tagMap.has(clean)) tagMap.set(clean, []);
      tagMap.get(clean).push(c);
    });
  });
  const excludedMap = (appPrefs && appPrefs.mocSuggestExcluded) || {};
  const dismissedMap = (appPrefs && appPrefs.mocSuggestDismissed) || {};
  const candidates = [];

  tagMap.forEach((cards, tag) => {
    const excludedIds = new Set(excludedMap[tag] || []);
    const eligible = cards.filter((c) => !excludedIds.has(c.id));
    if (eligible.length < 3) return;
    // 检查是否已有高度重合的主题索引卡
    const alreadyCovered = (mocCards || []).some((m) => {
      const ids = new Set(m.cardIds || []);
      const overlap = eligible.filter((c) => ids.has(c.id)).length;
      return overlap >= eligible.length || (m.title && m.title.includes(tag) && overlap >= 2);
    });
    if (alreadyCovered) return;
    const sig = eligible.map((c) => c.id).sort().join(",");
    if (dismissedMap[tag] === sig) return;
    candidates.push({ tag, cards: eligible, sig });
  });

  candidates.sort((a, b) => b.cards.length - a.cards.length);
  return candidates;
}

function excludeCardFromMocSuggest(encodedTag, encodedCardId) {
  const tag = decodeURIComponent(encodedTag);
  const cid = decodeURIComponent(encodedCardId);
  appPrefs.mocSuggestExcluded = appPrefs.mocSuggestExcluded || {};
  const arr = Array.isArray(appPrefs.mocSuggestExcluded[tag]) ? appPrefs.mocSuggestExcluded[tag] : [];
  if (!arr.includes(cid)) arr.push(cid);
  appPrefs.mocSuggestExcluded[tag] = arr;
  savePrefsOnly();
  renderMocEmergenceBanner();
  showToast("已将该卡从此主题推荐中剔除");
}

function dismissMocSuggest(encodedTag, encodedSig) {
  const tag = decodeURIComponent(encodedTag);
  const sig = decodeURIComponent(encodedSig);
  appPrefs.mocSuggestDismissed = appPrefs.mocSuggestDismissed || {};
  appPrefs.mocSuggestDismissed[tag] = sig;
  savePrefsOnly();
  renderMocEmergenceBanner();
  showToast("已暂不提示该组合（后续加入新卡时再提醒）");
}

function createMocFromSuggestedTag(encodedTag) {
  const tag = decodeURIComponent(encodedTag);
  const cand = getMocEmergenceCandidates().find((x) => x.tag === tag);
  if (!cand) return;
  _createMocDirectWithCards(tag, cand.cards.map((c) => c.id));
}

function createMocFromFilteredZettels() {
  if (!lastFilteredZettelIds || lastFilteredZettelIds.length < 2) {
    showToast("当前筛选结果不足 2 张卡片");
    return;
  }
  const kw = (document.getElementById("zettelSearch")?.value || "").trim();
  const defaultTitle = kw ? `${kw} · 主题索引` : "新建主题索引";
  _createMocDirectWithCards(defaultTitle, [...lastFilteredZettelIds]);
}

function _createMocDirectWithCards(title, cardIds) {
  const nowTs = nowStamp();
  const newMoc = {
    id: `moc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    title: title || "新建主题索引",
    desc: `由 ${cardIds.length} 张同主题卡片自动归纳生成`,
    cardIds: [...new Set(cardIds)],
    createdAt: nowTs,
    updatedAt: nowTs
  };
  mocCards.unshift(newMoc);
  saveMocsOnly();
  refreshAllCardViews();
  showToast(`🗺️ 已生成主题索引「${newMoc.title}」（含 ${newMoc.cardIds.length} 张卡）`);
  if (typeof openMocModal === "function") {
    openMocModal(newMoc.id);
  }
}

let mocEmergenceDetailOpen = false;
function toggleMocEmergenceDetail() {
  mocEmergenceDetailOpen = !mocEmergenceDetailOpen;
  renderMocEmergenceBanner();
}

function toggleMocEmergenceHidden(hide) {
  appPrefs.hideMocEmergence = !!hide;
  mocEmergenceDetailOpen = false;
  savePrefsOnly();
  renderMocEmergenceBanner();
  showToast(hide ? "已隐藏主题自然涌现提示（随时可点右上角「✨ 显示主题涌现」恢复）" : "已恢复显示主题自然涌现提示");
}

function renderMocEmergenceBanner() {
  const box = document.getElementById("mocEmergenceBanner");
  const showBtn = document.getElementById("mocShowEmergeBtn");
  if (!box) return;
  const cands = getMocEmergenceCandidates();
  if (!cands.length) {
    box.classList.add("hidden");
    box.replaceChildren();
    if (showBtn) showBtn.classList.add("hidden");
    return;
  }
  if (appPrefs && appPrefs.hideMocEmergence) {
    box.classList.add("hidden");
    box.replaceChildren();
    if (showBtn) {
      showBtn.textContent = `✨ 主题涌现 (${cands.length})`;
      showBtn.classList.remove("hidden");
    }
    return;
  }
  if (showBtn) showBtn.classList.add("hidden");
  const top = cands[0];
  box.classList.remove("hidden");
  box.innerHTML = `
    <div class="moc-emerge-summary-row">
      <span style="font-size:12.5px;">✨ 涌现建议：<b>#${escapeHtml(top.tag)}</b>（${top.cards.length} 张卡${cands.length > 1 ? ` · 共 ${cands.length} 组` : ""}）</span>
      <div class="row" style="gap:5px;flex-shrink:0;">
        <button type="button" style="padding:3px 9px;font-size:11.5px;background:#0f766e;" onclick="createMocFromSuggestedTag('${escAttr(top.tag)}')">🗺️ 一键生成</button>
        <button type="button" class="ghost" style="padding:3px 7px;font-size:11px;" onclick="toggleMocEmergenceDetail()">${mocEmergenceDetailOpen ? "收起 ▴" : "选卡 ▾"}</button>
        <button type="button" class="ghost" style="padding:3px 7px;font-size:11px;" onclick="dismissMocSuggest('${escAttr(top.tag)}', '${escAttr(top.sig)}')">忽略此组</button>
        <button type="button" class="ghost" style="padding:3px 7px;font-size:11px;color:#64748b;" onclick="toggleMocEmergenceHidden(true)" title="一键隐藏整个主题涌现区，不再占屏">🙈 隐藏</button>
      </div>
    </div>
    ${mocEmergenceDetailOpen ? `
      <div class="row" style="gap:5px;flex-wrap:wrap;margin-top:7px;">
        ${top.cards.map((c) => `
          <span class="emerge-chip${c.isSeed ? " seed-chip" : ""}">
            ${c.cardKind === "concept" ? "📘 " : (c.isSeed ? "🌱 " : "💡 ")}${escapeHtml(c.code)} ${escapeHtml((c.title || "未命名").slice(0, 14))}
            <button type="button" class="emerge-chip-x" title="从本次主题推荐中剔除此卡" onclick="excludeCardFromMocSuggest('${escAttr(top.tag)}', '${escAttr(c.id)}')">×</button>
          </span>
        `).join("")}
      </div>
    ` : ""}
  `;
}

// v2.4 无损迁移：1) 历史父子关系转为「⬆️ 溯源」连线；2) 历史非纯数字子卡（如 1a / 2b）统一重编自然正整数流水号
function migrateZettelsToV24Compass(persist = true) {
  let migratedV24 = false;
  (zettelCards || []).forEach((c) => {
    if (!c) return;
    if (c.parentCode) {
      const p = zettelCards.find((x) => x && x.code === c.parentCode && x.id !== c.id);
      if (p) {
        c.links = Array.isArray(c.links) ? c.links : [];
        if (!c.links.includes(p.id)) {
          c.links.push(p.id);
          c.linkReasons = c.linkReasons || {};
          if (!c.linkReasons[p.id]) c.linkReasons[p.id] = "⬆️ 溯源";
        }
      }
      c.parentCode = "";
      migratedV24 = true;
    }
  });
  const nonNumericCards = (zettelCards || []).filter((c) => c && !/^\d+$/.test(String(c.code || "").trim()));
  if (nonNumericCards.length) {
    nonNumericCards.toSorted((a, b) => compareZettelCodes(a.code, b.code)).forEach((c) => {
      if (!c.legacyCode) c.legacyCode = String(c.code || "");
      c.code = generateNextZettelCode();
      migratedV24 = true;
    });
  }
  if (migratedV24 && persist) saveZettelsOnly();
  return migratedV24;
}
window.migrateZettelsToV24Compass = migrateZettelsToV24Compass;

async function initApp() {
  const db = await idbStore.open();
  let hadReadError = false;
  if (idbStore.didOpenFail && idbStore.didOpenFail()) {
    hadReadError = true;
  }
  if (db) {
    const genMap = _readStorageGenMap();
    const loadKey = async (key, fallbackVal) => {
      const idbRes = await idbStore.getWithStatus(key);
      if (idbRes.status === "error") {
        hadReadError = true;
        return fallbackVal;
      }
      const rawLs = safeStorage.getItem(key);
      let lsParsed = undefined;
      if (rawLs) {
        try { lsParsed = JSON.parse(rawLs); } catch {}
      }
      const g = genMap[key] || {};
      const lsNewerThanIdb = lsParsed !== undefined && Number(g.ls || 0) > Number(g.idb || 0);

      // 若上次 IDB 写失败回退存进了 localStorage（代次更新），启动时自动采纳更新版本并同步回 IDB
      if (lsNewerThanIdb) {
        const ok = await idbStore.set(key, lsParsed);
        if (ok) {
          _markStorageGen(key, "idb");
          safeStorage.removeItem(key);
        }
        return lsParsed;
      }

      if (idbRes.status === "ok" && idbRes.value !== undefined && idbRes.value !== null) {
        return idbRes.value;
      }

      // 首次从 localStorage 平滑迁入 IndexedDB 大仓库（含永久卡/主题/草稿箱）
      if (lsParsed !== undefined) {
        const ok = await idbStore.set(key, lsParsed);
        if (ok) {
          _markStorageGen(key, "idb");
          safeStorage.removeItem(key);
        }
        return lsParsed;
      }
      return fallbackVal;
    };
    books = await loadKey("wr_books", books);
    notes = await loadKey("wr_notes", notes);
    noteEdits = await loadKey("wr_note_edits", noteEdits);
    bookEdits = await loadKey("wr_book_edits", bookEdits);
    trashBooks = await loadKey("wr_trash_books", trashBooks);
    trashNotes = await loadKey("wr_trash_notes", trashNotes);
    zettelCards = await loadKey("wr_zettel_cards", zettelCards);
    mocCards = await loadKey("wr_moc_cards", mocCards);
    zettelDrafts = await loadKey("wr_zettel_drafts", zettelDrafts);
    trashZettels = await loadKey("wr_trash_zettels", trashZettels);
    trashMocs = await loadKey("wr_trash_mocs", trashMocs);
  }
  if (hadReadError) {
    _storageReadErrorGuard = true;
    setTimeout(() => {
      showToast("⚠️ 本地大仓库读取异常，已开启只读防覆盖保护！请刷新页面重试或从设置页导入备份", 7000);
    }, 350);
  }
  if (!_storageReadErrorGuard) {
    migrateZettelsToV24Compass(true);
  }

  ensureTimestampsAll();
  syncAutoSavePrefUI();
  syncReviewThoughtOnlyUI();
  renderHabitBar();
  renderWeeklyPipeline();
  syncVersionBadges();
  syncCreatorModeUI();
  initInAppBrowserBanner();
  syncVaultTagOptions();
  updateZettelBadge();
  updateZettelDraftBadge();
  updateMocBadge();
  if (typeof updateMutedCountBadge === "function") updateMutedCountBadge();
  updateSummary();
  renderShelf();
  renderBooks();
  renderVault();
  if (notes.length > 0) pickFiveNotes();
  refreshQuickStartGuideUI();
  refreshSampleKeepOptionUI();
  setTimeout(() => {
    if (typeof runDailyAutoSnapshotIfNeeded === "function") runDailyAutoSnapshotIfNeeded(false);
  }, 800);
  setTimeout(() => {
    if (typeof runDailyWeReadUpdateCheckIfNeeded === "function") runDailyWeReadUpdateCheckIfNeeded();
  }, 2800);
}
initApp();

// --- 独立 App 模式自动隐藏网页全屏按钮 ---
(function initStandaloneCheck() {
  try {
    const isStandalone = window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
    if (isStandalone) {
      const fsBtn = document.getElementById("fullscreenToggleBtn");
      if (fsBtn) fsBtn.classList.add("hidden");
    }
  } catch (e) {}
})();

// --- 可视化开发者模式（Dev Studio）按需懒加载入口 ---
// 仅当前会话（sessionStorage）或显式带 ?dev=1 时开启，彻底杜绝每次打开普通网址自动进入开发者模式
const DEV_STUDIO_ENABLE_KEY = "weread_dev_mode_enabled";
const DEV_STUDIO_DISMISSED_KEY = "weread_dev_mode_dismissed";
let _devStudioLoading = false;

function isDevStudioActive() {
  const root = document.getElementById("devStudioRoot");
  if (root && !root.classList.contains("ds-hidden")) return true;
  try {
    return window.sessionStorage.getItem(DEV_STUDIO_ENABLE_KEY) === "1";
  } catch (_) {
    return false;
  }
}

function syncDevModeSettingsUI() {
  const btn = document.getElementById("devStudioToggleBtn");
  if (!btn) return;
  const active = isDevStudioActive();
  btn.textContent = active ? "✅ 已开启（点此退出开发者模式）" : "🛠️ 开启可视化开发者模式";
  btn.classList.toggle("secondary", !active);
  btn.classList.toggle("ghost", active);
}
window.syncDevModeSettingsUI = syncDevModeSettingsUI;

function loadDevStudioScript() {
  if (window.WeReadDevStudio && window.WeReadDevStudio._mounted) {
    window.WeReadDevStudio.open();
    syncDevModeSettingsUI();
    return;
  }
  if (_devStudioLoading) return;
  _devStudioLoading = true;
  const s = document.createElement("script");
  s.src = "./dev-studio.js";
  s.async = true;
  s.onload = () => {
    _devStudioLoading = false;
    syncDevModeSettingsUI();
  };
  s.onerror = () => {
    _devStudioLoading = false;
    if (typeof showToast === "function") showToast("⚠️ 开发者模式脚本加载失败，请刷新重试");
  };
  document.body.appendChild(s);
}

function toggleDevStudioMode() {
  if (isDevStudioActive()) {
    try {
      window.localStorage.removeItem(DEV_STUDIO_ENABLE_KEY);
      window.sessionStorage.removeItem(DEV_STUDIO_ENABLE_KEY);
      window.localStorage.setItem(DEV_STUDIO_DISMISSED_KEY, "1");
      const u = new URL(window.location.href);
      if (u.searchParams.has("dev")) {
        u.searchParams.delete("dev");
        window.history.replaceState(null, "", u.pathname + u.search + u.hash);
      }
    } catch (_) {}
    if (window.WeReadDevStudio && typeof window.WeReadDevStudio.close === "function") {
      window.WeReadDevStudio.close();
    }
    syncDevModeSettingsUI();
  } else {
    try {
      window.localStorage.removeItem(DEV_STUDIO_DISMISSED_KEY);
      window.sessionStorage.setItem(DEV_STUDIO_ENABLE_KEY, "1");
    } catch (_) {}
    if (typeof closeSettingsModal === "function") closeSettingsModal();
    loadDevStudioScript();
    syncDevModeSettingsUI();
  }
}
window.toggleDevStudioMode = toggleDevStudioMode;

async function copyDevStudioLink() {
  try {
    const u = new URL(window.location.href);
    u.searchParams.set("dev", "force");
    const link = u.toString();
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(link);
    } else {
      const ta = document.createElement("textarea");
      ta.value = link;
      ta.style.position = "fixed";
      ta.style.left = "-9999px";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    if (typeof showToast === "function") showToast("🔗 已复制开发者模式专属链接（含 ?dev=force）");
  } catch (_) {
    if (typeof showToast === "function") showToast("请在当前网址末尾加上 ?dev=force 或在设置中开启");
  }
}
window.copyDevStudioLink = copyDevStudioLink;

(function bootstrapDevStudioIfEnabled() {
  try {
    // 清理旧版误写入 localStorage 的粘滞标志
    window.localStorage.removeItem(DEV_STUDIO_ENABLE_KEY);
    const params = new URLSearchParams(window.location.search);
    const devParam = params.get("dev");
    if (devParam === "0") {
      window.sessionStorage.removeItem(DEV_STUDIO_ENABLE_KEY);
      window.localStorage.setItem(DEV_STUDIO_DISMISSED_KEY, "1");
      return;
    }
    if (devParam === "force") {
      window.localStorage.removeItem(DEV_STUDIO_DISMISSED_KEY);
      window.sessionStorage.setItem(DEV_STUDIO_ENABLE_KEY, "1");
    }
    // 显式退出锁：即使手机桌面图标/书签残留 ?dev=1，点过退出后也绝不再自动弹出
    const isDismissed = window.localStorage.getItem(DEV_STUDIO_DISMISSED_KEY) === "1";
    const shouldLoad = devParam === "force"
      || (!isDismissed && (devParam === "1" || window.sessionStorage.getItem(DEV_STUDIO_ENABLE_KEY) === "1"));
    if (shouldLoad) {
      window.sessionStorage.setItem(DEV_STUDIO_ENABLE_KEY, "1");
      if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", loadDevStudioScript, { once: true });
      } else {
        setTimeout(loadDevStudioScript, 0);
      }
    }
  } catch (_) {}
})();

