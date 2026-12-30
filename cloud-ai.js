// ==================== 私人云端 AI（Cloudflare Workers AI · 点击触发 · 仅限本人解锁） ====================
// 安全约束：专属口令仅保存在独立 localStorage 键 `wr_cf_ai_access_key`，绝不写入 appPrefs 或任何导出的 .json 备份文件。
// 未解锁的公开访客不会看到任何云端 AI 入口，且后端 /api/ai 强制校验服务端 Secret，零额度泄露。

(function initCloudAiModule() {
  const ACCESS_KEY_STORAGE = "wr_cf_ai_access_key";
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
    // 会话内按内容快照缓存，避免重复点击消耗 Neurons
    cache: {
      editorZettels: null, // { sig, model, elapsedMs, usedToday, dailyLimit, matches }
      recNotes: null,
      recZettels: null,
      attachByNote: new Map(), // noteId -> { model, elapsedMs, usedToday, dailyLimit, matches }
      deckByCard: new Map() // cardId -> { model, elapsedMs, usedToday, dailyLimit, matches }
    },
    errors: {
      editorZettels: "",
      recModal: "",
      attachNote: "",
      deckByCard: new Map()
    }
  };

  const esc = (s) => (typeof escapeHtml === "function" ? escapeHtml(s) : String(s || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])));
  const eAttr = (s) => (typeof escAttr === "function" ? escAttr(s) : encodeURIComponent(String(s || "")));

  function getCloudAiKey() {
    try {
      return (window.localStorage.getItem(ACCESS_KEY_STORAGE) || "").trim();
    } catch {
      return "";
    }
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

  function maskKey(k) {
    if (!k) return "";
    if (k.length <= 6) return "••••••";
    return `${k.slice(0, 2)}••••${k.slice(-2)}`;
  }

  async function callCloudAiApi(payload) {
    const key = getCloudAiKey();
    if (!key) throw new Error("尚未填写私人云端 AI 专属口令");
    const res = await fetch(API_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key}`
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(25000)
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data || !data.ok) {
      const msg = (data && data.error) || `请求失败（HTTP ${res.status}）`;
      throw new Error(msg);
    }
    return data;
  }

  // ==================== 设置页：口令管理与连通性测试 ====================
  function refreshCloudAiSettingsUI() {
    const key = getCloudAiKey();
    const badge = document.getElementById("cloudAiStatusBadge");
    const input = document.getElementById("cloudAiAccessKeyInput");
    const detail = document.getElementById("cloudAiStatusDetail");
    const clearBtn = document.getElementById("cloudAiClearBtn");

    if (badge) {
      badge.textContent = key ? "已解锁（仅本人可见）" : "未解锁";
      badge.className = `ai-status-pill ${key ? "ready" : "off"}`;
    }
    if (input) {
      input.value = "";
      input.placeholder = key ? `已保存口令（${maskKey(key)}），留空不变或输入新口令替换` : "输入你在 Cloudflare 配置的 AI_ACCESS_KEY";
    }
    if (clearBtn) {
      clearBtn.classList.toggle("hidden", !key);
    }
    if (detail) {
      if (state.verifiedText) {
        detail.textContent = state.verifiedText;
      } else if (key) {
        detail.textContent = "已解锁私人云端 AI：在永久卡编辑器、智能推荐、挂入已有卡和纸卡叠栈 4 处会显示「☁️ 云端 AI」点击按钮（不点不消耗额度，口令绝不随 .json 备份导出）。";
      } else {
        detail.textContent = "公开访客默认看不到任何云端 AI 按钮。仅本人在 Cloudflare Pages 配置 AI_ACCESS_KEY 并在此填一次口令后，才解锁按需点击推理。";
      }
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
      // 若本次新输入的口令被拒绝（401），立即清除避免残留无效口令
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

  // ==================== 候选池快速初筛（控制 Token 与 Neurons 消耗） ====================
  function buildZettelSourceFromEditor() {
    return {
      id: typeof editingZettelId !== "undefined" ? editingZettelId : "",
      title: (document.getElementById("zettelTitleInput")?.value || "").trim(),
      body: (document.getElementById("zettelBodyInput")?.value || "").trim(),
      book: (document.getElementById("zettelSourceBookInput")?.value || "").trim(),
      tags: Array.isArray(typeof draftZettelTags !== "undefined" ? draftZettelTags : null) ? draftZettelTags : []
    };
  }

  function buildEditorDraftSig(src) {
    return `${src.id}|${src.title}|${src.body.slice(0, 120)}|${(src.tags || []).join(",")}`;
  }

  function selectCandidateZettels(excludeIds, sourceText = "", maxCount = 40) {
    const all = (typeof zettelCards !== "undefined" && Array.isArray(zettelCards) ? zettelCards : [])
      .filter((z) => z && z.id && !excludeIds.has(z.id));
    if (all.length <= maxCount) {
      return all.map(serializeZettelCandidate);
    }
    const kws = typeof _extractChineseKeywords === "function" ? _extractChineseKeywords(sourceText) : [];
    const scored = all.map((z) => {
      let s = 0;
      const txt = `${z.title || ""} ${z.body || ""} ${(z.tags || []).join(" ")}`.toLowerCase();
      kws.forEach((k) => { if (txt.includes(k.toLowerCase())) s += 3; });
      if (z.cardKind === "concept") s += 1;
      return { z, s };
    });
    scored.sort((a, b) => b.s - a.s);
    // 兼顾高分候选与近期新建卡，避免冷门跨书卡完全被截断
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
      tags: Array.isArray(z.tags) ? z.tags.slice(0, 4) : []
    };
  }

  function selectCandidateNotesForEditor(maxCount = 30) {
    if (typeof scoreNotesForZettelDraft === "function") {
      const scored = scoreNotesForZettelDraft();
      if (scored.length) {
        return scored.slice(0, maxCount).map(({ note: n }) => ({
          id: n.id,
          book: String(n.book || "").slice(0, 36),
          quote: String(n.quote || "").slice(0, 130),
          thought: String(n.thought || "").slice(0, 75)
        }));
      }
    }
    const excluded = new Set([
      ...(typeof draftZettelLinks !== "undefined" ? draftZettelLinks : []),
      ...(typeof draftZettelSourceNoteIds !== "undefined" ? draftZettelSourceNoteIds : [])
    ]);
    return (typeof notes !== "undefined" && Array.isArray(notes) ? notes : [])
      .filter((n) => n && !excluded.has(n.id) && !(typeof isNoteMuted === "function" && isNoteMuted(n.id)))
      .slice(0, maxCount)
      .map((n) => ({
        id: n.id,
        book: String(n.book || "").slice(0, 36),
        quote: String(n.quote || "").slice(0, 130),
        thought: String(n.thought || "").slice(0, 75)
      }));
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

    const metaNote = cached ? `<span class="cloud-ai-meta">${cached.elapsedMs}ms · 今日 ${cached.usedToday}/${cached.dailyLimit}</span>` : "";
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
    const candidates = selectCandidateZettels(excludeIds, `${src.title} ${src.body} ${src.tags.join(" ")}`, 40);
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
        model: data.model,
        elapsedMs: data.elapsedMs || 0,
        usedToday: data.usedToday || 0,
        dailyLimit: data.dailyLimit || 120,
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

    const metaNote = cached ? `<span class="cloud-ai-meta">${cached.elapsedMs}ms · 今日 ${cached.usedToday}/${cached.dailyLimit}</span>` : "";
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
      candidates = selectCandidateZettels(excludeIds, `${src.title} ${src.body} ${src.tags.join(" ")}`, 40);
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
        model: data.model,
        elapsedMs: data.elapsedMs || 0,
        usedToday: data.usedToday || 0,
        dailyLimit: data.dailyLimit || 120,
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

    const metaNote = cached ? `<span class="cloud-ai-meta">${cached.elapsedMs}ms · 今日 ${cached.usedToday}/${cached.dailyLimit}</span>` : "";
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
      // 确保选中 AI 建议的书摘关系标签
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
    const extra = typeof noteEdits !== "undefined" && noteEdits && noteEdits[n.id]?.extra ? String(noteEdits[n.id].extra) : "";
    const candidates = selectCandidateZettels(new Set(), `${n.quote || ""} ${n.thought || ""} ${extra}`, 40);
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
          extra
        },
        candidates
      });
      state.cache.attachByNote.set(noteId, {
        model: data.model,
        elapsedMs: data.elapsedMs || 0,
        usedToday: data.usedToday || 0,
        dailyLimit: data.dailyLimit || 120,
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

    const metaNote = cached ? `<span class="cloud-ai-meta">${cached.elapsedMs}ms · 今日 ${cached.usedToday}/${cached.dailyLimit}</span>` : "";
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
    // 双向已链接的也一并排除
    (zettelCards || []).forEach((other) => {
      if ((other.links || []).includes(card.id)) excludeIds.add(other.id);
    });
    const candidates = selectCandidateZettels(excludeIds, `${card.title || ""} ${card.body || ""} ${(card.tags || []).join(" ")}`, 40);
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
          tags: card.tags || []
        },
        candidates
      });
      state.cache.deckByCard.set(cardId, {
        model: data.model,
        elapsedMs: data.elapsedMs || 0,
        usedToday: data.usedToday || 0,
        dailyLimit: data.dailyLimit || 120,
        matches: data.matches || []
      });
    } catch (err) {
      state.errors.deckByCard.set(cardId, err && err.message ? err.message : "请求失败");
    } finally {
      state.busy.deckCardId = "";
      if (typeof renderCurrentCardPreview === "function") renderCurrentCardPreview();
    }
  }

  window.hasCloudAiKey = hasCloudAiKey;
  window.refreshCloudAiSettingsUI = refreshCloudAiSettingsUI;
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
