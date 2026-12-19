// sync-and-backup.js
// 本地时间戳备份、电脑固定备份目录（File System Access API）与微信读书 Skills 一键增量同步（支持 BYOK）
// 安全约束：SYNC_TOKEN 与 wr_weread_api_key 仅保存在独立 localStorage 键中，绝不写入 appPrefs 或任何导出的 .json 备份文件。

(function initSyncAndBackupModule() {
  const WR_SYNC_TOKEN_KEY = "wr_weread_sync_token";
  const WR_API_KEY_KEY = "wr_weread_api_key";
  const WR_FULL_SYNC_CHECKPOINT_KEY = "wr_weread_full_sync_checkpoint";
  const WR_LOCAL_DIR_HANDLE_KEY = "wr_local_backup_dir_handle";
  const FULL_SYNC_RATE_LIMIT_MS = 300;

  let _memSyncToken = "";
  let _memWeReadApiKey = "";
  let _localDirHandle = null;
  let _localDirBackupEntries = [];
  let _wereadSyncRunning = false;
  let _wereadSyncCancelled = false;
  let _wereadSyncAbortController = null;

  function _escHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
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

  function syncSyncTokenToUI() {
    const apiKeyInput = document.getElementById("wereadApiKeyInput");
    if (apiKeyInput) apiKeyInput.value = getWeReadApiKey();
    const tokenInput = document.getElementById("cloudSyncTokenInput");
    if (tokenInput) tokenInput.value = getWeReadSyncToken();
    onWeReadSyncRangeChange();
    refreshFullSyncCheckpointUI();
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
      btn.textContent = `🧹 清除断点重拉 (已完 ${count} 本)`;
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

  function buildFullBackupPayload() {
    // 严格只包含应用知识库状态；SYNC_TOKEN 存储在独立 localStorage 键中，绝不写入此处
    return {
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
      appPrefs
    };
  }

  function applyFullBackupObject(data, keepLocalZettels = false) {
    const prevZettels = keepLocalZettels ? [...zettelCards] : null;
    const prevMocs = keepLocalZettels ? [...mocCards] : null;
    const prevDrafts = keepLocalZettels ? [...zettelDrafts] : null;

    deletedBooks = data.deletedBooks || [];
    deletedNotes = data.deletedNotes || [];
    droppedBooks = data.droppedBooks || [];
    customTags = data.customTags || [];
    modifiedBooks = data.modifiedBooks || [];
    modifiedNotes = data.modifiedNotes || [];
    trashBooks = data.trashBooks || [];
    trashNotes = data.trashNotes || [];
    trashZettels = data.trashZettels || [];
    trashMocs = data.trashMocs || [];
    zettelCards = keepLocalZettels ? prevZettels : (data.zettelCards || []);
    mocCards = keepLocalZettels ? prevMocs : (data.mocCards || []);
    zettelDrafts = keepLocalZettels ? prevDrafts : (data.zettelDrafts || []);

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

    books = (data.books || []).filter((b) => !deletedBooks.includes(b.title));
    notes = (data.notes || []).filter((n) => !deletedBooks.includes(n.book) && !deletedNotes.includes(n.id));
    noteEdits = data.noteEdits || {};
    bookEdits = data.bookEdits || {};

    ensureTimestampsAll();
    syncVaultTagOptions();
    saveAll();
    refreshAllCardViews();
    renderShelf();
    renderBooks();
    pickFiveNotes();
    if (typeof renderTrash === "function") renderTrash();
    if (typeof closeSettingsModal === "function") closeSettingsModal();
    showToast(`✅ 已恢复备份：${books.length} 本书 · ${notes.length} 条书摘 · ${zettelCards.length} 张永久卡${keepLocalZettels ? "（已保留本地永久卡）" : ""}`);
  }

  function restoreJsonBackupWithConfirm(data, sourceLabel = "") {
    if (!data || data.app !== "weread-notes-backup") {
      showToast("该 JSON 文件不是本应用的备份格式，请确认后重试");
      return false;
    }

    const hasLocalData = books.length > 0 || notes.length > 0 || zettelCards.length > 0 || mocCards.length > 0;
    const backupZCount = Array.isArray(data.zettelCards) ? data.zettelCards.length : 0;
    const backupBCount = Array.isArray(data.books) ? data.books.length : 0;
    const backupNCount = Array.isArray(data.notes) ? data.notes.length : 0;
    const srcPrefix = sourceLabel ? `备份「${sourceLabel}」` : "该备份";

    if (!hasLocalData) {
      applyFullBackupObject(data, false);
    } else if (backupZCount === 0 && zettelCards.length > 0) {
      openConfirmModal(
        "导入旧版 JSON 备份",
        `${srcPrefix}含 ${backupBCount} 本书、${backupNCount} 条书摘，但不含永久卡；你本地已有 ${zettelCards.length} 张永久卡。为防止误删永久卡，确认后将保留本地永久卡并仅恢复书架与书摘。`,
        () => applyFullBackupObject(data, true),
        "保留本地永久卡并恢复",
        "取消",
        () => {},
        "#4f46e5"
      );
    } else {
      openConfirmModal(
        "确认覆盖恢复全量备份？",
        `恢复${srcPrefix}将覆盖当前本地数据（含 ${backupBCount} 本书 · ${backupNCount} 条书摘 · ${backupZCount} 张永久卡）。确认继续吗？`,
        () => applyFullBackupObject(data, false),
        "确认覆盖恢复",
        "取消",
        () => {},
        "#dc2626"
      );
    }
    return true;
  }

  // ==================== 3. 电脑固定备份目录（File System Access API） ====================

  function isLocalDirApiSupported() {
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

  async function refreshLocalDirBackupUI() {
    const box = document.getElementById("localDirBackupBox");
    const label = document.getElementById("localDirNameLabel");
    if (!box) return;
    if (!isLocalDirApiSupported()) {
      box.classList.add("hidden");
      return;
    }
    box.classList.remove("hidden");
    const handle = await loadSavedLocalDirHandle();
    if (label) label.textContent = handle && handle.name ? handle.name : "未绑定";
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
      const label = document.getElementById("localDirNameLabel");
      if (label) label.textContent = handle.name || "已绑定目录";
      const listEl = document.getElementById("localDirBackupList");
      if (listEl) {
        listEl.innerHTML = "";
        listEl.classList.add("hidden");
      }
      showToast(`✅ 已绑定固定备份目录：${handle.name}`);
      return handle;
    } catch (err) {
      if (err && err.name === "AbortError") return null;
      showToast(`选择目录失败：${err && err.message ? err.message : "权限被拒绝"}`);
      return null;
    }
  }

  async function backupToLocalDir() {
    if (!isLocalDirApiSupported()) {
      showToast("当前浏览器不支持固定目录备份，请使用上方全量备份下载 .json");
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
      const filename = buildTimestampedBackupFilename();
      const payload = buildFullBackupPayload();
      const content = JSON.stringify(payload, null, 2);
      const fileHandle = await handle.getFileHandle(filename, { create: true });
      const writable = await fileHandle.createWritable();
      await writable.write(content);
      await writable.close();
      showToast(`✅ 已备份到固定目录：${handle.name}/${filename}`);

      const listEl = document.getElementById("localDirBackupList");
      if (listEl && !listEl.classList.contains("hidden")) {
        await listLocalDirBackups(true);
      }
    } catch (err) {
      showToast(`写入固定目录失败：${err && err.message ? err.message : "请检查目录权限"}`);
    }
  }

  async function listLocalDirBackups(silent = false) {
    if (!isLocalDirApiSupported()) {
      showToast("当前浏览器不支持直接读取固定目录，请用上方文件选择恢复 .json");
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
      const entries = [];
      for await (const entry of handle.values()) {
        if (!entry || entry.kind !== "file") continue;
        if (!entry.name.toLowerCase().endsWith(".json")) continue;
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

      entries.sort((a, b) => (b.lastModified - a.lastModified) || b.name.localeCompare(a.name));
      _localDirBackupEntries = entries;
      listEl.classList.remove("hidden");

      if (!entries.length) {
        listEl.innerHTML = `<div class="muted" style="font-size: 12px; padding: 6px 2px;">目录「${_escHtml(handle.name)}」中暂无 .json 备份文件。</div>`;
        if (!silent) showToast("该目录中暂无 .json 备份文件");
        return;
      }

      listEl.innerHTML = entries
        .map((item, idx) => `
          <div class="cloud-item">
            <div style="min-width: 0; flex: 1;">
              <div style="font-weight: 600; color: #0f172a; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${_escHtml(item.name)}">${_escHtml(item.name)}</div>
              <div class="muted" style="font-size: 11px; margin-top: 2px;">${_formatDateTimeReadable(item.lastModified)} · ${_formatFileSize(item.size)}</div>
            </div>
            <button type="button" class="secondary" style="padding: 4px 10px; font-size: 12px; flex-shrink: 0;" onclick="restoreLocalDirBackupByIndex(${idx})">还原</button>
          </div>
        `)
        .join("");

      if (!silent) showToast(`已读取目录中 ${entries.length} 个备份文件`);
    } catch (err) {
      showToast(`读取固定目录失败：${err && err.message ? err.message : "请重试"}`);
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

  // ==================== 4. 微信读书 Skills 按书增量同步（复用现有去重合并逻辑） ====================

  function onWeReadSyncRangeChange() {
    const sel = document.getElementById("wereadSyncRange");
    const kwInput = document.getElementById("wereadSyncKeyword");
    if (!sel || !kwInput) return;
    kwInput.classList.toggle("hidden", sel.value !== "keyword");
  }

  function _setSyncProgressUI({ running, visible, text, percent }) {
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
  }

  function _findExistingBookInLibrary(candidate) {
    if (!candidate) return null;
    const normCand = normalizeForDedup(candidate.title);
    const candUrl = String(candidate.wereadUrl || "").trim();
    for (const b of books) {
      if (!b) continue;
      if (b.title === candidate.title || (b.origTitle && b.origTitle === candidate.title)) return b;
      if (candUrl && b.wereadUrl && b.wereadUrl.trim() === candUrl) return b;
      if (normCand && (normalizeForDedup(b.title) === normCand || (b.origTitle && normalizeForDedup(b.origTitle) === normCand))) return b;
    }
    return null;
  }

  function mergeIncrementalBooksAndNotes(incomingBooks, incomingNotes, bookReviewsByTitle = {}) {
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
        existingByTitle.get(nb.title) ||
        (nb.wereadUrl && existingByUrl.get(nb.wereadUrl.trim())) ||
        existingByNormTitle.get(normalizeForDedup(nb.title));

      if (exist) {
        if (nb.title && nb.title !== exist.title) existingByTitle.set(nb.title, exist);
        const isMod = modifiedBooks.includes(exist.title) || (exist.origTitle && modifiedBooks.includes(exist.origTitle));
        let changed = false;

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

        if (nb.importedWords !== undefined && nb.importedWords !== "") {
          bookEdits[exist.title] = bookEdits[exist.title] || { words: "", douban: "", myScore: "" };
          if (bookEdits[exist.title].words === "" || bookEdits[exist.title].words === undefined) {
            bookEdits[exist.title].words = nb.importedWords;
            changed = true;
          }
        }

        if (exist.status === "读完") {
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

        const revText = (bookReviewsByTitle && bookReviewsByTitle[nb.title]) ? String(bookReviewsByTitle[nb.title]).trim() : "";
        if (revText) {
          bookEdits[exist.title] = bookEdits[exist.title] || { words: "", douban: "", myScore: "" };
          if (!(bookEdits[exist.title].review || "").trim()) {
            bookEdits[exist.title].review = revText;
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
        const revText = (bookReviewsByTitle && bookReviewsByTitle[nb.title]) ? String(bookReviewsByTitle[nb.title]).trim() : "";
        if (revText) {
          bookEdits[cleanBook.title] = bookEdits[cleanBook.title] || { words: "", douban: "", myScore: "" };
          if (!(bookEdits[cleanBook.title].review || "").trim()) {
            bookEdits[cleanBook.title].review = revText;
          }
        }
        addedBookCount++;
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

    return {
      addedBookCount,
      enrichedBookCount,
      addedNoteCount,
      enrichedNoteCount,
      skippedDupNotes
    };
  }

  async function _callWeReadSyncApi({ token, apiKey }, payload, signal) {
    const headers = {
      "Content-Type": "application/json"
    };
    if (apiKey) headers["X-WeRead-Api-Key"] = apiKey;
    if (token) headers["X-Sync-Token"] = token;

    const res = await fetch("/api/weread-sync", {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal
    });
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
          ? `正在拉取全部有笔记的书单（将自动跳过断点已完成 ${checkpointSet.size} 本）...`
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
    const failedBooks = [];

    try {
      const nbRes = await _callWeReadSyncApi(
        creds,
        { action: "notebooks", days, keyword },
        _wereadSyncAbortController.signal
      );
      const bookList = Array.isArray(nbRes.books) ? nbRes.books : [];

      if (!bookList.length) {
        const emptyMsg = isAllMode
          ? "未拉取到任何有笔记的书籍"
          : (isKeywordSearch
            ? `未找到匹配「${keyword}」的有笔记书籍`
            : `最近 ${days} 天内没有有更新的笔记书籍`);
        if (isAllMode) clearWeReadFullSyncCheckpoint(true);
        _setSyncProgressUI({ running: false, visible: true, text: emptyMsg, percent: 100 });
        showToast(emptyMsg);
        return;
      }

      for (let i = 0; i < bookList.length; i++) {
        if (_wereadSyncCancelled) break;
        const nb = bookList[i];
        const bid = String(nb.bookId || "");

        if (isAllMode && bid && checkpointSet.has(bid)) {
          skippedCheckpointBooks++;
          const skipPct = 10 + Math.round(((i + 1) / bookList.length) * 86);
          _setSyncProgressUI({
            running: true,
            visible: true,
            text: `断点续传：跳过已完成 (${i + 1}/${bookList.length})：《${nb.title || bid}》`,
            percent: skipPct
          });
          continue;
        }

        const pct = 10 + Math.round((i / bookList.length) * 86);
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
            const merged = mergeIncrementalBooksAndNotes([bookObj], syncedNotes, reviewMap);
            totalAddedBooks += merged.addedBookCount;
            totalEnrichedBooks += merged.enrichedBookCount;
            totalAddedNotes += merged.addedNoteCount;
            totalEnrichedNotes += merged.enrichedNoteCount;
            totalSkippedDupNotes += merged.skippedDupNotes;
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

      if (processedBooks > 0) {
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
      }

      // 全量模式全部拉取完成且无中断/失败时，自动清除断点
      if (isAllMode && !_wereadSyncCancelled && failedBooks.length === 0) {
        clearWeReadFullSyncCheckpoint(true);
      } else if (isAllMode) {
        refreshFullSyncCheckpointUI();
      }

      const summaryParts = [];
      if (skippedCheckpointBooks > 0) summaryParts.push(`跳过断点已完成 ${skippedCheckpointBooks} 本`);
      summaryParts.push(`新增 ${totalAddedBooks} 本书`);
      if (totalEnrichedBooks > 0) summaryParts.push(`补全 ${totalEnrichedBooks} 本书`);
      summaryParts.push(`新增 ${totalAddedNotes} 条笔记`);
      if (totalEnrichedNotes > 0) summaryParts.push(`补全 ${totalEnrichedNotes} 条想法/章节`);
      if (totalSkippedDupNotes > 0) summaryParts.push(`跳过 ${totalSkippedDupNotes} 条重复`);
      if (skippedShortBooks > 0) summaryParts.push(`略过 ${skippedShortBooks} 本短时未读完`);
      if (failedBooks.length > 0) summaryParts.push(`${failedBooks.length} 本拉取失败（已保留断点可续传）`);

      const prefix = _wereadSyncCancelled
        ? (isAllMode ? "全量同步已暂停（断点已保存）" : "同步已手动停止")
        : (isAllMode ? "全量初始化完成" : "增量同步完成");
      const finalMsg = `${prefix}（本次处理 ${processedBooks}/${bookList.length} 本）：${summaryParts.join("，")}`;
      _setSyncProgressUI({ running: false, visible: true, text: finalMsg, percent: 100 });
      showToast(finalMsg);
    } catch (err) {
      if (_wereadSyncCancelled || (err && err.name === "AbortError")) {
        _setSyncProgressUI({ running: false, visible: true, text: "已停止增量同步", percent: 100 });
        showToast("已停止增量同步");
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
          createdAt: activeHighlight.createdAt || ""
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
          createdAt: activeThought.createdAt || ""
        });
      } else if (th) {
        rawItems.push({
          chapter: activeThought.chapter,
          quote: th,
          thought: "",
          createdAt: activeThought.createdAt || ""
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
        }
        if (!existing.chapter && item.chapter) existing.chapter = item.chapter;
        if (item.createdAt && (!existing.createdAt || existing.createdAt === todayStr)) {
          existing.createdAt = item.createdAt;
          existing.updatedAt = item.createdAt;
        }
        return;
      }
      const dateVal = item.createdAt || todayStr;
      const noteObj = {
        id: `wr_paste_${slug}_${dedupedNotes.length + 1}`,
        book: title,
        chapter: item.chapter || "",
        quote: item.quote,
        thought: item.thought || "",
        createdAt: dateVal,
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
    if (merged.enrichedNoteCount > 0) parts.push(`补全 ${merged.enrichedNoteCount} 条想法/章节`);
    if (merged.skippedDupNotes > 0) parts.push(`跳过 ${merged.skippedDupNotes} 条重复`);

    const msg = `✅ 已导入《${parsed.book.title}》：${parts.join("，")}`;
    if (statusEl) statusEl.textContent = msg;
    showToast(msg);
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
  window.restoreJsonBackupWithConfirm = restoreJsonBackupWithConfirm;

  window.refreshLocalDirBackupUI = refreshLocalDirBackupUI;
  window.bindLocalBackupDir = bindLocalBackupDir;
  window.backupToLocalDir = backupToLocalDir;
  window.listLocalDirBackups = listLocalDirBackups;
  window.restoreLocalDirBackupByIndex = restoreLocalDirBackupByIndex;

  window.onWeReadSyncRangeChange = onWeReadSyncRangeChange;
  window.runWeReadIncrementalSync = runWeReadIncrementalSync;
  window.cancelWeReadSync = cancelWeReadSync;
  window.mergeIncrementalBooksAndNotes = mergeIncrementalBooksAndNotes;

  window.parseWeReadNativeExportText = parseWeReadNativeExportText;
  window.pasteWeReadNotesFromClipboard = pasteWeReadNotesFromClipboard;
  window.clearPastedWeReadNotes = clearPastedWeReadNotes;
  window.importPastedWeReadNotes = importPastedWeReadNotes;

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => {
      syncSyncTokenToUI();
      refreshLocalDirBackupUI();
    });
  } else {
    syncSyncTokenToUI();
    refreshLocalDirBackupUI();
  }
})();
