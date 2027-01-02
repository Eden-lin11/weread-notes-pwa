// ==================== 阅读轨迹风 · 全屏互动翻页年度阅读报告 + 高清书签/封面墙导出 + AI 深度润色 ====================
(function () {
  const AR_AI_STORAGE_KEY = "wr_annual_report_ai_v1";
  const AR_CUSTOM_BM_KEY = "wr_annual_report_bm_v1";

  let arState = {
    year: "ALL",
    pageIndex: 0,
    pages: [],
    data: null,
    wheelLockUntil: 0,
    eventsBound: false
  };

  function _esc(s) {
    return typeof escapeHtml === "function"
      ? escapeHtml(s)
      : String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function _loadJsonStore(key) {
    try {
      const raw = typeof safeStorage !== "undefined" ? safeStorage.getItem(key) : localStorage.getItem(key);
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  }

  function _saveJsonStore(key, obj) {
    try {
      const str = JSON.stringify(obj || {});
      if (typeof safeStorage !== "undefined") safeStorage.setItem(key, str);
      else localStorage.setItem(key, str);
    } catch {}
  }

  function _formatHoursMins(totalMins) {
    const mins = Math.max(0, Math.round(Number(totalMins || 0)));
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    if (h > 0 && m > 0) return `${h} 小时 ${m} 分`;
    if (h > 0) return `${h} 小时`;
    return `${m} 分钟`;
  }

  function _getAvailableReportYears() {
    const set = new Set();
    (books || []).forEach((b) => {
      if (typeof isDropped === "function" && isDropped(b)) return;
      const d = typeof getBookDate === "function" ? getBookDate(b) : (b.finishDate || b.startDate || "");
      const m = String(d || "").match(/^(\d{4})/);
      if (m) set.add(m[1]);
    });
    const official = typeof getWeReadReadingStats === "function" ? getWeReadReadingStats() : null;
    if (official && official.years) {
      Object.keys(official.years).forEach((y) => {
        if (/^\d{4}$/.test(y)) set.add(y);
      });
    }
    return Array.from(set).sort((a, b) => b.localeCompare(a));
  }

  function _openBookSvg(sizeClass = "large") {
    const w = sizeClass === "small" ? 136 : 230;
    const h = sizeClass === "small" ? 96 : 162;
    return `
      <svg class="ar-book-svg ${sizeClass}" width="${w}" height="${h}" viewBox="0 0 240 168" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="arGradOrange" x1="26" y1="138" x2="112" y2="34" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stop-color="#f97316" stop-opacity="0.92"/>
            <stop offset="100%" stop-color="#fdba74" stop-opacity="0.45"/>
          </linearGradient>
          <linearGradient id="arGradBlue" x1="126" y1="138" x2="216" y2="36" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stop-color="#4338ca" stop-opacity="0.92"/>
            <stop offset="100%" stop-color="#93c5fd" stop-opacity="0.48"/>
          </linearGradient>
          <linearGradient id="arGradMid" x1="120" y1="142" x2="94" y2="18" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stop-color="#fff7ed" stop-opacity="0.96"/>
            <stop offset="100%" stop-color="#ffedd5" stop-opacity="0.58"/>
          </linearGradient>
        </defs>
        <path class="ar-page-left-back" d="M120 142 C88 122 52 118 22 124 L14 68 C48 60 88 74 120 142 Z" fill="url(#arGradOrange)" opacity="0.62"/>
        <path class="ar-page-left-front" d="M120 142 C96 112 68 96 36 92 L46 38 C80 48 106 84 120 142 Z" fill="url(#arGradOrange)"/>
        <path class="ar-page-turning" d="M120 142 C112 96 102 58 84 22 C112 44 124 88 120 142 Z" fill="url(#arGradMid)"/>
        <path class="ar-page-right-back" d="M120 142 C152 122 188 118 218 124 L226 68 C192 60 152 74 120 142 Z" fill="url(#arGradBlue)" opacity="0.62"/>
        <path class="ar-page-right-front" d="M120 142 C144 112 172 96 204 92 L194 38 C160 48 134 84 120 142 Z" fill="url(#arGradBlue)"/>
        <path d="M14 134 Q68 118 120 144 Q172 118 226 134" stroke="#1c1917" stroke-width="1.6" stroke-linecap="round" fill="none"/>
      </svg>
    `;
  }

  function collectAnnualReportData(targetYear) {
    const isSpecificYear = /^\d{4}$/.test(targetYear);
    const allPeriodBooks = (books || []).filter((b) => {
      if (!isSpecificYear) return true;
      const d = typeof getBookDate === "function" ? getBookDate(b) : (b.finishDate || b.startDate || "");
      return String(d || "").startsWith(targetYear);
    });
    const activeBooks = allPeriodBooks.filter((b) => !(typeof isDropped === "function" && isDropped(b)));
    const finishedBooks = activeBooks.filter((b) => b.status === "读完");

    let totalReadWordsWan = 0;
    let totalBookMins = 0;
    let scoreSum = 0;
    let scoreCount = 0;

    activeBooks.forEach((b) => {
      const prog = typeof calcBookProgress === "function" ? calcBookProgress(b) : { readWordsWan: 0 };
      totalReadWordsWan += Number(prog.readWordsWan || 0);
      totalBookMins += Number(b.durationMins ?? (typeof parseDurationMins === "function" ? parseDurationMins(b.duration) : 0));
    });
    allPeriodBooks.forEach((b) => {
      const edit = (bookEdits && bookEdits[b.title]) || {};
      if (typeof canRateMyScore === "function" && canRateMyScore(b) && edit.myScore !== "" && edit.myScore !== undefined) {
        scoreSum += Number(edit.myScore);
        scoreCount++;
      }
    });

    let totalHours = totalBookMins / 60;
    let readDays = typeof calcPeriodDays === "function" ? calcPeriodDays(activeBooks) : Math.max(1, finishedBooks.length * 6);
    let dailyMins = readDays > 0 ? totalBookMins / readDays : 0;
    let hasOfficialDays = false;

    const monthlyData = Array.from({ length: 12 }, (_, idx) => ({
      month: idx + 1,
      hours: 0,
      booksCount: 0
    }));

    finishedBooks.forEach((b) => {
      const d = b.finishDate || b.startDate || "";
      const m = String(d).match(/^\d{4}-(\d{2})/);
      if (m) {
        const mi = Number(m[1]) - 1;
        if (mi >= 0 && mi < 12) monthlyData[mi].booksCount++;
      }
    });

    const official = typeof getWeReadReadingStats === "function" ? getWeReadReadingStats() : null;
    let monthlyMode = "books";
    if (official) {
      if (isSpecificYear && official.years && official.years[targetYear]) {
        const ys = official.years[targetYear];
        if (Number(ys.totalReadTime || 0) > 0) {
          totalHours = Number(ys.totalReadTime) / 3600;
          if (Number(ys.readDays || 0) > 0) {
            readDays = Number(ys.readDays);
            hasOfficialDays = true;
          }
          dailyMins = Number(ys.dayAverageReadTime || 0) > 0
            ? Number(ys.dayAverageReadTime) / 60
            : (Number(ys.totalReadTime) / 60) / Math.max(1, readDays);
        }
        if (ys.monthly) {
          let anyMonthSec = false;
          for (let i = 1; i <= 12; i++) {
            const key = `${targetYear}-${String(i).padStart(2, "0")}`;
            const sec = Number(ys.monthly[key] || 0);
            if (sec > 0) {
              monthlyData[i - 1].hours = sec / 3600;
              anyMonthSec = true;
            }
          }
          if (anyMonthSec) monthlyMode = "hours";
        }
      } else if (!isSpecificYear && official.overall && Number(official.overall.totalReadTime || 0) > 0) {
        totalHours = Number(official.overall.totalReadTime) / 3600;
        if (Number(official.overall.readDays || 0) > 0) {
          readDays = Number(official.overall.readDays);
          hasOfficialDays = true;
        }
        dailyMins = Number(official.overall.dayAverageReadTime || 0) > 0
          ? Number(official.overall.dayAverageReadTime) / 60
          : (Number(official.overall.totalReadTime) / 60) / Math.max(1, readDays);
      }
    }

    const topDurationBooks = [...activeBooks]
      .map((b) => ({
        book: b,
        mins: Number(b.durationMins ?? (typeof parseDurationMins === "function" ? parseDurationMins(b.duration) : 0))
      }))
      .filter((x) => x.mins > 0)
      .sort((a, b) => b.mins - a.mins)
      .slice(0, 10);

    const topRatedBooks = [...allPeriodBooks]
      .map((b) => {
        const edit = (bookEdits && bookEdits[b.title]) || {};
        const my = (typeof canRateMyScore === "function" && canRateMyScore(b) && edit.myScore !== "" && edit.myScore !== undefined)
          ? Number(edit.myScore)
          : -1;
        const db = (typeof hasValidDoubanScore === "function" && hasValidDoubanScore(edit.douban)) ? Number(edit.douban) : -1;
        return { book: b, myScore: my, douban: db };
      })
      .filter((x) => x.myScore > 0)
      .sort((a, b) => b.myScore - a.myScore || b.douban - a.douban)
      .slice(0, 3);

    const wallBooks = [...(finishedBooks.length ? finishedBooks : activeBooks)]
      .sort((a, b) => {
        const ea = (bookEdits && bookEdits[a.title]?.myScore) ? Number(bookEdits[a.title].myScore) : 0;
        const eb = (bookEdits && bookEdits[b.title]?.myScore) ? Number(bookEdits[b.title].myScore) : 0;
        if (eb !== ea) return eb - ea;
        return (b.durationMins || 0) - (a.durationMins || 0);
      });

    // 当年划线与永久卡
    const periodBookSet = new Set(allPeriodBooks.map((b) => b.title));
    const periodNotes = (notes || []).filter((n) => {
      if (!isSpecificYear) return true;
      const d = n.createdAt || n.thoughtCreatedAt || "";
      if (String(d).startsWith(targetYear)) return true;
      return !d && periodBookSet.has(n.book);
    });
    const thoughtNotes = periodNotes.filter((n) => (n.thought || "").trim().length > 0);

    const periodZettels = (zettelCards || []).filter((z) => {
      if (!isSpecificYear) return true;
      const d = z.updatedAt || z.createdAt || "";
      return String(d).startsWith(targetYear) || !d;
    });
    const usedZettels = periodZettels.length >= 2 ? periodZettels : (zettelCards || []);

    // 本地自动提炼思考主线（优先主题索引 MOC，其次高频永久卡主题标签）
    const localThreads = [];
    const activeMocs = (mocCards || [])
      .map((m) => ({
        moc: m,
        cards: (m.cardIds || []).map((id) => (zettelCards || []).find((z) => z.id === id)).filter(Boolean)
      }))
      .filter((x) => x.cards.length >= 2)
      .sort((a, b) => b.cards.length - a.cards.length)
      .slice(0, 3);

    activeMocs.forEach(({ moc, cards }) => {
      const booksSet = new Set(cards.map((c) => c.sourceBook).filter(Boolean));
      localThreads.push({
        label: `关于${moc.title}`,
        question: moc.desc ? moc.desc.slice(0, 42) : `围绕「${moc.title}」沉淀了 ${cards.length} 张思考卡片`,
        books: Array.from(booksSet).slice(0, 4),
        steps: cards.slice(0, 4).map((c) => ({
          title: c.title || c.code,
          summary: (c.body || "").replace(/\s+/g, " ").slice(0, 56) || `编号 ${c.code}`
        }))
      });
    });

    if (!localThreads.length && usedZettels.length) {
      const tagMap = new Map();
      usedZettels.forEach((z) => {
        (z.tags || []).forEach((t) => {
          if (!tagMap.has(t)) tagMap.set(t, []);
          tagMap.get(t).push(z);
        });
      });
      Array.from(tagMap.entries())
        .sort((a, b) => b[1].length - a[1].length)
        .slice(0, 3)
        .forEach(([tag, list]) => {
          localThreads.push({
            label: `关于${tag}`,
            question: `你在「#${tag}」方向留下了 ${list.length} 张永久卡`,
            books: Array.from(new Set(list.map((c) => c.sourceBook).filter(Boolean))).slice(0, 4),
            steps: list.slice(0, 4).map((c) => ({
              title: c.title || c.code,
              summary: (c.body || "").replace(/\s+/g, " ").slice(0, 56)
            }))
          });
        });
    }

    // 本地自动发现最具代表性的「跨书隐藏联系」
    let localConnection = null;
    for (const z of usedZettels) {
      const linkedZ = (z.links || []).map((id) => (zettelCards || []).find((x) => x.id === id)).filter(Boolean);
      const cross = linkedZ.find((tz) => z.sourceBook && tz.sourceBook && z.sourceBook !== tz.sourceBook);
      if (cross) {
        const reason = (z.linkReasons && z.linkReasons[cross.id]) || "";
        localConnection = {
          title: `从《${z.sourceBook}》到《${cross.sourceBook}》的思想呼应`,
          books: [z.sourceBook, cross.sourceBook],
          body: [
            `你在《${z.sourceBook}》沉淀了观点「${z.title || z.code}」：${(z.body || "").replace(/\s+/g, " ").slice(0, 72)}`,
            `又把它连向了《${cross.sourceBook}》的「${cross.title || cross.code}」${reason ? `（关联理由：${reason}）` : ""}。`,
            `不同时期读过的两本书，在你的卡片盒里彼此照亮。`
          ]
        };
        break;
      }
    }

    // 最佳书摘金句
    const bestQuoteNote = [...thoughtNotes, ...periodNotes].find((n) => (n.quote || "").length >= 16 && (n.quote || "").length <= 90)
      || periodNotes[0]
      || null;

    // 关键词与收尾语默认值
    let defaultKeyword = "沉淀";
    if (localThreads.length) {
      defaultKeyword = localThreads[0].label.replace(/^关于/, "").slice(0, 4) || "思考";
    } else if (finishedBooks.length >= 20) {
      defaultKeyword = "远行";
    } else if (thoughtNotes.length >= 15) {
      defaultKeyword = "追问";
    }

    const avgStr = scoreCount > 0 ? (scoreSum / scoreCount).toFixed(1) : "-";
    const yearDisplay = isSpecificYear ? targetYear : "ALL";
    const yearLabel = isSpecificYear ? `${targetYear}` : "全部年份";
    const periodSpan = isSpecificYear ? `${targetYear}.01.01 — ${targetYear}.12.31` : "完整阅读档案";

    const defaultClosingLines = [
      `这一年翻过 ${activeBooks.length} 本书，读完 ${finishedBooks.length} 本。`,
      usedZettels.length
        ? `留下 ${periodNotes.length} 条书摘，织出 ${usedZettels.length} 张卢曼永久卡。`
        : `在书页间留下 ${periodNotes.length} 条划线与思考。`,
      bestQuoteNote
        ? `“${(bestQuoteNote.quote || "").slice(0, 46)}${(bestQuoteNote.quote || "").length > 46 ? "…" : ""}”`
        : "从零散的阅读记忆，走向彼此相连的认知版图。"
    ];

    // 合并用户自定义书签文案 & AI 润色覆盖
    const aiStore = _loadJsonStore(AR_AI_STORAGE_KEY);
    const aiData = aiStore[yearDisplay] || null;
    const bmStore = _loadJsonStore(AR_CUSTOM_BM_KEY);
    const customBm = bmStore[yearDisplay] || null;

    const finalKeyword = (customBm && customBm.keyword)
      || (aiData && aiData.keyword)
      || defaultKeyword;
    const finalClosingBody = (customBm && customBm.body)
      || (aiData && aiData.closingBody)
      || defaultClosingLines.join("\n");
    const finalThreads = (aiData && Array.isArray(aiData.threads) && aiData.threads.length)
      ? aiData.threads.slice(0, 3)
      : localThreads;
    const finalConnection = (aiData && aiData.connection && aiData.connection.title)
      ? aiData.connection
      : localConnection;

    return {
      yearKey: yearDisplay,
      yearLabel,
      isSpecificYear,
      periodSpan,
      activeBooks,
      finishedBooks,
      totalReadWordsWan,
      totalHours,
      readDays,
      hasOfficialDays,
      dailyMins,
      avgStr,
      scoreCount,
      monthlyData,
      monthlyMode,
      topDurationBooks,
      topRatedBooks,
      wallBooks,
      periodNotes,
      thoughtNotes,
      usedZettels,
      threads: finalThreads,
      connection: finalConnection,
      bestQuoteNote,
      keyword: finalKeyword,
      closingBody: finalClosingBody,
      hasAiOverride: !!aiData
    };
  }

  function _renderMiniCoverHtml(b, cls = "ar-mini-cover") {
    const src = typeof getBookCoverUrl === "function" ? getBookCoverUrl(b) : (b.coverUrl || "");
    const [c1, c2] = typeof getBookFallbackPalette === "function" ? getBookFallbackPalette(b.title) : ["#312e81", "#6366f1"];
    if (src) {
      return `
        <div class="${cls}">
          <img src="${_esc(src)}" alt="${_esc(b.title)}" referrerpolicy="no-referrer" loading="lazy" onerror="this.style.display='none'; if(this.nextElementSibling) this.nextElementSibling.classList.remove('hidden');" />
          <div class="ar-mini-cover-typo hidden" style="background:linear-gradient(145deg,${c1},${c2});">${_esc(b.title.slice(0, 8))}</div>
        </div>
      `;
    }
    return `
      <div class="${cls}">
        <div class="ar-mini-cover-typo" style="background:linear-gradient(145deg,${c1},${c2});">${_esc(b.title.slice(0, 8))}</div>
      </div>
    `;
  }

  function buildReportPages(data) {
    const pages = [];

    // P1: 封面
    pages.push({
      id: "cover",
      tocTitle: "封面",
      aurora: "cover",
      html: `
        <div class="ar-page-inner ar-cover-layout">
          <div class="ar-cover-art">${_openBookSvg("large")}</div>
          <div class="ar-cover-year">${_esc(data.isSpecificYear ? data.yearLabel : "ARCHIVE")}</div>
          <h1 class="ar-cover-title">${data.isSpecificYear ? "年度阅读报告" : "全时期阅读档案"}</h1>
          <div class="ar-cover-sub">我的阅读轨迹 · ${_esc(data.periodSpan)}</div>
          ${data.hasAiOverride ? `<div class="ar-ai-badge">✨ 已启用 AI 深度润色</div>` : ""}
          <button type="button" class="ar-cover-start-btn" onclick="stepAnnualReportPage(1)">翻开这一年 ↑</button>
        </div>
      `
    });

    // P2: 阅读总览与月度节奏
    const peakMonth = data.monthlyData.toSorted((a, b) =>
      data.monthlyMode === "hours" ? b.hours - a.hours : b.booksCount - a.booksCount
    )[0];
    const maxVal = Math.max(
      1,
      ...data.monthlyData.map((m) => (data.monthlyMode === "hours" ? m.hours : m.booksCount))
    );
    const overviewHeadline = data.totalHours >= 1
      ? `这一年，你在书页间停驻了 ${data.totalHours.toFixed(1)} 小时`
      : `这一年，你与 ${data.activeBooks.length} 本书相伴而行`;
    const peakNote = peakMonth && ((data.monthlyMode === "hours" && peakMonth.hours > 0) || peakMonth.booksCount > 0)
      ? `${peakMonth.month} 月是你阅读最沉浸的月份（${data.monthlyMode === "hours" ? `${peakMonth.hours.toFixed(1)} 小时` : `读完 ${peakMonth.booksCount} 本`}）。`
      : `平均每次阅读约 ${Math.max(1, Math.round(data.dailyMins))} 分钟。`;

    pages.push({
      id: "stats",
      tocTitle: "阅读总览与月度节奏",
      aurora: "stats",
      html: `
        <div class="ar-page-inner ar-content-layout">
          <div class="ar-kicker"><span class="ar-kicker-dot"></span>${_esc(data.periodSpan)}</div>
          <h2 class="ar-h2">${_esc(overviewHeadline)}</h2>
          <p class="ar-lead">${_esc(peakNote)}</p>

          <div class="ar-metrics-grid">
            <div class="ar-metric-box">
              <div class="ar-metric-val">${data.finishedBooks.length}<span class="ar-metric-unit"> / ${data.activeBooks.length} 本</span></div>
              <div class="ar-metric-lbl">读完 / 在架</div>
            </div>
            <div class="ar-metric-box">
              <div class="ar-metric-val">${data.totalReadWordsWan.toFixed(1)}<span class="ar-metric-unit"> 万字</span></div>
              <div class="ar-metric-lbl">累计已读字数</div>
            </div>
            <div class="ar-metric-box">
              <div class="ar-metric-val">${data.readDays}<span class="ar-metric-unit"> 天</span></div>
              <div class="ar-metric-lbl">${data.hasOfficialDays ? "官方阅读天数" : "统计周期"} · 日均 ${Math.round(data.dailyMins)}m</div>
            </div>
            <div class="ar-metric-box">
              <div class="ar-metric-val">${_esc(data.avgStr)}<span class="ar-metric-unit"> ★</span></div>
              <div class="ar-metric-lbl">我的年度均分</div>
            </div>
          </div>

          <div class="ar-month-card">
            <div class="ar-month-head">
              <span>12 个月阅读节奏</span>
              <span>${data.monthlyMode === "hours" ? "按官方阅读时长" : "按读完本数"}</span>
            </div>
            <div class="ar-month-bars">
              ${data.monthlyData.map((m) => {
                const v = data.monthlyMode === "hours" ? m.hours : m.booksCount;
                const pct = v > 0 ? Math.max(10, Math.round((v / maxVal) * 100)) : 4;
                return `
                  <div class="ar-mbar-col">
                    <div class="ar-mbar-track">
                      <div class="ar-mbar-fill ${v > 0 ? "has-val" : ""}" style="height:${pct}%;"></div>
                    </div>
                    <span class="ar-mbar-lbl">${m.month}</span>
                  </div>
                `;
              }).join("")}
            </div>
          </div>
        </div>
      `
    });

    // P3: 阅读时长前十（双列真实封面榜）
    if (data.topDurationBooks.length) {
      const top1 = data.topDurationBooks[0];
      pages.push({
        id: "top-books",
        tocTitle: "阅读时长前十",
        aurora: "books",
        html: `
          <div class="ar-page-inner ar-content-layout">
            <div class="ar-kicker"><span class="ar-kicker-dot"></span>${_esc(data.periodSpan)}</div>
            <h2 class="ar-h2">《${_esc(top1.book.title)}》是你读得最久的一本</h2>
            <div class="ar-books-2col">
              ${data.topDurationBooks.map(({ book, mins }) => `
                <div class="ar-book-rank-item">
                  ${_renderMiniCoverHtml(book, "ar-rank-cover")}
                  <div class="ar-rank-info">
                    <div class="ar-rank-title">${_esc(book.title)}</div>
                    <div class="ar-rank-time">${_esc(_formatHoursMins(mins))}</div>
                  </div>
                </div>
              `).join("")}
            </div>
          </div>
        `
      });
    }

    // P4: 全年封面画廊墙 + 年度私藏 Top 3
    if (data.wallBooks.length) {
      const showWall = data.wallBooks.slice(0, 16);
      pages.push({
        id: "cover-wall",
        tocTitle: "全年书单封面墙",
        aurora: "wall",
        html: `
          <div class="ar-page-inner ar-content-layout">
            <div class="ar-kicker"><span class="ar-kicker-dot"></span>年度书架巡礼</div>
            <h2 class="ar-h2">这一年的书房画廊</h2>
            <div class="ar-wall-mosaic">
              ${showWall.map((b) => `
                <div class="ar-mosaic-item" title="${_esc(b.title)}">
                  ${_renderMiniCoverHtml(b, "ar-mosaic-cover")}
                </div>
              `).join("")}
            </div>
            ${data.wallBooks.length > 16 ? `<div class="ar-wall-more">共收录 ${data.wallBooks.length} 本书，导出的长图将自动排入更多书封</div>` : ""}
            ${data.topRatedBooks.length ? `
              <div class="ar-top3-box">
                <div class="ar-top3-head">年度私藏 · 高分精选</div>
                ${data.topRatedBooks.map(({ book, myScore }, i) => `
                  <div class="ar-top3-row">
                    <span class="ar-top3-name"><b>0${i + 1}</b> 《${_esc(book.title)}》<small>${_esc(book.publisher || book.author || "")}</small></span>
                    <span class="ar-top3-score">★ ${myScore.toFixed(1)}</span>
                  </div>
                `).join("")}
              </div>
            ` : ""}
          </div>
        `
      });
    }

    // P5: 你的年度思考轨迹（联动卢曼主题索引 / 永久卡 / AI 主线）
    if (data.threads.length && data.threads[0] && typeof data.threads[0] === "object") {
      const primary = data.threads[0];
      const primaryBooks = Array.isArray(primary.books) ? primary.books.filter(Boolean) : [];
      const steps = Array.isArray(primary.steps) ? primary.steps.filter((st) => st && typeof st === "object").slice(0, 4) : [];
      pages.push({
        id: "threads",
        tocTitle: "你的年度思考轨迹",
        aurora: "threads",
        html: `
          <div class="ar-page-inner ar-content-layout">
            <div class="ar-kicker"><span class="ar-kicker-dot"></span>${_esc(primary.label || "思考主线")}</div>
            <h2 class="ar-h2">${_esc(primary.question)}</h2>
            ${primaryBooks.length ? `<p class="ar-lead">从 ${primaryBooks.map((bk) => `《${_esc(bk)}》`).join("、")} 中，你留下了一条清晰的思考脉络：</p>` : ""}

            ${steps.length ? `
              <div class="ar-curve-timeline">
                <svg class="ar-curve-svg" viewBox="0 0 36 220" preserveAspectRatio="none" aria-hidden="true">
                  <path d="M18 14 C8 54 28 92 18 134 C10 168 24 190 18 208" stroke="#1c1917" stroke-width="1.3" fill="none"/>
                </svg>
                <div class="ar-curve-steps">
                  ${steps.map((st, idx) => `
                    <div class="ar-curve-step ${idx === steps.length - 1 ? "is-last" : ""}">
                      <span class="ar-curve-dot"></span>
                      <div class="ar-curve-content">
                        <div class="ar-curve-title">${_esc(st.title)}</div>
                        <div class="ar-curve-desc">${_esc(st.summary || st.question || "")}</div>
                      </div>
                    </div>
                  `).join("")}
                </div>
              </div>
            ` : ""}

            ${data.threads.length > 1 ? `
              <div class="ar-other-threads">
                <div class="ar-other-threads-lbl">其他活跃思考方向</div>
                <div class="ar-other-threads-chips">
                  ${data.threads.slice(1).map((t) => `<span class="ar-thread-chip">${_esc(t.label)} · ${_esc((t.question || "").slice(0, 18))}</span>`).join("")}
                </div>
              </div>
            ` : ""}
          </div>
        `
      });
    }

    // P6: 不同书籍之间的隐藏联系（跨书双链 / AI 洞见）
    if (data.connection) {
      const bodyList = Array.isArray(data.connection.body) ? data.connection.body : [String(data.connection.body || "")];
      pages.push({
        id: "connection",
        tocTitle: "不同书籍之间的隐藏联系",
        aurora: "connection",
        html: `
          <div class="ar-page-inner ar-content-layout">
            <div class="ar-kicker"><span class="ar-kicker-dot"></span>不同书籍之间的隐藏联系</div>
            <h2 class="ar-h2">${_esc(data.connection.title)}</h2>
            <div class="ar-prose-stack">
              ${bodyList.map((para, idx) => idx === bodyList.length - 1
                ? `<p class="ar-prose-highlight">${_esc(para)}</p>`
                : `<p class="ar-prose-p">${_esc(para)}</p>`
              ).join("")}
            </div>
          </div>
        `
      });
    }

    // 末页: 年度阅读书签（支持实时微调关键词与寄语 + 双图导出 + AI 深度润色）
    const closingLinesHtml = String(data.closingBody || "")
      .split(/\n+/)
      .filter(Boolean)
      .map((line, i, arr) => `<p class="${i === arr.length - 1 ? "ar-bm-finale" : "ar-bm-line"}">${_esc(line)}</p>`)
      .join("");

    pages.push({
      id: "bookmark",
      tocTitle: "年度阅读书签",
      aurora: "bookmark",
      html: `
        <div class="ar-page-inner ar-bookmark-layout">
          <div class="ar-bm-eyebrow">我的 ${_esc(data.yearLabel)} · 年度阅读书签</div>
          <div class="ar-bm-prompt">你的年度阅读关键词是</div>
          <button type="button" class="ar-bm-keyword-btn" onclick="editAnnualBookmarkCustomText()" title="点击自定义年度关键词与书签寄语">
            「${_esc(data.keyword)}」<span class="ar-bm-edit-ico">✏️</span>
          </button>

          <div class="ar-bm-lines" onclick="editAnnualBookmarkCustomText()" title="点击微调书签文案">
            ${closingLinesHtml}
          </div>

          <div class="ar-bm-stats">
            ${data.readDays} 天 · ${data.activeBooks.length} 本书 · ${data.periodNotes.length} 条笔记${data.usedZettels.length ? ` · ${data.usedZettels.length} 张永久卡` : ""}
          </div>
          <div class="ar-bm-date">${_esc(data.periodSpan)}</div>

          <div class="ar-bm-actions">
            <button type="button" class="ar-bm-link primary" onclick="downloadAnnualBookmarkPng()">🔖 保存阅读书签</button>
            <button type="button" class="ar-bm-link accent" onclick="downloadAnnualCoverWallPng()">🖼️ 保存封面墙长图</button>
            <button type="button" class="ar-bm-link" onclick="openAnnualReportAiModal()">🤖 AI 深度润色</button>
            <button type="button" class="ar-bm-link" onclick="jumpAnnualReportPage(0)">重读</button>
          </div>

          <div class="ar-bm-art">${_openBookSvg("small")}</div>
        </div>
      `
    });

    return pages;
  }

  function _renderCurrentReportPage(direction = 0) {
    const stage = document.getElementById("arStage");
    const aurora = document.getElementById("arAurora");
    const progressEl = document.getElementById("arProgressBar");
    const pageNumEl = document.getElementById("arPageNum");
    const prevBtn = document.getElementById("arPrevBtn");
    const hintBtn = document.getElementById("arHintBtn");
    const tocList = document.getElementById("arTocList");
    if (!stage || !arState.pages.length) return;

    const total = arState.pages.length;
    const idx = Math.max(0, Math.min(total - 1, arState.pageIndex));
    arState.pageIndex = idx;
    const page = arState.pages[idx];

    const animCls = direction > 0 ? "ar-enter-up" : (direction < 0 ? "ar-enter-down" : "ar-enter-fade");
    stage.innerHTML = `<section class="ar-page ${animCls}">${page.html}</section>`;
    stage.scrollTop = 0;

    if (aurora) aurora.dataset.theme = page.aurora || "cover";
    if (progressEl) progressEl.style.width = `${Math.round(((idx + 1) / total) * 100)}%`;
    if (pageNumEl) {
      pageNumEl.textContent = `${String(idx + 1).padStart(2, "0")} / ${String(total).padStart(2, "0")}`;
    }
    if (prevBtn) prevBtn.style.visibility = idx > 0 ? "visible" : "hidden";
    if (hintBtn) {
      if (idx === total - 1) {
        hintBtn.textContent = "回到封面";
        hintBtn.onclick = () => jumpAnnualReportPage(0);
      } else {
        hintBtn.textContent = "上滑翻页";
        hintBtn.onclick = () => stepAnnualReportPage(1);
      }
    }
    if (tocList) {
      tocList.innerHTML = arState.pages.map((p, i) => `
        <button type="button" class="ar-toc-item ${i === idx ? "active" : ""}" onclick="jumpAnnualReportPage(${i}); toggleAnnualReportToc(false);">
          <span class="ar-toc-num">${String(i + 1).padStart(2, "0")}</span>
          <span class="ar-toc-name">${_esc(p.tocTitle)}</span>
        </button>
      `).join("");
    }
  }

  function _bindReportEventsOnce() {
    if (arState.eventsBound) return;
    const overlay = document.getElementById("annualReportOverlay");
    const stage = document.getElementById("arStage");
    if (!overlay || !stage) return;
    arState.eventsBound = true;

    let sy = 0, sx = 0, tracking = false;
    stage.addEventListener("touchstart", (e) => {
      if (e.touches.length !== 1) return;
      sy = e.touches[0].clientY;
      sx = e.touches[0].clientX;
      tracking = true;
    }, { passive: true });
    stage.addEventListener("touchend", (e) => {
      if (!tracking || !e.changedTouches.length) return;
      tracking = false;
      const dy = e.changedTouches[0].clientY - sy;
      const dx = e.changedTouches[0].clientX - sx;
      if (Math.abs(dy) < 52 || Math.abs(dx) > Math.abs(dy) * 0.9) return;
      // 尊重页内滚动：仅在顶/底边界时触发翻页
      const atTop = stage.scrollTop <= 4;
      const atBottom = stage.scrollTop + stage.clientHeight >= stage.scrollHeight - 6;
      if (dy < -52 && atBottom) stepAnnualReportPage(1);
      else if (dy > 52 && atTop) stepAnnualReportPage(-1);
    }, { passive: true });

    stage.addEventListener("wheel", (e) => {
      if (overlay.classList.contains("hidden")) return;
      const now = Date.now();
      if (now < arState.wheelLockUntil) return;
      const atTop = stage.scrollTop <= 4;
      const atBottom = stage.scrollTop + stage.clientHeight >= stage.scrollHeight - 6;
      if (e.deltaY > 28 && atBottom) {
        arState.wheelLockUntil = now + 420;
        stepAnnualReportPage(1);
      } else if (e.deltaY < -28 && atTop) {
        arState.wheelLockUntil = now + 420;
        stepAnnualReportPage(-1);
      }
    }, { passive: true });

    document.addEventListener("keydown", (e) => {
      if (overlay.classList.contains("hidden")) return;
      if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
      const aiModal = document.getElementById("annualReportAiModal");
      if (aiModal && !aiModal.classList.contains("hidden")) return;
      if (e.key === "ArrowDown" || e.key === "PageDown" || e.key === "ArrowRight") {
        e.preventDefault();
        stepAnnualReportPage(1);
      } else if (e.key === "ArrowUp" || e.key === "PageUp" || e.key === "ArrowLeft") {
        e.preventDefault();
        stepAnnualReportPage(-1);
      }
    });
  }

  function openAnnualReportModal(explicitYear = "") {
    const overlay = document.getElementById("annualReportOverlay");
    if (!overlay) return;

    const availYears = _getAvailableReportYears();
    const curShelfYear = document.getElementById("bookYearFilter")?.value || "ALL";
    let picked = explicitYear || (curShelfYear && /^\d{4}$/.test(curShelfYear) ? curShelfYear : (availYears[0] || "ALL"));

    const sel = document.getElementById("arYearSelect");
    if (sel) {
      sel.innerHTML = [
        ...availYears.map((y) => `<option value="${y}">${y} 年</option>`),
        `<option value="ALL">全部年份</option>`
      ].join("");
      sel.value = picked;
    }

    arState.year = picked;
    arState.data = collectAnnualReportData(picked);
    arState.pages = buildReportPages(arState.data);
    arState.pageIndex = 0;

    const topTitle = document.getElementById("arTopTitle");
    if (topTitle) topTitle.textContent = `${arState.data.isSpecificYear ? arState.data.yearLabel + " · " : ""}阅读轨迹`;

    overlay.classList.remove("hidden");
    _bindReportEventsOnce();
    _renderCurrentReportPage(0);
    if (typeof markQuickStartStepDone === "function") markQuickStartStepDone(2);
    if (typeof pushNavState === "function") {
      pushNavState({ tab: currentTabName, view: "modal-annual-report" });
    }
  }

  function onAnnualReportYearChange(val) {
    arState.year = val || "ALL";
    arState.data = collectAnnualReportData(arState.year);
    arState.pages = buildReportPages(arState.data);
    arState.pageIndex = 0;
    const topTitle = document.getElementById("arTopTitle");
    if (topTitle) topTitle.textContent = `${arState.data.isSpecificYear ? arState.data.yearLabel + " · " : ""}阅读轨迹`;
    _renderCurrentReportPage(0);
  }

  function closeAnnualReportModal() {
    document.getElementById("annualReportOverlay")?.classList.add("hidden");
    document.getElementById("arTocBackdrop")?.classList.add("hidden");
  }

  function stepAnnualReportPage(delta) {
    const next = arState.pageIndex + delta;
    if (next < 0 || next >= arState.pages.length) return;
    arState.pageIndex = next;
    _renderCurrentReportPage(delta);
  }

  function jumpAnnualReportPage(idx) {
    if (idx < 0 || idx >= arState.pages.length) return;
    const dir = idx > arState.pageIndex ? 1 : (idx < arState.pageIndex ? -1 : 0);
    arState.pageIndex = idx;
    _renderCurrentReportPage(dir);
  }

  function toggleAnnualReportToc(force) {
    const el = document.getElementById("arTocBackdrop");
    if (!el) return;
    const show = typeof force === "boolean" ? force : el.classList.contains("hidden");
    el.classList.toggle("hidden", !show);
  }

  function editAnnualBookmarkCustomText() {
    if (!arState.data) return;
    const kw = prompt("修改年度阅读关键词（2~6字效果最佳）：", arState.data.keyword || "");
    if (kw === null) return;
    const cleanKw = kw.trim() || arState.data.keyword;
    const body = prompt("修改书签收尾寄语（可用换行分段，留空保持原样）：", arState.data.closingBody || "");
    const cleanBody = (body !== null && body.trim()) ? body.trim() : arState.data.closingBody;

    const store = _loadJsonStore(AR_CUSTOM_BM_KEY);
    store[arState.data.yearKey] = { keyword: cleanKw, body: cleanBody };
    _saveJsonStore(AR_CUSTOM_BM_KEY, store);

    arState.data = collectAnnualReportData(arState.year);
    arState.pages = buildReportPages(arState.data);
    arState.pageIndex = arState.pages.length - 1;
    _renderCurrentReportPage(0);
    if (typeof showToast === "function") showToast("✅ 已更新年度阅读书签文案");
  }

  // ==================== AI 深度润色弹窗 ====================
  function openAnnualReportAiModal() {
    const modal = document.getElementById("annualReportAiModal");
    if (!modal || !arState.data) return;
    const resetBtn = document.getElementById("arAiResetBtn");
    if (resetBtn) resetBtn.classList.toggle("hidden", !arState.data.hasAiOverride);
    const statusEl = document.getElementById("arAiCopyStatus");
    if (statusEl) statusEl.textContent = arState.data.hasAiOverride ? "当前年份已应用 AI 润色文案，可重新导入或恢复默认。" : "";
    const inp = document.getElementById("arAiJsonInput");
    if (inp) inp.value = "";
    modal.classList.remove("hidden");
  }

  function closeAnnualReportAiModal() {
    document.getElementById("annualReportAiModal")?.classList.add("hidden");
  }

  function copyAnnualReportAiPrompt() {
    if (!arState.data) return;
    const d = arState.data;
    const bookSummary = d.activeBooks.slice(0, 30).map((b) => {
      const edit = (bookEdits && bookEdits[b.title]) || {};
      return `- 《${b.title}》(${b.author || "未知"}，${b.status}，时长${b.duration || "-"}，我的评分${edit.myScore || "未评"})`;
    }).join("\n");
    const zettelSummary = d.usedZettels.slice(0, 20).map((z) =>
      `- [${z.code}] ${z.title || ""}：${(z.body || "").replace(/\s+/g, " ").slice(0, 80)}${z.sourceBook ? `（《${z.sourceBook}》）` : ""}`
    ).join("\n");
    const noteSummary = d.thoughtNotes.slice(0, 15).map((n) =>
      `- 《${n.book}》划线：“${(n.quote || "").slice(0, 60)}”｜想法：${(n.thought || "").slice(0, 60)}`
    ).join("\n");

    const promptText = `你是一位温柔、克制、擅长提炼阅读思考轨迹的编辑。请根据我 ${d.yearLabel} 的真实阅读记录，找出我反复追问的核心主题与跨书联系，并严格只返回一段合法 JSON（不要 Markdown 代码块外的多余解释）：

JSON 格式要求：
{
  "keyword": "2~4字年度阅读关键词（如：理解、秩序、向内）",
  "closingBody": "3~4行简短克制的年度书签收尾句，用 \\n 换行",
  "threads": [
    {
      "label": "关于某个主题（4~6字）",
      "question": "这一年你反复追问的一个核心问题？",
      "books": ["相关书名1", "相关书名2"],
      "steps": [
        { "title": "子思考1（4~6字）", "summary": "一句话具体发现" },
        { "title": "子思考2（4~6字）", "summary": "一句话具体发现" },
        { "title": "子思考3（4~6字）", "summary": "一句话具体发现" }
      ]
    }
  ],
  "connection": {
    "title": "两本不同书籍之间的隐藏联系标题",
    "body": ["第一段：两本书各自讲了什么", "第二段：它们在你的思考里如何互相照亮", "第三段：一句值得记住的收束洞见"]
  }
}

【我的 ${d.yearLabel} 阅读统计】
读完 ${d.finishedBooks.length} 本 / 在架 ${d.activeBooks.length} 本，累计 ${d.totalHours.toFixed(1)} 小时，我的均分 ${d.avgStr}。

【书单】
${bookSummary || "暂无"}

【永久卡片】
${zettelSummary || "暂无"}

【精选带想法书摘】
${noteSummary || "暂无"}`;

    const statusEl = document.getElementById("arAiCopyStatus");
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(promptText).then(() => {
        if (statusEl) statusEl.textContent = "✅ 已复制本年度阅读素材与提示词！发给任意 AI 后把返回的 JSON 粘贴到下方即可。";
        if (typeof showToast === "function") showToast("📋 已复制年度素材与 AI 提示词");
      }).catch(() => {
        if (statusEl) statusEl.textContent = "⚠️ 自动复制受限，请手动长按下方文本框复制。";
        const inp = document.getElementById("arAiJsonInput");
        if (inp) { inp.value = promptText; inp.select(); }
      });
    } else {
      const inp = document.getElementById("arAiJsonInput");
      if (inp) { inp.value = promptText; inp.select(); }
      if (statusEl) statusEl.textContent = "已填入下方文本框，请全选复制后发给 AI。";
    }
  }

  function importAnnualReportAiJson() {
    const raw = (document.getElementById("arAiJsonInput")?.value || "").trim();
    if (!raw) {
      if (typeof showToast === "function") showToast("请先粘贴 AI 返回的 JSON 内容");
      return;
    }
    let cleaned = raw;
    const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence) cleaned = fence[1].trim();
    const firstBrace = cleaned.indexOf("{");
    const lastBrace = cleaned.lastIndexOf("}");
    if (firstBrace >= 0 && lastBrace > firstBrace) cleaned = cleaned.slice(firstBrace, lastBrace + 1);

    let parsed = null;
    try {
      parsed = JSON.parse(cleaned);
    } catch {
      if (typeof showToast === "function") showToast("❌ JSON 格式有误，请确认完整复制了 AI 返回的大括号内容");
      return;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;

    // 清洗 AI 返回的异常字段类型，防止持久化后触发渲染崩溃锁死该年份报告
    const sanitized = {};
    if (typeof parsed.keyword === "string" && parsed.keyword.trim()) sanitized.keyword = parsed.keyword.trim().slice(0, 16);
    if (Array.isArray(parsed.closingBody)) sanitized.closingBody = parsed.closingBody.map(String).join("\n").trim();
    else if (typeof parsed.closingBody === "string" && parsed.closingBody.trim()) sanitized.closingBody = parsed.closingBody.trim();
    if (Array.isArray(parsed.threads)) {
      const cleanThreads = parsed.threads
        .filter((t) => t && typeof t === "object")
        .map((t) => ({
          label: String(t.label || "思考主线"),
          question: String(t.question || ""),
          books: Array.isArray(t.books) ? t.books.map(String).filter(Boolean) : (typeof t.books === "string" && t.books.trim() ? [t.books.trim()] : []),
          steps: Array.isArray(t.steps)
            ? t.steps.filter((s) => s && typeof s === "object").map((s) => ({
                title: String(s.title || ""),
                summary: String(s.summary || s.question || "")
              }))
            : []
        }));
      if (cleanThreads.length) sanitized.threads = cleanThreads;
    }
    if (parsed.connection && typeof parsed.connection === "object" && !Array.isArray(parsed.connection)) {
      sanitized.connection = {
        title: String(parsed.connection.title || ""),
        body: Array.isArray(parsed.connection.body)
          ? parsed.connection.body.map(String).filter(Boolean)
          : (parsed.connection.body ? [String(parsed.connection.body)] : [])
      };
    }

    const store = _loadJsonStore(AR_AI_STORAGE_KEY);
    store[arState.data.yearKey] = sanitized;
    _saveJsonStore(AR_AI_STORAGE_KEY, store);

    arState.data = collectAnnualReportData(arState.year);
    arState.pages = buildReportPages(arState.data);
    arState.pageIndex = 0;
    closeAnnualReportAiModal();
    _renderCurrentReportPage(0);
    if (typeof showToast === "function") showToast("✨ AI 深度润色已应用到当前年度报告！");
  }

  function clearAnnualReportAiData() {
    if (!arState.data) return;
    const store = _loadJsonStore(AR_AI_STORAGE_KEY);
    delete store[arState.data.yearKey];
    _saveJsonStore(AR_AI_STORAGE_KEY, store);
    arState.data = collectAnnualReportData(arState.year);
    arState.pages = buildReportPages(arState.data);
    arState.pageIndex = 0;
    closeAnnualReportAiModal();
    _renderCurrentReportPage(0);
    if (typeof showToast === "function") showToast("已恢复本地自动生成的年度报告");
  }

  // ==================== 纯前端高清 PNG 导出（① 年度阅读书签图 ② 全年封面墙长图） ====================
  function _drawRoundRect(ctx, x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }

  function _drawCanvasBookArt(ctx, cx, cy, scale = 1) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(scale, scale);

    // 橙色柔和光晕
    const gL = ctx.createRadialGradient(-72, -16, 12, -72, -16, 136);
    gL.addColorStop(0, "rgba(251, 146, 60, 0.30)");
    gL.addColorStop(1, "rgba(251, 146, 60, 0)");
    ctx.fillStyle = gL;
    ctx.fillRect(-230, -170, 340, 320);

    // 蓝色柔和光晕
    const gR = ctx.createRadialGradient(74, -18, 12, 74, -18, 136);
    gR.addColorStop(0, "rgba(79, 70, 229, 0.26)");
    gR.addColorStop(1, "rgba(79, 70, 229, 0)");
    ctx.fillStyle = gR;
    ctx.fillRect(-110, -170, 340, 320);

    // 左页
    const pL = ctx.createLinearGradient(-100, 40, -10, -80);
    pL.addColorStop(0, "rgba(249, 115, 22, 0.90)");
    pL.addColorStop(1, "rgba(253, 186, 116, 0.45)");
    ctx.fillStyle = pL;
    ctx.beginPath();
    ctx.moveTo(0, 48);
    ctx.bezierCurveTo(-36, 20, -64, 8, -96, 4);
    ctx.lineTo(-84, -56);
    ctx.bezierCurveTo(-48, -42, -18, -8, 0, 48);
    ctx.closePath();
    ctx.fill();

    // 中间翻动白页
    const pM = ctx.createLinearGradient(0, 48, -32, -88);
    pM.addColorStop(0, "rgba(255, 247, 237, 0.96)");
    pM.addColorStop(1, "rgba(255, 237, 213, 0.56)");
    ctx.fillStyle = pM;
    ctx.beginPath();
    ctx.moveTo(0, 48);
    ctx.bezierCurveTo(-8, 2, -20, -38, -38, -76);
    ctx.bezierCurveTo(-8, -50, 4, -8, 0, 48);
    ctx.closePath();
    ctx.fill();

    // 右页
    const pR = ctx.createLinearGradient(10, 40, 100, -80);
    pR.addColorStop(0, "rgba(67, 56, 202, 0.90)");
    pR.addColorStop(1, "rgba(147, 197, 253, 0.48)");
    ctx.fillStyle = pR;
    ctx.beginPath();
    ctx.moveTo(0, 48);
    ctx.bezierCurveTo(36, 20, 64, 8, 96, 4);
    ctx.lineTo(84, -56);
    ctx.bezierCurveTo(48, -42, 18, -8, 0, 48);
    ctx.closePath();
    ctx.fill();

    // 底部书脊黑线
    ctx.strokeStyle = "#1c1917";
    ctx.lineWidth = 2.2;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(-118, 38);
    ctx.quadraticCurveTo(-58, 22, 0, 50);
    ctx.quadraticCurveTo(58, 22, 118, 38);
    ctx.stroke();

    ctx.restore();
  }

  function _wrapCanvasText(ctx, text, maxWidth) {
    const noStartPunct = /^[。，、！？；：”’）】》…」.,!?;:)\]]$/;
    const lines = [];
    String(text || "").split(/\n/).forEach((rawLine) => {
      if (!rawLine) return;
      let cur = "";
      for (const ch of rawLine) {
        if (ctx.measureText(cur + ch).width > maxWidth && cur && !noStartPunct.test(ch)) {
          lines.push(cur);
          cur = ch;
        } else {
          cur += ch;
        }
      }
      if (cur) lines.push(cur);
    });
    return lines;
  }

  let _lastExportedImageUrl = "";
  let _lastExportedFilename = "";

  function _openAnnualImagePreviewModal(url, filename) {
    _lastExportedImageUrl = url || "";
    _lastExportedFilename = filename || "拾页盒_年度报告.png";
    const modal = document.getElementById("arImagePreviewModal");
    const img = document.getElementById("arImagePreviewImg");
    const titleEl = document.getElementById("arImagePreviewTitle");
    if (!modal || !img) return false;
    img.src = _lastExportedImageUrl;
    if (titleEl) titleEl.textContent = `🖼️ ${_lastExportedFilename.replace(/\.png$/i, "")}`;
    modal.classList.remove("hidden");
    return true;
  }

  function closeAnnualImagePreviewModal() {
    document.getElementById("arImagePreviewModal")?.classList.add("hidden");
  }

  function retryAnnualImageDirectDownload() {
    if (!_lastExportedImageUrl) return;
    try {
      const a = document.createElement("a");
      a.href = _lastExportedImageUrl;
      a.download = _lastExportedFilename || "拾页盒_年度报告.png";
      document.body.appendChild(a);
      a.click();
      a.remove();
      if (typeof showToast === "function") showToast("已触发直接下载；若微信/小红书拦截，请直接长按上方图片保存");
    } catch (_) {
      if (typeof showToast === "function") showToast("请直接长按上方图片保存到相册");
    }
  }
  window.closeAnnualImagePreviewModal = closeAnnualImagePreviewModal;
  window.retryAnnualImageDirectDownload = retryAnnualImageDirectDownload;

  function _triggerCanvasDownload(canvas, filename) {
    try {
      const url = canvas.toDataURL("image/png");
      const ua = (typeof navigator !== "undefined" ? navigator.userAgent : "") || "";
      const isInApp = (typeof isInAppWebViewBrowser === "function" && isInAppWebViewBrowser()) || /MicroMessenger|Xiaohongshu|xhs|aweme|Weibo|QQ\//i.test(ua);
      const isMobile = /Android|iPhone|iPad|iPod|Mobile|HarmonyOS/i.test(ua);

      if (!isInApp) {
        const a = document.createElement("a");
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
      }

      if (isInApp || isMobile) {
        if (_openAnnualImagePreviewModal(url, filename)) {
          if (typeof showToast === "function") {
            showToast(isInApp ? "📱 已生成高清图，请直接长按图片保存到相册" : `✅ 已保存并展开预览：${filename}`);
          }
          return;
        }
      }
      if (typeof showToast === "function") showToast(`✅ 已保存高清图片：${filename}`);
    } catch (err) {
      if (typeof showToast === "function") showToast("⚠️ 图片导出受浏览器限制，请长按截图保存");
    }
  }

  function _loadCorsSafeImage(url, timeoutMs = 2400) {
    return new Promise((resolve) => {
      if (!url) return resolve(null);
      let done = false;
      const timer = setTimeout(() => { if (!done) { done = true; resolve(null); } }, timeoutMs);
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.referrerPolicy = "no-referrer";
      img.onload = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(img);
      };
      img.onerror = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(null);
      };
      img.src = url;
    });
  }

  function downloadAnnualBookmarkPng() {
    if (!arState.data) return;
    const d = arState.data;
    const W = 1080;
    const H = 1620;
    const canvas = document.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext("2d");

    // 暖白纸面底色
    ctx.fillStyle = "#faf8f3";
    ctx.fillRect(0, 0, W, H);

    // 顶部细渐变条
    const topG = ctx.createLinearGradient(0, 0, W, 0);
    topG.addColorStop(0, "#fb923c");
    topG.addColorStop(1, "#6366f1");
    ctx.fillStyle = topG;
    ctx.fillRect(0, 0, W, 10);

    // 边缘柔和光晕
    const glow1 = ctx.createRadialGradient(140, 260, 20, 140, 260, 420);
    glow1.addColorStop(0, "rgba(251, 146, 60, 0.14)");
    glow1.addColorStop(1, "rgba(251, 146, 60, 0)");
    ctx.fillStyle = glow1;
    ctx.fillRect(0, 0, W, H);

    const glow2 = ctx.createRadialGradient(940, 1180, 20, 940, 1180, 460);
    glow2.addColorStop(0, "rgba(99, 102, 241, 0.14)");
    glow2.addColorStop(1, "rgba(99, 102, 241, 0)");
    ctx.fillStyle = glow2;
    ctx.fillRect(0, 0, W, H);

    ctx.textAlign = "center";
    ctx.fillStyle = "#57534e";
    ctx.font = "600 30px 'PingFang SC', 'Microsoft YaHei', sans-serif";
    ctx.fillText(`我的 ${d.yearLabel} · 年度阅读书签`, W / 2, 180);

    ctx.fillStyle = "#292524";
    ctx.font = "500 44px 'Songti SC', 'Noto Serif SC', Georgia, serif";
    ctx.fillText("你的年度阅读关键词是", W / 2, 275);

    ctx.fillStyle = "#1c1917";
    ctx.font = "700 108px 'Songti SC', 'Noto Serif SC', Georgia, serif";
    ctx.fillText(`「${d.keyword}」`, W / 2, 430);

    // 正文寄语
    ctx.fillStyle = "#44403c";
    ctx.font = "400 38px 'Songti SC', 'Noto Serif SC', 'PingFang SC', serif";
    const lines = _wrapCanvasText(ctx, d.closingBody, 820).slice(0, 6);
    let y = 550;
    lines.forEach((line, idx) => {
      if (idx === lines.length - 1) {
        ctx.fillStyle = "#1c1917";
        ctx.font = "700 42px 'Songti SC', 'Noto Serif SC', serif";
        y += 18;
      }
      ctx.fillText(line, W / 2, y);
      y += 66;
    });

    // 统计行
    const statY = Math.max(y + 60, 955);
    ctx.fillStyle = "#57534e";
    ctx.font = "500 32px 'PingFang SC', 'Microsoft YaHei', sans-serif";
    const statStr = `${d.readDays} 天  ·  ${d.activeBooks.length} 本书  ·  ${d.periodNotes.length} 条笔记${d.usedZettels.length ? `  ·  ${d.usedZettels.length} 张永久卡` : ""}`;
    ctx.fillText(statStr, W / 2, statY);

    ctx.fillStyle = "#78716c";
    ctx.font = "400 28px Georgia, serif";
    ctx.fillText(d.periodSpan, W / 2, statY + 52);

    // 底部翻页书插画
    _drawCanvasBookArt(ctx, W / 2, 1340, 1.55);

    ctx.fillStyle = "#a8a29e";
    ctx.font = "400 24px 'PingFang SC', sans-serif";
    ctx.fillText("微信读书笔记 · 卢曼卡片笔记盒", W / 2, 1555);

    _triggerCanvasDownload(canvas, `年度阅读书签-${d.yearKey}.png`);
  }

  async function downloadAnnualCoverWallPng() {
    if (!arState.data) return;
    const d = arState.data;
    if (typeof showToast === "function") showToast("🎨 正在合成高清全年封面墙长图...");

    const wallList = d.wallBooks.slice(0, 24);
    const cols = 4;
    const rows = Math.max(1, Math.ceil(wallList.length / cols));
    const W = 1080;
    const padX = 64;
    const gap = 24;
    const cardW = Math.floor((W - padX * 2 - gap * (cols - 1)) / cols);
    const coverH = Math.round(cardW * 1.42);
    const rowH = coverH + 58;
    const top3H = d.topRatedBooks.length ? (90 + d.topRatedBooks.length * 56) : 0;
    const H = 490 + rows * rowH + top3H + 170;

    const canvas = document.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext("2d");

    // 暖白纸面底色 + 温和光晕
    ctx.fillStyle = "#faf8f3";
    ctx.fillRect(0, 0, W, H);
    const topG = ctx.createLinearGradient(0, 0, W, 0);
    topG.addColorStop(0, "#fb923c");
    topG.addColorStop(1, "#6366f1");
    ctx.fillStyle = topG;
    ctx.fillRect(0, 0, W, 12);

    // 顶部标题区
    ctx.textAlign = "left";
    ctx.fillStyle = "#78716c";
    ctx.font = "700 24px Georgia, serif";
    ctx.fillText(`ANNUAL READING ARCHIVE · ${d.periodSpan}`, padX, 92);

    ctx.fillStyle = "#1c1917";
    ctx.font = "700 64px 'Songti SC', 'Noto Serif SC', Georgia, serif";
    ctx.fillText(d.isSpecificYear ? `${d.yearLabel} 年度书单封面墙` : "全部书单封面墙", padX, 174);

    // 4 格统计卡片
    const statCards = [
      { v: `${d.finishedBooks.length} 本`, k: "读完书目", c: "#4338ca" },
      { v: `${d.totalReadWordsWan.toFixed(1)} 万`, k: "累计字数", c: "#0f766e" },
      { v: `${d.totalHours.toFixed(1)} h`, k: "阅读时长", c: "#ea580c" },
      { v: `${d.avgStr} ★`, k: "我的均分", c: "#b45309" }
    ];
    const sw = Math.floor((W - padX * 2 - 18 * 3) / 4);
    statCards.forEach((sc, i) => {
      const sx = padX + i * (sw + 18);
      const sy = 220;
      _drawRoundRect(ctx, sx, sy, sw, 118, 18);
      ctx.fillStyle = "#ffffff";
      ctx.fill();
      ctx.strokeStyle = "#e7e5e4";
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.textAlign = "center";
      ctx.fillStyle = sc.c;
      ctx.font = "800 38px 'PingFang SC', sans-serif";
      ctx.fillText(sc.v, sx + sw / 2, sy + 56);
      ctx.fillStyle = "#78716c";
      ctx.font = "500 22px 'PingFang SC', sans-serif";
      ctx.fillText(sc.k, sx + sw / 2, sy + 94);
    });

    // 预加载封面图片（支持跨域，受限时自动降级为排版封面不报错）
    const loadedImgs = await Promise.all(
      wallList.map((b) => _loadCorsSafeImage(typeof getBookCoverUrl === "function" ? getBookCoverUrl(b) : (b.coverUrl || "")))
    );

    ctx.textAlign = "left";
    ctx.fillStyle = "#57534e";
    ctx.font = "700 28px 'PingFang SC', sans-serif";
    ctx.fillText(`📚 全年阅读画廊（${wallList.length}${d.wallBooks.length > wallList.length ? ` / ${d.wallBooks.length}` : ""} 本）`, padX, 404);

    // 绘制封面墙
    const gridStartY = 436;
    wallList.forEach((b, i) => {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const x = padX + col * (cardW + gap);
      const y = gridStartY + row * rowH;

      ctx.save();
      _drawRoundRect(ctx, x, y, cardW, coverH, 14);
      ctx.clip();

      const img = loadedImgs[i];
      if (img) {
        try {
          // cover-fit crop
          const scale = Math.max(cardW / img.width, coverH / img.height);
          const dw = img.width * scale;
          const dh = img.height * scale;
          ctx.drawImage(img, x + (cardW - dw) / 2, y + (coverH - dh) / 2, dw, dh);
        } catch {
          // fallback below
          const [c1, c2] = typeof getBookFallbackPalette === "function" ? getBookFallbackPalette(b.title) : ["#312e81", "#6366f1"];
          const bg = ctx.createLinearGradient(x, y, x + cardW, y + coverH);
          bg.addColorStop(0, c1);
          bg.addColorStop(1, c2);
          ctx.fillStyle = bg;
          ctx.fillRect(x, y, cardW, coverH);
        }
      } else {
        const [c1, c2] = typeof getBookFallbackPalette === "function" ? getBookFallbackPalette(b.title) : ["#312e81", "#6366f1"];
        const bg = ctx.createLinearGradient(x, y, x + cardW, y + coverH);
        bg.addColorStop(0, c1);
        bg.addColorStop(1, c2);
        ctx.fillStyle = bg;
        ctx.fillRect(x, y, cardW, coverH);

        ctx.fillStyle = "rgba(255,255,255,0.94)";
        ctx.font = "700 24px 'PingFang SC', sans-serif";
        ctx.textAlign = "left";
        const tLines = _wrapCanvasText(ctx, b.title, cardW - 28).slice(0, 3);
        tLines.forEach((tl, ti) => ctx.fillText(tl, x + 14, y + 62 + ti * 32));
        if (b.author) {
          ctx.fillStyle = "rgba(255,255,255,0.78)";
          ctx.font = "400 18px 'PingFang SC', sans-serif";
          ctx.fillText(b.author.slice(0, 9), x + 14, y + coverH - 22);
        }
      }

      // 右下角我的评分徽章
      const edit = (bookEdits && bookEdits[b.title]) || {};
      const scoreNum = Number(edit.myScore);
      if ((typeof canRateMyScore !== "function" || canRateMyScore(b)) && edit.myScore !== undefined && edit.myScore !== "" && Number.isFinite(scoreNum) && scoreNum > 0) {
        _drawRoundRect(ctx, x + cardW - 88, y + coverH - 38, 78, 28, 8);
        ctx.fillStyle = "rgba(15, 23, 42, 0.72)";
        ctx.fill();
        ctx.fillStyle = "#fde68a";
        ctx.font = "700 18px 'PingFang SC', sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(`★ ${scoreNum.toFixed(1)}`, x + cardW - 49, y + coverH - 18);
      }
      ctx.restore();

      // 封面下 1 行干净书名
      ctx.textAlign = "left";
      ctx.fillStyle = "#1c1917";
      ctx.font = "600 21px 'PingFang SC', sans-serif";
      const shortT = b.title.length > 9 ? `${b.title.slice(0, 8)}…` : b.title;
      ctx.fillText(shortT, x + 2, y + coverH + 30);
    });

    // 年度私藏 Top 3
    if (d.topRatedBooks.length) {
      const topY = gridStartY + rows * rowH + 16;
      _drawRoundRect(ctx, padX, topY, W - padX * 2, top3H - 16, 20);
      ctx.fillStyle = "#ffffff";
      ctx.fill();
      ctx.strokeStyle = "#e7e5e4";
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.textAlign = "left";
      ctx.fillStyle = "#4338ca";
      ctx.font = "700 26px 'PingFang SC', sans-serif";
      ctx.fillText("🏆 年度私藏高分 TOP 3", padX + 28, topY + 48);

      d.topRatedBooks.forEach(({ book, myScore }, idx) => {
        const ry = topY + 100 + idx * 52;
        ctx.textAlign = "left";
        ctx.fillStyle = "#1c1917";
        ctx.font = "600 26px 'PingFang SC', sans-serif";
        const label = `0${idx + 1}  《${book.title}》${book.publisher ? ` · ${book.publisher}` : ""}`;
        ctx.fillText(label.slice(0, 28), padX + 28, ry);
        ctx.textAlign = "right";
        ctx.fillStyle = "#d97706";
        ctx.font = "700 28px 'PingFang SC', sans-serif";
        ctx.fillText(`★ ${myScore.toFixed(1)}`, W - padX - 28, ry);
      });
    }

    // 底部印记
    ctx.textAlign = "center";
    ctx.fillStyle = "#a8a29e";
    ctx.font = "500 24px 'PingFang SC', sans-serif";
    ctx.fillText(`关键词「${d.keyword}」 · 微信读书笔记 & 卢曼卡片笔记盒`, W / 2, H - 56);

    _triggerCanvasDownload(canvas, `年度书单封面墙-${d.yearKey}.png`);
  }

  window.openAnnualReportModal = openAnnualReportModal;
  window.onAnnualReportYearChange = onAnnualReportYearChange;
  window.closeAnnualReportModal = closeAnnualReportModal;
  window.stepAnnualReportPage = stepAnnualReportPage;
  window.jumpAnnualReportPage = jumpAnnualReportPage;
  window.toggleAnnualReportToc = toggleAnnualReportToc;
  window.editAnnualBookmarkCustomText = editAnnualBookmarkCustomText;
  window.openAnnualReportAiModal = openAnnualReportAiModal;
  window.closeAnnualReportAiModal = closeAnnualReportAiModal;
  window.copyAnnualReportAiPrompt = copyAnnualReportAiPrompt;
  window.importAnnualReportAiJson = importAnnualReportAiJson;
  window.clearAnnualReportAiData = clearAnnualReportAiData;
  window.downloadAnnualBookmarkPng = downloadAnnualBookmarkPng;
  window.downloadAnnualCoverWallPng = downloadAnnualCoverWallPng;
})();
