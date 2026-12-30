// ==================== 私人云端 AI（Cloudflare Workers AI + Google AI Studio 免费接力池） ====================
// 安全约束：专属口令仅保存在独立 localStorage 键 `wr_cf_ai_access_key`，绝不写入 appPrefs 或任何导出的 .json 备份文件。
// 未解锁的公开访客不会看到任何云端 AI 入口，且后端 /api/ai 强制校验服务端 Secret，零额度泄露。

(function initCloudAiModule() {
  const ACCESS_KEY_STORAGE = "wr_cf_ai_access_key";
  const PROVIDER_PREF_STORAGE = "wr_cf_ai_provider_pref";
  const API_ENDPOINT = "/api/ai";

  const COMPASS_META = {
    N: { prefix: "⬆️ 溯源：", badge: "⬆️ 溯源", cls: "dir-n" },
    S: { prefix: "⬇️ 延伸：", badge: "⬇️ 延伸", cls: "dir-s" },
    W: { prefix: "⬅️ 类比：", badge: "⬅️ 类比", cls: "dir-w" },
    E: { prefix: "➡️ 碰撞：", badge: "➡️ 碰撞", cls: "dir-e" }
  };

  const NOTE_REL_META = {
    EVIDENCE: { prefix: "📊 论据：", badge: "📊 论据", cls: "rel-evidence" },
    CRITIQUE: { prefix: "⚡ 批判：", badge: "⚡ 批判", cls: "rel-critique" },
    SPARK: { prefix: "💡 灵感：", badge: "💡 灵感", cls: "rel-spark" }
  };

  const state = {
    verifiedText: "",
    busy: {
      editorZettels: false,
      recNotes: false,
      recZettels: false,
      attachNote: false,
      deckCardId: ""
    },
    cache: {
      editorZettels: null,
      recNotes: null,
      recZettels: null,
      attachByNote: new Map(),
      deckByCard: new Map()
    },
    errors: {
      editorZettels: "",
      recModal: "",
      attachNote: "",
      deckByCard: new Map()
    },
    batch: {
      running: false,
      stopRequested: false,
      task: "",
      done: 0,
      total: 0,
      statusText: "",
      lastModel: "",
      lastTagNotesUndo: [] // [{ id, prevEdit }] 仅保留最近一次批量书摘打标用于一键撤销
    }
  };

  const esc = (s) => (typeof escapeHtml === "function" ? escapeHtml(s) : String(s || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])));
  const eAttr = (s) => (typeof escAttr === "function" ? escAttr(s) : encodeURIComponent(String(s || "")));

  // ==================== 隐形标签规范化与哈希工具 ====================
  function parseTagListInput(raw, maxItems = 10) {
    const parts = String(raw || "")
      .split(/[,，、;；\n]+/)
      .map((s) => s.replace(/^#+/, "").trim())
      .filter((s) => s.length >= 2);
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

  function mergeUniqueTerms(baseArr, addArr, maxItems = 12) {
    return parseTagListInput([...(Array.isArray(baseArr) ? baseArr : []), ...(Array.isArray(addArr) ? addArr : [])].join(","), maxItems);
  }

  function simpleHash(str) {
    let h = 2166136261;
    const s = String(str || "");
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36) + "_" + s.length;
  }

  function getZettelMetaHash(z) {
    return simpleHash(`${z?.title || ""}|${z?.body || ""}`);
  }

  function getCloudAiKey() {
    try { return (window.localStorage.getItem(ACCESS_KEY_STORAGE) || "").trim(); } catch { return ""; }
  }

  function hasCloudAiKey() {
    return getCloudAiKey().length > 0;
  }

  function setCloudAiKey(val) {
    const clean = String(val || "").trim();
    try {
      if (clean) window.localStorage.setItem(ACCESS_KEY_STORAGE, clean);
      else window.localStorage.removeItem(ACCESS_KEY_STORAGE);
    } catch {}
  }

  function getCloudAiProviderPref() {
    try {
      const v = (window.localStorage.getItem(PROVIDER_PREF_STORAGE) || "auto").trim();
      return ["auto", "cf_only", "gemini_first"].includes(v) ? v : "auto";
    } catch {
      return "auto";
    }
  }

  function setCloudAiProviderPref(val) {
    const v = ["auto", "cf_only", "gemini_first"].includes(val) ? val : "auto";
    try { window.localStorage.setItem(PROVIDER_PREF_STORAGE, v); } catch {}
    refreshCloudAiSettingsUI();
  }

  function maskKey(k) {
    if (!k) return "";
    if (k.length <= 6) return "••••••";
    return `${k.slice(0, 2)}••••${k.slice(-2)}`;
  }

  async function callCloudAiApi(payload, timeoutMs = 28000) {
    const key = getCloudAiKey();
    if (!key) throw new Error("尚未填写私人云端 AI 专属口令");
    const res = await fetch(API_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key}`
      },
      body: JSON.stringify({ providerPref: getCloudAiProviderPref(), ...payload }),
      signal: AbortSignal.timeout(timeoutMs)
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data || !data.ok) {
      const msg = (data && data.error) || `请求失败（HTTP ${res.status}）`;
      throw new Error(msg);
    }
    return data;
  }

  // ==================== 统计 5 项增量任务待处理数量 ====================
  function getPendingBatchQueues() {
    const allNotes = Array.isArray(typeof notes !== "undefined" ? notes : null) ? notes : [];
    const edits = typeof noteEdits !== "undefined" && noteEdits ? noteEdits : {};
    const allZettels = Array.isArray(typeof zettelCards !== "undefined" ? zettelCards : null) ? zettelCards : [];
    const allBooks = Array.isArray(typeof books !== "undefined" ? books : null) ? books : [];

    const thoughtOnly = Boolean(document.getElementById("batchNotesThoughtOnly")?.checked);
    const pendingNotes = allNotes.filter((n) => {
      if (!n || !n.id) return false;
      const e = edits[n.id];
      const hasTags = Array.isArray(e?.tags) && e.tags.length > 0;
      const hasHidden = (Array.isArray(e?.aiDomains) && e.aiDomains.length > 0) || (Array.isArray(e?.aiKeywords) && e.aiKeywords.length > 0);
      // 已经由 AI 标注过，或用户既手动打过标又已有隐形语义词则跳过
      if (e?.aiTaggedAt || (hasTags && hasHidden)) return false;
      // 跳过纯已静默的随记
      if (typeof isNoteMuted === "function" && isNoteMuted(n.id)) return false;
      if (thoughtOnly) {
        const hasThought = Boolean((n.thought && n.thought.trim()) || (e?.extra && e.extra.trim()));
        if (!hasThought) return false;
      }
      return true;
    });

    const pendingZettelTags = allZettels.filter((z) => {
      if (!z || !z.id) return false;
      const hasHidden = (Array.isArray(z.aiDomains) && z.aiDomains.length > 0) || (Array.isArray(z.aiKeywords) && z.aiKeywords.length > 0);
      const hasTags = Array.isArray(z.tags) && z.tags.length > 0;
      const hashSame = z.aiMetaHash === getZettelMetaHash(z);
      return !(hashSame && hasHidden && hasTags);
    });

    const pendingZettelKinds = allZettels.filter((z) => z && z.id && !z.aiKindChecked);

    const pendingBooks = allBooks.filter((b) => {
      if (!b || !b.title) return false;
      if (typeof isDropped === "function" && isDropped(b)) return false;
      return !String(b.category || "").trim() || !String(b.aiSummary || "").trim();
    });

    // 按书统计划线数，挑选已读完或划线 >= 15 条且缺摘要（或新增划线 >= 10 条）的书籍
    const notesByBook = new Map();
    allNotes.forEach((n) => {
      if (!n || !n.book) return;
      if (typeof isNoteMuted === "function" && isNoteMuted(n.id)) return;
      if (!notesByBook.has(n.book)) notesByBook.set(n.book, []);
      notesByBook.get(n.book).push(n);
    });
    const pendingDigests = allBooks.filter((b) => {
      if (!b || !b.title) return false;
      if (typeof isDropped === "function" && isDropped(b)) return false;
      const bNotes = notesByBook.get(b.title) || [];
      const isFinished = typeof isBookFinished === "function" ? isBookFinished(b) : (Number(b.progress) >= 99 || Boolean(b.finishDate));
      if (!isFinished && bNotes.length < 15) return false;
      if (bNotes.length < 3) return false;
      if (!b.aiDigest || !b.aiDigest.summary) return true;
      return (bNotes.length - Number(b.aiDigest.noteCount || 0)) >= 10;
    });

    return {
      allNotesCount: allNotes.length,
      allZettelsCount: allZettels.length,
      allBooksCount: allBooks.length,
      pendingNotes,
      pendingZettelTags,
      pendingZettelKinds,
      pendingBooks,
      pendingDigests,
      notesByBook
    };
  }

  // ==================== 设置页：口令管理 + 5 项增量预标注台 ====================
  function refreshCloudAiSettingsUI() {
    const key = getCloudAiKey();
    const badge = document.getElementById("cloudAiStatusBadge");
    const input = document.getElementById("cloudAiAccessKeyInput");
    const detail = document.getElementById("cloudAiStatusDetail");
    const clearBtn = document.getElementById("cloudAiClearBtn");
    const workbench = document.getElementById("cloudAiBatchWorkbench");
    const prefSel = document.getElementById("cloudAiProviderPrefSelect");

    if (badge) {
      badge.textContent = key ? "已解锁（仅本人）" : "未解锁";
      badge.className = `ai-status-pill ${key ? "ready" : "off"}`;
    }
    if (input) {
      input.value = "";
      input.placeholder = key ? `已保存口令（${maskKey(key)}），留空不变或输入新口令替换` : "输入你在 Cloudflare 配置的 AI_ACCESS_KEY";
    }
    if (clearBtn) clearBtn.classList.toggle("hidden", !key);
    if (prefSel) prefSel.value = getCloudAiProviderPref();

    if (detail) {
      if (state.verifiedText) {
        detail.textContent = state.verifiedText;
      } else if (key) {
        detail.textContent = "已解锁双云私人 AI（Cloudflare + Google AI Studio 备用池）：4 处实时入口均按需点击触发，下方可一键做增量离线预标注（已处理自动跳过，全部可随 .json 备份）。";
      } else {
        detail.textContent = "公开访客默认看不到任何云端 AI 按钮。仅本人在 Cloudflare Pages 配置 AI_ACCESS_KEY（及可选 GEMINI_API_KEY）并在此填一次口令后解锁。";
      }
    }

    if (workbench) {
      workbench.classList.toggle("hidden", !key);
      if (key) renderBatchWorkbench();
    }
  }

  function renderBatchWorkbench() {
    const listEl = document.getElementById("cloudAiBatchList");
    const progEl = document.getElementById("cloudAiBatchProgress");
    if (!listEl) return;

    const q = getPendingBatchQueues();
    const b = state.batch;

    if (progEl) {
      if (b.running || b.statusText) {
        const pct = b.total > 0 ? Math.min(100, Math.round((b.done / b.total) * 100)) : 0;
        progEl.classList.remove("hidden");
        progEl.innerHTML = `
          <div class="between" style="gap:6px;margin-bottom:4px;">
            <span style="font-size:11.5px;font-weight:700;color:#0369a1;">${esc(b.statusText || "处理中…")}</span>
            ${b.running ? `<button type="button" class="ghost" style="padding:2px 8px;font-size:11px;color:#b45309;" onclick="stopCloudAiBatch()">⏹ 暂停</button>` : ""}
          </div>
          ${b.total > 0 ? `<div class="ai-sem-progress-track"><div class="ai-sem-progress-fill" style="width:${pct}%;"></div></div>` : ""}
          ${b.lastModel ? `<div class="muted" style="font-size:10.5px;margin-top:3px;">当前通道：${esc(b.lastModel)} · 每批实时落盘，暂停不丢进度</div>` : ""}
        `;
      } else {
        progEl.classList.add("hidden");
        progEl.replaceChildren();
      }
    }

    const undoHtml = b.lastTagNotesUndo.length && !b.running
      ? `<button type="button" class="ghost" style="padding:2px 7px;font-size:11px;color:#b45309;" onclick="undoLastBatchTagNotes()">↩ 撤销刚标的 ${b.lastTagNotesUndo.length} 条</button>`
      : "";

    const rows = [
      {
        task: "tag_notes",
        title: "① 书摘分流打标 + 隐形领域/概念词",
        sub: `待处理 ${q.pendingNotes.length} 条（跳过已标与手动改过；不污染界面，自动同步给永久卡）`,
        count: q.pendingNotes.length,
        extra: undoHtml
      },
      {
        task: "tag_zettels",
        title: "② 永久卡主题词规范 + 隐形领域/概念词",
        sub: `待处理 ${q.pendingZettelTags.length} / ${q.allZettelsCount} 张（保留已有标签，仅补缺失与隐性概念词）`,
        count: q.pendingZettelTags.length
      },
      {
        task: "audit_zettel_kinds",
        title: "③ 永久卡体检（💡观点卡 vs 📘概念卡）",
        sub: `待体检 ${q.pendingZettelKinds.length} / ${q.allZettelsCount} 张（自动识别纯概念/模型定义）`,
        count: q.pendingZettelKinds.length
      },
      {
        task: "enrich_books",
        title: "④ 书架书籍补全学科分类 & 一句话主旨",
        sub: `待补全 ${q.pendingBooks.length} / ${q.allBooksCount} 本（强化跨学科碰撞与年报精度）`,
        count: q.pendingBooks.length
      },
      {
        task: "digest_book",
        title: "⑤ 单书全书划线脉络摘要",
        sub: `待生成 ${q.pendingDigests.length} 本（仅高划线/读完书，存入单书详情，绝不覆盖手写书评）`,
        count: q.pendingDigests.length
      }
    ];

    listEl.innerHTML = rows.map((r) => `
      <div class="cloud-ai-batch-row">
        <div class="cloud-ai-batch-info">
          <div class="cloud-ai-batch-title">${r.title}</div>
          <div class="cloud-ai-batch-sub">${r.sub}</div>
        </div>
        <div class="row" style="gap:4px;flex-shrink:0;">
          ${r.extra || ""}
          <button type="button" class="secondary cloud-ai-batch-btn" onclick="startCloudAiBatch('${r.task}')" ${b.running || r.count === 0 ? "disabled" : ""}>
            ${r.count === 0 ? "✅ 已全量完成" : (b.running && b.task === r.task ? "运行中…" : `▶ 增补 (${r.count})`)}
          </button>
        </div>
      </div>
    `).join("");
  }

  function stopCloudAiBatch() {
    if (!state.batch.running) return;
    state.batch.stopRequested = true;
    state.batch.statusText = "正在等待本批写盘后暂停…";
    renderBatchWorkbench();
  }

  function undoLastBatchTagNotes() {
    if (!state.batch.lastTagNotesUndo.length || typeof noteEdits === "undefined") return;
    const undoList = state.batch.lastTagNotesUndo;
    undoList.forEach(({ id, prevEdit }) => {
      if (prevEdit === null) delete noteEdits[id];
      else noteEdits[id] = prevEdit;
    });
    state.batch.lastTagNotesUndo = [];
    if (typeof saveNoteEditsOnly === "function") saveNoteEditsOnly();
    if (typeof renderReviewPoolKpi === "function") renderReviewPoolKpi();
    if (typeof renderVault === "function") renderVault();
    renderBatchWorkbench();
    if (typeof showToast === "function") showToast(`↩ 已撤销刚标注的 ${undoList.length} 条书摘`);
  }

  function collectExistingDomains() {
    const counts = new Map();
    const bump = (arr) => {
      if (!Array.isArray(arr)) return;
      arr.forEach((d) => {
        const s = String(d || "").trim();
        if (s) counts.set(s, (counts.get(s) || 0) + 1);
      });
    };
    if (typeof noteEdits !== "undefined" && noteEdits) {
      Object.values(noteEdits).forEach((e) => bump(e?.aiDomains));
    }
    if (typeof zettelCards !== "undefined" && Array.isArray(zettelCards)) {
      zettelCards.forEach((z) => bump(z?.aiDomains));
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 30).map((x) => x[0]);
  }

  function collectExistingZettelTags() {
    const counts = new Map();
    if (typeof zettelCards !== "undefined" && Array.isArray(zettelCards)) {
      zettelCards.forEach((z) => {
        (z?.tags || []).forEach((t) => {
          const s = String(t || "").trim();
          if (s) counts.set(s, (counts.get(s) || 0) + 1);
        });
      });
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 35).map((x) => x[0]);
  }

  async function sleepMs(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  // 批处理专用带自动退避重试的调用器（遇到限流/抖动/单模型慢自动等 2.5s / 6s 重试，不轻易中断）
  async function callBatchWithRetry(payload, label) {
    const retryDelays = [2500, 6000];
    let lastErr = null;
    for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
      if (state.batch.stopRequested) throw new Error("USER_STOPPED");
      try {
        return await callCloudAiApi(payload, 55000);
      } catch (err) {
        lastErr = err;
        const msg = err?.message || "网络超时";
        // 鉴权/日上限/未配置属于确定性错误，立刻停下不白等
        if (/口令无效|软上限|未配置|锁定|401/.test(msg)) throw err;
        if (attempt < retryDelays.length) {
          const waitSec = (retryDelays[attempt] / 1000).toFixed(1);
          state.batch.statusText = `⏳ ${label}遇到波动（${msg.slice(0, 26)}），${waitSec}s 后自动重试 (${attempt + 1}/${retryDelays.length})…`;
          renderBatchWorkbench();
          await sleepMs(retryDelays[attempt]);
        }
      }
    }
    throw lastErr || new Error("本批多次重试仍失败");
  }

  async function startCloudAiBatch(task) {
    if (!hasCloudAiKey() || state.batch.running) return;
    const q = getPendingBatchQueues();
    const b = state.batch;
    b.running = true;
    b.stopRequested = false;
    b.task = task;
    b.done = 0;
    b.lastModel = "";

    const stamp = typeof nowStamp === "function" ? nowStamp() : new Date().toISOString();
    let updatedTotal = 0;
    let consecutiveFails = 0;
    let skippedBatches = 0;

    try {
      if (task === "tag_notes") {
        const list = q.pendingNotes;
        b.total = list.length;
        b.lastTagNotesUndo = [];
        const allowedTags = typeof getVisiblePurposeTags === "function"
          ? getVisiblePurposeTags().map((t) => t.name).filter(Boolean)
          : ["洞察/观点", "方法/实践", "知识/事实", "金句/文采", "阅读随记"];
        const BATCH_SIZE = 10;

        for (let i = 0; i < list.length; i += BATCH_SIZE) {
          if (b.stopRequested) break;
          const chunk = list.slice(i, i + BATCH_SIZE);
          b.statusText = `① 正在增量标注书摘 ${b.done}/${b.total}…`;
          renderBatchWorkbench();
          let data;
          try {
            data = await callBatchWithRetry({
              action: "batch",
              task: "tag_notes",
              payload: {
                allowedTags,
                existingDomains: collectExistingDomains(),
                items: chunk.map((n) => ({
                  id: n.id,
                  book: n.book || "",
                  quote: n.quote || "",
                  thought: n.thought || ""
                }))
              }
            }, "书摘标注");
            consecutiveFails = 0;
          } catch (err) {
            if (err?.message === "USER_STOPPED") break;
            if (/口令无效|软上限|未配置|锁定|401/.test(err?.message || "")) throw err;
            consecutiveFails++;
            skippedBatches++;
            if (consecutiveFails >= 3) throw err;
            b.done = Math.min(b.total, i + chunk.length);
            renderBatchWorkbench();
            await sleepMs(1500);
            continue;
          }

          b.lastModel = `${data.provider === "gemini" ? "Google AI Studio" : "Cloudflare"} · ${data.model}`;
          const resMap = new Map((data.results || []).map((r) => [r.id, r]));
          chunk.forEach((n) => {
            const r = resMap.get(n.id);
            if (!r) return;
            const prev = noteEdits[n.id] ? structuredClone(noteEdits[n.id]) : null;
            b.lastTagNotesUndo.push({ id: n.id, prevEdit: prev });
            const cur = noteEdits[n.id] || { tags: [], extra: "" };
            if (!Array.isArray(cur.tags) || cur.tags.length === 0) {
              cur.tags = r.tag ? [r.tag] : [];
              cur.aiTaggedAuto = true;
            }
            cur.aiDomains = mergeUniqueTerms(cur.aiDomains, r.domains, 4);
            cur.aiKeywords = mergeUniqueTerms(cur.aiKeywords, r.keywords, 6);
            cur.aiTaggedAt = stamp;
            noteEdits[n.id] = cur;
            updatedTotal++;
          });
          b.done = Math.min(b.total, i + chunk.length);
          if (typeof saveNoteEditsOnly === "function") saveNoteEditsOnly();
          renderBatchWorkbench();
          if (i + BATCH_SIZE < list.length && !b.stopRequested) await sleepMs(800);
        }
      } else if (task === "tag_zettels") {
        const list = q.pendingZettelTags;
        b.total = list.length;
        const BATCH_SIZE = 8;

        for (let i = 0; i < list.length; i += BATCH_SIZE) {
          if (b.stopRequested) break;
          const chunk = list.slice(i, i + BATCH_SIZE);
          b.statusText = `② 正在为永久卡补齐主题与隐性概念词 ${b.done}/${b.total}…`;
          renderBatchWorkbench();
          const data = await callBatchWithRetry({
            action: "batch",
            task: "tag_zettels",
            payload: {
              existingTags: collectExistingZettelTags(),
              existingDomains: collectExistingDomains(),
              items: chunk.map((z) => ({
                id: z.id,
                code: z.code || "",
                title: z.title || "",
                body: z.body || "",
                tags: z.tags || []
              }))
            }
          }, "永久卡标注");

          b.lastModel = `${data.provider === "gemini" ? "Google AI Studio" : "Cloudflare"} · ${data.model}`;
          const resMap = new Map((data.results || []).map((r) => [r.id, r]));
          chunk.forEach((z) => {
            const r = resMap.get(z.id);
            if (!r) return;
            if ((!Array.isArray(z.tags) || z.tags.length === 0) && Array.isArray(r.tags) && r.tags.length) {
              z.tags = r.tags.slice(0, 3);
            }
            z.aiDomains = mergeUniqueTerms(z.aiDomains, r.domains, 5);
            z.aiKeywords = mergeUniqueTerms(z.aiKeywords, r.keywords, 8);
            z.aiMetaHash = getZettelMetaHash(z);
            z.updatedAt = stamp;
            updatedTotal++;
          });
          b.done = Math.min(b.total, i + chunk.length);
          if (typeof saveZettelsOnly === "function") saveZettelsOnly();
          renderBatchWorkbench();
          if (i + BATCH_SIZE < list.length && !b.stopRequested) await sleepMs(800);
        }
      } else if (task === "audit_zettel_kinds") {
        const list = q.pendingZettelKinds;
        b.total = list.length;
        const BATCH_SIZE = 12;
        let promotedConcepts = 0;

        for (let i = 0; i < list.length; i += BATCH_SIZE) {
          if (b.stopRequested) break;
          const chunk = list.slice(i, i + BATCH_SIZE);
          b.statusText = `③ 正在体检观点卡/概念卡 ${b.done}/${b.total}…`;
          renderBatchWorkbench();
          const data = await callBatchWithRetry({
            action: "batch",
            task: "audit_zettel_kinds",
            payload: {
              items: chunk.map((z) => ({
                id: z.id,
                code: z.code || "",
                title: z.title || "",
                body: z.body || ""
              }))
            }
          }, "卡片类型体检");

          b.lastModel = `${data.provider === "gemini" ? "Google AI Studio" : "Cloudflare"} · ${data.model}`;
          const resMap = new Map((data.results || []).map((r) => [r.id, r]));
          chunk.forEach((z) => {
            const r = resMap.get(z.id);
            if (r) {
              if (r.kind === "concept" && z.cardKind !== "concept") {
                z.cardKind = "concept";
                promotedConcepts++;
              }
              z.aiKindChecked = true;
              z.updatedAt = stamp;
              updatedTotal++;
            }
          });
          b.done = Math.min(b.total, i + chunk.length);
          if (typeof saveZettelsOnly === "function") saveZettelsOnly();
          renderBatchWorkbench();
          if (i + BATCH_SIZE < list.length && !b.stopRequested) await sleepMs(800);
        }
        b.statusText = `✅ 体检完成：共核验 ${updatedTotal} 张，识别并转为 📘 概念卡 ${promotedConcepts} 张`;
      } else if (task === "enrich_books") {
        const list = q.pendingBooks;
        b.total = list.length;
        const BATCH_SIZE = 10;

        for (let i = 0; i < list.length; i += BATCH_SIZE) {
          if (b.stopRequested) break;
          const chunk = list.slice(i, i + BATCH_SIZE);
          b.statusText = `④ 正在补全书架学科与主旨 ${b.done}/${b.total}…`;
          renderBatchWorkbench();
          const data = await callBatchWithRetry({
            action: "batch",
            task: "enrich_books",
            payload: {
              items: chunk.map((bk) => ({
                id: bk.title,
                title: bk.title,
                author: bk.author || "",
                category: bk.category || ""
              }))
            }
          }, "书架补全");

          b.lastModel = `${data.provider === "gemini" ? "Google AI Studio" : "Cloudflare"} · ${data.model}`;
          const resMap = new Map((data.results || []).map((r) => [r.id, r]));
          chunk.forEach((bk) => {
            const r = resMap.get(bk.title);
            if (!r) return;
            if (!String(bk.category || "").trim() && r.category) bk.category = r.category;
            if (!String(bk.aiSummary || "").trim() && r.summary) bk.aiSummary = r.summary;
            bk.updatedAt = stamp;
            updatedTotal++;
          });
          b.done = Math.min(b.total, i + chunk.length);
          if (typeof saveBooksOnly === "function") saveBooksOnly();
          else if (typeof saveAll === "function") saveAll();
          renderBatchWorkbench();
          if (i + BATCH_SIZE < list.length && !b.stopRequested) await sleepMs(800);
        }
      } else if (task === "digest_book") {
        const list = q.pendingDigests;
        b.total = list.length;
        for (let i = 0; i < list.length; i++) {
          if (b.stopRequested) break;
          const bk = list[i];
          const bNotes = q.notesByBook.get(bk.title) || [];
          const ranked = [...bNotes].sort((a, c) => ((c.thought ? 2 : 0) - (a.thought ? 2 : 0)) || ((c.quote?.length || 0) - (a.quote?.length || 0)));
          b.statusText = `⑤ 正在生成《${bk.title.slice(0, 14)}》全书脉络 ${i + 1}/${b.total}…`;
          renderBatchWorkbench();
          const data = await callBatchWithRetry({
            action: "batch",
            task: "digest_book",
            payload: {
              book: { title: bk.title, author: bk.author || "" },
              notes: ranked.slice(0, 28).map((n) => ({ quote: n.quote || "", thought: n.thought || "" }))
            }
          }, `《${bk.title.slice(0, 10)}》脉络`);

          b.lastModel = `${data.provider === "gemini" ? "Google AI Studio" : "Cloudflare"} · ${data.model}`;
          if (data.results && data.results.summary) {
            bk.aiDigest = {
              summary: data.results.summary,
              topics: data.results.topics || [],
              domains: data.results.domains || [],
              noteCount: bNotes.length,
              updatedAt: stamp
            };
            bk.updatedAt = stamp;
            updatedTotal++;
          }
          b.done = i + 1;
          if (typeof saveBooksOnly === "function") saveBooksOnly();
          else if (typeof saveAll === "function") saveAll();
          renderBatchWorkbench();
          if (i + 1 < list.length && !b.stopRequested) await sleepMs(800);
        }
      }

      if (b.stopRequested) {
        b.statusText = `⏸️ 已暂停（已实时落盘 ${updatedTotal} 项，下次点击可断点续跑）`;
      } else if (task !== "audit_zettel_kinds") {
        b.statusText = `✅ 增量增补完成：本次写入 ${updatedTotal} 项${skippedBatches ? `（跳过 ${skippedBatches} 个异常小批，再点一次即可补漏）` : ""}（已保存，支持 .json 备份）`;
      }
      if (typeof refreshAllCardViews === "function") refreshAllCardViews();
      if (typeof renderReviewPoolKpi === "function") renderReviewPoolKpi();
      if (typeof renderShelf === "function") renderShelf();
    } catch (err) {
      if (err?.message === "USER_STOPPED") {
        b.statusText = `⏸️ 已暂停（已实时落盘 ${updatedTotal} 项，下次点击可断点续跑）`;
      } else {
        b.statusText = `⚠️ 中断（已保存前 ${updatedTotal} 项）：${err?.message || "请求失败"}`;
      }
    } finally {
      b.running = false;
      b.stopRequested = false;
      renderBatchWorkbench();
    }
  }

  function refreshAllCloudAiSurfaces() {
    refreshCloudAiSettingsUI();
    renderCloudAiEditorBar();
    renderCloudAiRecBar();
    renderCloudAiAttachBar();
    if (typeof renderCurrentCardPreview === "function" && !document.getElementById("graphPreviewModal")?.classList.contains("hidden")) {
      renderCurrentCardPreview();
    }
  }

  async function saveAndTestCloudAiKey() {
    const input = document.getElementById("cloudAiAccessKeyInput");
    const btn = document.getElementById("cloudAiSaveTestBtn");
    const typed = (input?.value || "").trim();
    const keyToUse = typed || getCloudAiKey();
    if (!keyToUse) {
      if (typeof showToast === "function") showToast("请先输入你的专属口令 AI_ACCESS_KEY");
      return;
    }
    if (typed) setCloudAiKey(typed);
    if (btn) {
      btn.disabled = true;
      btn.textContent = "验证中…";
    }
    try {
      const data = await callCloudAiApi({ action: "ping" });
      state.verifiedText = data.message || "验证通过 · 云端 AI 已就绪";
      if (typeof showToast === "function") showToast(`✅ ${state.verifiedText}`);
      refreshAllCloudAiSurfaces();
    } catch (err) {
      const msg = err && err.message ? err.message : "验证失败";
      state.verifiedText = `❌ ${msg}`;
      if (typed && msg.includes("口令无效")) setCloudAiKey("");
      if (typeof showToast === "function") showToast(`❌ ${msg}`);
      refreshAllCloudAiSurfaces();
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = "🔐 保存并验证连接";
      }
    }
  }

  function clearCloudAiKey() {
    setCloudAiKey("");
    state.verifiedText = "";
    state.cache.editorZettels = null;
    state.cache.recNotes = null;
    state.cache.recZettels = null;
    state.cache.attachByNote.clear();
    state.cache.deckByCard.clear();
    refreshAllCloudAiSurfaces();
    if (typeof showToast === "function") showToast("已清除本机云端 AI 口令，已恢复公开访客视图");
  }

  // ==================== 候选池快速初筛（全面融合隐形领域与隐性概念词） ====================
  function buildZettelSourceFromEditor() {
    return {
      id: typeof editingZettelId !== "undefined" ? editingZettelId : "",
      title: (document.getElementById("zettelTitleInput")?.value || "").trim(),
      body: (document.getElementById("zettelBodyInput")?.value || "").trim(),
      book: (document.getElementById("zettelSourceBookInput")?.value || "").trim(),
      tags: Array.isArray(typeof draftZettelTags !== "undefined" ? draftZettelTags : null) ? draftZettelTags : [],
      domains: parseTagListInput(document.getElementById("zettelAiDomainsInput")?.value || "", 8),
      keywords: parseTagListInput(document.getElementById("zettelAiKeywordsInput")?.value || "", 12)
    };
  }

  function buildEditorDraftSig(src) {
    return `${src.id}|${src.title}|${src.body.slice(0, 120)}|${(src.tags || []).join(",")}|${(src.domains || []).join(",")}`;
  }

  function selectCandidateZettels(excludeIds, sourceText = "", maxCount = 40, srcDomains = [], srcKeywords = []) {
    const all = (typeof zettelCards !== "undefined" && Array.isArray(zettelCards) ? zettelCards : [])
      .filter((z) => z && z.id && !excludeIds.has(z.id));
    if (all.length <= maxCount) {
      return all.map(serializeZettelCandidate);
    }
    const kws = typeof _extractChineseKeywords === "function" ? _extractChineseKeywords(sourceText) : [];
    const dSet = new Set((srcDomains || []).map((x) => String(x).toLowerCase()));
    const kSet = new Set((srcKeywords || []).map((x) => String(x).toLowerCase()));
    const scored = all.map((z) => {
      let s = 0;
      const txt = `${z.title || ""} ${z.body || ""} ${(z.tags || []).join(" ")} ${(z.aiDomains || []).join(" ")} ${(z.aiKeywords || []).join(" ")}`.toLowerCase();
      kws.forEach((k) => { if (txt.includes(k.toLowerCase())) s += 3; });
      (z.aiDomains || []).forEach((d) => { if (dSet.has(String(d).toLowerCase())) s += 7; });
      (z.aiKeywords || []).forEach((k) => { if (kSet.has(String(k).toLowerCase())) s += 9; });
      if (z.cardKind === "concept") s += 1;
      return { z, s };
    });
    scored.sort((a, b) => b.s - a.s);
    const top = scored.slice(0, Math.min(28, maxCount)).map((x) => x.z);
    const seen = new Set(top.map((z) => z.id));
    const recent = [...all]
      .sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")))
      .filter((z) => !seen.has(z.id))
      .slice(0, maxCount - top.length);
    return [...top, ...recent].map(serializeZettelCandidate);
  }

  function serializeZettelCandidate(z) {
    return {
      id: z.id,
      code: z.code || "",
      kind: z.cardKind === "concept" ? "concept" : "insight",
      title: String(z.title || "").slice(0, 64),
      body: String(z.body || "").slice(0, 120),
      book: String(z.sourceBook || "").slice(0, 32),
      tags: Array.isArray(z.tags) ? z.tags.slice(0, 4) : [],
      domains: Array.isArray(z.aiDomains) ? z.aiDomains.slice(0, 3) : [],
      keywords: Array.isArray(z.aiKeywords) ? z.aiKeywords.slice(0, 4) : []
    };
  }

  function selectCandidateNotesForEditor(maxCount = 30) {
    const edits = typeof noteEdits !== "undefined" && noteEdits ? noteEdits : {};
    const serializeNote = (n) => ({
      id: n.id,
      book: String(n.book || "").slice(0, 36),
      quote: String(n.quote || "").slice(0, 130),
      thought: String(n.thought || "").slice(0, 75),
      domains: Array.isArray(edits[n.id]?.aiDomains) ? edits[n.id].aiDomains.slice(0, 3) : []
    });
    if (typeof scoreNotesForZettelDraft === "function") {
      const scored = scoreNotesForZettelDraft();
      if (scored.length) return scored.slice(0, maxCount).map(({ note: n }) => serializeNote(n));
    }
    const excluded = new Set([
      ...(typeof draftZettelLinks !== "undefined" ? draftZettelLinks : []),
      ...(typeof draftZettelSourceNoteIds !== "undefined" ? draftZettelSourceNoteIds : [])
    ]);
    return (typeof notes !== "undefined" && Array.isArray(notes) ? notes : [])
      .filter((n) => n && !excluded.has(n.id) && !(typeof isNoteMuted === "function" && isNoteMuted(n.id)))
      .slice(0, maxCount)
      .map(serializeNote);
  }

  function formatProviderBadge(cached) {
    if (!cached) return "";
    const p = cached.provider === "gemini" ? "AI Studio" : "CF";
    return `${p} · ${cached.elapsedMs}ms · 今日 ${cached.usedToday}/${cached.dailyLimit}`;
  }

  // ==================== 位置 1：永久卡编辑器双链区 ====================
  function renderCloudAiEditorBar() {
    const box = document.getElementById("zettelEditorCloudAiBox");
    if (!box) return;
    if (!hasCloudAiKey()) {
      box.classList.add("hidden");
      box.replaceChildren();
      return;
    }

    const src = buildZettelSourceFromEditor();
    const curSig = buildEditorDraftSig(src);
    const cached = state.cache.editorZettels && state.cache.editorZettels.sig === curSig ? state.cache.editorZettels : null;
    const activeLinks = new Set(typeof draftZettelLinks !== "undefined" ? draftZettelLinks : []);
    const visibleMatches = cached
      ? cached.matches.filter((m) => !activeLinks.has(m.id)).map((m) => ({
          ...m,
          card: (zettelCards || []).find((z) => z.id === m.id)
        })).filter((m) => m.card)
      : [];

    box.classList.remove("hidden");
    const busy = state.busy.editorZettels;
    const err = state.errors.editorZettels;

    let bodyHtml = "";
    if (err) {
      bodyHtml = `<div class="cloud-ai-msg is-err">⚠️ ${esc(err)}</div>`;
    } else if (cached && !visibleMatches.length) {
      bodyHtml = `<div class="cloud-ai-msg">已完成分析（${cached.elapsedMs}ms），当前草稿暂无强关联的未链接旧卡。</div>`;
    } else if (visibleMatches.length) {
      bodyHtml = `
        <div class="cloud-ai-list">
          ${visibleMatches.map((m) => {
            const cm = COMPASS_META[m.dir] || COMPASS_META.W;
            const fullReason = `${cm.prefix}${m.reason}`;
            return `
              <div class="cloud-ai-item">
                <div class="cloud-ai-item-main" onclick="openCardPreview('zettel', '${eAttr(m.card.id)}', true)">
                  <div class="cloud-ai-item-top">
                    <span class="cloud-ai-dir ${cm.cls}">${cm.badge}</span>
                    <span class="cloud-ai-title">${m.card.cardKind === "concept" ? "📘" : "🧬"} ${esc(m.card.code)} ${esc(m.card.title || "未命名观点")}</span>
                    <span class="cloud-ai-score">${m.score}%</span>
                  </div>
                  <div class="cloud-ai-reason">${esc(m.reason)}</div>
                </div>
                <button type="button" class="unlinked-quick-btn cloud-ai-act-btn" onclick="addUnlinkedToZettelDraft('${eAttr(m.card.id)}', '${eAttr(fullReason)}'); renderCloudAiEditorBar();">＋ 关联</button>
              </div>
            `;
          }).join("")}
        </div>
      `;
    }

    const metaNote = cached ? `<span class="cloud-ai-meta">${esc(formatProviderBadge(cached))}</span>` : "";
    box.innerHTML = `
      <div class="cloud-ai-head">
        <button type="button" class="cloud-ai-trigger-btn" onclick="triggerCloudAiForEditorZettels(${cached ? "true" : "false"})" ${busy ? "disabled" : ""}>
          ${busy ? "⏳ 云端 AI 思考中…" : (cached ? "🔄 重新用云端 AI 匹配双链" : "☁️ 云端 AI 推荐双链与东西南北方位")}
        </button>
        ${metaNote}
      </div>
      ${bodyHtml}
    `;
  }

  async function triggerCloudAiForEditorZettels(force = false) {
    if (!hasCloudAiKey() || state.busy.editorZettels) return;
    const src = buildZettelSourceFromEditor();
    if (!src.title && !src.body) {
      if (typeof showToast === "function") showToast("请先写一句观点标题或正文，再点击云端 AI 匹配");
      return;
    }
    const sig = buildEditorDraftSig(src);
    if (!force && state.cache.editorZettels && state.cache.editorZettels.sig === sig) {
      renderCloudAiEditorBar();
      return;
    }
    const excludeIds = new Set(typeof draftZettelLinks !== "undefined" ? draftZettelLinks : []);
    if (src.id) excludeIds.add(src.id);
    const candidates = selectCandidateZettels(excludeIds, `${src.title} ${src.body} ${src.tags.join(" ")}`, 40, src.domains, src.keywords);
    if (!candidates.length) {
      if (typeof showToast === "function") showToast("当前没有可匹配的未关联永久卡");
      return;
    }

    state.busy.editorZettels = true;
    state.errors.editorZettels = "";
    renderCloudAiEditorBar();
    try {
      const data = await callCloudAiApi({
        action: "match",
        mode: "editor_zettels",
        source: src,
        candidates
      });
      state.cache.editorZettels = {
        sig,
        provider: data.provider,
        model: data.model,
        elapsedMs: data.elapsedMs || 0,
        usedToday: data.usedToday || 0,
        dailyLimit: data.dailyLimit || 500,
        matches: data.matches || []
      };
      if (typeof showToast === "function") {
        showToast(data.matches?.length ? `☁️ 云端 AI 找到 ${data.matches.length} 张强关联永久卡` : "☁️ 云端 AI 分析完成：暂未发现强关联旧卡");
      }
    } catch (err) {
      state.errors.editorZettels = err && err.message ? err.message : "请求失败";
    } finally {
      state.busy.editorZettels = false;
      renderCloudAiEditorBar();
    }
  }

  // ==================== 位置 2：「✨ 智能推荐（书摘/卡片）」弹窗 ====================
  function renderCloudAiRecBar() {
    const bar = document.getElementById("zettelRecCloudAiBar");
    if (!bar) return;
    if (!hasCloudAiKey()) {
      bar.classList.add("hidden");
      bar.replaceChildren();
      return;
    }

    const mode = typeof zettelRecMode !== "undefined" ? zettelRecMode : "notes";
    const isNotes = mode === "notes";
    const src = buildZettelSourceFromEditor();
    const curSig = buildEditorDraftSig(src);
    const cacheObj = isNotes ? state.cache.recNotes : state.cache.recZettels;
    const cached = cacheObj && cacheObj.sig === curSig ? cacheObj : null;
    const busy = isNotes ? state.busy.recNotes : state.busy.recZettels;
    const err = state.errors.recModal;

    bar.classList.remove("hidden");
    let resultHtml = "";

    if (err) {
      resultHtml = `<div class="cloud-ai-msg is-err">⚠️ ${esc(err)}</div>`;
    } else if (cached) {
      if (isNotes) {
        const excluded = new Set([
          ...(typeof draftZettelLinks !== "undefined" ? draftZettelLinks : []),
          ...(typeof draftZettelSourceNoteIds !== "undefined" ? draftZettelSourceNoteIds : [])
        ]);
        const hits = cached.matches
          .filter((m) => !excluded.has(m.id))
          .map((m) => ({ ...m, note: (notes || []).find((n) => n.id === m.id) }))
          .filter((m) => m.note);
        if (!hits.length) {
          resultHtml = `<div class="cloud-ai-msg">☁️ 云端 AI 精选完成（${cached.elapsedMs}ms），暂未发现新的强相关书摘。</div>`;
        } else {
          resultHtml = `
            <div class="cloud-ai-list">
              ${hits.map((m) => {
                const rm = NOTE_REL_META[m.rel] || NOTE_REL_META.EVIDENCE;
                const fullReason = `${rm.prefix}${m.reason}`;
                return `
                  <div class="cloud-ai-item">
                    <div class="cloud-ai-item-main">
                      <div class="cloud-ai-item-top">
                        <span class="cloud-ai-dir ${rm.cls}">${rm.badge}</span>
                        <span class="cloud-ai-title">📖 《${esc(m.note.book || "未命名书目")}》</span>
                        <span class="cloud-ai-score">${m.score}%</span>
                      </div>
                      <div class="cloud-ai-quote">${esc(String(m.note.quote || "").slice(0, 96))}</div>
                      <div class="cloud-ai-reason">✨ ${esc(m.reason)}</div>
                    </div>
                    <button type="button" class="unlinked-quick-btn cloud-ai-act-btn" onclick="addRecNoteAsLink('${eAttr(m.note.id)}', '${eAttr(fullReason)}'); renderCloudAiRecBar();">＋ 加入</button>
                  </div>
                `;
              }).join("")}
            </div>
          `;
        }
      } else {
        const excluded = new Set(typeof draftZettelLinks !== "undefined" ? draftZettelLinks : []);
        const hits = cached.matches
          .filter((m) => !excluded.has(m.id))
          .map((m) => ({ ...m, card: (zettelCards || []).find((z) => z.id === m.id) }))
          .filter((m) => m.card);
        if (!hits.length) {
          resultHtml = `<div class="cloud-ai-msg">☁️ 云端 AI 精选完成（${cached.elapsedMs}ms），暂未发现新的强相关永久卡。</div>`;
        } else {
          resultHtml = `
            <div class="cloud-ai-list">
              ${hits.map((m) => {
                const cm = COMPASS_META[m.dir] || COMPASS_META.W;
                const fullReason = `${cm.prefix}${m.reason}`;
                return `
                  <div class="cloud-ai-item">
                    <div class="cloud-ai-item-main">
                      <div class="cloud-ai-item-top">
                        <span class="cloud-ai-dir ${cm.cls}">${cm.badge}</span>
                        <span class="cloud-ai-title">${m.card.cardKind === "concept" ? "📘" : "🧬"} ${esc(m.card.code)} ${esc(m.card.title || "未命名观点")}</span>
                        <span class="cloud-ai-score">${m.score}%</span>
                      </div>
                      <div class="cloud-ai-reason">✨ ${esc(m.reason)}</div>
                    </div>
                    <button type="button" class="unlinked-quick-btn cloud-ai-act-btn" onclick="addRecZettelAsLink('${eAttr(m.card.id)}', '${eAttr(fullReason)}'); renderCloudAiRecBar();">＋ 建链</button>
                  </div>
                `;
              }).join("")}
            </div>
          `;
        }
      }
    }

    const metaNote = cached ? `<span class="cloud-ai-meta">${esc(formatProviderBadge(cached))}</span>` : "";
    bar.innerHTML = `
      <div class="cloud-ai-head">
        <button type="button" class="cloud-ai-trigger-btn" onclick="triggerCloudAiForRecModal(${cached ? "true" : "false"})" ${busy ? "disabled" : ""}>
          ${busy ? "⏳ 云端 AI 精选中…" : (isNotes ? "☁️ 云端 AI 精选最契合书摘" : "☁️ 云端 AI 精选永久卡与方位")}
        </button>
        ${metaNote}
      </div>
      ${resultHtml}
    `;
  }

  async function triggerCloudAiForRecModal(force = false) {
    if (!hasCloudAiKey()) return;
    const mode = typeof zettelRecMode !== "undefined" ? zettelRecMode : "notes";
    const isNotes = mode === "notes";
    if (isNotes ? state.busy.recNotes : state.busy.recZettels) return;

    const src = buildZettelSourceFromEditor();
    if (!src.title && !src.body) {
      if (typeof showToast === "function") showToast("请先写一句观点标题或正文，再点击云端 AI 精选");
      return;
    }
    const sig = buildEditorDraftSig(src);
    if (!force) {
      const existing = isNotes ? state.cache.recNotes : state.cache.recZettels;
      if (existing && existing.sig === sig) {
        renderCloudAiRecBar();
        return;
      }
    }

    let candidates = [];
    if (isNotes) {
      candidates = selectCandidateNotesForEditor(30);
    } else {
      const excludeIds = new Set(typeof draftZettelLinks !== "undefined" ? draftZettelLinks : []);
      if (src.id) excludeIds.add(src.id);
      candidates = selectCandidateZettels(excludeIds, `${src.title} ${src.body} ${src.tags.join(" ")}`, 40, src.domains, src.keywords);
    }
    if (!candidates.length) {
      if (typeof showToast === "function") showToast(isNotes ? "暂无可分析的候选书摘" : "暂无可分析的候选永久卡");
      return;
    }

    if (isNotes) state.busy.recNotes = true;
    else state.busy.recZettels = true;
    state.errors.recModal = "";
    renderCloudAiRecBar();
    try {
      const data = await callCloudAiApi({
        action: "match",
        mode: isNotes ? "editor_notes" : "editor_zettels",
        source: src,
        candidates
      });
      const recPack = {
        sig,
        provider: data.provider,
        model: data.model,
        elapsedMs: data.elapsedMs || 0,
        usedToday: data.usedToday || 0,
        dailyLimit: data.dailyLimit || 500,
        matches: data.matches || []
      };
      if (isNotes) state.cache.recNotes = recPack;
      else state.cache.recZettels = recPack;
    } catch (err) {
      state.errors.recModal = err && err.message ? err.message : "请求失败";
    } finally {
      if (isNotes) state.busy.recNotes = false;
      else state.busy.recZettels = false;
      renderCloudAiRecBar();
    }
  }

  // ==================== 位置 3：书摘「📎 挂入已有永久卡」弹窗 ====================
  function renderCloudAiAttachBar() {
    const bar = document.getElementById("attachCloudAiBar");
    if (!bar) return;
    const noteId = typeof attachingNoteId !== "undefined" ? attachingNoteId : "";
    if (!hasCloudAiKey() || !noteId) {
      bar.classList.add("hidden");
      bar.replaceChildren();
      return;
    }

    const cached = state.cache.attachByNote.get(noteId) || null;
    const busy = state.busy.attachNote;
    const err = state.errors.attachNote;

    bar.classList.remove("hidden");
    let bodyHtml = "";
    if (err) {
      bodyHtml = `<div class="cloud-ai-msg is-err">⚠️ ${esc(err)}</div>`;
    } else if (cached) {
      const hits = cached.matches
        .map((m) => ({ ...m, card: (zettelCards || []).find((z) => z.id === m.id) }))
        .filter((m) => m.card);
      if (!hits.length) {
        bodyHtml = `<div class="cloud-ai-msg">☁️ 云端 AI 分析完成（${cached.elapsedMs}ms）：暂无高度契合的旧卡，建议点左下角新建一张永久卡。</div>`;
      } else {
        bodyHtml = `
          <div class="cloud-ai-list">
            ${hits.map((m) => {
              const rm = NOTE_REL_META[m.rel] || NOTE_REL_META.EVIDENCE;
              const already = (m.card.sourceNoteIds || []).includes(noteId) || (m.card.links || []).includes(noteId);
              return `
                <div class="cloud-ai-item">
                  <div class="cloud-ai-item-main">
                    <div class="cloud-ai-item-top">
                      <span class="cloud-ai-dir ${rm.cls}">${rm.badge}</span>
                      <span class="cloud-ai-title">${m.card.cardKind === "concept" ? "📘" : "🧬"} ${esc(m.card.code)} ${esc(m.card.title || "未命名观点")}</span>
                      <span class="cloud-ai-score">${m.score}%</span>
                    </div>
                    <div class="cloud-ai-reason">✨ ${esc(m.reason)}</div>
                  </div>
                  <button type="button" class="unlinked-quick-btn cloud-ai-act-btn" onclick="applyCloudAiAttach('${eAttr(m.card.id)}', '${esc(m.rel)}', '${eAttr(m.reason)}')" ${already ? "disabled" : ""}>${already ? "已挂入" : "一键挂入"}</button>
                </div>
              `;
            }).join("")}
          </div>
        `;
      }
    }

    const metaNote = cached ? `<span class="cloud-ai-meta">${esc(formatProviderBadge(cached))}</span>` : "";
    bar.innerHTML = `
      <div class="cloud-ai-head">
        <button type="button" class="cloud-ai-trigger-btn" onclick="triggerCloudAiForAttachNote(${cached ? "true" : "false"})" ${busy ? "disabled" : ""}>
          ${busy ? "⏳ 云端 AI 分析该挂哪张卡…" : (cached ? "🔄 重新用云端 AI 推荐挂入" : "☁️ 云端 AI 帮选挂哪张永久卡")}
        </button>
        ${metaNote}
      </div>
      ${bodyHtml}
    `;
  }

  function applyCloudAiAttach(encodedZId, rel, encodedReason) {
    const zId = decodeURIComponent(encodedZId);
    const reason = decodeURIComponent(encodedReason || "");
    if (typeof toggleAttachNoteRel === "function" && rel) {
      if (typeof attachNoteSelectedRel === "undefined" || attachNoteSelectedRel !== rel) {
        toggleAttachNoteRel(rel);
      }
    }
    const commentEl = document.getElementById("attachNoteComment");
    if (commentEl && reason && !commentEl.value.trim()) {
      commentEl.value = reason;
    }
    if (typeof confirmAttachNoteToZettel === "function") {
      confirmAttachNoteToZettel(zId);
    }
  }

  async function triggerCloudAiForAttachNote(force = false) {
    const noteId = typeof attachingNoteId !== "undefined" ? attachingNoteId : "";
    if (!hasCloudAiKey() || !noteId || state.busy.attachNote) return;
    if (!force && state.cache.attachByNote.has(noteId)) {
      renderCloudAiAttachBar();
      return;
    }
    const n = (notes || []).find((x) => x.id === noteId);
    if (!n) return;
    const ne = typeof noteEdits !== "undefined" && noteEdits ? (noteEdits[n.id] || {}) : {};
    const extra = ne.extra ? String(ne.extra) : "";
    const candidates = selectCandidateZettels(new Set(), `${n.quote || ""} ${n.thought || ""} ${extra}`, 40, ne.aiDomains || [], ne.aiKeywords || []);
    if (!candidates.length) {
      if (typeof showToast === "function") showToast("还没有可挂入的永久卡");
      return;
    }

    state.busy.attachNote = true;
    state.errors.attachNote = "";
    renderCloudAiAttachBar();
    try {
      const data = await callCloudAiApi({
        action: "match",
        mode: "attach_note",
        source: {
          book: n.book || "",
          quote: n.quote || "",
          thought: n.thought || "",
          extra,
          domains: ne.aiDomains || []
        },
        candidates
      });
      state.cache.attachByNote.set(noteId, {
        provider: data.provider,
        model: data.model,
        elapsedMs: data.elapsedMs || 0,
        usedToday: data.usedToday || 0,
        dailyLimit: data.dailyLimit || 500,
        matches: data.matches || []
      });
    } catch (err) {
      state.errors.attachNote = err && err.message ? err.message : "请求失败";
    } finally {
      state.busy.attachNote = false;
      renderCloudAiAttachBar();
    }
  }

  // ==================== 位置 4：纸卡叠栈「🔍 发现潜在未链接关联」 ====================
  function getCloudAiDeckSectionHtml(card, paneIdx) {
    if (!hasCloudAiKey() || !card || !card.id) return "";
    const cached = state.cache.deckByCard.get(card.id) || null;
    const busy = state.busy.deckCardId === card.id;
    const err = state.errors.deckByCard.get(card.id) || "";
    const linked = new Set(card.links || []);
    const hits = cached
      ? cached.matches
          .filter((m) => !linked.has(m.id))
          .map((m) => ({ ...m, card: (zettelCards || []).find((z) => z.id === m.id) }))
          .filter((m) => m.card)
      : [];

    let bodyHtml = "";
    if (err) {
      bodyHtml = `<div class="cloud-ai-msg is-err">⚠️ ${esc(err)}</div>`;
    } else if (cached && !hits.length) {
      bodyHtml = `<div class="cloud-ai-msg">☁️ 云端 AI 分析完成（${cached.elapsedMs}ms），暂未发现新的强关联旧卡。</div>`;
    } else if (hits.length) {
      bodyHtml = `
        <div class="cloud-ai-list" style="margin-top:6px;">
          ${hits.map((m) => {
            const cm = COMPASS_META[m.dir] || COMPASS_META.W;
            const fullReason = `${cm.prefix}${m.reason}`;
            return `
              <div class="cloud-ai-item">
                <div class="cloud-ai-item-main" onclick="previewFlipFromPane(${paneIdx}, 'zettel', '${eAttr(m.card.id)}', '${m.dir}', '${eAttr(fullReason)}')">
                  <div class="cloud-ai-item-top">
                    <span class="cloud-ai-dir ${cm.cls}">${cm.badge}</span>
                    <span class="cloud-ai-title">${m.card.cardKind === "concept" ? "📘" : "🧬"} ${esc(m.card.code)} ${esc(m.card.title || "未命名观点")}</span>
                    <span class="cloud-ai-score">${m.score}%</span>
                  </div>
                  <div class="cloud-ai-reason">✨ ${esc(m.reason)}</div>
                </div>
                <button type="button" class="unlinked-quick-btn cloud-ai-act-btn" onclick="event.stopPropagation(); quickAddUnlinkedMention('${eAttr(card.id)}', '${eAttr(m.card.id)}', '${eAttr(fullReason)}', 'preview')">＋ 补链</button>
              </div>
            `;
          }).join("")}
        </div>
      `;
    }

    const metaNote = cached ? `<span class="cloud-ai-meta">${esc(formatProviderBadge(cached))}</span>` : "";
    return `
      <div class="cloud-ai-deck-box">
        <div class="cloud-ai-head">
          <button type="button" class="cloud-ai-trigger-btn" onclick="triggerCloudAiForDeckCard('${eAttr(card.id)}', ${cached ? "true" : "false"})" ${busy ? "disabled" : ""}>
            ${busy ? "⏳ 云端 AI 寻找潜在关联…" : (cached ? "🔄 重新用云端 AI 找关联" : "☁️ 云端 AI 发现潜在关联与方位")}
          </button>
          ${metaNote}
        </div>
        ${bodyHtml}
      </div>
    `;
  }

  async function triggerCloudAiForDeckCard(encodedCardId, force = false) {
    const cardId = decodeURIComponent(encodedCardId || "");
    if (!hasCloudAiKey() || !cardId || state.busy.deckCardId) return;
    if (!force && state.cache.deckByCard.has(cardId)) {
      if (typeof renderCurrentCardPreview === "function") renderCurrentCardPreview();
      return;
    }
    const card = (zettelCards || []).find((z) => z.id === cardId);
    if (!card) return;
    const excludeIds = new Set([card.id, ...(card.links || [])]);
    (zettelCards || []).forEach((other) => {
      if ((other.links || []).includes(card.id)) excludeIds.add(other.id);
    });
    const candidates = selectCandidateZettels(excludeIds, `${card.title || ""} ${card.body || ""} ${(card.tags || []).join(" ")}`, 40, card.aiDomains || [], card.aiKeywords || []);
    if (!candidates.length) {
      if (typeof showToast === "function") showToast("这张卡已和现有卡片充分关联，没有更多候选卡");
      return;
    }

    state.busy.deckCardId = cardId;
    state.errors.deckByCard.delete(cardId);
    if (typeof renderCurrentCardPreview === "function") renderCurrentCardPreview();
    try {
      const data = await callCloudAiApi({
        action: "match",
        mode: "editor_zettels",
        source: {
          title: card.title || "",
          body: card.body || "",
          book: card.sourceBook || "",
          tags: card.tags || [],
          domains: card.aiDomains || [],
          keywords: card.aiKeywords || []
        },
        candidates
      });
      state.cache.deckByCard.set(cardId, {
        provider: data.provider,
        model: data.model,
        elapsedMs: data.elapsedMs || 0,
        usedToday: data.usedToday || 0,
        dailyLimit: data.dailyLimit || 500,
        matches: data.matches || []
      });
    } catch (err) {
      state.errors.deckByCard.set(cardId, err && err.message ? err.message : "请求失败");
    } finally {
      state.busy.deckCardId = "";
      if (typeof renderCurrentCardPreview === "function") renderCurrentCardPreview();
    }
  }

  window.parseAiTagListInput = parseTagListInput;
  window.mergeUniqueAiTerms = mergeUniqueTerms;
  window.hasCloudAiKey = hasCloudAiKey;
  window.setCloudAiProviderPref = setCloudAiProviderPref;
  window.refreshCloudAiSettingsUI = refreshCloudAiSettingsUI;
  window.renderCloudAiBatchWorkbench = renderBatchWorkbench;
  window.startCloudAiBatch = startCloudAiBatch;
  window.stopCloudAiBatch = stopCloudAiBatch;
  window.undoLastBatchTagNotes = undoLastBatchTagNotes;
  window.saveAndTestCloudAiKey = saveAndTestCloudAiKey;
  window.clearCloudAiKey = clearCloudAiKey;
  window.renderCloudAiEditorBar = renderCloudAiEditorBar;
  window.triggerCloudAiForEditorZettels = triggerCloudAiForEditorZettels;
  window.renderCloudAiRecBar = renderCloudAiRecBar;
  window.triggerCloudAiForRecModal = triggerCloudAiForRecModal;
  window.renderCloudAiAttachBar = renderCloudAiAttachBar;
  window.applyCloudAiAttach = applyCloudAiAttach;
  window.triggerCloudAiForAttachNote = triggerCloudAiForAttachNote;
  window.getCloudAiDeckSectionHtml = getCloudAiDeckSectionHtml;
  window.triggerCloudAiForDeckCard = triggerCloudAiForDeckCard;
})();
