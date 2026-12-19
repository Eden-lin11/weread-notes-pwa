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
        body: bodyStr
      });
      if (res.status === 429 || res.status === 499 || res.status >= 500) {
        throw new Error(`微信读书网关限流或繁忙 (HTTP ${res.status})`);
      }
      if (res.status === 401 || res.status === 403) {
        throw new Error(`微信读书 API Key 无效或已过期 (HTTP ${res.status})`);
      }
      const data = await res.json();
      if (data && typeof data.errcode === "number" && data.errcode !== 0) {
        const safeErrMsg = sanitizeSecretText(data.errmsg || "未知错误", secrets);
        throw new Error(`微信读书接口返回错误 (${data.errcode}): ${safeErrMsg}`);
      }
      return data;
    } catch (err) {
      lastErr = new Error(sanitizeSecretText(err && err.message ? err.message : String(err), secrets));
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 450 * attempt));
      }
    }
  }
  throw lastErr || new Error("调用微信读书网关失败");
}

function resolveApiKeyAuth(request, env) {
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

  // 3. 服务端配置了 SYNC_TOKEN：必须校验通过且配置了 WEREAD_API_KEY 才回退服务端 Key
  if (!gotToken || gotToken !== expectedToken) {
    return {
      ok: false,
      status: 401,
      error: "未提供微信读书 API Key，且同步口令不正确，请检查设置",
      secrets
    };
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

  const auth = resolveApiKeyAuth(request, env || {});
  if (!auth.ok) {
    return jsonRes({ ok: false, error: sanitizeSecretText(auth.error, auth.secrets) }, auth.status);
  }

  try {
    const reqBody = await request.json();
    const { action } = reqBody || {};

    // Action 1: 拉取最近有笔记更新的书籍清单（支持按天数 / 全部历史 / 书名关键词过滤）
    if (action === "notebooks") {
      const daysRaw = reqBody.days;
      const days = (daysRaw === 0 || daysRaw === "0") ? 0 : Number(daysRaw || 30); // 0 表示拉取全部历史有笔记的书
      const keyword = String(reqBody.keyword || "").trim().toLowerCase();
      const maxPages = days === 0 ? 10 : (keyword ? 5 : 2);
      const cutoffSec = days > 0 ? Math.floor(Date.now() / 1000) - days * 86400 : 0;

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
        if (!keyword && cutoffSec > 0 && Number(lastSort || 0) < cutoffSec) break;
        if (res.hasMore !== 1) break;
      }

      const filtered = rawBooks
        .filter((nb) => {
          const b = nb.book || {};
          if (keyword) {
            const hay = `${b.title || ""} ${b.author || ""}`.toLowerCase();
            return hay.includes(keyword);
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

    // Action 2: 同步单本书的完整元数据 + 划线 + 想法（严格遵循 export_weread_notes.ps1 匹配口径）
    if (action === "book_sync") {
      const bookId = String(reqBody.bookId || "").trim();
      const nbMeta = reqBody.meta || {};
      if (!bookId) return jsonRes({ ok: false, error: "缺少 bookId" }, 400);

      // 并发拉取单书的 4 个核心接口（共 4 次子请求，远低于 50 次上限）
      const [readInfo, chapInfo, bmList, reviewRes] = await Promise.all([
        callWeReadGateway(auth.apiKey, { api_name: "/book/readinfo", bookId }, auth.secrets).catch(() => null),
        callWeReadGateway(auth.apiKey, { api_name: "/book/chapterinfo", bookId }, auth.secrets).catch(() => null),
        callWeReadGateway(auth.apiKey, { api_name: "/book/bookmarklist", bookId }, auth.secrets).catch(() => null),
        callWeReadGateway(auth.apiKey, { api_name: "/review/list/mine", bookid: bookId, count: 500, synckey: 0 }, auth.secrets).catch(() => null)
      ]);

      let revsAll = Array.isArray(reviewRes?.reviews) ? reviewRes.reviews : [];
      const totalRev = Number(reviewRes?.totalCount || revsAll.length);
      if (totalRev > revsAll.length) {
        const rev2 = await callWeReadGateway(auth.apiKey, {
          api_name: "/review/list/mine",
          bookid: bookId,
          count: totalRev + 100,
          synckey: 0
        }, auth.secrets).catch(() => null);
        if (Array.isArray(rev2?.reviews)) revsAll = rev2.reviews;
      }

      let wordCount = 0;
      if (Array.isArray(chapInfo?.chapters)) {
        for (const c of chapInfo.chapters) {
          wordCount += Number(c.wordCount || 0);
        }
      }
      const importedWords = wordCount > 0 ? Number((wordCount / 10000).toFixed(2)) : "";

      const rtSec = Number(readInfo?.readingTime || readInfo?.readDetail?.totalReadingTime || 0);
      const durationMins = Math.floor(rtSec / 60);
      const duration = formatDurationCn(rtSec);
      const finishDate = formatUnixDateCn(readInfo?.finishedDate);
      const startDate = formatUnixDateCn(readInfo?.readDetail?.beginReadingDate);
      const progressRaw = readInfo?.readingProgress ?? nbMeta.readingProgress ?? 0;
      const importedProgress = Number(progressRaw || 0);
      const isFinished = Boolean(finishDate) || Number(readInfo?.markedStatus) === 4 || importedProgress >= 100;

      const bmBook = bmList?.book || {};
      const title = cleanInline(nbMeta.title || bmBook.title || bookId);
      const author = cleanInline(nbMeta.author || bmBook.author || "");
      const coverUrl = String(nbMeta.coverUrl || bmBook.cover || "");
      const wereadUrl = String(nbMeta.wereadUrl || bmBook.readerLink || bmBook.deepLink || "");
      const isbn = String(nbMeta.isbn || bmBook.isbn || "");
      const category = cleanInline(nbMeta.category || "");

      const bookObj = {
        title,
        author,
        category,
        status: isFinished ? "读完" : "在读",
        duration,
        durationMins,
        startDate,
        finishDate,
        isbn,
        wereadUrl,
        coverUrl,
        importedWords,
        importedProgress: isFinished ? 100 : (importedProgress > 0 ? importedProgress : "")
      };

      const chapMap = new Map();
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

      const bms = Array.isArray(bmList?.updated) ? bmList.updated : [];
      const chapterReviews = [];
      const bookLevelReviews = [];
      for (const r of revsAll) {
        const rv = r?.review;
        if (!rv) continue;
        if (rv.type === 4 || !rv.chapterUid) bookLevelReviews.push(rv);
        else chapterReviews.push(rv);
      }

      const bmReviewMap = new Map();
      const standaloneReviews = [];
      for (const rv of chapterReviews) {
        const rvUid = String(rv.chapterUid);
        const rvRange = String(rv.range || "");
        const rvAbs = String(rv.abstract || "").trim();
        let matchedBm = null;
        for (const bm of bms) {
          if (String(bm.chapterUid) === rvUid) {
            if (rvRange && String(bm.range || "") === rvRange) { matchedBm = bm; break; }
            if (rvAbs && bm.markText && String(bm.markText).trim() === rvAbs) { matchedBm = bm; break; }
          }
        }
        if (matchedBm) {
          const bmId = String(matchedBm.bookmarkId);
          if (!bmReviewMap.has(bmId)) bmReviewMap.set(bmId, []);
          bmReviewMap.get(bmId).push(rv);
        } else {
          standaloneReviews.push(rv);
        }
      }

      const notesOut = [];
      for (const bm of bms) {
        const quote = String(bm.markText || "").trim();
        if (!quote) continue;
        const bmId = String(bm.bookmarkId);
        const chap = chapMap.get(String(bm.chapterUid))?.title || "";
        const linkedRevs = bmReviewMap.get(bmId) || [];
        const thought = linkedRevs
          .map((rv) => String(rv.content || "").trim())
          .filter(Boolean)
          .join("\n");
        const createdAt = formatUnixDateCn(bm.createTime) || formatUnixDateCn(Date.now() / 1000);
        notesOut.push({
          id: `wr_api_${bookId}_bm_${bmId}`,
          book: title,
          chapter: chap,
          quote,
          thought,
          createdAt,
          updatedAt: createdAt
        });
      }

      for (const rv of standaloneReviews) {
        const quote = String(rv.abstract || "").trim() || String(rv.content || "").trim();
        const thought = rv.abstract ? String(rv.content || "").trim() : "";
        if (!quote) continue;
        const chap = chapMap.get(String(rv.chapterUid))?.title || cleanInline(rv.chapterName || "");
        const rvId = String(rv.reviewId || `${rv.chapterUid}_${rv.createTime || Math.random()}`);
        const createdAt = formatUnixDateCn(rv.createTime) || formatUnixDateCn(Date.now() / 1000);
        notesOut.push({
          id: `wr_api_${bookId}_rv_${rvId}`,
          book: title,
          chapter: chap,
          quote,
          thought,
          createdAt,
          updatedAt: createdAt
        });
      }

      const bookReviewText = bookLevelReviews
        .map((rv) => String(rv.content || "").trim())
        .filter(Boolean)
        .join("\n\n");

      return jsonRes({
        ok: true,
        book: bookObj,
        notes: notesOut,
        bookReviewText
      });
    }

    return jsonRes({ ok: false, error: "未知同步动作（支持 notebooks / book_sync）" }, 400);
  } catch (err) {
    const safeMsg = sanitizeSecretText(err && err.message ? err.message : String(err), auth.secrets);
    return jsonRes({ ok: false, error: safeMsg }, 500);
  }
}
