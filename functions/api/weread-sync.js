// Cloudflare Pages Function: /api/weread-sync
// 无状态代理：对接微信读书官方 Agent API Gateway（支持 BYOK 自带 Key + 单人自用服务端 Key）
//
// 鉴权与密钥优先级：
// 1. 优先读取请求头 X-WeRead-Api-Key（多用户自带 Key 模式，无状态转发、不落库）。
// 2. 若未传 X-WeRead-Api-Key：仅在服务端同时配置了 SYNC_TOKEN 且请求头 X-Sync-Token 校验通过、
//    且配置了 WEREAD_API_KEY 时，才回退使用服务端 Key。
//    若未配置 SYNC_TOKEN，则强制要求前端必须传 X-WeRead-Api-Key，绝不回退服务端 Key。
// 3. 上游目标地址写死为微信读书官方网关白名单；任何日志与错误响应严禁包含用户 Key 或口令。

const ALLOWED_GATEWAY_HOSTS = new Set(["i.weread.qq.com"]);
const GATEWAY_URL = "https://i.weread.qq.com/api/agent/gateway";
const SKILL_VERSION = "1.0.7";
const SYNC_FAIL_WINDOW_SECONDS = 15 * 60;
const SYNC_MAX_FAIL_ATTEMPTS = 8;

function getClientIp(request) {
  return (
    request.headers.get("CF-Connecting-IP") ||
    request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ||
    "unknown"
  );
}

function sanitizeSecretText(msg, secrets = []) {
  let out = String(msg || "");
  for (const s of secrets) {
    const trimmed = String(s || "").trim();
    if (trimmed) {
      out = out.split(trimmed).join("[REDACTED]");
    }
  }
  out = out.replace(/\bwrk-[A-Za-z0-9_-]{4,}\b/gi, "[REDACTED]");
  out = out.replace(/Bearer\s+[^\s,;]+/gi, "Bearer [REDACTED]");
  return out;
}

function jsonRes(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });
}

