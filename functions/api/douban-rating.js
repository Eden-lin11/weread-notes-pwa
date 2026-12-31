// Cloudflare Pages Function: /api/douban-rating
// 尽力自动查询豆瓣图书评分（严格 ISBN 优先，无 ISBN 或 ISBN 确认查无时才按书名兜底）
// 严禁绕过验证码或反爬校验：遇到 403/418/429/验证页立即返回 status="blocked" 交由前端无缝回退至打开豆瓣。

const STANDARD_HEADERS = {
  "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1",
  "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8"
};

function jsonRes(data, status = 200, cacheSeconds = 0) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": cacheSeconds > 0 ? `public, max-age=${cacheSeconds}` : "no-store"
    }
  });
}

export function normalizeIsbn(raw) {
  const cleaned = String(raw || "").toUpperCase().replace(/[^0-9X]/g, "");
  if (/^\d{13}$/.test(cleaned)) return cleaned;
  if (/^\d{9}[\dX]$/.test(cleaned)) return cleaned;
  return "";
}

export function cleanBookTitle(raw) {
  let s = String(raw || "").trim();
  if (!s) return "";
  s = s.replace(/[（(【\[][^）)】\]]*[）)】\]]/g, " ");
  s = s.replace(/[：:｜|——\-—].*$/, "");
  s = s.replace(/\s+/g, " ").trim();
  return s || String(raw || "").trim();
}

