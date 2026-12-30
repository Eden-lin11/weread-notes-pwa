// ==================== 本地中文书摘朗读模块（Web Speech API · 零费用离线可用） ====================
// 自动优选高品质中文语音包（微软晓晓/云希 Natural、苹果 Tingting、Google 普通话等），支持语速、声线与朗读范围配置。
(function initNoteTtsModule() {
  const PREFS_KEY = "wr_tts_prefs_v1";
  const DEFAULT_PREFS = {
    rate: 1.0,
    voiceURI: "", // 空表示自动优选最佳中文语音
    includeThought: false // 默认仅读划线原文（可在设置中切换连同当时想法一起读）
  };

  let _prefs = loadPrefs();
  let _activeNoteId = "";
  let _activeUtter = null;
  let _speakTimer = null;

  function loadPrefs() {
    try {
      const raw = window.localStorage.getItem(PREFS_KEY);
      if (raw) {
        const p = JSON.parse(raw);
        if (p && typeof p === "object") {
          return {
            rate: Math.max(0.6, Math.min(2.0, Number(p.rate) || 1.0)),
            voiceURI: String(p.voiceURI || ""),
            includeThought: Boolean(p.includeThought)
          };
        }
      }
    } catch {}
    return { ...DEFAULT_PREFS };
  }

  function savePrefs() {
    try { window.localStorage.setItem(PREFS_KEY, JSON.stringify(_prefs)); } catch {}
  }

  function isTtsSupported() {
    return typeof window !== "undefined" && "speechSynthesis" in window && typeof SpeechSynthesisUtterance !== "undefined";
  }

  // 给系统枚举到的中文语音包按音质打分排序（优先 Natural / Neural / Online / 晓晓 / 云希 / 婷婷 / Google 普通话）
  function scoreChineseVoice(v) {
    const lang = String(v.lang || "").toLowerCase();
    const name = String(v.name || "");
    const low = name.toLowerCase();
    let score = 0;

    if (lang.startsWith("zh-cn") || lang === "zh_cn" || lang === "zh-hans") score += 40;
    else if (lang.startsWith("zh")) score += 24;
    else if (/chinese|中文|普通话|mandarin|xiaoxiao|yunxi|tingting/i.test(name)) score += 20;
    else return -1;

    if (/natural|neural|online/i.test(low)) score += 50;
    if (/xiaoxiao|晓晓/i.test(name)) score += 32;
    else if (/yunxi|云希|xiaoyi|晓伊|yunjian|云健|yunyang|云扬/i.test(name)) score += 28;
    else if (/ting-?ting|婷婷|sinji|meijia|siri|enhanced|premium/i.test(name)) score += 25;
    else if (/google\s*普通话|google\s*中文|google.*chinese/i.test(low)) score += 22;
    else if (/huihui|yaoyao|kangkang/i.test(low)) score += 12;

    if (/cantonese|粤语|hk|yue|taiwan|tw/i.test(low) && !lang.startsWith("zh-cn")) score -= 6;
    if (v.localService) score += 2;
    return score;
  }

  function getSortedChineseVoices() {
    if (!isTtsSupported()) return [];
    let all = [];
    try { all = window.speechSynthesis.getVoices() || []; } catch { all = []; }
    const zh = all
      .map((v) => ({ v, score: scoreChineseVoice(v) }))
      .filter((x) => x.score >= 0)
      .sort((a, b) => b.score - a.score)
      .map((x) => x.v);
    return zh;
  }

  function pickBestVoice() {
    const zh = getSortedChineseVoices();
    if (!zh.length) return null;
    if (_prefs.voiceURI) {
      const hit = zh.find((v) => v.voiceURI === _prefs.voiceURI || v.name === _prefs.voiceURI);
      if (hit) return hit;
    }
    return zh[0];
  }

  function syncSpeakButtonStates() {
    document.querySelectorAll(".note-tts-btn[data-tts-note-id]").forEach((btn) => {
      const speaking = Boolean(_activeNoteId && btn.dataset.ttsNoteId === _activeNoteId);
      btn.classList.toggle("is-speaking", speaking);
      btn.textContent = speaking ? "⏹" : "🔊";
      btn.title = speaking ? "点击停止朗读" : "朗读这条书摘";
      btn.setAttribute("aria-label", speaking ? "停止朗读" : "朗读这条书摘");
      btn.setAttribute("aria-pressed", speaking ? "true" : "false");
    });
  }

  function stopNoteTts() {
    clearTimeout(_speakTimer);
    _speakTimer = null;
    _activeNoteId = "";
    _activeUtter = null;
    if (isTtsSupported()) {
      try { window.speechSynthesis.cancel(); } catch {}
    }
    syncSpeakButtonStates();
  }

  function speakRawText(text, noteId = "") {
    if (!isTtsSupported()) {
      if (typeof showToast === "function") showToast("当前浏览器不支持本地语音朗读（Web Speech API）");
      return;
    }
    const clean = String(text || "").replace(/\s+/g, " ").trim();
    if (!clean) {
      if (typeof showToast === "function") showToast("这条书摘正文为空，无法朗读");
      return;
    }

    clearTimeout(_speakTimer);
    try { window.speechSynthesis.cancel(); } catch {}
    _activeNoteId = noteId;
    syncSpeakButtonStates();

    // 稍微错开 cancel 与 speak，避免手机 Safari/安卓 Chrome 偶发吞音
    _speakTimer = setTimeout(() => {
      try {
        const utter = new SpeechSynthesisUtterance(clean);
        const voice = pickBestVoice();
        if (voice) {
          utter.voice = voice;
          utter.lang = voice.lang || "zh-CN";
        } else {
          utter.lang = "zh-CN";
        }
        utter.rate = _prefs.rate || 1.0;
        utter.pitch = 1.0;

        utter.onend = () => {
          if (_activeUtter === utter) {
            _activeNoteId = "";
            _activeUtter = null;
            syncSpeakButtonStates();
          }
        };
        utter.onerror = (ev) => {
          if (_activeUtter === utter) {
            _activeNoteId = "";
            _activeUtter = null;
            syncSpeakButtonStates();
            if (ev && ev.error && ev.error !== "interrupted" && ev.error !== "canceled") {
              if (typeof showToast === "function") showToast(`朗读受限（${ev.error}），请检查系统媒体音量或语音引擎`);
            }
          }
        };

        _activeUtter = utter;
        window.speechSynthesis.speak(utter);
      } catch (err) {
        _activeNoteId = "";
        _activeUtter = null;
        syncSpeakButtonStates();
        if (typeof showToast === "function") showToast("启动本地朗读失败，请检查设备语音设置");
      }
    }, 35);
  }

  function toggleSpeakNote(encodedNoteId, ev) {
    if (ev && typeof ev.stopPropagation === "function") ev.stopPropagation();
    const noteId = decodeURIComponent(encodedNoteId || "");
    if (!noteId) return;
    if (_activeNoteId && _activeNoteId === noteId) {
      stopNoteTts();
      return;
    }
    const n = (typeof notes !== "undefined" && Array.isArray(notes)) ? notes.find((x) => x.id === noteId) : null;
    if (!n) return;
    let text = String(n.quote || "").trim();
    if (_prefs.includeThought && n.thought && n.thought.trim()) {
      text += `。当时想法：${n.thought.trim()}`;
    }
    if (typeof trackFeatureUsage === "function") trackFeatureUsage("review.tts_speak");
    speakRawText(text, noteId);
  }

  function renderNoteTtsButtonHtml(noteId) {
    const enc = typeof escAttr === "function" ? escAttr(noteId) : encodeURIComponent(String(noteId || ""));
    const speaking = Boolean(_activeNoteId && _activeNoteId === noteId);
    return `<button type="button" class="note-tts-btn ${speaking ? "is-speaking" : ""}" data-tts-note-id="${enc}" onclick="toggleSpeakNote('${enc}', event)" title="${speaking ? "点击停止朗读" : "朗读这条书摘"}" aria-label="${speaking ? "停止朗读" : "朗读这条书摘"}" aria-pressed="${speaking ? "true" : "false"}">${speaking ? "⏹" : "🔊"}</button>`;
  }

  // ==================== 设置页控制 ====================
  function refreshTtsSettingsUI() {
    const rateInput = document.getElementById("ttsRateRange");
    const rateVal = document.getElementById("ttsRateValue");
    const voiceSel = document.getElementById("ttsVoiceSelect");
    const thoughtChk = document.getElementById("ttsIncludeThoughtChk");
    const hintEl = document.getElementById("ttsVoiceHint");

    if (rateInput) rateInput.value = String(_prefs.rate);
    if (rateVal) rateVal.textContent = `${Number(_prefs.rate).toFixed(1)}x`;
    if (thoughtChk) thoughtChk.checked = Boolean(_prefs.includeThought);

    if (voiceSel) {
      const zhVoices = getSortedChineseVoices();
      const esc = (s) => (typeof escapeHtml === "function" ? escapeHtml(s) : String(s || ""));
      const best = zhVoices[0];
      const opts = [
        `<option value="">✨ 自动优选最佳中文声音${best ? `（${esc(best.name.slice(0, 26))}）` : ""}</option>`,
        ...zhVoices.map((v) => {
          const tag = /natural|neural|online/i.test(v.name) ? " · 高自然度" : "";
          const label = `${v.name}${tag} (${v.lang || "zh"})`;
          return `<option value="${esc(v.voiceURI)}">${esc(label)}</option>`;
        })
      ];
      voiceSel.innerHTML = opts.join("");
      voiceSel.value = _prefs.voiceURI || "";

      if (hintEl) {
        if (!isTtsSupported()) {
          hintEl.textContent = "当前浏览器不支持系统朗读（Web Speech API）。";
        } else if (zhVoices.length <= 1) {
          hintEl.textContent = "当前设备仅暴露 1 个系统默认中文语音；如需更自然的声线，可在手机「系统设置 → 无障碍 / 文字转语音」切换系统语音包。";
        } else {
          hintEl.textContent = `已检测到 ${zhVoices.length} 个中文语音，已按清晰度自动排序（默认仅读划线原文）。`;
        }
      }
    }
  }

  function setTtsRate(val) {
    _prefs.rate = Math.max(0.6, Math.min(2.0, Math.round((Number(val) || 1.0) * 10) / 10));
    savePrefs();
    refreshTtsSettingsUI();
  }

  function setTtsVoice(uri) {
    _prefs.voiceURI = String(uri || "");
    savePrefs();
    refreshTtsSettingsUI();
  }

  function setTtsIncludeThought(checked) {
    _prefs.includeThought = Boolean(checked);
    savePrefs();
    refreshTtsSettingsUI();
  }

  function previewTtsVoice() {
    speakRawText("读书不是为了记住所有句子，而是让好想法在脑海里长出新的连接。", "__preview__");
  }

  if (isTtsSupported() && typeof window.speechSynthesis.addEventListener === "function") {
    window.speechSynthesis.addEventListener("voiceschanged", () => {
      refreshTtsSettingsUI();
    });
  }
  window.addEventListener("pagehide", stopNoteTts);

  window.toggleSpeakNote = toggleSpeakNote;
  window.stopNoteTts = stopNoteTts;
  window.renderNoteTtsButtonHtml = renderNoteTtsButtonHtml;
  window.refreshTtsSettingsUI = refreshTtsSettingsUI;
  window.setTtsRate = setTtsRate;
  window.setTtsVoice = setTtsVoice;
  window.setTtsIncludeThought = setTtsIncludeThought;
  window.previewTtsVoice = previewTtsVoice;
})();
