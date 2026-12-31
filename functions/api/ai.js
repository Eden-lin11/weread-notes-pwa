// Cloudflare Pages Function: POST /api/ai
// 仅限配置了服务端 Secret `AI_ACCESS_KEY` 的本人使用。
// 双云免费算力接力池：Cloudflare Workers AI (env.AI) + Google AI Studio (env.GEMINI_API_KEY) 共 8 个免费模型自动降级。
// 支持：ping（零消耗检测）、match（4 处实时点击语义匹配）、batch（5 项离线增量预标注）。

const DEFAULT_DAILY_LIMIT = 500;
const FAIL_WINDOW_SECONDS = 15 * 60;
const MAX_FAIL_ATTEMPTS = 8;

const CF_MODELS = [
  "@cf/google/gemma-4-26b-a4b-it",
  "@cf/zai-org/glm-4.7-flash"
];

// Google AI Studio 2026-12 免费层实核模型池（各自独立 RPD 配额池）
// 将原生 JSON + 极速响应的 Flash-Lite / Flash 排在前面，避免每次先在较慢的 Gemma 上浪费时间
const GEMINI_QUALITY_MODELS = [
  "gemini-3.8-flash",
  "gemini-4-hydrogen",
  "gemini-3.6-flash",
  "gemini-3.5-flash-lite",
  "gemma-4-26b-a4b-it",
  "gemma-4-31b-it"
];

const GEMINI_BATCH_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-3.8-flash",
  "gemini-3.6-flash",
  "gemini-4-hydrogen",
  "gemma-4-26b-a4b-it",
  "gemma-4-31b-it"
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

