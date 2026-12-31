# 全站 AI 接口、免费额度与运维手册（AI_ENDPOINTS_MAINTENANCE）

> **用途**：供后续所有云端/本地 AI 会话与项目维护者 1 分钟查清本仓库接入的全部 AI 接口、环境变量名、控制台位置、免费额度上限、历史踩坑与验收命令。
> **安全红线**：本文件**严禁出现任何真实 API Key、访问口令或个人隐私凭证**；所有密钥仅存于 Cloudflare Pages Secrets（Production + Preview）及本地被 `.gitignore` 忽略的 `.dev.vars`。

---

## 一、架构总览（多云免费接力 + 本地离线兜底）

核心代码分布：
- **服务端统一入口**：`functions/api/ai.js`（Cloudflare Pages Function：`POST /api/ai`）
  - 支持 4 种 `action`：`ping`（零消耗连通检测）、`match`（4 处实时语义推荐）、`batch`（5 项增量知识库预标注）、`tts`（Gemini 3.8 自然中文朗读）。
  - **门禁与风控**：仅限 `Authorization: Bearer <AI_ACCESS_KEY>`（常量时间比对）；复用 `FEEDBACK_KV` 实现 **15 分钟 8 次错口令防爆破锁定** + **每日软上限 500 次**（可通过 `AI_DAILY_LIMIT` 覆盖，按 UTC `00:00` 重置）。
  - **防卡死熔断**：单模型限时 12~15 秒快速切换，整次请求 28 秒总熔断。
- **前端云端封装**：`cloud-ai.js`（公开访客零暴露；口令独立存 `localStorage["wr_cf_ai_access_key"]`，绝不进 `appPrefs` 或 `.json` 备份）。
- **语音朗读模块**：`tts-reader.js`（本地离线 Web Speech API + 私人云端 Gemini 3.8 六声线；内置 25 条本机 LRU 音频缓存，失败自动回退本地）。
- **本地离线语义兜底**：`ai-semantic.js` + `ai-semantic-worker.js`（浏览器端 24MB 量化版 `bge-small-zh-v1.5`，WebGPU/WASM，断网可用、0 费用）。
- **离线强 AI 批处理脚本**：`scripts/offline-ai-batch-helper.mjs`（100% 书库通用零依赖，处理全量/增量 `weread-ai-pending-export/v2`）。

---

## 二、5 大云端免费通道 + 语音与本地模型明细

