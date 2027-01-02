---
description: 多会话远端版本前置检查、非技术用户沟通规范与项目开发红线
---

# 项目协作与开发规则

## 1. 每次对话开场必查线上最新版本（多会话防脱节）

用户在多个会话窗口（云端与本地）交替维护本项目，因此在**每次新对话开始、恢复对话或动手分析/修改代码前**，必须先执行远端版本检查：

1. 运行 `git fetch origin` 并查看当前分支与所有远端活跃分支最新提交：
   ```bash
   git fetch origin && git status -sb && git for-each-ref --sort=-committerdate --format='%(refname:short) %(objectname:short) %(committerdate:short) %(subject)' refs/remotes/origin
   ```
2. **如当前分支落后于远端**且本地工作区干净，先执行 `git pull --ff-only` 同步至最新；若本地有未提交改动，先汇报差异再说明影响并询问处理方式。
3. **如远端存在更新的功能分支**（例如提交时间更新的 `origin/feat/*`），必须第一时间向用户汇报各活跃分支差异，用通俗语言说明切换分支的影响与建议，确认后再动手改代码。

## 2. 面向非技术用户的沟通与决策规范

用户不熟悉编程、Git 与网络技术细节。凡是需要用户做选择、确认方案或决定下一步操作时，**严禁只抛出技术选项或术语让用户自己挑**，必须按以下结构沟通：

1. **先讲效果**：用日常白话说明做成之后，用户实际使用页面会看到什么变化、解决什么痛点；
2. **再讲改后的可能影响与代价**：明确说明会不会影响现有数据/旧功能、有没有明显副作用（如变慢、需额外注册或填密钥、只对某个版本生效等）；同时讲清**不改会怎样**，不要只扔看不懂的底层代码修法细节；
3. **给出默认推荐**：直接给出最稳妥的推荐做法及理由，让用户只需确认「按推荐来」或指出不想接受的代价，而不是自己做技术判断。

## 3. 分支安全与发版一致性

- **严禁直接向 `main` 分支提交或推送未验收改动**，日常迭代一律在确认后的功能/预览分支进行。
- 涉及前端改动发版时，**严禁只改 `version.json`**：必须同步更新 `app.js`（`APP_VERSION` / `APP_BUILD`）与 `sw.js`（`CACHE_NAME`），并在每次 `git commit` / `git push` 前强制运行：
  ```bash
  node scripts/check-version-sync.mjs
  ```
  （若改了 `version.json`，可直接跑 `node scripts/check-version-sync.mjs --sync` 一键对齐三处，校验不通过严禁推送，杜绝线上无限循环弹出“发现新版本”且无法更新的故障）；同时保持 `manual.js`（全站 `❓` 说明单一真相源）与 [DESIGN_RULES.md](./DESIGN_RULES.md) 一致。
- 涉及任何云端/本地 AI 模型、免费额度、环境变量 Key、语音朗读或 Cloudflare Pages 运维变更时，必须先查阅并同步更新根目录的 [AI_ENDPOINTS_MAINTENANCE.md](./AI_ENDPOINTS_MAINTENANCE.md)（严禁在其中写入任何明文密钥）。
