// feedback.js
// 极简用户反馈弹窗模块：负责采集反馈内容、可选联系方式及只读运行上下文，提交至 POST /api/feedback
// 安全约束：绝不采集或上传用户笔记、书架数据、微信读书同步密钥或服务端口令。

(function initFeedbackModule() {
  const FEEDBACK_ENDPOINT = "/api/feedback";
  const CONTACT_STORAGE_KEY = "wr_feedback_contact";
  const MAX_CONTENT_LEN = 5000;
  const COOLDOWN_MS = 15000;

  let _submitting = false;
  let _lastSubmittedAt = 0;

  function _notify(msg) {
    if (typeof showToast === "function") {
      showToast(msg);
    }
  }

  function _getSavedContact() {
    try {
      return (window.localStorage.getItem(CONTACT_STORAGE_KEY) || "").trim();
    } catch (_) {
      return "";
    }
  }

  function _saveContact(val) {
    try {
      const clean = String(val || "").trim();
      if (clean) window.localStorage.setItem(CONTACT_STORAGE_KEY, clean);
      else window.localStorage.removeItem(CONTACT_STORAGE_KEY);
    } catch (_) {}
  }

  function _detectAppVersion() {
    if (typeof window.APP_VERSION === "string" && window.APP_VERSION.trim()) {
      return window.APP_VERSION.trim();
    }
    if (typeof APP_VERSION === "string" && APP_VERSION.trim()) {
      return APP_VERSION.trim();
    }
    return "unknown";
  }

  function _detectCurrentPageContext() {
    const tabMap = {
      review: "随机回顾",
      shelf: "书架",
      books: "书单与年度",
      vault: "卢曼卡片笔记盒"
    };
    const tabKey = typeof currentTabName === "string" ? currentTabName : "review";
    let pageLabel = tabMap[tabKey] || tabKey;

    if (tabKey === "shelf") {
      const detailEl = document.getElementById("shelfDetailView");
      if (detailEl && !detailEl.classList.contains("hidden")) {
        pageLabel += " / 书籍详情";
      }
    } else if (tabKey === "vault" && typeof currentVaultMode === "string") {
      const vaultMap = {
        zettel: "永久卡片盒",
        moc: "主题索引",
        graph: "关系图谱",
        lit: "书摘整理"
      };
      pageLabel += ` / ${vaultMap[currentVaultMode] || currentVaultMode}`;
    } else if (tabKey === "review" && typeof currentReviewMode === "string") {
      pageLabel += currentReviewMode === "zettel" ? " / 重温永久卡" : " / 消化新书摘";
    }

    const isStandalone = Boolean(
      (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) ||
      window.navigator.standalone === true
    );
    const modeTag = isStandalone ? "PWA独立模式" : "浏览器模式";
    return `${pageLabel} (${modeTag})`;
  }

  function _setStatus(msg, isError = false) {
    const el = document.getElementById("feedbackStatusText");
    if (!el) return;
    if (!msg) {
      el.textContent = "";
      el.classList.add("hidden");
      return;
    }
    el.textContent = msg;
    el.style.color = isError ? "#dc2626" : "#15803d";
    el.classList.remove("hidden");
  }

  function _updateCharCount() {
    const ta = document.getElementById("feedbackContentInput");
    const counter = document.getElementById("feedbackCharCount");
    if (!ta || !counter) return;
    const len = ta.value.length;
    counter.textContent = `${len} / ${MAX_CONTENT_LEN}`;
    counter.style.color = len > MAX_CONTENT_LEN ? "#dc2626" : "#9ca3af";
  }

  function _setSubmittingState(submitting) {
    _submitting = !!submitting;
    const btn = document.getElementById("feedbackSubmitBtn");
    const ta = document.getElementById("feedbackContentInput");
    const contactInput = document.getElementById("feedbackContactInput");
    if (btn) {
      btn.disabled = _submitting;
      btn.textContent = _submitting ? "发送中..." : "📨 提交反馈";
      btn.style.opacity = _submitting ? "0.7" : "1";
    }
    if (ta) ta.disabled = _submitting;
    if (contactInput) contactInput.disabled = _submitting;
  }

  function openFeedbackModal() {
    const modal = document.getElementById("feedbackModal");
    if (!modal) return;
    const contactInput = document.getElementById("feedbackContactInput");
    if (contactInput && !contactInput.value) {
      contactInput.value = _getSavedContact();
    }
    const verLabel = document.getElementById("feedbackVersionMeta");
    if (verLabel) {
      verLabel.textContent = `当前版本：${_detectAppVersion()} · ${_detectCurrentPageContext()}`;
    }
    _setStatus("");
    _updateCharCount();
    modal.classList.remove("hidden");

    if (typeof pushNavState === "function") {
      const tab = typeof currentTabName === "string" ? currentTabName : "review";
      pushNavState({ tab, view: "modal-feedback" });
    }

    const ta = document.getElementById("feedbackContentInput");
    if (ta) {
      setTimeout(() => {
        try { ta.focus(); } catch (_) {}
      }, 60);
    }
  }

  function closeFeedbackModal() {
    if (_submitting) return;
    const modal = document.getElementById("feedbackModal");
    if (modal) modal.classList.add("hidden");
  }

  function onFeedbackInputChange() {
    _updateCharCount();
    _setStatus("");
  }

  async function submitUserFeedback() {
    if (_submitting) return;

    const ta = document.getElementById("feedbackContentInput");
    const contactInput = document.getElementById("feedbackContactInput");
    const content = (ta ? ta.value : "").trim();
    const contact = (contactInput ? contactInput.value : "").trim();

    if (!content) {
      _setStatus("请先填写你的建议或遇到的问题", true);
      if (ta) ta.focus();
      return;
    }
    if (content.length > MAX_CONTENT_LEN) {
      _setStatus(`反馈内容不能超过 ${MAX_CONTENT_LEN} 字`, true);
      return;
    }
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      _setStatus("当前处于离线状态，请联网后再提交反馈", true);
      return;
    }

    const now = Date.now();
    if (_lastSubmittedAt && now - _lastSubmittedAt < COOLDOWN_MS) {
      const waitSec = Math.ceil((COOLDOWN_MS - (now - _lastSubmittedAt)) / 1000);
      _setStatus(`刚刚已提交过反馈，请 ${waitSec} 秒后再试`, true);
      return;
    }

    _saveContact(contact);
    _setStatus("");
    _setSubmittingState(true);

    const ctrl = typeof AbortController === "function" ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), 15000) : null;
    try {
      const res = await fetch(FEEDBACK_ENDPOINT, {
        method: "POST",
        headers: {
          "Content-Type": "application/json; charset=utf-8"
        },
        body: JSON.stringify({
          content,
          contact,
          website: (document.getElementById("feedbackHpInput")?.value || "").trim(),
          page: _detectCurrentPageContext(),
          userAgent: typeof navigator !== "undefined" ? (navigator.userAgent || "") : "",
          appVersion: _detectAppVersion()
        }),
        signal: ctrl ? ctrl.signal : undefined
      });

      const data = await res.json().catch(() => null);
      if (!res.ok || !data || !data.ok) {
        const errMsg = (data && data.error) || `提交失败（HTTP ${res.status}）`;
        _setStatus(errMsg, true);
        return;
      }

      _lastSubmittedAt = Date.now();
      if (ta) ta.value = "";
      _updateCharCount();
      _setSubmittingState(false);
      closeFeedbackModal();
      _notify("✅ 反馈已收到，感谢你的建议！");
    } catch (err) {
      _setStatus(err && err.name === "AbortError" ? "请求超时，请检查网络后重试" : "网络请求失败，请检查网络连接后重试", true);
    } finally {
      if (timer) clearTimeout(timer);
      if (_submitting) _setSubmittingState(false);
    }
  }

  window.openFeedbackModal = openFeedbackModal;
  window.closeFeedbackModal = closeFeedbackModal;
  window.submitUserFeedback = submitUserFeedback;
  window.onFeedbackInputChange = onFeedbackInputChange;
})();