| 通道 | 环境变量名（Secret） | 默认接口地址 / 绑定 | 当前模型池 | 免费额度与有效期 | 已知限制与历史踩坑 |
|---|---|---|---|---|---|
| **1. 智谱 BigModel** | `ZHIPU_API_KEY`<br>*(可选 `ZHIPU_MODEL` / `ZHIPU_BASE_URL`)* | `https://open.bigmodel.cn/api/paas/v4/chat/completions` | `glm-4.7-flash`、`glm-4.5-flash`、`glm-4-flash-250414` | **永久免费**（不扣费） | 高峰期偶发 429 限流，会自动无缝切下一家；`glm-4.5/4.7` 传 `thinking: { type: "disabled" }` 提速（若返回 400 会自动退回标准参数重试）。 |
| **2. 魔搭 ModelScope** | `MODELSCOPE_API_KEY`<br>*(可选 `MODELSCOPE_MODEL` / `MODELSCOPE_BASE_URL`)* | `https://api-inference.modelscope.cn/v1/chat/completions` | 实时：`Qwen/Qwen3.8-Flash-Next`、`Qwen/Qwen3.8-27B`、`Qwen/Qwen2.5-72B-Instruct`<br>批处理额外含 `Qwen/Qwen3.5-122B-A10B` | 约 **2,000 次/天免费**（实测 ~1.1s 极快） | 按自然日限额，超额自动降级；Qwen3 系列传 `enable_thinking: false` 提速。 |
| **3. 腾讯 TokenHub（新加坡）** | `HUNYUAN_API_KEY`<br>*(可选 `HUNYUAN_MODEL` / `HUNYUAN_BASE_URL`)* | `https://tokenhub-intl.tencentmaas.com/v1/chat/completions`<br>*(广州地域可覆写为 `https://tokenhub.tencentmaas.com/v1`)* | `hy4-flash` | 新人免费体验包 **100 万 Tokens**（新加坡已领，**有效期至 2027-12-31**）；后付费关闭，用完即停绝不扣钱 | ⚠️ **重大踩坑记录**：旧混元控制台 `api.hunyuan.cloud.tencent.com` 与永久免费 `hunyuan-lite` 已于 **2026-09-30 停服下线**，旧地址报 `Incorrect API key provided`！TokenHub Key **不可跨地域调用**（新加坡 Key 必须连 `tokenhub-intl`）；且注意在控制台编辑 Key 的「每日 Tokens 限额」，避免默认 10K 限额过低。 |
| **4. Cloudflare Workers AI** | 无需 Key，靠 `wrangler.toml` 原生 `[ai] binding = "AI"` | Workers AI 边缘原生调用 | `@cf/google/gemma-4-26b-a4b-it`、`@cf/zai-org/glm-4.7-flash` | **每天 10,000 Neurons 免费**（UTC 00:00 重置），零数据留存最私密 | ⚠️ **重大踩坑记录**：① `wrangler.toml` 的 `compatibility_date` 绝不能超过 Cloudflare 服务器当前 UTC 日期，否则 Pages 构建直接 Failure（已固定为 `"2026-12-01"`）；② `@cf/myshell-ai/melotts` 中文 TTS 已于 **2026-11-20 退役（报错 5028）**，已彻底移除。 |
| **5. Google AI Studio（Gemini）** | `GEMINI_API_KEY`<br>*(可选 `GEMINI_MODEL`)* | 文本：`generativelanguage.googleapis.com/v1beta/models/{m}:generateContent`<br>语音：`generativelanguage.googleapis.com/v1beta/interactions` | 文本 6 模型：`gemini-3.8-flash`、`gemini-4-hydrogen`、`gemini-3.6-flash`、`gemini-3.5-flash-lite`、`gemma-4-26b-a4b-it`、`gemma-4-31b-it`<br>语音：`gemini-3.8-flash-tts`（6 声线：`Kore / Aoede / Leda / Puck / Charon / Fenrir`） | 免费层各模型独立 RPD 配额；语音朗读免费可用（单次限 480 字，服务端自动给 raw PCM 封装 44 字节 RIFF WAV 头） | ⚠️ **重大踩坑记录**：① 必须绑定**纯免费、未绑卡**的项目 Key（当前项目名 `weread-notes-pwa`），绝不关联绑卡计费项目；② `gemini-2.0-flash-lite` 已下线、`gemini-2.5-flash` 已废弃；③ `gemini-3.5/3.8/4` 不可传 `thinkingConfig.thinkingBudget: 0`（会导致报错拖穿超时）；④ 免费层输入数据可能用于模型改进，切勿写入密码/财务等绝密隐私。 |
| **6. 本地离线向量 & 本地朗读** | 无 | 浏览器本地（IndexedDB / WebGPU / Web Speech API） | 向量：`bge-small-zh-v1.5` (24MB 量化)；朗读：系统原生语音包 | **永久 0 费用、断网可用** | 安卓 Chrome 的 `speechSynthesis` 仅暴露 1 个系统默认中文音色（多个 `zh__#Hans` 变体实为同音色，已在 `tts-reader.js` 自动折叠）；需同步手势触发 `speak()` 不可包 `setTimeout`。 |

---

## 三、各平台控制台与 Key 查看/维护直达位置

