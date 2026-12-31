#!/usr/bin/env node
/**
 * 微信读书 & 卢曼卡片盒 · 100% 通用零依赖离线批处理辅助脚本
 * ------------------------------------------------------------
 * 严格零个人书库数据、零硬编码书名/词表：所有分词、TF-IDF、候选初筛与校验均由输入文件实时动态计算，
 * 适用于任何用户的微信读书书库，兼容 weread-ai-pending-export/v1 与 v2。
 *
 * 子命令：
 *   1) inspect <pending.json>
 *      探测文件体量、任务缺口分布、历史领域词频次与空标题卡等异常项
 *   2) prepare <pending.json> --out <workdir> [--rel-threshold 0.22] [--attach-threshold 0.20]
 *      0 Token 跑通用加权 TF-IDF 稀疏相似度，生成：
 *        - <workdir>/auto-links.json ：全自动高置信跨书 aiRelatedNoteIds（覆盖 pendingNotes + allNotesIndex）与预筛挂靠候选
 *        - <workdir>/llm-tasks.json  ：极简语义任务包（仅含真正需要大模型语义判断的项 + 预筛候选 + 精确 UTF-16 aiMetaHash）
 *   3) build-patch <pending.json> --auto <auto-links.json> [--llm <llm-results.json>] --out <weread-ai-patch.json>
 *      以 Diff 精简模式（顶层 generatedAt + checkedNoteIds + 省略空数组与未变字段 + 紧凑单行 JSON）拼装补丁并自动校验
 *   4) validate <pending.json> <patch.json>
 *      严格验货：合法性、防幻觉 ID、防自引/同书互链、防覆盖手动标签、数量上限、理由长度与 UTF-16 aiMetaHash 全对账
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// ==================== 1. 通用工具（与 App 字节一致） ====================
// 36 个完全中立、跨所有人类书库通用的标准一级学科底座（零个人书库数据）
export const STANDARD_DOMAINS = [
  "心理学", "哲学", "历史", "社会学", "经济学", "金融投资", "商业管理", "个人成长",
  "认知思维", "效率方法", "沟通表达", "人际关系", "情绪疗愈", "文学小说", "诗歌散文", "传记回忆",
  "艺术美学", "影视音乐", "建筑设计", "教育学习", "政治国际", "法律伦理", "人类学", "宗教灵性",
  "生命科学", "医学健康", "物理天文", "数学逻辑", "计算机AI", "工程技术", "自然地理", "科普通识",
  "传播媒介", "文化研究", "生活方式", "职场创业"
];

export function computeZettelMetaHash(title, body) {
  const s = `${title || ""}|${body || ""}`;
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `${(h >>> 0).toString(36)}_${s.length}`;
}

function nowStamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function parseCliArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const cur = argv[i];
    if (cur.startsWith("--")) {
      const k = cur.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        flags[k] = next;
        i++;
      } else {
        flags[k] = true;
      }
    } else {
      pos.push(cur);
    }
  }
  return { pos, flags };
}

function sameStrArr(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  return a.every((v, i) => v === b[i]);
}

function sanitizeTerm(raw, maxLen = 16) {
  const s = String(raw || "").replace(/[\u0000-\u001F\u007F\uFFFD]/g, "").trim();
  return s && s.length <= maxLen ? s : "";
}

// 兼容 v1 与 v2 待处理包统一归一化读取
export function normalizePendingPackage(pkg) {
  const isV2 = pkg?.schema === "weread-ai-pending-export/v2";
  const catalog = Array.isArray(pkg?.allZettelsCatalog) ? pkg.allZettelsCatalog : [];
  const zById = new Map(catalog.map((z) => [z.id, z]));

  const pendingNotes = (Array.isArray(pkg?.pendingNotes) ? pkg.pendingNotes : []).map((n) => {
    const needs = Array.isArray(n.needs)
      ? n.needs
      : [
          ...(n.needTag ? ["tag"] : []),
          ...(n.needHidden ? ["hidden"] : []),
          ...(n.needLinks ? ["links"] : [])
        ];
    return {
      id: n.id,
      book: n.book || "",
      chapter: n.chapter || "",
      quote: n.quote || "",
      thought: n.thought || "",
      extra: n.extra || "",
      tags: Array.isArray(n.tags) ? n.tags : [],
      aiDomains: Array.isArray(n.aiDomains) ? n.aiDomains : [],
      aiKeywords: Array.isArray(n.aiKeywords) ? n.aiKeywords : [],
      needs,
      needTag: needs.includes("tag"),
      needHidden: needs.includes("hidden"),
      needLinks: needs.includes("links")
    };
  });

  // 全量有效书摘轻量索引（非 pending 但已处理的书摘，供增量跨书匹配与校验）
  const extraIndexNotes = (Array.isArray(pkg?.allNotesIndex) ? pkg.allNotesIndex : [])
    .filter((row) => Array.isArray(row) && row[0])
    .map((row) => ({
      id: String(row[0]),
      book: String(row[1] || ""),
      aiDomains: Array.isArray(row[2]) ? row[2] : [],
      aiKeywords: Array.isArray(row[3]) ? row[3] : []
    }));

  const pendingZettelTasks = isV2 && Array.isArray(pkg?.pendingZettelTasks)
    ? pkg.pendingZettelTasks.map((t) => ({ id: t.id, needs: Array.isArray(t.needs) ? t.needs : [] }))
    : (Array.isArray(pkg?.pendingZettels) ? pkg.pendingZettels : []).map((z) => ({
        id: z.id,
        needs: [
          ...(z.needMeta ? ["meta"] : []),
          ...(z.needKind ? ["kind"] : []),
          ...(z.needLinks ? ["links"] : [])
        ]
      }));

  return {
    schema: pkg?.schema || "unknown",
    allowedPurposeTags: Array.isArray(pkg?.allowedPurposeTags) ? pkg.allowedPurposeTags : [],
    standardDomains: Array.isArray(pkg?.standardDomains) && pkg.standardDomains.length ? pkg.standardDomains : STANDARD_DOMAINS,
    existingTopicTags: Array.isArray(pkg?.existingTopicTags) ? pkg.existingTopicTags : [],
    existingDomains: Array.isArray(pkg?.existingDomains) ? pkg.existingDomains : [],
    bookMeta: (pkg?.bookMeta && typeof pkg.bookMeta === "object") ? pkg.bookMeta : {},
    catalog,
    zById,
    pendingZettelTasks,
    pendingNotes,
    extraIndexNotes,
    pendingBooks: Array.isArray(pkg?.pendingBooks) ? pkg.pendingBooks : [],
    pendingDigests: Array.isArray(pkg?.pendingDigests) ? pkg.pendingDigests : []
  };
}

// ==================== 2. 通用零词库分词与加权稀疏 TF-IDF ====================
// 仅过滤极基础汉语功能虚词，不含任何领域或书库词汇
const BASIC_STOP = new Set([
  "的", "了", "在", "是", "我", "有", "和", "就", "不", "人", "都", "一", "一个", "上", "也", "很", "到", "说", "要", "去",
  "你", "会", "着", "没有", "看", "好", "自己", "这", "那", "与", "及", "对", "而", "但", "并", "被", "把", "为", "之",
  "我们", "他们", "它们", "如果", "因为", "所以", "但是", "然而", "而且", "或者", "以及", "可以", "不是", "就是", "这样", "那样",
  "the", "and", "for", "that", "with", "this", "from", "are", "was", "were", "have", "has", "not", "but", "you", "your"
]);

function addTokensToMap(tfMap, text, weight, includeTrigram = false) {
  if (!text || weight <= 0) return;
  const s = String(text).toLowerCase();
  // 英文/数字词（≥2 字符）
  const enMatches = s.match(/[a-z0-9]{2,}/g);
  if (enMatches) {
    for (const w of enMatches) {
      if (!BASIC_STOP.has(w)) tfMap.set(w, (tfMap.get(w) || 0) + weight);
    }
  }
  // 连续中文片段做 2-gram（及可选 3-gram）
  const zhChunks = s.match(/[\u4e00-\u9fff]{2,}/g);
  if (zhChunks) {
    for (const chunk of zhChunks) {
      for (let i = 0; i <= chunk.length - 2; i++) {
        const bg = chunk.slice(i, i + 2);
        if (!BASIC_STOP.has(bg)) tfMap.set(bg, (tfMap.get(bg) || 0) + weight);
      }
      if (includeTrigram && chunk.length >= 3) {
        for (let i = 0; i <= chunk.length - 3; i++) {
          const tg = chunk.slice(i, i + 3);
          tfMap.set(tg, (tfMap.get(tg) || 0) + weight * 0.75);
        }
      }
    }
  }
}

function addExactTermsToMap(tfMap, terms, weight) {
  if (!Array.isArray(terms) || weight <= 0) return;
  for (const raw of terms) {
    const clean = sanitizeTerm(raw, 20).toLowerCase();
    if (!clean) continue;
    tfMap.set(`#${clean}`, (tfMap.get(`#${clean}`) || 0) + weight);
    addTokensToMap(tfMap, clean, weight * 0.5, false);
  }
}

function buildNoteTf(n) {
  const m = new Map();
  addExactTermsToMap(m, n.aiKeywords, 4.0);
  addExactTermsToMap(m, n.aiDomains, 2.0);
  if (n.extra) addTokensToMap(m, n.extra, 1.5, false);
  if (n.thought) addTokensToMap(m, n.thought, 1.2, false);
  if (n.quote) addTokensToMap(m, n.quote, 0.6, false);
  return m;
}

function buildZettelTf(z) {
  const m = new Map();
  addExactTermsToMap(m, z.aiKeywords, 4.0);
  addExactTermsToMap(m, z.aiDomains, 2.2);
  addExactTermsToMap(m, z.tags, 2.4);
  if (z.title) addTokensToMap(m, z.title, 2.6, true);
  if (z.body) addTokensToMap(m, z.body, 1.0, false);
  return m;
}

// 将文档词频表转为 L2 归一化 TF-IDF 稀疏向量（仅保留 topMaxTerms 个高权重特征提速并控内存）
function buildNormalizedTfIdfVectors(tfMaps, topMaxTerms = 48) {
  const N = tfMaps.length || 1;
  const df = new Map();
  for (const m of tfMaps) {
    for (const term of m.keys()) {
      df.set(term, (df.get(term) || 0) + 1);
    }
  }
  const maxDf = Math.max(20, Math.floor(N * 0.35));
  const vectors = tfMaps.map((m) => {
    const entries = [];
    for (const [term, tf] of m.entries()) {
      const d = df.get(term) || 1;
      // 过滤超高频背景词（保留 #显式标签词）
      if (d > maxDf && !term.startsWith("#")) continue;
      const idf = Math.log((N + 1) / (d + 1)) + 1;
      entries.push([term, Math.log1p(tf) * idf]);
    }
    entries.sort((a, b) => b[1] - a[1]);
    const kept = entries.slice(0, topMaxTerms);
    let normSq = 0;
    for (const [, v] of kept) normSq += v * v;
    const norm = Math.sqrt(normSq) || 1;
    const vec = new Map();
    for (const [t, v] of kept) vec.set(t, v / norm);
    return vec;
  });
  return { vectors, df };
}

function buildInvertedIndex(vectors) {
  const inv = new Map();
  for (let i = 0; i < vectors.length; i++) {
    for (const [term, w] of vectors[i].entries()) {
      let arr = inv.get(term);
      if (!arr) {
        arr = [];
        inv.set(term, arr);
      }
      arr.push([i, w]);
    }
  }
  return inv;
}

function queryTopK(vec, inv, totalDocs, filterFn, k = 10, minScore = 0.05) {
  const acc = new Map();
  for (const [term, wq] of vec.entries()) {
    const postings = inv.get(term);
    if (!postings) continue;
    // 超长倒排链跳过泛化词，防止 O(N^2)
    if (postings.length > Math.max(600, totalDocs * 0.25) && !term.startsWith("#")) continue;
    for (let i = 0; i < postings.length; i++) {
      const [docIdx, wd] = postings[i];
      acc.set(docIdx, (acc.get(docIdx) || 0) + wq * wd);
    }
  }
  const hits = [];
  for (const [docIdx, score] of acc.entries()) {
    if (score < minScore) continue;
    if (filterFn && !filterFn(docIdx, score)) continue;
    hits.push({ idx: docIdx, score });
  }
  hits.sort((a, b) => b.score - a.score);
  return hits.slice(0, k);
}

// ==================== 3. 子命令实现 ====================
function cmdInspect(pendingPath) {
  const raw = fs.readFileSync(pendingPath, "utf8");
  const pkg = JSON.parse(raw);
  const norm = normalizePendingPackage(pkg);

  const needTag = norm.pendingNotes.filter((n) => n.needTag).length;
  const needHidden = norm.pendingNotes.filter((n) => n.needHidden).length;
  const needLinks = norm.pendingNotes.filter((n) => n.needLinks).length;
  const noThought = norm.pendingNotes.filter((n) => !n.thought).length;
  const noExtra = norm.pendingNotes.filter((n) => !n.extra).length;
  const emptyTitleZettels = norm.catalog.filter((z) => !String(z.title || "").trim()).map((z) => z.id);

  const domainFreq = new Map();
  for (const n of [...norm.pendingNotes, ...norm.extraIndexNotes]) {
    for (const d of (n.aiDomains || [])) domainFreq.set(d, (domainFreq.get(d) || 0) + 1);
  }
  const topDomains = Array.from(domainFreq.entries()).sort((a, b) => b[1] - a[1]);

  console.log(JSON.stringify({
    fileBytes: Buffer.byteLength(raw, "utf8"),
    schema: norm.schema,
    pendingNotes: norm.pendingNotes.length,
    allNotesIndex: norm.extraIndexNotes.length,
    noteNeeds: { needTag, needHidden, needLinks },
    emptyFields: { noThought, noExtra },
    allZettelsCatalog: norm.catalog.length,
    pendingZettels: norm.pendingZettelTasks.length,
    emptyTitleZettels,
    pendingBooks: norm.pendingBooks.length,
    pendingDigests: norm.pendingDigests.length,
    uniqueHistoricalDomains: domainFreq.size,
    top20Domains: topDomains.slice(0, 20),
    tail10Domains: topDomains.slice(-10)
  }, null, 2));
}

export function runPrepare(pkg, opts = {}) {
  const relThreshold = Number(opts.relThreshold ?? 0.22);
  const attachThreshold = Number(opts.attachThreshold ?? 0.16);
  const shardSize = Math.max(20, Number(opts.shardSize ?? 220));
  const digestShardSize = Math.max(5, Number(opts.digestShardSize ?? 30));
  const norm = normalizePendingPackage(pkg);

  // 合并 pendingNotes + allNotesIndex 建立全库书摘稀疏检索
  const allNotesPool = [...norm.pendingNotes, ...norm.extraIndexNotes];
  const noteTfMaps = allNotesPool.map(buildNoteTf);
  const { vectors: noteVecs } = buildNormalizedTfIdfVectors(noteTfMaps, 48);
  const noteInv = buildInvertedIndex(noteVecs);

  const zettelTfMaps = norm.catalog.map(buildZettelTf);
  const { vectors: zettelVecs } = buildNormalizedTfIdfVectors(zettelTfMaps, 64);
  const zettelInv = buildInvertedIndex(zettelVecs);

  const autoRelatedByNote = {};
  const attachCandidatesForLlm = [];
  const tagOrHiddenForLlm = [];

  for (let i = 0; i < norm.pendingNotes.length; i++) {
    const n = norm.pendingNotes[i];
    const vec = noteVecs[i];

    // A) 0 Token 自动生成跨书强相关 aiRelatedNoteIds（最多 2 个，自动排除同书和自身）
    if (n.needLinks && vec.size > 0) {
      const topRel = queryTopK(
        vec,
        noteInv,
        allNotesPool.length,
        (docIdx) => docIdx !== i && allNotesPool[docIdx].book !== n.book,
        2,
        relThreshold
      );
      if (topRel.length) {
        autoRelatedByNote[n.id] = topRel.map((h) => allNotesPool[h.idx].id);
      }
    }

    // B) 0 Token 预筛挂靠到永久卡的 Top-2 强候选（供外部 AI 仅对少量强候选写 15~24 字中文理由与 rel）
    if (n.needLinks && norm.catalog.length > 0 && vec.size > 0) {
      const topZ = queryTopK(
        vec,
        zettelInv,
        norm.catalog.length,
        (zIdx) => !(norm.catalog[zIdx].sourceNoteIds || []).includes(n.id),
        2,
        attachThreshold
      );
      if (topZ.length) {
        attachCandidatesForLlm.push({
          id: n.id,
          book: n.book,
          ...(n.chapter ? { chapter: n.chapter } : {}),
          quote: n.quote.slice(0, 180),
          ...(n.thought ? { thought: n.thought.slice(0, 120) } : {}),
          candidates: topZ.map((h) => ({
            id: norm.catalog[h.idx].id,
            code: norm.catalog[h.idx].code,
            title: norm.catalog[h.idx].title || norm.catalog[h.idx].body.slice(0, 28),
            sim: Math.round(h.score * 100)
          }))
        });
      }
    }

    // C) 仅把确实缺标签或缺隐形词的书摘送给外部 AI（带上 chapter 防短句误判）
    if (n.needTag || n.needHidden) {
      tagOrHiddenForLlm.push({
        id: n.id,
        book: n.book,
        ...(n.chapter ? { chapter: n.chapter } : {}),
        quote: n.quote,
        ...(n.thought ? { thought: n.thought } : {}),
        ...(n.extra ? { extra: n.extra } : {}),
        needs: n.needs.filter((x) => x !== "links")
      });
    }
  }

  // 按「有 thought/extra 优先 → 正文字数降序」排序，切分出开箱即用的并发分片
  tagOrHiddenForLlm.sort((a, b) => {
    const scoreA = (a.thought || a.extra ? 1 : 0);
    const scoreB = (b.thought || b.extra ? 1 : 0);
    if (scoreB !== scoreA) return scoreB - scoreA;
    return (b.quote?.length || 0) - (a.quote?.length || 0);
  });

  const noteShards = [];
  for (let i = 0; i < tagOrHiddenForLlm.length; i += shardSize) {
    const items = tagOrHiddenForLlm.slice(i, i + shardSize);
    const shardBookMeta = {};
    items.forEach((it) => {
      if (it.book && norm.bookMeta[it.book]) shardBookMeta[it.book] = norm.bookMeta[it.book];
    });
    noteShards.push({
      shardIndex: noteShards.length + 1,
      count: items.length,
      allowedPurposeTags: norm.allowedPurposeTags,
      standardDomains: norm.standardDomains,
      ...(Object.keys(shardBookMeta).length ? { bookMeta: shardBookMeta } : {}),
      items
    });
  }

  const digestShards = [];
  for (let i = 0; i < norm.pendingDigests.length; i += digestShardSize) {
    const items = norm.pendingDigests.slice(i, i + digestShardSize);
    digestShards.push({
      shardIndex: digestShards.length + 1,
      count: items.length,
      standardDomains: norm.standardDomains,
      items
    });
  }

  // D) 永久卡任务包：自动附上原生 UTF-16 aiMetaHash + 未链接的 Top-10 候选卡
  const zettelTasksForLlm = norm.pendingZettelTasks
    .map((task) => {
      const zIdx = norm.catalog.findIndex((z) => z.id === task.id);
      if (zIdx < 0) return null;
      const z = norm.catalog[zIdx];
      const linkedSet = new Set([z.id, ...(z.links || [])]);
      norm.catalog.forEach((other) => {
        if ((other.links || []).includes(z.id)) linkedSet.add(other.id);
      });
      const topPeers = queryTopK(
        zettelVecs[zIdx],
        zettelInv,
        norm.catalog.length,
        (idx) => !linkedSet.has(norm.catalog[idx].id),
        10,
        0.02
      );
      return {
        id: z.id,
        code: z.code,
        cardKind: z.cardKind,
        title: z.title || "",
        body: z.body || "",
        tags: z.tags || [],
        aiDomains: z.aiDomains || [],
        aiKeywords: z.aiKeywords || [],
        needs: task.needs,
        aiMetaHash: computeZettelMetaHash(z.title, z.body),
        candidatePeers: topPeers.map((h) => ({
          id: norm.catalog[h.idx].id,
          code: norm.catalog[h.idx].code,
          title: norm.catalog[h.idx].title || norm.catalog[h.idx].body.slice(0, 30),
          sim: Math.round(h.score * 100)
        }))
      };
    })
    .filter(Boolean);

  return {
    autoLinks: {
      generatedAt: nowStamp(),
      relThreshold,
      attachThreshold,
      relatedCount: Object.keys(autoRelatedByNote).length,
      autoRelatedByNote
    },
    noteShards,
    digestShards,
    llmTasks: {
      schema: "weread-offline-llm-tasks/v1",
      allowedPurposeTags: norm.allowedPurposeTags,
      standardDomains: norm.standardDomains,
      existingTopicTags: norm.existingTopicTags,
      existingDomains: norm.existingDomains,
      ...(Object.keys(norm.bookMeta).length ? { bookMeta: norm.bookMeta } : {}),
      counts: {
        tagOrHiddenNotes: tagOrHiddenForLlm.length,
        noteShards: noteShards.length,
        attachCandidateNotes: attachCandidatesForLlm.length,
        zettelTasks: zettelTasksForLlm.length,
        pendingBooks: norm.pendingBooks.length,
        pendingDigests: norm.pendingDigests.length,
        digestShards: digestShards.length
      },
      tagOrHiddenNotes: tagOrHiddenForLlm,
      attachCandidateNotes: attachCandidatesForLlm,
      zettelTasks: zettelTasksForLlm,
      pendingBooks: norm.pendingBooks,
      pendingDigests: norm.pendingDigests
    }
  };
}

function applyDomainMapList(arr, domainMap, maxCount = 3) {
  if (!Array.isArray(arr)) return [];
  const hasMap = domainMap && typeof domainMap === "object" && Object.keys(domainMap).length > 0;
  const out = [];
  const seen = new Set();
  for (const raw of arr) {
    const clean = sanitizeTerm(raw, 12);
    if (!clean) continue;
    const mapped = (hasMap && typeof domainMap[clean] === "string" && domainMap[clean].trim())
      ? sanitizeTerm(domainMap[clean], 12)
      : clean;
    if (!mapped) continue;
    const low = mapped.toLowerCase();
    if (seen.has(low)) continue;
    seen.add(low);
    out.push(mapped);
    if (out.length >= maxCount) break;
  }
  return out;
}

export function buildDiffPatch(pkg, autoLinks = {}, llmResults = {}, domainMap = null) {
  const norm = normalizePendingPackage(pkg);
  const stamp = llmResults.generatedAt || nowStamp();
  const autoRel = autoLinks.autoRelatedByNote || {};
  const llmNotes = llmResults.notePatches || {};
  const llmZettels = llmResults.zettelPatches || {};
  const llmBooks = llmResults.bookPatches || {};
  const hasDomainMap = Boolean(domainMap && typeof domainMap === "object" && Object.keys(domainMap).length > 0);

  const notePatches = {};
  const checkedNoteIds = [];

  for (const n of norm.pendingNotes) {
    const lp = llmNotes[n.id] || {};
    const out = {};

    if (n.needTag && lp.tag && norm.allowedPurposeTags.includes(lp.tag)) {
      out.tag = lp.tag;
    }
    const candidateDomains = Array.isArray(lp.aiDomains) && lp.aiDomains.length
      ? applyDomainMapList(lp.aiDomains, domainMap, 3)
      : (hasDomainMap && n.aiDomains.length ? applyDomainMapList(n.aiDomains, domainMap, 3) : []);
    if (candidateDomains.length && !sameStrArr(n.aiDomains, candidateDomains)) {
      out.aiDomains = candidateDomains;
    }
    if (Array.isArray(lp.aiKeywords) && lp.aiKeywords.length) {
      const cleaned = lp.aiKeywords.map((x) => sanitizeTerm(x, 16)).filter(Boolean).slice(0, 4);
      if (cleaned.length && !sameStrArr(n.aiKeywords, cleaned)) out.aiKeywords = cleaned;
    }
    if (Array.isArray(lp.aiAttachHints) && lp.aiAttachHints.length) {
      const hints = lp.aiAttachHints
        .filter((h) => h && norm.zById.has(h.id) && Number(h.score || 0) >= 72)
        .slice(0, 2)
        .map((h) => ({
          id: h.id,
          rel: ["EVIDENCE", "CRITIQUE", "SPARK"].includes(String(h.rel || "").toUpperCase()) ? String(h.rel).toUpperCase() : "EVIDENCE",
          reason: String(h.reason || "").trim().slice(0, 36),
          score: Math.max(72, Math.min(99, Math.round(Number(h.score))))
        }));
      if (hints.length) out.aiAttachHints = hints;
    }
    const rels = Array.isArray(lp.aiRelatedNoteIds) && lp.aiRelatedNoteIds.length
      ? lp.aiRelatedNoteIds
      : (Array.isArray(autoRel[n.id]) ? autoRel[n.id] : []);
    if (rels.length) out.aiRelatedNoteIds = [...new Set(rels.filter((rid) => rid && rid !== n.id))].slice(0, 2);

    if (Object.keys(out).length > 0) {
      notePatches[n.id] = out;
    } else if (n.needLinks) {
      checkedNoteIds.push(n.id);
    }
  }

  // 若提供事后同义词映射表，同时对 allNotesIndex 里需要归一的历史书摘做纯 Diff 替换
  if (hasDomainMap) {
    for (const idxNote of norm.extraIndexNotes) {
      if (!idxNote.aiDomains.length) continue;
      const mapped = applyDomainMapList(idxNote.aiDomains, domainMap, 3);
      if (mapped.length && !sameStrArr(idxNote.aiDomains, mapped)) {
        notePatches[idxNote.id] = { aiDomains: mapped };
      }
    }
  }

  const zettelPatches = {};
  const checkedZettelIds = [];
  for (const task of norm.pendingZettelTasks) {
    const z = norm.zById.get(task.id);
    if (!z) continue;
    const lp = llmZettels[z.id];
    if (!lp || typeof lp !== "object") {
      if (hasDomainMap && Array.isArray(z.aiDomains) && z.aiDomains.length) {
        const mapped = applyDomainMapList(z.aiDomains, domainMap, 4);
        if (mapped.length && !sameStrArr(z.aiDomains, mapped)) {
          zettelPatches[z.id] = { aiMetaHash: computeZettelMetaHash(z.title, z.body), aiDomains: mapped };
          continue;
        }
      }
      checkedZettelIds.push(z.id);
      continue;
    }
    const out = { aiMetaHash: computeZettelMetaHash(z.title, z.body) };
    if ((!z.tags || !z.tags.length) && Array.isArray(lp.tags) && lp.tags.length) out.tags = lp.tags.slice(0, 3);
    if (task.needs.includes("kind") && (lp.cardKind === "concept" || lp.cardKind === "insight")) {
      out.cardKind = lp.cardKind;
      out.aiKindChecked = true;
    } else if (lp.aiKindChecked) {
      out.aiKindChecked = true;
    }
    const zDomains = Array.isArray(lp.aiDomains) && lp.aiDomains.length
      ? applyDomainMapList(lp.aiDomains, domainMap, 4)
      : (hasDomainMap && Array.isArray(z.aiDomains) ? applyDomainMapList(z.aiDomains, domainMap, 4) : []);
    if (zDomains.length && !sameStrArr(z.aiDomains || [], zDomains)) out.aiDomains = zDomains;
    if (Array.isArray(lp.aiKeywords) && lp.aiKeywords.length) {
      const cleaned = lp.aiKeywords.map((x) => sanitizeTerm(x, 16)).filter(Boolean).slice(0, 6);
      if (cleaned.length && !sameStrArr(z.aiKeywords || [], cleaned)) out.aiKeywords = cleaned;
    }
    if (Array.isArray(lp.aiLinkHints) && lp.aiLinkHints.length) {
      const hints = lp.aiLinkHints
        .filter((h) => h && h.id !== z.id && norm.zById.has(h.id))
        .slice(0, 3)
        .map((h) => ({
          id: h.id,
          dir: ["N", "S", "W", "E"].includes(String(h.dir || "").toUpperCase()) ? String(h.dir).toUpperCase() : "W",
          reason: String(h.reason || "").trim().slice(0, 36),
          score: Math.max(60, Math.min(99, Math.round(Number(h.score) || 82)))
        }));
      if (hints.length) out.aiLinkHints = hints;
    }
    zettelPatches[z.id] = out;
  }

  const patch = {
    schema: "weread-ai-enrichment-patch/v1",
    generatedAt: stamp,
    markLinksChecked: true,
    ...((llmResults.replaceDomains || hasDomainMap) ? { replaceDomains: true } : {}),
    ...(llmResults.replaceKeywords ? { replaceKeywords: true } : {}),
    ...(checkedNoteIds.length ? { checkedNoteIds } : {}),
    ...(checkedZettelIds.length ? { checkedZettelIds } : {}),
    notePatches,
    zettelPatches,
    ...(Object.keys(llmBooks).length ? { bookPatches: llmBooks } : {})
  };
  return patch;
}

export function validatePatchAgainstPending(pkg, patch) {
  const errors = [];
  const norm = normalizePendingPackage(pkg);
  if (!patch || patch.schema !== "weread-ai-enrichment-patch/v1") {
    errors.push("schema 必须为 weread-ai-enrichment-patch/v1");
    return { ok: false, errors, stats: {} };
  }

  const noteBookById = new Map();
  const pendingNoteById = new Map();
  for (const n of norm.pendingNotes) {
    noteBookById.set(n.id, n.book);
    pendingNoteById.set(n.id, n);
  }
  for (const n of norm.extraIndexNotes) {
    noteBookById.set(n.id, n.book);
  }

  const notePatches = patch.notePatches || {};
  let attachNotes = 0;
  let relNotes = 0;
  let newTags = 0;
  for (const [nid, p] of Object.entries(notePatches)) {
    if (!noteBookById.has(nid)) {
      errors.push(`notePatches 含未知书摘 ID: ${nid}`);
      continue;
    }
    const orig = pendingNoteById.get(nid);
    if (p.tag) {
      if (orig && !orig.needTag) errors.push(`禁止覆盖已有标签的书摘: ${nid}`);
      if (norm.allowedPurposeTags.length && !norm.allowedPurposeTags.includes(p.tag)) {
        errors.push(`非法用途标签 ${p.tag} (${nid})`);
      }
      newTags++;
    }
    if (Array.isArray(p.aiAttachHints)) {
      if (p.aiAttachHints.length > 2) errors.push(`aiAttachHints 超出 2 条上限: ${nid}`);
      if (p.aiAttachHints.length) attachNotes++;
      for (const h of p.aiAttachHints) {
        if (!norm.zById.has(h.id)) errors.push(`aiAttachHints 幻觉卡片 ID: ${h.id} (${nid})`);
        if (!["EVIDENCE", "CRITIQUE", "SPARK"].includes(String(h.rel || ""))) errors.push(`非法 rel: ${h.rel} (${nid})`);
        if (!h.reason || h.reason.length < 6 || h.reason.length > 36) errors.push(`aiAttachHints reason 长度异常: ${nid}`);
      }
    }
    if (Array.isArray(p.aiRelatedNoteIds)) {
      if (p.aiRelatedNoteIds.length > 2) errors.push(`aiRelatedNoteIds 超出 2 条上限: ${nid}`);
      if (p.aiRelatedNoteIds.length) relNotes++;
      const srcBook = noteBookById.get(nid);
      for (const rid of p.aiRelatedNoteIds) {
        if (rid === nid) errors.push(`aiRelatedNoteIds 自引: ${nid}`);
        else if (!noteBookById.has(rid)) errors.push(`aiRelatedNoteIds 幻觉书摘 ID: ${rid} (${nid})`);
        else if (srcBook && noteBookById.get(rid) === srcBook) errors.push(`aiRelatedNoteIds 同书互链: ${nid} -> ${rid}`);
      }
    }
  }

  for (const nid of (Array.isArray(patch.checkedNoteIds) ? patch.checkedNoteIds : [])) {
    if (!noteBookById.has(nid)) errors.push(`checkedNoteIds 含未知书摘 ID: ${nid}`);
  }

  const zettelPatches = patch.zettelPatches || {};
  let linkHintsTotal = 0;
  for (const [zid, p] of Object.entries(zettelPatches)) {
    const z = norm.zById.get(zid);
    if (!z) {
      errors.push(`zettelPatches 含未知永久卡 ID: ${zid}`);
      continue;
    }
    if (p.aiMetaHash) {
      const expected = computeZettelMetaHash(z.title, z.body);
      if (p.aiMetaHash !== expected) {
        errors.push(`aiMetaHash 不匹配 (${zid}): got ${p.aiMetaHash}, expected ${expected}`);
      }
    }
    if (Array.isArray(p.aiLinkHints)) {
      if (p.aiLinkHints.length > 3) errors.push(`aiLinkHints 超出 3 条上限: ${zid}`);
      linkHintsTotal += p.aiLinkHints.length;
      for (const h of p.aiLinkHints) {
        if (h.id === zid) errors.push(`aiLinkHints 自引: ${zid}`);
        if (!norm.zById.has(h.id)) errors.push(`aiLinkHints 幻觉卡片 ID: ${h.id} (${zid})`);
        if (!["N", "S", "W", "E"].includes(String(h.dir || ""))) errors.push(`非法方位 dir: ${h.dir} (${zid})`);
      }
    }
  }

  const compactBytes = Buffer.byteLength(JSON.stringify(patch), "utf8");
  return {
    ok: errors.length === 0,
    errors: errors.slice(0, 30),
    totalErrors: errors.length,
    stats: {
      compactBytes,
      compactKB: Math.round((compactBytes / 1024) * 10) / 10,
      notePatchCount: Object.keys(notePatches).length,
      checkedOnlyNoteCount: Array.isArray(patch.checkedNoteIds) ? patch.checkedNoteIds.length : 0,
      newTags,
      attachNotes,
      relNotes,
      zettelPatchCount: Object.keys(zettelPatches).length,
      linkHintsTotal,
      bookPatchCount: Object.keys(patch.bookPatches || {}).length
    }
  };
}

// ==================== 4. CLI 入口 ====================
function main() {
  const { pos, flags } = parseCliArgs(process.argv.slice(2));
  const cmd = pos[0];
  if (!cmd || cmd === "-h" || cmd === "--help") {
    console.log("用法:");
    console.log("  node scripts/offline-ai-batch-helper.mjs inspect <pending.json>");
    console.log("  node scripts/offline-ai-batch-helper.mjs prepare <pending.json> --out <workdir>");
    console.log("  node scripts/offline-ai-batch-helper.mjs build-patch <pending.json> --auto <auto-links.json> [--llm <llm-results.json>] --out <patch.json>");
    console.log("  node scripts/offline-ai-batch-helper.mjs validate <pending.json> <patch.json>");
    process.exit(0);
  }

  if (cmd === "inspect") {
    if (!pos[1]) throw new Error("缺少 <pending.json> 路径");
    cmdInspect(pos[1]);
    return;
  }

  if (cmd === "prepare") {
    if (!pos[1]) throw new Error("缺少 <pending.json> 路径");
    const outDir = String(flags.out || "./offline-ai-work");
    const shardsDir = path.join(outDir, "shards");
    fs.mkdirSync(shardsDir, { recursive: true });
    const pkg = JSON.parse(fs.readFileSync(pos[1], "utf8"));
    const t0 = Date.now();
    const { autoLinks, noteShards, digestShards, llmTasks } = runPrepare(pkg, {
      relThreshold: flags["rel-threshold"],
      attachThreshold: flags["attach-threshold"],
      shardSize: flags["shard-size"],
      digestShardSize: flags["digest-shard-size"]
    });
    const autoPath = path.join(outDir, "auto-links.json");
    const tasksPath = path.join(outDir, "llm-tasks.json");
    fs.writeFileSync(autoPath, JSON.stringify(autoLinks));
    fs.writeFileSync(tasksPath, JSON.stringify(llmTasks));
    const pad3 = (n) => String(n).padStart(3, "0");
    noteShards.forEach((sh) => {
      fs.writeFileSync(path.join(shardsDir, `notes_${pad3(sh.shardIndex)}.json`), JSON.stringify(sh));
    });
    digestShards.forEach((sh) => {
      fs.writeFileSync(path.join(shardsDir, `digests_${pad3(sh.shardIndex)}.json`), JSON.stringify(sh));
    });
    console.log(JSON.stringify({
      ok: true,
      elapsedMs: Date.now() - t0,
      autoPath,
      tasksPath,
      shardsDir,
      autoRelatedNotes: autoLinks.relatedCount,
      llmTaskCounts: llmTasks.counts
    }, null, 2));
    return;
  }

  if (cmd === "build-patch") {
    if (!pos[1]) throw new Error("缺少 <pending.json> 路径");
    const pkg = JSON.parse(fs.readFileSync(pos[1], "utf8"));
    const autoLinks = flags.auto ? JSON.parse(fs.readFileSync(String(flags.auto), "utf8")) : {};
    const llmResults = flags.llm ? JSON.parse(fs.readFileSync(String(flags.llm), "utf8")) : {};
    const domainMap = flags["domain-map"] ? JSON.parse(fs.readFileSync(String(flags["domain-map"]), "utf8")) : null;
    const outPath = String(flags.out || "weread-ai-patch.json");
    const patch = buildDiffPatch(pkg, autoLinks, llmResults, domainMap);
    const report = validatePatchAgainstPending(pkg, patch);
    fs.writeFileSync(outPath, JSON.stringify(patch));
    console.log(JSON.stringify({ outPath, validation: report }, null, 2));
    if (!report.ok) process.exit(1);
    return;
  }

  if (cmd === "validate") {
    if (!pos[1] || !pos[2]) throw new Error("用法: validate <pending.json> <patch.json>");
    const pkg = JSON.parse(fs.readFileSync(pos[1], "utf8"));
    const patch = JSON.parse(fs.readFileSync(pos[2], "utf8"));
    const report = validatePatchAgainstPending(pkg, patch);
    console.log(JSON.stringify(report, null, 2));
    if (!report.ok) process.exit(1);
    return;
  }

  throw new Error(`未知子命令: ${cmd}`);
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isDirectRun) {
  try {
    main();
  } catch (err) {
    console.error("ERROR:", err?.message || err);
    process.exit(1);
  }
}
