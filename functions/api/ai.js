// Cloudflare Pages Function: POST /api/ai
// 仅限配置了服务端 Secret `AI_ACCESS_KEY` 的本人使用。
// 多云免费算力接力池：国内免费池（智谱 BigModel / 魔搭 ModelScope / 腾讯混元 Lite）+ Cloudflare Workers AI (env.AI) + Google AI Studio (env.GEMINI_API_KEY) 自动降级。
// 支持：ping（零消耗检测）、match（4 处实时点击语义匹配）、batch（5 项离线增量预标注）、tts（Gemini 3.8 Flash 语音朗读）。

const DEFAULT_DAILY_LIMIT = 500;
const FAIL_WINDOW_SECONDS = 15 * 60;
const MAX_FAIL_ATTEMPTS = 8;

const DEFAULT_ZHIPU_ENDPOINT = "https://open.bigmodel.cn/api/paas/v4/chat/completions";
const DEFAULT_MODELSCOPE_ENDPOINT = "https://api-inference.modelscope.cn/v1/chat/completions";
const DEFAULT_HUNYUAN_ENDPOINT = "https://tokenhub-intl.tencentmaas.com/v1/chat/completions";

// 智谱 AI BigModel 永久免费模型池（环境变量：ZHIPU_API_KEY，可选 ZHIPU_MODEL / ZHIPU_BASE_URL）
const ZHIPU_MODELS = [
  "glm-4.7-flash",
  "glm-4.5-flash",
  "glm-4-flash-250414"
];

// 魔搭社区 ModelScope API-Inference 免费模型池（每日 2000 次免费调用；环境变量：MODELSCOPE_API_KEY，可选 MODELSCOPE_MODEL / MODELSCOPE_BASE_URL）
const MODELSCOPE_REALTIME_MODELS = [
  "Qwen/Qwen3.8-Flash-Next",
  "Qwen/Qwen3.8-27B",
  "Qwen/Qwen2.5-72B-Instruct"
];

const MODELSCOPE_BATCH_MODELS = [
  "Qwen/Qwen3.8-Flash-Next",
  "Qwen/Qwen3.5-122B-A10B",
  "Qwen/Qwen3.8-27B",
  "Qwen/Qwen2.5-72B-Instruct"
];

// 腾讯云 TokenHub 新加坡节点免费模型（旧混元平台已于 2026-09-30 停服；环境变量：HUNYUAN_API_KEY，可选 HUNYUAN_MODEL / HUNYUAN_BASE_URL）
const HUNYUAN_MODELS = [
  "hy4-flash"
];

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

function extractTextFromOpenAICompatResult(res) {
  const msg = res?.choices?.[0]?.message;
  if (!msg) return "";
  if (typeof msg.content === "string") return msg.content.trim();
  if (Array.isArray(msg.content)) {
    return msg.content
      .filter((p) => p && typeof p.text === "string" && p.type !== "thinking" && p.type !== "reasoning")
      .map((p) => p.text)
      .join("\n")
      .trim();
  }
  return "";
}

function resolveModelList(customModel, defaultModels, provider) {
  const custom = customModel ? String(customModel).trim() : "";
  return [custom, ...defaultModels]
    .filter((m, i, a) => m && a.indexOf(m) === i)
    .map((model) => ({ provider, model }));
}

function resolveChatEndpoint(customBaseUrl, defaultEndpoint) {
  const raw = String(customBaseUrl || "").trim();
  if (!raw) return defaultEndpoint;
  if (/\/chat\/completions\/?$/i.test(raw)) return raw.replace(/\/+$/, "");
  return `${raw.replace(/\/+$/, "")}/chat/completions`;
}