function formatUnixDateCn(ts) {
  const v = Number(ts || 0);
  if (!v || v <= 0) return "";
  const d = new Date(v * 1000 + 8 * 3600 * 1000);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

function formatUnixDateTimeCn(ts) {
  const v = Number(ts || 0);
  if (!v || v <= 0) return "";
  const d = new Date(v * 1000 + 8 * 3600 * 1000);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

function normalizePublishTime(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
  if (m) return m[1];
  const ym = s.match(/^(\d{4}-\d{2})/);
  if (ym) return ym[1];
  return cleanInline(s).slice(0, 20);
}

function formatWeReadRating(raw) {
  const n = Number(raw || 0);
  if (!n || n <= 0) return "";
  if (n > 100) return `${(n / 10).toFixed(1)}%`;
  return `${n}%`;
}

function convertWeReadStarToTenScale(star, newRatingLevel = 0) {
  const n = Number(star);
  if (!isNaN(n) && n > 0) {
    // 微信读书评价三级（由高到低）统一映射为 8.0 / 6.0 / 4.0
    if (n <= 5) {
      if (n >= 4) return "8.0";
      if (n === 3) return "6.0";
      return "4.0";
    }
    if (n <= 100) {
      if (n >= 80) return "8.0";
      if (n >= 40) return "6.0";
      return "4.0";
    }
  }
  const lvl = Number(newRatingLevel);
  if (lvl === 1) return "8.0";
  if (lvl === 2) return "6.0";
  if (lvl === 3) return "4.0";
  return "";
}

function formatDurationCn(sec) {
  const s = Math.max(0, Number(sec || 0));
  const totalMins = Math.floor(s / 60);
  const h = Math.floor(totalMins / 60);
  const m = totalMins % 60;
  if (h > 0) return `${h}时${m}分`;
  return `${m}分`;
}

function cleanInline(str) {
  return String(str || "").replace(/\r?\n/g, " ").trim();
}

function assertGatewayWhitelisted() {
  const parsed = new URL(GATEWAY_URL);
  if (parsed.protocol !== "https:" || !ALLOWED_GATEWAY_HOSTS.has(parsed.hostname)) {
    throw new Error("上游网关不在允许的白名单内");
  }
}

async function callWeReadGateway(apiKey, payload, secrets = [], maxAttempts = 3) {
  assertGatewayWhitelisted();
  const bodyStr = JSON.stringify({ ...payload, skill_version: SKILL_VERSION });
  let lastErr = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetch(GATEWAY_URL, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${apiKey}`,
          "Content-Type": "application/json; charset=utf-8"
        },
        body: bodyStr,
        signal: AbortSignal.timeout(12000)
      });
      if (res.status === 429 || res.status === 499 || res.status >= 500) {
        throw new Error(`微信读书网关限流或繁忙 (HTTP ${res.status})`);
      }
      if (res.status === 401 || res.status === 403) {
        const authErr = new Error(`微信读书 API Key 无效或已过期 (HTTP ${res.status})`);
        authErr.noRetry = true;
        authErr.httpStatus = res.status;
        throw authErr;
      }
      if (!res.ok) {
        const httpErr = new Error(`微信读书网关请求失败 (HTTP ${res.status})`);
        httpErr.noRetry = true;
        httpErr.httpStatus = res.status;
        throw httpErr;
      }
      const data = await res.json();
      if (data && typeof data.errcode === "number" && data.errcode !== 0) {
        const safeErrMsg = sanitizeSecretText(data.errmsg || "未知错误", secrets);
        const bizErr = new Error(`微信读书接口返回错误 (${data.errcode}): ${safeErrMsg}`);
        bizErr.noRetry = true;
        throw bizErr;
      }
      return data;
    } catch (err) {
      lastErr = new Error(sanitizeSecretText(err && err.message ? err.message : String(err), secrets));
      if (err && err.httpStatus) lastErr.httpStatus = err.httpStatus;
      if (err && err.noRetry) throw lastErr;
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 450 * attempt));
      }
    }
  }
  throw lastErr || new Error("调用微信读书网关失败");
}

function timingSafeEqualStr(a, b) {
  const s1 = String(a || "");
  const s2 = String(b || "");
  const maxLen = Math.max(s1.length, s2.length);
  let diff = s1.length ^ s2.length;
  for (let i = 0; i < maxLen; i++) diff |= (s1.charCodeAt(i) || 0) ^ (s2.charCodeAt(i) || 0);
  return diff === 0;
}

async function resolveApiKeyAuth(request, env) {
  const rawUserKey = (request.headers.get("X-WeRead-Api-Key") || "").trim();
  const gotToken = (request.headers.get("X-Sync-Token") || "").trim();
  const expectedToken = (env && env.SYNC_TOKEN ? String(env.SYNC_TOKEN) : "").trim();
  const serverApiKey = (env && env.WEREAD_API_KEY ? String(env.WEREAD_API_KEY) : "").trim();
  const secrets = [rawUserKey, gotToken, expectedToken, serverApiKey].filter(Boolean);

  // 1. 优先使用请求头 X-WeRead-Api-Key（无状态 BYOK 代理模式）
  if (rawUserKey) {
    if (/[\r\n]/.test(rawUserKey) || rawUserKey.length > 512) {
      return { ok: false, status: 400, error: "微信读书 API Key 格式无效", secrets };
    }
    return { ok: true, apiKey: rawUserKey, mode: "byok", secrets };
  }

  // 2. 未传 X-WeRead-Api-Key：若服务端未配置 SYNC_TOKEN，严禁回退服务端 Key
  if (!expectedToken) {
    return {
      ok: false,
      status: 401,
      error: "请先在设置中填写微信读书 API Key (wrk-...)，当前服务仅支持自带 Key 模式",
      secrets
    };
  }

  // 3. 服务端配置了 SYNC_TOKEN：防暴破锁定 + 校验通过且配置了 WEREAD_API_KEY 才回退服务端 Key
  const kv = env && env.FEEDBACK_KV;
  const failKey = `sync:fail:${getClientIp(request)}`;
  if (kv) {
    try {
      const failCount = Number(await kv.get(failKey) || 0);
      if (failCount >= SYNC_MAX_FAIL_ATTEMPTS) {
        return {
          ok: false,
          status: 429,
          error: "同步口令连续错误次数过多，已临时锁定 15 分钟",
          secrets
        };
      }
    } catch {}
  }

  if (!gotToken || !timingSafeEqualStr(gotToken, expectedToken)) {
    if (kv && gotToken) {
      try {
        const nextFail = Number(await kv.get(failKey) || 0) + 1;
        await kv.put(failKey, String(nextFail), { expirationTtl: SYNC_FAIL_WINDOW_SECONDS });
      } catch {}
    }
    return {
      ok: false,
      status: 401,
      error: "未提供微信读书 API Key，且同步口令不正确，请检查设置",
      secrets
    };
  }

  if (kv) {
    try { await kv.delete(failKey); } catch {}
  }

  if (!serverApiKey) {
    return {
      ok: false,
      status: 503,
      error: "服务端未配置 WEREAD_API_KEY，请在设置中填写你自己的微信读书 API Key",
      secrets
    };
  }

  return { ok: true, apiKey: serverApiKey, mode: "server", secrets };
}

export async function onRequest(context) {
  const { request, env } = context;
  if (request.method === "OPTIONS") return new Response(null, { status: 204 });
  if (request.method !== "POST") return jsonRes({ ok: false, error: "仅支持 POST 请求" }, 405);

  const auth = await resolveApiKeyAuth(request, env || {});
  if (!auth.ok) {
    return jsonRes({ ok: false, error: sanitizeSecretText(auth.error, auth.secrets) }, auth.status);
  }

  try {
    const reqBody = await request.json();
    const { action } = reqBody || {};

    // Action 1: 拉取最近有笔记更新的书籍清单（支持按精确 sinceSec / 天数 / 全部历史 / 书名关键词 / 失败重试 ID 过滤）
    if (action === "notebooks") {
      const daysRaw = reqBody.days;
      const sinceSec = Math.max(0, Number(reqBody.sinceSec || 0));
      const retryIdSet = new Set(
        (Array.isArray(reqBody.retryBookIds) ? reqBody.retryBookIds : [])
          .map((x) => String(x || "").trim())
          .filter(Boolean)
      );
      const days = (daysRaw === 0 || daysRaw === "0") ? 0 : Number(daysRaw || 30); // 0 表示拉取全部历史有笔记的书
      const keyword = String(reqBody.keyword || "").trim().toLowerCase();
      const maxPages = days === 0 ? 10 : (keyword || retryIdSet.size ? 5 : 2);
      const cutoffSec = sinceSec > 0
        ? sinceSec
        : (days > 0 ? Math.floor(Date.now() / 1000) - days * 86400 : 0);

      const rawBooks = [];
      let lastSort = undefined;
      for (let p = 0; p < maxPages; p++) {
        const payload = { api_name: "/user/notebooks", count: 100 };
        if (lastSort !== undefined) payload.lastSort = lastSort;
        const res = await callWeReadGateway(auth.apiKey, payload, auth.secrets);
        const list = Array.isArray(res.books) ? res.books : [];
        if (!list.length) break;
        rawBooks.push(...list);
        lastSort = list[list.length - 1].sort;
        if (!keyword && !retryIdSet.size && cutoffSec > 0 && Number(lastSort || 0) <= cutoffSec) break;
        if (res.hasMore !== 1) break;
      }

      const filtered = rawBooks
        .filter((nb) => {
          const b = nb.book || {};
          const bid = String(nb.bookId || "");
          if (keyword) {
            const hay = `${b.title || ""} ${b.author || ""}`.toLowerCase();
            return hay.includes(keyword);
          }
          if (retryIdSet.has(bid)) return true;
          if (sinceSec > 0) {
            return Number(nb.sort || 0) > sinceSec;
          }
          if (cutoffSec > 0) {
            return Number(nb.sort || 0) >= cutoffSec;
          }
          return true;
        })
        .map((nb) => {
          const b = nb.book || {};
          const cat = Array.isArray(b.categories) && b.categories.length ? cleanInline(b.categories[0].title) : "";
          return {
            bookId: String(nb.bookId),
            sort: Number(nb.sort || 0),
            updatedDate: formatUnixDateCn(nb.sort),
            title: cleanInline(b.title || nb.bookId),
            author: cleanInline(b.author || ""),
            category: cat,
            coverUrl: String(b.cover || ""),
            isbn: String(b.isbn || ""),
            wereadUrl: String(b.readerLink || b.deepLink || ""),
            noteCount: Number(nb.noteCount || 0),
            reviewCount: Number(nb.reviewCount || 0),
            readingProgress: Number(nb.readingProgress || 0)
          };
        });

      return jsonRes({
        ok: true,
        totalScanned: rawBooks.length,
        books: filtered
      });
    }

    // Action 2: 同步单本书的完整元数据 + 划线 + 想法（支持 lite:true 仅更新进度/时长/字数等书籍元数据）
    if (action === "book_sync") {
      const bookId = String(reqBody.bookId || "").trim();
      const nbMeta = reqBody.meta || {};
      const liteMode = Boolean(reqBody.lite);
      if (!bookId) return jsonRes({ ok: false, error: "缺少 bookId" }, 400);

      // 并发拉取单书核心接口（lite 模式仅拉取书籍信息/阅读明细/章节目录，省去划线和想法请求）
      let firstAuthErr = null;
      const safeCall = (p) => p.catch((err) => {
        if (!firstAuthErr && (err?.httpStatus === 401 || err?.httpStatus === 403)) firstAuthErr = err;
        return null;
      });
      const [bookInfo, readInfo, chapInfo, bmList, reviewRes] = await Promise.all([
        safeCall(callWeReadGateway(auth.apiKey, { api_name: "/book/info", bookId }, auth.secrets)),
        safeCall(callWeReadGateway(auth.apiKey, { api_name: "/book/readinfo", bookId }, auth.secrets)),
        safeCall(callWeReadGateway(auth.apiKey, { api_name: "/book/chapterinfo", bookId }, auth.secrets)),
        liteMode ? Promise.resolve(null) : safeCall(callWeReadGateway(auth.apiKey, { api_name: "/book/bookmarklist", bookId }, auth.secrets)),
        liteMode ? Promise.resolve(null) : safeCall(callWeReadGateway(auth.apiKey, { api_name: "/review/list/mine", bookid: bookId, count: 500, synckey: 0 }, auth.secrets))
      ]);
      if (firstAuthErr) {
        return jsonRes({ ok: false, error: firstAuthErr.message }, firstAuthErr.httpStatus);
      }
      if (!bookInfo && !readInfo && !bmList) {
        return jsonRes({ ok: false, error: "微信读书上游接口暂时不可用，请稍后重试" }, 502);
      }
      if (!liteMode && bmList === null) {
        return jsonRes({ ok: false, error: "拉取该书划线列表失败，已跳过写入以便重试" }, 502);
      }

      // 若 readinfo 缺失时长或进度，兜底补一次 /book/getprogress
      let progressInfo = null;
      const hasReadTime = Number(readInfo?.readingTime || readInfo?.readDetail?.totalReadingTime || 0) > 0;
      const hasProgress = readInfo?.readingProgress !== undefined && readInfo?.readingProgress !== null;
      if (!hasReadTime || !hasProgress) {
        progressInfo = await callWeReadGateway(auth.apiKey, { api_name: "/book/getprogress", bookId }, auth.secrets).catch(() => null);
      }

      let revsAll = Array.isArray(reviewRes?.reviews) ? reviewRes.reviews : [];
      const totalRev = Number(reviewRes?.totalCount || revsAll.length);
      if (!liteMode && totalRev > revsAll.length) {
        const rev2 = await callWeReadGateway(auth.apiKey, {
          api_name: "/review/list/mine",
          bookid: bookId,
          count: totalRev + 100,
          synckey: 0
        }, auth.secrets).catch(() => null);
        if (Array.isArray(rev2?.reviews)) revsAll = rev2.reviews;
      }

      // 1. 计算全书字数（优先 /book/info.wordCount，其次汇总 /book/chapterinfo 各章字数；万字保留 2 位小数）
      let wordCount = Number(bookInfo?.wordCount || 0);
      if (!wordCount && Array.isArray(chapInfo?.chapters)) {
        for (const c of chapInfo.chapters) {
          wordCount += Number(c.wordCount || 0);
        }
      }
      const importedWords = wordCount > 0 ? Number((wordCount / 10000).toFixed(2)) : "";

      // 2. 分离整本书评与章节想法，提取个人评分与读完标记
      const bms = Array.isArray(bmList?.updated) ? bmList.updated : [];
      const chapterReviews = [];
      const bookLevelReviews = [];
      for (const r of revsAll) {
        const rv = r?.review;
        if (!rv) continue;
        if (rv.type === 4 || !rv.chapterUid) bookLevelReviews.push(rv);
        else chapterReviews.push(rv);
      }
      bookLevelReviews.sort((a, b) => Number(a.createTime || 0) - Number(b.createTime || 0));

      const finishReview = bookLevelReviews.find((rv) => Number(rv.isFinish) === 1 || rv.isFinish === true);
      let importedMyScore = "";
      for (let i = bookLevelReviews.length - 1; i >= 0; i--) {
        const s = convertWeReadStarToTenScale(bookLevelReviews[i].star, bookLevelReviews[i].newRatingLevel);
        if (s) { importedMyScore = s; break; }
      }

      // 3. 计算阅读时长、开读/读完/最近阅读日期、阅读天数、进度与状态
      const progBook = progressInfo?.book || {};
      const rtSec = Number(readInfo?.readingTime || readInfo?.readDetail?.totalReadingTime || progBook.recordReadingTime || 0);
      const durationMins = Math.floor(rtSec / 60);
      const duration = rtSec > 0 ? formatDurationCn(rtSec) : "";
      const finishDate = formatUnixDateCn(readInfo?.finishedDate)
        || formatUnixDateCn(progBook.finishTime)
        || (finishReview ? formatUnixDateCn(finishReview.createTime) : "");
      const startDate = formatUnixDateCn(readInfo?.readingBookDate)
        || formatUnixDateCn(readInfo?.readDetail?.beginReadingDate);
      const lastReadDate = formatUnixDateCn(readInfo?.readDetail?.lastReadingDate)
        || formatUnixDateCn(progBook.updateTime)
        || formatUnixDateCn(nbMeta.readUpdateTime);
      const readDays = Number(readInfo?.readDetail?.totalReadDay || 0) || "";
      const progressRaw = readInfo?.readingProgress ?? progBook.progress ?? nbMeta.readingProgress ?? 0;
      const importedProgress = Number(progressRaw || 0);
      const isFinished = Boolean(finishDate)
        || Boolean(nbMeta.finishReading)
        || Number(readInfo?.markedStatus) === 4
        || Number(nbMeta.markedStatus) === 4
        || importedProgress >= 100;

      const bmBook = bmList?.book || {};
      const title = cleanInline(nbMeta.title || bookInfo?.title || bmBook.title || bookId);
      const author = cleanInline(bookInfo?.author || nbMeta.author || bmBook.author || "");
      const translator = cleanInline(bookInfo?.translator || "");
      const publisher = cleanInline(bookInfo?.publisher || bmBook.publisher || "");
      const publishTime = normalizePublishTime(bookInfo?.publishTime || bmBook.publishTime || "");
      const intro = String(bookInfo?.intro || bmBook.intro || "").trim();
      const coverUrl = String(bookInfo?.cover || nbMeta.coverUrl || bmBook.cover || "");
      const wereadUrl = String(bookInfo?.readerLink || nbMeta.wereadUrl || bmBook.readerLink || bookInfo?.deepLink || bmBook.deepLink || "");
      const isbn = String(bookInfo?.isbn || nbMeta.isbn || bmBook.isbn || "").trim();
      const category = cleanInline(nbMeta.category || bookInfo?.category || "");
      const wereadRating = formatWeReadRating(bookInfo?.newRating);
      const wereadRatingCount = Number(bookInfo?.newRatingCount || 0) || "";

      const bookObj = {
        bookId,
        title,
        author,
        translator,
        publisher,
        publishTime,
        intro,
        category,
        status: isFinished ? "读完" : "在读",
        duration,
        durationMins,
        startDate,
        finishDate,
        lastReadDate,
        readDays,
        isbn,
        wereadUrl,
        coverUrl,
        wereadRating,
        wereadRatingCount,
        importedWords,
        importedMyScore,
        importedProgress: isFinished ? 100 : (importedProgress > 0 ? importedProgress : "")
      };

      // 4. 构建章节映射
      const chapMap = new Map();
      if (Array.isArray(chapInfo?.chapters)) {
        for (const c of chapInfo.chapters) {
          chapMap.set(String(c.chapterUid), {
            idx: Number(c.chapterIdx || 0),
            title: cleanInline(c.title || "")
          });
        }
      }
      if (Array.isArray(bmList?.chapters)) {
        for (const c of bmList.chapters) {
          chapMap.set(String(c.chapterUid), {
            idx: Number(c.chapterIdx || 0),
            title: cleanInline(c.title || "")
          });
        }
      }
      for (const r of revsAll) {
        const rv = r?.review;
        if (rv && rv.chapterUid && !chapMap.has(String(rv.chapterUid))) {
          chapMap.set(String(rv.chapterUid), {
            idx: Number(rv.chapterIdx || 0),
            title: cleanInline(rv.chapterName || `第 ${rv.chapterIdx || ""} 章`)
          });
        }
      }

      // 5. 配对划线与想法（预建 Map 避免大部头书籍 O(n*m) 匹配），保留精确创建时间（YYYY-MM-DD HH:mm）
      const bmByRange = new Map();
      const bmByText = new Map();
      for (const bm of bms) {
        const uid = String(bm.chapterUid);
        const rng = String(bm.range || "");
        if (rng && !bmByRange.has(`${uid}|${rng}`)) bmByRange.set(`${uid}|${rng}`, bm);
        const txt = bm.markText ? String(bm.markText).trim() : "";
        if (txt && !bmByText.has(`${uid}|${txt}`)) bmByText.set(`${uid}|${txt}`, bm);
      }
      const bmReviewMap = new Map();
      const standaloneReviews = [];
      for (const rv of chapterReviews) {
        const rvUid = String(rv.chapterUid);
        const rvRange = String(rv.range || "");
        const rvAbs = String(rv.abstract || "").trim();
        const matchedBm = (rvRange && bmByRange.get(`${rvUid}|${rvRange}`))
          || (rvAbs && bmByText.get(`${rvUid}|${rvAbs}`))
          || null;
        if (matchedBm) {
          const bmId = String(matchedBm.bookmarkId);
          if (!bmReviewMap.has(bmId)) bmReviewMap.set(bmId, []);
          bmReviewMap.get(bmId).push(rv);
        } else {
          standaloneReviews.push(rv);
        }
      }

      const nowStr = formatUnixDateTimeCn(Date.now() / 1000);
      const notesOut = [];
      for (const bm of bms) {
        const quote = String(bm.markText || "").trim();
        if (!quote) continue;
        const bmId = String(bm.bookmarkId);
        const chap = chapMap.get(String(bm.chapterUid))?.title || "";
        const linkedRevs = (bmReviewMap.get(bmId) || [])
          .toSorted((a, b) => Number(a.createTime || 0) - Number(b.createTime || 0));
        const thought = linkedRevs
          .map((rv) => String(rv.content || "").trim())
          .filter(Boolean)
          .join("\n");
        const latestRevTs = linkedRevs.reduce((max, rv) => Math.max(max, Number(rv.createTime || 0)), 0);
        const bmTimeStr = formatUnixDateTimeCn(bm.createTime);
        const thoughtCreatedAt = latestRevTs > 0 ? formatUnixDateTimeCn(latestRevTs) : "";
        const createdAt = bmTimeStr || thoughtCreatedAt || nowStr;
        notesOut.push({
          id: `wr_api_${bookId}_bm_${bmId}`,
          book: title,
          chapter: chap,
          quote,
          thought,
          createdAt,
          thoughtCreatedAt,
          officialCreatedAt: Boolean(bmTimeStr || thoughtCreatedAt),
          officialThoughtCreatedAt: Boolean(thoughtCreatedAt),
          updatedAt: thoughtCreatedAt || createdAt
        });
      }

      for (const rv of standaloneReviews) {
        const quote = String(rv.abstract || "").trim() || String(rv.content || "").trim();
        const thought = rv.abstract ? String(rv.content || "").trim() : "";
        if (!quote) continue;
        const chap = chapMap.get(String(rv.chapterUid))?.title || cleanInline(rv.chapterName || "");
        const rvId = String(rv.reviewId || `${rv.chapterUid}_${rv.createTime || Math.random()}`);
        const rvTimeExact = formatUnixDateTimeCn(rv.createTime);
        const rvTime = rvTimeExact || nowStr;
        notesOut.push({
          id: `wr_api_${bookId}_rv_${rvId}`,
          book: title,
          chapter: chap,
          quote,
          thought,
          createdAt: rvTime,
          thoughtCreatedAt: thought ? rvTime : "",
          officialCreatedAt: Boolean(rvTimeExact),
          officialThoughtCreatedAt: Boolean(thought && rvTimeExact),
          updatedAt: rvTime
        });
      }

      const bookReviewText = bookLevelReviews
        .map((rv) => {
          const txt = String(rv.content || "").trim();
          if (!txt) return "";
          const dt = formatUnixDateCn(rv.createTime);
          return bookLevelReviews.length > 1 && dt ? `[${dt}] ${txt}` : txt;
        })
        .filter(Boolean)
        .join("\n\n");

      return jsonRes({
        ok: true,
        book: bookObj,
        notes: notesOut,
        bookReviewText
      });
    }

    // Action 3: 拉取微信读书书架（可发现无笔记但正在读/已读完的书籍以及最新阅读时间戳）
    if (action === "shelf") {
      const shelfRes = await callWeReadGateway(auth.apiKey, { api_name: "/shelf/sync" }, auth.secrets);
      const rawBooks = Array.isArray(shelfRes?.books) ? shelfRes.books : [];
      const booksOut = rawBooks
        .filter((b) => b && b.bookId)
        .map((b) => ({
          bookId: String(b.bookId),
          title: cleanInline(b.title || b.bookId),
          author: cleanInline(b.author || ""),
          category: cleanInline(b.category || ""),
          coverUrl: String(b.cover || ""),
          readUpdateTime: Number(b.readUpdateTime || 0),
          lastReadDate: formatUnixDateCn(b.readUpdateTime),
          finishReading: Number(b.finishReading) === 1 || b.finishReading === true,
          wereadUrl: String(b.readerLink || b.deepLink || ""),
          secret: Number(b.secret || 0)
        }));
      return jsonRes({
        ok: true,
        totalBooks: booksOut.length,
        books: booksOut
      });
    }

    // Action 4: 拉取官方阅读累计时长与按年/月汇总统计（用于年度统计的官方累计时长与日均）
    if (action === "readdata") {
      const includeOverall = reqBody.includeOverall !== false;
      const includeCurrentMonth = Boolean(reqBody.includeCurrentMonth);
      const nowCn = new Date(Date.now() + 8 * 3600 * 1000);
      const curYear = nowCn.getUTCFullYear();
      const curMonthKey = `${curYear}-${String(nowCn.getUTCMonth() + 1).padStart(2, "0")}`;

      let reqYears = Array.isArray(reqBody.years)
        ? reqBody.years.map((y) => Number(y)).filter((y) => Number.isInteger(y) && y >= 2015 && y <= curYear + 1)
        : [curYear];
      reqYears = Array.from(new Set(reqYears)).sort((a, b) => b - a).slice(0, 12);

      const overallData = includeOverall
        ? await callWeReadGateway(auth.apiKey, { api_name: "/readdata/detail", mode: "overall", baseTime: 0 }, auth.secrets).catch(() => null)
        : null;

      let overallOut = null;
      if (overallData) {
        const yearsSec = {};
        if (overallData.readTimes && typeof overallData.readTimes === "object") {
          for (const [tsKey, secVal] of Object.entries(overallData.readTimes)) {
            const dStr = formatUnixDateCn(Number(tsKey));
            const yStr = dStr ? dStr.slice(0, 4) : "";
            const s = Number(secVal || 0);
            if (yStr && s > 0) yearsSec[yStr] = (yearsSec[yStr] || 0) + s;
          }
        }
        overallOut = {
          totalReadTime: Number(overallData.totalReadTime || 0),
          readDays: Number(overallData.readDays || 0),
          dayAverageReadTime: Number(overallData.dayAverageReadTime || 0),
          years: yearsSec
        };
        // 若客户端未显式指定历史年份，自动补齐总计里有记录的最近几年（最多 8 年）
        if (reqBody.autoDiscoverYears) {
          const discovered = Object.keys(yearsSec).map(Number).filter((y) => y >= 2015 && y <= curYear);
          reqYears = Array.from(new Set([...reqYears, ...discovered])).sort((a, b) => b - a).slice(0, 8);
        }
      }

      const yearResults = await Promise.all(
        reqYears.map(async (y) => {
          const baseTime = y === curYear ? 0 : Math.floor(Date.UTC(y, 6, 1, 4, 0, 0) / 1000);
          const data = await callWeReadGateway(
            auth.apiKey,
            { api_name: "/readdata/detail", mode: "annually", baseTime },
            auth.secrets
          ).catch(() => null);
          return { y, data };
        })
      );

      const yearsOut = {};
      for (const { y, data } of yearResults) {
        if (!data) continue;
        const monthly = {};
        if (data.readTimes && typeof data.readTimes === "object") {
          for (const [tsKey, secVal] of Object.entries(data.readTimes)) {
            const dStr = formatUnixDateCn(Number(tsKey));
            const ym = dStr ? dStr.slice(0, 7) : "";
            const s = Number(secVal || 0);
            if (ym && ym.startsWith(`${y}-`) && s > 0) {
              monthly[ym] = (monthly[ym] || 0) + s;
            }
          }
        }
        const daily = {};
        if (data.dailyReadTimes && typeof data.dailyReadTimes === "object") {
          for (const [tsKey, secVal] of Object.entries(data.dailyReadTimes)) {
            const dStr = formatUnixDateCn(Number(tsKey));
            const s = Number(secVal || 0);
            if (dStr && dStr.startsWith(`${y}-`) && s > 0) {
              daily[dStr] = s;
            }
          }
        }
        yearsOut[String(y)] = {
          year: String(y),
          fetchedAt: Date.now(),
          totalReadTime: Number(data.totalReadTime || 0),
          readDays: Number(data.readDays || 0),
          dayAverageReadTime: Number(data.dayAverageReadTime || 0),
          monthly,
          daily
        };
      }

      // 若请求补拉当月，且当月明细未出现在年度回包中，补查一次 mode=monthly
      if (includeCurrentMonth && yearsOut[String(curYear)] && !yearsOut[String(curYear)].monthly[curMonthKey]) {
        const mData = await callWeReadGateway(
          auth.apiKey,
          { api_name: "/readdata/detail", mode: "monthly", baseTime: 0 },
          auth.secrets
        ).catch(() => null);
        if (mData && Number(mData.totalReadTime || 0) > 0) {
          yearsOut[String(curYear)].monthly[curMonthKey] = Number(mData.totalReadTime);
        }
      }

      return jsonRes({
        ok: true,
        fetchedAt: Date.now(),
        overall: overallOut,
        years: yearsOut
      });
    }

    // Action 5: 轻量检查微信读书是否有新进度或新笔记（仅 2 次子请求，用于每日首次打开自动检查）
    if (action === "check") {
      const sinceSec = Math.max(0, Number(reqBody.sinceSec || 0));
      let firstAuthErr = null;
      const safeCheck = (p) => p.catch((err) => {
        if (!firstAuthErr && (err?.httpStatus === 401 || err?.httpStatus === 403)) firstAuthErr = err;
        return null;
      });
      const [shelfRes, nbRes] = await Promise.all([
        safeCheck(callWeReadGateway(auth.apiKey, { api_name: "/shelf/sync" }, auth.secrets)),
        safeCheck(callWeReadGateway(auth.apiKey, { api_name: "/user/notebooks", count: 100 }, auth.secrets))
      ]);
      if (firstAuthErr) {
        return jsonRes({ ok: false, error: firstAuthErr.message }, firstAuthErr.httpStatus);
      }
      if (!shelfRes && !nbRes) {
        return jsonRes({ ok: false, error: "暂无法连接微信读书检查更新" }, 502);
      }

      const updatedMap = new Map();
      let updatedNotesCount = 0;
      let updatedShelfCount = 0;
      let latestActivitySec = 0;

      const nbList = Array.isArray(nbRes?.books) ? nbRes.books : [];
      for (const nb of nbList) {
        const sortTs = Number(nb?.sort || 0);
        if (sortTs > latestActivitySec) latestActivitySec = sortTs;
        if (sortTs > sinceSec) {
          updatedNotesCount++;
          const bid = String(nb.bookId || "");
          const title = cleanInline(nb?.book?.title || bid);
          if (bid) {
            const prev = updatedMap.get(bid);
            if (!prev || sortTs > prev.ts) updatedMap.set(bid, { bookId: bid, title, ts: sortTs, kind: "note" });
          }
        }
      }

      const shelfBooks = Array.isArray(shelfRes?.books) ? shelfRes.books : [];
      for (const sb of shelfBooks) {
        const rTs = Number(sb?.readUpdateTime || 0);
        if (rTs > latestActivitySec) latestActivitySec = rTs;
        if (rTs > sinceSec) {
          updatedShelfCount++;
          const bid = String(sb.bookId || "");
          const title = cleanInline(sb.title || bid);
          if (bid) {
            const prev = updatedMap.get(bid);
            if (!prev || rTs > prev.ts) updatedMap.set(bid, { bookId: bid, title, ts: rTs, kind: prev ? "both" : "shelf" });
          }
        }
      }

      const sortedUpdated = Array.from(updatedMap.values()).sort((a, b) => b.ts - a.ts);
      return jsonRes({
        ok: true,
        hasNew: sortedUpdated.length > 0,
        newCount: sortedUpdated.length,
        updatedNotesCount,
        updatedShelfCount,
        sampleTitles: sortedUpdated.slice(0, 5).map((x) => x.title),
        books: sortedUpdated,
        latestActivitySec
      });
    }

    return jsonRes({ ok: false, error: "未知同步动作（支持 notebooks / book_sync / shelf / readdata / check）" }, 400);
  } catch (err) {
    const safeMsg = sanitizeSecretText(err && err.message ? err.message : String(err), auth.secrets);
    return jsonRes({ ok: false, error: safeMsg }, 500);
  }
}
