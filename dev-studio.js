// dev-studio.js
// 可视化开发者调优与批注工具（按需加载：?dev=1 或 设置中开启）
// 安全红线：绝不读写任何用户笔记/书架/评分数据，所有临时改动与点评隔离存放在 localStorage["weread_dev_studio_v1"]。

(function initWeReadDevStudio() {
  if (window.WeReadDevStudio && window.WeReadDevStudio._mounted) {
    window.WeReadDevStudio.open();
    return;
  }

  const STORAGE_KEY = "weread_dev_studio_v1";
  const ENABLE_KEY = "weread_dev_mode_enabled";
  const DISMISSED_KEY = "weread_dev_mode_dismissed";
  const ROOT_ID = "devStudioRoot";
  const STYLE_ID = "devStudioStyles";
  const GLOBAL_THEME_STYLE_ID = "devStudioGlobalThemeStyle";
  const PIN_LAYER_ID = "devStudioPinLayer";
  const HOVER_BOX_ID = "devStudioHoverBox";

  const INTENT_CHIPS = [
    "改文字",
    "改大小",
    "改颜色",
    "改位置",
    "改交互逻辑",
    "想删掉",
    "合并按钮",
    "新增功能"
  ];

  const PAGE_INTENT_CHIPS = [
    "改整体布局",
    "精简信息",
    "调整间距字号",
    "新增功能",
    "交互体验优化"
  ];

  const COLOR_PRESETS = [
    { label: "默认", val: "" },
    { label: "主蓝", val: "#2563eb" },
    { label: "靛蓝", val: "#4f46e5" },
    { label: "浅蓝底", val: "#eef2ff" },
    { label: "深字", val: "#1e293b" },
    { label: "灰字", val: "#64748b" },
    { label: "浅灰底", val: "#f3f4f6" },
    { label: "纯白", val: "#ffffff" },
    { label: "翠绿", val: "#15803d" },
    { label: "浅绿底", val: "#dcfce7" },
    { label: "琥珀", val: "#d97706" },
    { label: "警示红", val: "#dc2626" },
    { label: "透明", val: "transparent" }
  ];

  const ACCENT_PRESETS = [
    { label: "默认蓝", val: "" },
    { label: "经典蓝", val: "#2563eb" },
    { label: "靛紫", val: "#4f46e5" },
    { label: "青黛绿", val: "#0f766e" },
    { label: "暖琥珀", val: "#b45309" },
    { label: "玫瑰红", val: "#be185d" },
    { label: "石墨灰", val: "#334155" }
  ];

  function defaultState() {
    return {
      version: 1,
      mode: "browse", // "browse" | "pick"
      showPins: true,
      viewport: "full", // "full" | "390" | "360"
      dockPos: null, // { left, top }
      globalTheme: {
        fontScale: 100,
        accentColor: "",
        cardRadius: null,
        cardPadding: null,
        comment: ""
      },
      edits: [],
      pageNotes: []
    };
  }

  let state = loadState();
  let activeDrawer = ""; // "" | "inspector" | "pageNote" | "theme" | "sim" | "export"
  let selectedEl = null;
  let selectionStack = []; // for stepping up/down parent elements
  let currentEditingId = null;
  let observer = null;
  let isApplyingMutations = false;
  let pinRafId = 0;
  let applyTimer = 0;
  let lastHoveredEl = null;

  // Store original element snapshots in memory for lossless undo/reset
  const originalSnapMap = new WeakMap();
  // Keep strong references to elements we mutated so Reset can always reach them
  const mutatedElements = new Set();

  function loadState() {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      const parsed = JSON.parse(raw);
      const base = defaultState();
      return {
        ...base,
        ...parsed,
        globalTheme: { ...base.globalTheme, ...(parsed.globalTheme || {}) },
        edits: Array.isArray(parsed.edits) ? parsed.edits : [],
        pageNotes: Array.isArray(parsed.pageNotes) ? parsed.pageNotes : []
      };
    } catch (_) {
      return defaultState();
    }
  }

  function saveState() {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (_) {}
  }

  function nowStr() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }

  function escHtml(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function notify(msg, ms = 2600) {
    if (typeof window.showToast === "function") {
      window.showToast(msg, ms);
      return;
    }
    const bar = document.getElementById("dsInlineToast");
    if (!bar) return;
    bar.textContent = msg;
    bar.classList.remove("ds-hidden");
    clearTimeout(bar._t);
    bar._t = setTimeout(() => bar.classList.add("ds-hidden"), ms);
  }

  function isStudioNode(node) {
    if (!node || node.nodeType !== 1) return false;
    return Boolean(
      node.closest(`#${ROOT_ID}`) ||
      node.closest(`#${PIN_LAYER_ID}`) ||
      node.closest(`#${HOVER_BOX_ID}`) ||
      node.id === ROOT_ID ||
      node.id === PIN_LAYER_ID ||
      node.id === HOVER_BOX_ID
    );
  }

  function detectPageContext() {
    const tabMap = {
      review: "随机回顾",
      shelf: "书架与年度",
      books: "书架与年度",
      vault: "卢曼卡片笔记盒"
    };
    const tabKey = typeof window.currentTabName === "string"
      ? window.currentTabName
      : (typeof currentTabName === "string" ? currentTabName : "review");
    let ctx = tabMap[tabKey] || tabKey;

    if (tabKey === "shelf" || tabKey === "books") {
      const detail = document.getElementById("shelfDetailView");
      if (detail && !detail.classList.contains("hidden")) {
        ctx += " / 书籍详情页";
      }
    } else if (tabKey === "vault") {
      const vm = typeof currentVaultMode === "string" ? currentVaultMode : "";
      const vMap = { zettel: "永久卡片盒", moc: "主题索引", graph: "关系图谱", lit: "书摘整理" };
      if (vm && vMap[vm]) ctx += ` / ${vMap[vm]}`;
    } else if (tabKey === "review") {
      const rm = typeof currentReviewMode === "string" ? currentReviewMode : "";
      if (rm) ctx += rm === "zettel" ? " / 重温永久卡" : " / 消化新书摘";
    }

    // Check open modals/overlays
    const openModalChecks = [
      ["settingsModal", "设置弹窗"],
      ["quickScoreDialog", "快捷评分弹窗"],
      ["bookEditModal", "书籍编辑弹窗"],
      ["zettelModal", "永久卡编辑器"],
      ["manualOverlay", "完整使用手册"],
      ["changelogModal", "更新日志弹窗"],
      ["feedbackModal", "用户反馈弹窗"],
      ["tagManagerModal", "标签管理弹窗"],
      ["trashModal", "回收站弹窗"],
      ["importDiffModal", "导入更新清单"]
    ];
    for (const [id, label] of openModalChecks) {
      const el = document.getElementById(id);
      const isOpen = el && (el.tagName === "DIALOG" ? Boolean(el.open) : !el.classList.contains("hidden"));
      if (isOpen) {
        ctx += ` > ${label}`;
        break;
      }
    }
    return ctx;
  }

  // Generate a resilient, human-readable CSS selector for any element
  function buildSelector(el) {
    if (!el || el.nodeType !== 1) return "";
    if (el.id && !/^ds-|^devStudio/.test(el.id)) {
      const escaped = CSS && CSS.escape ? CSS.escape(el.id) : el.id;
      try {
        if (document.querySelectorAll(`#${escaped}`).length === 1) {
          return `#${escaped}`;
        }
      } catch (_) {}
    }

    const stableAttrs = ["data-help-key", "data-tab", "data-mode", "data-status", "data-vault-mode", "data-review-mode", "data-sort", "aria-label"];
    for (const attr of stableAttrs) {
      const val = el.getAttribute(attr);
      if (val && val.length <= 48) {
        const sel = `${el.tagName.toLowerCase()}[${attr}="${val.replace(/"/g, '\\"')}"]`;
        try {
          if (document.querySelectorAll(sel).length === 1) return sel;
        } catch (_) {}
      }
    }

    const parts = [];
    let cur = el;
    let depth = 0;
    let anchoredById = false;
    // 尽量向上锚定到最近的带 id 容器（如 #tabVault / #tabShelf），杜绝跨横向板块误伤
    while (cur && cur.nodeType === 1 && cur !== document.body && depth < 7) {
      let part = cur.tagName.toLowerCase();
      if (cur.id && !/^ds-|^devStudio/.test(cur.id)) {
        const escaped = CSS && CSS.escape ? CSS.escape(cur.id) : cur.id;
        parts.unshift(`#${escaped}`);
        anchoredById = true;
        break;
      }
      const clsList = Array.from(cur.classList || []).filter(
        (c) => c && !/^(active|hidden|selected|open|show|visible|focus|hover|ds-|field-focus-flash|has-update-dot|is-)/.test(c)
      );
      if (clsList.length) {
        part += "." + clsList.slice(0, 2).map((c) => (CSS && CSS.escape ? CSS.escape(c) : c)).join(".");
      }
      const parent = cur.parentElement;
      if (parent) {
        const siblings = Array.from(parent.children).filter((s) => s.tagName === cur.tagName);
        if (siblings.length > 1) {
          const idx = siblings.indexOf(cur) + 1;
          part += `:nth-of-type(${idx})`;
        }
      }
      parts.unshift(part);
      cur = parent;
      depth++;
    }
    if (!anchoredById && cur && cur.closest) {
      const hostWithId = cur.closest("[id]:not([id^='ds-']):not([id^='devStudio'])");
      if (hostWithId && hostWithId.id) {
        const escaped = CSS && CSS.escape ? CSS.escape(hostWithId.id) : hostWithId.id;
        parts.unshift(`#${escaped}`);
      }
    }
    return parts.join(" > ");
  }

  function extractPrimaryText(el) {
    if (!el) return "";
    if (el.children.length === 0) {
      return (el.textContent || "").replace(/\s+/g, " ").trim();
    }
    const textNodes = Array.from(el.childNodes).filter((n) => n.nodeType === 3 && n.nodeValue && n.nodeValue.trim());
    if (textNodes.length > 0) {
      return textNodes.map((n) => n.nodeValue.trim()).join(" ").trim();
    }
    return (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 120);
  }

  function captureOriginalSnap(el) {
    if (!el || originalSnapMap.has(el)) return;
    const textNodesSnap = Array.from(el.childNodes)
      .filter((n) => n.nodeType === 3)
      .map((n) => ({ node: n, value: n.nodeValue }));
    originalSnapMap.set(el, {
      hadChildren: el.children.length > 0,
      textContent: el.children.length === 0 ? el.textContent : null,
      textNodes: textNodesSnap,
      primaryText: extractPrimaryText(el),
      inlineStyle: {
        fontSize: el.style.fontSize,
        paddingTop: el.style.paddingTop,
        paddingBottom: el.style.paddingBottom,
        paddingLeft: el.style.paddingLeft,
        paddingRight: el.style.paddingRight,
        borderRadius: el.style.borderRadius,
        backgroundColor: el.style.backgroundColor,
        color: el.style.color,
        borderColor: el.style.borderColor,
        borderStyle: el.style.borderStyle,
        borderWidth: el.style.borderWidth,
        opacity: el.style.opacity,
        display: el.style.display
      },
      parent: el.parentElement,
      nextSibling: el.nextSibling
    });
    mutatedElements.add(el);
  }

  function applyTextToElement(el, newText) {
    if (!el) return;
    captureOriginalSnap(el);
    const snap = originalSnapMap.get(el);
    if (!snap) return;

    if (newText == null || newText === snap.primaryText) {
      // Restore original text
      if (!snap.hadChildren && snap.textContent !== null) {
        el.textContent = snap.textContent;
      } else if (snap.textNodes && snap.textNodes.length) {
        snap.textNodes.forEach(({ node, value }) => {
          if (node.parentNode === el) node.nodeValue = value;
        });
        const extra = el.querySelector(":scope > .ds-injected-label");
        if (extra) extra.remove();
      }
      return;
    }

    if (!snap.hadChildren) {
      el.textContent = newText;
      return;
    }

    // Element has child elements (e.g. SVG icon + text): update first non-empty text node
    const existingTextNodes = Array.from(el.childNodes).filter((n) => n.nodeType === 3 && n.nodeValue && n.nodeValue.trim());
    if (existingTextNodes.length > 0) {
      const leadSpace = /^\s/.test(existingTextNodes[0].nodeValue) ? " " : "";
      existingTextNodes[0].nodeValue = leadSpace + newText;
      for (let i = 1; i < existingTextNodes.length; i++) {
        existingTextNodes[i].nodeValue = "";
      }
    } else {
      // Look for single text-bearing span child (not svg)
      const labelSpan = Array.from(el.children).find(
        (ch) => ch.tagName !== "SVG" && ch.children.length === 0 && (ch.textContent || "").trim()
      );
      if (labelSpan) {
        captureOriginalSnap(labelSpan);
        labelSpan.textContent = newText;
      } else {
        let injected = el.querySelector(":scope > .ds-injected-label");
        if (!injected) {
          injected = document.createElement("span");
          injected.className = "ds-injected-label";
          el.appendChild(injected);
        }
        injected.textContent = " " + newText;
      }
    }
  }

  function applyOrderDelta(el, delta) {
    if (!el || !el.parentElement) return;
    captureOriginalSnap(el);
    const snap = originalSnapMap.get(el);
    const parent = el.parentElement;
    // First restore original position if possible
    if (snap && snap.parent === parent) {
      if (snap.nextSibling && snap.nextSibling.parentNode === parent) {
        parent.insertBefore(el, snap.nextSibling);
      } else if (snap.nextSibling === null) {
        parent.appendChild(el);
      }
    }
    const steps = Number(delta || 0);
    if (steps < 0) {
      for (let i = 0; i < Math.abs(steps); i++) {
        const prev = el.previousElementSibling;
        if (prev && !isStudioNode(prev)) parent.insertBefore(el, prev);
      }
    } else if (steps > 0) {
      for (let i = 0; i < steps; i++) {
        const next = el.nextElementSibling;
        if (next && !isStudioNode(next)) parent.insertBefore(next, el);
      }
    }
  }

  function applyEditToElement(el, edit) {
    if (!el || !edit || isStudioNode(el)) return;
    isApplyingMutations = true;
    try {
      captureOriginalSnap(el);
      const snap = originalSnapMap.get(el);

      if (edit.newText !== undefined && edit.newText !== null && edit.newText !== edit.originalText) {
        applyTextToElement(el, edit.newText);
      } else if (snap) {
        applyTextToElement(el, snap.primaryText);
      }

      const st = edit.styles || {};
      const orig = snap ? snap.inlineStyle : {};
      el.style.fontSize = st.fontSize ? `${st.fontSize}px` : (orig.fontSize || "");
      el.style.paddingTop = st.paddingY !== "" && st.paddingY != null ? `${st.paddingY}px` : (orig.paddingTop || "");
      el.style.paddingBottom = st.paddingY !== "" && st.paddingY != null ? `${st.paddingY}px` : (orig.paddingBottom || "");
      el.style.paddingLeft = st.paddingX !== "" && st.paddingX != null ? `${st.paddingX}px` : (orig.paddingLeft || "");
      el.style.paddingRight = st.paddingX !== "" && st.paddingX != null ? `${st.paddingX}px` : (orig.paddingRight || "");
      el.style.borderRadius = st.borderRadius !== "" && st.borderRadius != null ? `${st.borderRadius}px` : (orig.borderRadius || "");
      el.style.backgroundColor = st.backgroundColor || (orig.backgroundColor || "");
      el.style.color = st.color || (orig.color || "");
      if (st.borderColor) {
        el.style.borderColor = st.borderColor;
        if (!el.style.borderStyle && window.getComputedStyle(el).borderStyle === "none") {
          el.style.borderStyle = "solid";
          el.style.borderWidth = "1px";
        }
      } else {
        el.style.borderColor = orig.borderColor || "";
        el.style.borderStyle = orig.borderStyle || "";
        el.style.borderWidth = orig.borderWidth || "";
      }
      el.style.opacity = st.opacity !== "" && st.opacity != null && Number(st.opacity) < 100
        ? String(Number(st.opacity) / 100)
        : (orig.opacity || "");

      if (edit.hiddenPreview) {
        el.setAttribute("data-ds-hidden-preview", "1");
      } else {
        el.removeAttribute("data-ds-hidden-preview");
      }

      if (typeof edit.orderDelta === "number" && edit.orderDelta !== 0) {
        applyOrderDelta(el, edit.orderDelta);
      }

      el.setAttribute("data-ds-edit-id", edit.id);
    } finally {
      isApplyingMutations = false;
    }
  }

  function restoreElement(el) {
    if (!el) return;
    isApplyingMutations = true;
    try {
      const snap = originalSnapMap.get(el);
      if (snap) {
        applyTextToElement(el, snap.primaryText);
        Object.entries(snap.inlineStyle).forEach(([k, v]) => {
          el.style[k] = v || "";
        });
        if (snap.parent && el.parentElement === snap.parent) {
          if (snap.nextSibling && snap.nextSibling.parentNode === snap.parent) {
            snap.parent.insertBefore(el, snap.nextSibling);
          } else if (snap.nextSibling === null) {
            snap.parent.appendChild(el);
          }
        }
      }
      el.removeAttribute("data-ds-hidden-preview");
      el.removeAttribute("data-ds-edit-id");
      mutatedElements.delete(el);
    } finally {
      isApplyingMutations = false;
    }
  }

  function findElementForEdit(edit) {
    if (!edit || !edit.selector) return null;
    try {
      const matched = document.querySelector(edit.selector);
      if (matched && !isStudioNode(matched)) return matched;
    } catch (_) {}
    return null;
  }

  function applyAllEdits() {
    if (isApplyingMutations) return;
    mutatedElements.forEach((el) => { if (!el.isConnected) mutatedElements.delete(el); });
    state.edits.forEach((edit) => {
      const el = findElementForEdit(edit);
      if (el) applyEditToElement(el, edit);
    });
    applyGlobalTheme();
    applyViewportFrame();
    scheduleRenderPins();
  }

  function applyGlobalTheme() {
    let styleEl = document.getElementById(GLOBAL_THEME_STYLE_ID);
    if (!styleEl) {
      styleEl = document.createElement("style");
      styleEl.id = GLOBAL_THEME_STYLE_ID;
      document.head.appendChild(styleEl);
    }
    const g = state.globalTheme || {};
    const rules = [];

    if (g.fontScale && Number(g.fontScale) !== 100) {
      const pct = Number(g.fontScale);
      const ratio = (pct / 100).toFixed(3);
      rules.push(`
        html { font-size: ${pct}% !important; }
        body { font-size: calc(15px * ${ratio}) !important; }
        body h2:not(#devStudioRoot *) { font-size: calc(18px * ${ratio}) !important; }
        body .muted:not(#devStudioRoot *) { font-size: calc(13px * ${ratio}) !important; }
        body button:not(#devStudioRoot *):not(#devStudioPinLayer *) { font-size: calc(13.5px * ${ratio}) !important; }
        body .book-title:not(#devStudioRoot *) { font-size: calc(15.5px * ${ratio}) !important; }
      `);
    }

    if (g.accentColor) {
      const c = g.accentColor;
      rules.push(`
        body button:not(.tab):not(.ghost):not(.secondary):not(.danger-ghost):not(.sort-trigger-btn):not(.manual-cat-pill):not(.shelf-kpi-card):not(.vault-mode-tab):not(.bottom-nav-btn):not(.app-top-pill-btn):not(.help-info-btn):not(.douban-result-close):not(.douban-result-action-btn):not(#devStudioRoot *):not(#devStudioPinLayer *) {
          background-color: ${c} !important;
        }
        body .tab.active:not(#devStudioRoot *),
        body .bottom-nav-btn.active:not(#devStudioRoot *),
        body .vault-mode-tab.active:not(#devStudioRoot *),
        body .review-mode-pill.active:not(#devStudioRoot *),
        body .annual-year-pill.active:not(#devStudioRoot *),
        body .shelf-kpi-card.active:not(#devStudioRoot *) {
          border-color: ${c} !important;
          color: ${c} !important;
        }
        body .app-update-apply-btn:not(#devStudioRoot *) {
          background-color: ${c} !important;
        }
      `);
    }

    if (g.cardRadius !== null && g.cardRadius !== "" && !Number.isNaN(Number(g.cardRadius))) {
      const r = Number(g.cardRadius);
      rules.push(`
        body .card:not(#devStudioRoot *),
        body .modal-card:not(#devStudioRoot *),
        body .book-card:not(#devStudioRoot *),
        body .shelf-kpi-card:not(#devStudioRoot *),
        body .settings-section:not(#devStudioRoot *) {
          border-radius: ${r}px !important;
        }
      `);
    }

    if (g.cardPadding !== null && g.cardPadding !== "" && !Number.isNaN(Number(g.cardPadding))) {
      const p = Number(g.cardPadding);
      rules.push(`
        body .card:not(#devStudioRoot *),
        body .book-card:not(#devStudioRoot *),
        body .settings-section:not(#devStudioRoot *) {
          padding: ${p}px !important;
        }
      `);
    }

    styleEl.textContent = rules.join("\n");
  }

  function applyViewportFrame() {
    const html = document.documentElement;
    html.classList.remove("ds-vp-360", "ds-vp-390");
    const badge = document.getElementById("dsViewportBanner");
    const canSimulate = window.innerWidth >= 500;
    if (canSimulate && (state.viewport === "360" || state.viewport === "390")) {
      html.classList.add(`ds-vp-${state.viewport}`);
      if (badge) {
        badge.textContent = `📱 手机视口模拟中：${state.viewport}px（点击恢复全宽）`;
        badge.classList.remove("ds-hidden");
      }
    } else if (badge) {
      badge.classList.add("ds-hidden");
    }
    scheduleRenderPins();
  }

  function totalCount() {
    let n = state.edits.length + state.pageNotes.length;
    if (hasGlobalThemeDiff()) n += 1;
    return n;
  }

  function hasGlobalThemeDiff() {
    const g = state.globalTheme || {};
    return (
      (g.fontScale && Number(g.fontScale) !== 100) ||
      Boolean(g.accentColor) ||
      (g.cardRadius !== null && g.cardRadius !== "") ||
      (g.cardPadding !== null && g.cardPadding !== "") ||
      Boolean((g.comment || "").trim())
    );
  }

  function renumberEdits() {
    state.edits.forEach((e, idx) => {
      e.num = idx + 1;
    });
  }

  function getHexColor(rgbStr) {
    if (!rgbStr || rgbStr === "transparent" || rgbStr === "rgba(0, 0, 0, 0)") return "";
    if (rgbStr.startsWith("#")) return rgbStr;
    const m = rgbStr.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    if (!m) return "";
    const toHex = (v) => Number(v).toString(16).padStart(2, "0");
    return `#${toHex(m[1])}${toHex(m[2])}${toHex(m[3])}`;
  }

  function getOrCreateEditForElement(el) {
    const selector = buildSelector(el);
    let existing = state.edits.find((e) => e.selector === selector);
    if (existing) return existing;

    captureOriginalSnap(el);
    const snap = originalSnapMap.get(el);
    const origText = snap ? snap.primaryText : extractPrimaryText(el);
    return {
      id: `ed_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      num: state.edits.length + 1,
      selector,
      tagName: el.tagName.toLowerCase(),
      elId: el.id || "",
      pageContext: detectPageContext(),
      originalText: origText,
      newText: origText,
      styles: {
        fontSize: "",
        paddingY: "",
        paddingX: "",
        borderRadius: "",
        backgroundColor: "",
        color: "",
        borderColor: "",
        opacity: ""
      },
      orderDelta: 0,
      hiddenPreview: false,
      intents: [],
      comment: "",
      updatedAt: nowStr(),
      _isDraft: true
    };
  }

  function editHasMeaningfulChange(edit) {
    if (!edit) return false;
    if (edit.newText !== edit.originalText) return true;
    if (edit.orderDelta && edit.orderDelta !== 0) return true;
    if (edit.hiddenPreview) return true;
    if ((edit.comment || "").trim()) return true;
    if (Array.isArray(edit.intents) && edit.intents.length > 0) return true;
    const st = edit.styles || {};
    return Object.values(st).some((v) => v !== "" && v !== null && v !== undefined);
  }

  function commitEdit(draft, el) {
    const clean = { ...draft };
    delete clean._isDraft;
    clean.updatedAt = nowStr();

    const idx = state.edits.findIndex((e) => e.id === clean.id || e.selector === clean.selector);
    if (!editHasMeaningfulChange(clean)) {
      if (idx >= 0) {
        state.edits.splice(idx, 1);
        renumberEdits();
      }
      if (el) restoreElement(el);
      saveState();
      renderToolbar();
      scheduleRenderPins();
      return null;
    }

    if (idx >= 0) {
      state.edits[idx] = clean;
    } else {
      state.edits.push(clean);
    }
    renumberEdits();
    saveState();
    if (el) applyEditToElement(el, clean);
    renderToolbar();
    scheduleRenderPins();
    return clean;
  }

  function deleteEditById(id) {
    const idx = state.edits.findIndex((e) => e.id === id);
    if (idx < 0) return;
    const [removed] = state.edits.splice(idx, 1);
    const el = findElementForEdit(removed);
    if (el) restoreElement(el);
    renumberEdits();
    saveState();
    renderToolbar();
    scheduleRenderPins();
  }

  function resetAllEdits() {
    mutatedElements.forEach((el) => restoreElement(el));
    mutatedElements.clear();
    state.edits = [];
    state.pageNotes = [];
    state.globalTheme = defaultState().globalTheme;
    state.viewport = "full";
    saveState();
    applyGlobalTheme();
    applyViewportFrame();
    renderToolbar();
    scheduleRenderPins();
    closeDrawer();
    notify("🧹 已还原全部临时修改与批注，页面恢复原状");
  }

  // --- Inject Scoped Styles ---
  function injectStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
      /* 安全移除预览：不直接 display:none 破坏 DOM 布局或卡死交互，改用清晰红虚线删除态 */
      [data-ds-hidden-preview="1"] {
        opacity: 0.34 !important;
        outline: 2px dashed #ef4444 !important;
        outline-offset: 1px !important;
        text-decoration: line-through !important;
        filter: grayscale(0.75) !important;
      }
      [data-ds-selected="1"] {
        outline: 2.5px solid #2563eb !important;
        outline-offset: 2px !important;
        box-shadow: 0 0 0 5px rgba(37, 99, 235, 0.24) !important;
      }
      #${ROOT_ID} .ds-drawer.ds-peek {
        opacity: 0.14;
        pointer-events: none;
        transition: opacity 0.15s;
      }
      #${ROOT_ID} .ds-drawer.ds-peek .ds-drawer-head {
        pointer-events: auto;
        opacity: 1;
      }

      /* 电脑端多机型视口模拟 */
      html.ds-vp-360, html.ds-vp-390 {
        background: #0f172a !important;
        min-height: 100vh;
      }
      html.ds-vp-360 body {
        max-width: 360px !important;
        margin: 44px auto 96px !important;
        border-radius: 26px;
        box-shadow: 0 0 0 8px #1e293b, 0 24px 60px rgba(0, 0, 0, 0.55);
        min-height: 740px;
        position: relative;
        overflow-x: hidden;
      }
      html.ds-vp-390 body {
        max-width: 390px !important;
        margin: 44px auto 96px !important;
        border-radius: 28px;
        box-shadow: 0 0 0 8px #1e293b, 0 24px 60px rgba(0, 0, 0, 0.55);
        min-height: 780px;
        position: relative;
        overflow-x: hidden;
      }
      html.ds-vp-360 .tabs,
      html.ds-vp-360 .bottom-nav,
      html.ds-vp-360 .app-update-banner,
      html.ds-vp-360 .douban-result-popup {
        max-width: 360px !important;
        left: 50% !important;
        right: auto !important;
        transform: translateX(-50%) !important;
        width: 100% !important;
      }
      html.ds-vp-390 .tabs,
      html.ds-vp-390 .bottom-nav,
      html.ds-vp-390 .app-update-banner,
      html.ds-vp-390 .douban-result-popup {
        max-width: 390px !important;
        left: 50% !important;
        right: auto !important;
        transform: translateX(-50%) !important;
        width: 100% !important;
      }
      html.ds-vp-360 .quick-fab {
        right: calc(50% - 166px) !important;
      }
      html.ds-vp-390 .quick-fab {
        right: calc(50% - 181px) !important;
      }

      /* 点选模式鼠标提示 */
      html.ds-pick-active body {
        cursor: crosshair !important;
      }

      #${HOVER_BOX_ID} {
        position: fixed;
        z-index: 99988;
        pointer-events: none;
        border: 2px solid #2563eb;
        background: rgba(37, 99, 235, 0.12);
        border-radius: 6px;
        box-sizing: border-box;
        transition: all 0.06s ease-out;
        display: none;
      }
      #${HOVER_BOX_ID} .ds-hover-tag {
        position: absolute;
        left: 0;
        top: -22px;
        background: #1d4ed8;
        color: #fff;
        font-size: 11px;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        padding: 2px 6px;
        border-radius: 4px;
        white-space: nowrap;
        max-width: 240px;
        overflow: hidden;
        text-overflow: ellipsis;
        box-shadow: 0 2px 6px rgba(0, 0, 0, 0.2);
      }

      #${PIN_LAYER_ID} {
        position: fixed;
        inset: 0;
        z-index: 99989;
        pointer-events: none;
        overflow: hidden;
      }
      #${PIN_LAYER_ID} .ds-pin {
        position: fixed;
        pointer-events: auto;
        min-width: 22px;
        height: 22px;
        padding: 0 5px;
        border-radius: 999px;
        background: #ef4444;
        color: #fff;
        font-size: 11px;
        font-weight: 800;
        line-height: 22px;
        text-align: center;
        border: 2px solid #fff;
        box-shadow: 0 3px 10px rgba(239, 68, 68, 0.45);
        cursor: pointer;
        transform: translate(-35%, -35%);
        user-select: none;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      }
      #${PIN_LAYER_ID} .ds-pin:hover {
        transform: translate(-35%, -35%) scale(1.12);
      }

      #${ROOT_ID} {
        position: fixed;
        inset: 0;
        z-index: 99995;
        pointer-events: none;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        font-size: 13px;
        color: #0f172a;
        box-sizing: border-box;
      }
      #${ROOT_ID} *, #${ROOT_ID} *::before, #${ROOT_ID} *::after {
        box-sizing: border-box;
      }
      #${ROOT_ID}.ds-hidden,
      #${PIN_LAYER_ID}.ds-hidden,
      #${ROOT_ID} .ds-hidden {
        display: none !important;
      }

      #${ROOT_ID} #dsViewportBanner {
        pointer-events: auto;
        position: fixed;
        top: 8px;
        left: 50%;
        transform: translateX(-50%);
        background: #1e293b;
        color: #e2e8f0;
        border: 1px solid rgba(148, 163, 184, 0.35);
        padding: 4px 12px;
        border-radius: 999px;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        box-shadow: 0 4px 14px rgba(0, 0, 0, 0.3);
        white-space: nowrap;
      }

      /* 悬浮工具条：中间可横滑，右侧常驻固定明显「退出」键，绝不被挤出屏幕 */
      #${ROOT_ID} .ds-toolbar {
        pointer-events: auto;
        position: fixed;
        left: 50%;
        bottom: 72px;
        transform: translateX(-50%);
        display: flex;
        align-items: center;
        gap: 4px;
        padding: 5px 7px;
        max-width: calc(100vw - 12px);
        background: rgba(15, 23, 42, 0.95);
        backdrop-filter: blur(10px);
        -webkit-backdrop-filter: blur(10px);
        border: 1px solid rgba(148, 163, 184, 0.3);
        border-radius: 999px;
        box-shadow: 0 10px 28px rgba(15, 23, 42, 0.42);
      }
      #${ROOT_ID} .ds-toolbar-scroll {
        display: flex;
        align-items: center;
        gap: 4px;
        overflow-x: auto;
        scrollbar-width: none;
        touch-action: pan-x;
        min-width: 0;
        flex: 1;
      }
      #${ROOT_ID} .ds-toolbar-scroll::-webkit-scrollbar {
        display: none;
      }
      #${ROOT_ID} .ds-toolbar.ds-dock-custom {
        transform: none;
      }
      #${ROOT_ID} .ds-drag-handle {
        color: #94a3b8;
        font-size: 13px;
        padding: 4px 3px 4px 4px;
        cursor: grab;
        user-select: none;
        flex-shrink: 0;
        letter-spacing: -1px;
        touch-action: none;
      }
      #${ROOT_ID} .ds-drag-handle:active {
        cursor: grabbing;
      }
      #${ROOT_ID} button.ds-tb-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 3px;
        padding: 6px 9px;
        border-radius: 999px;
        border: 1px solid transparent;
        background: rgba(255, 255, 255, 0.08);
        color: #e2e8f0;
        font-size: 12px;
        font-weight: 600;
        line-height: 1.1;
        white-space: nowrap;
        flex-shrink: 0;
        cursor: pointer;
        margin: 0;
        transition: background 0.15s, color 0.15s, border-color 0.15s;
      }
      #${ROOT_ID} button.ds-tb-btn:hover {
        background: rgba(255, 255, 255, 0.16);
      }
      #${ROOT_ID} button.ds-tb-btn.ds-active {
        background: #2563eb;
        color: #fff;
        border-color: #60a5fa;
      }
      #${ROOT_ID} button.ds-tb-btn.ds-pick-on {
        background: #4f46e5;
        color: #fff;
        border-color: #a5b4fc;
        box-shadow: 0 0 0 2px rgba(99, 102, 241, 0.35);
      }
      #${ROOT_ID} button.ds-tb-btn.ds-export-btn {
        background: #0f766e;
        color: #fff;
      }
      #${ROOT_ID} button.ds-tb-btn.ds-exit-btn {
        background: #dc2626;
        color: #ffffff;
        padding: 6px 10px;
        border-color: #ef4444;
        flex-shrink: 0;
      }
      #${ROOT_ID} .ds-badge {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        min-width: 17px;
        height: 17px;
        padding: 0 4px;
        border-radius: 999px;
        background: #f59e0b;
        color: #0f172a;
        font-size: 11px;
        font-weight: 800;
      }

      /* 抽屉面板（非模态底部浮窗，位于工具条正上方，永不与工具条重叠） */
      #${ROOT_ID} .ds-drawer {
        pointer-events: auto;
        position: fixed;
        left: 50%;
        bottom: 122px;
        transform: translateX(-50%);
        width: min(560px, calc(100vw - 16px));
        max-height: min(64vh, calc(100vh - 144px));
        display: flex;
        flex-direction: column;
        background: #ffffff;
        color: #0f172a;
        border: 1px solid #cbd5e1;
        border-radius: 18px;
        box-shadow: 0 18px 50px rgba(15, 23, 42, 0.34);
        overflow: hidden;
        overscroll-behavior: contain;
        z-index: 20;
      }
      #${ROOT_ID} .ds-drawer-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 12px 14px;
        background: #f8fafc;
        border-bottom: 1px solid #e2e8f0;
        flex-shrink: 0;
      }
      #${ROOT_ID} .ds-drawer-title {
        font-size: 14.5px;
        font-weight: 700;
        color: #0f172a;
        margin: 0;
        display: flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
      }
      #${ROOT_ID} .ds-drawer-sub {
        font-size: 11.5px;
        color: #64748b;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        max-width: 300px;
      }
      #${ROOT_ID} .ds-drawer-body {
        padding: 12px 14px 16px;
        overflow-y: auto;
        overscroll-behavior: contain;
        display: flex;
        flex-direction: column;
        gap: 12px;
      }
      #${ROOT_ID} .ds-drawer-foot {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        flex-wrap: wrap;
        padding: 10px 14px;
        background: #f8fafc;
        border-top: 1px solid #e2e8f0;
        flex-shrink: 0;
      }

      /* 内部控件严格限定作用域，防止被全局 styles.css 覆盖 */
      #${ROOT_ID} .ds-section {
        background: #f8fafc;
        border: 1px solid #e2e8f0;
        border-radius: 12px;
        padding: 10px 12px;
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      #${ROOT_ID} .ds-sec-label {
        font-size: 12px;
        font-weight: 700;
        color: #334155;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      #${ROOT_ID} .ds-row {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
      }
      #${ROOT_ID} .ds-grid-2 {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 8px;
      }
      #${ROOT_ID} input[type="text"].ds-input,
      #${ROOT_ID} textarea.ds-textarea {
        width: 100%;
        padding: 8px 10px;
        border: 1px solid #cbd5e1;
        border-radius: 9px;
        background: #fff;
        color: #0f172a;
        font-size: 13.5px;
        font-family: inherit;
        margin: 0;
      }
      #${ROOT_ID} textarea.ds-textarea {
        min-height: 68px;
        resize: vertical;
        line-height: 1.5;
      }
      #${ROOT_ID} input[type="text"].ds-input:focus,
      #${ROOT_ID} textarea.ds-textarea:focus {
        outline: 2px solid #93c5fd;
        border-color: #2563eb;
      }

      /* Modern Web Guidance 规范原生滑块（大触控区 + 分离内核伪元素） */
      #${ROOT_ID} .ds-slider-row {
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
      #${ROOT_ID} .ds-slider-head {
        display: flex;
        justify-content: space-between;
        font-size: 12px;
        color: #475569;
      }
      #${ROOT_ID} .ds-slider-val {
        font-weight: 700;
        color: #1d4ed8;
        font-variant-numeric: tabular-nums;
      }
      #${ROOT_ID} input[type="range"].ds-range {
        -webkit-appearance: none;
        appearance: none;
        width: 100%;
        height: 32px;
        margin: 0;
        padding: 0;
        background: transparent;
        accent-color: #2563eb;
        cursor: pointer;
      }
      #${ROOT_ID} input[type="range"].ds-range::-webkit-slider-runnable-track {
        height: 6px;
        border-radius: 999px;
        background: #cbd5e1;
      }
      #${ROOT_ID} input[type="range"].ds-range::-webkit-slider-thumb {
        -webkit-appearance: none;
        appearance: none;
        width: 18px;
        height: 18px;
        margin-top: -6px;
        border-radius: 50%;
        background: #2563eb;
        border: 2px solid #fff;
        box-shadow: 0 1px 4px rgba(15, 23, 42, 0.35);
      }
      #${ROOT_ID} input[type="range"].ds-range::-moz-range-track {
        height: 6px;
        border-radius: 999px;
        background: #cbd5e1;
      }
      #${ROOT_ID} input[type="range"].ds-range::-moz-range-thumb {
        width: 18px;
        height: 18px;
        border-radius: 50%;
        background: #2563eb;
        border: 2px solid #fff;
        box-shadow: 0 1px 4px rgba(15, 23, 42, 0.35);
      }
      #${ROOT_ID} input[type="range"].ds-range:focus-visible {
        outline: 2px solid #2563eb;
        outline-offset: 2px;
      }

      /* 按钮 */
      #${ROOT_ID} button.ds-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 4px;
        padding: 7px 12px;
        border-radius: 9px;
        border: 1px solid #cbd5e1;
        background: #fff;
        color: #1e293b;
        font-size: 12.5px;
        font-weight: 600;
        cursor: pointer;
        margin: 0;
      }
      #${ROOT_ID} button.ds-btn:hover {
        background: #f1f5f9;
      }
      #${ROOT_ID} button.ds-btn.ds-primary {
        background: #2563eb;
        border-color: #2563eb;
        color: #fff;
      }
      #${ROOT_ID} button.ds-btn.ds-primary:hover {
        background: #1d4ed8;
      }
      #${ROOT_ID} button.ds-btn.ds-danger {
        background: #fef2f2;
        border-color: #fecaca;
        color: #dc2626;
      }
      #${ROOT_ID} button.ds-btn.ds-sm {
        padding: 4px 8px;
        font-size: 11.5px;
      }

      /* 意图标签胶囊 */
      #${ROOT_ID} .ds-chip-wrap {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
      }
      #${ROOT_ID} button.ds-chip {
        padding: 4px 10px;
        border-radius: 999px;
        border: 1px solid #cbd5e1;
        background: #fff;
        color: #475569;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        margin: 0;
      }
      #${ROOT_ID} button.ds-chip.ds-selected {
        background: #eef2ff;
        border-color: #4f46e5;
        color: #3730a3;
      }

      /* 色板 */
      #${ROOT_ID} .ds-swatches {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 5px;
      }
      #${ROOT_ID} button.ds-swatch {
        width: 24px;
        height: 24px;
        padding: 0;
        border-radius: 6px;
        border: 1.5px solid #cbd5e1;
        cursor: pointer;
        margin: 0;
        position: relative;
        flex-shrink: 0;
      }
      #${ROOT_ID} button.ds-swatch.ds-swatch-active {
        outline: 2px solid #2563eb;
        outline-offset: 1px;
      }
      #${ROOT_ID} input[type="color"].ds-color-input {
        width: 28px;
        height: 24px;
        padding: 0;
        border: 1px solid #cbd5e1;
        border-radius: 6px;
        background: #fff;
        cursor: pointer;
      }

      /* 修改单列表 */
      #${ROOT_ID} .ds-order-item {
        background: #f8fafc;
        border: 1px solid #e2e8f0;
        border-radius: 11px;
        padding: 10px 12px;
        display: flex;
        flex-direction: column;
        gap: 5px;
      }
      #${ROOT_ID} .ds-order-num {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        min-width: 22px;
        height: 20px;
        padding: 0 6px;
        border-radius: 999px;
        background: #ef4444;
        color: #fff;
        font-size: 11px;
        font-weight: 800;
      }
      #${ROOT_ID} pre.ds-export-preview {
        margin: 0;
        padding: 10px;
        background: #0f172a;
        color: #e2e8f0;
        border-radius: 10px;
        font-size: 11.5px;
        line-height: 1.5;
        max-height: 200px;
        overflow: auto;
        white-space: pre-wrap;
        word-break: break-word;
      }

      #${ROOT_ID} #dsInlineToast {
        pointer-events: none;
        position: fixed;
        top: 56px;
        left: 50%;
        transform: translateX(-50%);
        background: #0f172a;
        color: #fff;
        padding: 7px 14px;
        border-radius: 999px;
        font-size: 12.5px;
        font-weight: 600;
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.32);
      }

      @media (max-width: 480px) {
        #${ROOT_ID} .ds-grid-2 {
          grid-template-columns: 1fr;
        }
        #${ROOT_ID} .ds-toolbar {
          gap: 3px;
          padding: 5px 6px;
        }
        #${ROOT_ID} button.ds-tb-btn {
          padding: 5px 6.5px;
          font-size: 11px;
        }
        #${ROOT_ID} .ds-drawer {
          width: calc(100vw - 12px);
          bottom: 118px;
          max-height: min(64vh, calc(100vh - 138px));
          border-radius: 16px;
        }
      }
    `;
    document.head.appendChild(style);
  }

  // --- Mount Containers ---
  let rootEl = null;
  let pinLayerEl = null;
  let hoverBoxEl = null;
  let toolbarEl = null;
  let drawerHostEl = null;

  function mountDOM() {
    injectStyles();

    if (!document.getElementById(HOVER_BOX_ID)) {
      hoverBoxEl = document.createElement("div");
      hoverBoxEl.id = HOVER_BOX_ID;
      hoverBoxEl.innerHTML = `<div class="ds-hover-tag"></div>`;
      document.body.appendChild(hoverBoxEl);
    } else {
      hoverBoxEl = document.getElementById(HOVER_BOX_ID);
    }

    if (!document.getElementById(PIN_LAYER_ID)) {
      pinLayerEl = document.createElement("div");
      pinLayerEl.id = PIN_LAYER_ID;
      document.body.appendChild(pinLayerEl);
    } else {
      pinLayerEl = document.getElementById(PIN_LAYER_ID);
    }

    if (!document.getElementById(ROOT_ID)) {
      rootEl = document.createElement("div");
      rootEl.id = ROOT_ID;
      rootEl.innerHTML = `
        <div id="dsViewportBanner" class="ds-hidden" title="点击恢复全宽"></div>
        <div id="dsInlineToast" class="ds-hidden"></div>
        <div id="dsDrawerHost"></div>
        <div id="dsToolbar" class="ds-toolbar" role="toolbar" aria-label="可视化开发者工具条"></div>
      `;
      document.body.appendChild(rootEl);
    } else {
      rootEl = document.getElementById(ROOT_ID);
    }

    toolbarEl = document.getElementById("dsToolbar");
    drawerHostEl = document.getElementById("dsDrawerHost");

    const vpBanner = document.getElementById("dsViewportBanner");
    if (vpBanner) {
      vpBanner.onclick = () => {
        state.viewport = "full";
        saveState();
        applyViewportFrame();
        renderToolbar();
      };
    }

    applySavedDockPos();
    renderToolbar();
    syncPickModeClass();
    applyAllEdits();
  }

  function applySavedDockPos() {
    if (!toolbarEl) return;
    if (state.dockPos && typeof state.dockPos.left === "number" && typeof state.dockPos.top === "number") {
      const left = Math.max(6, Math.min(window.innerWidth - 160, state.dockPos.left));
      const top = Math.max(8, Math.min(window.innerHeight - 54, state.dockPos.top));
      toolbarEl.classList.add("ds-dock-custom");
      toolbarEl.style.left = `${left}px`;
      toolbarEl.style.top = `${top}px`;
      toolbarEl.style.bottom = "auto";
    } else {
      toolbarEl.classList.remove("ds-dock-custom");
      toolbarEl.style.left = "50%";
      toolbarEl.style.top = "auto";
      toolbarEl.style.bottom = "72px";
    }
  }

  function syncPickModeClass() {
    document.documentElement.classList.toggle("ds-pick-active", state.mode === "pick");
    if (state.mode !== "pick" && hoverBoxEl) {
      hoverBoxEl.style.display = "none";
    }
  }

  function renderToolbar() {
    if (!toolbarEl) return;
    const count = totalCount();
    const isPick = state.mode === "pick";
    const showVpBtn = window.innerWidth >= 500;
    const vpLabel = state.viewport === "360" ? "📱360" : state.viewport === "390" ? "📱390" : "📱视口";

    toolbarEl.innerHTML = `
      <span class="ds-drag-handle" id="dsDragHandle" title="按住拖动工具条">⋮⋮</span>
      <div class="ds-toolbar-scroll">
        <button type="button" class="ds-tb-btn ${!isPick ? "ds-active" : ""}" data-ds-act="mode-browse" title="正常点击与滑动页面">👆 浏览</button>
        <button type="button" class="ds-tb-btn ${isPick ? "ds-pick-on" : ""}" data-ds-act="mode-pick" title="点击任意元素进行微调与点评（不触发原功能）">🎯 点选</button>
        <button type="button" class="ds-tb-btn ${activeDrawer === "pageNote" ? "ds-active" : ""}" data-ds-act="open-page-note" title="记录当前整页的布局或功能建议">📌 整页</button>
        <button type="button" class="ds-tb-btn ${activeDrawer === "theme" ? "ds-active" : ""}" data-ds-act="open-theme" title="全局字号、配色、圆角与留白实时微调">🎨 全局</button>
        <button type="button" class="ds-tb-btn ${activeDrawer === "sim" ? "ds-active" : ""}" data-ds-act="open-sim" title="安全模拟平时少见的提示条与浮窗">🧪 模拟</button>
        ${showVpBtn ? `<button type="button" class="ds-tb-btn ${state.viewport !== "full" ? "ds-active" : ""}" data-ds-act="cycle-vp" title="切换电脑端手机视口模拟（全宽 / 390px / 360px）">${vpLabel}</button>` : ""}
        <button type="button" class="ds-tb-btn ${state.showPins ? "ds-active" : ""}" data-ds-act="toggle-pins" title="显示/隐藏页面上的修改编号大头针">📍</button>
        <button type="button" class="ds-tb-btn ds-export-btn" data-ds-act="open-export" title="查看与复制 AI 修改单">📋 修改单 ${count > 0 ? `<span class="ds-badge">${count}</span>` : ""}</button>
      </div>
      <button type="button" class="ds-tb-btn ds-exit-btn" data-ds-act="exit" title="退出开发者模式（保留草稿，刷新不再自动弹出）">✕ 退出</button>
    `;

    bindToolbarDrag();
  }

  function bindToolbarDrag() {
    const handle = document.getElementById("dsDragHandle");
    if (!handle || !toolbarEl) return;
    let dragging = false;
    let startX = 0, startY = 0, origLeft = 0, origTop = 0;

    handle.onpointerdown = (e) => {
      e.preventDefault();
      e.stopPropagation();
      dragging = true;
      const rect = toolbarEl.getBoundingClientRect();
      startX = e.clientX;
      startY = e.clientY;
      origLeft = rect.left;
      origTop = rect.top;
      handle.setPointerCapture && handle.setPointerCapture(e.pointerId);
    };

    handle.onpointermove = (e) => {
      if (!dragging) return;
      const nx = Math.max(6, Math.min(window.innerWidth - toolbarEl.offsetWidth - 6, origLeft + (e.clientX - startX)));
      const ny = Math.max(8, Math.min(window.innerHeight - toolbarEl.offsetHeight - 8, origTop + (e.clientY - startY)));
      toolbarEl.classList.add("ds-dock-custom");
      toolbarEl.style.left = `${nx}px`;
      toolbarEl.style.top = `${ny}px`;
      toolbarEl.style.bottom = "auto";
      state.dockPos = { left: Math.round(nx), top: Math.round(ny) };
    };

    const endDrag = () => {
      if (!dragging) return;
      dragging = false;
      saveState();
    };
    handle.onpointerup = endDrag;
    handle.onpointercancel = endDrag;
  }

  // --- Pins Overlay ---
  function scheduleRenderPins() {
    if (pinRafId) return;
    pinRafId = window.requestAnimationFrame(() => {
      pinRafId = 0;
      renderPins();
    });
  }

  function renderPins() {
    if (!pinLayerEl || pinLayerEl.classList.contains("ds-hidden")) return;
    if (!state.showPins) {
      pinLayerEl.replaceChildren();
      return;
    }
    const frag = document.createDocumentFragment();
    state.edits.forEach((edit) => {
      if (edit.hiddenPreview) return;
      const el = findElementForEdit(edit);
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      if (rect.bottom < 0 || rect.top > window.innerHeight || rect.right < 0 || rect.left > window.innerWidth) return;

      const pin = document.createElement("button");
      pin.type = "button";
      pin.className = "ds-pin";
      pin.textContent = `#${edit.num}`;
      pin.title = `点击编辑 #${edit.num}：${edit.comment || edit.newText || edit.selector}`;
      pin.style.left = `${Math.max(14, Math.min(window.innerWidth - 14, rect.left + 2))}px`;
      pin.style.top = `${Math.max(14, Math.min(window.innerHeight - 14, rect.top + 2))}px`;
      pin.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        openInspectorForElement(el, edit.id);
      };
      frag.appendChild(pin);
    });
    pinLayerEl.replaceChildren();
    pinLayerEl.appendChild(frag);
  }

  // --- Drawers ---
  function clearSelectedOutline() {
    document.querySelectorAll("[data-ds-selected='1']").forEach((n) => n.removeAttribute("data-ds-selected"));
  }

  function closeDrawer() {
    activeDrawer = "";
    clearSelectedOutline();
    selectedEl = null;
    selectionStack = [];
    currentEditingId = null;
    if (drawerHostEl) drawerHostEl.replaceChildren();
    if (hoverBoxEl && state.mode !== "pick") hoverBoxEl.style.display = "none";
    renderToolbar();
  }

  function highlightElement(el) {
    if (!hoverBoxEl || !el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 && rect.height <= 0) {
      hoverBoxEl.style.display = "none";
      return;
    }
    hoverBoxEl.style.display = "block";
    hoverBoxEl.style.left = `${rect.left}px`;
    hoverBoxEl.style.top = `${rect.top}px`;
    hoverBoxEl.style.width = `${rect.width}px`;
    hoverBoxEl.style.height = `${rect.height}px`;
    const tagEl = hoverBoxEl.querySelector(".ds-hover-tag");
    if (tagEl) {
      const idPart = el.id ? `#${el.id}` : "";
      tagEl.textContent = `${el.tagName.toLowerCase()}${idPart} · ${Math.round(rect.width)}×${Math.round(rect.height)}`;
      tagEl.style.top = rect.top < 28 ? "auto" : "-22px";
      tagEl.style.bottom = rect.top < 28 ? "-22px" : "auto";
      const nearRight = rect.left > window.innerWidth - 190;
      tagEl.style.left = nearRight ? "auto" : "0";
      tagEl.style.right = nearRight ? "0" : "auto";
    }
  }

  // 1) Element Inspector Drawer
  function openInspectorForElement(el, forceEditId = null) {
    if (!el || isStudioNode(el) || el === document.body || el === document.documentElement) return;
    clearSelectedOutline();
    selectedEl = el;
    el.setAttribute("data-ds-selected", "1");
    // 自动把所选元素滚到屏幕上沿避开底部检视抽屉遮挡
    try { el.scrollIntoView({ behavior: "smooth", block: "start", inline: "nearest" }); } catch (_) {}
    if (!selectionStack.includes(el)) {
      selectionStack = [el];
    }
    activeDrawer = "inspector";
    highlightElement(el);
    setTimeout(() => { if (selectedEl === el) highlightElement(el); }, 260);

    let draft = forceEditId
      ? state.edits.find((e) => e.id === forceEditId)
      : null;
    if (!draft) {
      draft = getOrCreateEditForElement(el);
    } else {
      // clone for live editing
      draft = structuredClone(draft);
    }
    currentEditingId = draft.id;

    const cs = window.getComputedStyle(el);
    const curFontSize = draft.styles.fontSize !== "" ? Number(draft.styles.fontSize) : Math.round(parseFloat(cs.fontSize) || 14);
    const curPadY = draft.styles.paddingY !== "" ? Number(draft.styles.paddingY) : Math.round(parseFloat(cs.paddingTop) || 6);
    const curPadX = draft.styles.paddingX !== "" ? Number(draft.styles.paddingX) : Math.round(parseFloat(cs.paddingLeft) || 10);
    const curRadius = draft.styles.borderRadius !== "" ? Number(draft.styles.borderRadius) : Math.round(parseFloat(cs.borderRadius) || 8);
    const curOpacity = draft.styles.opacity !== "" ? Number(draft.styles.opacity) : Math.round((parseFloat(cs.opacity) || 1) * 100);
    const computedBg = getHexColor(cs.backgroundColor) || "#ffffff";
    const computedColor = getHexColor(cs.color) || "#1e293b";
    const canGoParent = Boolean(el.parentElement && el.parentElement !== document.body && el.parentElement !== document.documentElement);
    const stackIdx = selectionStack.indexOf(el);
    const canGoChild = stackIdx > 0;

    drawerHostEl.innerHTML = `
      <div class="ds-drawer" role="region" aria-label="元素精调与点评">
        <div class="ds-drawer-head">
          <div style="min-width:0;">
            <div class="ds-drawer-title">
              <span>🎯 元素精调与点评</span>
              ${!draft._isDraft ? `<span class="ds-order-num">#${draft.num}</span>` : ""}
            </div>
            <div class="ds-drawer-sub" title="${escHtml(draft.selector)}">${escHtml(draft.pageContext)} · ${escHtml(draft.selector)}</div>
          </div>
          <div class="ds-row" style="gap:4px; flex-shrink:0;">
            <button type="button" class="ds-btn ds-sm" id="dsPeekDrawerBtn" title="切换半透明透视，看清背后高亮选中的元素">👁️ 透视</button>
            ${canGoParent ? `<button type="button" class="ds-btn ds-sm" id="dsPickParentBtn" title="向上选中外层容器">⬆ 外层</button>` : ""}
            ${canGoChild ? `<button type="button" class="ds-btn ds-sm" id="dsPickChildBtn" title="回到刚才的内层元素">⬇ 内层</button>` : ""}
            <button type="button" class="ds-btn ds-sm" id="dsCloseDrawerBtn">关闭</button>
          </div>
        </div>

        <div class="ds-drawer-body">
          <!-- 文案编辑 -->
          <div class="ds-section">
            <div class="ds-sec-label">
              <span>✏️ 编辑文字</span>
              <span style="font-weight:400; color:#64748b;">原文：${escHtml((draft.originalText || "（无文字）").slice(0, 28))}</span>
            </div>
            <input type="text" id="dsEditTextInput" class="ds-input" value="${escHtml(draft.newText || "")}" placeholder="直接修改按钮或标题文字..." />
          </div>

          <!-- 位置顺序与显隐 -->
          <div class="ds-section">
            <div class="ds-sec-label">
              <span>🔀 位置顺序与显隐预览</span>
              <span style="font-weight:600; color:#4f46e5;" id="dsOrderStatus">${draft.orderDelta === 0 ? "原位置" : (draft.orderDelta < 0 ? `已前移 ${Math.abs(draft.orderDelta)} 位` : `已后移 ${draft.orderDelta} 位`)}</span>
            </div>
            <div class="ds-row">
              <button type="button" class="ds-btn ds-sm" id="dsMovePrevBtn">⬅ 前移一位</button>
              <button type="button" class="ds-btn ds-sm" id="dsMoveNextBtn">➡ 后移一位</button>
              <button type="button" class="ds-btn ds-sm ${draft.hiddenPreview ? "ds-danger" : ""}" id="dsToggleHideBtn">${draft.hiddenPreview ? "👁️ 已标为建议删除（点此取消）" : "🗑️ 标为建议删除（安全虚线预览）"}</button>
            </div>
          </div>

          <!-- 尺寸、圆角、内边距滑块 -->
          <div class="ds-section">
            <div class="ds-sec-label"><span>📐 大小、留白与圆角（实时预览）</span></div>
            <div class="ds-grid-2">
              <div class="ds-slider-row">
                <div class="ds-slider-head"><span>字号</span><span class="ds-slider-val" id="dsValFontSize">${draft.styles.fontSize ? draft.styles.fontSize + "px" : `默认 (${curFontSize}px)`}</span></div>
                <input type="range" class="ds-range" id="dsRangeFontSize" min="10" max="32" step="1" value="${curFontSize}" />
              </div>
              <div class="ds-slider-row">
                <div class="ds-slider-head"><span>圆角</span><span class="ds-slider-val" id="dsValRadius">${draft.styles.borderRadius !== "" ? draft.styles.borderRadius + "px" : `默认 (${curRadius}px)`}</span></div>
                <input type="range" class="ds-range" id="dsRangeRadius" min="0" max="30" step="1" value="${curRadius}" />
              </div>
              <div class="ds-slider-row">
                <div class="ds-slider-head"><span>上下内边距</span><span class="ds-slider-val" id="dsValPadY">${draft.styles.paddingY !== "" ? draft.styles.paddingY + "px" : `默认 (${curPadY}px)`}</span></div>
                <input type="range" class="ds-range" id="dsRangePadY" min="0" max="28" step="1" value="${curPadY}" />
              </div>
              <div class="ds-slider-row">
                <div class="ds-slider-head"><span>左右内边距</span><span class="ds-slider-val" id="dsValPadX">${draft.styles.paddingX !== "" ? draft.styles.paddingX + "px" : `默认 (${curPadX}px)`}</span></div>
                <input type="range" class="ds-range" id="dsRangePadX" min="0" max="36" step="1" value="${curPadX}" />
              </div>
            </div>
            <div class="ds-slider-row">
              <div class="ds-slider-head"><span>透明度</span><span class="ds-slider-val" id="dsValOpacity">${draft.styles.opacity !== "" ? draft.styles.opacity + "%" : `${curOpacity}%`}</span></div>
              <input type="range" class="ds-range" id="dsRangeOpacity" min="20" max="100" step="5" value="${curOpacity}" />
            </div>
          </div>

          <!-- 颜色设置 -->
          <div class="ds-section">
            <div class="ds-sec-label"><span>🎨 配色微调</span></div>
            <div style="font-size:11.5px; color:#64748b;">背景色</div>
            <div class="ds-swatches" id="dsBgSwatches">
              ${COLOR_PRESETS.map((c) => `<button type="button" class="ds-swatch ${draft.styles.backgroundColor === c.val ? "ds-swatch-active" : ""}" data-color="${escHtml(c.val)}" title="${escHtml(c.label)}" style="background:${c.val === "" ? "linear-gradient(135deg,#fff 45%,#ef4444 45%,#ef4444 55%,#fff 55%)" : (c.val === "transparent" ? "repeating-conic-gradient(#cbd5e1 0% 25%,#fff 0% 50%) 50%/8px 8px" : c.val)}"></button>`).join("")}
              <input type="color" class="ds-color-input" id="dsBgPicker" value="${escHtml(draft.styles.backgroundColor && draft.styles.backgroundColor.startsWith("#") ? draft.styles.backgroundColor : computedBg)}" title="自定义背景色" />
            </div>
            <div style="font-size:11.5px; color:#64748b; margin-top:4px;">文字色</div>
            <div class="ds-swatches" id="dsTextSwatches">
              ${COLOR_PRESETS.filter((c) => c.val !== "transparent").map((c) => `<button type="button" class="ds-swatch ${draft.styles.color === c.val ? "ds-swatch-active" : ""}" data-color="${escHtml(c.val)}" title="${escHtml(c.label)}" style="background:${c.val === "" ? "linear-gradient(135deg,#fff 45%,#ef4444 45%,#ef4444 55%,#fff 55%)" : c.val}"></button>`).join("")}
              <input type="color" class="ds-color-input" id="dsTextPicker" value="${escHtml(draft.styles.color && draft.styles.color.startsWith("#") ? draft.styles.color : computedColor)}" title="自定义文字色" />
            </div>
          </div>

          <!-- 修改点评 -->
          <div class="ds-section">
            <div class="ds-sec-label"><span>💬 修改点评（告诉 AI 你希望这里怎么改）</span></div>
            <div class="ds-chip-wrap" id="dsIntentChips">
              ${INTENT_CHIPS.map((chip) => `<button type="button" class="ds-chip ${(draft.intents || []).includes(chip) ? "ds-selected" : ""}" data-intent="${escHtml(chip)}">${escHtml(chip)}</button>`).join("")}
            </div>
            <textarea id="dsCommentInput" class="ds-textarea" placeholder="例如：这个按钮在手机上容易误触，希望字放大一点并移到右侧，名字改成「查豆瓣」...">${escHtml(draft.comment || "")}</textarea>
          </div>
        </div>

        <div class="ds-drawer-foot">
          <button type="button" class="ds-btn ds-danger" id="dsRevertElBtn">↩ 还原此元素</button>
          <div class="ds-row" style="gap:6px;">
            <button type="button" class="ds-btn" id="dsSaveAndPickBtn">保存并继续点选</button>
            <button type="button" class="ds-btn ds-primary" id="dsSaveElBtn">✅ 保存到修改单</button>
          </div>
        </div>
      </div>
    `;

    // Live bindings
    const previewApply = () => {
      applyEditToElement(el, draft);
      highlightElement(el);
    };

    const peekBtn = document.getElementById("dsPeekDrawerBtn");
    if (peekBtn) {
      peekBtn.onclick = () => {
        const dr = drawerHostEl.querySelector(".ds-drawer");
        if (!dr) return;
        const on = dr.classList.toggle("ds-peek");
        peekBtn.textContent = on ? "👁️ 恢复" : "👁️ 透视";
        highlightElement(el);
      };
    }

    const textInput = document.getElementById("dsEditTextInput");
    textInput.oninput = () => {
      draft.newText = textInput.value;
      previewApply();
    };

    const bindRange = (id, key, valId, suffix) => {
      const r = document.getElementById(id);
      const v = document.getElementById(valId);
      if (!r) return;
      r.oninput = () => {
        draft.styles[key] = r.value;
        if (v) v.textContent = `${r.value}${suffix}`;
        previewApply();
      };
    };
    bindRange("dsRangeFontSize", "fontSize", "dsValFontSize", "px");
    bindRange("dsRangeRadius", "borderRadius", "dsValRadius", "px");
    bindRange("dsRangePadY", "paddingY", "dsValPadY", "px");
    bindRange("dsRangePadX", "paddingX", "dsValPadX", "px");
    bindRange("dsRangeOpacity", "opacity", "dsValOpacity", "%");

    const bindSwatches = (containerId, pickerId, styleKey) => {
      const box = document.getElementById(containerId);
      const picker = document.getElementById(pickerId);
      if (box) {
        box.onclick = (e) => {
          const btn = e.target.closest("button.ds-swatch");
          if (!btn) return;
          draft.styles[styleKey] = btn.getAttribute("data-color") || "";
          box.querySelectorAll("button.ds-swatch").forEach((b) => b.classList.toggle("ds-swatch-active", b === btn));
          if (picker && draft.styles[styleKey].startsWith("#")) picker.value = draft.styles[styleKey];
          previewApply();
        };
      }
      if (picker) {
        picker.oninput = () => {
          draft.styles[styleKey] = picker.value;
          if (box) box.querySelectorAll("button.ds-swatch").forEach((b) => b.classList.remove("ds-swatch-active"));
          previewApply();
        };
      }
    };
    bindSwatches("dsBgSwatches", "dsBgPicker", "backgroundColor");
    bindSwatches("dsTextSwatches", "dsTextPicker", "color");

    const orderStatus = document.getElementById("dsOrderStatus");
    const syncOrderLabel = () => {
      if (!orderStatus) return;
      orderStatus.textContent = draft.orderDelta === 0
        ? "原位置"
        : (draft.orderDelta < 0 ? `已前移 ${Math.abs(draft.orderDelta)} 位` : `已后移 ${draft.orderDelta} 位`);
    };
    document.getElementById("dsMovePrevBtn").onclick = () => {
      draft.orderDelta = (draft.orderDelta || 0) - 1;
      syncOrderLabel();
      previewApply();
    };
    document.getElementById("dsMoveNextBtn").onclick = () => {
      draft.orderDelta = (draft.orderDelta || 0) + 1;
      syncOrderLabel();
      previewApply();
    };

    const hideBtn = document.getElementById("dsToggleHideBtn");
    hideBtn.onclick = () => {
      draft.hiddenPreview = !draft.hiddenPreview;
      hideBtn.classList.toggle("ds-danger", draft.hiddenPreview);
      hideBtn.textContent = draft.hiddenPreview ? "👁️ 已模拟隐藏（点此恢复）" : "🙈 预览隐藏此元素";
      previewApply();
    };

    const chipWrap = document.getElementById("dsIntentChips");
    chipWrap.onclick = (e) => {
      const btn = e.target.closest("button.ds-chip");
      if (!btn) return;
      const intent = btn.getAttribute("data-intent");
      draft.intents = Array.isArray(draft.intents) ? draft.intents : [];
      const i = draft.intents.indexOf(intent);
      if (i >= 0) draft.intents.splice(i, 1);
      else draft.intents.push(intent);
      btn.classList.toggle("ds-selected", i < 0);
    };

    const commentInput = document.getElementById("dsCommentInput");
    commentInput.oninput = () => {
      draft.comment = commentInput.value;
    };

    const parentBtn = document.getElementById("dsPickParentBtn");
    if (parentBtn) {
      parentBtn.onclick = () => {
        if (el.parentElement && el.parentElement !== document.body) {
          if (draft._isDraft && !editHasMeaningfulChange(draft)) restoreElement(el);
          const next = el.parentElement;
          const idx = selectionStack.indexOf(el);
          selectionStack = selectionStack.slice(0, idx + 1);
          selectionStack.push(next);
          openInspectorForElement(next);
        }
      };
    }

    const childBtn = document.getElementById("dsPickChildBtn");
    if (childBtn) {
      childBtn.onclick = () => {
        const idx = selectionStack.indexOf(el);
        if (idx > 0) {
          if (draft._isDraft && !editHasMeaningfulChange(draft)) restoreElement(el);
          openInspectorForElement(selectionStack[idx - 1]);
        }
      };
    }

    document.getElementById("dsRevertElBtn").onclick = () => {
      deleteEditById(draft.id);
      restoreElement(el);
      closeDrawer();
      notify("↩ 已还原该元素");
    };

    const doSave = (keepPick) => {
      const saved = commitEdit(draft, el);
      if (saved) {
        notify(`✅ 已记入修改单 #${saved.num}`);
      } else {
        notify("未检测到改动或点评，已跳过");
      }
      if (keepPick) {
        state.mode = "pick";
        saveState();
        syncPickModeClass();
      }
      closeDrawer();
    };

    document.getElementById("dsSaveElBtn").onclick = () => doSave(false);
    document.getElementById("dsSaveAndPickBtn").onclick = () => doSave(true);
    document.getElementById("dsCloseDrawerBtn").onclick = () => {
      // If unsaved draft had live preview edits, commit them so user never loses work accidentally
      if (editHasMeaningfulChange(draft)) {
        commitEdit(draft, el);
        notify("💾 已自动保存此元素修改到修改单");
      } else {
        restoreElement(el);
      }
      closeDrawer();
    };

    renderToolbar();
  }

  // 2) Page-level Comment Drawer
  function openPageNoteDrawer() {
    activeDrawer = "pageNote";
    const ctx = detectPageContext();
    let selectedIntents = [];

    drawerHostEl.innerHTML = `
      <div class="ds-drawer" role="region" aria-label="整页点评与功能建议">
        <div class="ds-drawer-head">
          <div>
            <div class="ds-drawer-title">📌 整页点评与整体建议</div>
            <div class="ds-drawer-sub">当前页面：${escHtml(ctx)}</div>
          </div>
          <button type="button" class="ds-btn ds-sm" id="dsCloseDrawerBtn">关闭</button>
        </div>
        <div class="ds-drawer-body">
          <div class="ds-section">
            <div class="ds-sec-label"><span>快速选择建议类型（可多选）</span></div>
            <div class="ds-chip-wrap" id="dsPageIntents">
              ${PAGE_INTENT_CHIPS.map((c) => `<button type="button" class="ds-chip" data-intent="${escHtml(c)}">${escHtml(c)}</button>`).join("")}
            </div>
            <textarea id="dsPageCommentInput" class="ds-textarea" placeholder="写下你对「${escHtml(ctx)}」这一整页的想法，例如：顶部信息太多想折叠、希望加一个按出版社筛选..."></textarea>
          </div>
          ${state.pageNotes.length ? `
            <div class="ds-section">
              <div class="ds-sec-label"><span>已记录的整页建议 (${state.pageNotes.length})</span></div>
              ${state.pageNotes.map((pn) => `
                <div class="ds-order-item">
                  <div style="display:flex; justify-content:space-between; gap:8px; align-items:center;">
                    <strong style="font-size:12px; color:#334155;">📍 ${escHtml(pn.pageContext)}</strong>
                    <button type="button" class="ds-btn ds-sm ds-danger" data-del-pn="${escHtml(pn.id)}">删除</button>
                  </div>
                  ${pn.intents && pn.intents.length ? `<div style="font-size:11.5px; color:#4f46e5;">[${escHtml(pn.intents.join(" / "))}]</div>` : ""}
                  <div style="font-size:12.5px; color:#0f172a; white-space:pre-wrap;">${escHtml(pn.comment)}</div>
                </div>
              `).join("")}
            </div>
          ` : ""}
        </div>
        <div class="ds-drawer-foot">
          <span style="font-size:11.5px; color:#64748b;">会自动随「修改单」一并发给 AI</span>
          <button type="button" class="ds-btn ds-primary" id="dsSavePageNoteBtn">✅ 保存这条整页建议</button>
        </div>
      </div>
    `;

    document.getElementById("dsPageIntents").onclick = (e) => {
      const btn = e.target.closest("button.ds-chip");
      if (!btn) return;
      const val = btn.getAttribute("data-intent");
      const i = selectedIntents.indexOf(val);
      if (i >= 0) selectedIntents.splice(i, 1);
      else selectedIntents.push(val);
      btn.classList.toggle("ds-selected", i < 0);
    };

    drawerHostEl.querySelectorAll("[data-del-pn]").forEach((btn) => {
      btn.onclick = () => {
        const id = btn.getAttribute("data-del-pn");
        state.pageNotes = state.pageNotes.filter((n) => n.id !== id);
        saveState();
        renderToolbar();
        openPageNoteDrawer();
      };
    });

    document.getElementById("dsSavePageNoteBtn").onclick = () => {
      const txt = (document.getElementById("dsPageCommentInput").value || "").trim();
      if (!txt) {
        notify("请先输入你的建议内容");
        return;
      }
      state.pageNotes.push({
        id: `pn_${Date.now()}`,
        pageContext: ctx,
        intents: [...selectedIntents],
        comment: txt,
        updatedAt: nowStr()
      });
      saveState();
      renderToolbar();
      notify("✅ 已加入整页建议");
      openPageNoteDrawer();
    };

    document.getElementById("dsCloseDrawerBtn").onclick = closeDrawer;
    renderToolbar();
  }

  // 3) Suggestion A: Global Theme Tuner Drawer
  function openThemeDrawer() {
    activeDrawer = "theme";
    const g = state.globalTheme;
    const curRadius = g.cardRadius !== null && g.cardRadius !== "" ? Number(g.cardRadius) : 14;
    const curPadding = g.cardPadding !== null && g.cardPadding !== "" ? Number(g.cardPadding) : 16;

    drawerHostEl.innerHTML = `
      <div class="ds-drawer" role="region" aria-label="全局外观调试板">
        <div class="ds-drawer-head">
          <div>
            <div class="ds-drawer-title">🎨 全局外观调试板</div>
            <div class="ds-drawer-sub">实时微调整站字号、配色、圆角与留白，满意后一键发 AI 固化</div>
          </div>
          <button type="button" class="ds-btn ds-sm" id="dsCloseDrawerBtn">关闭</button>
        </div>
        <div class="ds-drawer-body">
          <div class="ds-section">
            <div class="ds-slider-row">
              <div class="ds-slider-head"><span>全站字号比例</span><span class="ds-slider-val" id="dsThemeScaleVal">${g.fontScale || 100}%</span></div>
              <input type="range" class="ds-range" id="dsThemeScaleRange" min="85" max="120" step="2" value="${g.fontScale || 100}" />
            </div>
            <div class="ds-grid-2">
              <div class="ds-slider-row">
                <div class="ds-slider-head"><span>卡片圆角</span><span class="ds-slider-val" id="dsThemeRadiusVal">${g.cardRadius !== null && g.cardRadius !== "" ? g.cardRadius + "px" : "默认 (14px)"}</span></div>
                <input type="range" class="ds-range" id="dsThemeRadiusRange" min="4" max="24" step="1" value="${curRadius}" />
              </div>
              <div class="ds-slider-row">
                <div class="ds-slider-head"><span>卡片留白密度</span><span class="ds-slider-val" id="dsThemePadVal">${g.cardPadding !== null && g.cardPadding !== "" ? g.cardPadding + "px" : "默认 (16px)"}</span></div>
                <input type="range" class="ds-range" id="dsThemePadRange" min="8" max="24" step="1" value="${curPadding}" />
              </div>
            </div>
          </div>

          <div class="ds-section">
            <div class="ds-sec-label"><span>主强调色（按钮与选中态）</span></div>
            <div class="ds-swatches" id="dsAccentSwatches">
              ${ACCENT_PRESETS.map((c) => `<button type="button" class="ds-swatch ${g.accentColor === c.val ? "ds-swatch-active" : ""}" data-color="${escHtml(c.val)}" title="${escHtml(c.label)}" style="background:${c.val === "" ? "linear-gradient(135deg,#fff 45%,#ef4444 45%,#ef4444 55%,#fff 55%)" : c.val}"></button>`).join("")}
              <input type="color" class="ds-color-input" id="dsAccentPicker" value="${escHtml(g.accentColor || "#2563eb")}" title="自定义主色调" />
            </div>
          </div>

          <div class="ds-section">
            <div class="ds-sec-label"><span>💬 全局视觉点评（可选）</span></div>
            <textarea id="dsThemeComment" class="ds-textarea" placeholder="例如：整体圆角改成 18px、主色换成青黛绿看着更护眼，帮我固化到全站...">${escHtml(g.comment || "")}</textarea>
          </div>
        </div>
        <div class="ds-drawer-foot">
          <button type="button" class="ds-btn ds-danger" id="dsResetThemeBtn">↩ 恢复默认外观</button>
          <button type="button" class="ds-btn ds-primary" id="dsSaveThemeBtn">✅ 保存并应用</button>
        </div>
      </div>
    `;

    const scaleR = document.getElementById("dsThemeScaleRange");
    scaleR.oninput = () => {
      state.globalTheme.fontScale = Number(scaleR.value);
      document.getElementById("dsThemeScaleVal").textContent = `${scaleR.value}%`;
      applyGlobalTheme();
      saveState();
      renderToolbar();
    };

    const radR = document.getElementById("dsThemeRadiusRange");
    radR.oninput = () => {
      state.globalTheme.cardRadius = Number(radR.value);
      document.getElementById("dsThemeRadiusVal").textContent = `${radR.value}px`;
      applyGlobalTheme();
      saveState();
      renderToolbar();
    };

    const padR = document.getElementById("dsThemePadRange");
    padR.oninput = () => {
      state.globalTheme.cardPadding = Number(padR.value);
      document.getElementById("dsThemePadVal").textContent = `${padR.value}px`;
      applyGlobalTheme();
      saveState();
      renderToolbar();
    };

    const sw = document.getElementById("dsAccentSwatches");
    const pk = document.getElementById("dsAccentPicker");
    sw.onclick = (e) => {
      const btn = e.target.closest("button.ds-swatch");
      if (!btn) return;
      state.globalTheme.accentColor = btn.getAttribute("data-color") || "";
      sw.querySelectorAll("button.ds-swatch").forEach((b) => b.classList.toggle("ds-swatch-active", b === btn));
      if (state.globalTheme.accentColor.startsWith("#")) pk.value = state.globalTheme.accentColor;
      applyGlobalTheme();
      saveState();
      renderToolbar();
    };
    pk.oninput = () => {
      state.globalTheme.accentColor = pk.value;
      sw.querySelectorAll("button.ds-swatch").forEach((b) => b.classList.remove("ds-swatch-active"));
      applyGlobalTheme();
      saveState();
      renderToolbar();
    };

    document.getElementById("dsThemeComment").oninput = (e) => {
      state.globalTheme.comment = e.target.value;
      saveState();
      renderToolbar();
    };

    document.getElementById("dsResetThemeBtn").onclick = () => {
      state.globalTheme = defaultState().globalTheme;
      saveState();
      applyGlobalTheme();
      renderToolbar();
      openThemeDrawer();
      notify("↩ 已恢复默认全局外观");
    };

    document.getElementById("dsSaveThemeBtn").onclick = () => {
      saveState();
      renderToolbar();
      closeDrawer();
      notify("✅ 全局外观调整已记入修改单");
    };
    document.getElementById("dsCloseDrawerBtn").onclick = closeDrawer;
    renderToolbar();
  }

  // 4) Suggestion C: Safe UI State Simulator Drawer
  function openSimDrawer() {
    activeDrawer = "sim";
    drawerHostEl.innerHTML = `
      <div class="ds-drawer" role="region" aria-label="安全测试浮窗模拟器">
        <div class="ds-drawer-head">
          <div>
            <div class="ds-drawer-title">🧪 安全测试浮窗模拟</div>
            <div class="ds-drawer-sub">纯界面展示，绝不修改任何真实笔记或书架数据；弹出后可切到「🎯 点选」调样式</div>
          </div>
          <button type="button" class="ds-btn ds-sm" id="dsCloseDrawerBtn">关闭</button>
        </div>
        <div class="ds-drawer-body">
          <div class="ds-section">
            <div class="ds-sec-label"><span>一键弹出平时少见的界面状态</span></div>
            <div class="ds-grid-2">
              <button type="button" class="ds-btn" id="dsSimUpdateBtn">✨ 发现新版本提醒条</button>
              <button type="button" class="ds-btn" id="dsSimDoubanOkBtn">✅ 豆瓣查分成功浮窗</button>
              <button type="button" class="ds-btn" id="dsSimDoubanNoneBtn">⚪ 豆瓣暂无评分浮窗</button>
              <button type="button" class="ds-btn" id="dsSimBatchBarBtn">🔍 批量查豆瓣进度条</button>
              <button type="button" class="ds-btn" id="dsSimToastBtn">💬 底部 Toast 轻提示</button>
              <button type="button" class="ds-btn ds-danger" id="dsSimClearAllBtn">🧹 收起全部模拟浮窗</button>
            </div>
          </div>
          ${window.innerWidth >= 500 ? `
            <div class="ds-section">
              <div class="ds-sec-label"><span>📱 电脑端多机型视口快速切换</span></div>
              <div class="ds-row">
                <button type="button" class="ds-btn ${state.viewport === "full" ? "ds-primary" : ""}" data-set-vp="full">🖥️ 电脑全宽</button>
                <button type="button" class="ds-btn ${state.viewport === "390" ? "ds-primary" : ""}" data-set-vp="390">📱 390px 标准手机</button>
                <button type="button" class="ds-btn ${state.viewport === "360" ? "ds-primary" : ""}" data-set-vp="360">📱 360px 窄屏手机</button>
              </div>
            </div>
          ` : ""}
        </div>
      </div>
    `;

    document.getElementById("dsSimUpdateBtn").onclick = () => {
      const banner = document.getElementById("appUpdateBanner");
      const titleEl = document.getElementById("appUpdateBannerTitle");
      const subEl = document.getElementById("appUpdateBannerSub");
      if (banner) {
        if (titleEl) titleEl.textContent = "✨ 发现新版本 v2.3.1（模拟预览）";
        if (subEl) subEl.textContent = "【开发模式模拟】包含最新界面与体验优化，不会修改本地数据";
        banner.classList.remove("hidden");
        banner.setAttribute("data-ds-simulated", "1");
        closeDrawer();
        notify("已弹出新版本提醒条，可切「🎯 点选」调整它");
      }
    };

    document.getElementById("dsSimDoubanOkBtn").onclick = () => {
      if (typeof window.showDoubanResultPopup === "function") {
        window.showDoubanResultPopup({
          title: "✅ 已自动填入豆瓣评分（模拟）",
          badge: "ISBN 精准匹配",
          meta: "《思考，快与慢》 · 8.1 分 · 12.4 万人评价 · 中信出版社",
          variant: "match",
          durationMs: 30000
        });
        const pop = document.getElementById("doubanResultPopup");
        if (pop) pop.setAttribute("data-ds-simulated", "1");
        closeDrawer();
      }
    };

    document.getElementById("dsSimDoubanNoneBtn").onclick = () => {
      if (typeof window.showDoubanResultPopup === "function") {
        window.showDoubanResultPopup({
          title: "⚪ 豆瓣暂无评分（模拟）",
          badge: "ISBN 精准匹配",
          meta: "《示例冷门书籍》 · 评价人数不足 · 人民邮电出版社",
          variant: "none",
          durationMs: 30000
        });
        const pop = document.getElementById("doubanResultPopup");
        if (pop) pop.setAttribute("data-ds-simulated", "1");
        closeDrawer();
      }
    };

    document.getElementById("dsSimBatchBarBtn").onclick = () => {
      const bar = document.getElementById("batchDoubanBar");
      const titleEl = document.getElementById("batchDoubanTitle");
      const statsEl = document.getElementById("batchDoubanStats");
      const fill = document.getElementById("batchDoubanFill");
      if (bar) {
        if (typeof window.switchTab === "function") window.switchTab("shelf");
        if (titleEl) titleEl.textContent = "【模拟】正在查询第 4 / 12 本：《原则》...";
        if (statsEl) statsEl.textContent = "已成功 3 · 暂无评分 1";
        if (fill) fill.style.width = "35%";
        bar.classList.remove("hidden");
        bar.setAttribute("data-ds-simulated", "1");
        closeDrawer();
        notify("已展开批量查豆瓣进度条（纯界面模拟）");
      }
    };

    document.getElementById("dsSimToastBtn").onclick = () => {
      notify("💬 这是一条模拟 Toast 提示消息（3秒后消失）", 3500);
    };

    document.getElementById("dsSimClearAllBtn").onclick = () => {
      ["appUpdateBanner", "doubanResultPopup", "batchDoubanBar"].forEach((id) => {
        const el = document.getElementById(id);
        if (el && el.getAttribute("data-ds-simulated") === "1") {
          el.classList.add("hidden");
          el.removeAttribute("data-ds-simulated");
        }
      });
      notify("🧹 已收起所有模拟浮窗");
    };

    drawerHostEl.querySelectorAll("[data-set-vp]").forEach((btn) => {
      btn.onclick = () => {
        state.viewport = btn.getAttribute("data-set-vp") || "full";
        saveState();
        applyViewportFrame();
        renderToolbar();
        openSimDrawer();
      };
    });

    document.getElementById("dsCloseDrawerBtn").onclick = closeDrawer;
    renderToolbar();
  }

  // 5) Export Change Order Drawer
  function buildChangeOrderPayload() {
    const appVer = (typeof window.APP_VERSION === "string" ? window.APP_VERSION : "v2.3.0");
    const appBuild = (typeof window.APP_BUILD === "string" ? window.APP_BUILD : "");
    return {
      schema: "weread-dev-studio-change-order/v1",
      generatedAt: nowStr(),
      appVersion: `${appVer}${appBuild ? " · " + appBuild : ""}`,
      viewport: `${window.innerWidth}x${window.innerHeight}${state.viewport !== "full" ? ` (sim:${state.viewport}px)` : ""}`,
      globalTheme: hasGlobalThemeDiff() ? state.globalTheme : null,
      elementEdits: state.edits.map((e) => {
        const cleanStyles = {};
        Object.entries(e.styles || {}).forEach(([k, v]) => {
          if (v !== "" && v !== null && v !== undefined) cleanStyles[k] = v;
        });
        return {
          num: e.num,
          pageContext: e.pageContext,
          selector: e.selector,
          tagName: e.tagName,
          elId: e.elId || undefined,
          originalText: e.originalText,
          newText: e.newText !== e.originalText ? e.newText : undefined,
          styles: Object.keys(cleanStyles).length ? cleanStyles : undefined,
          orderDelta: e.orderDelta || undefined,
          hiddenPreview: e.hiddenPreview || undefined,
          intents: (e.intents && e.intents.length) ? e.intents : undefined,
          comment: (e.comment || "").trim() || undefined
        };
      }),
      pageNotes: state.pageNotes.map((pn) => ({
        pageContext: pn.pageContext,
        intents: pn.intents,
        comment: pn.comment
      }))
    };
  }

  function buildChangeOrderMarkdown() {
    const payload = buildChangeOrderPayload();
    const lines = [];
    lines.push(`# 🛠️ UI 视觉调优与修改单（请帮我固化到代码）`);
    lines.push(`- 导出时间：${payload.generatedAt}`);
    lines.push(`- 应用版本：${payload.appVersion} ｜ 视口：${payload.viewport}`);
    lines.push("");

    if (payload.globalTheme) {
      const g = payload.globalTheme;
      lines.push(`## 🎨 全局外观调整`);
      if (g.fontScale && Number(g.fontScale) !== 100) lines.push(`- 全站字号缩放：\`${g.fontScale}%\``);
      if (g.accentColor) lines.push(`- 主强调色：\`${g.accentColor}\``);
      if (g.cardRadius !== null && g.cardRadius !== "") lines.push(`- 卡片圆角：\`${g.cardRadius}px\``);
      if (g.cardPadding !== null && g.cardPadding !== "") lines.push(`- 卡片留白密度：\`${g.cardPadding}px\``);
      if ((g.comment || "").trim()) lines.push(`- 全局点评：${g.comment.trim()}`);
      lines.push("");
    }

    if (payload.elementEdits.length) {
      lines.push(`## 🎯 元素级改动与点评（共 ${payload.elementEdits.length} 处）`);
      payload.elementEdits.forEach((e) => {
        lines.push(`### #${e.num} · [${e.pageContext}] \`${e.selector}\``);
        if (e.newText !== undefined) {
          lines.push(`- **文字修改**：「${e.originalText || "（空）"}」 → 「${e.newText}」`);
        } else if (e.originalText) {
          lines.push(`- **元素文字**：「${e.originalText}」`);
        }
        if (e.styles) {
          const stParts = Object.entries(e.styles).map(([k, v]) => `${k}: ${v}`);
          lines.push(`- **样式微调**：${stParts.join("，")}`);
        }
        if (e.orderDelta) {
          lines.push(`- **位置顺序**：同级${e.orderDelta < 0 ? `前移 ${Math.abs(e.orderDelta)} 位` : `后移 ${e.orderDelta} 位`}`);
        }
        if (e.hiddenPreview) {
          lines.push(`- **显隐建议**：建议隐藏/移除此元素`);
        }
        if (e.intents && e.intents.length) {
          lines.push(`- **修改意图**：${e.intents.join(" / ")}`);
        }
        if (e.comment) {
          lines.push(`- **💬 我的点评**：${e.comment}`);
        }
        lines.push("");
      });
    }

    if (payload.pageNotes.length) {
      lines.push(`## 📌 整页 / 整体建议（共 ${payload.pageNotes.length} 条）`);
      payload.pageNotes.forEach((pn, idx) => {
        const tagPart = pn.intents && pn.intents.length ? ` [${pn.intents.join(" / ")}]` : "";
        lines.push(`${idx + 1}. **[${pn.pageContext}]**${tagPart}：${pn.comment}`);
      });
      lines.push("");
    }

    if (!payload.globalTheme && !payload.elementEdits.length && !payload.pageNotes.length) {
      lines.push(`（当前还没有记录任何修改或点评）`);
    } else {
      lines.push(`---`);
      lines.push(`<details><summary>机器精确 JSON 附录（供 AI 零误差定位）</summary>`);
      lines.push("");
      lines.push("```json");
      lines.push(JSON.stringify(payload, null, 2));
      lines.push("```");
      lines.push(`</details>`);
    }

    return lines.join("\n");
  }

  async function copyTextReliable(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (_) {}
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.left = "-9999px";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      return ok;
    } catch (_) {
      return false;
    }
  }

  function openExportDrawer() {
    activeDrawer = "export";
    const md = buildChangeOrderMarkdown();
    const count = totalCount();

    drawerHostEl.innerHTML = `
      <div class="ds-drawer" role="region" aria-label="修改单与导出">
        <div class="ds-drawer-head">
          <div>
            <div class="ds-drawer-title">📋 AI 修改单（共 ${count} 项）</div>
            <div class="ds-drawer-sub">复制后直接发给 AI 即可按清单精准改代码固化</div>
          </div>
          <button type="button" class="ds-btn ds-sm" id="dsCloseDrawerBtn">关闭</button>
        </div>
        <div class="ds-drawer-body">
          ${count === 0 ? `
            <div class="ds-section" style="text-align:center; padding:18px; color:#64748b;">
              还没有任何修改记录。<br/>点击底部工具条的 <strong>「🎯 点选」</strong>，直接点页面上的任意按钮或文字开始调整与点评吧！
            </div>
          ` : `
            ${hasGlobalThemeDiff() ? `
              <div class="ds-order-item">
                <div style="display:flex; justify-content:space-between; align-items:center;">
                  <strong>🎨 全局外观调整</strong>
                  <button type="button" class="ds-btn ds-sm" id="dsJumpThemeBtn">编辑</button>
                </div>
                <div style="font-size:12px; color:#475569;">
                  字号 ${escHtml(state.globalTheme.fontScale || 100)}%
                  ${state.globalTheme.accentColor ? ` · 主色 ${escHtml(state.globalTheme.accentColor)}` : ""}
                  ${state.globalTheme.cardRadius !== null && state.globalTheme.cardRadius !== "" ? ` · 圆角 ${escHtml(state.globalTheme.cardRadius)}px` : ""}
                  ${state.globalTheme.cardPadding !== null && state.globalTheme.cardPadding !== "" ? ` · 留白 ${escHtml(state.globalTheme.cardPadding)}px` : ""}
                </div>
                ${state.globalTheme.comment ? `<div style="font-size:12px; color:#0f172a;">💬 ${escHtml(state.globalTheme.comment)}</div>` : ""}
              </div>
            ` : ""}

            ${state.edits.map((e) => `
              <div class="ds-order-item">
                <div style="display:flex; justify-content:space-between; align-items:center; gap:6px;">
                  <div style="display:flex; align-items:center; gap:6px; min-width:0;">
                    <span class="ds-order-num">#${e.num}</span>
                    <strong style="font-size:12.5px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${escHtml(e.pageContext)} · ${escHtml(e.newText || e.originalText || e.selector)}</strong>
                  </div>
                  <div class="ds-row" style="gap:4px; flex-shrink:0;">
                    <button type="button" class="ds-btn ds-sm" data-edit-item="${escHtml(e.id)}">编辑</button>
                    <button type="button" class="ds-btn ds-sm ds-danger" data-undo-item="${escHtml(e.id)}">撤销</button>
                  </div>
                </div>
                <div style="font-size:11.5px; color:#64748b; font-family:ui-monospace,monospace; overflow:hidden; text-overflow:ellipsis;">${escHtml(e.selector)}</div>
                ${e.newText !== e.originalText ? `<div style="font-size:12px;">✏️ 「${escHtml(e.originalText)}」 → <strong>「${escHtml(e.newText)}」</strong></div>` : ""}
                ${e.hiddenPreview ? `<div style="font-size:12px; color:#dc2626;">🙈 已标记为建议隐藏/移除</div>` : ""}
                ${e.orderDelta ? `<div style="font-size:12px; color:#4f46e5;">🔀 同级${e.orderDelta < 0 ? `前移 ${Math.abs(e.orderDelta)} 位` : `后移 ${e.orderDelta} 位`}</div>` : ""}
                ${e.comment ? `<div style="font-size:12.5px; color:#0f172a;">💬 ${escHtml(e.comment)}</div>` : ""}
              </div>
            `).join("")}

            ${state.pageNotes.map((pn) => `
              <div class="ds-order-item">
                <div style="display:flex; justify-content:space-between; align-items:center;">
                  <strong style="font-size:12.5px;">📌 [${escHtml(pn.pageContext)}] 整页建议</strong>
                  <button type="button" class="ds-btn ds-sm ds-danger" data-undo-pn="${escHtml(pn.id)}">删除</button>
                </div>
                <div style="font-size:12.5px;">${escHtml(pn.comment)}</div>
              </div>
            `).join("")}

            <details>
              <summary style="cursor:pointer; font-size:12px; font-weight:600; color:#475569;">预览将复制的 Markdown + JSON 文本</summary>
              <pre class="ds-export-preview" id="dsExportPreviewPre" style="margin-top:6px;">${escHtml(md)}</pre>
            </details>
          `}
        </div>
        <div class="ds-drawer-foot">
          <button type="button" class="ds-btn ds-danger" id="dsResetAllBtn" ${count === 0 ? "disabled" : ""}>🧹 全部还原</button>
          <div class="ds-row" style="gap:6px;">
            <button type="button" class="ds-btn" id="dsDownloadJsonBtn" ${count === 0 ? "disabled" : ""}>💾 导出 .json</button>
            <button type="button" class="ds-btn ds-primary" id="dsCopyMdBtn" ${count === 0 ? "disabled" : ""}>📋 一键复制发给 AI</button>
          </div>
        </div>
      </div>
    `;

    const jumpTheme = document.getElementById("dsJumpThemeBtn");
    if (jumpTheme) jumpTheme.onclick = openThemeDrawer;

    drawerHostEl.querySelectorAll("[data-edit-item]").forEach((btn) => {
      btn.onclick = () => {
        const id = btn.getAttribute("data-edit-item");
        const ed = state.edits.find((x) => x.id === id);
        const el = findElementForEdit(ed);
        if (el) {
          el.scrollIntoView({ behavior: "smooth", block: "center" });
          openInspectorForElement(el, id);
        } else {
          notify("⚠️ 该元素当前不在视野中，请先切换到对应页面后再编辑");
        }
      };
    });

    drawerHostEl.querySelectorAll("[data-undo-item]").forEach((btn) => {
      btn.onclick = () => {
        deleteEditById(btn.getAttribute("data-undo-item"));
        openExportDrawer();
      };
    });

    drawerHostEl.querySelectorAll("[data-undo-pn]").forEach((btn) => {
      btn.onclick = () => {
        const id = btn.getAttribute("data-undo-pn");
        state.pageNotes = state.pageNotes.filter((n) => n.id !== id);
        saveState();
        renderToolbar();
        openExportDrawer();
      };
    });

    const copyBtn = document.getElementById("dsCopyMdBtn");
    if (copyBtn) {
      copyBtn.onclick = async () => {
        const ok = await copyTextReliable(buildChangeOrderMarkdown());
        if (ok) {
          copyBtn.textContent = "✅ 已复制！直接粘贴发给 AI";
          setTimeout(() => { if (copyBtn) copyBtn.textContent = "📋 一键复制发给 AI"; }, 2200);
          notify("📋 修改单已复制，直接粘贴发给我就能固化！");
        } else {
          notify("⚠️ 自动复制受限，请展开下方预览手动全选复制");
        }
      };
    }

    const dlBtn = document.getElementById("dsDownloadJsonBtn");
    if (dlBtn) {
      dlBtn.onclick = () => {
        const blob = new Blob([JSON.stringify(buildChangeOrderPayload(), null, 2)], { type: "application/json;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `weread-ui-change-order-${Date.now()}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        notify("💾 已下载修改单 .json");
      };
    }

    const resetBtn = document.getElementById("dsResetAllBtn");
    if (resetBtn) {
      let armed = false;
      resetBtn.onclick = () => {
        if (!armed) {
          armed = true;
          resetBtn.textContent = "⚠️ 再点一次确认清空全部";
          setTimeout(() => {
            armed = false;
            if (resetBtn) resetBtn.textContent = "🧹 全部还原";
          }, 3500);
          return;
        }
        resetAllEdits();
      };
    }

    document.getElementById("dsCloseDrawerBtn").onclick = closeDrawer;
    renderToolbar();
  }

  // --- Global Event Listeners ---
  function onToolbarClick(e) {
    const btn = e.target.closest("button[data-ds-act]");
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    const act = btn.getAttribute("data-ds-act");
    if (act === "mode-browse") {
      state.mode = "browse";
      saveState();
      syncPickModeClass();
      renderToolbar();
      notify("👆 浏览模式：可正常点击切换页面");
    } else if (act === "mode-pick") {
      state.mode = "pick";
      saveState();
      syncPickModeClass();
      if (activeDrawer) closeDrawer();
      renderToolbar();
      notify("🎯 点选模式：点击任意按钮或文字即可调整与点评");
    } else if (act === "open-page-note") {
      if (activeDrawer === "pageNote") closeDrawer();
      else openPageNoteDrawer();
    } else if (act === "open-theme") {
      if (activeDrawer === "theme") closeDrawer();
      else openThemeDrawer();
    } else if (act === "open-sim") {
      if (activeDrawer === "sim") closeDrawer();
      else openSimDrawer();
    } else if (act === "cycle-vp") {
      const order = ["full", "390", "360"];
      const next = order[(order.indexOf(state.viewport) + 1) % order.length];
      state.viewport = next;
      saveState();
      applyViewportFrame();
      renderToolbar();
    } else if (act === "toggle-pins") {
      state.showPins = !state.showPins;
      saveState();
      renderToolbar();
      scheduleRenderPins();
      notify(state.showPins ? "📍 已显示修改编号大头针" : "📍 已隐藏编号大头针（修改仍保留）");
    } else if (act === "open-export") {
      if (activeDrawer === "export") closeDrawer();
      else openExportDrawer();
    } else if (act === "exit") {
      exitDevStudio();
    }
  }

  function onCaptureClick(e) {
    if (state.mode !== "pick") return;
    if (isStudioNode(e.target)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    e.stopPropagation();
    const target = e.target && e.target.nodeType === 1 ? e.target : e.target?.parentElement;
    if (target && target !== document.body && target !== document.documentElement) {
      openInspectorForElement(target);
    }
  }

  function onPointerMove(e) {
    if (state.mode !== "pick" || activeDrawer) return;
    if (e.pointerType === "touch") return;
    const target = e.target && e.target.nodeType === 1 ? e.target : null;
    if (!target || isStudioNode(target) || target === document.body || target === document.documentElement) {
      if (hoverBoxEl) hoverBoxEl.style.display = "none";
      lastHoveredEl = null;
      return;
    }
    if (target !== lastHoveredEl) {
      lastHoveredEl = target;
      highlightElement(target);
    }
  }

  function onKeyDown(e) {
    if (e.key === "Escape") {
      if (activeDrawer) {
        e.preventDefault();
        closeDrawer();
      } else if (state.mode === "pick") {
        state.mode = "browse";
        saveState();
        syncPickModeClass();
        renderToolbar();
      }
    }
  }

  function startObserver() {
    if (observer) return;
    observer = new MutationObserver((mutations) => {
      if (isApplyingMutations) return;
      if (mutations.every((m) => isStudioNode(m.target))) return;
      clearTimeout(applyTimer);
      applyTimer = setTimeout(() => {
        applyAllEdits();
      }, 120);
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "style"]
    });
  }

  function exitDevStudio() {
    try {
      window.localStorage.removeItem(ENABLE_KEY);
      window.sessionStorage.removeItem(ENABLE_KEY);
      // 写入显式退出锁：即使桌面图标/书签硬编码了 ?dev=1，点退出后也不会自动复活
      window.localStorage.setItem(DISMISSED_KEY, "1");
      const u = new URL(window.location.href);
      if (u.searchParams.has("dev")) {
        u.searchParams.delete("dev");
        window.history.replaceState(null, "", u.pathname + u.search + u.hash);
      }
    } catch (_) {}
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    clearTimeout(applyTimer);
    state.mode = "browse";
    state.viewport = "full";
    saveState();
    syncPickModeClass();
    applyViewportFrame();
    closeDrawer();
    if (rootEl) rootEl.classList.add("ds-hidden");
    if (pinLayerEl) pinLayerEl.classList.add("ds-hidden");
    if (hoverBoxEl) hoverBoxEl.style.display = "none";
    if (typeof window.syncDevModeSettingsUI === "function") window.syncDevModeSettingsUI();
    notify("已退出开发者模式（修改单草稿已保留，加 ?dev=1 或在设置中可随时回来）", 3600);
  }

  function openDevStudio() {
    if (!rootEl) mountDOM();
    if (rootEl) rootEl.classList.remove("ds-hidden");
    if (pinLayerEl) pinLayerEl.classList.remove("ds-hidden");
    startObserver();
    applyAllEdits();
    renderToolbar();
    if (typeof window.syncDevModeSettingsUI === "function") window.syncDevModeSettingsUI();
  }

  // Bind global listeners once
  mountDOM();
  toolbarEl.addEventListener("click", onToolbarClick);
  window.addEventListener("click", onCaptureClick, true);
  window.addEventListener("pointermove", onPointerMove, { passive: true });
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("scroll", scheduleRenderPins, true);
  window.addEventListener("resize", () => {
    applyViewportFrame();
    applySavedDockPos();
    renderToolbar();
    scheduleRenderPins();
  });
  startObserver();

  window.WeReadDevStudio = {
    _mounted: true,
    open: openDevStudio,
    close: exitDevStudio,
    toggle: () => {
      if (rootEl && !rootEl.classList.contains("ds-hidden")) exitDevStudio();
      else openDevStudio();
    },
    getState: () => state,
    exportMarkdown: buildChangeOrderMarkdown,
    exportPayload: buildChangeOrderPayload,
    resetAll: resetAllEdits
  };

  if (typeof window.syncDevModeSettingsUI === "function") window.syncDevModeSettingsUI();
  notify("🛠️ 可视化开发者模式已开启：点「🎯 点选」开始调按钮与写点评", 3200);
})();
