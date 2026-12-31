// ==================== 本地中文书摘朗读模块（Web Speech API · 零费用离线可用） ====================
// 同步手势触发（防移动端失活）、正确解码中文 noteId、自动折叠安卓同引擎重复 Locale 伪选项，支持语速/声线/试听停止。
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
  let _watchdogTimer = null;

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

    if (/^zh[-_]cn/.test(lang) || lang === "zh-hans" || lang === "zh__#hans") score += 40;
    else if (lang.startsWith("zh")) score += 24;
    else if (/chinese|中文|普通话|mandarin|xiaoxiao|yunxi|tingting/i.test(name)) score += 20;
    else return -1;

    if (/natural|neural|online/i.test(low)) score += 50;
    if (/xiaoxiao|晓晓/i.test(name)) score += 32;
    else if (/yunxi|云希|xiaoyi|晓伊|yunjian|云健|yunyang|云扬/i.test(name)) score += 28;
    else if (/ting-?ting|婷婷|sinji|meijia|siri|enhanced|premium/i.test(name)) score += 25;
    else if (/google\s*普通话|google\s*中文|google.*chinese/i.test(low)) score += 22;
    else if (/huihui|yaoyao|kangkang/i.test(low)) score += 12;

    if (/cantonese|粤语|hk|yue|taiwan|tw|hant/i.test(low + " " + lang) && !/^zh[-_]cn/.test(lang)) score -= 6;
    if (v.localService) score += 2;
    return score;
  }

  // 判断是否为安卓系统暴露的“通用地区伪语音”（如 中文 (zh) / 中文 (zh__#Hans) / 中文 中国 (zh_CN_#Hans) 底层指向同一音色）
  function isGenericAndroidLocaleVoice(v) {
    const name = String(v.name || "").trim();
    const lang = String(v.lang || "").trim();
    return /^(中文|chinese)(\s*[（(]?(中国|大陆|台湾|香港|简体|繁体|china|taiwan|hong\s*kong)?[）)]?)?$/i.test(name)
      || /#han[st]/i.test(lang);
  }

  function getSortedChineseVoices() {
    if (!isTtsSupported()) return [];
    let all = [];
    try { all = window.speechSynthesis.getVoices() || []; } catch { all = []; }
    return all
      .map((v) => ({ v, score: scoreChineseVoice(v) }))
      .filter((x) => x.score >= 0)
      .sort((a, b) => b.score - a.score)
      .map((x) => x.v);
  }

  // 折叠安卓同引擎不同 Locale 的重复选项，避免摆出 4 个听起来完全一样的声音误导用户
  function getDistinctChineseVoices() {
    const zh = getSortedChineseVoices();
    if (!zh.length) return { voices: [], collapsedGenericCount: 0 };
    const distinct = [];
    let hasGenericCn = false;
    let collapsedGenericCount = 0;
    for (const v of zh) {
      if (isGenericAndroidLocaleVoice(v)) {
        if (hasGenericCn) {
          collapsedGenericCount++;
          continue;
        }
        hasGenericCn = true;
      }
      distinct.push(v);
    }
    return { voices: distinct, collapsedGenericCount };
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

  function decodeBtnNoteId(raw) {
    try { return decodeURIComponent(raw || ""); } catch { return String(raw || ""); }
  }

  function syncSpeakButtonStates() {
    if (typeof document !== "undefined" && typeof document.querySelectorAll === "function") {
      document.querySelectorAll(".note-tts-btn[data-tts-note-id]").forEach((btn) => {
        const btnNoteId = decodeBtnNoteId(btn.dataset.ttsNoteId);
        const speaking = Boolean(_activeNoteId && btnNoteId === _activeNoteId);
        btn.classList.toggle("is-speaking", speaking);
        btn.textContent = speaking ? "⏹" : "🔊";
        btn.title = speaking ? "点击停止朗读" : "朗读这条书摘";
        btn.setAttribute("aria-label", speaking ? "停止朗读" : "朗读这条书摘");
        btn.setAttribute("aria-pressed", speaking ? "true" : "false");
      });
    }
    const prevBtn = typeof document !== "undefined" ? document.getElementById("ttsPreviewBtn") : null;
    if (prevBtn) {
      const previewing = _activeNoteId === "__preview__";
      prevBtn.textContent = previewing ? "⏹ 停止试听" : "▶ 试听一句";
    }
  }

  function stopNoteTts() {
    clearTimeout(_watchdogTimer);
    _watchdogTimer = null;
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

    clearTimeout(_watchdogTimer);
    _watchdogTimer = null;

    // 关键：在用户点击同步调用栈内直接触发 speak（绝不用 setTimeout，否则手机 Chrome/Safari 会丢失 User Activation 静默点不动）
    try {
      const synth = window.speechSynthesis;
      if (synth.speaking || synth.pending) synth.cancel();
      if (synth.paused && typeof synth.resume === "function") synth.resume();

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

      let started = false;
      utter.onstart = () => {
        started = true;
      };
      utter.onend = () => {
        if (_activeUtter === utter) {
          clearTimeout(_watchdogTimer);
          _watchdogTimer = null;
          _activeNoteId = "";
          _activeUtter = null;
          syncSpeakButtonStates();
        }
      };
      utter.onerror = (ev) => {
        if (_activeUtter === utter) {
          clearTimeout(_watchdogTimer);
          _watchdogTimer = null;
          _activeNoteId = "";
          _activeUtter = null;
          syncSpeakButtonStates();
          if (ev && ev.error && ev.error !== "interrupted" && ev.error !== "canceled") {
            if (typeof showToast === "function") showToast(`朗读受限（${ev.error}），请检查系统媒体音量或语音引擎`);
          }
        }
      };

      _activeNoteId = noteId;
      _activeUtter = utter;
      syncSpeakButtonStates();
      synth.speak(utter);

      // 防部分安卓设备无 onend 回调导致按钮永久卡死在 ⏹（按字数估时兜底自动复位）
      const estMs = Math.max(12000, Math.min(90000, Math.round((clean.length / (3.2 * (utter.rate || 1))) * 1000) + 6000));
      _watchdogTimer = setTimeout(() => {
        if (_activeUtter === utter && !synth.speaking && !synth.pending) {
          _activeNoteId = "";
          _activeUtter = null;
          syncSpeakButtonStates();
        }
      }, started ? estMs : Math.min(estMs, 25000));
    } catch (err) {
      _activeNoteId = "";
      _activeUtter = null;
      syncSpeakButtonStates();
      if (typeof showToast === "function") showToast("启动本地朗读失败，请检查设备语音设置");
    }
  }

  function toggleSpeakNote(encodedNoteId, ev) {
    if (ev && typeof ev.stopPropagation === "function") ev.stopPropagation();
    const noteId = decodeBtnNoteId(encodedNoteId);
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
    return `<button type="button" class="note-tts-btn ${speaking ? "is-speaking" : ""}" data-tts-note-id="${enc}" onclick="toggleSpeakNote('${enc}', event)" ondblclick="event.stopPropagation()" ontouchstart="event.stopPropagation()" title="${speaking ? "点击停止朗读" : "朗读这条书摘"}" aria-label="${speaking ? "停止朗读" : "朗读这条书摘"}" aria-pressed="${speaking ? "true" : "false"}">${speaking ? "⏹" : "🔊"}</button>`;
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
      const { voices: distinctVoices, collapsedGenericCount } = getDistinctChineseVoices();
      const esc = (s) => (typeof escapeHtml === "function" ? escapeHtml(s) : String(s || ""));
      const best = distinctVoices[0];
      const opts = [
        `<option value="">✨ 自动优选最佳中文声音${best ? `（${esc(best.name.slice(0, 26))}）` : ""}</option>`,
        ...distinctVoices.map((v) => {
          const tag = /natural|neural|online/i.test(v.name) ? " · 高自然度" : "";
          const label = isGenericAndroidLocaleVoice(v)
            ? `系统默认中文引擎 (${v.lang || "zh-CN"})`
            : `${v.name}${tag} (${v.lang || "zh"})`;
          return `<option value="${esc(v.voiceURI)}">${esc(label)}</option>`;
        })
      ];
      voiceSel.innerHTML = opts.join("");
      const stillValid = distinctVoices.some((v) => v.voiceURI === _prefs.voiceURI);
      voiceSel.value = stillValid ? _prefs.voiceURI : "";

      if (hintEl) {
        if (!isTtsSupported()) {
          hintEl.textContent = "当前浏览器不支持系统朗读（Web Speech API）。";
        } else if (distinctVoices.length <= 1) {
          const extra = collapsedGenericCount > 0 ? `（已自动合并 ${collapsedGenericCount} 个底层同音色的地区变体）` : "";
          hintEl.textContent = `当前安卓/浏览器仅向网页开放 1 个系统默认中文音色${extra}。想换更自然的声音：可在手机「系统设置 → 无障碍 / 文字转语音」切换系统语音包，或用手机 Edge 浏览器打开（自带微软晓晓/云希免费自然声线）。`;
        } else {
          hintEl.textContent = `已检测到 ${distinctVoices.length} 个不同中文声线，已按清晰度自动排序（默认仅读划线原文）。`;
        }
      }
    }
    syncSpeakButtonStates();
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
    if (_activeNoteId === "__preview__") {
      stopNoteTts();
      return;
    }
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
