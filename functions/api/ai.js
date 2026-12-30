// Cloudflare Pages Function: POST /api/ai
// 仅限配置了服务端 Secret `AI_ACCESS_KEY` 的本人使用，通过 Workers AI (env.AI) 做按需点击语义匹配。
// 安全机制：常量时间口令校验 + KV 防爆破锁定（15分钟最多8次失败）+ 每日调用次数软上限保护免费 Neurons 额度。

const DEFAULT_DAILY_LIMIT = 120;
const FAIL_WINDOW_SECONDS = 15 * 60;
const MAX_FAIL_ATTEMPTS = 8;
const DEFAULT_MODELS = [
  "@cf/google/gemma-4-26b-a4b-it",
  "@cf/zai-org/glm-4.7-flash"
];

function jsonRes(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });
}

// 常量时间比对，避免口令长度或逐字时序泄露
function timingSafeEqualStr(a, b) {
  const s1 = String(a || "");
  const s2 = String(b || "");
  const maxLen = Math.max(s1.length, s2.length);
  let diff = s1.length ^ s2.length;
  for (let i = 0; i < maxLen; i++) {
    diff |= (s1.charCodeAt(i) || 0) ^ (s2.charCodeAt(i) || 0);
  }
  return diff === 0;
}

function getTodayUtcKey() {
  return new Date().toISOString().slice(0, 10);
}

function getClientIp(request) {
  return (
    request.headers.get("CF-Connecting-IP") ||
    request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ||
    "unknown"
  );
}

function extractBearerToken(request) {
  const auth = request.headers.get("Authorization") || "";
  const m = auth.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : "";
}

function trimStr(val, maxLen) {
  return String(val || "").replace(/\s+/g, " ").trim().slice(0, maxLen);
}

function extractTextFromAiResult(res) {
  if (!res) return "";
  if (typeof res === "string") return res;
  if (typeof res.response === "string") return res.response;
  if (res.response && typeof res.response === "object") return JSON.stringify(res.response);
  const choice = Array.isArray(res.choices) ? res.choices[0] : null;
  if (choice && choice.message && typeof choice.message.content === "string") {
    return choice.message.content;
  }
  if (typeof res.result?.response === "string") return res.result.response;
  return "";
}

function parseJsonFromModelText(rawText) {
  let clean = String(rawText || "")
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/```(?:json)?/gi, "")
    .replace(/```/g, "")
    .trim();
  const firstBrace = clean.indexOf("{");
  const lastBrace = clean.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    clean = clean.slice(firstBrace, lastBrace + 1);
  }
  return JSON.parse(clean);
}