// ==================== 构造多云模型接力序列 ====================
function buildModelRoute(env, providerPref, isBatch) {
  const hasCf = Boolean(env && env.AI && typeof env.AI.run === "function");
  const hasGemini = Boolean(env && env.GEMINI_API_KEY && String(env.GEMINI_API_KEY).trim());
  const hasZhipu = Boolean(env && env.ZHIPU_API_KEY && String(env.ZHIPU_API_KEY).trim());
  const hasModelscope = Boolean(env && env.MODELSCOPE_API_KEY && String(env.MODELSCOPE_API_KEY).trim());
  const hasHunyuan = Boolean(env && env.HUNYUAN_API_KEY && String(env.HUNYUAN_API_KEY).trim());

  const cfList = hasCf ? resolveModelList(env?.CF_AI_MODEL, CF_MODELS, "cf") : [];
  const geminiList = hasGemini
    ? resolveModelList(env?.GEMINI_MODEL, isBatch ? GEMINI_BATCH_MODELS : GEMINI_QUALITY_MODELS, "gemini")
    : [];
  const zhipuList = hasZhipu ? resolveModelList(env?.ZHIPU_MODEL, ZHIPU_MODELS, "zhipu") : [];
  const msList = hasModelscope
    ? resolveModelList(env?.MODELSCOPE_MODEL, isBatch ? MODELSCOPE_BATCH_MODELS : MODELSCOPE_REALTIME_MODELS, "modelscope")
    : [];
  const hunyuanList = hasHunyuan ? resolveModelList(env?.HUNYUAN_MODEL, HUNYUAN_MODELS, "hunyuan") : [];

  // 国内免费三家交叉接力：任一家临时限流或波动时立即切到另一家，而不是死磕同一家
  const cnInterleaved = [];
  if (isBatch) {
    if (zhipuList[0]) cnInterleaved.push(zhipuList[0]);
    if (msList[0]) cnInterleaved.push(msList[0]);
    if (hunyuanList[0]) cnInterleaved.push(hunyuanList[0]);
    if (zhipuList[1]) cnInterleaved.push(zhipuList[1]);
    if (msList[1]) cnInterleaved.push(msList[1]);
    cnInterleaved.push(...zhipuList.slice(2), ...msList.slice(2), ...hunyuanList.slice(1));
  } else {
    if (zhipuList[0]) cnInterleaved.push(zhipuList[0]);
    if (msList[0]) cnInterleaved.push(msList[0]);
    if (zhipuList[1]) cnInterleaved.push(zhipuList[1]);
    if (hunyuanList[0]) cnInterleaved.push(hunyuanList[0]);
    cnInterleaved.push(...msList.slice(1), ...zhipuList.slice(2), ...hunyuanList.slice(1));
  }

  if (providerPref === "cf_only") return cfList;
  if (providerPref === "cn_first") {
    return [...cnInterleaved, ...geminiList, ...cfList];
  }
  if (providerPref === "gemini_first") {
    return [...geminiList, ...cnInterleaved, ...cfList];
  }

  // auto：若已配置国内免费 Key，优先让大额度国内池与高速海外池交替分摊压力；未配置时与历史逻辑完全一致
  if (isBatch) {
    const interleaved = [];
    if (cnInterleaved.length) {
      if (cnInterleaved[0]) interleaved.push(cnInterleaved[0]);
      if (cnInterleaved[1]) interleaved.push(cnInterleaved[1]);
      if (cfList[0]) interleaved.push(cfList[0]);
      if (geminiList[0]) interleaved.push(geminiList[0]);
      if (cnInterleaved[2]) interleaved.push(cnInterleaved[2]);
      interleaved.push(...cnInterleaved.slice(3), ...cfList.slice(1), ...geminiList.slice(1));
      return interleaved;
    }
    if (cfList[0]) interleaved.push(cfList[0]);
    if (geminiList[0]) interleaved.push(geminiList[0]);
    if (cfList[1]) interleaved.push(cfList[1]);
    interleaved.push(...geminiList.slice(1), ...cfList.slice(2));
    return interleaved;
  }

  const fastReal = [];
  const flashLite = geminiList.find((x) => x.model === "gemini-3.5-flash-lite");
  if (cnInterleaved.length) {
    if (cnInterleaved[0]) fastReal.push(cnInterleaved[0]);
    if (flashLite) fastReal.push(flashLite);
    if (cnInterleaved[1]) fastReal.push(cnInterleaved[1]);
    if (cfList[0]) fastReal.push(cfList[0]);
    fastReal.push(
      ...cnInterleaved.slice(2),
      ...geminiList.filter((x) => x !== flashLite),
      ...cfList.slice(1)
    );
    return fastReal;
  }
  if (flashLite) fastReal.push(flashLite);
  if (cfList[0]) fastReal.push(cfList[0]);
  fastReal.push(...geminiList.filter((x) => x !== flashLite), ...cfList.slice(1));
  return fastReal;
}

