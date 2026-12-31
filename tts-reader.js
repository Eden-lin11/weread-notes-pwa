// ==================== 全站书摘/卡片/书简介/全书摘要朗读模块（本地离线 + Gemini 3.8 自然声） ====================
// 全部采用行内独立按钮（绝不浮动遮挡文字）；公开访客仅见本地离线朗读，本人解锁口令后可自由切换 Gemini 3.8 六种自然声线。
(function initNoteTtsModule() {
  const PREFS_KEY = "wr_tts_prefs_v1";
  const CLOUD_KEY_STORAGE = "wr_cf_ai_access_key";
  const MAX_AUDIO_CACHE = 25;
  const VALID_GEMINI_VOICES = ["Kore", "Aoede", "Leda", "Puck", "Charon", "Fenrir"];
  const DEFAULT_PREFS = {
    engine: "local", // 'local' | 'gemini_tts'
    rate: 1.0,
    voiceURI: "", // 本地语音 URI（空表示自动优选）
    geminiVoice: "Kore",
    includeThought: false // 默认仅读划线原文
  };

  let _prefs = loadPrefs();
  let _activeKey = "";
  let _loadingKey = "";
  let _activeUtter = null;
  let _watchdogTimer = null;
  let _sharedAudio = null;
  let _activeAbort = null;
  // LRU 音频缓存：cacheKey -> { url, mimeType, model }，避免重复点击消耗云端额度
  const _audioCache = new Map();

  function loadPrefs() {
    try {
      const raw = window.localStorage.getItem(PREFS_KEY);
      if (raw) {
        const p = JSON.parse(raw);
        if (p && typeof p === "object") {
          const eng = (p.engine === "gemini_tts" || p.engine === "cf_melotts") ? "gemini_tts" : "local";
          const gv = VALID_GEMINI_VOICES.includes(p.geminiVoice) ? p.geminiVoice : "Kore";
          return {
            engine: eng,
            rate: Math.max(0.6, Math.min(2.0, Number(p.rate) || 1.0)),
            voiceURI: String(p.voiceURI || ""),
            geminiVoice: gv,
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

  function getCloudKey() {
    try { return (window.localStorage.getItem(CLOUD_KEY_STORAGE) || "").trim(); } catch { return ""; }
  }

  function hasCloudTtsAccess() {
    return Boolean(getCloudKey());
  }

  function getEffectiveEngine() {
    if (_prefs.engine !== "local" && !hasCloudTtsAccess()) return "local";
    return _prefs.engine;
  }

  function isTtsSupported() {
    return typeof window !== "undefined" && "speechSynthesis" in window && typeof SpeechSynthesisUtterance !== "undefined";
  }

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

  function decodeSafe(raw) {
    try { return decodeURIComponent(raw || ""); } catch { return String(raw || ""); }
  }

  function makeTargetKey(kind, id) {
    return `${kind}:${id}`;
  }

  function resolveTargetText(kind, id) {
    if (kind === "note") {
      const n = (typeof notes !== "undefined" && Array.isArray(notes)) ? notes.find((x) => x.id === id) : null;
      if (!n) return "";
      let text = String(n.quote || "").trim();
      if (_prefs.includeThought && n.thought && n.thought.trim()) {
        text += `。当时想法：${n.thought.trim()}`;
      }
      return text;
    }
    if (kind === "zettel") {
      const z = (typeof zettelCards !== "undefined" && Array.isArray(zettelCards)) ? zettelCards.find((x) => x.id === id) : null;
      if (!z) return "";
      const parts = [];
      if (z.title && z.title.trim()) parts.push(z.title.trim());
      if (z.body && z.body.trim()) {
        parts.push(z.body.trim());
      } else if (z.isSeed && Array.isArray(z.sourceNoteIds) && z.sourceNoteIds[0] && typeof notes !== "undefined") {
        const sn = notes.find((x) => x.id === z.sourceNoteIds[0]);
        if (sn && sn.quote) parts.push(sn.quote.trim());
      }
      return parts.join("。");
    }
    if (kind === "moc") {
      const m = (typeof mocCards !== "undefined" && Array.isArray(mocCards)) ? mocCards.find((x) => x.id === id) : null;
      if (!m) return "";
      return [m.title, m.desc].map((s) => String(s || "").trim()).filter(Boolean).join("。");
    }
    if (kind === "book_intro") {
      const b = (typeof books !== "undefined" && Array.isArray(books)) ? books.find((x) => x.title === id) : null;
      return b && b.intro ? String(b.intro).trim() : "";
    }
    if (kind === "book_digest") {
      const b = (typeof books !== "undefined" && Array.isArray(books)) ? books.find((x) => x.title === id) : null;
      if (!b || !b.aiDigest) return "";
      const parts = [];
      if (b.aiDigest.summary) parts.push(String(b.aiDigest.summary).trim());
      if (Array.isArray(b.aiDigest.topics) && b.aiDigest.topics.length) {
        parts.push(`可继续提炼的议题：${b.aiDigest.topics.join("；")}`);
      }
      return parts.join("。");
    }
    return "";
  }

  function syncSpeakButtonStates() {
    if (typeof document !== "undefined" && typeof document.querySelectorAll === "function") {
      document.querySelectorAll(".note-tts-btn[data-tts-key], .note-tts-btn[data-tts-note-id]").forEach((btn) => {
        const key = btn.dataset.ttsKey
          ? decodeSafe(btn.dataset.ttsKey)
          : makeTargetKey("note", decodeSafe(btn.dataset.ttsNoteId));
        const baseLabel = btn.dataset.ttsLabel || "";
        const loading = Boolean(_loadingKey && key === _loadingKey);
        const speaking = Boolean(_activeKey && key === _activeKey);
        btn.classList.toggle("is-loading", loading);
        btn.classList.toggle("is-speaking", !loading && speaking);
        if (baseLabel) {
          btn.textContent = loading ? "⏳ 合成中…" : (speaking ? "⏹ 停止" : `🔊 ${baseLabel}`);
        } else {
          btn.textContent = loading ? "⏳" : (speaking ? "⏹" : "🔊");
        }
        const tip = loading ? "正在合成云端语音，点此取消" : (speaking ? "点击停止朗读" : (baseLabel || "朗读这段内容"));
        btn.title = tip;
        btn.setAttribute("aria-label", tip);
        btn.setAttribute("aria-pressed", (loading || speaking) ? "true" : "false");
      });
    }
    const prevBtn = typeof document !== "undefined" ? document.getElementById("ttsPreviewBtn") : null;
    if (prevBtn) {
      if (_loadingKey === "__preview__") prevBtn.textContent = "⏳ 合成中…";
      else if (_activeKey === "__preview__") prevBtn.textContent = "⏹ 停止试听";
      else prevBtn.textContent = "▶ 试听一句";
    }
  }

  function stopCloudAudioOnly() {
    if (_activeAbort) {
      try { _activeAbort.abort(); } catch {}
      _activeAbort = null;
    }
    if (_sharedAudio) {
      try {
        _sharedAudio.pause();
        _sharedAudio.currentTime = 0;
      } catch {}
    }
  }

  function stopNoteTts() {
    clearTimeout(_watchdogTimer);
    _watchdogTimer = null;
    _activeKey = "";
    _loadingKey = "";
    _activeUtter = null;
    stopCloudAudioOnly();
    if (isTtsSupported()) {
      try { window.speechSynthesis.cancel(); } catch {}
    }
    syncSpeakButtonStates();
  }

  // ==================== 本地 Web Speech API 同步手势播放 ====================
  function speakLocalText(clean, targetKey = "") {
    if (!isTtsSupported()) {
      if (typeof showToast === "function") showToast("当前浏览器不支持本地语音朗读（Web Speech API）");
      return;
    }
    clearTimeout(_watchdogTimer);
    _watchdogTimer = null;
    stopCloudAudioOnly();
    _loadingKey = "";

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

      const estMs = Math.max(12000, Math.min(180000, Math.round((clean.length / (3.0 * (utter.rate || 1))) * 1000) + 8000));
      const armWatchdog = (ms) => {
        clearTimeout(_watchdogTimer);
        _watchdogTimer = setTimeout(() => {
          if (_activeUtter === utter && !synth.speaking && !synth.pending) {
            _activeKey = "";
            _activeUtter = null;
            syncSpeakButtonStates();
          }
        }, ms);
      };
      utter.onstart = () => {
        // 开始发声后再按完整朗读预估时长设置兜底定时器，避免长段朗读 30 秒被提前复位
        armWatchdog(estMs);
      };
      utter.onend = () => {
        if (_activeUtter === utter) {
          clearTimeout(_watchdogTimer);
          _watchdogTimer = null;
          _activeKey = "";
          _activeUtter = null;
          syncSpeakButtonStates();
        }
      };
      utter.onerror = (ev) => {
        if (_activeUtter === utter) {
          clearTimeout(_watchdogTimer);
          _watchdogTimer = null;
          _activeKey = "";
          _activeUtter = null;
          syncSpeakButtonStates();
          if (ev && ev.error && ev.error !== "interrupted" && ev.error !== "canceled") {
            if (typeof showToast === "function") showToast(`朗读受限（${ev.error}），请检查系统媒体音量或语音引擎`);
          }
        }
      };

      _activeKey = targetKey;
      _activeUtter = utter;
      syncSpeakButtonStates();
      synth.speak(utter);
      // 启动前短看门狗：若系统引擎静默拒播且迟迟未触发 onstart，10 秒后复位按钮
      armWatchdog(10000);
    } catch {
      _activeKey = "";
      _activeUtter = null;
      syncSpeakButtonStates();
      if (typeof showToast === "function") showToast("启动本地朗读失败，请检查设备语音设置");
    }
  }

  // ==================== 云端自然语音（Gemini 3.8 TTS） ====================
  function ensureSharedAudio() {
    if (!_sharedAudio && typeof Audio !== "undefined") {
      _sharedAudio = new Audio();
      _sharedAudio.preload = "auto";
    }
    return _sharedAudio;
  }

  function base64ToBlobUrl(base64, mimeType) {
    const bin = atob(base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const blob = new Blob([bytes], { type: mimeType || "audio/wav" });
    return URL.createObjectURL(blob);
  }

  function putAudioCache(key, entry) {
    if (_audioCache.has(key)) _audioCache.delete(key);
    _audioCache.set(key, entry);
    if (_audioCache.size > MAX_AUDIO_CACHE) {
      const oldestKey = _audioCache.keys().next().value;
      const old = _audioCache.get(oldestKey);
      if (old && old.url) {
        try { URL.revokeObjectURL(old.url); } catch {}
      }
      _audioCache.delete(oldestKey);
    }
  }

  async function playBlobUrlWithAudio(url, targetKey) {
    const audio = ensureSharedAudio();
    if (!audio) throw new Error("当前环境不支持 Audio 播放");
    audio.onended = () => {
      if (_activeKey === targetKey) {
        _activeKey = "";
        _loadingKey = "";
        syncSpeakButtonStates();
      }
    };
    audio.onerror = () => {
      if (_activeKey === targetKey || _loadingKey === targetKey) {
        _activeKey = "";
        _loadingKey = "";
        syncSpeakButtonStates();
        if (typeof showToast === "function") showToast("云端音频解码失败，已停止播放");
      }
    };
    audio.src = url;
    audio.playbackRate = _prefs.rate || 1.0;
    _loadingKey = "";
    _activeKey = targetKey;
    syncSpeakButtonStates();
    await audio.play();
  }

  async function speakCloudText(clean, targetKey, engine) {
    const key = getCloudKey();
    if (!key) {
      speakLocalText(clean, targetKey);
      return;
    }
    const voice = _prefs.geminiVoice || "Kore";
    const clipped = clean.slice(0, 480);
    const cacheKey = `${engine}|${voice}|${clipped}`;

    clearTimeout(_watchdogTimer);
    if (isTtsSupported()) {
      try { window.speechSynthesis.cancel(); } catch {}
    }
    stopCloudAudioOnly();
    _activeUtter = null;

    if (_audioCache.has(cacheKey)) {
      const hit = _audioCache.get(cacheKey);
      putAudioCache(cacheKey, hit);
      try {
        await playBlobUrlWithAudio(hit.url, targetKey);
        return;
      } catch {
        _audioCache.delete(cacheKey);
      }
    }

    // 同步手势内先解锁共享 Audio 上下文（先清旧回调防止切源时误报解码失败）
    const audio = ensureSharedAudio();
    if (audio) {
      audio.onended = null;
      audio.onerror = null;
      try {
        audio.src = "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";
        const p = audio.play();
        if (p && typeof p.then === "function") p.then(() => { try { audio.pause(); } catch {} }).catch(() => {});
      } catch {}
    }
    const ctrl = new AbortController();
    _activeAbort = ctrl;
    _loadingKey = targetKey;
    _activeKey = "";
    syncSpeakButtonStates();

    try {
      const res = await fetch("/api/ai", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${key}`
        },
        body: JSON.stringify({
          action: "tts",
          engine,
          voice,
          text: clipped
        }),
        signal: ctrl.signal
      });
      const data = await res.json().catch(() => ({}));
      if (ctrl.signal.aborted) return;
      if (!res.ok || !data || !data.ok || !data.audioBase64) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      const url = base64ToBlobUrl(data.audioBase64, data.mimeType);
      putAudioCache(cacheKey, { url, mimeType: data.mimeType, model: data.model });
      await playBlobUrlWithAudio(url, targetKey);
    } catch (err) {
      if (ctrl.signal.aborted) return;
      _loadingKey = "";
      _activeKey = "";
      syncSpeakButtonStates();
      const msg = err && err.message ? err.message : "网络或接口异常";
      if (typeof showToast === "function") {
        showToast(`⚠️ 云端语音失败（${msg.slice(0, 40)}），已自动切回本地朗读`, 3600);
      }
      speakLocalText(clean, targetKey);
    } finally {
      if (_activeAbort === ctrl) _activeAbort = null;
    }
  }

  function speakRawText(text, targetKey = "") {
    const clean = String(text || "").replace(/\s+/g, " ").trim();
    if (!clean) {
      if (typeof showToast === "function") showToast("这段内容为空，无法朗读");
      return;
    }
    const eng = getEffectiveEngine();
    if (eng === "gemini_tts") {
      speakCloudText(clean, targetKey, eng);
    } else {
      speakLocalText(clean, targetKey);
    }
  }

  function toggleSpeakTarget(kind, encodedId, ev) {
    if (ev && typeof ev.stopPropagation === "function") ev.stopPropagation();
    const id = decodeSafe(encodedId);
    if (!kind || !id) return;
    const key = makeTargetKey(kind, id);
    if ((_activeKey && _activeKey === key) || (_loadingKey && _loadingKey === key)) {
      stopNoteTts();
      return;
    }
    const text = resolveTargetText(kind, id);
    if (!text) {
      if (typeof showToast === "function") showToast("这段内容为空，无法朗读");
      return;
    }
    if (typeof trackFeatureUsage === "function") trackFeatureUsage("review.tts_speak");
    speakRawText(text, key);
  }

  function toggleSpeakNote(encodedNoteId, ev) {
    toggleSpeakTarget("note", encodedNoteId, ev);
  }

  // 通用行内朗读按钮（默认紧凑圆钮；传 label 时为带文案胶囊如「🔊 朗读简介」）
  function renderTtsTargetButtonHtml(kind, id, label = "", extraClass = "") {
    const key = makeTargetKey(kind, id);
    const encId = typeof escAttr === "function" ? escAttr(id) : encodeURIComponent(String(id || ""));
    const encKey = typeof escAttr === "function" ? escAttr(key) : encodeURIComponent(key);
    const esc = (s) => (typeof escapeHtml === "function" ? escapeHtml(s) : String(s || ""));
    const loading = Boolean(_loadingKey && _loadingKey === key);
    const speaking = Boolean(_activeKey && _activeKey === key);
    const stateCls = loading ? "is-loading" : (speaking ? "is-speaking" : "");
    const labelCls = label ? "with-label" : "";
    const content = label
      ? (loading ? "⏳ 合成中…" : (speaking ? "⏹ 停止" : `🔊 ${esc(label)}`))
      : (loading ? "⏳" : (speaking ? "⏹" : "🔊"));
    const tip = loading ? "正在合成云端语音，点此取消" : (speaking ? "点击停止朗读" : (label || "朗读这段内容"));
    return `<button type="button" class="note-tts-btn ${labelCls} ${stateCls} ${extraClass}" data-tts-key="${encKey}" ${kind === "note" ? `data-tts-note-id="${encId}"` : ""} ${label ? `data-tts-label="${esc(label)}"` : ""} onclick="toggleSpeakTarget('${kind}', '${encId}', event)" ondblclick="event.stopPropagation()" ontouchstart="event.stopPropagation()" title="${esc(tip)}" aria-label="${esc(tip)}" aria-pressed="${(loading || speaking) ? "true" : "false"}">${content}</button>`;
  }

  function renderNoteTtsButtonHtml(noteId, extraClass = "") {
    return renderTtsTargetButtonHtml("note", noteId, "", extraClass);
  }

  // ==================== 设置页控制 ====================
  function refreshTtsSettingsUI() {
    const engRow = document.getElementById("ttsEngineRow");
    const engSel = document.getElementById("ttsEngineSelect");
    const localVoiceWrap = document.getElementById("ttsLocalVoiceWrap");
    const geminiVoiceWrap = document.getElementById("ttsGeminiVoiceWrap");
    const geminiVoiceSel = document.getElementById("ttsGeminiVoiceSelect");
    const rateInput = document.getElementById("ttsRateRange");
    const rateVal = document.getElementById("ttsRateValue");
    const voiceSel = document.getElementById("ttsVoiceSelect");
    const thoughtChk = document.getElementById("ttsIncludeThoughtChk");
    const hintEl = document.getElementById("ttsVoiceHint");

    const unlocked = hasCloudTtsAccess();
    const effEngine = getEffectiveEngine();

    if (engRow) engRow.classList.toggle("hidden", !unlocked);
    if (engSel) engSel.value = effEngine;
    if (localVoiceWrap) localVoiceWrap.classList.toggle("hidden", effEngine !== "local");
    if (geminiVoiceWrap) geminiVoiceWrap.classList.toggle("hidden", !unlocked || effEngine !== "gemini_tts");
    if (geminiVoiceSel) geminiVoiceSel.value = _prefs.geminiVoice || "Kore";

    if (rateInput) rateInput.value = String(_prefs.rate);
    if (rateVal) rateVal.textContent = `${Number(_prefs.rate).toFixed(1)}x`;
    if (thoughtChk) thoughtChk.checked = Boolean(_prefs.includeThought);

    if (voiceSel && effEngine === "local") {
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
          hintEl.textContent = "当前浏览器不支持本地系统朗读（Web Speech API）。";
        } else if (distinctVoices.length <= 1) {
          const extra = collapsedGenericCount > 0 ? `（已自动合并 ${collapsedGenericCount} 个底层同音色地区变体）` : "";
          hintEl.textContent = `当前浏览器仅开放 1 个本地默认中文音色${extra}。${unlocked ? "可在上方切换为「✨ Gemini 3.8 自然人声」（6 种男女声线，免费额度）试听对比。" : "想换更自然的声音，可在手机系统「文字转语音」切换语音包，或用 Edge 浏览器打开。"}`;
        } else {
          hintEl.textContent = `已检测到 ${distinctVoices.length} 个本地中文声线，已按清晰度自动排序（默认仅读划线原文）。`;
        }
      }
    } else if (hintEl) {
      hintEl.textContent = "✨ Gemini 3.8 自然人声：走你的免费 GEMINI_API_KEY，中文自然度高且支持 6 种男女声线切换；本机自动缓存最近 25 条，重复播 0 消耗，断网或限流自动回退本地朗读。";
    }
    syncSpeakButtonStates();
  }

  function setTtsEngine(eng) {
    _prefs.engine = eng === "gemini_tts" ? "gemini_tts" : "local";
    savePrefs();
    stopNoteTts();
    refreshTtsSettingsUI();
  }

  function setTtsGeminiVoice(voice) {
    _prefs.geminiVoice = VALID_GEMINI_VOICES.includes(voice) ? voice : "Kore";
    savePrefs();
    refreshTtsSettingsUI();
  }

  function setTtsRate(val) {
    _prefs.rate = Math.max(0.6, Math.min(2.0, Math.round((Number(val) || 1.0) * 10) / 10));
    savePrefs();
    if (_sharedAudio && !_sharedAudio.paused) {
      try { _sharedAudio.playbackRate = _prefs.rate; } catch {}
    }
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
    if (_activeKey === "__preview__" || _loadingKey === "__preview__") {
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

  window.toggleSpeakTarget = toggleSpeakTarget;
  window.toggleSpeakNote = toggleSpeakNote;
  window.stopNoteTts = stopNoteTts;
  window.renderTtsTargetButtonHtml = renderTtsTargetButtonHtml;
  window.renderNoteTtsButtonHtml = renderNoteTtsButtonHtml;
  window.refreshTtsSettingsUI = refreshTtsSettingsUI;
  window.setTtsEngine = setTtsEngine;
  window.setTtsGeminiVoice = setTtsGeminiVoice;
  window.setTtsRate = setTtsRate;
  window.setTtsVoice = setTtsVoice;
  window.setTtsIncludeThought = setTtsIncludeThought;
  window.previewTtsVoice = previewTtsVoice;
})();