function buildPrompts(mode, source, candidates) {
  if (mode === "editor_zettels") {
    const sys = [
      "你是卢曼卡片盒（Zettelkasten）与思维罗盘专家。",
      "任务：从候选永久卡中，挑出与「当前卡片」真正有深层思想联系的卡片（最多 6 张，宁缺毋滥；没有真正联系就返回空数组）。",
      "必须严格只输出一个 JSON 对象，不要有任何解释或多余文字，格式为：",
      '{"matches":[{"id":"候选id","dir":"N|S|W|E","reason":"15到26字中文，具体说明为何相关","score":85}]}',
      "dir 含义（站在当前卡视角指向候选卡）：",
      "- N：⬆️ 溯源（候选卡是当前卡的底层原理、前置假设、母概念或名词定义）",
      "- S：⬇️ 延伸（候选卡是当前卡的具体案例、推论结果或行动落地）",
      "- W：⬅️ 类比（不同书或跨领域的相似底层模型、共鸣或近义辨析）",
      "- E：➡️ 碰撞（反面观点、失效边界、适用条件限定或观点张力）",
      "score 为 60~99 的整数，按相关度从高到低排序。id 必须严格来自候选列表。"
    ].join("\n");

    const srcLines = [
      `【当前卡片】`,
      `标题：${trimStr(source.title, 100) || "（未填）"}`,
      `正文：${trimStr(source.body, 360) || "（未填）"}`,
      source.book ? `来源书：${trimStr(source.book, 60)}` : "",
      Array.isArray(source.tags) && source.tags.length ? `标签：${source.tags.slice(0, 5).join("、")}` : ""
    ].filter(Boolean).join("\n");

    const candLines = candidates.map((c, idx) =>
      `${idx + 1}. id="${c.id}" | #${trimStr(c.code, 16)} ${c.kind === "concept" ? "[概念]" : "[观点]"} ${trimStr(c.title, 64)} | ${trimStr(c.body, 110)}${c.book ? ` | 《${trimStr(c.book, 32)}》` : ""}`
    ).join("\n");

    return { sys, user: `${srcLines}\n\n【候选永久卡（共 ${candidates.length} 张）】\n${candLines}` };
  }

  if (mode === "editor_notes") {
    const sys = [
      "你是卢曼卡片盒知识整理顾问。",
      "任务：从候选原书书摘中，挑出最能支撑、反驳或启发「当前永久卡」的书摘（最多 6 条，宁缺毋滥）。",
      "必须严格只输出一个 JSON 对象，不要有任何多余文字，格式为：",
      '{"matches":[{"id":"候选id","rel":"EVIDENCE|CRITIQUE|SPARK","reason":"15到26字中文，具体说明这段书摘如何作用到当前卡","score":85}]}',
      "rel 含义：",
      "- EVIDENCE：📊 论据（事实、案例或观点支撑当前卡）",
      "- CRITIQUE：⚡ 批判（与当前卡构成反例、限定边界或可做商榷靶子）",
      "- SPARK：💡 灵感（跨书启发或联想引子）",
      "score 为 60~99 的整数，id 必须严格来自候选列表。"
    ].join("\n");

    const srcLines = [
      `【当前永久卡】`,
      `标题：${trimStr(source.title, 100) || "（未填）"}`,
      `正文：${trimStr(source.body, 360) || "（未填）"}`,
      Array.isArray(source.tags) && source.tags.length ? `标签：${source.tags.slice(0, 5).join("、")}` : ""
    ].filter(Boolean).join("\n");

    const candLines = candidates.map((n, idx) =>
      `${idx + 1}. id="${n.id}" | 《${trimStr(n.book, 36)}》 | 划线：${trimStr(n.quote, 120)}${n.thought ? ` | 想法：${trimStr(n.thought, 70)}` : ""}`
    ).join("\n");

    return { sys, user: `${srcLines}\n\n【候选书摘（共 ${candidates.length} 条）】\n${candLines}` };
  }

  // attach_note：给定一条书摘，推荐最适合挂入的已有永久卡 + 书摘三标签关系
  const sys = [
    "你是卢曼卡片盒知识整理顾问。",
    "任务：读懂「当前原书书摘与想法」，从候选永久卡中挑出最适合把这条书摘挂进去的已有永久卡（最多 6 张，宁缺毋滥）。",
    "必须严格只输出一个 JSON 对象，不要有任何多余文字，格式为：",
    '{"matches":[{"id":"候选id","rel":"EVIDENCE|CRITIQUE|SPARK","reason":"15到26字中文，说明为什么适合挂进这张卡","score":85}]}',
    "rel 含义：",
    "- EVIDENCE：📊 论据（支撑该永久卡的案例/事实）",
    "- CRITIQUE：⚡ 批判（作为反例/边界补充或商榷靶子）",
    "- SPARK：💡 灵感（借题发挥或跨界联想）",
    "score 为 60~99 的整数，id 必须严格来自候选列表。"
  ].join("\n");

  const srcLines = [
    `【当前书摘】`,
    source.book ? `书名：《${trimStr(source.book, 60)}》` : "",
    `划线：${trimStr(source.quote, 280) || "（无）"}`,
    source.thought ? `当时想法：${trimStr(source.thought, 180)}` : "",
    source.extra ? `整理备注：${trimStr(source.extra, 140)}` : ""
  ].filter(Boolean).join("\n");

  const candLines = candidates.map((c, idx) =>
    `${idx + 1}. id="${c.id}" | #${trimStr(c.code, 16)} ${c.kind === "concept" ? "[概念]" : "[观点]"} ${trimStr(c.title, 64)} | ${trimStr(c.body, 110)}`
  ).join("\n");

  return { sys, user: `${srcLines}\n\n【候选永久卡（共 ${candidates.length} 张）】\n${candLines}` };
}