function normCompare(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/[\s·•・\.\-_—,:：;；!！?？'"“”‘’《》【】\[\]（）()]/g, "");
}

export function isBlockedResponse(status, url = "", bodyText = "") {
  if (status === 403 || status === 418 || status === 429) return true;
  const u = String(url || "").toLowerCase();
  if (u.includes("sec.douban.com") || u.includes("accounts.douban.com/passport/login")) return true;
  const b = String(bodyText || "");
  if (
    b.includes("sec.douban.com") ||
    b.includes("检测到有异常请求") ||
    b.includes("禁止访问") ||
    b.includes("豆瓣 - 登录")
  ) {
    return true;
  }
  return false;
}

async function fetchWithTimeout(url, init = {}, timeoutMs = 6000) {
  return fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
}

export function extractSubjectIdFromUrl(url) {
  const m = String(url || "").match(/\/subject\/(\d+)/);
  return m ? m[1] : "";
}

export function pickBestCandidate(items, title, author = "") {
  if (!Array.isArray(items) || !items.length) return null;
  const bookItems = items.filter((it) => {
    if (!it || typeof it !== "object") return false;
    const isBookType = !it.type || it.type === "b" || it.type === "book";
    const id = String(it.id || extractSubjectIdFromUrl(it.url) || "").trim();
    return isBookType && /^\d+$/.test(id);
  });
  if (!bookItems.length) return null;

  const targetTitle = normCompare(cleanBookTitle(title));
  const rawTargetTitle = normCompare(title);
  const targetAuthor = normCompare(author);

  let best = null;
  let bestScore = -1;

  bookItems.forEach((it, idx) => {
    const itTitle = normCompare(cleanBookTitle(it.title || ""));
    const itRawTitle = normCompare(it.title || "");
    const itAuthor = normCompare(it.author_name || "");
    let score = Math.max(0, 10 - idx);

    if (targetTitle && (itTitle === targetTitle || itRawTitle === rawTargetTitle)) {
      score += 100;
    } else if (targetTitle && (itTitle.includes(targetTitle) || targetTitle.includes(itTitle))) {
      score += 55;
    }

    if (targetAuthor && itAuthor) {
      if (itAuthor === targetAuthor || itAuthor.includes(targetAuthor) || targetAuthor.includes(itAuthor)) {
        score += 45;
      }
    }

    if (score > bestScore) {
      bestScore = score;
      best = it;
    }
  });

  return best;
}

export function parseSubjectHtmlRating(html, subjectId, fallbackMeta = {}) {
  const text = String(html || "");
  let ratingNum = NaN;
  let ratingCount = 0;
  let matchedTitle = fallbackMeta.title || "";
  let matchedAuthor = fallbackMeta.author || "";
  let matchedPublisher = fallbackMeta.publisher || "";
  let year = fallbackMeta.year || "";

  // 1. 优先解析 JSON-LD 结构化数据
  const ldMatches = text.match(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi) || [];
  for (const block of ldMatches) {
    const inner = block.replace(/^<script[^>]*>/i, "").replace(/<\/script>$/i, "").trim();
    try {
      const obj = JSON.parse(inner);
      if (obj && typeof obj === "object") {
        if (!matchedTitle && obj.name) matchedTitle = String(obj.name).trim();
        if (!matchedAuthor && obj.author) {
          if (Array.isArray(obj.author)) {
            matchedAuthor = obj.author.map((a) => (typeof a === "string" ? a : a?.name || "")).filter(Boolean).join(" / ");
          } else if (typeof obj.author === "string") {
            matchedAuthor = obj.author.trim();
          } else if (obj.author.name) {
            matchedAuthor = String(obj.author.name).trim();
          }
        }
        if (!matchedPublisher && obj.publisher) {
          if (Array.isArray(obj.publisher)) {
            matchedPublisher = obj.publisher.map((p) => (typeof p === "string" ? p : p?.name || "")).filter(Boolean).join(" / ");
          } else if (typeof obj.publisher === "string") {
            matchedPublisher = obj.publisher.trim();
          } else if (obj.publisher.name) {
            matchedPublisher = String(obj.publisher.name).trim();
          }
        }
        if (obj.aggregateRating) {
          const rv = parseFloat(obj.aggregateRating.ratingValue);
          const rc = parseInt(obj.aggregateRating.ratingCount, 10);
          if (!isNaN(rv) && rv > 0 && rv <= 10) ratingNum = rv;
          if (!isNaN(rc) && rc >= 0) ratingCount = rc;
        }
      }
    } catch (_) {}
  }

  // 2. 兜底解析页面经典评分节点与出版社信息
  if (isNaN(ratingNum)) {
    const mScore = text.match(/class=["'][^"']*rating_num[^"']*["'][^>]*>\s*([0-9]+(?:\.[0-9]+)?)\s*</i);
    if (mScore) {
      const rv = parseFloat(mScore[1]);
      if (!isNaN(rv) && rv > 0 && rv <= 10) ratingNum = rv;
    }
  }
  if (!ratingCount) {
    const mCount = text.match(/property=["']v:votes["'][^>]*>\s*(\d+)\s*</i) || text.match(/(\d+)\s*人评价/);
    if (mCount) ratingCount = parseInt(mCount[1], 10) || 0;
  }
  if (!matchedTitle) {
    const mTitle = text.match(/<title>\s*([^<]+?)\s*\(豆瓣\)\s*<\/title>/i);
    if (mTitle) matchedTitle = mTitle[1].trim();
  }
  if (!matchedPublisher) {
    const mPub = text.match(/出版社\s*[:：]\s*<\/span>\s*(?:<a[^>]*>)?\s*([^<\r\n]+?)\s*(?:<\/a>)?\s*(?:<br|<\/)/i)
      || text.match(/出版社\s*[:：]\s*([^\r\n<]{2,40})/);
    if (mPub) matchedPublisher = mPub[1].replace(/&nbsp;/gi, " ").trim();
  }

  const explicitlyNoRating =
    text.includes("评价人数不足") ||
    text.includes("目前无人评价") ||
    text.includes("暂无评分");

  const url = `https://book.douban.com/subject/${subjectId}/`;

  if (!isNaN(ratingNum) && ratingNum > 0 && ratingNum <= 10) {
    return {
      ok: true,
      status: "matched",
      rating: ratingNum.toFixed(1),
      ratingCount,
      matchedTitle,
      matchedAuthor,
      matchedPublisher,
      year,
      url
    };
  }

  if (explicitlyNoRating || text.includes("rating_self")) {
    return {
      ok: true,
      status: "no_rating",
      rating: "",
      ratingCount,
      matchedTitle,
      matchedAuthor,
      matchedPublisher,
      year,
      url
    };
  }

  return null;
}

export function parseRexxarBookRating(data, subjectId, fallbackMeta = {}) {
  if (!data || typeof data !== "object" || data.code) return null;
  const matchedTitle = String(data.title || fallbackMeta.title || "").trim();
  const matchedAuthor = Array.isArray(data.author)
    ? data.author.map((a) => String(a || "").trim()).filter(Boolean).join(" / ")
    : String(data.author || fallbackMeta.author || "").trim();
  const pressRaw = data.press ?? data.publisher ?? "";
  const matchedPublisher = Array.isArray(pressRaw)
    ? pressRaw.map((p) => String(p || "").trim()).filter(Boolean).join(" / ")
    : String(pressRaw || fallbackMeta.publisher || "").trim();
  const year = String(
    (Array.isArray(data.pubdate) ? data.pubdate[0] : data.pubdate) || fallbackMeta.year || ""
  ).trim();
  const rawUrl = String(data.url || "");
  const url = /^https:\/\/(book|m)\.douban\.com\//.test(rawUrl)
    ? rawUrl
    : `https://book.douban.com/subject/${subjectId}/`;
  const r = data.rating || {};
  const rv = parseFloat(r.value);
  const rc = parseInt(r.count, 10) || 0;

  if (!isNaN(rv) && rv > 0 && rv <= 10) {
    return {
      ok: true,
      status: "matched",
      rating: rv.toFixed(1),
      ratingCount: rc,
      matchedTitle,
      matchedAuthor,
      matchedPublisher,
      year,
      url
    };
  }

  if (data.null_rating_reason || r.value === 0 || r.count === 0) {
    return {
      ok: true,
      status: "no_rating",
      rating: "",
      ratingCount: rc,
      matchedTitle,
      matchedAuthor,
      matchedPublisher,
      year,
      url
    };
  }

  return null;
}

async function querySuggest(q) {
  const url = `https://book.douban.com/j/subject_suggest?q=${encodeURIComponent(q)}`;
  const res = await fetchWithTimeout(url, {
    headers: {
      ...STANDARD_HEADERS,
      "Accept": "application/json, text/plain, */*",
      "Referer": "https://book.douban.com/"
    }
  });
  const text = await res.text();
  if (isBlockedResponse(res.status, res.url, text)) {
    return { status: "blocked", items: [] };
  }
  if (!res.ok) {
    return { status: "error", items: [] };
  }
  try {
    const arr = JSON.parse(text);
    return { status: "ok", items: Array.isArray(arr) ? arr : [] };
  } catch (_) {
    return { status: "blocked", items: [] };
  }
}

async function probeIsbnDirect(isbn) {
  const url = `https://book.douban.com/isbn/${encodeURIComponent(isbn)}/`;
  const res = await fetchWithTimeout(url, {
    redirect: "manual",
    headers: {
      ...STANDARD_HEADERS,
      "Accept": "text/html,application/xhtml+xml,*/*;q=0.8",
      "Referer": "https://book.douban.com/"
    }
  });

  if (res.status >= 300 && res.status < 400) {
    const loc = res.headers.get("location") || "";
    if (isBlockedResponse(200, loc, "")) return { status: "blocked" };
    const sid = extractSubjectIdFromUrl(loc);
    if (sid) return { status: "found", subjectId: sid };
    return { status: "not_found" };
  }

  if (res.status === 404) return { status: "not_found" };
  const text = await res.text();
  if (isBlockedResponse(res.status, res.url, text)) return { status: "blocked" };
  const sid = extractSubjectIdFromUrl(res.url);
  if (sid) {
    const parsed = parseSubjectHtmlRating(text, sid, {});
    if (parsed) return { status: "parsed", result: parsed };
    return { status: "found", subjectId: sid };
  }
  return { status: "not_found" };
}

async function fetchSubjectRating(subjectId, fallbackMeta = {}) {
  // 1. 优先尝试移动端 Rexxar JSON 接口（响应轻、结构清晰）
  try {
    const rxUrl = `https://m.douban.com/rexxar/api/v2/book/${encodeURIComponent(subjectId)}`;
    const rxRes = await fetchWithTimeout(rxUrl, {
      headers: {
        ...STANDARD_HEADERS,
        "Accept": "application/json",
        "Referer": `https://m.douban.com/book/subject/${subjectId}/`
      }
    });
    if (isBlockedResponse(rxRes.status, rxRes.url, "")) {
      return { ok: false, status: "blocked", reason: "豆瓣暂限制云端自动查询" };
    }
    if (rxRes.ok) {
      const data = await rxRes.json().catch(() => null);
      const parsed = parseRexxarBookRating(data, subjectId, fallbackMeta);
      if (parsed) return parsed;
    }
  } catch (_) {}

  // 2. 回退读取公开书籍详情页 HTML（解析 JSON-LD 与经典评分节点）
  try {
    const pageUrl = `https://book.douban.com/subject/${encodeURIComponent(subjectId)}/`;
    const pageRes = await fetchWithTimeout(pageUrl, {
      headers: {
        ...STANDARD_HEADERS,
        "Accept": "text/html,application/xhtml+xml,*/*;q=0.8",
        "Referer": "https://book.douban.com/"
      }
    });
    const html = await pageRes.text();
    if (isBlockedResponse(pageRes.status, pageRes.url, html)) {
      return { ok: false, status: "blocked", reason: "豆瓣暂限制云端自动查询" };
    }
    if (pageRes.ok) {
      const parsed = parseSubjectHtmlRating(html, subjectId, fallbackMeta);
      if (parsed) return parsed;
    }
  } catch (_) {}

  return { ok: false, status: "blocked", reason: "豆瓣暂限制云端自动查询" };
}

export async function onRequestGet(context) {
  try {
    const reqUrl = new URL(context.request.url);
    // 轻量同源防护：拒绝非本站来源网页盗刷豆瓣查询接口（直访或同源页面正常放行）
    const reqOrigin = (context.request.headers.get("Origin") || "").trim();
    const reqReferer = (context.request.headers.get("Referer") || "").trim();
    if (reqOrigin && reqOrigin !== reqUrl.origin) {
      return jsonRes({ ok: false, status: "forbidden", reason: "拒绝跨站调用" }, 403, 0);
    }
    if (!reqOrigin && reqReferer) {
      try {
        if (new URL(reqReferer).origin !== reqUrl.origin) {
          return jsonRes({ ok: false, status: "forbidden", reason: "拒绝跨站调用" }, 403, 0);
        }
      } catch {}
    }
    const rawTitle = (reqUrl.searchParams.get("title") || "").trim().slice(0, 120);
    const rawAuthor = (reqUrl.searchParams.get("author") || "").trim().slice(0, 120);
    const rawIsbn = (reqUrl.searchParams.get("isbn") || "").trim().slice(0, 32);

    const isbn = normalizeIsbn(rawIsbn);
    const cleanedTitle = cleanBookTitle(rawTitle);

    if (!isbn && !cleanedTitle) {
      return jsonRes({ ok: false, status: "bad_request", reason: "缺少书名或 ISBN" }, 400, 0);
    }

    let subjectId = "";
    let fallbackMeta = {};
    let matchedBy = "";
    let isbnNotFound = false;

    // 第一阶段：严格 ISBN 优先
    if (isbn) {
      const sRes = await querySuggest(isbn);
      if (sRes.status === "blocked") {
        return jsonRes({
          ok: false,
          status: "blocked",
          usedIsbn: true,
          isbnNotFound: false,
          reason: "豆瓣暂限制云端自动查询"
        }, 200, 0);
      }
      const cand = pickBestCandidate(sRes.items, rawTitle, rawAuthor);
      if (cand) {
        subjectId = String(cand.id || extractSubjectIdFromUrl(cand.url));
        fallbackMeta = {
          title: cand.title || "",
          author: cand.author_name || "",
          year: cand.year || ""
        };
        matchedBy = "isbn";
      } else {
        // suggest 未命中时再探测豆瓣 /isbn/<isbn>/ 规范路径
        const probe = await probeIsbnDirect(isbn);
        if (probe.status === "blocked") {
          return jsonRes({
            ok: false,
            status: "blocked",
            usedIsbn: true,
            isbnNotFound: false,
            reason: "豆瓣暂限制云端自动查询"
          }, 200, 0);
        }
        if (probe.status === "parsed" && probe.result) {
          return jsonRes({
            ...probe.result,
            matchedBy: "isbn",
            isbnNotFound: false
          }, 200, 86400);
        }
        if (probe.status === "found" && probe.subjectId) {
          subjectId = probe.subjectId;
          matchedBy = "isbn";
        } else if (sRes.status === "ok") {
          // 仅在 suggest 正常返回且直探也未命中时，才判定 ISBN 查无条目并降级书名查询
          isbnNotFound = true;
        }
      }
    }

    // 第二阶段：仅在无 ISBN 或 ISBN 确认查无时，才按书名兜底查询（网络异常不误降级）
    if (!subjectId && cleanedTitle && (!isbn || isbnNotFound)) {
      const tRes = await querySuggest(cleanedTitle);
      if (tRes.status === "blocked") {
        return jsonRes({
          ok: false,
          status: "blocked",
          usedIsbn: false,
          isbnNotFound,
          reason: "豆瓣暂限制云端自动查询"
        }, 200, 0);
      }
      const cand = pickBestCandidate(tRes.items, rawTitle, rawAuthor);
      if (cand) {
        subjectId = String(cand.id || extractSubjectIdFromUrl(cand.url));
        fallbackMeta = {
          title: cand.title || "",
          author: cand.author_name || "",
          year: cand.year || ""
        };
        matchedBy = "title";
      }
    }

    if (!subjectId) {
      return jsonRes({
        ok: false,
        status: "not_found",
        isbnNotFound,
        reason: isbn ? "按 ISBN 与书名均未匹配到豆瓣条目" : "未匹配到豆瓣条目"
      }, 200, 0);
    }

    const detail = await fetchSubjectRating(subjectId, fallbackMeta);
    if (!detail || !detail.ok) {
      return jsonRes({
        ok: false,
        status: detail?.status || "blocked",
        isbnNotFound,
        matchedBy,
        reason: detail?.reason || "豆瓣暂限制云端自动查询"
      }, 200, 0);
    }

    return jsonRes({
      ...detail,
      matchedBy,
      isbnNotFound
    }, 200, 86400);
  } catch (err) {
    return jsonRes({
      ok: false,
      status: "error",
      isbnNotFound: false,
      reason: "查询豆瓣超时或网络异常"
    }, 200, 0);
  }
}