function cleanStrArray(arr, maxItems, maxLen) {
  if (!Array.isArray(arr)) return [];
  const seen = new Set();
  const out = [];
  for (const x of arr) {
    const s = trimStr(String(x || "").replace(/^#+/, ""), maxLen);
    if (!s || s.length < 2 || seen.has(s.toLowerCase())) continue;
    seen.add(s.toLowerCase());
    out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
}

function extractTextFromCfResult(res) {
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

function extractTextFromGeminiResult(res) {
  const parts = res?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return "";
  return parts
    .filter((p) => p && typeof p.text === "string" && !p.thought)
    .map((p) => p.text)
    .join("\n")
    .trim();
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

// ==================== 构造双云模型接力序列 ====================
function buildModelRoute(env, providerPref, isBatch) {
  const hasCf = Boolean(env && env.AI && typeof env.AI.run === "function");
  const hasGemini = Boolean(env && env.GEMINI_API_KEY && String(env.GEMINI_API_KEY).trim());

  const cfCustom = env?.CF_AI_MODEL ? String(env.CF_AI_MODEL).trim() : "";
  const cfList = [cfCustom, ...CF_MODELS]
    .filter((m, i, a) => m && a.indexOf(m) === i)
    .map((model) => ({ provider: "cf", model }));

  const geminiCustom = env?.GEMINI_MODEL ? String(env.GEMINI_MODEL).trim() : "";
  const baseGemini = isBatch ? GEMINI_BATCH_MODELS : GEMINI_QUALITY_MODELS;
  const geminiList = [geminiCustom, ...baseGemini]
    .filter((m, i, a) => m && a.indexOf(m) === i)
    .map((model) => ({ provider: "gemini", model }));

  if (providerPref === "cf_only") return hasCf ? cfList : [];
  if (providerPref === "gemini_first") {
    return [...(hasGemini ? geminiList : []), ...(hasCf ? cfList : [])];
  }
  // auto：实时与批处理均采用高速交叉接力
  // 实时 match 优先 2.8s 极速 gemini-3.5-flash-lite 与 Cloudflare 快速模型交替，彻底解决超时
  if (isBatch) {
    const interleaved = [];
    if (hasCf && cfList[0]) interleaved.push(cfList[0]);
    if (hasGemini && geminiList[0]) interleaved.push(geminiList[0]);
    if (hasCf && cfList[1]) interleaved.push(cfList[1]);
    if (hasGemini) interleaved.push(...geminiList.slice(1));
    if (hasCf) interleaved.push(...cfList.slice(2));
    return interleaved;
  }
  const fastReal = [];
  const flashLite = geminiList.find((x) => x.model === "gemini-3.5-flash-lite");
  if (hasGemini && flashLite) fastReal.push(flashLite);
  if (hasCf && cfList[0]) fastReal.push(cfList[0]);
  if (hasGemini) fastReal.push(...geminiList.filter((x) => x !== flashLite));
  if (hasCf) fastReal.push(...cfList.slice(1));
  return fastReal;
}

async function runSingleRoute(env, route, sys, user, maxTokens = 900) {
  if (route.provider === "cf") {
    const aiRes = await env.AI.run(route.model, {
      messages: [
        { role: "system", content: sys },
        { role: "user", content: user }
      ],
      max_tokens: maxTokens,
      temperature: 0.2,
      chat_template_kwargs: { enable_thinking: false }
    });
    const rawText = extractTextFromCfResult(aiRes);
    if (!rawText) throw new Error("CF 返回为空");
    return parseJsonFromModelText(rawText);
  }

  // Google AI Studio REST API（通过 Cloudflare 边缘节点直连，单模型 14 秒快切防拖死整批）
  const apiKey = String(env.GEMINI_API_KEY || "").trim();
  const isGemma = /^gemma-/i.test(route.model);
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(route.model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const reqBody = isGemma
    ? {
        contents: [{ role: "user", parts: [{ text: `${sys}\n\n${user}` }] }],
        generationConfig: { temperature: 0.2, maxOutputTokens: maxTokens }
      }
    : {
        systemInstruction: { parts: [{ text: sys }] },
        contents: [{ role: "user", parts: [{ text: user }] }],
        generationConfig: {
          temperature: 0.2,
          maxOutputTokens: maxTokens,
          responseMimeType: "application/json"
        }
      };

  const resp = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(reqBody),
    signal: AbortSignal.timeout(12000)
  });
  if (!resp.ok) {
    const errJson = await resp.json().catch(() => null);
    const errMsg = errJson?.error?.message || `HTTP ${resp.status}`;
    throw new Error(`Gemini(${route.model}): ${errMsg}`);
  }
  const data = await resp.json();
  const rawText = extractTextFromGeminiResult(data);
  if (!rawText) throw new Error(`Gemini(${route.model}) 返回为空`);
  return parseJsonFromModelText(rawText);
}

// ==================== 1. 实时点击语义匹配 Prompt 与清洗 ====================
function buildMatchPrompts(mode, source, candidates) {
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
      Array.isArray(source.tags) && source.tags.length ? `标签：${source.tags.slice(0, 5).join("、")}` : "",
      Array.isArray(source.domains) && source.domains.length ? `隐形领域：${source.domains.slice(0, 4).join("、")}` : "",
      Array.isArray(source.keywords) && source.keywords.length ? `隐性概念：${source.keywords.slice(0, 6).join("、")}` : ""
    ].filter(Boolean).join("\n");

    const candLines = candidates.map((c, idx) =>
      `${idx + 1}. id="${c.id}" | #${trimStr(c.code, 16)} ${c.kind === "concept" ? "[概念]" : "[观点]"} ${trimStr(c.title, 64)} | ${trimStr(c.body, 110)}${c.book ? ` | 《${trimStr(c.book, 32)}》` : ""}${Array.isArray(c.domains) && c.domains.length ? ` | 领域:${c.domains.slice(0, 2).join("/")}` : ""}${Array.isArray(c.keywords) && c.keywords.length ? ` | 词:${c.keywords.slice(0, 3).join("/")}` : ""}`
    ).join("\n");

    return { sys, user: `${srcLines}\n\n【候选永久卡（共 ${candidates.length} 张）】\n${candLines}` };
  }

  if (mode === "editor_notes") {
    const sys = [
      "你是卢曼卡片盒知识整理顾问。",
      "任务：从候选原书书摘中，挑出最能支撑、反驳或启发「当前永久卡」的书摘（最多 6 条，宁缺毋滥）。",
      "必须严格只输出一个 JSON 对象，不要有任何解释或多余文字，格式为：",
      '{"matches":[{"id":"候选id","rel":"EVIDENCE|CRITIQUE|SPARK","reason":"15到26字中文，具体说明这段书摘如何作用到当前卡","score":85}]}',
      "rel 含义：EVIDENCE=📊 论据、CRITIQUE=⚡ 批判/边界、SPARK=💡 灵感。score 为 60~99，id 必须来自候选列表。"
    ].join("\n");

    const srcLines = [
      `【当前永久卡】`,
      `标题：${trimStr(source.title, 100) || "（未填）"}`,
      `正文：${trimStr(source.body, 360) || "（未填）"}`,
      Array.isArray(source.tags) && source.tags.length ? `标签：${source.tags.slice(0, 5).join("、")}` : "",
      Array.isArray(source.domains) && source.domains.length ? `领域：${source.domains.slice(0, 4).join("、")}` : ""
    ].filter(Boolean).join("\n");

    const candLines = candidates.map((n, idx) =>
      `${idx + 1}. id="${n.id}" | 《${trimStr(n.book, 36)}》 | 划线：${trimStr(n.quote, 120)}${n.thought ? ` | 想法：${trimStr(n.thought, 70)}` : ""}${Array.isArray(n.domains) && n.domains.length ? ` | 领域:${n.domains.slice(0, 2).join("/")}` : ""}`
    ).join("\n");

    return { sys, user: `${srcLines}\n\n【候选书摘（共 ${candidates.length} 条）】\n${candLines}` };
  }

  const sys = [
    "你是卢曼卡片盒知识整理顾问。",
    "任务：读懂「当前原书书摘与想法」，从候选永久卡中挑出最适合把这条书摘挂进去的已有永久卡（最多 6 张，宁缺毋滥）。",
    "必须严格只输出一个 JSON 对象，不要有任何解释或多余文字，格式为：",
    '{"matches":[{"id":"候选id","rel":"EVIDENCE|CRITIQUE|SPARK","reason":"15到26字中文，说明为什么适合挂进这张卡","score":85}]}',
    "rel 含义：EVIDENCE=📊 论据、CRITIQUE=⚡ 批判/边界、SPARK=💡 灵感。score 为 60~99，id 必须来自候选列表。"
  ].join("\n");

  const srcLines = [
    `【当前书摘】`,
    source.book ? `书名：《${trimStr(source.book, 60)}》` : "",
    `划线：${trimStr(source.quote, 280) || "（无）"}`,
    source.thought ? `当时想法：${trimStr(source.thought, 180)}` : "",
    source.extra ? `整理备注：${trimStr(source.extra, 140)}` : "",
    Array.isArray(source.domains) && source.domains.length ? `隐形领域：${source.domains.slice(0, 3).join("、")}` : ""
  ].filter(Boolean).join("\n");

  const candLines = candidates.map((c, idx) =>
    `${idx + 1}. id="${c.id}" | #${trimStr(c.code, 16)} ${c.kind === "concept" ? "[概念]" : "[观点]"} ${trimStr(c.title, 64)} | ${trimStr(c.body, 110)}${Array.isArray(c.domains) && c.domains.length ? ` | 领域:${c.domains.slice(0, 2).join("/")}` : ""}`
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

// ==================== 2. 离线批量增量预标注（5 项任务） ====================
// 36 个完全中立、跨所有人类书库通用的标准一级学科底座（零个人书库数据，确保线上增量与离线分片词表一致）
const STANDARD_DOMAINS = [
  "心理学", "哲学", "历史", "社会学", "经济学", "金融投资", "商业管理", "个人成长",
  "认知思维", "效率方法", "沟通表达", "人际关系", "情绪疗愈", "文学小说", "诗歌散文", "传记回忆",
  "艺术美学", "影视音乐", "建筑设计", "教育学习", "政治国际", "法律伦理", "人类学", "宗教灵性",
  "生命科学", "医学健康", "物理天文", "数学逻辑", "计算机AI", "工程技术", "自然地理", "科普通识",
  "传播媒介", "文化研究", "生活方式", "职场创业"
];

function buildBatchPrompts(task, payload) {
  if (task === "tag_notes") {
    const allowedTags = cleanStrArray(payload.allowedTags, 12, 16);
    const tagList = allowedTags.length ? allowedTags : ["洞察/观点", "方法/实践", "知识/事实", "金句/文采", "阅读随记"];
    const existingDomains = cleanStrArray(payload.existingDomains, 35, 16);
    const extraDomains = existingDomains.filter((d) => !STANDARD_DOMAINS.includes(d)).slice(0, 12);
    const items = (Array.isArray(payload.items) ? payload.items : []).slice(0, 22);

    const sys = [
      "你是个人知识库（PKM）书摘精标助手，负责给批量阅读划线一次性生成高价值结构化元数据，以便后续零成本本地精准召回。",
      "必须严格只输出一个 JSON 对象，不要有任何解释或多余文字，格式为：",
      '{"results":[{"id":"书摘id","tag":"用途标签","domains":["标准学科1","标准学科2"],"keywords":["隐性概念词1","概念词2"]}]}',
      `1) tag 必须严格从以下列表选 1 个最准确的：${tagList.join("、")}。`,
      "   判别标准：有深刻规律/反常识判断选「洞察/观点」；有可执行步骤/策略选「方法/实践」；科普概念/历史数据/事实选「知识/事实」；优美文学表达/修辞选「金句/文采」；无独立信息量的剧情片段或零碎感叹选「阅读随记」（注意：结合书名、学科分类和章节名判断短句，不要仅因字数短就误判为阅读随记）。",
      `2) domains（1~2 个）：必须优先从以下 36 个通用标准一级学科中选取，严禁随意生造同义细词（如不要造“认知心理学/哲学思辨”，直接用“心理学/哲学”）：${STANDARD_DOMAINS.join("、")}。` +
        (extraDomains.length ? `若均不贴合，可复用已有高频词：${extraDomains.join("、")}。` : ""),
      "3) keywords（2~4 个，2~8字中文）：提炼这段话背后隐含的底层模型、术语或核心概念词（哪怕原文没出现这个词也要提炼，方便跨书零字重合召回）。"
    ].join("\n");

    const user = items.map((n, i) => {
      const ctx = [trimStr(n.category, 16), trimStr(n.chapter, 28)].filter(Boolean).join("·");
      return `${i + 1}. id="${n.id}" | 《${trimStr(n.book, 32)}》${ctx ? `[${ctx}]` : ""} | 划线：${trimStr(n.quote, 160)}${n.thought ? ` | 想法：${trimStr(n.thought, 90)}` : ""}`;
    }).join("\n");

    return { sys, user, maxTokens: 2600, validIds: new Set(items.map((x) => String(x.id))), tagList };
  }

  if (task === "tag_zettels") {
    const existingTags = cleanStrArray(payload.existingTags, 40, 18);
    const existingDomains = cleanStrArray(payload.existingDomains, 35, 16);
    const extraDomains = existingDomains.filter((d) => !STANDARD_DOMAINS.includes(d)).slice(0, 12);
    const items = (Array.isArray(payload.items) ? payload.items : []).slice(0, 15);

    const sys = [
      "你是卢曼卡片盒知识分类与概念提炼专家。",
      "必须严格只输出一个 JSON 对象，不要有任何解释或多余文字，格式为：",
      '{"results":[{"id":"卡片id","tags":["主题词1","主题词2"],"domains":["标准学科1","标准学科2"],"keywords":["隐性模型词1","词2","词3"]}]}',
      `1) tags（1~3 个，2~8字中文）：用于 MOC 主题索引聚合，强烈优先复用已有主题词表：${existingTags.length ? existingTags.join("、") : "（暂无，按卡片核心主题凝练）"}。`,
      `2) domains（1~2 个）：必须优先从 36 个标准一级学科中选取（严禁生造同义细词）：${STANDARD_DOMAINS.join("、")}。` +
        (extraDomains.length ? `补充复用高频词：${extraDomains.join("、")}。` : ""),
      "3) keywords（3~5 个，2~8字中文）：提炼卡片背后的跨学科底层模型、经典概念或同构术语（用于零字重合跨书推荐召回）。"
    ].join("\n");

    const user = items.map((z, i) =>
      `${i + 1}. id="${z.id}" | #${trimStr(z.code, 16)} ${trimStr(z.title, 70)} | ${trimStr(z.body, 180)}${Array.isArray(z.tags) && z.tags.length ? ` | 现有标签:${z.tags.join("/")}` : ""}`
    ).join("\n");

    return { sys, user, maxTokens: 2400, validIds: new Set(items.map((x) => String(x.id))) };
  }

  if (task === "audit_zettel_kinds") {
    const items = (Array.isArray(payload.items) ? payload.items : []).slice(0, 20);
    const sys = [
      "你是卢曼卡片盒卡片类型体检专家，负责区分永久卡中的「💡 观点卡（insight）」与「📘 概念卡（concept）」。",
      "必须严格只输出一个 JSON 对象，不要有任何多余文字，格式为：",
      '{"results":[{"id":"卡片id","kind":"insight|concept","reason":"12字内说明判断依据"}]}',
      "区分铁律：",
      "- concept（概念卡）：核心是界定一个可被多张卡反复引用的名词、原理、心理效应、理论框架或思维模型（如“第一性原理”“心理弹性”“认知失调”“复利效应”）。",
      "- insight（观点卡）：核心是一个完整判断、因果断言、个人心得、经验策略或方法论建议（如“减少启动阻力比靠意志力更有效”）。",
      "拿不准时默认判为 insight。"
    ].join("\n");

    const user = items.map((z, i) =>
      `${i + 1}. id="${z.id}" | #${trimStr(z.code, 16)} 标题：${trimStr(z.title, 70)} | 正文：${trimStr(z.body, 150)}`
    ).join("\n");

    return { sys, user, maxTokens: 1800, validIds: new Set(items.map((x) => String(x.id))) };
  }

  if (task === "enrich_books") {
    const items = (Array.isArray(payload.items) ? payload.items : []).slice(0, 16);
    const sys = [
      "你是图书元数据与学科分类专家。",
      "必须严格只输出一个 JSON 对象，不要有任何多余文字，格式为：",
      '{"results":[{"id":"书名id","category":"学科分类","summary":"24到46字中文，一句话概括全书核心主旨"}]}',
      "category 示例：心理学、哲学、经济学、商业管理、历史、社会学、自然科学、文学小说、传记、个人成长、思维方法、艺术设计、计算机科学。"
    ].join("\n");

    const user = items.map((b, i) =>
      `${i + 1}. id="${b.id}" | 书名：《${trimStr(b.title, 50)}》${b.author ? ` | 作者：${trimStr(b.author, 30)}` : ""}${b.category ? ` | 现分类：${trimStr(b.category, 20)}` : ""}`
    ).join("\n");

    return { sys, user, maxTokens: 2000, validIds: new Set(items.map((x) => String(x.id))) };
  }

  // digest_book：单书高划线脉络摘要
  const book = payload.book || {};
  const highlights = (Array.isArray(payload.notes) ? payload.notes : []).slice(0, 36);
  const sys = [
    "你是个人阅读复盘专家，根据读者在某本书里留下的精选划线与个人想法，提炼这份专属的「全书阅读脉络摘要」。",
    "必须严格只输出一个 JSON 对象，不要有任何多余文字，格式为：",
    '{"summary":"120到180字中文，凝练这位读者从本书吸收的核心主线与认知收获，紧扣其划线与想法，不要泛泛书评腔","topics":["可提炼为永久卡的观点议题1（10~22字）","议题2","议题3"],"domains":["本书涉及学科领域1","领域2"]}'
  ].join("\n");

  const user = [
    `【书目】《${trimStr(book.title, 60)}》${book.author ? `（${trimStr(book.author, 30)}）` : ""}`,
    `【读者精选划线与想法（共 ${highlights.length} 条）】`,
    ...highlights.map((n, i) =>
      `${i + 1}. ${trimStr(n.quote, 120)}${n.thought ? ` ｜ 读者想法：${trimStr(n.thought, 75)}` : ""}`
    )
  ].join("\n");

  return { sys, user, maxTokens: 900, validIds: new Set() };
}

function sanitizeBatchResult(task, parsed, ctx) {
  if (task === "digest_book") {
    return {
      summary: trimStr(parsed?.summary, 280),
      topics: cleanStrArray(parsed?.topics, 4, 34),
      domains: cleanStrArray(parsed?.domains, 3, 14)
    };
  }
  const raw = Array.isArray(parsed?.results) ? parsed.results : [];
  const validIds = ctx.validIds;
  const seen = new Set();
  const out = [];

  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const id = String(item.id || "").trim();
    if (!id || !validIds.has(id) || seen.has(id)) continue;
    seen.add(id);

    if (task === "tag_notes") {
      const allowed = ctx.tagList || [];
      const rawTag = trimStr(item.tag, 18);
      const tag = allowed.includes(rawTag) ? rawTag : (allowed[0] || "洞察/观点");
      const domains = cleanStrArray(item.domains, 3, 12);
      const keywords = cleanStrArray(item.keywords, 4, 14);
      out.push({ id, tag, domains, keywords });
    } else if (task === "tag_zettels") {
      out.push({
        id,
        tags: cleanStrArray(item.tags, 3, 16),
        domains: cleanStrArray(item.domains, 3, 12),
        keywords: cleanStrArray(item.keywords, 5, 14)
      });
    } else if (task === "audit_zettel_kinds") {
      const kind = String(item.kind || "").trim().toLowerCase() === "concept" ? "concept" : "insight";
      out.push({ id, kind, reason: trimStr(item.reason, 32) });
    } else if (task === "enrich_books") {
      out.push({
        id,
        category: trimStr(item.category, 20),
        summary: trimStr(item.summary, 80)
      });
    }
  }
  return out;
}

// ==================== 主入口 ====================
// ==================== 3. 私人云端自然中文朗读（Cloudflare MeloTTS + Gemini 3.8 Flash TTS） ====================
const GEMINI_TTS_MODEL = "gemini-3.8-flash-tts";
const GEMINI_TTS_VOICES = new Set(["Kore", "Puck", "Aoede", "Charon"]);

function uint8ToBase64(bytes) {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function base64ToUint8(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// 若模型返回无文件头的 raw PCM (L16)，封装标准 44 字节 RIFF WAV 头保证全端 <audio> 可播
function wrapPcmAsWavBase64(pcmBase64, sampleRate = 24000, channels = 1, bitsPerSample = 16) {
  const pcm = base64ToUint8(pcmBase64);
  const byteRate = sampleRate * channels * (bitsPerSample / 8);
  const blockAlign = channels * (bitsPerSample / 8);
  const wav = new Uint8Array(44 + pcm.length);
  const dv = new DataView(wav.buffer);
  const writeStr = (off, s) => { for (let i = 0; i < s.length; i++) wav[off + i] = s.charCodeAt(i); };
  writeStr(0, "RIFF");
  dv.setUint32(4, 36 + pcm.length, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true);
  dv.setUint16(22, channels, true);
  dv.setUint32(24, sampleRate, true);
  dv.setUint32(28, byteRate, true);
  dv.setUint16(32, blockAlign, true);
  dv.setUint16(34, bitsPerSample, true);
  writeStr(36, "data");
  dv.setUint32(40, pcm.length, true);
  wav.set(pcm, 44);
  return uint8ToBase64(wav);
}

async function runCloudflareMeloTts(env, text) {
  let timer = null;
  const out = await Promise.race([
    env.AI.run("@cf/myshell-ai/melotts", { prompt: text, lang: "zh" }),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("Cloudflare MeloTTS 超时（16s）")), 16000);
    })
  ]).finally(() => { if (timer) clearTimeout(timer); });
  if (out && typeof out === "object" && typeof out.audio === "string" && out.audio.length > 32) {
    return { mimeType: "audio/mpeg", audioBase64: out.audio, model: "@cf/myshell-ai/melotts" };
  }
  let bytes = null;
  if (out instanceof Uint8Array) bytes = out;
  else if (out instanceof ArrayBuffer) bytes = new Uint8Array(out);
  else if (out && typeof out.arrayBuffer === "function") bytes = new Uint8Array(await out.arrayBuffer());
  else if (out && typeof out.getReader === "function") {
    bytes = new Uint8Array(await new Response(out).arrayBuffer());
  }
  if (bytes && bytes.length > 64) {
    return { mimeType: "audio/mpeg", audioBase64: uint8ToBase64(bytes), model: "@cf/myshell-ai/melotts" };
  }
  throw new Error("Cloudflare MeloTTS 未返回有效音频数据");
}

function extractAudioFromGeminiInteraction(data) {
  if (data?.output_audio?.data) {
    return { data: data.output_audio.data, mimeType: data.output_audio.mime_type || "audio/wav" };
  }
  const blocks = [];
  if (Array.isArray(data?.outputs)) blocks.push(...data.outputs);
  if (Array.isArray(data?.steps)) {
    for (const st of data.steps) {
      if (Array.isArray(st?.content)) blocks.push(...st.content);
    }
  }
  for (let i = blocks.length - 1; i >= 0; i--) {
    const b = blocks[i];
    if (b && b.type === "audio" && typeof b.data === "string" && b.data.length > 32) {
      return { data: b.data, mimeType: b.mime_type || b.mimeType || "audio/wav" };
    }
  }
  return null;
}

async function runGeminiFlashTts(env, text, voiceName = "Kore") {
  const apiKey = String(env.GEMINI_API_KEY || "").trim();
  const voice = GEMINI_TTS_VOICES.has(voiceName) ? voiceName : "Kore";
  const res = await fetch("https://generativelanguage.googleapis.com/v1beta/interactions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey
    },
    body: JSON.stringify({
      model: GEMINI_TTS_MODEL,
      input: [{
        type: "user_input",
        content: [{
          type: "text",
          text,
          annotations: [{
            type: "speech_metadata",
            style: "natural, clear Mandarin Chinese reading"
          }]
        }]
      }],
      response_format: { type: "audio" },
      generation_config: {
        speech_config: [{ voice }]
      }
    }),
    signal: AbortSignal.timeout(20000)
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Gemini TTS HTTP ${res.status}: ${errText.slice(0, 160)}`);
  }
  const data = await res.json();
  const audio = extractAudioFromGeminiInteraction(data);
  if (!audio) {
    throw new Error("Gemini TTS 未返回有效音频片段");
  }
  let mimeType = String(audio.mimeType || "audio/wav").toLowerCase();
  let audioBase64 = audio.data;
  if (mimeType.includes("pcm") || mimeType.includes("l16")) {
    const rateMatch = mimeType.match(/rate=(\d+)/);
    const rate = rateMatch ? Number(rateMatch[1]) : 24000;
    audioBase64 = wrapPcmAsWavBase64(audioBase64, rate, 1, 16);
    mimeType = "audio/wav";
  } else if (mimeType === "audio/x-wav") {
    mimeType = "audio/wav";
  }
  return { mimeType, audioBase64, model: `${GEMINI_TTS_MODEL} (${voice})` };
}

async function handleTtsAction({ env, body, cfReady, geminiReady, usedToday, dailyLimit, kv, usageKey }) {
  const engine = String(body?.engine || "cf_melotts").trim();
  const voice = String(body?.voice || "Kore").trim();
  const text = trimStr(String(body?.text || "").replace(/\s+/g, " "), 480);
  if (!text) return jsonRes({ ok: false, error: "朗读文本为空" }, 400);
  if (usedToday >= dailyLimit) {
    return jsonRes({ ok: false, code: "DAILY_LIMIT", error: `今日云端 AI 软上限已达 ${dailyLimit} 次` }, 429);
  }
  const startedAt = Date.now();
  try {
    let result;
    if (engine === "gemini_tts") {
      if (!geminiReady) return jsonRes({ ok: false, code: "NO_ENGINE", error: "服务端未配置 GEMINI_API_KEY" }, 503);
      result = await runGeminiFlashTts(env, text, voice);
    } else if (engine === "cf_melotts") {
      if (!cfReady) return jsonRes({ ok: false, code: "NO_ENGINE", error: "服务端未绑定 Cloudflare Workers AI" }, 503);
      result = await runCloudflareMeloTts(env, text);
    } else {
      return jsonRes({ ok: false, error: `不支持的语音引擎：${engine}` }, 400);
    }

    const nextUsed = usedToday + 1;
    if (kv) {
      try { await kv.put(usageKey, String(nextUsed), { expirationTtl: 48 * 60 * 60 }); } catch {}
    }
    return jsonRes({
      ok: true,
      action: "tts",
      engine,
      model: result.model,
      mimeType: result.mimeType,
      audioBase64: result.audioBase64,
      elapsedMs: Date.now() - startedAt,
      usedToday: nextUsed,
      dailyLimit
    }, 200);
  } catch (err) {
    return jsonRes({
      ok: false,
      code: "TTS_FAILED",
      engine,
      error: `云端语音合成失败：${err && err.message ? err.message : "未知错误"}`
    }, 502);
  }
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
  const providerPref = ["auto", "cf_only", "gemini_first"].includes(body?.providerPref) ? body.providerPref : "auto";
  const dailyLimit = Math.max(20, Number(env?.AI_DAILY_LIMIT || DEFAULT_DAILY_LIMIT));
  const usageKey = `ai:usage:${getTodayUtcKey()}`;
  let usedToday = 0;
  if (kv) {
    try { usedToday = Number(await kv.get(usageKey) || 0); } catch {}
  }

  const cfReady = Boolean(env && env.AI && typeof env.AI.run === "function");
  const geminiReady = Boolean(env && env.GEMINI_API_KEY && String(env.GEMINI_API_KEY).trim());

  // 1. 零消耗连通性自检
  if (action === "ping") {
    const engines = [];
    if (cfReady) engines.push("Cloudflare Workers AI (2模型)");
    if (geminiReady) engines.push("Google AI Studio 免费池 (6模型)");
    return jsonRes({
      ok: true,
      bindingReady: cfReady || geminiReady,
      cfReady,
      geminiReady,
      models: {
        cf: cfReady ? CF_MODELS : [],
        gemini: geminiReady ? GEMINI_QUALITY_MODELS : []
      },
      usedToday,
      dailyLimit,
      message: engines.length
        ? `验证通过 · 已就绪：${engines.join(" + ")}（今日已用 ${usedToday}/${dailyLimit} 次）`
        : "口令验证通过，但尚未绑定 Workers AI 也未配置 GEMINI_API_KEY"
    }, 200);
  }

  if (action === "tts") {
    return handleTtsAction({ env, body, cfReady, geminiReady, usedToday, dailyLimit, kv, usageKey });
  }

  if (action !== "match" && action !== "batch") {
    return jsonRes({ ok: false, error: `不支持的操作类型：${action}` }, 400);
  }

  const isBatch = action === "batch";
  const routes = buildModelRoute(env, providerPref, isBatch);
  if (!routes.length) {
    return jsonRes({
      ok: false,
      code: "NO_ENGINE",
      error: providerPref === "cf_only"
        ? "当前选择了「仅 Cloudflare」，但服务端未绑定 Workers AI。"
        : "服务端既未绑定 Workers AI，也未配置 GEMINI_API_KEY。"
    }, 503);
  }

  if (usedToday >= dailyLimit) {
    return jsonRes({
      ok: false,
      code: "DAILY_LIMIT",
      error: `今日云端 AI 软上限已达 ${dailyLimit} 次，UTC 次日 00:00 自动重置。`
    }, 429);
  }

  let sys = "";
  let user = "";
  let maxTokens = 820;
  let validIds = new Set();
  let mode = "";
  let task = "";
  let batchCtx = {};

  if (action === "match") {
    mode = String(body?.mode || "").trim();
    if (!["editor_zettels", "editor_notes", "attach_note"].includes(mode)) {
      return jsonRes({ ok: false, error: "无效的匹配模式" }, 400);
    }
    const source = body?.source && typeof body.source === "object" ? body.source : null;
    // 实时匹配候选收紧至 18 条（前端已先靠隐形领域/概念词精准初筛），Token 减半、响应提速至 2~5 秒
    const maxCand = 18;
    const candidates = (Array.isArray(body?.candidates) ? body.candidates.slice(0, maxCand) : [])
      .filter((c) => c && typeof c === "object" && String(c.id || "").trim())
      .map((c) => ({ ...c, id: String(c.id).trim() }));
    if (!source || !candidates.length) {
      return jsonRes({ ok: true, matches: [], usedToday, dailyLimit }, 200);
    }
    validIds = new Set(candidates.map((c) => c.id));
    const p = buildMatchPrompts(mode, source, candidates);
    sys = p.sys;
    user = p.user;
    maxTokens = 760;
  } else {
    task = String(body?.task || "").trim();
    if (!["tag_notes", "tag_zettels", "audit_zettel_kinds", "enrich_books", "digest_book"].includes(task)) {
      return jsonRes({ ok: false, error: `不支持的批处理任务：${task}` }, 400);
    }
    batchCtx = buildBatchPrompts(task, body?.payload || {});
    if (task !== "digest_book" && !batchCtx.validIds.size) {
      return jsonRes({ ok: true, task, results: [], usedToday, dailyLimit }, 200);
    }
    sys = batchCtx.sys;
    user = batchCtx.user;
    maxTokens = batchCtx.maxTokens || 1400;
  }

  const startedAt = Date.now();
  const errTrail = [];

  for (const route of routes) {
    // 总耗时超过 28 秒主动熔断，防止串行尝试过多慢模型拖死前端请求
    if (errTrail.length > 0 && Date.now() - startedAt > 28000) {
      errTrail.push("已达单次请求时间上限，快速返回交由前端退避重试");
      break;
    }
    try {
      const parsed = await runSingleRoute(env, route, sys, user, maxTokens);
      const nextUsed = usedToday + 1;
      if (kv) {
        try {
          await kv.put(usageKey, String(nextUsed), { expirationTtl: 48 * 60 * 60 });
        } catch {}
      }

      if (action === "match") {
        const matches = sanitizeMatches(mode, parsed, validIds);
        return jsonRes({
          ok: true,
          action: "match",
          mode,
          provider: route.provider,
          model: route.model,
          elapsedMs: Date.now() - startedAt,
          usedToday: nextUsed,
          dailyLimit,
          matches
        }, 200);
      }

      const results = sanitizeBatchResult(task, parsed, batchCtx);
      return jsonRes({
        ok: true,
        action: "batch",
        task,
        provider: route.provider,
        model: route.model,
        elapsedMs: Date.now() - startedAt,
        usedToday: nextUsed,
        dailyLimit,
        results
      }, 200);
    } catch (err) {
      errTrail.push(`${route.provider}:${route.model} -> ${err?.message || "失败"}`);
    }
  }

  return jsonRes({
    ok: false,
    code: "INFERENCE_FAILED",
    error: `全部 ${routes.length} 个免费模型均暂不可用：${errTrail.slice(0, 3).join(" | ")}`
  }, 502);
}
