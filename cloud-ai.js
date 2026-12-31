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
      editorNotes: null,
      editorSuggestedTags: null,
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
    autoTried: {
      editorSig: "",
      recKeys: new Set(),
      attachNoteIds: new Set(),
      deckCardIds: new Set()
    },
    editorAutoTimer: null,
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

  function isCloudAiOnlinePrimary() {
    return hasCloudAiKey() && (typeof navigator === "undefined" || navigator.onLine !== false);
  }

  // 在线且已解锁云端 AI、且该入口未发生云端报错时，平时隐藏本地向量推荐卡片；断网或云端异常时自动放开本地兜底
  function shouldSuppressLocalAiUi(surface = "editor", key = "") {
    if (!isCloudAiOnlinePrimary()) return false;
    if (surface === "editor" && state.errors.editorZettels) return false;
    if (surface === "rec" && state.errors.recModal) return false;
    if (surface === "attach" && state.errors.attachNote) return false;
    if (surface === "deck" && key && state.errors.deckByCard.get(key)) return false;
    return true;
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
      return ["auto", "cn_first", "cf_only", "gemini_first"].includes(v) ? v : "auto";
    } catch {
      return "auto";
    }
  }

  const PROVIDER_LABELS = {
    zhipu: "智谱",
    modelscope: "魔搭",
    hunyuan: "腾讯混元",
    cf: "CF",
    gemini: "AI Studio"
  };

  function getProviderDisplayName(provider) {
    return PROVIDER_LABELS[provider] || provider || "云端 AI";
  }

  function setCloudAiProviderPref(val) {
    const v = ["auto", "cn_first", "cf_only", "gemini_first"].includes(val) ? val : "auto";
    try { window.localStorage.setItem(PROVIDER_PREF_STORAGE, v); } catch {}
    // 切换通道策略后清空内存实时缓存与自动触发记录，避免同一张卡继续显示旧通道结果
    state.cache.editorZettels = null;
    state.cache.editorNotes = null;
    state.cache.editorSuggestedTags = null;
    state.cache.recNotes = null;
    state.cache.recZettels = null;
    state.cache.attachByNote.clear();
    state.cache.deckByCard.clear();
    state.autoTried.editorSig = "";
    state.autoTried.recKeys.clear();
    state.autoTried.attachNoteIds.clear();
    state.autoTried.deckCardIds.clear();
    refreshCloudAiSettingsUI();
  }

  function maskKey(k) {
    if (!k) return "";
    if (k.length <= 6) return "••••••";
    return `${k.slice(0, 2)}••••${k.slice(-2)}`;
  }

  async function callCloudAiApi(payload, timeoutMs = 45000) {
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
        detail.textContent = "已解锁多云免费私人 AI（支持智谱 / 魔搭 / 腾讯混元 + Cloudflare + Gemini 自动接力）：4 处实时入口均按需点击触发，下方可一键做增量离线预标注（已处理自动跳过，全部可随 .json 备份）。";
      } else {
        detail.textContent = "公开访客默认看不到任何云端 AI 按钮。仅本人在 Cloudflare Pages 配置 AI_ACCESS_KEY，并按需填入国内免费 Key（ZHIPU_API_KEY / MODELSCOPE_API_KEY / HUNYUAN_API_KEY）或 GEMINI_API_KEY，在此填一次口令即可解锁。";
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

    const offSum = document.getElementById("cloudAiOfflinePendingSummary");
    if (offSum) {
      const off = getOfflinePendingStats();
      offSum.textContent = `待处理：${off.pendingNotes} 书摘 · ${off.pendingZettels} 永久卡 · ${off.pendingBooks} 书`;
    }
  }

  // ==================== 离线强 AI 一次性批处理：精简导出未处理数据 + 复制 Prompt + 导入补丁 ====================
  function getOfflinePendingPackage() {
    const allNotes = Array.isArray(typeof notes !== "undefined" ? notes : null) ? notes : [];
    const edits = typeof noteEdits !== "undefined" && noteEdits ? noteEdits : {};
    const allZettels = Array.isArray(typeof zettelCards !== "undefined" ? zettelCards : null) ? zettelCards : [];
    const allBooks = Array.isArray(typeof books !== "undefined" ? books : null) ? books : [];
    const bookByTitle = new Map(allBooks.filter((b) => b && b.title).map((b) => [b.title, b]));
    const zettelIdSet = new Set(allZettels.map((z) => z && z.id).filter(Boolean));
    const noteIdSet = new Set(allNotes.map((n) => n && n.id).filter(Boolean));
    // 36 个完全中立、跨所有书库通用的标准一级学科底座（零个人书库数据）
    const STANDARD_DOMAINS = [
      "心理学", "哲学", "历史", "社会学", "经济学", "金融投资", "商业管理", "个人成长",
      "认知思维", "效率方法", "沟通表达", "人际关系", "情绪疗愈", "文学小说", "诗歌散文", "传记回忆",
      "艺术美学", "影视音乐", "建筑设计", "教育学习", "政治国际", "法律伦理", "人类学", "宗教灵性",
      "生命科学", "医学健康", "物理天文", "数学逻辑", "计算机AI", "工程技术", "自然地理", "科普通识",
      "传播媒介", "文化研究", "生活方式", "职场创业"
    ];

    const cleanTerms = (arr, maxLen = 12) => {
      if (!Array.isArray(arr)) return [];
      const out = [];
      const seen = new Set();
      for (const raw of arr) {
        const s = String(raw || "").replace(/[\u0000-\u001F\u007F\uFFFD]/g, "").trim();
        if (!s || s.length > maxLen) continue;
        const low = s.toLowerCase();
        if (seen.has(low)) continue;
        seen.add(low);
        out.push(s);
      }
      return out;
    };

    // 精准囊括所有「未标记阅读随记」且缺用途标签 OR 缺隐形词 OR 缺预制连接标记的书摘；
    // 省略空字符串/空数组/false 标志，大幅降低体积与外部 AI 上下文消耗；
    // 已完成项以极简元组 [id, book, domains, keywords] 收入 allNotesIndex，供增量导出时跨全库做异书关联与 ID 校验
    const pendingNotes = [];
    const allNotesIndex = [];
    const referencedBooks = new Set();
    allNotes.forEach((n) => {
      if (!n || !n.id) return;
      if (typeof isNoteMuted === "function" && isNoteMuted(n.id)) return;
      const e = edits[n.id] || {};
      const tags = Array.isArray(e.tags) ? e.tags.filter(Boolean) : [];
      const domains = cleanTerms(e.aiDomains, 12);
      const keywords = cleanTerms(e.aiKeywords, 16);
      const hasTags = tags.length > 0;
      const hasHidden = domains.length > 0 || keywords.length > 0;
      const hasLinks = Boolean(e.aiLinksCheckedAt);
      const needTag = !hasTags && !e.aiTaggedAt;
      const needHidden = !hasHidden && !e.aiTaggedAt;
      const needLinks = !hasLinks;
      if (!needTag && !needHidden && !needLinks) {
        // 紧凑元组：[id, book, aiDomains, aiKeywords]
        allNotesIndex.push([n.id, n.book || "", domains, keywords]);
        return;
      }
      const needs = [];
      if (needTag) needs.push("tag");
      if (needHidden) needs.push("hidden");
      if (needLinks) needs.push("links");
      const item = {
        id: n.id,
        book: n.book || "",
        quote: String(n.quote || "").slice(0, 360),
        needs
      };
      if (n.book) referencedBooks.add(n.book);
      const chapter = String(n.chapter || "").trim().slice(0, 36);
      const thought = String(n.thought || "").trim().slice(0, 220);
      const extra = String(e.extra || "").trim().slice(0, 180);
      if (chapter) item.chapter = chapter;
      if (thought) item.thought = thought;
      if (extra) item.extra = extra;
      if (tags.length) item.tags = tags;
      if (domains.length) item.aiDomains = domains;
      if (keywords.length) item.aiKeywords = keywords;
      pendingNotes.push(item);
    });

    // 顶层按书名去重存放轻量 bookMeta（学科分类与一句话主旨），帮助 AI 正确判断短划线，避免每条重复写书目信息
    const bookMeta = {};
    referencedBooks.forEach((title) => {
      const bk = bookByTitle.get(title);
      if (!bk) return;
      const meta = {};
      const cat = String(bk.category || "").trim().slice(0, 24);
      const sum = String(bk.aiSummary || "").trim().slice(0, 80);
      if (cat) meta.category = cat;
      if (sum) meta.aiSummary = sum;
      if (Object.keys(meta).length) bookMeta[title] = meta;
    });

    // 消除 pendingZettels 与 allZettelsCatalog 的正文重复：全量卡只放一份，待处理项仅列 id 与 needs
    const pendingZettelTasks = [];
    const allZettelsCatalog = [];
    allZettels.forEach((z) => {
      if (!z || !z.id) return;
      const rawLinks = Array.isArray(z.links) ? z.links : [];
      const rawSrcNotes = Array.isArray(z.sourceNoteIds) ? z.sourceNoteIds : [];
      // 清洗历史混在 links 里的旧书摘 ID，统一归到 sourceNoteIds，避免外部脚本判重踩坑
      const zettelLinks = [];
      const mergedSrcNotes = new Set(rawSrcNotes.filter((id) => noteIdSet.has(id)));
      rawLinks.forEach((id) => {
        if (zettelIdSet.has(id) && id !== z.id) {
          if (!zettelLinks.includes(id)) zettelLinks.push(id);
        } else if (noteIdSet.has(id)) {
          mergedSrcNotes.add(id);
        }
      });

      const entry = {
        id: z.id,
        code: z.code || "",
        cardKind: z.cardKind === "concept" ? "concept" : "insight",
        title: String(z.title || ""),
        body: String(z.body || "")
      };
      if (z.sourceBook) entry.sourceBook = z.sourceBook;
      if (Array.isArray(z.tags) && z.tags.length) entry.tags = z.tags;
      if (mergedSrcNotes.size) entry.sourceNoteIds = Array.from(mergedSrcNotes);
      if (zettelLinks.length) entry.links = zettelLinks;
      const zDomains = cleanTerms(z.aiDomains, 12);
      const zKeywords = cleanTerms(z.aiKeywords, 16);
      if (zDomains.length) entry.aiDomains = zDomains;
      if (zKeywords.length) entry.aiKeywords = zKeywords;
      allZettelsCatalog.push(entry);

      const hasTags = Array.isArray(z.tags) && z.tags.length > 0;
      const hasHidden = zDomains.length > 0 || zKeywords.length > 0;
      const hashSame = z.aiMetaHash === getZettelMetaHash(z);
      const needMeta = !(hashSame && hasHidden && hasTags);
      const needKind = !z.aiKindChecked;
      const needLinks = !z.aiLinksCheckedAt;
      if (needMeta || needKind || needLinks) {
        const needs = [];
        if (needMeta) needs.push("meta");
        if (needKind) needs.push("kind");
        if (needLinks) needs.push("links");
        pendingZettelTasks.push({ id: z.id, needs });
      }
    });

    const q = getPendingBatchQueues();
    const pendingBooks = q.pendingBooks.map((bk) => {
      const o = { title: bk.title };
      if (bk.author) o.author = bk.author;
      if (bk.category) o.category = bk.category;
      if (bk.aiSummary) o.aiSummary = bk.aiSummary;
      return o;
    });
    const pendingDigests = q.pendingDigests.map((bk) => {
      const bNotes = q.notesByBook.get(bk.title) || [];
      const ranked = bNotes.toSorted((a, c) => ((c.thought ? 2 : 0) - (a.thought ? 2 : 0)) || ((c.quote?.length || 0) - (a.quote?.length || 0)));
      return {
        title: bk.title,
        ...(bk.author ? { author: bk.author } : {}),
        totalValidNotes: bNotes.length,
        highlights: ranked.slice(0, 32).map((n) => {
          const h = { quote: String(n.quote || "").slice(0, 160) };
          const th = String(n.thought || "").trim().slice(0, 100);
          if (th) h.thought = th;
          return h;
        })
      };
    });

    return {
      schema: "weread-ai-pending-export/v2",
      exportedAt: new Date().toISOString(),
      allowedPurposeTags: typeof getVisiblePurposeTags === "function"
        ? getVisiblePurposeTags().map((t) => t.name).filter(Boolean)
        : ["洞察/观点", "方法/实践", "知识/事实", "金句/文采", "阅读随记"],
      standardDomains: STANDARD_DOMAINS,
      existingTopicTags: collectExistingZettelTags(),
      existingDomains: collectExistingDomains(),
      ...(Object.keys(bookMeta).length ? { bookMeta } : {}),
      counts: {
        pendingNotes: pendingNotes.length,
        allNotesIndex: allNotesIndex.length,
        pendingZettels: pendingZettelTasks.length,
        allZettelsCatalog: allZettelsCatalog.length,
        pendingBooks: pendingBooks.length,
        pendingDigests: pendingDigests.length
      },
      allZettelsCatalog,
      pendingZettelTasks,
      pendingNotes,
      allNotesIndex,
      pendingBooks,
      pendingDigests
    };
  }

  function getOfflinePendingStats() {
    const pkg = getOfflinePendingPackage();
    return {
      pendingNotes: pkg.counts.pendingNotes,
      pendingZettels: pkg.counts.pendingZettels,
      pendingBooks: pkg.counts.pendingBooks + pkg.counts.pendingDigests
    };
  }

  function buildOfflineAiBatchPromptText() {
    const off = getOfflinePendingStats();
    return [
      "# 微信读书 & 卢曼卡片盒（v2.4.0）离线批量精标 + A/B 预制连接执行指令（Diff 精简协议）",
      "",
      `我会提供由 App 导出的精简待处理包 \`weread-ai-pending-*.json\`（schema \`weread-ai-pending-export/v2\`，当前待处理：${off.pendingNotes} 条未标「阅读随记」书摘、${off.pendingZettels} 张永久卡、${off.pendingBooks} 项书目；\`allNotesIndex\` 为全库其余有效书摘的轻量元组 \`[id, book, domains, keywords]\`，供增量跨书互链与 ID 校验）。`,
      "请产出 **紧凑单行 JSON** 补丁文件 **`weread-ai-patch.json`**（严禁加 2 空格缩进），让我一键导回 App。",
      "",
      "## 一、推荐执行流（省 80%+ Token，零重复写脚手架）",
      "若当前环境可访问本项目仓库，**优先直接运行仓库自带的通用零依赖 Node 脚本** `scripts/offline-ai-batch-helper.mjs`：",
      "1. `node scripts/offline-ai-batch-helper.mjs inspect weread-ai-pending-*.json`（快速探明缺失分布与历史脏词频次）",
      "2. `node scripts/offline-ai-batch-helper.mjs prepare weread-ai-pending-*.json --out ./work`（0 Token 自动完成：按高价值排序切分 `work/shards/` 分片包、TF-IDF 跨书 `aiRelatedNoteIds`、挂靠候选初筛与 UTF-16 `aiMetaHash` 计算）",
      "3. 按 `work/shards/` 分片并发精审（单轮并发建议 ≤ 8 路，防止沙盒超限；严禁把全量 pending 原文一次灌进上下文），结合 `bookMeta` 学科与 `chapter` 避免把有洞见的短划线误判成「阅读随记」，汇总写入 `work/llm-results.json`",
      "4. （可选事后同义归一）若 `inspect` 发现历史 `aiDomains` 词表发散，只需最后花 1 次极小调用把长尾词映射到 `standardDomains` 生成 `work/domain-map.json`，传入 `--domain-map ./work/domain-map.json` 即可 0.1 秒全量自动替换去脏",
      "5. `node scripts/offline-ai-batch-helper.mjs build-patch weread-ai-pending-*.json --auto ./work/auto-links.json --llm ./work/llm-results.json [--domain-map ./work/domain-map.json] --out weread-ai-patch.json`",
      "6. `node scripts/offline-ai-batch-helper.mjs validate weread-ai-pending-*.json weread-ai-patch.json`",
      "",
      "## 二、输出补丁 Diff 精简 Schema（`weread-ai-enrichment-patch/v1`，严禁输出未变字段与空数组）",
      "```json",
      "{",
      '  "schema": "weread-ai-enrichment-patch/v1",',
      '  "generatedAt": "2026-12-31 08:30:00",',
      '  "markLinksChecked": true,',
      '  "replaceDomains": false,',
      '  "checkedNoteIds": ["已查预制连接、无强命中且无其他字段改动的书摘id"],',
      '  "notePatches": {',
      '    "<有实际新增/改动字段的noteId>": {',
      '      "tag": "仅当原 needs 含 tag 时才填，取自 allowedPurposeTags",',
      '      "aiDomains": ["仅变动或新增时输出，≤2~3个规范中文领域词"],',
      '      "aiKeywords": ["仅变动或新增时输出，≤3~4个隐性概念词"],',
      '      "aiAttachHints": [{"id": "永久卡id", "rel": "EVIDENCE|CRITIQUE|SPARK", "reason": "15~24字中文理由", "score": 88}],',
      '      "aiRelatedNoteIds": ["跨书强相关书摘id1", "id2"]',
      "    }",
      "  },",
      '  "zettelPatches": {',
      '    "<zettelId>": {',
      '      "tags": ["仅原 tags 为空时补 1~3 个主题词，优先复用 existingTopicTags"],',
      '      "cardKind": "insight|concept（仅 needs 含 kind 时输出）",',
      '      "aiKindChecked": true,',
      '      "aiDomains": ["领域1", "领域2"],',
      '      "aiKeywords": ["模型词1", "概念词2"],',
      '      "aiMetaHash": "必须按 UTF-16 码元计算（JS charCodeAt / Python utf-16-le）",',
      '      "aiLinkHints": [{"id": "另一张永久卡id", "dir": "N|S|W|E", "reason": "15~24字中文理由", "score": 90}]',
      "    }",
      "  },",
      '  "bookPatches": {',
      '    "<bookTitle>": {',
      '      "category": "学科分类（缺时补）",',
      '      "aiSummary": "24~46字一句话核心主旨（缺时补）",',
      '      "aiDigest": {"summary": "120~180字阅读脉络", "topics": ["议题1","议题2"], "domains": ["领域1"], "noteCount": 32}',
      "    }",
      "  }",
      "}",
      "```",
      "",
      "## 三、强约束与防踩坑清单",
      "1. **Diff 控体积**：`generatedAt` 写在顶层即可，**不要在每条书摘里重复写 `aiLinksCheckedAt` / `aiTaggedAt`**；无强命中且未改字段的书摘直接放进 `checkedNoteIds`；未变动的 `aiDomains` / `aiKeywords` 以及空的 `aiAttachHints` / `aiRelatedNoteIds` 一律省略。",
      "2. **标准学科底座 + 事后一键归一**：`aiDomains` 优先严格选自输入包的 36 个通用标准一级学科 `standardDomains`（每条 1~2 个，避免生造同义细词）；若对历史散词做了同义归一，顶层设 `replaceDomains: true`（仅替换本次输出了 `aiDomains` 的条目）。另外即使标为「阅读随记」，其 `aiDomains/aiKeywords` 若已有价值也可保留，不要强行清空。",
      "3. **绝不覆盖人工字段**：`needs` 不含 `tag` 的书摘禁止输出 `tag`；永久卡 `title` 可能为空，匹配与哈希计算均需兼容空标题。",
      "4. **链接上限与防幻觉**：`aiAttachHints`（score ≥ 72，最多 2 条）、`aiRelatedNoteIds`（跨书非自身，可指向 `pendingNotes` 或 `allNotesIndex`，最多 2 个 ID）、`aiLinkHints`（未在 `links` 中的其他永久卡，最多 3 条，`reason` 15~24 字）。",
      "5. **UTF-16 `aiMetaHash` 精确算法（Python 务必用 `utf-16-le` 读 uint16，勿直接用 `ord/len`）**：",
      "```js",
      "function computeZettelMetaHash(title, body) {",
      "  const s = `${title || ''}|${body || ''}`;",
      "  let h = 2166136261;",
      "  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }",
      "  return (h >>> 0).toString(36) + '_' + s.length;",
      "}",
      "```"
    ].join("\n");
  }

  async function copyOfflineAiBatchPrompt() {
    const text = buildOfflineAiBatchPromptText();
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.left = "-9999px";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        ta.remove();
      }
      if (typeof showToast === "function") showToast("📋 已复制离线 AI 批处理 Prompt（Diff 精简协议 + 通用脚本流）");
    } catch {
      if (typeof showToast === "function") showToast("复制失败，请检查剪贴板权限");
    }
  }

  function exportPendingDataForOfflineAi() {
    const pkg = getOfflinePendingPackage();
    const total = pkg.counts.pendingNotes + pkg.counts.pendingZettels + pkg.counts.pendingBooks + pkg.counts.pendingDigests;
    if (total === 0) {
      if (typeof showToast === "function") showToast("✅ 当前所有有效书摘、永久卡与书籍均已完成标记与预制连接，暂无待处理数据");
      return;
    }
    const d = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    const fname = `weread-ai-pending-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.json`;
    // 紧凑单行序列化，省去 ~20%~25% 纯空白体积
    const blob = new Blob([JSON.stringify(pkg)], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fname;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    if (typeof showToast === "function") {
      showToast(`📦 已导出紧凑待处理包：${pkg.counts.pendingNotes} 书摘（含 ${pkg.counts.allNotesIndex} 条全库索引）· ${pkg.counts.pendingZettels} 永久卡 · ${pkg.counts.pendingBooks + pkg.counts.pendingDigests} 书目`);
    }
  }

  function applyOfflineAiPatchObject(data) {
    if (!data || data.schema !== "weread-ai-enrichment-patch/v1") {
      return { ok: false, error: "文件格式不匹配：请导入离线 AI 生成的 weread-ai-patch.json（schema: weread-ai-enrichment-patch/v1）" };
    }

    const stamp = data.generatedAt || (typeof nowStamp === "function" ? nowStamp() : new Date().toISOString());
    const markLinksChecked = data.markLinksChecked !== false;
    const globalReplaceDomains = Boolean(data.replaceDomains);
    const globalReplaceKeywords = Boolean(data.replaceKeywords);
    const validNoteIds = new Set((notes || []).map((n) => n.id));
    const validZettelIds = new Set((zettelCards || []).map((z) => z.id));

    const cleanPatchTerms = (arr, maxCount, maxLen = 12) => {
      if (!Array.isArray(arr)) return [];
      const out = [];
      const seen = new Set();
      for (const raw of arr) {
        const s = String(raw || "").replace(/[\u0000-\u001F\u007F\uFFFD]/g, "").trim();
        if (!s || s.length > maxLen) continue;
        const low = s.toLowerCase();
        if (seen.has(low)) continue;
        seen.add(low);
        out.push(s);
        if (out.length >= maxCount) break;
      }
      return out;
    };
    const sameStrArr = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]);

    let nCount = 0;
    let checkedOnlyCount = 0;
    let zCount = 0;
    let bCount = 0;
    const touchedNoteIds = new Set();

    // 1. 合并书摘 Diff 补丁（绝不覆盖手写可见标签，支持 replaceDomains 清脏词）
    const notePatches = (data.notePatches && typeof data.notePatches === "object") ? data.notePatches : {};
    Object.keys(notePatches).forEach((nid) => {
      if (!validNoteIds.has(nid)) return;
      const p = notePatches[nid];
      if (!p || typeof p !== "object") return;
      const cur = noteEdits[nid] || { tags: [], extra: "" };
      let tagOrHiddenChanged = false;

      if ((!Array.isArray(cur.tags) || cur.tags.length === 0) && p.tag && typeof p.tag === "string") {
        cur.tags = [p.tag.trim()];
        cur.aiTaggedAuto = true;
        tagOrHiddenChanged = true;
      }
      if (Array.isArray(p.aiDomains) && p.aiDomains.length) {
        const cleaned = cleanPatchTerms(p.aiDomains, 5, 12);
        const nextDomains = (p.replaceDomains || globalReplaceDomains)
          ? cleaned
          : mergeUniqueTerms(cur.aiDomains, cleaned, 5);
        if (!sameStrArr(cur.aiDomains || [], nextDomains)) tagOrHiddenChanged = true;
        cur.aiDomains = nextDomains;
      }
      if (Array.isArray(p.aiKeywords) && p.aiKeywords.length) {
        const cleaned = cleanPatchTerms(p.aiKeywords, 6, 16);
        const nextKeywords = (p.replaceKeywords || globalReplaceKeywords)
          ? cleaned
          : mergeUniqueTerms(cur.aiKeywords, cleaned, 6);
        if (!sameStrArr(cur.aiKeywords || [], nextKeywords)) tagOrHiddenChanged = true;
        cur.aiKeywords = nextKeywords;
      }
      if (Array.isArray(p.aiAttachHints)) {
        const hints = p.aiAttachHints
          .filter((h) => h && validZettelIds.has(h.id))
          .slice(0, 2)
          .map((h) => ({
            id: h.id,
            rel: ["EVIDENCE", "CRITIQUE", "SPARK"].includes(String(h.rel || "").toUpperCase()) ? String(h.rel).toUpperCase() : "EVIDENCE",
            reason: String(h.reason || "").trim().slice(0, 36),
            score: Math.max(50, Math.min(99, Math.round(Number(h.score) || 80)))
          }));
        if (hints.length) cur.aiAttachHints = hints;
        else if (cur.aiAttachHints) delete cur.aiAttachHints;
      }
      if (Array.isArray(p.aiRelatedNoteIds)) {
        const rels = [...new Set(p.aiRelatedNoteIds.filter((rid) => rid && rid !== nid && validNoteIds.has(rid)))].slice(0, 2);
        if (rels.length) cur.aiRelatedNoteIds = rels;
        else if (cur.aiRelatedNoteIds) delete cur.aiRelatedNoteIds;
      }
      if (p.aiTaggedAt || tagOrHiddenChanged) cur.aiTaggedAt = p.aiTaggedAt || stamp;
      if (p.aiLinksCheckedAt || markLinksChecked || Array.isArray(p.aiAttachHints) || Array.isArray(p.aiRelatedNoteIds)) {
        cur.aiLinksCheckedAt = p.aiLinksCheckedAt || stamp;
      }
      noteEdits[nid] = cur;
      touchedNoteIds.add(nid);
      nCount++;
    });

    // 1b. 顶层 checkedNoteIds：无强命中且无其他字段变更的书摘，一键打上 aiLinksCheckedAt（省掉空对象）
    if (Array.isArray(data.checkedNoteIds)) {
      data.checkedNoteIds.forEach((nid) => {
        if (!validNoteIds.has(nid) || touchedNoteIds.has(nid)) return;
        const cur = noteEdits[nid] || { tags: [], extra: "" };
        cur.aiLinksCheckedAt = stamp;
        noteEdits[nid] = cur;
        touchedNoteIds.add(nid);
        checkedOnlyCount++;
      });
    }

    // 2. 合并永久卡补丁
    const zettelPatches = (data.zettelPatches && typeof data.zettelPatches === "object") ? data.zettelPatches : {};
    const checkedZettelSet = new Set(Array.isArray(data.checkedZettelIds) ? data.checkedZettelIds : []);
    (zettelCards || []).forEach((z) => {
      const p = zettelPatches[z.id];
      if (!p || typeof p !== "object") {
        if (checkedZettelSet.has(z.id)) {
          z.aiLinksCheckedAt = stamp;
          zCount++;
        }
        return;
      }
      if ((!Array.isArray(z.tags) || z.tags.length === 0) && Array.isArray(p.tags) && p.tags.length) {
        z.tags = parseTagListInput(p.tags.join(","), 3);
      }
      if (!z.aiKindChecked && (p.cardKind === "concept" || p.cardKind === "insight")) {
        z.cardKind = p.cardKind;
      }
      if (p.aiKindChecked) z.aiKindChecked = true;
      if (Array.isArray(p.aiDomains) && p.aiDomains.length) {
        const cleaned = cleanPatchTerms(p.aiDomains, 6, 12);
        z.aiDomains = (p.replaceDomains || globalReplaceDomains) ? cleaned : mergeUniqueTerms(z.aiDomains, cleaned, 6);
      }
      if (Array.isArray(p.aiKeywords) && p.aiKeywords.length) {
        const cleaned = cleanPatchTerms(p.aiKeywords, 10, 16);
        z.aiKeywords = (p.replaceKeywords || globalReplaceKeywords) ? cleaned : mergeUniqueTerms(z.aiKeywords, cleaned, 10);
      }
      if (Array.isArray(p.aiLinkHints)) {
        z.aiLinkHints = p.aiLinkHints
          .filter((h) => h && h.id !== z.id && validZettelIds.has(h.id))
          .slice(0, 3)
          .map((h) => ({
            id: h.id,
            dir: ["N", "S", "W", "E"].includes(String(h.dir || "").toUpperCase()) ? String(h.dir).toUpperCase() : "W",
            reason: String(h.reason || "").trim().slice(0, 36),
            score: Math.max(50, Math.min(99, Math.round(Number(h.score) || 82)))
          }));
      }
      z.aiMetaHash = p.aiMetaHash || getZettelMetaHash(z);
      if (p.aiLinksCheckedAt || markLinksChecked || Array.isArray(p.aiLinkHints)) {
        z.aiLinksCheckedAt = p.aiLinksCheckedAt || stamp;
      }
      z.updatedAt = stamp;
      zCount++;
    });

    // 3. 合并书籍补丁（绝不碰手写书评 bookEdits.review）
    const bookPatches = (data.bookPatches && typeof data.bookPatches === "object") ? data.bookPatches : {};
    (books || []).forEach((bk) => {
      const p = bookPatches[bk.title];
      if (!p || typeof p !== "object") return;
      if (!String(bk.category || "").trim() && p.category) bk.category = String(p.category).trim().slice(0, 24);
      if (!String(bk.aiSummary || "").trim() && p.aiSummary) bk.aiSummary = String(p.aiSummary).trim().slice(0, 90);
      if (p.aiDigest && p.aiDigest.summary) {
        bk.aiDigest = {
          summary: String(p.aiDigest.summary).trim().slice(0, 300),
          topics: Array.isArray(p.aiDigest.topics) ? p.aiDigest.topics.slice(0, 4).map((x) => String(x).trim()).filter(Boolean) : [],
          domains: Array.isArray(p.aiDigest.domains) ? p.aiDigest.domains.slice(0, 3).map((x) => String(x).trim()).filter(Boolean) : [],
          noteCount: Number(p.aiDigest.noteCount || 0),
          updatedAt: p.aiDigest.updatedAt || stamp
        };
      }
      bk.updatedAt = stamp;
      bCount++;
    });

    return { ok: true, nCount, checkedOnlyCount, zCount, bCount };
  }

  async function importOfflineAiPatchFile(event) {
    const file = event?.target?.files?.[0];
    if (event?.target) event.target.value = "";
    if (!file) return;
    let data = null;
    try {
      data = JSON.parse(await file.text());
    } catch {
      if (typeof showToast === "function") showToast("❌ 文件不是合法的 JSON");
      return;
    }
    // 兼容直接导入完整备份文件（自动转交原有备份导入弹窗）
    if (data && data.app === "weread-notes-backup" && typeof restoreJsonBackupWithConfirm === "function") {
      restoreJsonBackupWithConfirm(data, file.name);
      return;
    }
    const res = applyOfflineAiPatchObject(data);
    if (!res.ok) {
      if (typeof showToast === "function") showToast(`❌ ${res.error}`);
      return;
    }

    if (typeof saveAll === "function") saveAll();
    if (typeof refreshAllCardViews === "function") refreshAllCardViews();
    if (typeof renderReviewPoolKpi === "function") renderReviewPoolKpi();
    if (typeof renderShelf === "function") renderShelf();
    renderBatchWorkbench();
    if (typeof showToast === "function") {
      const checkedHint = res.checkedOnlyCount ? `（另标已查 ${res.checkedOnlyCount} 条）` : "";
      showToast(`✅ 已无损合入离线 AI 补丁：${res.nCount} 条书摘${checkedHint} · ${res.zCount} 张永久卡 · ${res.bCount} 本书`, 4500);
    }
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
    return Array.from(counts.entries()).toSorted((a, b) => b[1] - a[1]).slice(0, 30).map((x) => x[0]);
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
    return Array.from(counts.entries()).toSorted((a, b) => b[1] - a[1]).slice(0, 35).map((x) => x[0]);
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
        const bookCatByTitle = new Map((typeof books !== "undefined" && Array.isArray(books) ? books : [])
          .filter((bk) => bk && bk.title)
          .map((bk) => [bk.title, String(bk.category || "").trim()]));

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
                  category: bookCatByTitle.get(n.book || "") || "",
                  chapter: String(n.chapter || "").slice(0, 32),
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

          b.lastModel = `${getProviderDisplayName(data.provider)} · ${data.model}`;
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

          b.lastModel = `${getProviderDisplayName(data.provider)} · ${data.model}`;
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

          b.lastModel = `${getProviderDisplayName(data.provider)} · ${data.model}`;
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

          b.lastModel = `${getProviderDisplayName(data.provider)} · ${data.model}`;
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
          const ranked = bNotes.toSorted((a, c) => ((c.thought ? 2 : 0) - (a.thought ? 2 : 0)) || ((c.quote?.length || 0) - (a.quote?.length || 0)));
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

          b.lastModel = `${getProviderDisplayName(data.provider)} · ${data.model}`;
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
    if (typeof refreshTtsSettingsUI === "function") refreshTtsSettingsUI();
    if (typeof refreshLocalAiSettingsUI === "function") refreshLocalAiSettingsUI();
    renderCloudAiEditorBar();
    if (typeof renderEditorSemanticPanel === "function") renderEditorSemanticPanel();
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
    state.autoTried.editorSig = "";
    state.autoTried.recKeys.clear();
    state.autoTried.attachNoteIds.clear();
    state.autoTried.deckCardIds.clear();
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
    const p = getProviderDisplayName(cached.provider);
    const shortModel = cached.model ? `(${String(cached.model).split("/").pop()})` : "";
    return `${p}${shortModel} · ${cached.elapsedMs}ms · 今日 ${cached.usedToday}/${cached.dailyLimit}`;
  }

  // ==================== 位置 1：永久卡编辑器双链与书摘联合区 ====================
  function getCloudAiSuggestedTags() {
    const src = buildZettelSourceFromEditor();
    const curSig = buildEditorDraftSig(src);
    if (!state.cache.editorSuggestedTags || state.cache.editorSuggestedTags.sig !== curSig) return [];
    return Array.isArray(state.cache.editorSuggestedTags.tags) ? state.cache.editorSuggestedTags.tags : [];
  }

  function spawnSeedFromCloudAiNote(encodedNoteId, dir, kind, encodedTitle, encodedReason) {
    if (typeof openSpawnSeedModal !== "function") return;
    const title = encodedTitle ? decodeURIComponent(encodedTitle) : "";
    const reason = encodedReason ? decodeURIComponent(encodedReason) : "";
    openSpawnSeedModal("note", encodedNoteId, {
      dir: COMPASS_META[dir] ? dir : "S",
      kind: kind === "concept" ? "concept" : "insight",
      title,
      reason
    });
  }

  function renderCloudAiNoteItemHtml(m, afterAddExpr = "renderCloudAiEditorBar();") {
    const rm = NOTE_REL_META[m.rel] || NOTE_REL_META.EVIDENCE;
    const fullReason = `${rm.prefix}${m.reason}`;
    const seedDir = COMPASS_META[m.seedDir] ? m.seedDir : (m.rel === "CRITIQUE" ? "E" : (m.rel === "SPARK" ? "W" : "S"));
    const seedMeta = COMPASS_META[seedDir] || COMPASS_META.S;
    const seedKind = m.seedKind === "concept" ? "concept" : "insight";
    const seedTitle = m.seedTitle || String(m.note.quote || "").slice(0, 22);
    const seedReason = m.seedReason || m.reason || "";
    return `
      <div class="cloud-ai-item cloud-ai-note-item">
        <div class="cloud-ai-item-main">
          <div class="cloud-ai-item-top">
            <span class="cloud-ai-dir ${rm.cls}">${rm.badge}</span>
            <span class="cloud-ai-title">📖 《${esc(m.note.book || "未命名书目")}》</span>
            <span class="cloud-ai-score">${m.score}%</span>
          </div>
          <div class="cloud-ai-quote">${esc(String(m.note.quote || "").slice(0, 96))}</div>
          <div class="cloud-ai-reason">✨ ${esc(m.reason)}</div>
          <div class="cloud-ai-seed-hint">
            <span class="cloud-ai-dir ${seedMeta.cls}">${seedMeta.badge}</span>
            <span>🌱 ${seedKind === "concept" ? "📘" : "💡"} ${esc(seedTitle)}${seedReason ? ` · ${esc(seedReason)}` : ""}</span>
          </div>
        </div>
        <div class="cloud-ai-item-actions">
          <button type="button" class="unlinked-quick-btn cloud-ai-act-btn" title="加入顶部书摘来源并自动选中 ${rm.badge}" onclick="addRecNoteAsLink('${eAttr(m.note.id)}', '${eAttr(fullReason)}'); ${afterAddExpr}">＋ 加入</button>
          <button type="button" class="unlinked-quick-btn cloud-ai-seed-btn" title="以 AI 判定的方位与一句话联系延伸为雏形卡" onclick="spawnSeedFromCloudAiNote('${eAttr(m.note.id)}', '${seedDir}', '${seedKind}', '${eAttr(seedTitle)}', '${eAttr(seedReason)}')">🌱 雏形</button>
        </div>
      </div>
    `;
  }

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
    const liveZettels = state.cache.editorZettels && state.cache.editorZettels.sig === curSig ? state.cache.editorZettels : null;
    const liveNotes = state.cache.editorNotes && state.cache.editorNotes.sig === curSig ? state.cache.editorNotes : null;
    // A 方案：若编辑的是已有卡片且带有离线预制 aiLinkHints，直接 0ms 瞬时展示永久卡，同时仍补查书摘与三标签
    const curCardObj = src.id ? (zettelCards || []).find((z) => z.id === src.id) : null;
    const presetZettels = (!liveZettels && curCardObj && Array.isArray(curCardObj.aiLinkHints) && curCardObj.aiLinkHints.length)
      ? { isPreset: true, elapsedMs: 0, matches: curCardObj.aiLinkHints }
      : null;
    const cachedZettels = liveZettels || presetZettels;
    const cachedAny = liveNotes || liveZettels || presetZettels;
    const online = isCloudAiOnlinePrimary();
    // 断网且无预制推荐时隐藏云端框，完全让位给本地离线 AI 向量兜底
    if (!online && !cachedAny) {
      box.classList.add("hidden");
      box.replaceChildren();
      return;
    }
    const activeLinks = new Set(typeof draftZettelLinks !== "undefined" ? draftZettelLinks : []);
    const excludedNotes = new Set([
      ...activeLinks,
      ...(typeof draftZettelSourceNoteIds !== "undefined" ? draftZettelSourceNoteIds : [])
    ]);
    const visibleZettels = cachedZettels
      ? cachedZettels.matches.filter((m) => !activeLinks.has(m.id)).map((m) => ({
          ...m,
          card: (zettelCards || []).find((z) => z.id === m.id)
        })).filter((m) => m.card)
      : [];
    const visibleNotes = liveNotes
      ? liveNotes.matches.filter((m) => !excludedNotes.has(m.id)).map((m) => ({
          ...m,
          note: (notes || []).find((n) => n.id === m.id)
        })).filter((m) => m.note)
      : [];

    box.classList.remove("hidden");
    const busy = state.busy.editorZettels;
    const err = state.errors.editorZettels;

    const sections = [];
    if (err) {
      sections.push(`<div class="cloud-ai-msg is-err">⚠️ ${esc(err)}（已自动切回本机离线推荐兜底）</div>`);
    } else if (busy && !visibleZettels.length && !visibleNotes.length) {
      sections.push(`<div class="cloud-ai-msg">⏳ 云端 AI 正在自动检索相关永久卡、匹配书摘（含延伸雏形判断）与标签…</div>`);
    } else {
      if (visibleZettels.length) {
        sections.push(`
          <div class="cloud-ai-section-label">🧬 推荐双链永久卡（${visibleZettels.length} 张）</div>
          <div class="cloud-ai-list">
            ${visibleZettels.map((m) => {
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
        `);
      }
      if (visibleNotes.length) {
        const topNotes = visibleNotes.slice(0, 2);
        const moreNotes = visibleNotes.slice(2);
        const moreHtml = moreNotes.length
          ? `<details class="cloud-ai-fold"><summary>展开其余 ${moreNotes.length} 条匹配书摘 ▾</summary><div class="cloud-ai-list">${moreNotes.map((m) => renderCloudAiNoteItemHtml(m, "renderCloudAiEditorBar(); renderCloudAiRecBar();")).join("")}</div></details>`
          : "";
        sections.push(`
          <div class="cloud-ai-section-label">📖 匹配书摘（可自动标三标签加入，或 🌱 延伸为雏形卡）</div>
          <div class="cloud-ai-list">
            ${topNotes.map((m) => renderCloudAiNoteItemHtml(m, "renderCloudAiEditorBar(); renderCloudAiRecBar();")).join("")}
          </div>
          ${moreHtml}
        `);
      } else if (busy && visibleZettels.length) {
        sections.push(`<div class="cloud-ai-msg">⏳ 正在补查匹配书摘（含雏形延伸判断）…</div>`);
      }
      if (!busy && cachedAny && !visibleZettels.length && !visibleNotes.length) {
        sections.push(`<div class="cloud-ai-msg">已完成分析（${cachedAny.elapsedMs}ms），当前草稿暂无强关联的未链接永久卡或书摘。</div>`);
      }
    }

    const liveMeta = liveNotes || liveZettels;
    const metaNote = liveMeta
      ? `<span class="cloud-ai-meta">${esc(formatProviderBadge(liveMeta))}</span>`
      : (presetZettels ? `<span class="cloud-ai-preset-tag">⚡ 离线预制 · 0ms</span>` : "");
    box.innerHTML = `
      <div class="cloud-ai-head">
        <button type="button" class="cloud-ai-trigger-btn" onclick="triggerCloudAiForEditorZettels(true)" ${busy || !online ? "disabled" : ""}>
          ${busy ? "⏳ 云端 AI 联合检索中…" : (cachedAny ? "🔄 重新匹配双链与书摘" : "☁️ 云端 AI 联合匹配双链、书摘与标签")}
        </button>
        ${metaNote}
      </div>
      ${sections.join("")}
    `;
  }

  function scheduleAutoCloudAiForEditorZettels(immediate = false) {
    clearTimeout(state.editorAutoTimer);
    if (!isCloudAiOnlinePrimary()) return;
    const modal = document.getElementById("zettelModal");
    if (!modal || modal.classList.contains("hidden")) return;
    const run = () => {
      if (!isCloudAiOnlinePrimary() || state.busy.editorZettels) return;
      const m = document.getElementById("zettelModal");
      if (!m || m.classList.contains("hidden")) return;
      const src = buildZettelSourceFromEditor();
      const hasSrcNotes = typeof draftZettelSourceNoteIds !== "undefined" && Array.isArray(draftZettelSourceNoteIds) && draftZettelSourceNoteIds.length > 0;
      if (`${src.title}${src.body}`.trim().length < 4 && !hasSrcNotes) return;
      const sig = buildEditorDraftSig(src);
      const hasBothCached = state.cache.editorNotes && state.cache.editorNotes.sig === sig && (
        (state.cache.editorZettels && state.cache.editorZettels.sig === sig) ||
        Boolean(src.id && (zettelCards || []).find((z) => z.id === src.id)?.aiLinkHints?.length)
      );
      if (hasBothCached) return;
      if (state.autoTried.editorSig === sig) return;
      state.autoTried.editorSig = sig;
      triggerCloudAiForEditorZettels(false, { silent: true });
    };
    if (immediate) state.editorAutoTimer = setTimeout(run, 150);
    else state.editorAutoTimer = setTimeout(run, 1000);
  }

  function collectPendingSourceNotesForEditor() {
    if (typeof draftZettelSourceNoteIds === "undefined" || !Array.isArray(draftZettelSourceNoteIds)) return [];
    const reasons = typeof draftZettelLinkReasons !== "undefined" && draftZettelLinkReasons ? draftZettelLinkReasons : {};
    const out = [];
    for (const nid of draftZettelSourceNoteIds) {
      const parsed = typeof parseLinkReason === "function" ? parseLinkReason(reasons[nid] || "") : { noteRel: "" };
      if (parsed.noteRel) continue;
      const n = (notes || []).find((x) => x.id === nid);
      if (!n) continue;
      out.push({
        id: n.id,
        book: String(n.book || "").slice(0, 32),
        quote: String(n.quote || "").slice(0, 120),
        thought: String(n.thought || "").slice(0, 60)
      });
      if (out.length >= 5) break;
    }
    return out;
  }

  function applyAutoSourceNoteRels(sourceRels) {
    if (!Array.isArray(sourceRels) || !sourceRels.length) return false;
    if (typeof draftZettelLinkReasons === "undefined" || !draftZettelLinkReasons) return false;
    let changed = false;
    for (const item of sourceRels) {
      if (!item || !item.id || !NOTE_REL_META[item.rel]) continue;
      const curRaw = draftZettelLinkReasons[item.id] || "";
      const parsed = typeof parseLinkReason === "function" ? parseLinkReason(curRaw) : { noteRel: "", text: curRaw };
      // 绝不覆盖用户已经手动选好的三标签
      if (parsed.noteRel) continue;
      const rm = NOTE_REL_META[item.rel];
      const text = (parsed.text || item.reason || "").trim();
      draftZettelLinkReasons[item.id] = text ? `${rm.prefix}${text}` : rm.badge;
      changed = true;
    }
    if (changed) {
      if (typeof renderZettelSourcePreview === "function") renderZettelSourcePreview();
      if (typeof renderZettelSelectedLinks === "function") renderZettelSelectedLinks();
      if (typeof saveZettelDraft === "function") saveZettelDraft();
    }
    return changed;
  }

  async function triggerCloudAiForEditorZettels(force = false, opts = {}) {
    const silent = Boolean(opts && opts.silent);
    if (!isCloudAiOnlinePrimary() || state.busy.editorZettels) return;
    const src = buildZettelSourceFromEditor();
    const srcNoteIds = typeof draftZettelSourceNoteIds !== "undefined" && Array.isArray(draftZettelSourceNoteIds) ? draftZettelSourceNoteIds : [];
    const sourceContext = srcNoteIds.slice(0, 2).map((nid) => {
      const n = (notes || []).find((x) => x.id === nid);
      return n ? `《${n.book || ""}》${String(n.quote || "").slice(0, 90)}${n.thought ? `（想法：${String(n.thought).slice(0, 45)}）` : ""}` : "";
    }).filter(Boolean).join("；");
    if (!src.title && !src.body && !sourceContext) {
      if (!silent && typeof showToast === "function") showToast("请先写一句观点标题或正文，再点击云端 AI 匹配");
      return;
    }
    const sig = buildEditorDraftSig(src);
    const curCardObj = src.id ? (zettelCards || []).find((z) => z.id === src.id) : null;
    const hasPresetZettels = !force && Boolean(curCardObj && Array.isArray(curCardObj.aiLinkHints) && curCardObj.aiLinkHints.length);
    if (!force && state.cache.editorNotes && state.cache.editorNotes.sig === sig && (hasPresetZettels || (state.cache.editorZettels && state.cache.editorZettels.sig === sig))) {
      renderCloudAiEditorBar();
      return;
    }

    const excludeIds = new Set(typeof draftZettelLinks !== "undefined" ? draftZettelLinks : []);
    if (src.id) excludeIds.add(src.id);
    const zettelCandidates = hasPresetZettels
      ? []
      : selectCandidateZettels(excludeIds, `${src.title} ${src.body} ${sourceContext} ${src.tags.join(" ")}`, 14, src.domains, src.keywords);
    const noteCandidates = selectCandidateNotesForEditor(14);
    const sourceNotes = collectPendingSourceNotesForEditor();
    if (!zettelCandidates.length && !noteCandidates.length && !sourceNotes.length) {
      if (!silent && typeof showToast === "function") showToast("当前没有可匹配的未关联永久卡或书摘");
      return;
    }

    const existingTags = typeof getAllAvailableTags === "function" ? getAllAvailableTags().slice(0, 40) : collectExistingZettelTags();
    state.busy.editorZettels = true;
    state.errors.editorZettels = "";
    renderCloudAiEditorBar();
    try {
      const data = await callCloudAiApi({
        action: "match",
        mode: "editor_combo",
        source: { ...src, sourceContext, existingTags },
        zettelCandidates,
        noteCandidates,
        sourceNotes
      });
      const metaPack = {
        sig,
        provider: data.provider,
        model: data.model,
        elapsedMs: data.elapsedMs || 0,
        usedToday: data.usedToday || 0,
        dailyLimit: data.dailyLimit || 500
      };
      if (zettelCandidates.length) {
        state.cache.editorZettels = { ...metaPack, matches: data.zettels || [] };
        state.cache.recZettels = state.cache.editorZettels;
      }
      state.cache.editorNotes = { ...metaPack, matches: data.notes || [] };
      state.cache.recNotes = state.cache.editorNotes;
      state.cache.editorSuggestedTags = { sig, tags: Array.isArray(data.tags) ? data.tags : [] };
      applyAutoSourceNoteRels(data.sourceRels || []);
      if (typeof renderZettelTagPicker === "function") renderZettelTagPicker();
      if (!silent && typeof showToast === "function") {
        const zCnt = (data.zettels || []).length;
        const nCnt = (data.notes || []).length;
        showToast(zCnt || nCnt ? `☁️ 云端 AI 找到 ${zCnt} 张永久卡 + ${nCnt} 条书摘` : "☁️ 云端 AI 分析完成：暂未发现强关联内容");
      }
    } catch (err) {
      state.errors.editorZettels = err && err.message ? err.message : "请求失败";
    } finally {
      state.busy.editorZettels = false;
      renderCloudAiEditorBar();
      renderCloudAiRecBar();
      // 若云端失败，立刻放开本机离线向量兜底显示
      if (state.errors.editorZettels && typeof scheduleDraftSemanticRecs === "function") {
        scheduleDraftSemanticRecs(true);
      } else if (typeof renderEditorSemanticPanel === "function") {
        renderEditorSemanticPanel();
      }
    }
  }

  // ==================== 位置 2：「✨ 智能推荐（书摘/卡片）」弹窗 ====================
  function renderCloudAiRecBar() {
    const bar = document.getElementById("zettelRecCloudAiBar");
    if (!bar) return;
    if (!isCloudAiOnlinePrimary()) {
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
      resultHtml = `<div class="cloud-ai-msg is-err">⚠️ ${esc(err)}（下方已自动切换本机推荐兜底）</div>`;
    } else if (busy && !cached) {
      resultHtml = `<div class="cloud-ai-msg">⏳ 云端 AI 正在自动为你精选最契合的${isNotes ? "书摘" : "永久卡"}…</div>`;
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
              ${hits.map((m) => renderCloudAiNoteItemHtml(m, "renderCloudAiRecBar(); renderCloudAiEditorBar();")).join("")}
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

  function autoLoadCloudAiForRecModal() {
    if (!isCloudAiOnlinePrimary()) return;
    const mode = typeof zettelRecMode !== "undefined" ? zettelRecMode : "notes";
    const isNotes = mode === "notes";
    if (isNotes ? state.busy.recNotes : state.busy.recZettels) return;
    const src = buildZettelSourceFromEditor();
    if (`${src.title}${src.body}`.trim().length < 4) return;
    const sig = buildEditorDraftSig(src);
    const existing = isNotes ? state.cache.recNotes : state.cache.recZettels;
    if (existing && existing.sig === sig) return;
    const key = `${mode}|${sig}`;
    if (state.autoTried.recKeys.has(key)) return;
    state.autoTried.recKeys.add(key);
    triggerCloudAiForRecModal(false, { silent: true });
  }

  async function triggerCloudAiForRecModal(force = false, opts = {}) {
    const silent = Boolean(opts && opts.silent);
    if (!isCloudAiOnlinePrimary()) return;
    const mode = typeof zettelRecMode !== "undefined" ? zettelRecMode : "notes";
    const isNotes = mode === "notes";
    if (isNotes ? state.busy.recNotes : state.busy.recZettels) return;

    const src = buildZettelSourceFromEditor();
    if (!src.title && !src.body) {
      if (!silent && typeof showToast === "function") showToast("请先写一句观点标题或正文，再点击云端 AI 精选");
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
      candidates = selectCandidateNotesForEditor(18);
    } else {
      const excludeIds = new Set(typeof draftZettelLinks !== "undefined" ? draftZettelLinks : []);
      if (src.id) excludeIds.add(src.id);
      candidates = selectCandidateZettels(excludeIds, `${src.title} ${src.body} ${src.tags.join(" ")}`, 18, src.domains, src.keywords);
    }
    if (!candidates.length) {
      if (!silent && typeof showToast === "function") showToast(isNotes ? "暂无可分析的候选书摘" : "暂无可分析的候选永久卡");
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
      if (typeof renderZettelNoteRecommendations === "function") renderZettelNoteRecommendations();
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

    const liveCached = state.cache.attachByNote.get(noteId) || null;
    const ne = typeof noteEdits !== "undefined" && noteEdits ? (noteEdits[noteId] || {}) : {};
    const presetCached = (!liveCached && Array.isArray(ne.aiAttachHints) && ne.aiAttachHints.length)
      ? { isPreset: true, elapsedMs: 0, matches: ne.aiAttachHints }
      : null;
    const cached = liveCached || presetCached;
    const online = isCloudAiOnlinePrimary();
    if (!online && !cached) {
      bar.classList.add("hidden");
      bar.replaceChildren();
      return;
    }
    const busy = state.busy.attachNote;
    const err = state.errors.attachNote;

    bar.classList.remove("hidden");
    let bodyHtml = "";
    if (err) {
      bodyHtml = `<div class="cloud-ai-msg is-err">⚠️ ${esc(err)}（已切回下方本机列表兜底）</div>`;
    } else if (busy && !cached) {
      bodyHtml = `<div class="cloud-ai-msg">⏳ 云端 AI 正在自动判断最适合挂入哪张永久卡…</div>`;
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

    const metaNote = cached
      ? (cached.isPreset ? `<span class="cloud-ai-preset-tag">⚡ 离线预制 · 0ms</span>` : `<span class="cloud-ai-meta">${esc(formatProviderBadge(cached))}</span>`)
      : "";
    bar.innerHTML = `
      <div class="cloud-ai-head">
        <button type="button" class="cloud-ai-trigger-btn" onclick="triggerCloudAiForAttachNote(true)" ${busy ? "disabled" : ""}>
          ${busy ? "⏳ 云端 AI 分析该挂哪张卡…" : (cached ? "🔄 实时重新分析挂入" : "☁️ 云端 AI 帮选挂哪张永久卡")}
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

  function autoLoadCloudAiForAttachNote() {
    const noteId = typeof attachingNoteId !== "undefined" ? attachingNoteId : "";
    if (!isCloudAiOnlinePrimary() || !noteId || state.busy.attachNote) return;
    if (state.cache.attachByNote.has(noteId)) return;
    const ne = typeof noteEdits !== "undefined" && noteEdits ? (noteEdits[noteId] || {}) : {};
    if (Array.isArray(ne.aiAttachHints) && ne.aiAttachHints.length) return;
    if (state.autoTried.attachNoteIds.has(noteId)) return;
    state.autoTried.attachNoteIds.add(noteId);
    triggerCloudAiForAttachNote(false, { silent: true });
  }

  async function triggerCloudAiForAttachNote(force = false, opts = {}) {
    const silent = Boolean(opts && opts.silent);
    const noteId = typeof attachingNoteId !== "undefined" ? attachingNoteId : "";
    if (!isCloudAiOnlinePrimary() || !noteId || state.busy.attachNote) return;
    if (!force && state.cache.attachByNote.has(noteId)) {
      renderCloudAiAttachBar();
      return;
    }
    const n = (notes || []).find((x) => x.id === noteId);
    if (!n) return;
    const ne = typeof noteEdits !== "undefined" && noteEdits ? (noteEdits[n.id] || {}) : {};
    const extra = ne.extra ? String(ne.extra) : "";
    const candidates = selectCandidateZettels(new Set(), `${n.quote || ""} ${n.thought || ""} ${extra}`, 18, ne.aiDomains || [], ne.aiKeywords || []);
    if (!candidates.length) {
      if (!silent && typeof showToast === "function") showToast("还没有可挂入的永久卡");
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
      if (state.errors.attachNote && typeof renderAttachZettelList === "function") {
        renderAttachZettelList();
      }
    }
  }

  // ==================== 位置 4：纸卡叠栈「🔍 发现潜在未链接关联」 ====================
  function getCloudAiDeckSectionHtml(card, paneIdx) {
    if (!hasCloudAiKey() || !card || !card.id) return "";
    const liveCached = state.cache.deckByCard.get(card.id) || null;
    const presetCached = (!liveCached && Array.isArray(card.aiLinkHints) && card.aiLinkHints.length)
      ? { isPreset: true, elapsedMs: 0, matches: card.aiLinkHints }
      : null;
    const cached = liveCached || presetCached;
    const online = isCloudAiOnlinePrimary();
    if (!online && !cached) return "";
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
      bodyHtml = `<div class="cloud-ai-msg is-err">⚠️ ${esc(err)}（已切回本机离线推荐兜底）</div>`;
    } else if (busy && !hits.length) {
      bodyHtml = `<div class="cloud-ai-msg">⏳ 云端 AI 正在自动寻找这张卡的潜在关联与东西南北方位…</div>`;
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

    const metaNote = cached
      ? (cached.isPreset ? `<span class="cloud-ai-preset-tag">⚡ 离线预制 · 0ms</span>` : `<span class="cloud-ai-meta">${esc(formatProviderBadge(cached))}</span>`)
      : "";
    return `
      <div class="cloud-ai-deck-box">
        <div class="cloud-ai-head">
          <button type="button" class="cloud-ai-trigger-btn" onclick="triggerCloudAiForDeckCard('${eAttr(card.id)}', true)" ${busy ? "disabled" : ""}>
            ${busy ? "⏳ 云端 AI 寻找潜在关联…" : (cached ? "🔄 实时重新找关联" : "☁️ 云端 AI 发现潜在关联与方位")}
          </button>
          ${metaNote}
        </div>
        ${bodyHtml}
      </div>
    `;
  }

  function autoLoadCloudAiForDeckCard(cardId) {
    if (!isCloudAiOnlinePrimary() || !cardId || state.busy.deckCardId) return;
    if (state.cache.deckByCard.has(cardId)) return;
    const card = (zettelCards || []).find((z) => z.id === cardId);
    if (!card) return;
    if (Array.isArray(card.aiLinkHints) && card.aiLinkHints.length) return;
    if (state.autoTried.deckCardIds.has(cardId)) return;
    state.autoTried.deckCardIds.add(cardId);
    triggerCloudAiForDeckCard(encodeURIComponent(cardId), false, { silent: true });
  }

  async function triggerCloudAiForDeckCard(encodedCardId, force = false, opts = {}) {
    const silent = Boolean(opts && opts.silent);
    const cardId = decodeURIComponent(encodedCardId || "");
    if (!isCloudAiOnlinePrimary() || !cardId || state.busy.deckCardId) return;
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
    const candidates = selectCandidateZettels(excludeIds, `${card.title || ""} ${card.body || ""} ${(card.tags || []).join(" ")}`, 18, card.aiDomains || [], card.aiKeywords || []);
    if (!candidates.length) {
      if (!silent && typeof showToast === "function") showToast("这张卡已和现有卡片充分关联，没有更多候选卡");
      return;
    }

    state.busy.deckCardId = cardId;
    state.errors.deckByCard.delete(cardId);
    if (typeof renderCurrentCardPreview === "function") renderCurrentCardPreview(true);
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
      if (typeof renderCurrentCardPreview === "function") renderCurrentCardPreview(true);
    }
  }

  // 网络通断实时联动：断网自动显露本地向量兜底，恢复联网自动切回高速云端 AI
  if (typeof window.addEventListener === "function") {
    window.addEventListener("online", () => {
      state.errors.editorZettels = "";
      state.errors.recModal = "";
      state.errors.attachNote = "";
      state.errors.deckByCard.clear();
      refreshAllCloudAiSurfaces();
    });
    window.addEventListener("offline", () => {
      refreshAllCloudAiSurfaces();
      if (typeof scheduleDraftSemanticRecs === "function") scheduleDraftSemanticRecs(true);
    });
  }

  window.parseAiTagListInput = parseTagListInput;
  window.mergeUniqueAiTerms = mergeUniqueTerms;
  window.hasCloudAiKey = hasCloudAiKey;
  window.isCloudAiOnlinePrimary = isCloudAiOnlinePrimary;
  window.shouldSuppressLocalAiUi = shouldSuppressLocalAiUi;
  window.setCloudAiProviderPref = setCloudAiProviderPref;
  window.refreshCloudAiSettingsUI = refreshCloudAiSettingsUI;
  window.renderCloudAiBatchWorkbench = renderBatchWorkbench;
  window.startCloudAiBatch = startCloudAiBatch;
  window.stopCloudAiBatch = stopCloudAiBatch;
  window.undoLastBatchTagNotes = undoLastBatchTagNotes;
  window.copyOfflineAiBatchPrompt = copyOfflineAiBatchPrompt;
  window.exportPendingDataForOfflineAi = exportPendingDataForOfflineAi;
  window.applyOfflineAiPatchObject = applyOfflineAiPatchObject;
  window.importOfflineAiPatchFile = importOfflineAiPatchFile;
  window.getOfflinePendingPackage = getOfflinePendingPackage;
  window.saveAndTestCloudAiKey = saveAndTestCloudAiKey;
  window.clearCloudAiKey = clearCloudAiKey;
  window.getCloudAiSuggestedTags = getCloudAiSuggestedTags;
  window.spawnSeedFromCloudAiNote = spawnSeedFromCloudAiNote;
  window.renderCloudAiEditorBar = renderCloudAiEditorBar;
  window.scheduleAutoCloudAiForEditorZettels = scheduleAutoCloudAiForEditorZettels;
  window.triggerCloudAiForEditorZettels = triggerCloudAiForEditorZettels;
  window.renderCloudAiRecBar = renderCloudAiRecBar;
  window.autoLoadCloudAiForRecModal = autoLoadCloudAiForRecModal;
  window.triggerCloudAiForRecModal = triggerCloudAiForRecModal;
  window.renderCloudAiAttachBar = renderCloudAiAttachBar;
  window.autoLoadCloudAiForAttachNote = autoLoadCloudAiForAttachNote;
  window.triggerCloudAiForAttachNote = triggerCloudAiForAttachNote;
  window.getCloudAiDeckSectionHtml = getCloudAiDeckSectionHtml;
  window.autoLoadCloudAiForDeckCard = autoLoadCloudAiForDeckCard;
  window.triggerCloudAiForDeckCard = triggerCloudAiForDeckCard;
})();