async function callOpenAICompatible({ endpoint, apiKey, model, sys, user, maxTokens, extraBody, providerLabel, timeoutMs = 15000 }) {
  const baseBody = {
    model,
    messages: [
      { role: "system", content: sys },
      { role: "user", content: user }
    ],
    temperature: 0.2,
    max_tokens: maxTokens
  };

  const sendReq = async (withExtra) => {
    const body = withExtra && extraBody ? { ...baseBody, ...extraBody } : baseBody;
    return fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs)
    });
  };

  let resp = await sendReq(true);
  // 若某些自定义模型或版本不接受关闭思考扩展字段返回 400，自动退回纯标准 OpenAI 参数重试一次
  if (resp.status === 400 && extraBody) {
    resp = await sendReq(false);
  }
  if (!resp.ok) {
    const errJson = await resp.json().catch(() => null);
    const errMsg =
      errJson?.error?.message ||
      errJson?.message ||
      (typeof errJson?.error === "string" ? errJson.error : "") ||
      `HTTP ${resp.status}`;
    throw new Error(`${providerLabel}(${model}): ${errMsg}`);
  }
  const data = await resp.json();
  const rawText = extractTextFromOpenAICompatResult(data);
  if (!rawText) throw new Error(`${providerLabel}(${model}) 返回为空`);
  return parseJsonFromModelText(rawText);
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

  if (route.provider === "zhipu") {
    const apiKey = String(env.ZHIPU_API_KEY || "").trim();
    const endpoint = resolveChatEndpoint(env?.ZHIPU_BASE_URL, DEFAULT_ZHIPU_ENDPOINT);
    const extraBody = /^glm-4\.[57]/i.test(route.model) ? { thinking: { type: "disabled" } } : null;
    return callOpenAICompatible({
      endpoint,
      apiKey,
      model: route.model,
      sys,
      user,
      maxTokens,
      extraBody,
      providerLabel: "智谱"
    });
  }

  if (route.provider === "modelscope") {
    const apiKey = String(env.MODELSCOPE_API_KEY || "").trim();
    const endpoint = resolveChatEndpoint(env?.MODELSCOPE_BASE_URL, DEFAULT_MODELSCOPE_ENDPOINT);
    const extraBody = /qwen3/i.test(route.model) ? { enable_thinking: false } : null;
    return callOpenAICompatible({
      endpoint,
      apiKey,
      model: route.model,
      sys,
      user,
      maxTokens,
      extraBody,
      providerLabel: "魔搭"
    });
  }

  if (route.provider === "hunyuan") {
    const apiKey = String(env.HUNYUAN_API_KEY || "").trim();
    const endpoint = resolveChatEndpoint(env?.HUNYUAN_BASE_URL, DEFAULT_HUNYUAN_ENDPOINT);
    return callOpenAICompatible({
      endpoint,
      apiKey,
      model: route.model,
      sys,
      user,
      maxTokens,
      extraBody: null,
      providerLabel: "混元"
    });
  }

  // Google AI Studio REST API（通过 Cloudflare 边缘节点直连，单模型 12 秒快切防拖死整批）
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

  if (mode === "editor_combo") {
    const zettels = Array.isArray(candidates?.zettels) ? candidates.zettels : [];
    const notes = Array.isArray(candidates?.notes) ? candidates.notes : [];
    const sourceNotes = Array.isArray(candidates?.sourceNotes) ? candidates.sourceNotes : [];
    const existingTags = cleanStrArray(source?.existingTags, 40, 16);

    const sys = [
      "你是卢曼卡片盒（Zettelkasten）与思维罗盘专家。请用一次分析同时完成当前永久卡草稿的多维智能匹配。",
      "必须严格只输出一个 JSON 对象，不要有任何解释或多余文字，格式为：",
      '{"zettels":[{"id":"永久卡id","dir":"N|S|W|E","reason":"15到24字中文说明为何相关","score":85}],"notes":[{"id":"书摘id","rel":"EVIDENCE|CRITIQUE|SPARK","reason":"14到22字说明如何作用到当前卡","score":85,"seedDir":"N|S|W|E","seedKind":"insight|concept","seedTitle":"8到18字精炼雏形卡标题","seedReason":"12到22字说明延伸成雏形卡后与当前卡的思想联系"}],"sourceRels":[{"id":"来源书摘id","rel":"EVIDENCE|CRITIQUE|SPARK","reason":"12到22字说明来源书摘与当前卡的关系"}],"tags":["主题词1","主题词2"]}',
      "规则如下：",
      "1) zettels（仅当提供了候选永久卡时输出，最多 5 张，宁缺毋滥；未提供或无强关联返回 []）：",
      "   dir（站在当前卡视角指向候选卡）：N=⬆️ 溯源（底层原理/前置假设/定义）、S=⬇️ 延伸（案例/推论/落地）、W=⬅️ 类比（跨领域相似模型/共鸣）、E=➡️ 碰撞（反例/失效边界/张力）。",
      "2) notes（仅当提供了候选书摘时输出，最多 5 条，宁缺毋滥；未提供或无强关联返回 []）：",
      "   - rel：EVIDENCE=📊 论据、CRITIQUE=⚡ 批判/边界、SPARK=💡 灵感。",
      "   - 同时必须判断如果把该书摘延伸孵化为一张独立「雏形卡」时：seedDir（N|S|W|E 方位，站在当前卡视角指向新雏形卡）、seedKind（concept=概念/模型/效应定义，insight=观点/因果判断/策略）、seedTitle（8~18字凝练标题，不要机械截断原句）、seedReason（12~22字一句话联系）。",
      "3) sourceRels（仅当提供了【待判关系的顶部来源书摘】时，为每条判定最贴切的 rel（EVIDENCE|CRITIQUE|SPARK）与 12~22 字 reason；未提供返回 []）。",
      `4) tags（1~2 个，2~8字中文，用于个人专题与 MOC 聚合）：强烈优先复用已有主题词表（${existingTags.length ? existingTags.join("、") : "暂无已有词，按核心议题凝练"}），不要生造学科大类，实在不贴合才提 1 个新词。`,
      "score 为 60~99 的整数并按相关度降序。所有 id 必须严格来自对应候选列表。"
    ].join("\n");

    const srcLines = [
      `【当前永久卡草稿】`,
      `标题：${trimStr(source.title, 100) || "（未填）"}`,
      `正文：${trimStr(source.body, 360) || "（未填）"}`,
      source.book ? `来源书：${trimStr(source.book, 60)}` : "",
      Array.isArray(source.tags) && source.tags.length ? `已选主题词：${source.tags.slice(0, 5).join("、")}` : "",
      Array.isArray(source.domains) && source.domains.length ? `隐形领域：${source.domains.slice(0, 4).join("、")}` : "",
      Array.isArray(source.keywords) && source.keywords.length ? `隐性概念：${source.keywords.slice(0, 6).join("、")}` : "",
      source.sourceContext ? `来源书摘上下文：${trimStr(source.sourceContext, 240)}` : ""
    ].filter(Boolean).join("\n");

    const parts = [srcLines];
    if (zettels.length) {
      const zLines = zettels.map((c, idx) =>
        `${idx + 1}. id="${c.id}" | #${trimStr(c.code, 16)} ${c.kind === "concept" ? "[概念]" : "[观点]"} ${trimStr(c.title, 60)} | ${trimStr(c.body, 95)}${c.book ? ` | 《${trimStr(c.book, 28)}》` : ""}${Array.isArray(c.domains) && c.domains.length ? ` | 领域:${c.domains.slice(0, 2).join("/")}` : ""}`
      ).join("\n");
      parts.push(`【候选永久卡（共 ${zettels.length} 张）】\n${zLines}`);
    }
    if (notes.length) {
      const nLines = notes.map((n, idx) =>
        `${idx + 1}. id="${n.id}" | 《${trimStr(n.book, 32)}》 | 划线：${trimStr(n.quote, 110)}${n.thought ? ` | 想法：${trimStr(n.thought, 60)}` : ""}${Array.isArray(n.domains) && n.domains.length ? ` | 领域:${n.domains.slice(0, 2).join("/")}` : ""}`
      ).join("\n");
      parts.push(`【候选书摘（共 ${notes.length} 条）】\n${nLines}`);
    }
    if (sourceNotes.length) {
      const sLines = sourceNotes.map((n, idx) =>
        `${idx + 1}. id="${n.id}" | 《${trimStr(n.book, 32)}》 | 划线：${trimStr(n.quote, 120)}${n.thought ? ` | 想法：${trimStr(n.thought, 60)}` : ""}`
      ).join("\n");
      parts.push(`【待判关系的顶部来源书摘（共 ${sourceNotes.length} 条）】\n${sLines}`);
    }

    return { sys, user: parts.join("\n\n") };
  }

  if (mode === "editor_notes") {
    const sys = [
      "你是卢曼卡片盒知识整理顾问。",
      "任务：从候选原书书摘中，挑出最能支撑、反驳或启发「当前永久卡」的书摘（最多 6 条，宁缺毋滥），并同时判断若将其延伸为独立雏形卡的方位与一句话联系。",
      "必须严格只输出一个 JSON 对象，不要有任何解释或多余文字，格式为：",
      '{"matches":[{"id":"候选id","rel":"EVIDENCE|CRITIQUE|SPARK","reason":"15到24字中文说明这段书摘如何作用到当前卡","score":85,"seedDir":"N|S|W|E","seedKind":"insight|concept","seedTitle":"8到18字精炼雏形卡标题","seedReason":"12到22字说明延伸成雏形卡后与当前卡的思想联系"}]}',
      "rel 含义：EVIDENCE=📊 论据、CRITIQUE=⚡ 批判/边界、SPARK=💡 灵感。",
      "seedDir 含义（站在当前卡视角指向新雏形卡）：N=⬆️ 溯源、S=⬇️ 延伸、W=⬅️ 类比、E=➡️ 碰撞；seedKind：concept=概念定义、insight=观点判断。score 为 60~99，id 必须来自候选列表。"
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

function sanitizeNoteMatchItem(item) {
  const score = Math.max(50, Math.min(99, Math.round(Number(item.score) || 78)));
  const reason = trimStr(item.reason, 48) || "与当前主题语义高度契合";
  const rawRel = String(item.rel || "EVIDENCE").trim().toUpperCase();
  const rel = ["EVIDENCE", "CRITIQUE", "SPARK"].includes(rawRel) ? rawRel : "EVIDENCE";
  const rawSeedDir = String(item.seedDir || "").trim().toUpperCase();
  const seedDir = ["N", "S", "W", "E"].includes(rawSeedDir)
    ? rawSeedDir
    : (rel === "CRITIQUE" ? "E" : (rel === "SPARK" ? "W" : "S"));
  const seedKind = String(item.seedKind || "").trim().toLowerCase() === "concept" ? "concept" : "insight";
  const seedTitle = trimStr(item.seedTitle, 28);
  const seedReason = trimStr(item.seedReason, 48) || reason;
  return { rel, reason, score, seedDir, seedKind, seedTitle, seedReason };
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
    if (mode === "editor_zettels") {
      const score = Math.max(50, Math.min(99, Math.round(Number(item.score) || 78)));
      const reason = trimStr(item.reason, 48);
      const rawDir = String(item.dir || "W").trim().toUpperCase();
      const dir = ["N", "S", "W", "E"].includes(rawDir) ? rawDir : "W";
      out.push({ id, dir, reason: reason || "语义内核相通", score });
    } else if (mode === "editor_notes") {
      out.push({ id, ...sanitizeNoteMatchItem(item) });
    } else {
      const score = Math.max(50, Math.min(99, Math.round(Number(item.score) || 78)));
      const reason = trimStr(item.reason, 48);
      const rawRel = String(item.rel || "EVIDENCE").trim().toUpperCase();
      const rel = ["EVIDENCE", "CRITIQUE", "SPARK"].includes(rawRel) ? rawRel : "EVIDENCE";
      out.push({ id, rel, reason: reason || "与当前主题语义高度契合", score });
    }
    if (out.length >= 6) break;
  }
  out.sort((a, b) => b.score - a.score);
  return out;
}

function sanitizeComboResult(parsed, ctx) {
  const zettels = [];
  const seenZ = new Set();
  for (const item of (Array.isArray(parsed?.zettels) ? parsed.zettels : [])) {
    if (!item || typeof item !== "object") continue;
    const id = String(item.id || "").trim();
    if (!id || !ctx.validZettelIds.has(id) || seenZ.has(id)) continue;
    seenZ.add(id);
    const score = Math.max(50, Math.min(99, Math.round(Number(item.score) || 78)));
    const reason = trimStr(item.reason, 48) || "语义内核相通";
    const rawDir = String(item.dir || "W").trim().toUpperCase();
    const dir = ["N", "S", "W", "E"].includes(rawDir) ? rawDir : "W";
    zettels.push({ id, dir, reason, score });
    if (zettels.length >= 5) break;
  }
  zettels.sort((a, b) => b.score - a.score);

  const notes = [];
  const seenN = new Set();
  for (const item of (Array.isArray(parsed?.notes) ? parsed.notes : [])) {
    if (!item || typeof item !== "object") continue;
    const id = String(item.id || "").trim();
    if (!id || !ctx.validNoteIds.has(id) || seenN.has(id)) continue;
    seenN.add(id);
    notes.push({ id, ...sanitizeNoteMatchItem(item) });
    if (notes.length >= 5) break;
  }
  notes.sort((a, b) => b.score - a.score);

  const sourceRels = [];
  const seenS = new Set();
  for (const item of (Array.isArray(parsed?.sourceRels) ? parsed.sourceRels : [])) {
    if (!item || typeof item !== "object") continue;
    const id = String(item.id || "").trim();
    if (!id || !ctx.validSourceNoteIds.has(id) || seenS.has(id)) continue;
    seenS.add(id);
    const rawRel = String(item.rel || "EVIDENCE").trim().toUpperCase();
    const rel = ["EVIDENCE", "CRITIQUE", "SPARK"].includes(rawRel) ? rawRel : "EVIDENCE";
    const reason = trimStr(item.reason, 48) || "";
    sourceRels.push({ id, rel, reason });
  }

  const tags = cleanStrArray(parsed?.tags, 2, 16);
  return { zettels, notes, sourceRels, tags };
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
// ==================== 3. 私人云端自然中文朗读（Google AI Studio · Gemini 3.8 Flash TTS） ====================
const GEMINI_TTS_MODEL = "gemini-3.8-flash-tts";
const GEMINI_TTS_VOICES = new Set(["Kore", "Aoede", "Leda", "Puck", "Charon", "Fenrir"]);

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

async function handleTtsAction({ env, body, geminiReady, usedToday, dailyLimit, kv, usageKey }) {
  const engine = String(body?.engine || "gemini_tts").trim();
  const voice = String(body?.voice || "Kore").trim();
  const text = trimStr(String(body?.text || "").replace(/\s+/g, " "), 480);
  if (!text) return jsonRes({ ok: false, error: "朗读文本为空" }, 400);
  if (usedToday >= dailyLimit) {
    return jsonRes({ ok: false, code: "DAILY_LIMIT", error: `今日云端 AI 软上限已达 ${dailyLimit} 次` }, 429);
  }
  if (engine !== "gemini_tts") {
    return jsonRes({ ok: false, error: `不支持的语音引擎：${engine}` }, 400);
  }
  if (!geminiReady) {
    return jsonRes({ ok: false, code: "NO_ENGINE", error: "服务端未配置 GEMINI_API_KEY" }, 503);
  }
  const startedAt = Date.now();
  try {
    const result = await runGeminiFlashTts(env, text, voice);
    const nextUsed = usedToday + 1;
    if (kv) {
      try { await kv.put(usageKey, String(nextUsed), { expirationTtl: 48 * 60 * 60 }); } catch {}
    }
    return jsonRes({
      ok: true,
      action: "tts",
      engine: "gemini_tts",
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
      engine: "gemini_tts",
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
  const providerPref = ["auto", "cn_first", "cf_only", "gemini_first"].includes(body?.providerPref) ? body.providerPref : "auto";
  const dailyLimit = Math.max(20, Number(env?.AI_DAILY_LIMIT || DEFAULT_DAILY_LIMIT));
  const usageKey = `ai:usage:${getTodayUtcKey()}`;
  let usedToday = 0;
  if (kv) {
    try { usedToday = Number(await kv.get(usageKey) || 0); } catch {}
  }

  const cfReady = Boolean(env && env.AI && typeof env.AI.run === "function");
  const geminiReady = Boolean(env && env.GEMINI_API_KEY && String(env.GEMINI_API_KEY).trim());
  const zhipuReady = Boolean(env && env.ZHIPU_API_KEY && String(env.ZHIPU_API_KEY).trim());
  const modelscopeReady = Boolean(env && env.MODELSCOPE_API_KEY && String(env.MODELSCOPE_API_KEY).trim());
  const hunyuanReady = Boolean(env && env.HUNYUAN_API_KEY && String(env.HUNYUAN_API_KEY).trim());
  const cnReady = zhipuReady || modelscopeReady || hunyuanReady;

  // 1. 零消耗连通性自检
  if (action === "ping") {
    const zhipuModels = zhipuReady ? resolveModelList(env?.ZHIPU_MODEL, ZHIPU_MODELS, "zhipu").map((x) => x.model) : [];
    const modelscopeModels = modelscopeReady ? resolveModelList(env?.MODELSCOPE_MODEL, MODELSCOPE_BATCH_MODELS, "modelscope").map((x) => x.model) : [];
    const hunyuanModels = hunyuanReady ? resolveModelList(env?.HUNYUAN_MODEL, HUNYUAN_MODELS, "hunyuan").map((x) => x.model) : [];
    const cfModels = cfReady ? resolveModelList(env?.CF_AI_MODEL, CF_MODELS, "cf").map((x) => x.model) : [];
    const geminiModels = geminiReady ? resolveModelList(env?.GEMINI_MODEL, GEMINI_QUALITY_MODELS, "gemini").map((x) => x.model) : [];

    const engines = [];
    if (zhipuReady) engines.push(`智谱 BigModel (${zhipuModels.length}模型)`);
    if (modelscopeReady) engines.push(`魔搭 ModelScope (${modelscopeModels.length}模型)`);
    if (hunyuanReady) engines.push(`腾讯 TokenHub (${hunyuanModels.length}模型)`);
    if (cfReady) engines.push(`Cloudflare Workers AI (${cfModels.length}模型)`);
    if (geminiReady) engines.push(`Google AI Studio (${geminiModels.length}模型)`);
    return jsonRes({
      ok: true,
      bindingReady: cfReady || geminiReady || cnReady,
      cnReady,
      zhipuReady,
      modelscopeReady,
      hunyuanReady,
      cfReady,
      geminiReady,
      models: {
        zhipu: zhipuModels,
        modelscope: modelscopeModels,
        hunyuan: hunyuanModels,
        cf: cfModels,
        gemini: geminiModels
      },
      usedToday,
      dailyLimit,
      message: engines.length
        ? `验证通过 · 已就绪：${engines.join(" + ")}（今日已用 ${usedToday}/${dailyLimit} 次）`
        : "口令验证通过，但尚未绑定 Workers AI，也未配置智谱/魔搭/混元/Gemini 任一 API Key"
    }, 200);
  }

  if (action === "tts") {
    return handleTtsAction({ env, body, geminiReady, usedToday, dailyLimit, kv, usageKey });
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
        : "服务端未配置任何可用 AI 通道（请绑定 Workers AI，或在环境变量中至少填写 ZHIPU_API_KEY / MODELSCOPE_API_KEY / HUNYUAN_API_KEY / GEMINI_API_KEY 之一）。"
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
  let comboCtx = null;
  let mode = "";
  let task = "";
  let batchCtx = {};

  if (action === "match") {
    mode = String(body?.mode || "").trim();
    if (!["editor_zettels", "editor_notes", "attach_note", "editor_combo"].includes(mode)) {
      return jsonRes({ ok: false, error: "无效的匹配模式" }, 400);
    }
    const source = body?.source && typeof body.source === "object" ? body.source : null;
    if (mode === "editor_combo") {
      const zettelCandidates = (Array.isArray(body?.zettelCandidates) ? body.zettelCandidates.slice(0, 14) : [])
        .filter((c) => c && typeof c === "object" && String(c.id || "").trim())
        .map((c) => ({ ...c, id: String(c.id).trim() }));
      const noteCandidates = (Array.isArray(body?.noteCandidates) ? body.noteCandidates.slice(0, 14) : [])
        .filter((c) => c && typeof c === "object" && String(c.id || "").trim())
        .map((c) => ({ ...c, id: String(c.id).trim() }));
      const sourceNotes = (Array.isArray(body?.sourceNotes) ? body.sourceNotes.slice(0, 5) : [])
        .filter((c) => c && typeof c === "object" && String(c.id || "").trim())
        .map((c) => ({ ...c, id: String(c.id).trim() }));
      if (!source || (!zettelCandidates.length && !noteCandidates.length && !sourceNotes.length)) {
        return jsonRes({ ok: true, action: "match", mode, zettels: [], notes: [], sourceRels: [], tags: [], usedToday, dailyLimit }, 200);
      }
      comboCtx = {
        validZettelIds: new Set(zettelCandidates.map((c) => c.id)),
        validNoteIds: new Set(noteCandidates.map((c) => c.id)),
        validSourceNoteIds: new Set(sourceNotes.map((c) => c.id))
      };
      const p = buildMatchPrompts(mode, source, { zettels: zettelCandidates, notes: noteCandidates, sourceNotes });
      sys = p.sys;
      user = p.user;
      maxTokens = 1350;
    } else {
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
      maxTokens = mode === "editor_notes" ? 960 : 760;
    }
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
        if (mode === "editor_combo") {
          const combo = sanitizeComboResult(parsed, comboCtx);
          return jsonRes({
            ok: true,
            action: "match",
            mode,
            provider: route.provider,
            model: route.model,
            elapsedMs: Date.now() - startedAt,
            usedToday: nextUsed,
            dailyLimit,
            ...combo
          }, 200);
        }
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