function sanitizeMatches(mode, parsed, validIds) {
  const rawList = Array.isArray(parsed?.matches) ? parsed.matches : [];
  const seen = new Set();
  const out = [];
  for (const item of rawList) {
    if (!item || typeof item !== "object") continue;
    const id = String(item.id || "").trim();
    if (!id || !validIds.has(id) || seen.has(id)) continue;
    seen.add(id);
    const score = Math.max(50, Math.min(99, Math.round(Number(item.score) || 78)));
    const reason = trimStr(item.reason, 48);
    if (mode === "editor_zettels") {
      const rawDir = String(item.dir || "W").trim().toUpperCase();
      const dir = ["N", "S", "W", "E"].includes(rawDir) ? rawDir : "W";
      out.push({ id, dir, reason: reason || "语义内核相通", score });
    } else {
      const rawRel = String(item.rel || "EVIDENCE").trim().toUpperCase();
      const rel = ["EVIDENCE", "CRITIQUE", "SPARK"].includes(rawRel) ? rawRel : "EVIDENCE";
      out.push({ id, rel, reason: reason || "与当前主题语义高度契合", score });
    }
    if (out.length >= 6) break;
  }
  out.sort((a, b) => b.score - a.score);
  return out;
}

export async function onRequest(context) {
  const { request, env } = context;

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204 });
  }
  if (request.method !== "POST") {
    return jsonRes({ ok: false, error: "仅支持 POST 请求" }, 405);
  }

  const accessKey = env && env.AI_ACCESS_KEY ? String(env.AI_ACCESS_KEY).trim() : "";
  if (!accessKey) {
    return jsonRes({
      ok: false,
      code: "NOT_CONFIGURED",
      error: "服务端尚未配置 AI_ACCESS_KEY 环境变量，请先在 Cloudflare Pages 后台添加 Secret 后再试。"
    }, 503);
  }

  const kv = env && env.FEEDBACK_KV;
  const clientIp = getClientIp(request);
  const failKey = `ai:fail:${clientIp}`;

  // 1. 检查该 IP 是否触发口令防爆破锁定
  if (kv) {
    try {
      const failCount = Number(await kv.get(failKey) || 0);
      if (failCount >= MAX_FAIL_ATTEMPTS) {
        return jsonRes({
          ok: false,
          code: "LOCKED",
          error: "口令连续错误次数过多，已临时锁定 15 分钟。"
        }, 429);
      }
    } catch {}
  }

  // 2. 校验专属口令
  const token = extractBearerToken(request);
  if (!token || !timingSafeEqualStr(token, accessKey)) {
    if (kv) {
      try {
        const nextFail = Number(await kv.get(failKey) || 0) + 1;
        await kv.put(failKey, String(nextFail), { expirationTtl: FAIL_WINDOW_SECONDS });
      } catch {}
    }
    return jsonRes({
      ok: false,
      code: "UNAUTHORIZED",
      error: "专属口令无效，已拒绝访问（未消耗任何 AI 额度）。"
    }, 401);
  }

  // 验证通过：清理失败计数
  if (kv) {
    try { await kv.delete(failKey); } catch {}
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonRes({ ok: false, error: "请求体不是合法的 JSON" }, 400);
  }

  const action = String(body?.action || "match").trim();
  const dailyLimit = Math.max(10, Number(env?.AI_DAILY_LIMIT || DEFAULT_DAILY_LIMIT));
  const usageKey = `ai:usage:${getTodayUtcKey()}`;
  let usedToday = 0;
  if (kv) {
    try { usedToday = Number(await kv.get(usageKey) || 0); } catch {}
  }

  const modelCandidates = [
    env?.CF_AI_MODEL ? String(env.CF_AI_MODEL).trim() : "",
    ...DEFAULT_MODELS
  ].filter((m, idx, arr) => m && arr.indexOf(m) === idx);

  // 3. 连通性测试（零推理消耗）
  if (action === "ping") {
    const hasAiBinding = Boolean(env && env.AI && typeof env.AI.run === "function");
    return jsonRes({
      ok: true,
      bindingReady: hasAiBinding,
      model: modelCandidates[0],
      usedToday,
      dailyLimit,
      message: hasAiBinding
        ? `验证通过 · Workers AI 已就绪（今日已用 ${usedToday}/${dailyLimit} 次）`
        : "口令验证通过，但 Cloudflare Pages 尚未绑定 Workers AI（变量名需为 AI）"
    }, 200);
  }

  if (action !== "match") {
    return jsonRes({ ok: false, error: `不支持的操作类型：${action}` }, 400);
  }

  if (!env || !env.AI || typeof env.AI.run !== "function") {
    return jsonRes({
      ok: false,
      code: "NO_AI_BINDING",
      error: "服务端未绑定 Workers AI（请确认 wrangler.toml 已包含 [ai] binding = \"AI\" 并在 Pages 后台生效）。"
    }, 503);
  }

  if (usedToday >= dailyLimit) {
    return jsonRes({
      ok: false,
      code: "DAILY_LIMIT",
      error: `今日云端 AI 软上限已达 ${dailyLimit} 次（保护免费 Neurons 额度），UTC 次日 00:00 自动重置。`
    }, 429);
  }

  const mode = String(body?.mode || "").trim();
  if (!["editor_zettels", "editor_notes", "attach_note"].includes(mode)) {
    return jsonRes({ ok: false, error: "无效的匹配模式" }, 400);
  }

  const source = body?.source && typeof body.source === "object" ? body.source : null;
  const maxCand = mode === "editor_notes" ? 30 : 40;
  const rawCandidates = Array.isArray(body?.candidates) ? body.candidates.slice(0, maxCand) : [];
  const candidates = rawCandidates
    .filter((c) => c && typeof c === "object" && String(c.id || "").trim())
    .map((c) => ({ ...c, id: String(c.id).trim() }));

  if (!source || !candidates.length) {
    return jsonRes({ ok: true, matches: [], model: modelCandidates[0], usedToday, dailyLimit }, 200);
  }

  const validIds = new Set(candidates.map((c) => c.id));
  const { sys, user } = buildPrompts(mode, source, candidates);
  const startedAt = Date.now();
  let lastErrMsg = "";

  for (const modelId of modelCandidates) {
    try {
      const aiRes = await env.AI.run(modelId, {
        messages: [
          { role: "system", content: sys },
          { role: "user", content: user }
        ],
        max_tokens: 720,
        temperature: 0.2,
        chat_template_kwargs: { enable_thinking: false }
      });

      const rawText = extractTextFromAiResult(aiRes);
      if (!rawText) throw new Error("模型返回为空");
      const parsed = parseJsonFromModelText(rawText);
      const matches = sanitizeMatches(mode, parsed, validIds);

      // 计入当日调用次数
      const nextUsed = usedToday + 1;
      if (kv) {
        try {
          await kv.put(usageKey, String(nextUsed), { expirationTtl: 48 * 60 * 60 });
        } catch {}
      }

      return jsonRes({
        ok: true,
        mode,
        model: modelId,
        elapsedMs: Date.now() - startedAt,
        usedToday: nextUsed,
        dailyLimit,
        matches
      }, 200);
    } catch (err) {
      lastErrMsg = err && err.message ? err.message : String(err || "未知推理错误");
    }
  }

  return jsonRes({
    ok: false,
    code: "INFERENCE_FAILED",
    error: `Cloudflare Workers AI 推理失败：${lastErrMsg}`
  }, 502);
}
