// ==================== 书摘朗读模块（本地离线 + Cloudflare MeloTTS + Gemini 3.8 自然声） ====================
// 公开访客仅见本地离线朗读；已解锁私人云端 AI 口令的本人可自由切换 3 种引擎，支持倍速联动、LRU 内存缓存与失败自动降级本地。
(function initNoteTtsModule() {
  const PREFS_KEY = "wr_tts_prefs_v1";
  const CLOUD_KEY_STORAGE = "wr_cf_ai_access_key";
  const MAX_AUDIO_CACHE = 25;
  const DEFAULT_PREFS = {
    engine: "local", // 'local' | 'cf_melotts' | 'gemini_tts'
    rate: 1.0,
    voiceURI: "", // 本地语音 URI（空表示自动优选）
    geminiVoice: "Kore", // 'Kore' | 'Puck' | 'Aoede' | 'Charon'
    includeThought: false // 默认仅读划线原文
  };

  let _prefs = loadPrefs();
  let _activeNoteId = "";
  let _loadingNoteId = "";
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
          const eng = ["local", "cf_melotts", "gemini_tts"].includes(p.engine) ? p.engine : "local";
          const gv = ["Kore", "Puck", "Aoede", "Charon"].includes(p.geminiVoice) ? p.geminiVoice : "Kore";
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

  // 识别安卓系统暴露的“通用地区伪语音”（如 中文 (zh) / zh__#Hans / zh_CN_#Hans 底层同音色）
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

  function decodeBtnNoteId(raw) {
    try { return decodeURIComponent(raw || ""); } catch { return String(raw || ""); }
  }

  function syncSpeakButtonStates() {
    if (typeof document !== "undefined" && typeof document.querySelectorAll === "function") {
      document.querySelectorAll(".note-tts-btn[data-tts-note-id]").forEach((btn) => {
        const btnNoteId = decodeBtnNoteId(btn.dataset.ttsNoteId);
        const loading = Boolean(_loadingNoteId && btnNoteId === _loadingNoteId);
        const speaking = Boolean(_activeNoteId && btnNoteId === _activeNoteId);
        btn.classList.toggle("is-loading", loading);
        btn.classList.toggle("is-speaking", !loading && speaking);
        btn.textContent = loading ? "⏳" : (speaking ? "⏹" : "🔊");
        btn.title = loading ? "正在合成云端语音，点此取消" : (speaking ? "点击停止朗读" : "朗读这条书摘");
        btn.setAttribute("aria-label", btn.title);
        btn.setAttribute("aria-pressed", (loading || speaking) ? "true" : "false");
      });
    }
    const prevBtn = typeof document !== "undefined" ? document.getElementById("ttsPreviewBtn") : null;
    if (prevBtn) {
      if (_loadingNoteId === "__preview__") prevBtn.textContent = "⏳ 合成中…";
      else if (_activeNoteId === "__preview__") prevBtn.textContent = "⏹ 停止试听";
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
    _activeNoteId = "";
    _loadingNoteId = "";
    _activeUtter = null;
    stopCloudAudioOnly();
    if (isTtsSupported()) {
      try { window.speechSynthesis.cancel(); } catch {}
    }
    syncSpeakButtonStates();
  }

  // ==================== 本地 Web Speech API 同步手势播放 ====================
  function speakLocalText(clean, noteId = "") {
    if (!isTtsSupported()) {
      if (typeof showToast === "function") showToast("当前浏览器不支持本地语音朗读（Web Speech API）");
      return;
    }
    clearTimeout(_watchdogTimer);
    _watchdogTimer = null;
    stopCloudAudioOnly();
    _loadingNoteId = "";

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
      utter.onstart = () => { started = true; };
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

      const estMs = Math.max(12000, Math.min(90000, Math.round((clean.length / (3.2 * (utter.rate || 1))) * 1000) + 6000));
      _watchdogTimer = setTimeout(() => {
        if (_activeUtter === utter && !synth.speaking && !synth.pending) {
          _activeNoteId = "";
          _activeUtter = null;
          syncSpeakButtonStates();
        }
      }, started ? estMs : Math.min(estMs, 25000));
    } catch {
      _activeNoteId = "";
      _activeUtter = null;
      syncSpeakButtonStates();
      if (typeof showToast === "function") showToast("启动本地朗读失败，请检查设备语音设置");
    }
  }

  // ==================== 云端自然语音（Cloudflare MeloTTS / Gemini 3.8 TTS） ====================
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
    const blob = new Blob([bytes], { type: mimeType || "audio/mpeg" });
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

  async function playBlobUrlWithAudio(url, noteId) {
    const audio = ensureSharedAudio();
    if (!audio) throw new Error("当前环境不支持 Audio 播放");
    audio.onended = () => {
      if (_activeNoteId === noteId) {
        _activeNoteId = "";
        _loadingNoteId = "";
        syncSpeakButtonStates();
      }
    };
    audio.onerror = () => {
      if (_activeNoteId === noteId || _loadingNoteId === noteId) {
        _activeNoteId = "";
        _loadingNoteId = "";
        syncSpeakButtonStates();
        if (typeof showToast === "function") showToast("云端音频解码失败，已停止播放");
      }
    };
    audio.src = url;
    audio.playbackRate = _prefs.rate || 1.0;
    _loadingNoteId = "";
    _activeNoteId = noteId;
    syncSpeakButtonStates();
    await audio.play();
  }

  async function speakCloudText(clean, noteId, engine) {
    const key = getCloudKey();
    if (!key) {
      speakLocalText(clean, noteId);
      return;
    }
    const voice = engine === "gemini_tts" ? (_prefs.geminiVoice || "Kore") : "zh";
    const cacheKey = `${engine}|${voice}|${clean.slice(0, 480)}`;

    // 先清旧状态（不销毁共享 Audio，保持移动端手势解锁）
    clearTimeout(_watchdogTimer);
    if (isTtsSupported()) {
      try { window.speechSynthesis.cancel(); } catch {}
    }
    stopCloudAudioOnly();
    _activeUtter = null;

    // 命中本机内存 LRU 缓存：0ms 零额度秒播
    if (_audioCache.has(cacheKey)) {
      const hit = _audioCache.get(cacheKey);
      putAudioCache(cacheKey, hit); // 刷新 LRU
      try {
        await playBlobUrlWithAudio(hit.url, noteId);
        return;
      } catch {
        // 缓存 URL 失效则重新合成
        _audioCache.delete(cacheKey);
      }
    }

    // 同步手势内先解锁共享 Audio 上下文（防止 await fetch 返回后 iOS Safari/安卓 Chrome 报 NotAllowedError）
    const audio = ensureSharedAudio();
    if (audio) {
      try {
        audio.src = "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";
        const p = audio.play();
        if (p && typeof p.then === "function") p.then(() => { try { audio.pause(); } catch {} }).catch(() => {});
      } catch {}
    }
    const ctrl = new AbortController();
    _activeAbort = ctrl;
    _loadingNoteId = noteId;
    _activeNoteId = "";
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
          text: clean.slice(0, 480)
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
      await playBlobUrlWithAudio(url, noteId);
    } catch (err) {
      if (ctrl.signal.aborted) return;
      _loadingNoteId = "";
      _activeNoteId = "";
      syncSpeakButtonStates();
      const msg = err && err.message ? err.message : "网络或接口异常";
      if (typeof showToast === "function") {
        showToast(`⚠️ 云端语音失败（${msg.slice(0, 40)}），已自动切回本地朗读`, 3600);
      }
      speakLocalText(clean, noteId);
    } finally {
      if (_activeAbort === ctrl) _activeAbort = null;
    }
  }

  function speakRawText(text, noteId = "") {
    const clean = String(text || "").replace(/\s+/g, " ").trim();
    if (!clean) {
      if (typeof showToast === "function") showToast("这条书摘正文为空，无法朗读");
      return;
    }
    const eng = getEffectiveEngine();
    if (eng === "cf_melotts" || eng === "gemini_tts") {
      speakCloudText(clean, noteId, eng);
    } else {
      speakLocalText(clean, noteId);
    }
  }

  function toggleSpeakNote(encodedNoteId, ev) {
    if (ev && typeof ev.stopPropagation === "function") ev.stopPropagation();
    const noteId = decodeBtnNoteId(encodedNoteId);
    if (!noteId) return;
    if ((_activeNoteId && _activeNoteId === noteId) || (_loadingNoteId && _loadingNoteId === noteId)) {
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
    const loading = Boolean(_loadingNoteId && _loadingNoteId === noteId);
    const speaking = Boolean(_activeNoteId && _activeNoteId === noteId);
    const cls = loading ? "is-loading" : (speaking ? "is-speaking" : "");
    const ico = loading ? "⏳" : (speaking ? "⏹" : "🔊");
    const tip = loading ? "正在合成云端语音，点此取消" : (speaking ? "点击停止朗读" : "朗读这条书摘");
    return `<button type="button" class="note-tts-btn ${cls}" data-tts-note-id="${enc}" onclick="toggleSpeakNote('${enc}', event)" ondblclick="event.stopPropagation()" ontouchstart="event.stopPropagation()" title="${tip}" aria-label="${tip}" aria-pressed="${(loading || speaking) ? "true" : "false"}">${ico}</button>`;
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
          hintEl.textContent = `当前浏览器仅开放 1 个本地默认中文音色${extra}。${unlocked ? "可在上方切换为 Cloudflare MeloTTS 或 Gemini 3.8 云端自然声试听对比。" : "想换更自然的声音，可在手机系统「文字转语音」切换语音包，或用 Edge 浏览器打开。"}`;
        } else {
          hintEl.textContent = `已检测到 ${distinctVoices.length} 个本地中文声线，已按清晰度自动排序（默认仅读划线原文）。`;
        }
      }
    } else if (hintEl) {
      if (effEngine === "cf_melotts") {
        hintEl.textContent = "☁️ Cloudflare MeloTTS：18.63 Neurons/分钟（免费池约 9 小时/天），本机自动缓存最近 25 条音频，重复播 0 消耗；断网或失败自动回退本地朗读。";
      } else if (effEngine === "gemini_tts") {
        hintEl.textContent = "✨ Gemini 3.8 自然人声：走你的免费 GEMINI_API_KEY，中文自然度高且支持 4 种人声切换，本机缓存最近 25 条；遇限流自动回退本地朗读。";
      }
    }
    syncSpeakButtonStates();
  }

  function setTtsEngine(eng) {
    _prefs.engine = ["local", "cf_melotts", "gemini_tts"].includes(eng) ? eng : "local";
    savePrefs();
    stopNoteTts();
    refreshTtsSettingsUI();
  }

  function setTtsGeminiVoice(voice) {
    _prefs.geminiVoice = ["Kore", "Puck", "Aoede", "Charon"].includes(voice) ? voice : "Kore";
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
    if (_activeNoteId === "__preview__" || _loadingNoteId === "__preview__") {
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
  window.setTtsEngine = setTtsEngine;
  window.setTtsGeminiVoice = setTtsGeminiVoice;
  window.setTtsRate = setTtsRate;
  window.setTtsVoice = setTtsVoice;
  window.setTtsIncludeThought = setTtsIncludeThought;
  window.previewTtsVoice = previewTtsVoice;
})();
