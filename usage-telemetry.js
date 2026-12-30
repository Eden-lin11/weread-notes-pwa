// ==================== 本地功能使用量统计与 AI 产品复盘导出模块 ====================
// 100% 本地匿名计数：仅记录“功能 ID -> 每日点击/完成次数”，绝不保存书名、划线、卡片正文或密钥。
(function initUsageTelemetryModule() {
  const STORAGE_KEY = "wr_usage_telemetry_v1";
  const MAX_DAYS = 180;
  const SESSION_GAP_MS = 30 * 60 * 1000;

  // 全站核心功能目录（按板块归类，确保导出时能完整暴露“0 次使用 / 极少使用”的功能）
  const FEATURE_CATALOG = [
    // 1. 随机回顾
    { key: "nav.review", group: "🎲 随机回顾", name: "进入随机回顾页", desc: "底部切换至随机回顾" },
    { key: "review.mode_digest", group: "🎲 随机回顾", name: "消化新书摘模式", desc: "顶部切到消化新书摘" },
    { key: "review.mode_zettel", group: "🎲 随机回顾", name: "重温永久卡模式", desc: "顶部切到重温永久卡" },
    { key: "review.mode_muted", group: "🎲 随机回顾", name: "查看阅读随记列表", desc: "顶部切到阅读随记列表" },
    { key: "review.tts_speak", group: "🎲 随机回顾", name: "语音朗读书摘", desc: "点击书摘右下角喇叭本地朗读" },
    { key: "review.kpi_thought", group: "🎲 随机回顾", name: "筛选·带个人想法", desc: "看板筛选高价值带想法书摘" },
    { key: "review.kpi_all", group: "🎲 随机回顾", name: "筛选·新鲜优先", desc: "看板切回全部新鲜书摘" },
    { key: "review.kpi_untagged", group: "🎲 随机回顾", name: "筛选·仅未打标", desc: "看板筛选尚未打标书摘" },
    { key: "review.collision", group: "🎲 随机回顾", name: "双卡碰撞", desc: "随机双卡跨书灵感碰撞" },
    { key: "review.shuffle", group: "🎲 随机回顾", name: "换一组 / 换一张", desc: "刷新当前随机书摘或重温卡" },
    { key: "review.tag_toggle", group: "🎲 随机回顾", name: "书摘打标签分流", desc: "点击洞察/方法/知识/金句/随记标签" },
    { key: "review.extra_note", group: "🎲 随机回顾", name: "补充整理备注", desc: "给书摘写现在的新想法备注" },
    { key: "review.revisit_consolidate", group: "🎲 随机回顾", name: "重温卡·已巩固", desc: "在重温模式标记永久卡已巩固" },

    // 2. 书架与年度
    { key: "nav.shelf", group: "📚 书架与年度", name: "进入书架与年度", desc: "底部切换至书架与年度" },
    { key: "shelf.year_pill", group: "📚 书架与年度", name: "年份 / 月份胶囊", desc: "按年份或月份筛选统计与书单" },
    { key: "shelf.status_kpi", group: "📚 书架与年度", name: "书架状态看板", desc: "切换全部在架/已读完/在读中/已弃读" },
    { key: "shelf.view_wall", group: "📚 书架与年度", name: "封面墙 / 列表切换", desc: "在单列书单与封面画廊墙间切换" },
    { key: "shelf.open_book", group: "📚 书架与年度", name: "进入单书详情页", desc: "点击书籍查看进度、书评与划线" },
    { key: "shelf.quick_score_open", group: "📚 书架与年度", name: "打开快捷评分", desc: "点击我的评分/豆瓣分打开滑块弹窗" },
    { key: "shelf.quick_score_save", group: "📚 书架与年度", name: "完成快捷评分", desc: "保存评分数值" },
    { key: "shelf.douban_lookup", group: "📚 书架与年度", name: "豆瓣查分 / 批量查", desc: "自动或手动查询豆瓣评分" },
    { key: "shelf.ai_fill", group: "📚 书架与年度", name: "AI 批量补全数据", desc: "展开并复制/导入缺失字数与豆瓣分" },
    { key: "shelf.annual_report", group: "📚 书架与年度", name: "互动翻页年度报告", desc: "打开全屏翻页年度阅读报告" },

    // 3. 卢曼卡片盒与图谱
    { key: "nav.vault", group: "🗂️ 卡片盒与图谱", name: "进入卢曼卡片笔记盒", desc: "底部切换至卡片笔记盒" },
    { key: "vault.mode_zettel", group: "🗂️ 卡片盒与图谱", name: "切到永久卡列表", desc: "一级板块：永久卡" },
    { key: "vault.mode_moc", group: "🗂️ 卡片盒与图谱", name: "切到主题索引 (MOC)", desc: "一级板块：主题索引" },
    { key: "vault.mode_graph", group: "🗂️ 卡片盒与图谱", name: "切到关系图谱", desc: "一级板块：关系图谱" },
    { key: "vault.mode_lit", group: "🗂️ 卡片盒与图谱", name: "切到书摘整理", desc: "一级板块：书摘整理" },
    { key: "vault.kpi_filter", group: "🗂️ 卡片盒与图谱", name: "整理看板筛选", desc: "点全部/雏形/孤立/未归主题/待转化" },
    { key: "vault.type_chip", group: "🗂️ 卡片盒与图谱", name: "观点卡 / 概念卡筛选", desc: "点击观点卡或概念卡胶囊筛选" },
    { key: "vault.draft_box", group: "🗂️ 卡片盒与图谱", name: "打开闪念草稿箱", desc: "查看待整理的临时草稿" },
    { key: "deck.open", group: "🗂️ 卡片盒与图谱", name: "打开实体纸卡叠栈", desc: "点击胶囊或按钮进入纸卡叠栈" },
    { key: "deck.step", group: "🗂️ 卡片盒与图谱", name: "叠栈顺藤摸瓜翻卡", desc: "在叠栈里点击上下左右关联卡继续漫游" },
    { key: "graph.fullscreen", group: "🗂️ 卡片盒与图谱", name: "图谱全屏", desc: "关系图谱进入或退出全屏" },
    { key: "graph.landscape", group: "🗂️ 卡片盒与图谱", name: "图谱手机横屏", desc: "图谱全屏下切换横屏/竖屏布局" },
    { key: "graph.trail_nav", group: "🗂️ 卡片盒与图谱", name: "图谱星轨溯源", desc: "点击星轨回跳 ↩ / 看全貌 🔭 / 清除" },

    // 4. 卡片写作与双链转化
    { key: "zettel.open_editor", group: "🧬 建卡与双链", name: "打开永久卡编辑器", desc: "新建或编辑永久卡" },
    { key: "zettel.refine_from_note", group: "🧬 建卡与双链", name: "书摘「提炼永久卡」", desc: "从随机回顾/详情/书摘整理点提炼" },
    { key: "zettel.save", group: "🧬 建卡与双链", name: "保存永久卡", desc: "点击保存正式永久卡" },
    { key: "zettel.save_seed", group: "🧬 建卡与双链", name: "暂存 / 衍生雏形卡", desc: "保存为雏形或顺手记下一张雏形" },
    { key: "zettel.compass_pick", group: "🧬 建卡与双链", name: "选东西南北罗盘方位", desc: "在编辑器中点选 ⬆️溯源/⬇️延伸/⬅️类比/➡️碰撞" },
    { key: "zettel.ai_link", group: "🧬 建卡与双链", name: "本地 AI 语义双链", desc: "在编辑器中使用语义推荐建立双链" },
    { key: "zettel.cloud_ai", group: "🧬 建卡与双链", name: "私人云端 AI 匹配", desc: "点击触发 Cloudflare Workers AI 语义匹配与方位推荐" },
    { key: "attach.open", group: "🧬 建卡与双链", name: "打开「挂入已有卡」", desc: "从书摘点挂入已有永久卡" },
    { key: "attach.confirm", group: "🧬 建卡与双链", name: "完成书摘挂入", desc: "确认将书摘挂入目标永久卡" },
    { key: "moc.open_editor", group: "🧬 建卡与双链", name: "打开主题索引编辑器", desc: "新建、编辑或一键涌现主题索引" },
    { key: "moc.save", group: "🧬 建卡与双链", name: "保存主题索引 (MOC)", desc: "完成保存主题索引卡" },
    { key: "quick_capture.open", group: "🧬 建卡与双链", name: "点右下角「＋ 闪念」", desc: "打开快速闪念/直建入口" },
    { key: "quick_capture.save", group: "🧬 建卡与双链", name: "完成闪念保存", desc: "提交保存闪念或直接建卡" },

    // 5. 同步、备份与工具
    { key: "sync.quick", group: "⚙️ 同步与工具", name: "微信读书同步 / 导入", desc: "顶栏导入最新或设置页开始同步/粘贴导入" },
    { key: "settings.open", group: "⚙️ 同步与工具", name: "打开设置弹窗", desc: "顶栏点击设置" },
    { key: "backup.export_json", group: "⚙️ 同步与工具", name: "导出备份 (.json)", desc: "导出全量备份或查看7天自动快照" },
    { key: "backup.export_obsidian", group: "⚙️ 同步与工具", name: "导出 Obsidian (.zip)", desc: "导出知识库 Markdown 压缩包" },
    { key: "tools.trash", group: "⚙️ 同步与工具", name: "打开回收站", desc: "查看或恢复已删/弃读内容" },
    { key: "tools.tag_manager", group: "⚙️ 同步与工具", name: "打开标签管理", desc: "管理书摘用途标签与永久卡主题标签" },
    { key: "tools.manual", group: "⚙️ 同步与工具", name: "查看帮助 / 使用手册", desc: "点击 ❓ 浮窗说明或打开完整使用手册" },
    { key: "tools.dev_studio", group: "⚙️ 同步与工具", name: "开启可视化开发者模式", desc: "打开界面调优与导出修改单工具" }
  ];

  const FUNNEL_PAIRS = [
    { name: "永久卡新建/提炼 → 保存完成", startKeys: ["zettel.open_editor", "zettel.refine_from_note"], endKeys: ["zettel.save", "zettel.save_seed"], hint: "若完成率偏低，可能说明编辑器字段过多或双链操作太打断心流" },
    { name: "书摘挂入弹窗 → 确认挂入", startKeys: ["attach.open"], endKeys: ["attach.confirm"], hint: "若打开多、确认少，可能说明在已有卡片中寻找挂靠目标太费劲" },
    { name: "主题索引 (MOC) 编辑 → 保存", startKeys: ["moc.open_editor"], endKeys: ["moc.save"], hint: "评估 MOC 编排流程是否顺畅" },
    { name: "＋ 闪念入口 → 提交保存", startKeys: ["quick_capture.open"], endKeys: ["quick_capture.save"], hint: "评估快速捕捉入口是否够轻" },
    { name: "快捷评分弹窗 → 保存评分", startKeys: ["shelf.quick_score_open"], endKeys: ["shelf.quick_score_save"], hint: "评估打分交互是否顺手" },
    { name: "纸卡叠栈打开 → 继续翻卡漫游", startKeys: ["deck.open"], endKeys: ["deck.step"], hint: "比值越高说明用户越常通过四象限顺藤摸瓜翻阅多张卡" }
  ];

  const CATALOG_MAP = new Map(FEATURE_CATALOG.map((it) => [it.key, it]));
  let _saveTimer = null;
  let _currentRangeDays = 30;
  let _store = loadStore();

  function getTodayKey() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function loadStore() {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && parsed.days && typeof parsed.days === "object") {
          return parsed;
        }
      }
    } catch (_) {}
    return { version: 1, firstSeenDate: getTodayKey(), lastSessionAt: 0, days: {} };
  }

  function pruneOldDays() {
    const keys = Object.keys(_store.days || {}).sort();
    if (keys.length > MAX_DAYS) {
      keys.slice(0, keys.length - MAX_DAYS).forEach((k) => delete _store.days[k]);
    }
  }

  function flushSave() {
    _saveTimer = null;
    try {
      pruneOldDays();
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(_store));
    } catch (_) {}
  }

  function scheduleSave() {
    if (_saveTimer) return;
    _saveTimer = setTimeout(flushSave, 700);
  }

  function ensureDayBucket(dayKey) {
    if (!_store.days) _store.days = {};
    if (!_store.days[dayKey] || typeof _store.days[dayKey] !== "object") {
      _store.days[dayKey] = { sessions: 0, events: {} };
    }
    if (!_store.days[dayKey].events) _store.days[dayKey].events = {};
    return _store.days[dayKey];
  }

  function recordSessionStart() {
    const now = Date.now();
    const today = getTodayKey();
    if (!_store.firstSeenDate) _store.firstSeenDate = today;
    if (!Number(_store.lastSessionAt) || now - Number(_store.lastSessionAt) > SESSION_GAP_MS) {
      const b = ensureDayBucket(today);
      b.sessions = Number(b.sessions || 0) + 1;
      _store.lastSessionAt = now;
      scheduleSave();
    }
  }

  function trackFeatureUsage(key, count = 1) {
    if (!key || !CATALOG_MAP.has(key)) return;
    const today = getTodayKey();
    if (!_store.firstSeenDate) _store.firstSeenDate = today;
    const b = ensureDayBucket(today);
    b.events[key] = Number(b.events[key] || 0) + Math.max(1, Number(count) || 1);
    scheduleSave();
  }
  window.trackFeatureUsage = trackFeatureUsage;

  // 零侵入自动采集：在捕获阶段解析元素 id / onclick / class，不影响原业务交互且忽略 Dev Studio 点击
  function detectEventKeyFromElement(el) {
    if (!el || el.nodeType !== 1) return "";
    if (el.closest("#devStudioRoot, #devStudioPinLayer, #usageStatsModal")) return "";
    const target = el.closest("button, a, .shelf-card, .shelf-wall-card, .deck-rel-card, .deck-spine, .zettel-link-pill, .book-zettel-hub-chip, .linked-status-pill, .moc-seq-item");
    if (!target) return "";
    const id = target.id || "";
    const oc = target.getAttribute("onclick") || "";

    if (id === "topQuickSyncBtn" || oc.includes("runWeReadQuickSync") || oc.includes("runWeReadIncrementalSync") || oc.includes("importPastedWeReadNotes")) return "sync.quick";
    if (id === "topSettingsBtn" || oc.includes("openSettingsModal")) return "settings.open";
    if (id === "quickCaptureFab" || oc.includes("openQuickCaptureModal")) return "quick_capture.open";
    if (id === "openAnnualReportBtn" || id === "settingsAnnualReportBtn" || oc.includes("openAnnualReportModal")) return "shelf.annual_report";
    if (id === "devStudioToggleBtn" || oc.includes("toggleDevStudioMode")) return "tools.dev_studio";
    if (id === "batchDoubanBtn" || oc.includes("startBatchDoubanLookup") || oc.includes("fetchDoubanRating") || oc.includes("openBookInDouban")) return "shelf.douban_lookup";
    if (id === "zettelPrimarySaveBtn" || oc.includes("saveZettelModal(")) {
      return oc.includes("keepAsSeed") ? "zettel.save_seed" : "zettel.save";
    }
    if (id === "zettelSaveAsSeedBtn" || oc.includes("openSpawnSeedModal") || oc.includes("confirmAddSpawnSeed")) return "zettel.save_seed";
    if (id === "quickScoreSubmitBtn") return "shelf.quick_score_save";

    if (oc.includes("switchTab('review')") || oc.includes('switchTab("review")')) return "nav.review";
    if (oc.includes("switchTab('shelf')") || oc.includes('switchTab("shelf")')) return "nav.shelf";
    if (oc.includes("switchTab('vault')") || oc.includes('switchTab("vault")')) return "nav.vault";

    if (oc.includes("switchReviewMode('digest')")) return "review.mode_digest";
    if (oc.includes("switchReviewMode('zettel')")) return "review.mode_zettel";
    if (oc.includes("switchReviewMode('muted')")) return "review.mode_muted";
    if (oc.includes("toggleSpeakNote(")) return "review.tts_speak";
    if (oc.includes("selectReviewPoolKpi('thought')") || oc.includes("toggleReviewThoughtOnly")) return "review.kpi_thought";
    if (oc.includes("selectReviewPoolKpi('all')")) return "review.kpi_all";
    if (oc.includes("selectReviewPoolKpi('untagged')")) return "review.kpi_untagged";
    if (oc.includes("selectReviewPoolKpi('collision')") || oc.includes("openCollisionModal")) return "review.collision";
    if (oc.includes("pickFiveNotes") || oc.includes("pickRevisitZettelCard")) return "review.shuffle";
    if (oc.includes("toggleCardTag(") || oc.includes("toggleCardEditorTag(")) return "review.tag_toggle";
    if (oc.includes("openReviewExtraBox") || oc.includes("saveCardExtra")) return "review.extra_note";
    if (oc.includes("markRevisitCardConsolidated")) return "review.revisit_consolidate";

    if (oc.includes("selectAnnualYear(")) return "shelf.year_pill";
    if (oc.includes("selectShelfStatus(")) return "shelf.status_kpi";
    if (oc.includes("setShelfViewMode(") || oc.includes("toggleShelfViewMode")) return "shelf.view_wall";
    if (oc.includes("openBookDetail(") || oc.includes("openBookFromAnywhere(")) return "shelf.open_book";
    if (oc.includes("openQuickScoreDialog(")) return "shelf.quick_score_open";
    if (oc.includes("toggleAiHelper") || oc.includes("copyAiPrompt") || oc.includes("importAiJson")) return "shelf.ai_fill";

    if (oc.includes("switchVaultMode('zettel')")) return "vault.mode_zettel";
    if (oc.includes("switchVaultMode('moc')")) return "vault.mode_moc";
    if (oc.includes("switchVaultMode('graph')")) return "vault.mode_graph";
    if (oc.includes("switchVaultMode('lit')")) return "vault.mode_lit";
    if (oc.includes("jumpWeeklyPipeline('drafts')") || oc.includes("toggleZettelDraftBox")) return "vault.draft_box";
    if (oc.includes("jumpWeeklyPipeline(")) return "vault.kpi_filter";
    if (oc.includes("setZettelFilter(") && target.closest("#zettelFilterStrip")) return "vault.type_chip";

    if (oc.includes("toggleGraphFullscreen")) return "graph.fullscreen";
    if (oc.includes("toggleGraphLandscape")) return "graph.landscape";
    if (oc.includes("stepBackGraphTrail") || oc.includes("fitGraphTrailToView") || oc.includes("clearGraphTrail")) return "graph.trail_nav";

    if (oc.includes("openCardPreview(")) {
      return target.closest("#graphPreviewModal") ? "deck.step" : "deck.open";
    }
    if (target.closest("#graphPreviewModal") && (target.classList.contains("deck-spine") || target.classList.contains("deck-rel-card"))) {
      return "deck.step";
    }

    if (oc.includes("openZettelFromNote(") || oc.includes("refineZettelFromNoteEdit")) return "zettel.refine_from_note";
    if (oc.includes("openZettelModal(")) return "zettel.open_editor";
    if (oc.includes("toggleDraftCompassDir(") || oc.includes("setSpawnSeedDir(")) return "zettel.compass_pick";
    if (oc.includes("addSemanticRecLink(") || oc.includes("toggleLocalAiSemantic") || oc.includes("toggleLocalAiEnabled")) return "zettel.ai_link";
    if (oc.includes("triggerCloudAiFor")) return "zettel.cloud_ai";
    if (oc.includes("openAttachZettelModal(") || oc.includes("attachZettelFromNoteEdit")) return "attach.open";
    if (oc.includes("confirmAttachNoteToZettel(") || oc.includes("quickAttachNoteToExistingZettel")) return "attach.confirm";
    if (oc.includes("openMocModal(") || oc.includes("createMocFromSuggestedTag")) return "moc.open_editor";
    if (oc.includes("saveMocModal(")) return "moc.save";
    if (oc.includes("saveQuickCapture")) return "quick_capture.save";

    if (oc.includes("exportFullBackup") || oc.includes("toggleAutoSnapshotsList")) return "backup.export_json";
    if (oc.includes("exportZettelKnowledgeBaseMd")) return "backup.export_obsidian";
    if (oc.includes("openTrashModal")) return "tools.trash";
    if (oc.includes("openTagManagerModal")) return "tools.tag_manager";
    if (oc.includes("openContextualHelp") || oc.includes("openHelpPopover") || oc.includes("openHelpGuide") || oc.includes("openFullManual")) return "tools.manual";
    return "";
  }

  document.addEventListener("click", (e) => {
    const key = detectEventKeyFromElement(e.target);
    if (key) trackFeatureUsage(key);
  }, true);

  document.addEventListener("submit", (e) => {
    if (e.target && e.target.id === "quickScoreForm") {
      trackFeatureUsage("shelf.quick_score_save");
    }
  }, true);

  window.addEventListener("pagehide", flushSave);

  // 聚合指定天数内的使用统计
  function aggregateTelemetry(rangeDays) {
    const allDays = Object.keys(_store.days || {}).sort();
    let cutoff = "";
    if (rangeDays > 0) {
      const d = new Date();
      d.setDate(d.getDate() - (rangeDays - 1));
      const pad = (n) => String(n).padStart(2, "0");
      cutoff = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    }
    const matchedDays = cutoff ? allDays.filter((k) => k >= cutoff) : allDays;
    const totals = {};
    const activeDaysByKey = {};
    let totalSessions = 0;
    let totalEvents = 0;

    FEATURE_CATALOG.forEach((f) => {
      totals[f.key] = 0;
      activeDaysByKey[f.key] = 0;
    });

    matchedDays.forEach((dayKey) => {
      const bucket = _store.days[dayKey] || {};
      totalSessions += Number(bucket.sessions || 0);
      const ev = bucket.events || {};
      Object.keys(ev).forEach((k) => {
        const n = Number(ev[k] || 0);
        if (n <= 0) return;
        totals[k] = (totals[k] || 0) + n;
        activeDaysByKey[k] = (activeDaysByKey[k] || 0) + 1;
        totalEvents += n;
      });
    });

    const items = FEATURE_CATALOG.map((f) => {
      const count = totals[f.key] || 0;
      const daysUsed = activeDaysByKey[f.key] || 0;
      const share = totalEvents > 0 ? ((count / totalEvents) * 100).toFixed(1) : "0.0";
      return { ...f, count, daysUsed, share };
    });

    const funnels = FUNNEL_PAIRS.map((fp) => {
      const start = fp.startKeys.reduce((acc, k) => acc + (totals[k] || 0), 0);
      const end = fp.endKeys.reduce((acc, k) => acc + (totals[k] || 0), 0);
      const rate = start > 0 ? `${Math.round((end / start) * 100)}%` : "—";
      return { name: fp.name, start, end, rate, hint: fp.hint };
    });

    return {
      rangeDays,
      rangeLabel: rangeDays > 0 ? `近 ${rangeDays} 天` : "全部历史记录",
      firstSeenDate: _store.firstSeenDate || getTodayKey(),
      today: getTodayKey(),
      activeDays: matchedDays.length,
      totalSessions,
      totalEvents,
      items,
      funnels,
      usedCount: items.filter((x) => x.count > 0).length,
      zeroCount: items.filter((x) => x.count === 0).length,
      dayKeys: matchedDays
    };
  }

  function buildAiAnalysisReport(rangeDays) {
    flushSave();
    const agg = aggregateTelemetry(rangeDays);
    const appVer = (typeof APP_VERSION !== "undefined" ? APP_VERSION : "v2.4.0") + " · " + (typeof APP_BUILD !== "undefined" ? APP_BUILD : "");
    const libStats = {
      books: typeof books !== "undefined" && Array.isArray(books) ? books.length : 0,
      notes: typeof notes !== "undefined" && Array.isArray(notes) ? notes.length : 0,
      zettels: typeof zettelCards !== "undefined" && Array.isArray(zettelCards) ? zettelCards.length : 0,
      mocs: typeof mocCards !== "undefined" && Array.isArray(mocCards) ? mocCards.length : 0,
      drafts: typeof zettelDrafts !== "undefined" && Array.isArray(zettelDrafts) ? zettelDrafts.length : 0
    };

    const topUsed = [...agg.items].filter((x) => x.count > 0).sort((a, b) => b.count - a.count);
    const lowOrZero = [...agg.items].filter((x) => x.count <= 2).sort((a, b) => a.count - b.count);

    const lines = [
      `# 📊 功能使用量统计与产品减法诊断报告（${agg.rangeLabel}）`,
      "",
      "> **🤖 给 AI 的分析指令（请严格按以下要求分析本报告）**：",
      "> 你是一位资深个人知识管理（PKM / 卢曼卡片盒）产品经理兼交互体验顾问。以下是我在自己使用的「微信读书笔记整理 & 卢曼卡片笔记盒 PWA」中记录的真实后台功能使用数据（不含任何个人笔记隐私内容）。",
      "> 请你**批判性地、实话实说地**帮我做一次产品体检，避免客套迎合，并按以下 5 个部分输出：",
      "> 1. **核心高频工作流画像**：根据高频操作分布，还原我平时最真实的使用路径，并指出哪些高频动作还可以再减少 1~2 次点击或缩短路径。",
      "> 2. **低频与 0 使用功能诊断**：逐一审视「0 次使用」和「极低频（1~2 次）」的功能，明确区分两类原因——① **真实无需求/过度设计**（建议直接砍掉或深度折叠）；② **卡片盒核心价值高但入口隐蔽/操作繁琐导致用不起来**（例如挂入已有卡、东西南北罗盘、MOC、纸卡叠栈、图谱横屏/星轨等）。",
      "> 3. **操作繁琐度与放弃漏斗排查**：重点分析下方「关键操作完成漏斗」中打开多、完成少的环节，推测卡在哪里，并给出具体减步骤的交互改进方案。",
      "> 4. **可执行改造清单（按 ROI 排序）**：直接给出表格：`功能名 | 建议动作（保留强化 / 降级收纳 / 建议移除 / 简化交互） | 原因与具体改法`。",
      "> 5. **反问我 2~3 个关键问题**：针对数据里看不出真实动机的 0 使用或低频功能，直接向我提问确认，方便我们定下下一版的精简与优化方案。",
      "",
      "---",
      "",
      "## 1. 统计周期与知识库概览（仅脱敏计数）",
      `- 导出时间：${typeof nowStamp === "function" ? nowStamp() : agg.today}`,
      `- 应用版本：${appVer}`,
      `- 统计窗口：**${agg.rangeLabel}**（记录起始日：${agg.firstSeenDate}，窗口内活跃 **${agg.activeDays}** 天，打开 **${agg.totalSessions}** 次，总计记录功能交互 **${agg.totalEvents}** 次）`,
      `- 已追踪全站功能总数：**${agg.items.length}** 项（已使用 **${agg.usedCount}** 项 · 0 次使用 **${agg.zeroCount}** 项）`,
      `- 当前知识库规模：书籍 ${libStats.books} 本 · 划线书摘 ${libStats.notes} 条 · 永久卡 ${libStats.zettels} 张 · 主题索引 ${libStats.mocs} 张 · 闪念草稿 ${libStats.drafts} 条`,
      "",
      "## 2. 关键操作完成漏斗（识别繁琐卡点）",
      "| 操作流程 | 启动/打开次数 | 完成/保存次数 | 转化率 | 诊断提示 |",
      "|---|---:|---:|---:|---|",
      ...agg.funnels.map((f) => `| ${f.name} | ${f.start} | ${f.end} | ${f.rate} | ${f.hint} |`),
      "",
      "## 3. 高频功能排行（Top 12）",
      ...(topUsed.length
        ? [
            "| 排名 | 板块 | 功能名称 | 次数 | 占比 | 活跃天数 |",
            "|---:|---|---|---:|---:|---:|",
            ...topUsed.slice(0, 12).map((x, idx) => `| ${idx + 1} | ${x.group} | ${x.name} | ${x.count} | ${x.share}% | ${x.daysUsed} 天 |`)
          ]
        : ["- 当前统计周期内暂无已记录的操作数据（先正常使用几天后再导出效果最佳）。"]),
      "",
      "## 4. 全站各板块完整功能使用明细（含 0 次与低频功能）",
      "| 板块 | 功能名称 | 说明 | 次数 | 占比 | 活跃天数 | 频次分层 |",
      "|---|---|---|---:|---:|---:|---|",
      ...agg.items.map((x) => {
        const tier = x.count === 0 ? "⚪ 未使用" : (x.count <= 2 ? "🔹 极低频" : (Number(x.share) >= 8 ? "🔥 高频" : "✅ 常用"));
        return `| ${x.group} | ${x.name} | ${x.desc} | ${x.count} | ${x.share}% | ${x.daysUsed} | ${tier} |`;
      }),
      "",
      `> 提示：极低频与未使用功能共 **${lowOrZero.length}** 项，请 AI 结合活跃天数（${agg.activeDays} 天）判断是否因周期较短尚未触达，还是入口/流程本身有摩擦。`,
      "",
      "<details><summary>机器精确 JSON 原始数据（供 AI 精确核算）</summary>",
      "",
      "```json",
      JSON.stringify({
        schema: "weread-usage-telemetry/v1",
        appVersion: appVer,
        rangeDays: agg.rangeDays,
        rangeLabel: agg.rangeLabel,
        firstSeenDate: agg.firstSeenDate,
        activeDays: agg.activeDays,
        totalSessions: agg.totalSessions,
        totalEvents: agg.totalEvents,
        libraryCounts: libStats,
        funnels: agg.funnels.map(({ name, start, end, rate }) => ({ name, start, end, rate })),
        features: agg.items.map(({ key, group, name, count, daysUsed, share }) => ({ key, group, name, count, daysUsed, share }))
      }, null, 2),
      "```",
      "</details>",
      ""
    ];
    return lines.join("\n");
  }

  function renderUsageStatsModal() {
    const summaryEl = document.getElementById("usageStatsSummary");
    const listEl = document.getElementById("usageStatsList");
    const rangeRow = document.getElementById("usageStatsRangeRow");
    if (!summaryEl || !listEl) return;

    const agg = aggregateTelemetry(_currentRangeDays);
    if (rangeRow) {
      rangeRow.querySelectorAll("button[data-days]").forEach((btn) => {
        const d = Number(btn.dataset.days || 0);
        btn.classList.toggle("active", d === _currentRangeDays);
      });
    }

    summaryEl.innerHTML = `
      <div class="settings-stat-strip" style="margin-bottom:8px;">
        <div class="settings-stat-mini"><b>${agg.activeDays} 天</b><span>活跃天数 · ${agg.totalSessions} 次打开</span></div>
        <div class="settings-stat-mini"><b>${agg.totalEvents}</b><span>累计功能操作</span></div>
        <div class="settings-stat-mini"><b>${agg.zeroCount} / ${agg.items.length}</b><span>尚未使用的功能</span></div>
      </div>
    `;

    const topUsed = [...agg.items].filter((x) => x.count > 0).sort((a, b) => b.count - a.count).slice(0, 6);
    const zeroItems = agg.items.filter((x) => x.count === 0);
    const esc = (s) => (typeof escapeHtml === "function" ? escapeHtml(s) : String(s || ""));

    listEl.innerHTML = `
      <div class="settings-section" style="margin-bottom:8px;">
        <div class="settings-section-title">🔥 高频使用 Top ${topUsed.length || 0}（${agg.rangeLabel}）</div>
        ${topUsed.length
          ? topUsed.map((x) => `
              <div class="between" style="padding:3px 0;border-bottom:1px dashed #e2e8f0;font-size:11.5px;">
                <span><b>${esc(x.name)}</b> <span class="muted">(${esc(x.group)})</span></span>
                <span style="color:#4f46e5;font-weight:700;flex-shrink:0;">${x.count} 次 · ${x.share}%</span>
              </div>
            `).join("")
          : `<div class="muted" style="font-size:11.5px;">刚刚开始统计，正常使用一段时间后这里会自动汇总高频与低频功能。</div>`}
      </div>
      <div class="settings-section" style="margin-bottom:0;">
        <div class="settings-section-title">⚪ 期间 0 次使用的功能（共 ${zeroItems.length} 项）</div>
        <div class="row" style="gap:4px;flex-wrap:wrap;">
          ${zeroItems.slice(0, 18).map((x) => `<span class="emerge-chip" style="border-color:#cbd5e1;color:#475569;background:#f8fafc;">${esc(x.name)}</span>`).join("")}
          ${zeroItems.length > 18 ? `<span class="muted" style="font-size:11px;">…导出完整报告可查看全部 ${zeroItems.length} 项</span>` : ""}
        </div>
      </div>
    `;
  }

  function openUsageStatsModal() {
    if (typeof closeSettingsModal === "function") closeSettingsModal();
    const modal = document.getElementById("usageStatsModal");
    if (!modal) return;
    renderUsageStatsModal();
    modal.classList.remove("hidden");
    if (typeof pushNavState === "function" && typeof currentTabName !== "undefined") {
      pushNavState({ tab: currentTabName, view: "modal-usage-stats" });
    }
  }

  function closeUsageStatsModal() {
    document.getElementById("usageStatsModal")?.classList.add("hidden");
  }

  function setUsageStatsRange(days) {
    _currentRangeDays = Number(days) || 0;
    renderUsageStatsModal();
  }

  async function copyUsageAiReport() {
    const text = buildAiAnalysisReport(_currentRangeDays);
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
      if (typeof showToast === "function") showToast("📋 已复制使用统计报告（自带 AI 分析指令），直接粘贴给 AI 即可");
    } catch (_) {
      if (typeof showToast === "function") showToast("复制失败，请点右侧「导出 .md」保存文件");
    }
  }

  function downloadUsageAiReport() {
    const text = buildAiAnalysisReport(_currentRangeDays);
    const today = getTodayKey();
    const suffix = _currentRangeDays > 0 ? `${_currentRangeDays}d` : "all";
    const blob = new Blob([text], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `weread-usage-audit_${suffix}_${today}.md`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    if (typeof showToast === "function") showToast("💾 已导出功能使用分析报告 (.md)，内含 AI 分析指令");
  }

  function confirmResetUsageStats() {
    const doReset = () => {
      _store = { version: 1, firstSeenDate: getTodayKey(), lastSessionAt: Date.now(), days: {} };
      flushSave();
      renderUsageStatsModal();
      if (typeof showToast === "function") showToast("已清空本地功能使用统计记录");
    };
    if (typeof openConfirmModal === "function") {
      openConfirmModal("清空功能使用统计", "确定清空所有本地功能使用量统计记录吗？（不会影响你的任何书籍、划线与永久卡）", doReset, "确认清空");
    } else {
      doReset();
    }
  }

  window.openUsageStatsModal = openUsageStatsModal;
  window.closeUsageStatsModal = closeUsageStatsModal;
  window.setUsageStatsRange = setUsageStatsRange;
  window.copyUsageAiReport = copyUsageAiReport;
  window.downloadUsageAiReport = downloadUsageAiReport;
  window.confirmResetUsageStats = confirmResetUsageStats;
  window.buildUsageAiAnalysisReport = buildAiAnalysisReport;

  recordSessionStart();
})();