| 平台 | 控制台直达网址 | 维护要点 |
|---|---|---|
| **Cloudflare Pages · 预览环境变量 (`feat/v2.4`)** | `https://dash.cloudflare.com/b07411fa50c8f12fba7a898491a38f79/pages/view/weread-notes-pwa/settings/preview` | 修改预览环境变量后，**必须**去 Deployments 对 `feat/v2.4` 最新部署点 **Retry deployment**（或推送新提交）才会生效。 |
| **Cloudflare Pages · 生产环境变量 (`main`)** | `https://dash.cloudflare.com/b07411fa50c8f12fba7a898491a38f79/pages/view/weread-notes-pwa/settings/production` | `wrangler pages secret put` 仅作用于 Production，不影响 Preview。注：历史曾有带空格变量 `Gemini API Key`，主站上线前应统一为 `GEMINI_API_KEY`。 |
| **Cloudflare Pages · 部署记录** | `https://dash.cloudflare.com/b07411fa50c8f12fba7a898491a38f79/pages/view/weread-notes-pwa/deployments` | 查看 `feat/v2.4` 构建日志或执行 Retry deployment。 |
| **Cloudflare Pages · 访问策略** | `https://dash.cloudflare.com/b07411fa50c8f12fba7a898491a38f79/pages/view/weread-notes-pwa/settings/general` | Preview Access Policy 需保持关闭，否则公开访问预览链接会被 Cloudflare Access 拦截。 |
| **智谱 BigModel** | `https://open.bigmodel.cn/usercenter/apikeys` | 查看/新建/轮换 `ZHIPU_API_KEY`。 |
| **魔搭 ModelScope** | `https://modelscope.cn/my/myaccesstoken` | 查看/刷新 `MODELSCOPE_API_KEY`（`ms-` 开头）。 |
| **腾讯云 TokenHub（新加坡）** | Key 管理：`https://console.cloud.tencent.com/tokenhub/apikey?regionId=9`<br>免费额度与后付费开关：`https://console.cloud.tencent.com/tokenhub/open-management?regionId=9` | 保持地域为 **新加坡 (`regionId=9`)**；保持「按量计费/后付费」关闭；可编辑 Key 的每日 Tokens 限额；免费包到期日 `2027-12-31`。 |
| **Google AI Studio** | `https://aistudio.google.com/apikey` | 核对免费项目 `weread-notes-pwa` 下的 `GEMINI_API_KEY`（确认 Billing 状态为 Free tier）。 |

---

## 四、标准运维脚本与验收流程

1. **交互式配置并实测国内 3 家 Key（写入本地 `.dev.vars`）**：
   ```bash
   node scripts/setup-cn-ai-keys.mjs
   ```
   *(说明：`.dev.vars` 已在 `.gitignore` 忽略，绝不可提交 Git；如本机未登录 `wrangler`，推送环节选 `N` 并在 Cloudflare 后台粘贴为 `Secret` 加密变量。)*
2. **线上零消耗通道验收（推荐每次改完环境变量或推送部署后跑一次）**：
   - 浏览器打开 `https://feat-v2-4.weread-notes-pwa.pages.dev` → `⚙️ 设置 → 🛠️ 偏好工具 → ☁️ 私人云端 AI` → 点击 **「🔐 保存并验证连接」**；
   - 正常应返回类似：
     `验证通过 · 已就绪：智谱 BigModel (3模型) + 魔搭 ModelScope (4模型) + 腾讯 TokenHub (1模型) + Cloudflare Workers AI (2模型) + Google AI Studio (6模型)`。
3. **大规模离线批处理（书摘打标 / 隐形词 / A+B 预制连接）**：
   - 在设置页点「📦 导出未处理数据 (.json)」拿到 `weread-ai-pending-export/v2`，配合通用零依赖脚本 `scripts/offline-ai-batch-helper.mjs`（`inspect → prepare → build-patch → validate`）生成精简 Diff 补丁导回；
   - 通用 36 词一级学科底座定义在 `functions/api/ai.js`、`cloud-ai.js`、`scripts/offline-ai-batch-helper.mjs` 三处，修改时须保持同步。

---

## 五、路由策略速查（`functions/api/ai.js` -> `buildModelRoute`）

- **`auto`（默认自动接力）**：已配国内免费 Key 时，优先让大额度国内池（智谱 / 魔搭 / 腾讯）与高速海外池（Gemini 3.5 Flash-Lite / Cloudflare Gemma-4）交替分流；未配国内 Key 时自动退回海外双云。
- **`cn_first`（国内免费优先）**：智谱 ↔ 魔搭 ↔ 腾讯 TokenHub 交叉接力，全部限流或异常时自动降级到 Gemini → Cloudflare。
- **`gemini_first`**：优先 Google AI Studio 6 模型池 → 国内免费池 → Cloudflare。
- **`cf_only`**：仅走 Cloudflare Workers AI（严格零数据留存）。
