// sync-and-backup.js
// 本地时间戳备份、电脑固定备份目录（File System Access API）、微信读书 Skills 一键增量同步（支持 BYOK）
// 以及全量元数据回填、时间戳精度升级与本次导入/同步更新清单弹窗（支持一键快速整理）
// 安全约束：SYNC_TOKEN 与 wr_weread_api_key 仅保存在独立 localStorage 键中，绝不写入 appPrefs 或任何导出的 .json 备份文件。

(function initSyncAndBackupModule() {
  const WR_SYNC_TOKEN_KEY = "wr_weread_sync_token";
  const WR_API_KEY_KEY = "wr_weread_api_key";
  const WR_FULL_SYNC_CHECKPOINT_KEY = "wr_weread_full_sync_checkpoint";
  const WR_LAST_SYNC_AT_KEY = "wr_weread_last_sync_at";
  const WR_READING_STATS_KEY = "wr_reading_stats";
  const WR_DAILY_CHECK_DATE_KEY = "wr_weread_daily_check_date";
  const WR_LAST_EXTERNAL_BACKUP_AT_KEY = "wr_last_external_backup_at";
  const WR_LOCAL_DIR_HANDLE_KEY = "wr_local_backup_dir_handle";
  const WR_AUTO_SNAPSHOTS_KEY = "wr_auto_snapshots";
  const AUTO_SNAPSHOT_MAX = 7;
  const LOCAL_DIR_SUBFOLDER_NAME = "weread-notes-backups";
  const LOCAL_DIR_MAX_BACKUPS = 7;
  const FULL_SYNC_RATE_LIMIT_MS = 300;
  let _cachedAutoSnapshots = [];

  let _memSyncToken = "";
  let _memWeReadApiKey = "";
  let _localDirHandle = null;
  let _localDirBackupEntries = [];
  let _wereadSyncRunning = false;
  let _wereadSyncCancelled = false;
  let _wereadSyncAbortController = null;

  // 本次同步/导入更新清单状态
  let _lastImportDiffReport = null;
  let _importDiffBookFilter = "all";
  let _importDiffTypeFilter = "all"; // "all" | "thought" | "untagged"

  function _escHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function _escAttr(str) {
    return encodeURIComponent(String(str || "")).replace(/'/g, "%27");
  }

  function _pad2(n) {
    return String(n).padStart(2, "0");
  }

  function _formatDateTimeReadable(ms) {
    const d = new Date(ms || Date.now());
    return `${d.getFullYear()}-${_pad2(d.getMonth() + 1)}-${_pad2(d.getDate())} ${_pad2(d.getHours())}:${_pad2(d.getMinutes())}`;
  }

  function _formatFileSize(bytes) {
    const b = Number(bytes || 0);
    if (b < 1024) return `${b} B`;
    if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
    return `${(b / (1024 * 1024)).toFixed(2)} MB`;
  }

  function _hasTimePrecision(ts) {
    return /^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/.test(String(ts || "").trim());
  }

  function _isValidDateLike(ts) {
    return /^\d{4}-\d{2}-\d{2}/.test(String(ts || "").trim());
  }

  function _isMorePreciseTimestamp(incoming, existing) {
    const inc = String(incoming || "").trim();
    const cur = String(existing || "").trim();
    if (!inc || !_isValidDateLike(inc)) return false;
    if (!cur || !_isValidDateLike(cur)) return true;
    if (_hasTimePrecision(inc) && !_hasTimePrecision(cur)) return true;
    return false;
  }

  function _mergeBookReviewText(existingReview, incomingReview) {
    const cur = String(existingReview || "").trim();
    const inc = String(incomingReview || "").trim();
    if (!inc) return { changed: false, value: cur };
    if (!cur) return { changed: true, value: inc };

    const norm = (s) =>
      typeof normalizeForDedup === "function"
        ? normalizeForDedup(s)
        : String(s || "").replace(/\s+/g, "").toLowerCase();

    const curNorm = norm(cur);
    const incBlocks = inc
      .split(/\n{2,}/)
      .map((b) => b.trim())
      .filter(Boolean);
    const toAppend = [];
    for (const blk of incBlocks) {
      const blkNorm = norm(blk);
      if (blkNorm && !curNorm.includes(blkNorm)) {
        toAppend.push(blk);
      }
    }
    if (!toAppend.length) return { changed: false, value: cur };
    return { changed: true, value: `${cur}\n\n${toAppend.join("\n\n")}` };
  }

  // ==================== 1. SYNC_TOKEN 与 API Key 独立存储（绝不进入备份 JSON） ====================

  function getWeReadSyncToken() {
    try {
      const val = window.localStorage.getItem(WR_SYNC_TOKEN_KEY);
      if (typeof val === "string") {
        _memSyncToken = val;
        return val.trim();
      }
    } catch (_) {}
    return String(_memSyncToken || "").trim();
  }

  function setWeReadSyncToken(rawToken) {
    const val = String(rawToken || "").trim();
    _memSyncToken = val;
    try {
      if (val) window.localStorage.setItem(WR_SYNC_TOKEN_KEY, val);
      else window.localStorage.removeItem(WR_SYNC_TOKEN_KEY);
    } catch (_) {}
  }

  function getWeReadApiKey() {
    try {
      const val = window.localStorage.getItem(WR_API_KEY_KEY);
      if (typeof val === "string") {
        _memWeReadApiKey = val;
        return val.trim();
      }
    } catch (_) {}
    return String(_memWeReadApiKey || "").trim();
  }

  function setWeReadApiKey(rawKey) {
    const val = String(rawKey || "").trim();
    _memWeReadApiKey = val;
    try {
      if (val) window.localStorage.setItem(WR_API_KEY_KEY, val);
      else window.localStorage.removeItem(WR_API_KEY_KEY);
    } catch (_) {}
  }

  function getLastWeReadSyncAt() {
    try {
      const raw = window.localStorage.getItem(WR_LAST_SYNC_AT_KEY);
      return raw ? Number(raw) || 0 : 0;
    } catch (_) {
      return 0;
    }
  }

  function setLastWeReadSyncAt(ms = Date.now()) {
    try {
      window.localStorage.setItem(WR_LAST_SYNC_AT_KEY, String(ms));
    } catch (_) {}
    refreshLastSyncUI();
  }

  function refreshLastSyncUI() {
    const el = document.getElementById("wereadLastSyncLabel");
    if (!el) return;
    const ms = getLastWeReadSyncAt();
    el.textContent = ms ? `上次同步：${_formatDateTimeReadable(ms)}` : "上次同步：尚未同步";
  }

  function _todayLocalDateStr() {
    const d = new Date();
    return `${d.getFullYear()}-${_pad2(d.getMonth() + 1)}-${_pad2(d.getDate())}`;
  }

  function getWeReadReadingStats() {
    try {
      const raw = window.localStorage.getItem(WR_READING_STATS_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch (_) {
      return null;
    }
  }

  function saveWeReadReadingStats(stats) {
    try {
      if (!stats || typeof stats !== "object") {
        window.localStorage.removeItem(WR_READING_STATS_KEY);
      } else {
        window.localStorage.setItem(WR_READING_STATS_KEY, JSON.stringify(stats));
      }
    } catch (_) {}
  }

  function mergeWeReadReadingStats(incoming) {
    if (!incoming || typeof incoming !== "object") return getWeReadReadingStats();
    const cur = getWeReadReadingStats() || { fetchedAt: 0, overall: null, years: {} };
    const next = {
      fetchedAt: Math.max(Number(cur.fetchedAt || 0), Number(incoming.fetchedAt || Date.now())),
      overall: cur.overall || null,
      years: { ...(cur.years || {}) }
    };
    if (incoming.overall && typeof incoming.overall === "object") {
      const incTotal = Number(incoming.overall.totalReadTime || 0);
      const curTotal = Number(cur.overall?.totalReadTime || 0);
      if (!cur.overall || Number(incoming.fetchedAt || 0) >= Number(cur.fetchedAt || 0) || incTotal > curTotal) {
        next.overall = incoming.overall;
      }
    }
    if (incoming.years && typeof incoming.years === "object") {
      Object.keys(incoming.years).forEach((yk) => {
        const incY = incoming.years[yk];
        if (!incY || typeof incY !== "object") return;
        const curY = next.years[yk];
        if (!curY || Number(incY.fetchedAt || incoming.fetchedAt || 0) >= Number(curY.fetchedAt || 0)) {
          next.years[yk] = {
            ...curY,
            ...incY,
            monthly: { ...(curY?.monthly || {}), ...(incY.monthly || {}) },
            daily: { ...(curY?.daily || {}), ...(incY.daily || {}) }
          };
        }
      });
    }
    saveWeReadReadingStats(next);
    return next;
  }

  function getLastExternalBackupAt() {
    try {
      const raw = window.localStorage.getItem(WR_LAST_EXTERNAL_BACKUP_AT_KEY);
      return raw ? Number(raw) || 0 : 0;
    } catch (_) {
      return 0;
    }
  }

  function setLastExternalBackupAt(ms = Date.now()) {
    try {
      window.localStorage.setItem(WR_LAST_EXTERNAL_BACKUP_AT_KEY, String(ms));
    } catch (_) {}
    refreshBackupStatusUI();
  }

  function switchWeReadImportMode(mode) {
    const m = mode === "paste" ? "paste" : "sync";
    const syncPane = document.getElementById("wereadModeSyncPane");
    const pastePane = document.getElementById("wereadModePastePane");
    const syncTab = document.getElementById("wereadTabSyncBtn");
    const pasteTab = document.getElementById("wereadTabPasteBtn");
    if (syncPane) syncPane.classList.toggle("hidden", m !== "sync");
    if (pastePane) pastePane.classList.toggle("hidden", m !== "paste");
    if (syncTab) {
      syncTab.classList.toggle("active", m === "sync");
      syncTab.setAttribute("aria-selected", m === "sync" ? "true" : "false");
    }
    if (pasteTab) {
      pasteTab.classList.toggle("active", m === "paste");
      pasteTab.setAttribute("aria-selected", m === "paste" ? "true" : "false");
    }
  }

  function syncSyncTokenToUI() {
    const apiKeyInput = document.getElementById("wereadApiKeyInput");
    if (apiKeyInput) apiKeyInput.value = getWeReadApiKey();
    const tokenInput = document.getElementById("cloudSyncTokenInput");
    if (tokenInput) tokenInput.value = getWeReadSyncToken();
    onWeReadSyncRangeChange();
    refreshFullSyncCheckpointUI();
    refreshLastSyncUI();
    refreshBackupStatusUI();
  }

  function getWeReadFullSyncCheckpoint() {
    try {
      const raw = window.localStorage.getItem(WR_FULL_SYNC_CHECKPOINT_KEY);
      if (!raw) return { doneIds: [], updatedAt: "" };
      const parsed = JSON.parse(raw);
      const ids = Array.isArray(parsed?.doneIds) ? parsed.doneIds.map((x) => String(x)) : [];
      return { doneIds: [...new Set(ids)], updatedAt: String(parsed?.updatedAt || "") };
    } catch (_) {
      return { doneIds: [], updatedAt: "" };
    }
  }

  function saveWeReadFullSyncCheckpoint(doneIdsSet) {
    try {
      const arr = Array.from(doneIdsSet || []).map((x) => String(x));
      if (!arr.length) {
        window.localStorage.removeItem(WR_FULL_SYNC_CHECKPOINT_KEY);
      } else {
        window.localStorage.setItem(
          WR_FULL_SYNC_CHECKPOINT_KEY,
          JSON.stringify({ doneIds: arr, updatedAt: new Date().toISOString() })
        );
      }
    } catch (_) {}
    refreshFullSyncCheckpointUI();
  }

  function clearWeReadFullSyncCheckpoint(silent = false) {
    try {
      window.localStorage.removeItem(WR_FULL_SYNC_CHECKPOINT_KEY);
    } catch (_) {}
    refreshFullSyncCheckpointUI();
    if (!silent) showToast("已清除全量同步断点，下次选择「全部」将从头拉取");
  }

  function refreshFullSyncCheckpointUI() {
    const btn = document.getElementById("wereadSyncClearCheckpointBtn");
    if (!btn) return;
    const cp = getWeReadFullSyncCheckpoint();
    const count = cp.doneIds.length;
    if (count > 0) {
      btn.textContent = `🧹 清除上次进度重拉 (已完 ${count} 本)`;
      btn.classList.remove("hidden");
    } else {
      btn.classList.add("hidden");
    }
  }

  function _sleepWithSignal(ms, signal) {
    if (!ms || ms <= 0) return Promise.resolve();
    return new Promise((resolve) => {
      if (signal && signal.aborted) { resolve(); return; }
      const timer = setTimeout(() => {
        if (signal) signal.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };
      if (signal) signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  function saveSyncTokenFromUI() {
    const input = document.getElementById("cloudSyncTokenInput");
    if (!input) return;
    setWeReadSyncToken(input.value);
  }

  function saveWeReadApiKeyFromUI() {
    const input = document.getElementById("wereadApiKeyInput");
    if (!input) return;
    setWeReadApiKey(input.value);
  }

  // ==================== 2. 带时间戳备份文件名与全量 JSON 构造/安全还原 ====================

  function buildTimestampedBackupFilename(date = new Date()) {
    const d = date instanceof Date ? date : new Date(date);
    const stamp = `${d.getFullYear()}-${_pad2(d.getMonth() + 1)}-${_pad2(d.getDate())}_${_pad2(d.getHours())}-${_pad2(d.getMinutes())}-${_pad2(d.getSeconds())}`;
    return `weread-notes-backup_${stamp}.json`;
  }

  function _sanitizeImportedPayload(raw) {
    if (!raw || typeof raw !== "object") return raw;
    const cleanId = (v) => String(v || "").replace(/[\u0000-\u001F\u007F<>'"`\\]/g, "").trim();
    const cleanIcon = (v) => String(v || "").replace(/[<>'"`]/g, "").trim().slice(0, 8);
    if (raw.appPrefs && Array.isArray(raw.appPrefs.notePurposeTags)) {
      raw.appPrefs.notePurposeTags.forEach((t) => {
        if (t && typeof t === "object" && t.icon !== undefined) t.icon = cleanIcon(t.icon);
      });
    }
    ["zettelCards", "mocCards", "zettelDrafts"].forEach((k) => {
      if (!Array.isArray(raw[k])) return;
      raw[k].forEach((item) => {
        if (!item || typeof item !== "object") return;
        if (item.id !== undefined) item.id = cleanId(item.id);
        if (item.code !== undefined) item.code = cleanId(item.code);
      });
    });
    return raw;
  }

  const BACKUP_SCHEMA_VERSION = 2;

  function _validateBackupPayload(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { ok: false, error: "备份文件内容不是合法的对象" };
    }
    if (raw.app !== "weread-notes-backup") {
      return { ok: false, error: "该 JSON 文件不是本应用的备份格式（缺少 weread-notes-backup 标识）" };
    }
    if (raw.schemaVersion !== undefined) {
      const sv = Number(raw.schemaVersion);
      if (!Number.isFinite(sv) || sv < 1 || sv > BACKUP_SCHEMA_VERSION) {
        return { ok: false, error: `备份格式版本（v${raw.schemaVersion}）超出当前应用支持范围，请先更新到最新版` };
      }
    }
    const arrayKeys = ["books", "notes", "zettelCards", "mocCards", "zettelDrafts", "deletedBooks", "deletedNotes", "droppedBooks", "customTags", "modifiedBooks", "modifiedNotes", "trashBooks", "trashNotes", "trashZettels", "trashMocs", "seenNoteIds"];
    for (const k of arrayKeys) {
      if (raw[k] !== undefined && !Array.isArray(raw[k])) {
        return { ok: false, error: `备份文件字段 ${k} 格式损坏（应为列表）` };
      }
    }
    const objKeys = ["noteEdits", "bookEdits", "appPrefs", "readingStats"];
    for (const k of objKeys) {
      if (raw[k] !== undefined && raw[k] !== null && (typeof raw[k] !== "object" || Array.isArray(raw[k]))) {
        return { ok: false, error: `备份文件字段 ${k} 格式损坏（应为对象）` };
      }
    }
    return { ok: true };
  }

  function _captureLiveStateForRollback() {
    return structuredClone({
      books,
      notes,
      noteEdits,
      bookEdits,
      seenNoteIds: typeof seenNoteIds !== "undefined" ? seenNoteIds : [],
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
      appPrefs
    });
  }

  function _restoreLiveStateFromRollback(snap) {
    if (!snap) return;
    books = snap.books;
    notes = snap.notes;
    noteEdits = snap.noteEdits;
    bookEdits = snap.bookEdits;
    if (typeof seenNoteIds !== "undefined") seenNoteIds = snap.seenNoteIds;
    deletedBooks = snap.deletedBooks;
    deletedNotes = snap.deletedNotes;
    droppedBooks = snap.droppedBooks;
    customTags = snap.customTags;
    modifiedBooks = snap.modifiedBooks;
    modifiedNotes = snap.modifiedNotes;
    trashBooks = snap.trashBooks;
    trashNotes = snap.trashNotes;
    trashZettels = snap.trashZettels;
    trashMocs = snap.trashMocs;
    zettelCards = snap.zettelCards;
    mocCards = snap.mocCards;
    zettelDrafts = snap.zettelDrafts;
    appPrefs = snap.appPrefs;
  }

  function buildFullBackupPayload() {
    // 严格只包含应用知识库状态；SYNC_TOKEN 与 API Key 存储在独立 localStorage 键中，绝不写入此处
    return {
      app: "weread-notes-backup",
      schemaVersion: BACKUP_SCHEMA_VERSION,
      exportedAt: new Date().toISOString(),
      books,
      notes,
      noteEdits,
      bookEdits,
      seenNoteIds: typeof seenNoteIds !== "undefined" && Array.isArray(seenNoteIds) ? seenNoteIds : [],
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
      readingStats: getWeReadReadingStats()
    };
  }

  function applyFullBackupObject(rawData, keepLocalZettels = false) {
    const check = _validateBackupPayload(rawData);
    if (!check.ok) {
      showToast(`❌ 无法导入：${check.error}`, 4200);
      return false;
    }
    const rollbackSnap = _captureLiveStateForRollback();
    try {
      const data = _sanitizeImportedPayload(structuredClone(rawData));
      const prevZettels = keepLocalZettels ? structuredClone(zettelCards) : null;
      const prevMocs = keepLocalZettels ? structuredClone(mocCards) : null;
      const prevDrafts = keepLocalZettels ? structuredClone(zettelDrafts) : null;

      deletedBooks = data.deletedBooks || [];
      deletedNotes = data.deletedNotes || [];
      droppedBooks = data.droppedBooks || [];
      customTags = data.customTags || [];
      modifiedBooks = data.modifiedBooks || [];
      modifiedNotes = data.modifiedNotes || [];
      if (Array.isArray(data.seenNoteIds) && typeof seenNoteIds !== "undefined") {
        seenNoteIds = [...new Set(data.seenNoteIds.filter(Boolean))];
      }
      trashBooks = data.trashBooks || [];
      trashNotes = data.trashNotes || [];
      trashZettels = data.trashZettels || [];
      trashMocs = data.trashMocs || [];
      zettelCards = keepLocalZettels ? prevZettels : (data.zettelCards || []);
      mocCards = keepLocalZettels ? prevMocs : (data.mocCards || []);
      zettelDrafts = keepLocalZettels ? prevDrafts : (data.zettelDrafts || []);

      if (data.readingStats && typeof data.readingStats === "object") {
        saveWeReadReadingStats(data.readingStats);
      }

      if (data.appPrefs) {
        appPrefs = {
          ...DEFAULT_APP_PREFS,
          ...data.appPrefs,
          habitLog: (data.appPrefs.habitLog && typeof data.appPrefs.habitLog === "object") ? data.appPrefs.habitLog : (appPrefs.habitLog || {}),
          sorts: { ...DEFAULT_APP_PREFS.sorts, ...(data.appPrefs.sorts || {}) }
        };
        if (typeof syncAutoSavePrefUI === "function") syncAutoSavePrefUI();
        if (typeof syncReviewThoughtOnlyUI === "function") syncReviewThoughtOnlyUI();
      }

      books = (data.books || []).filter((b) => b && !deletedBooks.includes(b.title));
      notes = (data.notes || []).filter((n) => n && !deletedBooks.includes(n.book) && !deletedNotes.includes(n.id));
      noteEdits = data.noteEdits || {};
      bookEdits = data.bookEdits || {};

      if (typeof window.clearStorageReadErrorGuard === "function") window.clearStorageReadErrorGuard();
      if (typeof window.migrateZettelsToV24Compass === "function") {
        window.migrateZettelsToV24Compass(false);
      }
      ensureTimestampsAll();
      applyPrefilledCatalog();
      syncVaultTagOptions();
      saveAll();
      updateSummary();
      refreshAllCardViews();
      renderShelf();
      renderBooks();
      pickFiveNotes();
      if (typeof renderTrash === "function") renderTrash();
      if (typeof closeSettingsModal === "function") closeSettingsModal();
      setTimeout(() => runDailyAutoSnapshotIfNeeded(false), 300);
      showToast(`✅ 已恢复备份：${books.length} 本书 · ${notes.length} 条书摘 · ${zettelCards.length} 张永久卡${keepLocalZettels ? "（已保留本地永久卡）" : ""}`);
      return true;
    } catch (err) {
      // 事务回滚：中途任何异常均完整还原内存状态，绝不产出半成品
      _restoreLiveStateFromRollback(rollbackSnap);
      throw err;
    }
  }

  let _pendingRestorePayload = null;
  let _pendingRestoreMeta = { sourceLabel: "", isSnapshot: false, keepLocalZettelsDefault: false };

  function _toEpochMs(val) {
    if (typeof val === "number" && Number.isFinite(val)) return val;
    const s = String(val || "").trim();
    if (!s) return NaN;
    // 兼容 YYYY-MM-DD / YYYY-MM-DD HH:mm / ISO 8601，统一按 UTC+8 或标准 ISO 解析为毫秒时间戳
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return Date.parse(`${s}T00:00:00+08:00`);
    if (/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}(?::\d{2})?$/.test(s)) {
      const norm = s.replace(/\s+/, "T");
      return Date.parse(norm.length === 16 ? `${norm}:00+08:00` : `${norm}+08:00`);
    }
    return Date.parse(s);
  }

  function _tsGreater(a, b) {
    const sa = String(a || "").trim();
    const sb = String(b || "").trim();
    if (!sa) return false;
    if (!sb) return true;
    const ta = _toEpochMs(sa);
    const tb = _toEpochMs(sb);
    if (!Number.isNaN(ta) && !Number.isNaN(tb)) return ta > tb;
    return sa > sb;
  }

  function mergeFullBackupObject(rawData) {
    const check = _validateBackupPayload(rawData);
    if (!check.ok) {
      showToast(`❌ 无法合并：${check.error}`, 4200);
      return false;
    }
    const rollbackSnap = _captureLiveStateForRollback();
    try {
      const data = _sanitizeImportedPayload(structuredClone(rawData));

    const incomingBooks = Array.isArray(data.books) ? data.books : [];
    const incomingNotes = Array.isArray(data.notes) ? data.notes : [];
    const incomingBookEdits = (data.bookEdits && typeof data.bookEdits === "object") ? data.bookEdits : {};
    const incomingNoteEdits = (data.noteEdits && typeof data.noteEdits === "object") ? data.noteEdits : {};

    // 1. 增量合并书籍与书摘（复用已有去重与元数据无损补全逻辑）
    const reviewMap = {};
    Object.keys(incomingBookEdits).forEach((title) => {
      if (incomingBookEdits[title] && incomingBookEdits[title].review) {
        reviewMap[title] = incomingBookEdits[title].review;
      }
    });
    const mergedBN = mergeIncrementalBooksAndNotes(incomingBooks, incomingNotes, reviewMap);

    // 1.5 无损合并书籍的 AI 学科分类、一句话主旨与全书划线脉络摘要
    const localBookMap = new Map(books.map((b) => [b.title, b]));
    incomingBooks.forEach((ib) => {
      if (!ib || !ib.title) return;
      const curB = localBookMap.get(ib.title);
      if (!curB) return;
      if (ib.category && (!curB.category || _tsGreater(ib.updatedAt, curB.updatedAt))) curB.category = ib.category;
      if (ib.aiSummary && (!curB.aiSummary || _tsGreater(ib.updatedAt, curB.updatedAt))) curB.aiSummary = ib.aiSummary;
      if (ib.aiDigest && ib.aiDigest.summary) {
        if (!curB.aiDigest || !curB.aiDigest.summary || _tsGreater(ib.aiDigest.updatedAt, curB.aiDigest.updatedAt)) {
          curB.aiDigest = structuredClone(ib.aiDigest);
        }
      }
    });

    // 2. 合并 bookEdits（补齐空字段；若备份书目更新时间更新则采纳较新评分/进度）
    const incBookMap = new Map(incomingBooks.map((b) => [b.title, b]));
    Object.keys(incomingBookEdits).forEach((title) => {
      const incE = incomingBookEdits[title];
      if (!incE || typeof incE !== "object") return;
      const curE = _ensureBookEditBucket(title);
      const curB = localBookMap.get(title);
      const incB = incBookMap.get(title);
      const incNewer = !!(incB && curB && _tsGreater(incB.updatedAt, curB.updatedAt));

      ["words", "douban", "myScore", "progress", "customCover"].forEach((k) => {
        if (k === "progress" && ((curB && curB.status === "读完") || curE.manualFinished)) return;
        if (k === "myScore" && curE.myScoreSource === "manual" && incE.myScoreSource === "weread") return;
        const incVal = incE[k];
        if (incVal === undefined || incVal === null || incVal === "") return;
        const curVal = curE[k];
        if (curVal === undefined || curVal === null || curVal === "" || incNewer) {
          curE[k] = incVal;
          if (k === "myScore" && incE.myScoreSource) {
            curE.myScoreSource = incE.myScoreSource;
          }
        }
      });
      if (!curE.myScoreSource && incE.myScoreSource) {
        curE.myScoreSource = incE.myScoreSource;
      } else if (incE.myScoreSource === "manual" && curE.myScoreSource === "weread" && incNewer) {
        curE.myScoreSource = "manual";
      }
      if (incE.manualFinished || (curB && curB.status === "读完")) {
        if (incE.manualFinished) curE.manualFinished = true;
        if (curB && curB.status === "读完") curE.progress = "100";
      }
      if (incE.review) {
        const mergedRev = _mergeBookReviewText(curE.review, incE.review);
        if (mergedRev.changed) curE.review = mergedRev.value;
      }
    });

    // 3. 合并 noteEdits（标签与隐形领域/概念词取并集，备注按更新时间/非空补全）
    Object.keys(incomingNoteEdits).forEach((nid) => {
      const incNe = incomingNoteEdits[nid];
      if (!incNe || typeof incNe !== "object") return;
      const incDoms = Array.isArray(incNe.aiDomains) ? incNe.aiDomains.filter(Boolean) : [];
      const incKws = Array.isArray(incNe.aiKeywords) ? incNe.aiKeywords.filter(Boolean) : [];
      if (!noteEdits[nid]) {
        noteEdits[nid] = {
          tags: Array.isArray(incNe.tags) ? [...new Set(incNe.tags)] : [],
          extra: String(incNe.extra || ""),
          updatedAt: incNe.updatedAt || "",
          ...(incDoms.length ? { aiDomains: [...new Set(incDoms)] } : {}),
          ...(incKws.length ? { aiKeywords: [...new Set(incKws)] } : {}),
          ...(Array.isArray(incNe.aiAttachHints) && incNe.aiAttachHints.length ? { aiAttachHints: structuredClone(incNe.aiAttachHints.slice(0, 2)) } : {}),
          ...(Array.isArray(incNe.aiRelatedNoteIds) && incNe.aiRelatedNoteIds.length ? { aiRelatedNoteIds: [...new Set(incNe.aiRelatedNoteIds)].slice(0, 2) } : {}),
          ...(incNe.aiTaggedAt ? { aiTaggedAt: incNe.aiTaggedAt } : {}),
          ...(incNe.aiLinksCheckedAt ? { aiLinksCheckedAt: incNe.aiLinksCheckedAt } : {}),
          ...(incNe.aiTaggedAuto ? { aiTaggedAuto: true } : {})
        };
      } else {
        const curNe = noteEdits[nid];
        const incTags = Array.isArray(incNe.tags) ? incNe.tags : [];
        // 若本地已有用户手动标签，保留本地可见标签不覆盖；若本地无标签则采纳导入标签
        if (!Array.isArray(curNe.tags) || curNe.tags.length === 0) {
          curNe.tags = [...new Set(incTags)];
          if (incNe.aiTaggedAuto) curNe.aiTaggedAuto = true;
        } else if (!incNe.aiTaggedAuto) {
          curNe.tags = [...new Set([...curNe.tags, ...incTags])];
        }
        if (incDoms.length) curNe.aiDomains = [...new Set([...(Array.isArray(curNe.aiDomains) ? curNe.aiDomains : []), ...incDoms])];
        if (incKws.length) curNe.aiKeywords = [...new Set([...(Array.isArray(curNe.aiKeywords) ? curNe.aiKeywords : []), ...incKws])];
        if (Array.isArray(incNe.aiAttachHints) && incNe.aiAttachHints.length && (!Array.isArray(curNe.aiAttachHints) || !curNe.aiAttachHints.length || _tsGreater(incNe.aiLinksCheckedAt, curNe.aiLinksCheckedAt))) {
          curNe.aiAttachHints = structuredClone(incNe.aiAttachHints.slice(0, 2));
        }
        if (Array.isArray(incNe.aiRelatedNoteIds) && incNe.aiRelatedNoteIds.length) {
          curNe.aiRelatedNoteIds = [...new Set([...(Array.isArray(curNe.aiRelatedNoteIds) ? curNe.aiRelatedNoteIds : []), ...incNe.aiRelatedNoteIds])].slice(0, 2);
        }
        if (incNe.aiTaggedAt && (!curNe.aiTaggedAt || _tsGreater(incNe.aiTaggedAt, curNe.aiTaggedAt))) {
          curNe.aiTaggedAt = incNe.aiTaggedAt;
        }
        if (incNe.aiLinksCheckedAt && (!curNe.aiLinksCheckedAt || _tsGreater(incNe.aiLinksCheckedAt, curNe.aiLinksCheckedAt))) {
          curNe.aiLinksCheckedAt = incNe.aiLinksCheckedAt;
        }
        const incExtra = String(incNe.extra || "").trim();
        const curExtra = String(curNe.extra || "").trim();
        if (incExtra && (!curExtra || _tsGreater(incNe.updatedAt, curNe.updatedAt))) {
          curNe.extra = incExtra;
        }
        if (_tsGreater(incNe.updatedAt, curNe.updatedAt)) {
          curNe.updatedAt = incNe.updatedAt;
        }
      }
    });

    // 4. 合并永久卡（含雏形卡）：按 id 匹配，较新 updatedAt 覆盖内容，同时保留双链/标签/来源并集
    const incomingZettels = Array.isArray(data.zettelCards) ? data.zettelCards : [];
    const localZById = new Map(zettelCards.map((c) => [c.id, c]));
    let addedZettels = 0;
    let updatedZettels = 0;
    const usedCodes = new Set(zettelCards.map((c) => String(c.code || "").trim()).filter(Boolean));

    incomingZettels.forEach((iz) => {
      if (!iz || !iz.id) return;
      const cur = localZById.get(iz.id);
      if (!cur) {
        const clone = structuredClone(iz);
        const codeStr = String(clone.code || "").trim();
        if (!codeStr || usedCodes.has(codeStr)) {
          clone.code = typeof generateNextZettelCode === "function"
            ? generateNextZettelCode(clone.parentCode || "")
            : String(zettelCards.length + 1);
        }
        usedCodes.add(String(clone.code));
        zettelCards.push(clone);
        localZById.set(clone.id, clone);
        addedZettels++;
      } else {
        const incNewer = _tsGreater(iz.updatedAt, cur.updatedAt);
        const mergedTags = [...new Set([...(cur.tags || []), ...(iz.tags || [])])];
        const mergedLinks = [...new Set([...(cur.links || []), ...(iz.links || [])])];
        const mergedSources = [...new Set([...(cur.sourceNoteIds || []), ...(iz.sourceNoteIds || [])])];
        const mergedReasons = { ...(cur.linkReasons || {}), ...(iz.linkReasons || {}) };
        const mergedAiDoms = [...new Set([...(cur.aiDomains || []), ...(iz.aiDomains || [])])];
        const mergedAiKws = [...new Set([...(cur.aiKeywords || []), ...(iz.aiKeywords || [])])];
        if (incNewer) {
          cur.title = iz.title || cur.title;
          cur.body = iz.body || cur.body;
          cur.sourceBook = iz.sourceBook || cur.sourceBook;
          if (iz.cardKind) cur.cardKind = iz.cardKind;
          cur.isSeed = Boolean(iz.isSeed);
          cur.updatedAt = iz.updatedAt;
          if (iz.lastReviewedAt && _tsGreater(iz.lastReviewedAt, cur.lastReviewedAt)) {
            cur.lastReviewedAt = iz.lastReviewedAt;
          }
          updatedZettels++;
        } else {
          if (cur.isSeed && iz.isSeed === false) cur.isSeed = false;
          if (!cur.aiKindChecked && iz.aiKindChecked && iz.cardKind) cur.cardKind = iz.cardKind;
        }
        if (mergedAiDoms.length) cur.aiDomains = mergedAiDoms;
        if (mergedAiKws.length) cur.aiKeywords = mergedAiKws;
        if (Array.isArray(iz.aiLinkHints) && iz.aiLinkHints.length && (!Array.isArray(cur.aiLinkHints) || !cur.aiLinkHints.length || _tsGreater(iz.aiLinksCheckedAt, cur.aiLinksCheckedAt))) {
          cur.aiLinkHints = structuredClone(iz.aiLinkHints.slice(0, 3));
        }
        if (iz.aiMetaHash) cur.aiMetaHash = iz.aiMetaHash;
        if (iz.aiKindChecked) cur.aiKindChecked = true;
        if (iz.aiLinksCheckedAt && (!cur.aiLinksCheckedAt || _tsGreater(iz.aiLinksCheckedAt, cur.aiLinksCheckedAt))) {
          cur.aiLinksCheckedAt = iz.aiLinksCheckedAt;
        }
        cur.tags = mergedTags;
        cur.links = mergedLinks;
        cur.sourceNoteIds = mergedSources;
        cur.linkReasons = mergedReasons;
      }
    });

    // 5. 合并主题索引 (MOC)
    const incomingMocs = Array.isArray(data.mocCards) ? data.mocCards : [];
    const localMocById = new Map(mocCards.map((m) => [m.id, m]));
    let addedMocs = 0;
    incomingMocs.forEach((im) => {
      if (!im || !im.id) return;
      const cur = localMocById.get(im.id);
      if (!cur) {
        const clone = structuredClone(im);
        mocCards.push(clone);
        localMocById.set(clone.id, clone);
        addedMocs++;
      } else {
        if (_tsGreater(im.updatedAt, cur.updatedAt)) {
          cur.title = im.title || cur.title;
          cur.desc = im.desc || cur.desc;
          cur.updatedAt = im.updatedAt;
        }
        cur.cardIds = [...new Set([...(cur.cardIds || []), ...(im.cardIds || [])])];
      }
    });

    // 6. 合并草稿箱与自定义标签
    const incomingDrafts = Array.isArray(data.zettelDrafts) ? data.zettelDrafts : [];
    const localDraftById = new Map(zettelDrafts.map((d) => [d.id, d]));
    incomingDrafts.forEach((idraft) => {
      if (!idraft || !idraft.id) return;
      const cur = localDraftById.get(idraft.id);
      if (!cur) {
        zettelDrafts.push(structuredClone(idraft));
      } else if (_tsGreater(idraft.updatedAt, cur.updatedAt)) {
        Object.assign(cur, idraft);
      }
    });

    if (Array.isArray(data.customTags)) {
      customTags = [...new Set([...customTags, ...data.customTags])];
    }
    if (Array.isArray(data.droppedBooks)) {
      droppedBooks = [...new Set([...droppedBooks, ...data.droppedBooks])];
    }
    if (Array.isArray(data.seenNoteIds) && typeof seenNoteIds !== "undefined") {
      seenNoteIds = [...new Set([...(Array.isArray(seenNoteIds) ? seenNoteIds : []), ...data.seenNoteIds.filter(Boolean)])];
    }

    // 6.5 多设备同步删除（合并墓碑与回收站，A 设备删掉的书/笔记/卡片在 B 设备同步移除，且回收站可反悔）
    if (Array.isArray(data.deletedBooks) && data.deletedBooks.length) {
      deletedBooks = [...new Set([...deletedBooks, ...data.deletedBooks.filter(Boolean)])];
    }
    if (Array.isArray(data.deletedNotes) && data.deletedNotes.length) {
      deletedNotes = [...new Set([...deletedNotes, ...data.deletedNotes.filter(Boolean)])];
    }
    const _getTrashKey = (item, kind) => {
      if (!item || typeof item !== "object") return "";
      if (kind === "book") return item.book?.title || "";
      if (kind === "note") return item.note?.id || "";
      if (kind === "zettel") return item.card?.id || "";
      if (kind === "moc") return item.moc?.id || "";
      return "";
    };
    const _mergeTrashArr = (localArr, incArr, kind) => {
      if (!Array.isArray(incArr) || !incArr.length) return;
      const seen = new Set(localArr.map((x) => _getTrashKey(x, kind)).filter(Boolean));
      incArr.forEach((item) => {
        const k = _getTrashKey(item, kind);
        if (k && !seen.has(k)) {
          localArr.push(structuredClone(item));
          seen.add(k);
        }
      });
    };
    _mergeTrashArr(trashBooks, data.trashBooks, "book");
    _mergeTrashArr(trashNotes, data.trashNotes, "note");
    _mergeTrashArr(trashZettels, data.trashZettels, "zettel");
    _mergeTrashArr(trashMocs, data.trashMocs, "moc");

    const delBookSet = new Set(deletedBooks);
    const delNoteSet = new Set(deletedNotes);
    let syncedDeletedBooks = 0;
    let syncedDeletedNotes = 0;
    if (delBookSet.size) {
      const beforeB = books.length;
      books = books.filter((b) => b && !delBookSet.has(b.title));
      syncedDeletedBooks = beforeB - books.length;
    }
    if (delBookSet.size || delNoteSet.size) {
      const beforeN = notes.length;
      notes = notes.filter((n) => n && !delBookSet.has(n.book) && !delNoteSet.has(n.id));
      syncedDeletedNotes = beforeN - notes.length;
    }
    const trashedZById = new Map(trashZettels.filter((x) => x?.card?.id).map((x) => [x.card.id, x.deletedAt || ""]));
    if (trashedZById.size) {
      zettelCards = zettelCards.filter((z) => {
        const delAt = trashedZById.get(z?.id);
        return !delAt || _tsGreater(z.updatedAt, delAt);
      });
    }
    const trashedMById = new Map(trashMocs.filter((x) => x?.moc?.id).map((x) => [x.moc.id, x.deletedAt || ""]));
    if (trashedMById.size) {
      mocCards = mocCards.filter((m) => {
        const delAt = trashedMById.get(m?.id);
        return !delAt || _tsGreater(m.updatedAt, delAt);
      });
    }

    // 7. 合并习惯打卡记录（每天取并集/较大值）
    if (data.appPrefs && data.appPrefs.habitLog && typeof data.appPrefs.habitLog === "object") {
      appPrefs.habitLog = appPrefs.habitLog || {};
      Object.keys(data.appPrefs.habitLog).forEach((day) => {
        const incH = data.appPrefs.habitLog[day];
        if (!incH || typeof incH !== "object") return;
        const curH = appPrefs.habitLog[day];
        if (!curH) {
          appPrefs.habitLog[day] = structuredClone(incH);
        } else {
          curH.notes = [...new Set([...(Array.isArray(curH.notes) ? curH.notes : []), ...(Array.isArray(incH.notes) ? incH.notes : [])])];
          curH.zettels = Math.max(Number(curH.zettels || 0), Number(incH.zettels || 0));
          curH.links = Math.max(Number(curH.links || 0), Number(incH.links || 0));
          curH.celebrated = Boolean(curH.celebrated || incH.celebrated);
        }
      });
    }

    if (data.readingStats && typeof data.readingStats === "object") {
      mergeWeReadReadingStats(data.readingStats);
    }

    if ((addedZettels > 0 || addedMocs > 0) && typeof window.cleanupUntouchedSampleData === "function") {
      window.cleanupUntouchedSampleData(true);
    }

    if (typeof window.clearStorageReadErrorGuard === "function") window.clearStorageReadErrorGuard();
    if (typeof window.migrateZettelsToV24Compass === "function") {
      window.migrateZettelsToV24Compass(false);
    }
    ensureTimestampsAll();
    applyPrefilledCatalog();
    syncVaultTagOptions();
    saveAll();
    updateSummary();
    refreshAllCardViews();
    renderShelf();
    renderBooks();
    pickFiveNotes();
    if (typeof renderTrash === "function") renderTrash();
    if (typeof closeSettingsModal === "function") closeSettingsModal();
    setTimeout(() => runDailyAutoSnapshotIfNeeded(false), 300);

    const parts = [];
    if (mergedBN.addedBookCount > 0) parts.push(`+${mergedBN.addedBookCount} 本书`);
    if (mergedBN.addedNoteCount > 0) parts.push(`+${mergedBN.addedNoteCount} 条书摘`);
    if (addedZettels > 0) parts.push(`+${addedZettels} 张永久卡`);
    if (updatedZettels > 0) parts.push(`更新 ${updatedZettels} 张永久卡`);
    if (addedMocs > 0) parts.push(`+${addedMocs} 个主题索引`);
    if (syncedDeletedBooks > 0) parts.push(`同步删除 ${syncedDeletedBooks} 本书`);
    if (syncedDeletedNotes > 0) parts.push(`同步删除 ${syncedDeletedNotes} 条书摘`);
    const summaryStr = parts.length ? parts.join(" · ") : "所有条目均已是最新";
    showToast(`🔀 增量合并完成：${summaryStr}`);
    return true;
    } catch (err) {
      _restoreLiveStateFromRollback(rollbackSnap);
      throw err;
    }
  }

  function _formatDiffDelta(localVal, incVal) {
    const diff = incVal - localVal;
    if (diff > 0) return `<span style="color:#15803d;font-weight:700;">+${diff}</span>`;
    if (diff < 0) return `<span style="color:#dc2626;font-weight:700;">${diff}</span>`;
    return `<span style="color:#64748b;">不变</span>`;
  }

  function openBackupRestoreModal() {
    const modal = document.getElementById("backupRestoreModal");
    if (!modal || !_pendingRestorePayload) return;
    const data = _pendingRestorePayload;
    const { sourceLabel, isSnapshot, keepLocalZettelsDefault } = _pendingRestoreMeta;

    const titleEl = document.getElementById("backupRestoreTitle");
    const subEl = document.getElementById("backupRestoreSub");
    const tableEl = document.getElementById("backupRestoreCompareTable");
    const warnEl = document.getElementById("backupRestoreWarn");
    const actionsEl = document.getElementById("backupRestoreActions");

    const curB = Array.isArray(books) ? books.length : 0;
    const curN = Array.isArray(notes) ? notes.length : 0;
    const curZ = Array.isArray(zettelCards) ? zettelCards.length : 0;
    const curM = Array.isArray(mocCards) ? mocCards.length : 0;
    const curD = Array.isArray(zettelDrafts) ? zettelDrafts.length : 0;

    const incB = Array.isArray(data.books) ? data.books.length : 0;
    const incN = Array.isArray(data.notes) ? data.notes.length : 0;
    const incZ = Array.isArray(data.zettelCards) ? data.zettelCards.length : 0;
    const incM = Array.isArray(data.mocCards) ? data.mocCards.length : 0;
    const incD = Array.isArray(data.zettelDrafts) ? data.zettelDrafts.length : 0;

    const exportedTime = data.exportedAt ? _formatDateTimeReadable(new Date(data.exportedAt).getTime()) : "未知时间";

    if (titleEl) {
      titleEl.textContent = isSnapshot ? "🕒 确认回滚自动快照" : "📂 备份导入与数据对比";
    }
    if (subEl) {
      subEl.innerHTML = `来源：<b>${_escHtml(sourceLabel || "本地备份文件")}</b> · 备份时间：<b>${_escHtml(exportedTime)}</b>`;
    }
    if (tableEl) {
      const rows = [
        ["📚 书籍", curB, incB, "本"],
        ["📝 书摘笔记", curN, incN, "条"],
        ["🧬 永久卡（含雏形）", curZ, incZ, "张"],
        ["🗺️ 主题索引 (MOC)", curM, incM, "个"],
        ["✏️ 草稿箱", curD, incD, "条"]
      ];
      tableEl.innerHTML = `
        <table style="width:100%; border-collapse:collapse; font-size:12.5px;">
          <thead>
            <tr style="background:#f1f5f9; color:#475569; text-align:left;">
              <th style="padding:7px 9px; border-radius:6px 0 0 6px;">数据类型</th>
              <th style="padding:7px 9px;">当前本地</th>
              <th style="padding:7px 9px;">将导入备份</th>
              <th style="padding:7px 9px; border-radius:0 6px 6px 0;">若覆盖变化</th>
            </tr>
          </thead>
          <tbody>
            ${rows.map(([label, cv, iv, unit]) => `
              <tr style="border-bottom:1px solid #f1f5f9;">
                <td style="padding:7px 9px; font-weight:600; color:#1e293b;">${label}</td>
                <td style="padding:7px 9px; color:#475569;">${cv} ${unit}</td>
                <td style="padding:7px 9px; color:#0f172a; font-weight:600;">${iv} ${unit}</td>
                <td style="padding:7px 9px;">${_formatDiffDelta(cv, iv)}</td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      `;
    }

    const isEmptyLocal = curB === 0 && curN === 0 && curZ === 0 && curM === 0;
    if (warnEl) {
      if (isEmptyLocal) {
        warnEl.classList.remove("hidden");
        warnEl.innerHTML = `💡 <b>首次导入确认</b>：核对上方即将导入的书籍、书摘、永久卡与主题索引数量，点击确认后即刻完成恢复（大文件可能需要几秒钟解析，请勿关闭页面）。`;
      } else if (keepLocalZettelsDefault) {
        warnEl.classList.remove("hidden");
        warnEl.innerHTML = `⚠️ <b>旧版备份提醒</b>：该备份不含永久卡，而当前本地已有 <b>${curZ}</b> 张永久卡。建议选择「🔀 智能增量合并」或「覆盖书摘并保留本地永久卡」。`;
      } else if (isSnapshot) {
        warnEl.classList.remove("hidden");
        warnEl.innerHTML = `💡 <b>回滚说明</b>：「覆盖回滚」会将当前本地数据完整退回到该快照时间点（适合撤销误删/误改）；若只想找回部分漏掉的卡片，可选「增量合并」。`;
      } else {
        warnEl.classList.remove("hidden");
        warnEl.innerHTML = `💡 <b>如何选择</b>：多设备（iOS / 安卓 / 电脑）汇总请选 <b>「🔀 智能增量合并」</b>（按更新时间保留较新内容，不丢任何一端新增）；需要彻底重置或回退时请选 <b>「♻️ 全量覆盖还原」</b>。`;
      }
    }

    if (actionsEl) {
      if (isEmptyLocal) {
        actionsEl.innerHTML = `
          <button type="button" class="ghost" onclick="closeBackupRestoreModal()">取消</button>
          <button type="button" onclick="confirmBackupRestoreAction('overwrite')">📥 确认导入此备份</button>
        `;
      } else if (isSnapshot) {
        actionsEl.innerHTML = `
          <button type="button" class="ghost" onclick="closeBackupRestoreModal()">取消</button>
          <button type="button" class="secondary" onclick="confirmBackupRestoreAction('merge')">🔀 仅增量合并</button>
          <button type="button" style="background:#dc2626;" onclick="confirmBackupRestoreAction('overwrite')">♻️ 覆盖回滚到此快照</button>
        `;
      } else if (keepLocalZettelsDefault) {
        actionsEl.innerHTML = `
          <button type="button" class="ghost" onclick="closeBackupRestoreModal()">取消</button>
          <button type="button" class="secondary" onclick="confirmBackupRestoreAction('overwrite_keep_zettels')">♻️ 覆盖书摘(保留永久卡)</button>
          <button type="button" onclick="confirmBackupRestoreAction('merge')">🔀 智能增量合并</button>
        `;
      } else {
        actionsEl.innerHTML = `
          <button type="button" class="ghost" onclick="closeBackupRestoreModal()">取消</button>
          <button type="button" style="background:#dc2626;" onclick="confirmBackupRestoreAction('overwrite')">♻️ 全量覆盖还原</button>
          <button type="button" onclick="confirmBackupRestoreAction('merge')">🔀 智能增量合并（推荐）</button>
        `;
      }
    }

    modal.classList.remove("hidden");
    if (typeof pushNavState === "function") {
      pushNavState({ tab: typeof currentTabName !== "undefined" ? currentTabName : "review", view: "modal-backup-restore" });
    }
  }

  function closeBackupRestoreModal() {
    const modal = document.getElementById("backupRestoreModal");
    if (modal) modal.classList.add("hidden");
    _pendingRestorePayload = null;
  }

  async function savePreImportEmergencySnapshot(modeLabel = "") {
    try {
      const noteCount = typeof notes !== "undefined" && Array.isArray(notes) ? notes.length : 0;
      const zettelCount = typeof zettelCards !== "undefined" && Array.isArray(zettelCards) ? zettelCards.length : 0;
      const bookCount = typeof books !== "undefined" && Array.isArray(books) ? books.length : 0;
      if (noteCount === 0 && zettelCount === 0 && bookCount === 0) return false;
      const list = await loadAutoSnapshots();
      const nowMs = Date.now();
      const entry = {
        id: `preimport_${nowMs}`,
        dateKey: _todayDateKey(new Date(nowMs)),
        createdAtMs: nowMs,
        isPreImport: true,
        label: modeLabel ? `导入前留底（${modeLabel}）` : "导入前自动留底",
        stats: { books: bookCount, notes: noteCount, zettels: zettelCount },
        payload: structuredClone(buildFullBackupPayload())
      };
      const preImports = [entry, ...list.filter((s) => s && s.isPreImport)].slice(0, 2);
      const dailies = list.filter((s) => s && !s.isPreImport).slice(0, AUTO_SNAPSHOT_MAX);
      await saveAutoSnapshots([...preImports, ...dailies]);
      return true;
    } catch {
      return false;
    }
  }

  function confirmBackupRestoreAction(mode) {
    const data = _pendingRestorePayload;
    const meta = { ..._pendingRestoreMeta };
    closeBackupRestoreModal();
    if (!data) return;
    if (typeof window.setAppLoadingOverlay === "function") {
      window.setAppLoadingOverlay(true, mode === "merge" ? "正在留底并智能合并备份数据，请稍候…" : "正在留底并导入备份数据，请稍候…");
    }
    requestAnimationFrame(() => {
      setTimeout(async () => {
        try {
          // 后悔药：只要当前本地已有数据，执行覆盖或合并前先强制留 1 份独立的导入前应急快照
          if (!meta.isSnapshot) {
            await savePreImportEmergencySnapshot(mode === "merge" ? "合并前" : "覆盖前");
          }
          if (mode === "merge") {
            mergeFullBackupObject(data);
          } else if (mode === "overwrite_keep_zettels") {
            applyFullBackupObject(data, true);
          } else {
            applyFullBackupObject(data, false);
          }
        } catch (err) {
          console.error("Backup restore failed:", err);
          showToast(`⚠️ 导入备份时发生异常，原有数据已完整保留：${err && err.message ? err.message : "请检查文件"}`, 4800);
        } finally {
          if (typeof window.setAppLoadingOverlay === "function") window.setAppLoadingOverlay(false);
        }
      }, 30);
    });
  }

  function restoreJsonBackupWithConfirm(data, sourceLabel = "", opts = {}) {
    const check = _validateBackupPayload(data);
    if (!check.ok) {
      showToast(`❌ ${check.error}`, 4200);
      return false;
    }

    const backupZCount = Array.isArray(data.zettelCards) ? data.zettelCards.length : 0;

    _pendingRestorePayload = data;
    _pendingRestoreMeta = {
      sourceLabel: sourceLabel || "本地备份文件",
      isSnapshot: !!(opts && opts.isSnapshot),
      keepLocalZettelsDefault: backupZCount === 0 && zettelCards.length > 0
    };

    if (document.getElementById("backupRestoreModal")) {
      openBackupRestoreModal();
      return true;
    }

    const curB = books.length, curN = notes.length, curZ = zettelCards.length;
    const incB = (data.books || []).length, incN = (data.notes || []).length, incZ = backupZCount;
    openConfirmModal(
      "确认恢复备份？",
      `当前本地（${curB} 本书 · ${curN} 条书摘 · ${curZ} 张永久卡）→ 将导入（${incB} 本书 · ${incN} 条书摘 · ${incZ} 张永久卡）。确认覆盖吗？`,
      () => applyFullBackupObject(data, _pendingRestoreMeta.keepLocalZettelsDefault),
      "确认覆盖恢复",
      "取消",
      () => {},
      "#dc2626"
    );
    return true;
  }

  // ==================== 3. 电脑固定备份目录（File System Access API） ====================

  function isMobileDevice() {
    if (typeof navigator === "undefined") return false;
    if (navigator.userAgentData && typeof navigator.userAgentData.mobile === "boolean") {
      if (navigator.userAgentData.mobile) return true;
    }
    const ua = navigator.userAgent || "";
    if (/Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Mobile|HarmonyOS|MicroMessenger/i.test(ua)) {
      return true;
    }
    if (/Macintosh/i.test(ua) && typeof navigator.maxTouchPoints === "number" && navigator.maxTouchPoints > 1) {
      return true;
    }
    if (typeof window !== "undefined" && window.matchMedia && window.matchMedia("(pointer: coarse)").matches && window.innerWidth <= 1024) {
      return true;
    }
    return false;
  }

  function isLocalDirApiSupported() {
    if (isMobileDevice()) return false;
    return typeof window !== "undefined" && typeof window.showDirectoryPicker === "function";
  }

  async function loadSavedLocalDirHandle() {
    if (_localDirHandle) return _localDirHandle;
    if (typeof idbStore !== "undefined" && idbStore && typeof idbStore.get === "function") {
      try {
        const saved = await idbStore.get(WR_LOCAL_DIR_HANDLE_KEY);
        if (saved && typeof saved.getFileHandle === "function") {
          _localDirHandle = saved;
          return _localDirHandle;
        }
      } catch (_) {}
    }
    return null;
  }

  async function saveLocalDirHandle(handle) {
    _localDirHandle = handle || null;
    if (typeof idbStore !== "undefined" && idbStore && typeof idbStore.set === "function") {
      try {
        await idbStore.set(WR_LOCAL_DIR_HANDLE_KEY, _localDirHandle);
      } catch (_) {}
    }
  }

  async function ensureDirPermission(handle, mode = "readwrite") {
    if (!handle) return false;
    try {
      if (typeof handle.queryPermission === "function") {
        const q = await handle.queryPermission({ mode });
        if (q === "granted") return true;
      }
      if (typeof handle.requestPermission === "function") {
        const r = await handle.requestPermission({ mode });
        return r === "granted";
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  async function _getBackupSubdirHandle(parentHandle, createSub = true) {
    if (!parentHandle) return null;
    if (parentHandle.name === LOCAL_DIR_SUBFOLDER_NAME) return parentHandle;
    try {
      return await parentHandle.getDirectoryHandle(LOCAL_DIR_SUBFOLDER_NAME, { create: !!createSub });
    } catch (_) {
      return parentHandle;
    }
  }

  async function _pruneLocalDirBackups(dirHandle, maxKeep = LOCAL_DIR_MAX_BACKUPS) {
    try {
      const files = [];
      for await (const entry of dirHandle.values()) {
        if (!entry || entry.kind !== "file") continue;
        if (!/^weread-notes-backup_.*\.json$/i.test(entry.name)) continue;
        try {
          const f = await entry.getFile();
          files.push({ name: entry.name, lastModified: f.lastModified || 0 });
        } catch (_) {}
      }
      if (files.length <= maxKeep) return 0;
      files.sort((a, b) => (b.lastModified - a.lastModified) || b.name.localeCompare(a.name));
      const toRemove = files.slice(maxKeep);
      let removed = 0;
      for (const oldFile of toRemove) {
        try {
          await dirHandle.removeEntry(oldFile.name);
          removed++;
        } catch (_) {}
      }
      return removed;
    } catch (_) {
      return 0;
    }
  }

  async function refreshLocalDirBackupUI() {
    const box = document.getElementById("localDirBackupBox");
    const label = document.getElementById("localDirNameLabel");
    const explainBox = document.getElementById("backupExplainBox");
    const deviceTitle = document.getElementById("backupDeviceSectionTitle");
    const isDesktopDir = isLocalDirApiSupported();

    if (deviceTitle) {
      deviceTitle.textContent = isDesktopDir
        ? "💾 数据备份（当前：电脑端 · 自动快照 + 7 份滚动文件夹）"
        : "💾 数据备份（当前：手机端 · 自动快照 + 外部文件备份）";
    }
    if (explainBox) {
      explainBox.innerHTML = isDesktopDir
        ? `· <b>应用内 7 天自动快照</b>：每天首次打开静默保存 1 份（最多 7 份），适合<b>误删、误改卡片时一键回滚</b>。<br/>· <b>电脑备份文件夹 / 导出文件</b>：直接存入本机 <code>weread-notes-backups</code> 文件夹（自动滚动保留最新 7 份）或导出单份 <code>.json</code>，适合<b>清缓存或换设备前</b>留档。`
        : `· <b>应用内 7 天自动快照</b>：每天首次打开静默保存 1 份（最多 7 份），适合<b>误删、误改卡片时一键回滚</b>。<br/>· <b>导出外部备份文件 (.json)</b>：手机浏览器不支持直写系统文件夹，请定期点下方导出带时间戳的 <code>.json</code> 存到手机文件/网盘，防止<b>清理缓存或换手机</b>丢失数据。`;
    }

    if (!box) return;
    if (!isDesktopDir) {
      box.classList.add("hidden");
      return;
    }
    box.classList.remove("hidden");
    const handle = await loadSavedLocalDirHandle();
    if (label) {
      if (handle && handle.name) {
        label.textContent = handle.name === LOCAL_DIR_SUBFOLDER_NAME
          ? handle.name
          : `${handle.name}/${LOCAL_DIR_SUBFOLDER_NAME}`;
      } else {
        label.textContent = "未选择（首次备份会自动创建 weread-notes-backups 文件夹）";
      }
    }
  }

  async function bindLocalBackupDir() {
    if (!isLocalDirApiSupported()) {
      showToast("当前浏览器不支持固定目录绑定（请使用电脑版 Chrome / Edge）");
      return null;
    }
    try {
      let handle;
      try {
        handle = await window.showDirectoryPicker({ id: "weread-notes-backup-dir", mode: "readwrite" });
      } catch (optErr) {
        if (optErr && optErr.name === "AbortError") return null;
        handle = await window.showDirectoryPicker();
      }
      if (!handle) return null;
      await saveLocalDirHandle(handle);
      await _getBackupSubdirHandle(handle, true);
      await refreshLocalDirBackupUI();
      const listEl = document.getElementById("localDirBackupList");
      if (listEl) {
        listEl.replaceChildren();
        listEl.classList.add("hidden");
      }
      const displayPath = handle.name === LOCAL_DIR_SUBFOLDER_NAME
        ? handle.name
        : `${handle.name}/${LOCAL_DIR_SUBFOLDER_NAME}`;
      showToast(`✅ 已绑定备份文件夹：${displayPath}`);
      return handle;
    } catch (err) {
      if (err && err.name === "AbortError") return null;
      showToast(`选择目录失败：${err && err.message ? err.message : "权限被拒绝"}`);
      return null;
    }
  }

  async function backupToLocalDir() {
    if (!isLocalDirApiSupported()) {
      showToast("当前浏览器不支持固定目录备份，请点击「导出备份文件」下载 .json");
      return;
    }
    let handle = await loadSavedLocalDirHandle();
    if (!handle) {
      handle = await bindLocalBackupDir();
      if (!handle) return;
    }
    const granted = await ensureDirPermission(handle, "readwrite");
    if (!granted) {
      showToast("未获得该目录的写入权限，请重新授权或更换目录");
      return;
    }
    try {
      const targetDir = await _getBackupSubdirHandle(handle, true);
      const filename = buildTimestampedBackupFilename();
      // 深拷贝生成独立快照，杜绝与当前内存全局数组共享引用导致回滚拿到改坏的数据
      const payload = structuredClone(buildFullBackupPayload());
      const content = JSON.stringify(payload, null, 2);
      const fileHandle = await targetDir.getFileHandle(filename, { create: true });
      const writable = await fileHandle.createWritable();
      await writable.write(content);
      await writable.close();

      const pruned = await _pruneLocalDirBackups(targetDir, LOCAL_DIR_MAX_BACKUPS);
      setLastExternalBackupAt(Date.now());
      const pruneHint = pruned > 0 ? `（已自动清理 ${pruned} 份旧备份，保留最新 ${LOCAL_DIR_MAX_BACKUPS} 份）` : "";
      showToast(`✅ 已备份到 ${targetDir.name}/${filename}${pruneHint}`);

      const listEl = document.getElementById("localDirBackupList");
      if (listEl && !listEl.classList.contains("hidden")) {
        await listLocalDirBackups(true);
      }
    } catch (err) {
      showToast(`写入备份目录失败：${err && err.message ? err.message : "请检查目录权限"}`);
    }
  }

  async function _scanLocalDirBackups(handle) {
    const targetDir = await _getBackupSubdirHandle(handle, false);
    const entries = [];
    const seen = new Set();
    const scanOne = async (dir) => {
      if (!dir) return;
      for await (const entry of dir.values()) {
        if (!entry || entry.kind !== "file") continue;
        if (!entry.name.toLowerCase().endsWith(".json")) continue;
        if (seen.has(entry.name)) continue;
        seen.add(entry.name);
        try {
          const file = await entry.getFile();
          entries.push({
            name: entry.name,
            size: file.size,
            lastModified: file.lastModified || 0,
            handle: entry
          });
        } catch (_) {}
      }
    };
    await scanOne(targetDir);
    if (targetDir !== handle && entries.length === 0) {
      await scanOne(handle);
    }
    entries.sort((a, b) => (b.lastModified - a.lastModified) || b.name.localeCompare(a.name));
    return entries;
  }

  async function listLocalDirBackups(silent = false) {
    if (!isLocalDirApiSupported()) {
      showToast("当前浏览器不支持直接读取固定目录，请用上方按钮选择 .json 文件恢复");
      return;
    }
    let handle = await loadSavedLocalDirHandle();
    if (!handle) {
      handle = await bindLocalBackupDir();
      if (!handle) return;
    }
    const granted = await ensureDirPermission(handle, "read");
    if (!granted) {
      showToast("未获得该目录的读取权限，请重新授权或更换目录");
      return;
    }

    const listEl = document.getElementById("localDirBackupList");
    if (!listEl) return;

    try {
      const entries = await _scanLocalDirBackups(handle);
      _localDirBackupEntries = entries;
      listEl.classList.remove("hidden");

      if (!entries.length) {
        listEl.innerHTML = `<div class="muted" style="font-size: 12px; padding: 6px 2px;">备份文件夹中暂无 .json 备份文件。</div>`;
        if (!silent) showToast("备份文件夹中暂无 .json 备份文件");
        return;
      }

      listEl.innerHTML = entries
        .map((item, idx) => `
          <div class="cloud-item">
            <div style="min-width: 0; flex: 1;">
              <div style="font-weight: 600; color: #0f172a; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${_escHtml(item.name)}">${idx === 0 ? "⚡ " : ""}${_escHtml(item.name)}</div>
              <div class="muted" style="font-size: 11px; margin-top: 2px;">${_formatDateTimeReadable(item.lastModified)} · ${_formatFileSize(item.size)}${idx === 0 ? " · 最新" : ""}</div>
            </div>
            <button type="button" class="secondary" style="padding: 4px 10px; font-size: 12px; flex-shrink: 0;" onclick="restoreLocalDirBackupByIndex(${idx})">还原</button>
          </div>
        `)
        .join("");

      if (!silent) showToast(`已读取目录中 ${entries.length} 份备份文件`);
    } catch (err) {
      showToast(`读取备份目录失败：${err && err.message ? err.message : "请重试"}`);
    }
  }

  async function restoreLatestLocalDirBackup() {
    if (!isLocalDirApiSupported()) {
      showToast("当前浏览器不支持直接读取固定目录，请通过「选择 .json 备份文件恢复」导入");
      return;
    }
    let handle = await loadSavedLocalDirHandle();
    if (!handle) {
      handle = await bindLocalBackupDir();
      if (!handle) return;
    }
    const granted = await ensureDirPermission(handle, "read");
    if (!granted) {
      showToast("未获得该目录的读取权限，请重新授权或更换目录");
      return;
    }
    try {
      const entries = await _scanLocalDirBackups(handle);
      _localDirBackupEntries = entries;
      if (!entries.length) {
        showToast("备份文件夹中暂无 .json 备份文件");
        return;
      }
      await restoreLocalDirBackupByIndex(0);
    } catch (err) {
      showToast(`读取最新备份失败：${err && err.message ? err.message : "请重试"}`);
    }
  }

  async function restoreLocalDirBackupByIndex(idx) {
    const item = _localDirBackupEntries[idx];
    if (!item || !item.handle) {
      showToast("未找到对应备份文件，请重新刷新列表");
      return;
    }
    try {
      const file = await item.handle.getFile();
      const text = await file.text();
      const data = JSON.parse(text);
      restoreJsonBackupWithConfirm(data, item.name);
    } catch (_) {
      showToast("备份文件读取或解析失败，请检查 JSON 文件是否完整");
    }
  }

  // ==================== 3.5 双层备份第一层：全平台 7 天静默自动快照 ====================

  function _todayDateKey(date = new Date()) {
    const d = date instanceof Date ? date : new Date(date);
    return `${d.getFullYear()}-${_pad2(d.getMonth() + 1)}-${_pad2(d.getDate())}`;
  }

  async function loadAutoSnapshots() {
    let list = [];
    try {
      if (typeof idbStore !== "undefined" && idbStore && typeof idbStore.get === "function") {
        const saved = await idbStore.get(WR_AUTO_SNAPSHOTS_KEY);
        if (Array.isArray(saved)) list = saved;
      }
    } catch (_) {}
    if (!list.length) {
      try {
        const raw = window.localStorage.getItem(WR_AUTO_SNAPSHOTS_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) list = parsed;
        }
      } catch (_) {}
    }
    list.sort((a, b) => (Number(b.createdAtMs || 0) - Number(a.createdAtMs || 0)));
    const preImports = list.filter((s) => s && s.isPreImport).slice(0, 2);
    const dailies = list.filter((s) => s && !s.isPreImport).slice(0, AUTO_SNAPSHOT_MAX);
    _cachedAutoSnapshots = [...preImports, ...dailies];
    return _cachedAutoSnapshots;
  }

  async function saveAutoSnapshots(list) {
    const sorted = (Array.isArray(list) ? list : [])
      .sort((a, b) => (Number(b.createdAtMs || 0) - Number(a.createdAtMs || 0)));
    const preImports = sorted.filter((s) => s && s.isPreImport).slice(0, 2);
    const dailies = sorted.filter((s) => s && !s.isPreImport).slice(0, AUTO_SNAPSHOT_MAX);
    const trimmed = [...preImports, ...dailies];
    _cachedAutoSnapshots = trimmed;
    let savedToIdb = false;
    try {
      if (typeof idbStore !== "undefined" && idbStore && typeof idbStore.set === "function") {
        await idbStore.set(WR_AUTO_SNAPSHOTS_KEY, trimmed);
        savedToIdb = true;
      }
    } catch (_) {}
    if (!savedToIdb) {
      try {
        // IDB 不可用时仅回退保存最新 1 份且限 1.5MB，避免挤爆 localStorage 5MB 配额
        const serialized = JSON.stringify(trimmed.slice(0, 1));
        if (serialized.length <= 1500000) {
          window.localStorage.setItem(WR_AUTO_SNAPSHOTS_KEY, serialized);
        }
      } catch (_) {}
    }
    refreshBackupStatusUI();
  }

  async function runDailyAutoSnapshotIfNeeded(force = false) {
    try {
      const noteCount = typeof notes !== "undefined" && Array.isArray(notes) ? notes.length : 0;
      const zettelCount = typeof zettelCards !== "undefined" && Array.isArray(zettelCards) ? zettelCards.length : 0;
      const bookCount = typeof books !== "undefined" && Array.isArray(books) ? books.length : 0;
      if (noteCount === 0 && zettelCount === 0 && bookCount === 0) return false;

      const list = await loadAutoSnapshots();
      const todayKey = _todayDateKey();
      if (!force && list.some((s) => s && !s.isPreImport && s.dateKey === todayKey)) {
        refreshBackupStatusUI();
        return false;
      }

      // 深拷贝生成独立快照，杜绝与当前内存全局数组共享引用导致回滚拿到改坏的数据
      const payload = structuredClone(buildFullBackupPayload());
      const nowMs = Date.now();
      const entry = {
        id: `snap_${nowMs}`,
        dateKey: todayKey,
        createdAtMs: nowMs,
        stats: { books: bookCount, notes: noteCount, zettels: zettelCount },
        payload
      };
      // 同一天强制触发时覆盖当日快照，保留 2 份导入前留底 + 最多 7 份每日滚动
      const preImports = list.filter((s) => s && s.isPreImport).slice(0, 2);
      const dailies = [entry, ...list.filter((s) => s && !s.isPreImport && s.dateKey !== todayKey)].slice(0, AUTO_SNAPSHOT_MAX);
      await saveAutoSnapshots([...preImports, ...dailies]);
      return true;
    } catch (_) {
      return false;
    }
  }

  async function refreshBackupStatusUI() {
    const snapEl = document.getElementById("autoSnapshotStatusLabel");
    const extEl = document.getElementById("externalBackupStatusLabel");
    if (snapEl) {
      const list = _cachedAutoSnapshots.length ? _cachedAutoSnapshots : await loadAutoSnapshots();
      if (list.length) {
        const latest = list[0];
        snapEl.textContent = `最近自动快照：${_formatDateTimeReadable(latest.createdAtMs)}（已保留 ${list.length}/${AUTO_SNAPSHOT_MAX} 份）`;
      } else {
        snapEl.textContent = "最近自动快照：将在有笔记数据后每日首次打开时自动生成";
      }
    }
    if (extEl) {
      const extMs = getLastExternalBackupAt();
      if (!extMs) {
        extEl.textContent = "最近外部备份：尚未导出（建议定期导出一份 JSON，防止清理浏览器缓存丢失数据）";
      } else {
        const days = Math.floor((Date.now() - extMs) / 86400000);
        extEl.textContent = days >= 7
          ? `最近外部备份：${_formatDateTimeReadable(extMs)}（已间隔 ${days} 天，建议导出一份新备份）`
          : `最近外部备份：${_formatDateTimeReadable(extMs)}`;
      }
    }
  }

  async function toggleAutoSnapshotsList(forceOpen = false) {
    const listEl = document.getElementById("autoSnapshotsList");
    if (!listEl) return;
    if (!forceOpen && !listEl.classList.contains("hidden")) {
      listEl.classList.add("hidden");
      return;
    }
    const list = await loadAutoSnapshots();
    listEl.classList.remove("hidden");
    if (!list.length) {
      listEl.innerHTML = `<div class="muted" style="font-size: 12px; padding: 6px 2px;">暂无自动快照。当你导入或写下笔记后，每天首次打开应用会自动保存 1 份，最多滚动保留 7 份。</div>`;
      return;
    }
    listEl.innerHTML = list.map((snap, idx) => {
      const st = snap.stats || {};
      const titleLabel = snap.isPreImport
        ? `🛡️ ${_escHtml(snap.label || "导入前自动留底")}`
        : `${idx === 0 ? "🕒 " : ""}${_escHtml(snap.dateKey || "")} 自动快照${idx === 0 ? "（最新）" : ""}`;
      return `
        <div class="cloud-item">
          <div style="min-width: 0; flex: 1;">
            <div style="font-weight: 600; color: #0f172a;">${titleLabel}</div>
            <div class="muted" style="font-size: 11px; margin-top: 2px;">${_formatDateTimeReadable(snap.createdAtMs)} · ${st.books || 0} 本书 · ${st.notes || 0} 条书摘 · ${st.zettels || 0} 张卡片</div>
          </div>
          <button type="button" class="secondary" style="padding: 4px 10px; font-size: 12px; flex-shrink: 0;" onclick="restoreAutoSnapshotByIndex(${idx})">回滚</button>
        </div>
      `;
    }).join("");
  }

  async function restoreAutoSnapshotByIndex(idx) {
    const list = _cachedAutoSnapshots.length ? _cachedAutoSnapshots : await loadAutoSnapshots();
    const snap = list[idx];
    if (!snap || !snap.payload) {
      showToast("未找到该自动快照，请重试");
      return;
    }
    restoreJsonBackupWithConfirm(structuredClone(snap.payload), `${snap.dateKey || ""} 自动快照`, { isSnapshot: true });
  }

  // ==================== 4. 微信读书 Skills 按书增量同步 + 全量元数据回填 + 变更追踪 ====================

  function onWeReadSyncRangeChange() {
    const sel = document.getElementById("wereadSyncRange");
    const kwInput = document.getElementById("wereadSyncKeyword");
    if (!sel || !kwInput) return;
    kwInput.classList.toggle("hidden", sel.value !== "keyword");
  }

  let _quickSyncBannerHideTimer = null;

  function _setSyncProgressUI({ running, visible, text, percent, showBanner }) {
    const startBtn = document.getElementById("wereadSyncStartBtn");
    const stopBtn = document.getElementById("wereadSyncStopBtn");
    const box = document.getElementById("wereadSyncProgressBox");
    const txt = document.getElementById("wereadSyncProgressText");
    const fill = document.getElementById("wereadSyncProgressFill");

    if (startBtn) startBtn.disabled = !!running;
    if (stopBtn) stopBtn.classList.toggle("hidden", !running);
    if (box && typeof visible === "boolean") box.classList.toggle("hidden", !visible);
    if (txt && typeof text === "string") txt.textContent = text;
    if (fill && typeof percent === "number") {
      const clamped = Math.max(0, Math.min(100, Math.round(percent)));
      fill.style.width = `${clamped}%`;
    }

    const topBtn = document.getElementById("topQuickSyncBtn");
    if (topBtn) {
      topBtn.classList.toggle("syncing", !!running);
      topBtn.disabled = !!running;
      topBtn.textContent = running ? "⏳ 同步中..." : "🔄 导入最新";
    }

    const banner = document.getElementById("quickSyncBanner");
    const bannerTxt = document.getElementById("quickSyncBannerText");
    const bannerFill = document.getElementById("quickSyncBannerFill");
    const bannerStopBtn = document.getElementById("quickSyncBannerStopBtn");
    if (banner) {
      clearTimeout(_quickSyncBannerHideTimer);
      const settingsClosed = document.getElementById("settingsModal")?.classList.contains("hidden");
      const shouldShow = typeof showBanner === "boolean" ? showBanner : (running && settingsClosed);
      if (shouldShow) {
        banner.classList.remove("hidden");
      } else if (!running) {
        if (!banner.classList.contains("hidden")) {
          _quickSyncBannerHideTimer = setTimeout(() => {
            banner.classList.add("hidden");
          }, 2200);
        }
      }
      if (bannerTxt && typeof text === "string") bannerTxt.textContent = text;
      if (bannerFill && typeof percent === "number") {
        bannerFill.style.width = `${Math.max(0, Math.min(100, Math.round(percent)))}%`;
      }
      if (bannerStopBtn) bannerStopBtn.classList.toggle("hidden", !running);
    }
  }

  function _findExistingBookInLibrary(candidate) {
    if (!candidate) return null;
    const normCand = normalizeForDedup(candidate.title);
    const candUrl = String(candidate.wereadUrl || "").trim();
    const candId = String(candidate.bookId || "").trim();
    for (const b of books) {
      if (!b) continue;
      if (candId && b.bookId && String(b.bookId).trim() === candId) return b;
      if (b.title === candidate.title || (b.origTitle && b.origTitle === candidate.title)) return b;
      if (candUrl && b.wereadUrl && b.wereadUrl.trim() === candUrl) return b;
      if (normCand && (normalizeForDedup(b.title) === normCand || (b.origTitle && normalizeForDedup(b.origTitle) === normCand))) return b;
    }
    return null;
  }

  function _ensureBookEditBucket(title) {
    bookEdits[title] = bookEdits[title] || { words: "", douban: "", myScore: "" };
    return bookEdits[title];
  }

  function mergeIncrementalBooksAndNotes(incomingBooks, incomingNotes, bookReviewsByTitle = {}, options = {}) {
    const officialTimestamps = Boolean(options && options.officialTimestamps);
    if (((incomingBooks && incomingBooks.length > 0) || (incomingNotes && incomingNotes.length > 0)) && typeof window.cleanupUntouchedSampleData === "function") {
      window.cleanupUntouchedSampleData(true);
    }
    let addedBookCount = 0;
    let enrichedBookCount = 0;

    const existingByTitle = new Map();
    const existingByNormTitle = new Map();
    const existingByUrl = new Map();
    const existingById = new Map();

    const bookDiffMap = new Map();
    const getOrCreateBookDiff = (title, defaultAction = "updated") => {
      if (!bookDiffMap.has(title)) {
        bookDiffMap.set(title, {
          title,
          action: defaultAction,
          updatedFields: [],
          fieldChanges: [],
          newNoteCount: 0,
          updatedNoteCount: 0
        });
      }
      return bookDiffMap.get(title);
    };
    const markBookFieldUpdated = (title, fieldLabel, changeDetail = null) => {
      const entry = getOrCreateBookDiff(title, "updated");
      if (fieldLabel && !entry.updatedFields.includes(fieldLabel)) {
        entry.updatedFields.push(fieldLabel);
      }
      if (changeDetail && changeDetail.label) {
        const idx = entry.fieldChanges.findIndex((x) => x.label === changeDetail.label);
        if (idx >= 0) {
          const prev = entry.fieldChanges[idx];
          entry.fieldChanges[idx] = {
            label: changeDetail.label,
            from: prev.from !== undefined ? prev.from : changeDetail.from,
            to: changeDetail.to,
            text: changeDetail.text || prev.text
          };
        } else {
          entry.fieldChanges.push(changeDetail);
        }
      }
    };

    const indexBook = (b) => {
      if (!b) return;
      if (b.bookId) existingById.set(String(b.bookId).trim(), b);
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

    const activeIncomingBooks = [];
    const deletedTitleSet = new Set();

    (incomingBooks || []).forEach((rawBook) => {
      if (!rawBook || !rawBook.title) return;
      const nb = { origTitle: rawBook.title, ...rawBook };
      if (deletedBooks.includes(nb.title)) {
        deletedTitleSet.add(nb.title);
        if (typeof upsertTrashBook === "function") upsertTrashBook(nb);
      } else {
        activeIncomingBooks.push(nb);
      }
    });

    activeIncomingBooks.forEach((nb) => {
      const exist =
        (nb.bookId && existingById.get(String(nb.bookId).trim())) ||
        existingByTitle.get(nb.title) ||
        (nb.wereadUrl && existingByUrl.get(nb.wereadUrl.trim())) ||
        existingByNormTitle.get(normalizeForDedup(nb.title));

      if (exist) {
        if (nb.title && nb.title !== exist.title) existingByTitle.set(nb.title, exist);
        const isMod = modifiedBooks.includes(exist.title) || (exist.origTitle && modifiedBooks.includes(exist.origTitle));
        let changed = false;
        const fieldsChanged = [];
        const fieldChanges = [];
        const pushChange = (label, fromVal = "", toVal = "", customText = "") => {
          if (!label) return;
          fieldsChanged.push(label);
          const f = String(fromVal ?? "").trim();
          const t = String(toVal ?? "").trim();
          let text = customText;
          if (!text) {
            if (f && t && f !== t) text = `${label} ${f} → ${t}`;
            else if (t) text = `补全${label} ${t}`;
            else text = `补全${label}`;
          }
          fieldChanges.push({ label, from: f, to: t, text });
        };

        const backfillStr = (prop, label, showVal = false) => {
          const val = String(nb[prop] || "").trim();
          if (!(String(exist[prop] || "").trim()) && val) {
            exist[prop] = val;
            changed = true;
            if (label) pushChange(label, "", showVal ? val : "");
            return true;
          }
          return false;
        };

        if (backfillStr("bookId", "")) {
          existingById.set(String(exist.bookId).trim(), exist);
        }
        backfillStr("author", "作者");
        backfillStr("translator", "译者");
        backfillStr("publisher", "出版社");
        backfillStr("publishTime", "出版时间", true);
        backfillStr("intro", "简介");
        backfillStr("category", "分类", true);
        backfillStr("coverUrl", "封面");
        backfillStr("isbn", "ISBN");
        if (backfillStr("wereadUrl", "链接")) {
          existingByUrl.set(exist.wereadUrl.trim(), exist);
        }
        backfillStr("startDate", "开读日期", true);
        if (backfillStr("finishDate", "读完日期", true)) {
          if (!isMod && exist.status !== "读完") {
            const prevStatus = exist.status || "在读";
            exist.status = "读完";
            pushChange("阅读状态", prevStatus, "读完");
          }
        }

        const incLastRead = String(nb.lastReadDate || "").trim();
        const curLastRead = String(exist.lastReadDate || "").trim();
        if (incLastRead && (!curLastRead || incLastRead > curLastRead)) {
          exist.lastReadDate = incLastRead;
          changed = true;
          pushChange("最近阅读", curLastRead, incLastRead);
        }

        const incReadDays = Number(nb.readDays || 0);
        const curReadDays = Number(exist.readDays || 0);
        if (incReadDays > curReadDays) {
          exist.readDays = incReadDays;
          changed = true;
          pushChange("阅读天数", curReadDays > 0 ? `${curReadDays}天` : "", `${incReadDays}天`);
        }

        backfillStr("wereadRating", "微信读书推荐值", true);
        const incRatingCount = Number(nb.wereadRatingCount || 0);
        const curRatingCount = Number(exist.wereadRatingCount || 0);
        if (incRatingCount > curRatingCount) {
          exist.wereadRatingCount = incRatingCount;
          changed = true;
          pushChange("评分人数", curRatingCount > 0 ? `${curRatingCount}人` : "", `${incRatingCount}人`);
        }

        if (!isMod) {
          if (exist.status !== "读完" && nb.status === "读完") {
            const prevStatus = exist.status || "在读";
            exist.status = "读完";
            changed = true;
            pushChange("阅读状态", prevStatus, "读完");
          }
          if ((nb.durationMins || 0) > (exist.durationMins || 0)) {
            const prevDur = exist.duration || (exist.durationMins ? `${exist.durationMins}分` : "");
            exist.duration = nb.duration;
            exist.durationMins = nb.durationMins;
            changed = true;
            pushChange("阅读时长", prevDur, nb.duration || `${nb.durationMins}分`);
          }
        }

        if (nb.importedWords !== undefined && nb.importedWords !== "" && Number(nb.importedWords) > 0) {
          const edit = _ensureBookEditBucket(exist.title);
          if (edit.words === "" || edit.words === undefined || edit.words === null) {
            edit.words = nb.importedWords;
            changed = true;
            pushChange("总字数", "", `${nb.importedWords}万字`);
          }
        }

        if (nb.importedMyScore !== undefined && nb.importedMyScore !== "" && nb.importedMyScore !== null) {
          const edit = _ensureBookEditBucket(exist.title);
          const src = edit.myScoreSource || "";
          const hasScore = edit.myScore !== "" && edit.myScore !== undefined && edit.myScore !== null;
          if (src !== "manual" && src !== "cleared") {
            if (!hasScore) {
              edit.myScore = nb.importedMyScore;
              edit.myScoreSource = "weread";
              changed = true;
              pushChange("微信评分", "", `${nb.importedMyScore}分`);
            } else if (src === "weread" || (!src && !isMod)) {
              const prevScore = String(edit.myScore);
              edit.myScoreSource = "weread";
              if (prevScore !== String(nb.importedMyScore)) {
                edit.myScore = nb.importedMyScore;
                changed = true;
                pushChange("微信评分", `${prevScore}分`, `${nb.importedMyScore}分`);
              }
            }
          }
        }

        const existEditSnap = bookEdits[exist.title];
        if (exist.status === "读完" || (existEditSnap && existEditSnap.manualFinished)) {
          exist.status = "读完";
          const edit = _ensureBookEditBucket(exist.title);
          if (edit.progress !== "100") {
            const prevProg = edit.progress ? `${edit.progress}%` : "";
            edit.progress = "100";
            if (changed) pushChange("阅读进度", prevProg, "100%");
          }
        } else if (nb.importedProgress !== undefined && nb.importedProgress !== "") {
          const edit = _ensureBookEditBucket(exist.title);
          const curProg = Number(edit.progress || 0);
          const newProg = Number(nb.importedProgress || 0);
          if (!edit.progress || (!isMod && newProg > curProg)) {
            const prevProg = edit.progress ? `${curProg}%` : "";
            edit.progress = String(nb.importedProgress);
            changed = true;
            pushChange("阅读进度", prevProg, `${newProg}%`);
          }
        }

        const revText = String(
          (bookReviewsByTitle && (bookReviewsByTitle[nb.title] || bookReviewsByTitle[exist.title])) ||
          nb.bookReviewText ||
          ""
        ).trim();
        if (revText) {
          const edit = _ensureBookEditBucket(exist.title);
          const hadRev = Boolean(String(edit.review || "").trim());
          const mergedRev = _mergeBookReviewText(edit.review, revText);
          if (mergedRev.changed) {
            edit.review = mergedRev.value;
            changed = true;
            pushChange("书评", "", "", hadRev ? "更新书评内容" : "补全书评内容");
          }
        }

        if (changed) {
          enrichedBookCount++;
          getOrCreateBookDiff(exist.title, "updated");
          fieldChanges.forEach((fc) => markBookFieldUpdated(exist.title, fc.label, fc));
          if (!fieldChanges.length && fieldsChanged.length) {
            fieldsChanged.forEach((f) => markBookFieldUpdated(exist.title, f));
          }
        }
      } else if (!modifiedBooks.includes(nb.title)) {
        const { importedProgress, importedWords, importedMyScore, bookReviewText, ...cleanBook } = nb;
        books.push(cleanBook);
        indexBook(cleanBook);

        if (importedWords !== undefined && importedWords !== "" && Number(importedWords) > 0) {
          const edit = _ensureBookEditBucket(cleanBook.title);
          if (edit.words === "" || edit.words === undefined || edit.words === null) {
            edit.words = importedWords;
          }
        }
        if (importedMyScore !== undefined && importedMyScore !== "" && importedMyScore !== null) {
          const edit = _ensureBookEditBucket(cleanBook.title);
          if ((edit.myScore === "" || edit.myScore === undefined || edit.myScore === null) && edit.myScoreSource !== "cleared") {
            edit.myScore = importedMyScore;
            edit.myScoreSource = "weread";
          }
        }
        if (cleanBook.status === "读完") {
          const edit = _ensureBookEditBucket(cleanBook.title);
          edit.progress = "100";
        } else if (importedProgress !== undefined && importedProgress !== "") {
          const edit = _ensureBookEditBucket(cleanBook.title);
          if (!edit.progress) {
            edit.progress = String(importedProgress);
          }
        }
        const revText = String(
          (bookReviewsByTitle && bookReviewsByTitle[nb.title]) ||
          bookReviewText ||
          ""
        ).trim();
        if (revText) {
          const edit = _ensureBookEditBucket(cleanBook.title);
          const mergedRev = _mergeBookReviewText(edit.review, revText);
          if (mergedRev.changed) {
            edit.review = mergedRev.value;
          }
        }
        addedBookCount++;
        const diffEntry = getOrCreateBookDiff(cleanBook.title, "added");
        diffEntry.action = "added";
      }
    });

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
    const noteDiffs = [];

    (incomingNotes || []).forEach((nn) => {
      if (!nn || !nn.quote) return;
      if (deletedTitleSet.has(nn.book) || deletedBooks.includes(nn.book)) {
        if (typeof upsertTrashNote === "function") upsertTrashNote(nn);
        skippedDupNotes++;
        return;
      }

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
        let thoughtAdded = false;
        let timeUpdated = false;

        const incomingThought = (nn.thought || "").trim();
        const existingThought = (existNote.thought || "").trim();
        const isLocallyModified = Array.isArray(modifiedNotes) && modifiedNotes.includes(existNote.id);
        if (!existingThought && incomingThought) {
          existNote.thought = nn.thought;
          if (nn.thoughtCreatedAt) existNote.thoughtCreatedAt = nn.thoughtCreatedAt;
          noteChanged = true;
          thoughtAdded = true;
        } else if (existingThought) {
          // 微信读书端修改/补充了想法，且本地未手动编辑过该条时，按官方时间同步更新想法正文
          const thoughtUpdatedInWeRead = incomingThought
            && incomingThought !== existingThought
            && !isLocallyModified
            && (officialTimestamps || _tsGreater(nn.thoughtCreatedAt, existNote.thoughtCreatedAt));
          if (thoughtUpdatedInWeRead) {
            existNote.thought = nn.thought;
            if (nn.thoughtCreatedAt) existNote.thoughtCreatedAt = nn.thoughtCreatedAt;
            noteChanged = true;
            thoughtAdded = true;
            timeUpdated = true;
          } else if (officialTimestamps) {
            if (nn.officialThoughtCreatedAt !== false && _isValidDateLike(nn.thoughtCreatedAt) && nn.thoughtCreatedAt !== existNote.thoughtCreatedAt) {
              existNote.thoughtCreatedAt = nn.thoughtCreatedAt;
              noteChanged = true;
              timeUpdated = true;
            }
          } else if (_isMorePreciseTimestamp(nn.thoughtCreatedAt, existNote.thoughtCreatedAt)) {
            existNote.thoughtCreatedAt = nn.thoughtCreatedAt;
            noteChanged = true;
          }
        }

        if (!(existNote.chapter || "").trim() && (nn.chapter || "").trim()) {
          existNote.chapter = nn.chapter;
          noteChanged = true;
        }

        if (officialTimestamps) {
          if (nn.officialCreatedAt !== false && _isValidDateLike(nn.createdAt) && nn.createdAt !== existNote.createdAt) {
            existNote.createdAt = nn.createdAt;
            noteChanged = true;
            timeUpdated = true;
          }
          const manualEditTs = (typeof noteEdits !== "undefined" && noteEdits[existNote.id]?.updatedAt) || "";
          if (timeUpdated && !manualEditTs) {
            const officialLatest = existNote.thoughtCreatedAt || existNote.createdAt || nn.updatedAt;
            if (officialLatest) existNote.updatedAt = officialLatest;
          }
        } else {
          if (_isMorePreciseTimestamp(nn.createdAt, existNote.createdAt)) {
            existNote.createdAt = nn.createdAt;
            noteChanged = true;
          }
          if (nn.updatedAt && _isMorePreciseTimestamp(nn.updatedAt, existNote.updatedAt)) {
            existNote.updatedAt = nn.updatedAt;
            noteChanged = true;
          }
        }

        if (noteChanged) enrichedNoteCount++;
        if (timeUpdated) {
          markBookFieldUpdated(existNote.book || targetBookTitle, "划线/想法时间");
        }
        if (thoughtAdded) {
          const bDiff = getOrCreateBookDiff(existNote.book || targetBookTitle, "updated");
          bDiff.updatedNoteCount += 1;
          noteDiffs.push({
            id: existNote.id,
            book: existNote.book || targetBookTitle,
            chapter: existNote.chapter || "",
            quote: existNote.quote,
            thought: existNote.thought || "",
            createdAt: existNote.createdAt || "",
            thoughtCreatedAt: existNote.thoughtCreatedAt || "",
            action: "thought_added"
          });
        }
        skippedDupNotes++;
        return;
      }

      const { officialCreatedAt: _oc, officialThoughtCreatedAt: _ot, ...cleanNote } = nn;
      const newNote = { ...cleanNote, book: targetBookTitle };
      notes.push(newNote);
      existingNoteById.set(newNote.id, newNote);
      existingNoteByFp.set(fp, newNote);
      addedNoteCount++;

      const bDiff = getOrCreateBookDiff(targetBookTitle, "updated");
      bDiff.newNoteCount += 1;
      noteDiffs.push({
        id: newNote.id,
        book: targetBookTitle,
        chapter: newNote.chapter || "",
        quote: newNote.quote,
        thought: newNote.thought || "",
        createdAt: newNote.createdAt || "",
        thoughtCreatedAt: newNote.thoughtCreatedAt || "",
        action: "added"
      });
    });

    const bookDiffs = Array.from(bookDiffMap.values());

    return {
      addedBookCount,
      enrichedBookCount,
      addedNoteCount,
      enrichedNoteCount,
      skippedDupNotes,
      bookDiffs,
      noteDiffs
    };
  }

  function _aggregateBookDiffs(targetMap, incomingDiffs) {
    (incomingDiffs || []).forEach((bd) => {
      if (!bd || !bd.title) return;
      const cur = targetMap.get(bd.title);
      if (!cur) {
        targetMap.set(bd.title, {
          title: bd.title,
          action: bd.action || "updated",
          updatedFields: [...(bd.updatedFields || [])],
          fieldChanges: Array.isArray(bd.fieldChanges) ? bd.fieldChanges.map((x) => ({ ...x })) : [],
          newNoteCount: Number(bd.newNoteCount || 0),
          updatedNoteCount: Number(bd.updatedNoteCount || 0)
        });
      } else {
        if (bd.action === "added") cur.action = "added";
        (bd.updatedFields || []).forEach((f) => {
          if (!cur.updatedFields.includes(f)) cur.updatedFields.push(f);
        });
        cur.fieldChanges = Array.isArray(cur.fieldChanges) ? cur.fieldChanges : [];
        (bd.fieldChanges || []).forEach((fc) => {
          if (!fc || !fc.label) return;
          const idx = cur.fieldChanges.findIndex((x) => x.label === fc.label);
          if (idx >= 0) {
            const prev = cur.fieldChanges[idx];
            const from = prev.from || fc.from || "";
            const to = fc.to || prev.to || "";
            cur.fieldChanges[idx] = {
              label: fc.label,
              from,
              to,
              text: (from && to && from !== to) ? `${fc.label} ${from} → ${to}` : (fc.text || prev.text)
            };
          } else {
            cur.fieldChanges.push({ ...fc });
          }
        });
        cur.newNoteCount += Number(bd.newNoteCount || 0);
        cur.updatedNoteCount += Number(bd.updatedNoteCount || 0);
      }
    });
  }

  // ==================== 4.5 本次同步/导入更新清单弹窗（含快速打标/挂入/提炼/编辑） ====================

  function _refreshImportDiffTriggerBtn() {
    const btn = document.getElementById("viewLastImportDiffBtn");
    if (!btn) return;
    const hasDiff = !!(
      _lastImportDiffReport &&
      ((_lastImportDiffReport.bookDiffs && _lastImportDiffReport.bookDiffs.length > 0) ||
        (_lastImportDiffReport.noteDiffs && _lastImportDiffReport.noteDiffs.length > 0))
    );
    btn.classList.toggle("hidden", !hasDiff);
    if (hasDiff) {
      const nCount = _lastImportDiffReport.noteDiffs.length;
      const bCount = _lastImportDiffReport.bookDiffs.length;
      btn.textContent = nCount > 0 ? `📋 查看本次新增 (${nCount}条)` : `📋 查看本次更新 (${bCount}本)`;
    }
  }

  function recordAndShowImportDiffReport(report, autoOpen = true) {
    if (!report) return;
    const bookDiffs = Array.isArray(report.bookDiffs) ? report.bookDiffs : [];
    const noteDiffs = Array.isArray(report.noteDiffs) ? report.noteDiffs : [];
    const hasChanges = bookDiffs.length > 0 || noteDiffs.length > 0;
    if (!hasChanges) return;

    _lastImportDiffReport = {
      source: String(report.source || "导入 / 同步"),
      timestamp: report.timestamp || _formatDateTimeReadable(Date.now()),
      scannedBooksCount: Number(report.scannedBooksCount || 0),
      bookDiffs,
      noteDiffs
    };
    _importDiffBookFilter = "all";
    _importDiffTypeFilter = "all";
    _refreshImportDiffTriggerBtn();

    if (autoOpen) {
      if (typeof closeSettingsModal === "function") closeSettingsModal();
      openImportDiffModal();
    }
  }

  function openImportDiffModal() {
    const modal = document.getElementById("importDiffModal");
    if (!modal) return;
    if (!_lastImportDiffReport) {
      showToast("暂无本次同步或导入的新增记录");
      return;
    }
    renderImportDiffModal();
    modal.classList.remove("hidden");
    if (typeof pushNavState === "function") {
      pushNavState({ tab: typeof currentTabName !== "undefined" ? currentTabName : "review", view: "modal-import-diff" });
    }
  }

  function closeImportDiffModal() {
    const modal = document.getElementById("importDiffModal");
    if (modal) modal.classList.add("hidden");
  }

  function setImportDiffBookFilter(encodedBook) {
    const val = encodedBook === "all" ? "all" : decodeURIComponent(encodedBook);
    _importDiffBookFilter = (_importDiffBookFilter === val && val !== "all") ? "all" : val;
    renderImportDiffModal();
  }

  function setImportDiffTypeFilter(mode) {
    _importDiffTypeFilter = mode || "all";
    renderImportDiffModal();
  }

  function openBookFromImportDiff(encodedBook) {
    const title = decodeURIComponent(encodedBook || "");
    closeImportDiffModal();
    if (title && typeof openBookFromAnywhere === "function") {
      openBookFromAnywhere(_escAttr(title));
    }
  }

  function toggleImportDiffNoteTag(encodedNoteId, encodedTag) {
    const noteId = decodeURIComponent(encodedNoteId || "");
    const tag = decodeURIComponent(encodedTag || "");
    if (!noteId || !tag) return;

    noteEdits[noteId] = noteEdits[noteId] || { tags: [], extra: "" };
    const curTags = Array.isArray(noteEdits[noteId].tags) ? [...noteEdits[noteId].tags] : [];
    const idx = curTags.indexOf(tag);
    if (idx >= 0) {
      curTags.splice(idx, 1);
    } else {
      curTags.push(tag);
    }
    noteEdits[noteId].tags = curTags;

    const ts = typeof nowStamp === "function" ? nowStamp() : _formatDateTimeReadable(Date.now());
    noteEdits[noteId].updatedAt = ts;
    if (Array.isArray(notes)) {
      const liveNote = notes.find((n) => n && n.id === noteId);
      if (liveNote) liveNote.updatedAt = ts;
    }

    if (typeof saveNoteEditsOnly === "function") saveNoteEditsOnly();
    else if (typeof saveAll === "function") saveAll();

    if (idx < 0 && typeof recordHabitAction === "function") {
      recordHabitAction("note", noteId);
    }

    renderImportDiffModal();
    if (typeof renderBooks === "function") renderBooks();
    if (typeof renderVault === "function") renderVault();
    if (typeof renderCarousel === "function") renderCarousel();
    if (typeof renderWeeklyPipeline === "function") renderWeeklyPipeline();
    if (typeof updateVaultOverviewCount === "function") updateVaultOverviewCount();
  }

  function _getLiveNoteForDiff(diffItem) {
    if (!diffItem) return null;
    if (Array.isArray(notes)) {
      const found = notes.find((n) => n && n.id === diffItem.id);
      if (found) return found;
    }
    return diffItem;
  }

  function renderImportDiffModal() {
    if (!_lastImportDiffReport) return;
    const titleEl = document.getElementById("importDiffModalTitle");
    const summaryEl = document.getElementById("importDiffSummary");
    const booksWrap = document.getElementById("importDiffBooksWrap");
    const filterBar = document.getElementById("importDiffFilterBar");
    const notesWrap = document.getElementById("importDiffNotesWrap");
    if (!booksWrap || !filterBar || !notesWrap) return;

    const { source, timestamp, bookDiffs, noteDiffs } = _lastImportDiffReport;
    const addedBooks = bookDiffs.filter((b) => b.action === "added").length;
    const updatedBooks = bookDiffs.filter((b) => b.action !== "added").length;
    const newNotesCount = noteDiffs.filter((n) => n.action === "added").length;
    const thoughtAddedCount = noteDiffs.filter((n) => n.action === "thought_added").length;

    let taggedDoneCount = 0;
    noteDiffs.forEach((nd) => {
      const tags = (noteEdits && noteEdits[nd.id] && Array.isArray(noteEdits[nd.id].tags)) ? noteEdits[nd.id].tags : [];
      if (tags.length > 0) taggedDoneCount++;
    });

    if (titleEl) titleEl.textContent = `📥 本次${source}更新清单`;
    if (summaryEl) {
      const parts = [];
      if (addedBooks > 0) parts.push(`新增 <b>${addedBooks}</b> 本书`);
      if (updatedBooks > 0) parts.push(`更新/补全 <b>${updatedBooks}</b> 本书`);
      if (newNotesCount > 0) parts.push(`新增 <b>${newNotesCount}</b> 条划线/想法`);
      if (thoughtAddedCount > 0) parts.push(`补充 <b>${thoughtAddedCount}</b> 条想法`);
      const scannedCount = Number(_lastImportDiffReport.scannedBooksCount || 0);
      const changedBookTotal = addedBooks + updatedBooks;
      if (scannedCount > changedBookTotal && changedBookTotal > 0) {
        parts.push(`本次共核对 ${scannedCount} 本，其余 ${scannedCount - changedBookTotal} 本与本地一致未变动`);
      }
      const progressTxt = noteDiffs.length > 0
        ? ` · 已打标整理 <b>${taggedDoneCount}/${noteDiffs.length}</b>`
        : "";
      summaryEl.innerHTML = `${_escHtml(timestamp)} · ${parts.join(" · ")}${progressTxt}`;
    }

    // 1. 书籍更新概览卡片
    if (!bookDiffs.length) {
      booksWrap.replaceChildren();
    } else {
      booksWrap.innerHTML = `
        <div style="font-size: 12px; font-weight: 700; color: #334155; margin-bottom: 6px;">📚 涉及书籍（点击书卡可筛选下方新增笔记）</div>
        <div style="display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 8px;">
          ${bookDiffs.map((bd) => {
            const isSelected = _importDiffBookFilter === bd.title;
            const encTitle = _escAttr(bd.title);
            const badgeHtml = bd.action === "added"
              ? `<span class="diff-badge-new">新书</span>`
              : `<span class="diff-badge-upd">有更新</span>`;
            const statBits = [];
            if (bd.newNoteCount > 0) statBits.push(`+${bd.newNoteCount} 条笔记`);
            if (bd.updatedNoteCount > 0) statBits.push(`+${bd.updatedNoteCount} 条想法`);
            const detailList = Array.isArray(bd.fieldChanges) && bd.fieldChanges.length
              ? bd.fieldChanges.map((fc) => fc.text || fc.label).filter(Boolean)
              : ((bd.updatedFields && bd.updatedFields.length)
                ? [`补全：${bd.updatedFields.slice(0, 6).join("、")}${bd.updatedFields.length > 6 ? "等" : ""}`]
                : []);
            const detailChipsHtml = detailList.length
              ? `<div style="display: flex; flex-wrap: wrap; gap: 4px; margin-top: 5px;">${detailList.slice(0, 6).map((txt) => `<span style="font-size: 11px; padding: 2px 6px; border-radius: 6px; background: #ffffff; border: 1px solid #cbd5e1; color: #334155;">${_escHtml(txt)}</span>`).join("")}${detailList.length > 6 ? `<span style="font-size: 11px; color: #64748b;">等 ${detailList.length} 项</span>` : ""}</div>`
              : (!statBits.length ? `<div style="font-size: 11.5px; color: #64748b; margin-top: 3px;">${bd.action === "added" ? "已加入书架" : "已同步最新记录"}</div>` : "");
            return `
              <div onclick="setImportDiffBookFilter('${encTitle}')" style="cursor: pointer; padding: 9px 11px; border-radius: 10px; border: 1.5px solid ${isSelected ? "#4f46e5" : "#e2e8f0"}; background: ${isSelected ? "#eef2ff" : "#f8fafc"}; transition: all .15s;">
                <div style="display: flex; align-items: center; justify-content: space-between; gap: 6px; margin-bottom: 4px;">
                  <div style="font-size: 13px; font-weight: 700; color: #0f172a; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${_escHtml(bd.title)}">《${_escHtml(bd.title)}》</div>
                  ${badgeHtml}
                </div>
                ${statBits.length ? `<div style="font-size: 11.5px; font-weight: 600; color: #312e81; line-height: 1.45;">${_escHtml(statBits.join(" · "))}</div>` : ""}
                ${detailChipsHtml}
                <div style="margin-top: 6px; display: flex; justify-content: flex-end;">
                  <button type="button" class="ghost" style="padding: 2px 8px; font-size: 11px;" onclick="event.stopPropagation(); openBookFromImportDiff('${encTitle}')">打开书页 →</button>
                </div>
              </div>
            `;
          }).join("")}
        </div>
      `;
    }

    // 2. 筛选栏
    const booksWithNotes = [...new Set(noteDiffs.map((n) => n.book).filter(Boolean))];
    if (!noteDiffs.length) {
      filterBar.replaceChildren();
      notesWrap.innerHTML = `<div class="muted" style="font-size: 12.5px; padding: 14px; text-align: center; background: #f8fafc; border-radius: 10px; border: 1px dashed #cbd5e1;">本次未新增划线或想法；每本书的具体变动（如进度、时长、最近阅读日期等）均已展示在上方书卡中。</div>`;
      return;
    }

    const typeButtons = [
      { id: "all", label: `全部新增 (${noteDiffs.length})` },
      { id: "thought", label: `仅带想法 (${noteDiffs.filter((n) => !!((_getLiveNoteForDiff(n)?.thought || "").trim())).length})` },
      { id: "untagged", label: `未打标 (${noteDiffs.filter((n) => !(noteEdits && noteEdits[n.id] && noteEdits[n.id].tags && noteEdits[n.id].tags.length)).length})` }
    ];

    filterBar.innerHTML = `
      ${typeButtons.map((tb) => `
        <button type="button" class="${_importDiffTypeFilter === tb.id ? "" : "secondary"}" style="padding: 4px 10px; font-size: 12px;" onclick="setImportDiffTypeFilter('${tb.id}')">${tb.label}</button>
      `).join("")}
      ${booksWithNotes.length > 1 ? `
        <span style="width: 1px; background: #e2e8f0; margin: 0 2px;"></span>
        <button type="button" class="${_importDiffBookFilter === "all" ? "" : "ghost"}" style="padding: 4px 9px; font-size: 12px;" onclick="setImportDiffBookFilter('all')">全部书籍</button>
        ${booksWithNotes.map((bt) => `
          <button type="button" class="${_importDiffBookFilter === bt ? "" : "ghost"}" style="padding: 4px 9px; font-size: 12px; max-width: 150px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" onclick="setImportDiffBookFilter('${_escAttr(bt)}')" title="${_escHtml(bt)}">《${_escHtml(bt)}》</button>
        `).join("")}
      ` : ""}
    `;

    // 3. 新增划线/想法卡片列表（带快速整理操作）
    const filteredNotes = noteDiffs.filter((nd) => {
      if (_importDiffBookFilter !== "all" && nd.book !== _importDiffBookFilter) return false;
      const live = _getLiveNoteForDiff(nd);
      if (_importDiffTypeFilter === "thought" && !((live?.thought || "").trim())) return false;
      if (_importDiffTypeFilter === "untagged") {
        const t = (noteEdits && noteEdits[nd.id] && Array.isArray(noteEdits[nd.id].tags)) ? noteEdits[nd.id].tags : [];
        if (t.length > 0) return false;
      }
      return true;
    });

    if (!filteredNotes.length) {
      notesWrap.innerHTML = `<div class="muted" style="font-size: 13px; padding: 14px; text-align: center; background: #f8fafc; border-radius: 10px;">当前筛选条件下没有待显示的笔记 🎉</div>`;
      return;
    }

    const rawPurposeTags = (typeof getVisiblePurposeTags === "function")
      ? getVisiblePurposeTags()
      : (typeof NOTE_PURPOSE_TAGS !== "undefined" && Array.isArray(NOTE_PURPOSE_TAGS))
      ? NOTE_PURPOSE_TAGS
      : [
          { name: "洞察/观点", icon: "💡", desc: "" },
          { name: "方法/实践", icon: "🚀", desc: "" },
          { name: "知识/事实", icon: "📚", desc: "" },
          { name: "金句/文采", icon: "✨", desc: "" },
          { name: "阅读随记", icon: "🔇", mute: true, desc: "" }
        ];
    const purposeTags = rawPurposeTags
      .map((item) =>
        typeof item === "string"
          ? { name: item, icon: "", desc: "", mute: false }
          : { name: String(item?.name || ""), icon: String(item?.icon || ""), desc: String(item?.desc || ""), mute: !!item?.mute }
      )
      .filter((t) => t.name);

    notesWrap.innerHTML = filteredNotes.map((nd) => {
      const live = _getLiveNoteForDiff(nd) || nd;
      const curTags = (noteEdits && noteEdits[live.id] && Array.isArray(noteEdits[live.id].tags)) ? noteEdits[live.id].tags : [];
      const encId = _escAttr(live.id);
      const actionBadge = nd.action === "thought_added"
        ? `<span class="diff-badge-upd">补充想法</span>`
        : `<span class="diff-badge-new">新增</span>`;
      const hlTime = live.createdAt ? `<span>🕒 划线 ${_escHtml(live.createdAt)}</span>` : "";
      const thTime = (live.thought && live.thoughtCreatedAt)
        ? `<span class="thought-time-badge">💭 想法 ${_escHtml(live.thoughtCreatedAt)}</span>`
        : "";
      const linkedHtml = (typeof renderNoteLinkedBadgeHtml === "function") ? renderNoteLinkedBadgeHtml(live.id) : "";

      return `
        <div style="border: 1px solid ${curTags.length ? "#c7d2fe" : "#e2e8f0"}; background: ${curTags.length ? "#fafaff" : "#ffffff"}; border-radius: 12px; padding: 11px 13px;">
          <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; margin-bottom: 4px;">
            <div style="font-size: 12.5px; font-weight: 700; color: #1e293b;">
              ${typeof formatNoteSource === "function"
                ? _escHtml(formatNoteSource(live))
                : `《${_escHtml(live.book)}》${live.chapter ? ` · ${_escHtml(live.chapter)}` : ""}`}
            </div>
            <div style="display: flex; align-items: center; gap: 6px;">
              ${curTags.length ? `<span style="font-size: 11px; color: #15803d; font-weight: 600;">✓ 已打标</span>` : ""}
              ${actionBadge}
            </div>
          </div>
          ${(hlTime || thTime) ? `<div class="note-time-row" style="margin-bottom: 6px;">${hlTime}${thTime}</div>` : ""}
          <div class="quote-box" style="margin: 6px 0; font-size: 13.5px;">${_escHtml(live.quote)}</div>
          ${live.thought ? `<div class="thought-box" style="margin: 6px 0; font-size: 13px;">💭 当时想法：${_escHtml(live.thought)}</div>` : ""}
          ${linkedHtml ? `<div style="margin: 4px 0 6px;">${linkedHtml}</div>` : ""}
          <div style="display: flex; flex-wrap: wrap; gap: 5px; margin-top: 8px; padding-top: 8px; border-top: 1px dashed #e2e8f0; align-items: center;">
            ${purposeTags.map((tagObj) => {
              const active = curTags.includes(tagObj.name);
              const label = tagObj.icon ? `${tagObj.icon} ${tagObj.name}` : tagObj.name;
              const activeBg = tagObj.mute ? "#64748b" : "#4f46e5";
              const activeBorder = tagObj.mute ? "#64748b" : "#4f46e5";
              return `<button type="button" title="${_escHtml(tagObj.desc)}" onclick="toggleImportDiffNoteTag('${encId}', '${_escAttr(tagObj.name)}')" style="padding: 3px 8px; font-size: 11.5px; border-radius: 999px; border: 1px solid ${active ? activeBorder : "#cbd5e1"}; background: ${active ? activeBg : "#fff"}; color: ${active ? "#fff" : "#334155"}; cursor: pointer;">${_escHtml(label)}</button>`;
            }).join("")}
            <span style="flex: 1;"></span>
            <button type="button" class="secondary" style="padding: 3px 8px; font-size: 11.5px;" onclick="if(typeof openAttachZettelModal==='function') openAttachZettelModal('${encId}')">📎 挂入</button>
            <button type="button" class="secondary" style="padding: 3px 8px; font-size: 11.5px;" onclick="if(typeof openZettelFromNote==='function') openZettelFromNote('${encId}')">🧬 提炼</button>
            <button type="button" class="ghost" style="padding: 3px 8px; font-size: 11.5px;" onclick="if(typeof openNoteEditModal==='function') openNoteEditModal('${encId}')">✏️ 编辑</button>
          </div>
        </div>
      `;
    }).join("");
  }

  async function _callWeReadSyncApi({ token, apiKey }, payload, signal) {
    if (!/^https?:$/i.test(window.location.protocol)) {
      throw new Error("当前处于离线预览环境，无法直连同步接口。请部署到 Cloudflare Pages 后使用自动同步，或切换到「复制粘贴导入」体验导入流程。");
    }
    const headers = {
      "Content-Type": "application/json"
    };
    if (apiKey) headers["X-WeRead-Api-Key"] = apiKey;
    if (token) headers["X-Sync-Token"] = token;

    const reqCtrl = typeof AbortController === "function" ? new AbortController() : null;
    const onParentAbort = () => { if (reqCtrl) reqCtrl.abort(); };
    if (signal) {
      if (signal.aborted) onParentAbort();
      else signal.addEventListener("abort", onParentAbort, { once: true });
    }
    const timeoutId = reqCtrl ? setTimeout(() => reqCtrl.abort(), 30000) : null;
    let res;
    try {
      res = await fetch("/api/weread-sync", {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        signal: reqCtrl ? reqCtrl.signal : signal
      });
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
      if (signal) signal.removeEventListener("abort", onParentAbort);
    }
    const rawText = await res.text();
    let data = null;
    try {
      data = JSON.parse(rawText);
    } catch (_) {
      throw new Error(`同步接口返回非 JSON 响应 (HTTP ${res.status})，请确认已部署到 Cloudflare Pages`);
    }
    if (!res.ok || !data || !data.ok) {
      throw new Error((data && data.error) || `同步接口错误 (HTTP ${res.status})`);
    }
    return data;
  }

  function cancelWeReadSync() {
    if (!_wereadSyncRunning) return;
    _wereadSyncCancelled = true;
    if (_wereadSyncAbortController) {
      try { _wereadSyncAbortController.abort(); } catch (_) {}
    }
    _setSyncProgressUI({ running: true, visible: true, text: "正在停止同步，保留已完成的数据..." });
  }

  async function _syncOfficialWeReadStats(creds, signal, autoDiscoverYears = true) {
    try {
      const nowYear = new Date().getFullYear();
      const existing = getWeReadReadingStats();
      const yearsToFetch = new Set([nowYear]);
      if (!existing || !existing.years || !existing.years[String(nowYear - 1)]) {
        yearsToFetch.add(nowYear - 1);
      }
      const res = await _callWeReadSyncApi(
        creds,
        {
          action: "readdata",
          includeOverall: true,
          includeCurrentMonth: true,
          autoDiscoverYears,
          years: Array.from(yearsToFetch)
        },
        signal
      );
      mergeWeReadReadingStats({
        fetchedAt: res.fetchedAt || Date.now(),
        overall: res.overall || null,
        years: res.years || {}
      });
      return true;
    } catch (err) {
      if (err && err.name === "AbortError") throw err;
      return false;
    }
  }

  async function _syncShelfProgressBooks(creds, signal, opts = {}) {
    const {
      alreadySyncedIds = new Set(),
      cutoffSec = 0,
      maxBooks = 40,
      progressStart = 72,
      progressSpan = 20,
      showBanner = undefined,
      aggregatedBookDiffMap = new Map(),
      allowOutOfWindowBackfill = true,
      retryBookIds = new Set()
    } = opts;

    let shelfRes = null;
    try {
      shelfRes = await _callWeReadSyncApi(creds, { action: "shelf" }, signal);
    } catch (err) {
      if (err && err.name === "AbortError") throw err;
      return { processed: 0, addedBooks: 0, enrichedBooks: 0, skippedShort: 0, scanned: 0, failedBookIds: [], latestActivitySec: 0 };
    }

    const rawList = Array.isArray(shelfRes?.books) ? shelfRes.books : [];
    let latestActivitySec = 0;
    rawList.forEach((sb) => {
      const t = Number(sb?.readUpdateTime || 0);
      if (t > latestActivitySec) latestActivitySec = t;
    });

    const candidates = rawList
      .filter((sb) => {
        if (!sb || !sb.bookId) return false;
        const bid = String(sb.bookId);
        if (alreadySyncedIds.has(bid)) return false;
        if (deletedBooks.includes(sb.title)) return false;
        if (Array.isArray(droppedBooks) && droppedBooks.includes(sb.title)) return false;
        if (retryBookIds && retryBookIds.has(bid)) return true;
        const recentRead = cutoffSec <= 0 || Number(sb.readUpdateTime || 0) > cutoffSec;
        if (recentRead) return true;
        if (!allowOutOfWindowBackfill) return false;
        const exist = _findExistingBookInLibrary(sb);
        if (exist) {
          const isMod = modifiedBooks.includes(exist.title) || (exist.origTitle && modifiedBooks.includes(exist.origTitle));
          if (isMod) return false;
          if (Array.isArray(droppedBooks) && droppedBooks.includes(exist.title)) return false;
          const edit = bookEdits[exist.title] || {};
          const needBackfill = !exist.bookId
            || !exist.duration
            || (sb.finishReading && exist.status !== "读完")
            || (!edit.progress && exist.status !== "读完");
          if (needBackfill) return true;
        }
        return false;
      })
      .sort((a, b) => Number(b.readUpdateTime || 0) - Number(a.readUpdateTime || 0))
      .slice(0, maxBooks);

    let processed = 0;
    let addedBooks = 0;
    let enrichedBooks = 0;
    let skippedShort = 0;
    const failedBookIds = [];

    for (let i = 0; i < candidates.length; i++) {
      if (_wereadSyncCancelled) break;
      const sb = candidates[i];
      const pct = progressStart + Math.round((i / Math.max(1, candidates.length)) * progressSpan);
      _setSyncProgressUI({
        running: true,
        visible: true,
        showBanner,
        text: `正在同步书架进度与时长 (${i + 1}/${candidates.length})：《${sb.title || sb.bookId}》`,
        percent: pct
      });
      try {
        const detail = await _callWeReadSyncApi(
          creds,
          { action: "book_sync", bookId: sb.bookId, meta: sb, lite: true },
          signal
        );
        const bookObj = detail?.book;
        if (!bookObj || !bookObj.title) continue;
        const alreadyInLib = !!_findExistingBookInLibrary(bookObj);
        if (!alreadyInLib && (bookObj.durationMins || 0) <= 10 && bookObj.status !== "读完") {
          skippedShort++;
        } else {
          const merged = mergeIncrementalBooksAndNotes([bookObj], [], {}, { officialTimestamps: true });
          addedBooks += merged.addedBookCount;
          enrichedBooks += merged.enrichedBookCount;
          _aggregateBookDiffs(aggregatedBookDiffMap, merged.bookDiffs);
          processed++;
        }
      } catch (err) {
        if (_wereadSyncCancelled || (err && err.name === "AbortError")) break;
        if (sb.bookId) failedBookIds.push(String(sb.bookId));
      }
      if (i < candidates.length - 1 && !_wereadSyncCancelled && candidates.length >= 6) {
        await _sleepWithSignal(180, signal);
      }
    }

    return { processed, addedBooks, enrichedBooks, skippedShort, scanned: candidates.length, failedBookIds, latestActivitySec };
  }

  function _refreshAllViewsAfterSync() {
    ensureTimestampsAll();
    applyPrefilledCatalog();
    saveAll();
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
  }

  async function runWeReadIncrementalSync() {
    if (_wereadSyncRunning) return;

    const apiKeyInput = document.getElementById("wereadApiKeyInput");
    if (apiKeyInput) setWeReadApiKey(apiKeyInput.value);
    const tokenInput = document.getElementById("cloudSyncTokenInput");
    if (tokenInput) setWeReadSyncToken(tokenInput.value);

    const apiKey = getWeReadApiKey();
    const token = getWeReadSyncToken();
    if (!apiKey && !token) {
      showToast("请填写微信读书 API Key (wrk-...)，或填写服务端同步口令");
      if (apiKeyInput) apiKeyInput.focus();
      else if (tokenInput) tokenInput.focus();
      return;
    }

    const creds = { token, apiKey };

    const rangeVal = document.getElementById("wereadSyncRange")?.value || "30";
    const keywordInput = document.getElementById("wereadSyncKeyword");
    const isAllMode = rangeVal === "all";
    const isKeywordSearch = rangeVal === "keyword";
    const keyword = isKeywordSearch ? String(keywordInput?.value || "").trim() : "";
    const days = (isKeywordSearch || isAllMode) ? 0 : Number(rangeVal || 30);

    if (isKeywordSearch && !keyword) {
      showToast("请输入要搜索同步的书名或作者关键词");
      if (keywordInput) keywordInput.focus();
      return;
    }

    _wereadSyncRunning = true;
    _wereadSyncCancelled = false;
    _wereadSyncAbortController = new AbortController();

    const checkpointSet = isAllMode ? new Set(getWeReadFullSyncCheckpoint().doneIds) : null;

    _setSyncProgressUI({
      running: true,
      visible: true,
      text: isAllMode
        ? (checkpointSet.size > 0
          ? `正在拉取全部有笔记的书单（将自动跳过上次已完成 ${checkpointSet.size} 本）...`
          : "正在拉取全部有笔记的微信读书书单（支持断点续传）...")
        : (isKeywordSearch
          ? `正在按关键词「${keyword}」查找微信读书书单...`
          : `正在拉取最近 ${days} 天有更新的微信读书书单...`),
      percent: 8
    });

    let processedBooks = 0;
    let skippedCheckpointBooks = 0;
    let skippedShortBooks = 0;
    let totalAddedBooks = 0;
    let totalEnrichedBooks = 0;
    let totalAddedNotes = 0;
    let totalEnrichedNotes = 0;
    let totalSkippedDupNotes = 0;
    let officialStatsUpdated = false;
    const failedBooks = [];
    const syncedNotebookIds = new Set();
    const aggregatedBookDiffMap = new Map();
    const aggregatedNoteDiffs = [];

    try {
      const nbRes = await _callWeReadSyncApi(
        creds,
        { action: "notebooks", days, keyword },
        _wereadSyncAbortController.signal
      );
      const bookList = Array.isArray(nbRes.books) ? nbRes.books : [];

      if (isKeywordSearch && !bookList.length) {
        const emptyMsg = `未找到匹配「${keyword}」的有笔记书籍`;
        _setSyncProgressUI({ running: false, visible: true, text: emptyMsg, percent: 100 });
        showToast(emptyMsg);
        return;
      }

      for (let i = 0; i < bookList.length; i++) {
        if (_wereadSyncCancelled) break;
        const nb = bookList[i];
        const bid = String(nb.bookId || "");
        if (bid) syncedNotebookIds.add(bid);

        if (isAllMode && bid && checkpointSet.has(bid)) {
          skippedCheckpointBooks++;
          const skipPct = 10 + Math.round(((i + 1) / bookList.length) * 60);
          _setSyncProgressUI({
            running: true,
            visible: true,
            text: `断点续传：跳过已完成 (${i + 1}/${bookList.length})：《${nb.title || bid}》`,
            percent: skipPct
          });
          continue;
        }

        const pct = 10 + Math.round((i / Math.max(1, bookList.length)) * 60);
        _setSyncProgressUI({
          running: true,
          visible: true,
          text: isAllMode
            ? `全量初始化 (${i + 1}/${bookList.length})：《${nb.title || bid}》`
            : `正在增量同步 (${i + 1}/${bookList.length})：《${nb.title || bid}》`,
          percent: pct
        });

        try {
          const detail = await _callWeReadSyncApi(
            creds,
            { action: "book_sync", bookId: nb.bookId, meta: nb },
            _wereadSyncAbortController.signal
          );
          const bookObj = detail.book;
          const syncedNotes = Array.isArray(detail.notes) ? detail.notes : [];
          if (!bookObj || !bookObj.title) continue;

          // 按时间范围/全量同步时，与 Markdown 导入保持一致：跳过阅读 ≤ 10 分钟且未读完的新书（已在库内或按关键词指定的书除外）
          const alreadyInLib = !!_findExistingBookInLibrary(bookObj);
          if (!isKeywordSearch && !alreadyInLib && (bookObj.durationMins || 0) <= 10 && bookObj.status !== "读完") {
            skippedShortBooks++;
            if (isAllMode && bid) {
              checkpointSet.add(bid);
              saveWeReadFullSyncCheckpoint(checkpointSet);
            }
          } else {
            const reviewMap = detail.bookReviewText ? { [bookObj.title]: detail.bookReviewText } : {};
            const merged = mergeIncrementalBooksAndNotes([bookObj], syncedNotes, reviewMap, { officialTimestamps: true });
            totalAddedBooks += merged.addedBookCount;
            totalEnrichedBooks += merged.enrichedBookCount;
            totalAddedNotes += merged.addedNoteCount;
            totalEnrichedNotes += merged.enrichedNoteCount;
            totalSkippedDupNotes += merged.skippedDupNotes;
            _aggregateBookDiffs(aggregatedBookDiffMap, merged.bookDiffs);
            if (Array.isArray(merged.noteDiffs) && merged.noteDiffs.length) {
              aggregatedNoteDiffs.push(...merged.noteDiffs);
            }
            processedBooks++;

            // 全量初始化模式：每完成 1 本立刻落盘保存数据并记录断点，防止切后台/断网丢进度
            if (isAllMode) {
              ensureTimestampsAll();
              applyPrefilledCatalog();
              saveAll();
              if (bid) {
                checkpointSet.add(bid);
                saveWeReadFullSyncCheckpoint(checkpointSet);
              }
            }
          }
        } catch (bookErr) {
          if (_wereadSyncCancelled || (bookErr && bookErr.name === "AbortError")) break;
          failedBooks.push(nb.title || nb.bookId);
        }

        // 每拉完 1 本书之间温柔限速 ~300ms，避免连续大量请求触发网关限流
        if (i < bookList.length - 1 && !_wereadSyncCancelled && (isAllMode || bookList.length >= 10)) {
          await _sleepWithSignal(FULL_SYNC_RATE_LIMIT_MS, _wereadSyncAbortController.signal);
        }
      }

      // 非单本关键词模式：同步书架上无新笔记但有最新阅读进度/时长的书籍 + 官方累计阅读时长
      if (!isKeywordSearch && !_wereadSyncCancelled) {
        const shelfCutoffSec = isAllMode ? 0 : Math.floor(Date.now() / 1000) - days * 86400;
        const shelfStats = await _syncShelfProgressBooks(creds, _wereadSyncAbortController.signal, {
          alreadySyncedIds: syncedNotebookIds,
          cutoffSec: shelfCutoffSec,
          maxBooks: isAllMode ? 120 : 40,
          progressStart: 72,
          progressSpan: 18,
          aggregatedBookDiffMap
        });
        processedBooks += shelfStats.processed;
        totalAddedBooks += shelfStats.addedBooks;
        totalEnrichedBooks += shelfStats.enrichedBooks;
        skippedShortBooks += shelfStats.skippedShort;

        if (!_wereadSyncCancelled) {
          _setSyncProgressUI({ running: true, visible: true, text: "正在同步微信读书官方累计阅读时长...", percent: 94 });
          officialStatsUpdated = await _syncOfficialWeReadStats(creds, _wereadSyncAbortController.signal, true);
        }
      }

      if (processedBooks > 0 || officialStatsUpdated) {
        _refreshAllViewsAfterSync();
      }

      // 记录上次同步时间并标记今日已检查
      if (!_wereadSyncCancelled) {
        setLastWeReadSyncAt(Date.now());
        try { window.localStorage.setItem(WR_DAILY_CHECK_DATE_KEY, _todayLocalDateStr()); } catch (_) {}
      }

      // 全量模式全部拉取完成且无中断/失败时，自动清除上次进度
      if (isAllMode && !_wereadSyncCancelled && failedBooks.length === 0) {
        clearWeReadFullSyncCheckpoint(true);
      } else if (isAllMode) {
        refreshFullSyncCheckpointUI();
      }

      const summaryParts = [];
      if (skippedCheckpointBooks > 0) summaryParts.push(`跳过上次已完成 ${skippedCheckpointBooks} 本`);
      summaryParts.push(`新增 ${totalAddedBooks} 本书`);
      if (totalEnrichedBooks > 0) summaryParts.push(`更新 ${totalEnrichedBooks} 本书进度/资料`);
      summaryParts.push(`新增 ${totalAddedNotes} 条笔记`);
      if (totalEnrichedNotes > 0) summaryParts.push(`补全 ${totalEnrichedNotes} 条想法/时间`);
      if (totalSkippedDupNotes > 0) summaryParts.push(`跳过 ${totalSkippedDupNotes} 条重复`);
      if (officialStatsUpdated) summaryParts.push("已同步官方累计阅读时长");
      if (skippedShortBooks > 0) summaryParts.push(`略过 ${skippedShortBooks} 本短时未读完`);
      if (failedBooks.length > 0) summaryParts.push(`${failedBooks.length} 本拉取失败（已保存进度，下次自动接着同步）`);

      const prefix = _wereadSyncCancelled
        ? (isAllMode ? "全量同步已暂停（进度已保存）" : "同步已手动停止")
        : (isAllMode ? "全量初始化完成" : "增量同步完成");
      const finalMsg = `${prefix}：${summaryParts.join("，")}`;
      _setSyncProgressUI({ running: false, visible: true, text: finalMsg, percent: 100 });
      showToast(finalMsg);

      const finalBookDiffs = Array.from(aggregatedBookDiffMap.values());
      if (finalBookDiffs.length > 0 || aggregatedNoteDiffs.length > 0) {
        recordAndShowImportDiffReport({
          source: isAllMode ? "微信读书全量同步" : (isKeywordSearch ? `微信读书同步「${keyword}」` : "微信读书增量同步"),
          bookDiffs: finalBookDiffs,
          noteDiffs: aggregatedNoteDiffs
        }, true);
      }
    } catch (err) {
      if (processedBooks > 0 || officialStatsUpdated) {
        _refreshAllViewsAfterSync();
      }
      if (_wereadSyncCancelled || (err && err.name === "AbortError")) {
        _setSyncProgressUI({ running: false, visible: true, text: "已停止增量同步（已完成部分已保存）", percent: 100 });
        showToast("已停止增量同步（已完成部分已保存）");
      } else {
        const errMsg = `同步失败：${err && err.message ? err.message : "请检查网络或口令"}`;
        _setSyncProgressUI({ running: false, visible: true, text: errMsg, percent: 0 });
        showToast(errMsg);
      }
    } finally {
      _wereadSyncRunning = false;
      _wereadSyncAbortController = null;
      const startBtn = document.getElementById("wereadSyncStartBtn");
      const stopBtn = document.getElementById("wereadSyncStopBtn");
      if (startBtn) startBtn.disabled = false;
      if (stopBtn) stopBtn.classList.add("hidden");
    }
  }

  // ==================== 4.5 顶栏「一键导入最新数据」与每日首次打开自动检查弹窗 ====================

  async function runWeReadQuickSync() {
    if (_wereadSyncRunning) {
      showToast("正在同步最新数据，请稍候...");
      return;
    }

    const apiKey = getWeReadApiKey();
    const token = getWeReadSyncToken();
    if (!apiKey && !token) {
      if (typeof openSettingsModal === "function") openSettingsModal("sync");
      showToast("可直接用「粘贴导入」3 秒导入单本书，或填写同步密钥自动同步全书架");
      return;
    }

    const RETRY_QUEUE_KEY = "wr_weread_retry_book_ids_v1";
    const loadRetryQueue = () => {
      try {
        const raw = window.localStorage.getItem(RETRY_QUEUE_KEY);
        const arr = raw ? JSON.parse(raw) : [];
        return Array.isArray(arr) ? arr.map((x) => String(x || "").trim()).filter(Boolean).slice(0, 15) : [];
      } catch (_) { return []; }
    };
    const saveRetryQueue = (ids) => {
      try {
        const clean = [...new Set((ids || []).map((x) => String(x || "").trim()).filter(Boolean))].slice(0, 15);
        if (clean.length) window.localStorage.setItem(RETRY_QUEUE_KEY, JSON.stringify(clean));
        else window.localStorage.removeItem(RETRY_QUEUE_KEY);
      } catch (_) {}
    };

    const creds = { token, apiKey };
    const lastSyncAt = getLastWeReadSyncAt();
    const nowMs = Date.now();
    // 与每日自动检查 (action:"check") 严格统一时间基准，不再人为放大回溯 3 天或前推 24 小时
    const sinceSec = lastSyncAt > 0
      ? Math.floor(lastSyncAt / 1000)
      : Math.floor(nowMs / 1000) - 30 * 86400;
    const prevRetryIds = loadRetryQueue();
    const retryIdSet = new Set(prevRetryIds);

    _wereadSyncRunning = true;
    _wereadSyncCancelled = false;
    _wereadSyncAbortController = new AbortController();

    _setSyncProgressUI({
      running: true,
      visible: true,
      showBanner: true,
      text: "正在连接微信读书，检查最新笔记、书架进度与阅读时长...",
      percent: 8
    });

    let processedBooks = 0;
    let scannedBooksCount = 0;
    let totalAddedBooks = 0;
    let totalEnrichedBooks = 0;
    let totalAddedNotes = 0;
    let totalEnrichedNotes = 0;
    let officialStatsUpdated = false;
    let latestServerActivitySec = 0;
    const failedBooks = [];
    const failedBookIds = [];
    const syncedIds = new Set();
    const aggregatedBookDiffMap = new Map();
    const aggregatedNoteDiffs = [];

    try {
      // 1. 拉取自上次同步后有新划线/想法的书（含上次单本失败重试队列），与 check 口径一致
      const nbRes = await _callWeReadSyncApi(
        creds,
        { action: "notebooks", sinceSec, retryBookIds: prevRetryIds, keyword: "" },
        _wereadSyncAbortController.signal
      );
      const nbBooks = (Array.isArray(nbRes.books) ? nbRes.books : []).filter((nb) => {
        if (!nb) return false;
        if (deletedBooks.includes(nb.title)) return false;
        if (Array.isArray(droppedBooks) && droppedBooks.includes(nb.title)) return false;
        return true;
      });
      nbBooks.forEach((nb) => {
        const st = Number(nb?.sort || 0);
        if (st > latestServerActivitySec) latestServerActivitySec = st;
      });
      scannedBooksCount += nbBooks.length;

      for (let i = 0; i < nbBooks.length; i++) {
        if (_wereadSyncCancelled) break;
        const nb = nbBooks[i];
        const bid = String(nb.bookId || "");
        if (bid) syncedIds.add(bid);
        const pct = 12 + Math.round((i / Math.max(1, nbBooks.length)) * 48);
        _setSyncProgressUI({
          running: true,
          visible: true,
          showBanner: true,
          text: `正在同步最新笔记 (${i + 1}/${nbBooks.length})：《${nb.title || bid}》`,
          percent: pct
        });
        try {
          const detail = await _callWeReadSyncApi(
            creds,
            { action: "book_sync", bookId: nb.bookId, meta: nb },
            _wereadSyncAbortController.signal
          );
          const bookObj = detail?.book;
          const syncedNotes = Array.isArray(detail?.notes) ? detail.notes : [];
          if (!bookObj || !bookObj.title) continue;
          const alreadyInLib = !!_findExistingBookInLibrary(bookObj);
          if (!alreadyInLib && (bookObj.durationMins || 0) <= 10 && bookObj.status !== "读完") continue;
          const reviewMap = detail.bookReviewText ? { [bookObj.title]: detail.bookReviewText } : {};
          const merged = mergeIncrementalBooksAndNotes([bookObj], syncedNotes, reviewMap, { officialTimestamps: true });
          totalAddedBooks += merged.addedBookCount;
          totalEnrichedBooks += merged.enrichedBookCount;
          totalAddedNotes += merged.addedNoteCount;
          totalEnrichedNotes += merged.enrichedNoteCount;
          _aggregateBookDiffs(aggregatedBookDiffMap, merged.bookDiffs);
          if (Array.isArray(merged.noteDiffs) && merged.noteDiffs.length) {
            aggregatedNoteDiffs.push(...merged.noteDiffs);
          }
          processedBooks++;
        } catch (err) {
          if (_wereadSyncCancelled || (err && err.name === "AbortError")) break;
          failedBooks.push(nb.title || bid);
          if (bid) failedBookIds.push(bid);
        }
        if (i < nbBooks.length - 1 && !_wereadSyncCancelled && nbBooks.length >= 8) {
          await _sleepWithSignal(220, _wereadSyncAbortController.signal);
        }
      }

      // 2. 拉取书架上自上次同步后真正有阅读更新的书（关闭窗口外老书无条件回填，避免“5→8→3”膨胀）
      if (!_wereadSyncCancelled) {
        const shelfStats = await _syncShelfProgressBooks(creds, _wereadSyncAbortController.signal, {
          alreadySyncedIds: syncedIds,
          cutoffSec: sinceSec,
          maxBooks: 35,
          progressStart: 62,
          progressSpan: 26,
          showBanner: true,
          aggregatedBookDiffMap,
          allowOutOfWindowBackfill: false,
          retryBookIds: retryIdSet
        });
        processedBooks += shelfStats.processed;
        scannedBooksCount += Number(shelfStats.scanned || 0);
        totalAddedBooks += shelfStats.addedBooks;
        totalEnrichedBooks += shelfStats.enrichedBooks;
        if (Number(shelfStats.latestActivitySec || 0) > latestServerActivitySec) {
          latestServerActivitySec = Number(shelfStats.latestActivitySec || 0);
        }
        if (Array.isArray(shelfStats.failedBookIds) && shelfStats.failedBookIds.length) {
          failedBookIds.push(...shelfStats.failedBookIds);
          shelfStats.failedBookIds.forEach((id) => failedBooks.push(id));
        }
      }

      // 3. 拉取微信读书官方累计阅读时长（供年度统计累计时长与日均使用）
      if (!_wereadSyncCancelled) {
        _setSyncProgressUI({
          running: true,
          visible: true,
          showBanner: true,
          text: "正在同步微信读书官方累计阅读时长...",
          percent: 92
        });
        officialStatsUpdated = await _syncOfficialWeReadStats(creds, _wereadSyncAbortController.signal, true);
      }

      if (processedBooks > 0 || officialStatsUpdated) {
        _refreshAllViewsAfterSync();
      }
      // 单本失败记入独立重试队列，同时正常推进 lastSyncAt（取当前时间与服务端最新活动时间较大值），彻底避免老书反复弹窗卡死
      if (!_wereadSyncCancelled) {
        saveRetryQueue(failedBookIds);
        const nextSyncMs = Math.max(Date.now(), latestServerActivitySec > 0 ? latestServerActivitySec * 1000 : 0);
        setLastWeReadSyncAt(nextSyncMs);
        try { window.localStorage.setItem(WR_DAILY_CHECK_DATE_KEY, _todayLocalDateStr()); } catch (_) {}
      }

      const parts = [];
      if (totalAddedBooks > 0) parts.push(`新增 ${totalAddedBooks} 本书`);
      if (totalEnrichedBooks > 0) parts.push(`更新 ${totalEnrichedBooks} 本书`);
      if (totalAddedNotes > 0) parts.push(`新增 ${totalAddedNotes} 条笔记`);
      if (totalEnrichedNotes > 0) parts.push(`补全 ${totalEnrichedNotes} 条想法`);
      if (officialStatsUpdated) parts.push("已更新官方累计阅读时长");
      if (failedBooks.length > 0) parts.push(`${failedBooks.length} 本拉取失败，下次将仅重试这几本`);

      const finalMsg = _wereadSyncCancelled
        ? "已停止同步（已完成部分已自动保存）"
        : (parts.length
          ? `✅ 导入最新完成：${parts.join("，")}`
          : (scannedBooksCount > 0 ? `✅ 已核对 ${scannedBooksCount} 本书，均与本地一致无新变化` : "✅ 已是最新数据，暂无新变化"));
      _setSyncProgressUI({ running: false, visible: true, showBanner: false, text: finalMsg, percent: 100 });
      showToast(finalMsg);

      const finalBookDiffs = Array.from(aggregatedBookDiffMap.values());
      if (finalBookDiffs.length > 0 || aggregatedNoteDiffs.length > 0) {
        recordAndShowImportDiffReport({
          source: "微信读书一键导入最新",
          scannedBooksCount,
          bookDiffs: finalBookDiffs,
          noteDiffs: aggregatedNoteDiffs
        }, true);
      }
    } catch (err) {
      if (processedBooks > 0 || officialStatsUpdated) {
        _refreshAllViewsAfterSync();
      }
      if (_wereadSyncCancelled || (err && err.name === "AbortError")) {
        _setSyncProgressUI({ running: false, visible: true, showBanner: false, text: "已停止导入（已完成部分已保存）", percent: 100 });
        showToast("已停止导入（已完成部分已保存）");
      } else {
        const errMsg = `导入失败：${err && err.message ? err.message : "请检查网络或同步密钥"}`;
        _setSyncProgressUI({ running: false, visible: true, showBanner: false, text: errMsg, percent: 0 });
        showToast(errMsg);
      }
    } finally {
      _wereadSyncRunning = false;
      _wereadSyncAbortController = null;
    }
  }

  let _dailyDialogBound = false;

  function _bindDailyDialogOnce() {
    if (_dailyDialogBound) return;
    const dlg = document.getElementById("dailyWeReadUpdateDialog");
    if (!dlg) return;
    _dailyDialogBound = true;

    dlg.addEventListener("close", () => {
      const choice = dlg.returnValue;
      dlg.returnValue = "";
      if (choice === "import") {
        runWeReadQuickSync();
      }
    });

    // Safari 暂未支持 closedby="any" 时的点击遮罩关闭回退（遵循现代 Dialog 规范）
    if (typeof HTMLDialogElement !== "undefined" && !("closedBy" in HTMLDialogElement.prototype)) {
      let pressedOutside = false;
      const isOutside = (e) => {
        const r = dlg.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      dlg.addEventListener("pointerdown", (e) => { pressedOutside = isOutside(e); });
      dlg.addEventListener("pointerup", (e) => {
        if (pressedOutside && isOutside(e) && dlg.open) dlg.close("dismiss");
      });
    }
  }

  function openDailyWeReadUpdateDialog(checkInfo) {
    const dlg = document.getElementById("dailyWeReadUpdateDialog");
    if (!dlg || dlg.open) return;
    _bindDailyDialogOnce();

    const msgEl = document.getElementById("dailyUpdateSummaryText");
    const chipsEl = document.getElementById("dailyUpdateBookChips");
    const cnt = Number(checkInfo?.newCount || 0);
    const notesCnt = Number(checkInfo?.updatedNotesCount || 0);
    const shelfCnt = Number(checkInfo?.updatedShelfCount || 0);
    const detailParts = [];
    if (shelfCnt > 0) detailParts.push(`${shelfCnt} 本阅读进度/时长更新`);
    if (notesCnt > 0) detailParts.push(`${notesCnt} 本笔记划线更新`);

    if (msgEl) {
      msgEl.textContent = `检测到微信读书有 ${cnt} 本书有新动态${detailParts.length ? `（${detailParts.join("，")}）` : ""}，是否现在一键导入最新数据？`;
    }
    if (chipsEl) {
      const titles = Array.isArray(checkInfo?.sampleTitles) ? checkInfo.sampleTitles.filter(Boolean) : [];
      if (titles.length) {
        chipsEl.innerHTML = titles.map((t) => `<span class="daily-update-chip">《${_escHtml(t)}》</span>`).join("")
          + (cnt > titles.length ? `<span class="daily-update-chip">等共 ${cnt} 本</span>` : "");
        chipsEl.classList.remove("hidden");
      } else {
        chipsEl.replaceChildren();
        chipsEl.classList.add("hidden");
      }
    }

    if (typeof dlg.showModal === "function") {
      dlg.showModal();
    } else {
      dlg.setAttribute("open", "");
    }
  }

  function closeDailyWeReadUpdateDialog() {
    const dlg = document.getElementById("dailyWeReadUpdateDialog");
    if (dlg && dlg.open) dlg.close("dismiss");
  }

  async function runDailyWeReadUpdateCheckIfNeeded(force = false) {
    if (_wereadSyncRunning) return null;
    if (!/^https?:$/i.test(window.location.protocol)) return null;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return null;
    if (!force) {
      const appBanner = document.getElementById("appUpdateBanner");
      if (appBanner && !appBanner.classList.contains("hidden")) return null;
    }

    const apiKey = getWeReadApiKey();
    const token = getWeReadSyncToken();
    if (!apiKey && !token) return null;

    const today = _todayLocalDateStr();
    if (!force) {
      try {
        if (window.localStorage.getItem(WR_DAILY_CHECK_DATE_KEY) === today) return null;
      } catch (_) {}
    }

    const lastSyncAt = getLastWeReadSyncAt();
    const sinceSec = lastSyncAt > 0
      ? Math.floor(lastSyncAt / 1000)
      : Math.floor(Date.now() / 1000) - 30 * 86400;

    try {
      const res = await _callWeReadSyncApi({ token, apiKey }, { action: "check", sinceSec });
      try { window.localStorage.setItem(WR_DAILY_CHECK_DATE_KEY, today); } catch (_) {}
      if (res && res.ok) {
        const rawList = Array.isArray(res.books) ? res.books : null;
        if (rawList) {
          const activeList = rawList.filter((b) => {
            if (!b || !b.title) return false;
            if (deletedBooks.includes(b.title)) return false;
            if (Array.isArray(droppedBooks) && droppedBooks.includes(b.title)) return false;
            return true;
          });
          if (activeList.length > 0) {
            openDailyWeReadUpdateDialog({
              ...res,
              hasNew: true,
              newCount: activeList.length,
              sampleTitles: activeList.slice(0, 5).map((x) => x.title)
            });
          } else if (Number(res.latestActivitySec || 0) > sinceSec) {
            // 变化全部来自已删除或已弃读的书，静默推进基准时间，避免第二天再弹
            setLastWeReadSyncAt(Math.max(Date.now(), Number(res.latestActivitySec) * 1000));
          }
        } else if (res.hasNew && Number(res.newCount || 0) > 0) {
          openDailyWeReadUpdateDialog(res);
        }
      }
      return res;
    } catch (_) {
      return null;
    }
  }

  // ==================== 5. 粘贴微信读书 App 原生导出笔记解析与一键导入 ====================

  function _normalizeCnDate(y, m, d) {
    return `${y}-${_pad2(Number(m))}-${_pad2(Number(d))}`;
  }

  function parseWeReadNativeExportText(rawText, fallbackTitle = "") {
    const cleaned = String(rawText || "").replace(/\uFEFF/g, "").replace(/\r\n?/g, "\n");
    const lines = cleaned.split("\n");

    const isMarkerLine = (trimmed) => /^◆/.test(trimmed) || /^(?:>>|》》)/.test(trimmed);
    const isFooterLine = (trimmed) => /^(?:来自微信读书|微信读书)$/.test(trimmed);
    const isNoteCountLine = (trimmed) => /^(?:共\s*)?\d+\s*[个条]\s*笔记$/.test(trimmed);

    // 1. 提取头部信息（首个 ◆ 或 >> 之前）
    let firstBodyIdx = lines.findIndex((l) => isMarkerLine(l.trim()));
    if (firstBodyIdx === -1) firstBodyIdx = lines.length;

    let title = "";
    let author = "";
    let sawNoteCount = false;
    const unlabelledHeader = [];

    for (let i = 0; i < firstBodyIdx; i++) {
      const t = lines[i].trim();
      if (!t || isFooterLine(t)) continue;
      if (isNoteCountLine(t)) {
        sawNoteCount = true;
        continue;
      }
      const bookBracketM = t.match(/^《([^》]+)》\s*(.*)$/);
      if (bookBracketM && !title) {
        title = bookBracketM[1].trim();
        if (bookBracketM[2] && !author) {
          const rest = bookBracketM[2].replace(/^作者[:：]\s*/, "").trim();
          if (rest && !isNoteCountLine(rest)) author = rest;
        }
        continue;
      }
      const authorLabelM = t.match(/^作者[:：]\s*(.+)$/);
      if (authorLabelM) {
        author = authorLabelM[1].trim();
        continue;
      }
      if (title && !author) {
        author = t;
      } else {
        unlabelledHeader.push(t);
      }
    }

    const manualTitle = String(fallbackTitle || "").trim().replace(/^《(.+)》$/, "$1").trim();
    if (!title) {
      if (manualTitle) {
        title = manualTitle;
        if (!author && unlabelledHeader.length === 1 && unlabelledHeader[0] !== title) {
          author = unlabelledHeader[0];
        }
      } else if (sawNoteCount && unlabelledHeader.length >= 1) {
        title = unlabelledHeader[0].replace(/^《(.+)》$/, "$1").trim();
        if (!author && unlabelledHeader.length >= 2) author = unlabelledHeader[1];
      }
    }

    if (!title) {
      return {
        ok: false,
        needTitle: true,
        error: "未自动识别到书名，请在上方「书名」框补填后再点击「解析并导入」"
      };
    }

    // 2. 逐行解析章节、>> 划线、◆ YYYY/MM/DD发表想法 + 原文：、以及 ◆ 点评
    let currentChapter = "";
    let mode = "none"; // "none" | "highlight" | "thought_body" | "thought_origin" | "review"
    let activeHighlight = null;
    let activeThought = null;
    const reviewLines = [];
    const rawItems = [];

    const flushHighlight = () => {
      if (!activeHighlight) return;
      const q = activeHighlight.quoteLines.join("\n").trim();
      if (q) {
        rawItems.push({
          chapter: activeHighlight.chapter,
          quote: q,
          thought: "",
          createdAt: activeHighlight.createdAt || "",
          thoughtCreatedAt: ""
        });
      }
      activeHighlight = null;
    };

    const flushThought = () => {
      if (!activeThought) return;
      const th = activeThought.thoughtLines.join("\n").trim();
      const orig = activeThought.originLines.join("\n").trim();
      if (orig) {
        rawItems.push({
          chapter: activeThought.chapter,
          quote: orig,
          thought: th,
          createdAt: activeThought.createdAt || "",
          thoughtCreatedAt: activeThought.createdAt || ""
        });
      } else if (th) {
        rawItems.push({
          chapter: activeThought.chapter,
          quote: th,
          thought: "",
          createdAt: activeThought.createdAt || "",
          thoughtCreatedAt: ""
        });
      }
      activeThought = null;
    };

    for (let i = firstBodyIdx; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (isFooterLine(trimmed)) continue;

      if (!trimmed) {
        if (mode === "highlight") {
          flushHighlight();
          mode = "none";
        } else if (mode === "thought_origin" && activeThought && activeThought.originLines.length > 0) {
          flushThought();
          mode = "none";
        }
        continue;
      }

      // ◆ 标题 / 发表想法 / 点评
      const diamondM = trimmed.match(/^◆\s*(.*)$/);
      if (diamondM) {
        flushHighlight();
        flushThought();
        const body = diamondM[1].trim();
        const thoughtDateM = body.match(/^(\d{4})[\/\-年](\d{1,2})[\/\-月](\d{1,2})日?\s*发表想法/);
        if (thoughtDateM) {
          activeThought = {
            chapter: currentChapter,
            createdAt: _normalizeCnDate(thoughtDateM[1], thoughtDateM[2], thoughtDateM[3]),
            thoughtLines: [],
            originLines: []
          };
          mode = "thought_body";
        } else if (/^(?:点评|书评|我的点评)$/.test(body)) {
          mode = "review";
        } else if (/^(?:版权信息|封面|目录)$/.test(body)) {
          mode = "none";
        } else if (body) {
          currentChapter = body;
          mode = "none";
        }
        continue;
      }

      // >> 划线
      const hlM = trimmed.match(/^(?:>>|》》)\s*(.*)$/);
      if (hlM) {
        flushHighlight();
        flushThought();
        activeHighlight = {
          chapter: currentChapter,
          quoteLines: hlM[1].trim() ? [hlM[1].trim()] : [],
          createdAt: ""
        };
        mode = "highlight";
        continue;
      }

      // 原文：配对到当前发表的想法
      const originM = trimmed.match(/^原文[:：]\s*(.*)$/);
      if (originM && activeThought && (mode === "thought_body" || mode === "thought_origin")) {
        if (originM[1].trim()) activeThought.originLines.push(originM[1].trim());
        mode = "thought_origin";
        continue;
      }

      if (mode === "highlight" && activeHighlight) {
        activeHighlight.quoteLines.push(trimmed);
      } else if (mode === "thought_body" && activeThought) {
        activeThought.thoughtLines.push(trimmed);
      } else if (mode === "thought_origin" && activeThought) {
        activeThought.originLines.push(trimmed);
      } else if (mode === "review") {
        // 跳过纯“2024/08/20 认为好看”评分抬头行，仅保留书评正文
        if (!/^\d{4}[\/\-]\d{1,2}[\/\-]\d{1,2}\s*(?:认为好看|认为一般|认为不行|推荐|一般|不行)$/.test(trimmed)) {
          reviewLines.push(trimmed);
        }
      }
    }

    flushHighlight();
    flushThought();

    // 3. 同一份粘贴文本内按标准化原文合并（将 >> 划线与对应的 ◆ 发表想法 + 原文： 配对为同一条带想法书摘）
    const todayStr = (() => {
      const d = new Date();
      return `${d.getFullYear()}-${_pad2(d.getMonth() + 1)}-${_pad2(d.getDate())}`;
    })();
    const slug = normalizeForDedup(title).slice(0, 24) || "book";
    const mergedMap = new Map();
    const dedupedNotes = [];

    rawItems.forEach((item) => {
      const normKey = normalizeForDedup(item.quote);
      if (!normKey) return;
      const existing = mergedMap.get(normKey);
      if (existing) {
        if (item.thought) {
          if (!existing.thought) existing.thought = item.thought;
          else if (!existing.thought.includes(item.thought)) existing.thought = `${existing.thought}\n${item.thought}`;
          if (item.thoughtCreatedAt && !existing.thoughtCreatedAt) {
            existing.thoughtCreatedAt = item.thoughtCreatedAt;
          }
        }
        if (!existing.chapter && item.chapter) existing.chapter = item.chapter;
        if (item.createdAt && (!existing.createdAt || existing.createdAt === todayStr)) {
          existing.createdAt = item.createdAt;
          existing.updatedAt = item.createdAt;
        }
        return;
      }
      const dateVal = item.createdAt || todayStr;
      // 使用确定性 FNV-1a 哈希做 ID，避免再次粘贴导入新增前章划线时因序号位移触发 ID 碰撞
      let h = 0x811c9dc5;
      for (let hi = 0; hi < normKey.length; hi++) {
        h ^= normKey.charCodeAt(hi);
        h = Math.imul(h, 0x01000193);
      }
      const noteObj = {
        id: `wr_paste_${slug}_${(h >>> 0).toString(36)}`,
        book: title,
        chapter: item.chapter || "",
        quote: item.quote,
        thought: item.thought || "",
        createdAt: dateVal,
        thoughtCreatedAt: item.thoughtCreatedAt || "",
        updatedAt: dateVal
      };
      mergedMap.set(normKey, noteObj);
      dedupedNotes.push(noteObj);
    });

    const bookObj = {
      title,
      origTitle: title,
      author,
      category: "",
      status: "在读",
      duration: "",
      durationMins: 0,
      startDate: "",
      finishDate: "",
      isbn: "",
      wereadUrl: "",
      coverUrl: ""
    };

    const bookReviewText = reviewLines.join("\n").trim();
    return {
      ok: true,
      book: bookObj,
      notes: dedupedNotes,
      bookReviewText
    };
  }

  async function pasteWeReadNotesFromClipboard() {
    const textarea = document.getElementById("pasteWeReadTextarea");
    const statusEl = document.getElementById("pasteWeReadStatus");
    if (!textarea) return;
    try {
      if (!navigator.clipboard || typeof navigator.clipboard.readText !== "function") {
        throw new Error("clipboard_unsupported");
      }
      const clipText = await navigator.clipboard.readText();
      if (!clipText || !clipText.trim()) {
        showToast("剪贴板为空，请先在微信读书 App 中点「导出 → 复制」");
        return;
      }
      textarea.value = clipText;
      if (statusEl) statusEl.textContent = `已从剪贴板粘贴 ${clipText.length} 字，点击「解析并导入」即可入库。`;
      showToast("已从剪贴板粘贴，请点「解析并导入」");
    } catch (_) {
      textarea.focus();
      if (statusEl) statusEl.textContent = "当前浏览器限制了自动读取剪贴板，请直接长按上方文本框手动粘贴。";
      showToast("请直接在下方文本框长按粘贴");
    }
  }

  function clearPastedWeReadNotes() {
    const textarea = document.getElementById("pasteWeReadTextarea");
    const titleInput = document.getElementById("pasteWeReadBookTitleInput");
    const statusEl = document.getElementById("pasteWeReadStatus");
    if (textarea) textarea.value = "";
    if (titleInput) titleInput.value = "";
    if (statusEl) statusEl.textContent = "";
  }

  function importPastedWeReadNotes() {
    const textarea = document.getElementById("pasteWeReadTextarea");
    const titleInput = document.getElementById("pasteWeReadBookTitleInput");
    const statusEl = document.getElementById("pasteWeReadStatus");
    const rawText = String(textarea?.value || "").trim();
    const fallbackTitle = String(titleInput?.value || "").trim();

    if (!rawText) {
      showToast("请先粘贴微信读书导出的笔记文本");
      if (textarea) textarea.focus();
      return { ok: false, error: "empty" };
    }

    const parsed = parseWeReadNativeExportText(rawText, fallbackTitle);
    if (!parsed.ok) {
      if (statusEl) statusEl.textContent = parsed.error;
      showToast(parsed.error);
      if (parsed.needTitle && titleInput) titleInput.focus();
      return parsed;
    }

    if (parsed.notes.length === 0 && !parsed.bookReviewText) {
      const msg = "未识别到有效划线或想法（需包含 >> 划线或 ◆ 发表想法），请核对粘贴内容";
      if (statusEl) statusEl.textContent = msg;
      showToast(msg);
      return { ok: false, error: msg };
    }

    const reviewMap = parsed.bookReviewText ? { [parsed.book.title]: parsed.bookReviewText } : {};
    const merged = mergeIncrementalBooksAndNotes([parsed.book], parsed.notes, reviewMap);

    ensureTimestampsAll();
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

    const parts = [];
    if (merged.addedBookCount > 0) parts.push(`新增 ${merged.addedBookCount} 本书`);
    if (merged.enrichedBookCount > 0) parts.push(`补全 ${merged.enrichedBookCount} 本书`);
    parts.push(`新增 ${merged.addedNoteCount} 条笔记`);
    if (merged.enrichedNoteCount > 0) parts.push(`补全 ${merged.enrichedNoteCount} 条想法/时间`);
    if (merged.skippedDupNotes > 0) parts.push(`跳过 ${merged.skippedDupNotes} 条重复`);

    const msg = `✅ 已导入《${parsed.book.title}》：${parts.join("，")}`;
    if (statusEl) statusEl.textContent = msg;
    showToast(msg);

    if ((merged.bookDiffs && merged.bookDiffs.length > 0) || (merged.noteDiffs && merged.noteDiffs.length > 0)) {
      recordAndShowImportDiffReport({
        source: "微信读书粘贴导入",
        bookDiffs: merged.bookDiffs || [],
        noteDiffs: merged.noteDiffs || []
      }, true);
    }

    return { ok: true, bookTitle: parsed.book.title, ...merged };
  }

  // ==================== 6. 暴露全局函数给 index.html 调用 ====================

  window.getWeReadSyncToken = getWeReadSyncToken;
  window.setWeReadSyncToken = setWeReadSyncToken;
  window.getWeReadApiKey = getWeReadApiKey;
  window.setWeReadApiKey = setWeReadApiKey;
  window.getWeReadFullSyncCheckpoint = getWeReadFullSyncCheckpoint;
  window.clearWeReadFullSyncCheckpoint = clearWeReadFullSyncCheckpoint;
  window.refreshFullSyncCheckpointUI = refreshFullSyncCheckpointUI;
  window.syncSyncTokenToUI = syncSyncTokenToUI;
  window.saveSyncTokenFromUI = saveSyncTokenFromUI;
  window.saveWeReadApiKeyFromUI = saveWeReadApiKeyFromUI;
  // 兼容旧调用名，防止残留引用报错
  window.syncCloudConfigToUI = syncSyncTokenToUI;
  window.saveCloudConfigFromUI = saveSyncTokenFromUI;

  window.buildTimestampedBackupFilename = buildTimestampedBackupFilename;
  window.buildFullBackupPayload = buildFullBackupPayload;
  window.applyFullBackupObject = applyFullBackupObject;
  window.isMobileDevice = isMobileDevice;
  window.isLocalDirApiSupported = isLocalDirApiSupported;
  window.mergeFullBackupObject = mergeFullBackupObject;
  window.openBackupRestoreModal = openBackupRestoreModal;
  window.closeBackupRestoreModal = closeBackupRestoreModal;
  window.confirmBackupRestoreAction = confirmBackupRestoreAction;
  window.restoreJsonBackupWithConfirm = restoreJsonBackupWithConfirm;

  window.getLastWeReadSyncAt = getLastWeReadSyncAt;
  window.setLastWeReadSyncAt = setLastWeReadSyncAt;
  window.refreshLastSyncUI = refreshLastSyncUI;
  window.getLastExternalBackupAt = getLastExternalBackupAt;
  window.setLastExternalBackupAt = setLastExternalBackupAt;
  window.refreshBackupStatusUI = refreshBackupStatusUI;
  window.switchWeReadImportMode = switchWeReadImportMode;

  window.refreshLocalDirBackupUI = refreshLocalDirBackupUI;
  window.bindLocalBackupDir = bindLocalBackupDir;
  window.backupToLocalDir = backupToLocalDir;
  window.listLocalDirBackups = listLocalDirBackups;
  window.restoreLatestLocalDirBackup = restoreLatestLocalDirBackup;
  window.restoreLocalDirBackupByIndex = restoreLocalDirBackupByIndex;

  window.loadAutoSnapshots = loadAutoSnapshots;
  window.runDailyAutoSnapshotIfNeeded = runDailyAutoSnapshotIfNeeded;
  window.toggleAutoSnapshotsList = toggleAutoSnapshotsList;
  window.restoreAutoSnapshotByIndex = restoreAutoSnapshotByIndex;

  window.onWeReadSyncRangeChange = onWeReadSyncRangeChange;
  window.runWeReadIncrementalSync = runWeReadIncrementalSync;
  window.runWeReadQuickSync = runWeReadQuickSync;
  window.cancelWeReadSync = cancelWeReadSync;
  window.mergeIncrementalBooksAndNotes = mergeIncrementalBooksAndNotes;
  window.getWeReadReadingStats = getWeReadReadingStats;
  window.saveWeReadReadingStats = saveWeReadReadingStats;
  window.mergeWeReadReadingStats = mergeWeReadReadingStats;
  window.runDailyWeReadUpdateCheckIfNeeded = runDailyWeReadUpdateCheckIfNeeded;
  window.openDailyWeReadUpdateDialog = openDailyWeReadUpdateDialog;
  window.closeDailyWeReadUpdateDialog = closeDailyWeReadUpdateDialog;

  window.recordAndShowImportDiffReport = recordAndShowImportDiffReport;
  window.openImportDiffModal = openImportDiffModal;
  window.closeImportDiffModal = closeImportDiffModal;
  window.renderImportDiffModal = renderImportDiffModal;
  window.setImportDiffBookFilter = setImportDiffBookFilter;
  window.setImportDiffTypeFilter = setImportDiffTypeFilter;
  window.openBookFromImportDiff = openBookFromImportDiff;
  window.toggleImportDiffNoteTag = toggleImportDiffNoteTag;

  window.parseWeReadNativeExportText = parseWeReadNativeExportText;
  window.pasteWeReadNotesFromClipboard = pasteWeReadNotesFromClipboard;
  window.clearPastedWeReadNotes = clearPastedWeReadNotes;
  window.importPastedWeReadNotes = importPastedWeReadNotes;

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => {
      syncSyncTokenToUI();
      refreshLocalDirBackupUI();
      _refreshImportDiffTriggerBtn();
    });
  } else {
    syncSyncTokenToUI();
    refreshLocalDirBackupUI();
    _refreshImportDiffTriggerBtn();
  }
})();
