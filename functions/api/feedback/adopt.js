// Cloudflare Pages Function: GET/POST /api/feedback/adopt
// GET 校验签名并返回确认页（防链接预览自动建单）；POST 才调用 GitHub API 创建 Issue 并回写 KV

const KV_TTL_SECONDS = 30 * 24 * 60 * 60; // 采纳后保留记录 30 天，防止重复点击再次建单

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function htmlRes(html, status = 200) {
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });
}

function renderMobilePage({ title, badge, badgeBg, badgeColor, heading, description, detailHtml = "", actionUrl = "", actionText = "", formHtml = "" }) {
  const safeActionUrl = actionUrl && /^https?:\/\//i.test(actionUrl) ? escapeHtml(actionUrl) : "";
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
  <title>${escapeHtml(title)}</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      padding: 20px 16px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", sans-serif;
      background: #f5f6f8;
      color: #1f2937;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .card {
      width: 100%;
      max-width: 460px;
      background: #ffffff;
      border: 1px solid #e5e7eb;
      border-radius: 16px;
      padding: 24px 20px;
      box-shadow: 0 10px 28px rgba(15, 23, 42, 0.08);
    }
    .badge {
      display: inline-block;
      padding: 4px 10px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 700;
      background: ${badgeBg};
      color: ${badgeColor};
      margin-bottom: 12px;
    }
    h1 {
      margin: 0 0 10px;
      font-size: 20px;
      line-height: 1.35;
      color: #111827;
    }
    .desc {
      margin: 0 0 16px;
      font-size: 14px;
      line-height: 1.65;
      color: #4b5563;
    }
    .detail {
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      border-radius: 10px;
      padding: 12px 14px;
      font-size: 13px;
      line-height: 1.65;
      color: #334155;
      margin-bottom: 18px;
      word-break: break-word;
      white-space: pre-wrap;
    }
    .btn {
      display: block;
      width: 100%;
      text-align: center;
      padding: 12px 16px;
      border: none;
      border-radius: 10px;
      background: #2563eb;
      color: #ffffff;
      text-decoration: none;
      font-size: 15px;
      font-weight: 600;
      cursor: pointer;
    }
    .btn:disabled { opacity: 0.6; cursor: not-allowed; }
    .btn:active { opacity: 0.9; }
    .meta {
      margin-top: 14px;
      font-size: 12px;
      color: #9ca3af;
      text-align: center;
    }
  </style>
</head>
<body>
  <main class="card">
    <div class="badge">${escapeHtml(badge)}</div>
    <h1>${escapeHtml(heading)}</h1>
    <p class="desc">${escapeHtml(description)}</p>
    ${detailHtml ? `<div class="detail">${detailHtml}</div>` : ""}
    ${formHtml || (safeActionUrl ? `<a class="btn" href="${safeActionUrl}" target="_blank" rel="noopener noreferrer">${escapeHtml(actionText || "查看 GitHub Issue")}</a>` : "")}
    <div class="meta">weread-notes-pwa · 反馈采纳确认</div>
  </main>
</body>
</html>`;
}

// 计算 HMAC-SHA256 十六进制签名
async function signFeedbackId(id, secret) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(id));
  return Array.from(new Uint8Array(signature))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

// 常量时间字符串比较，防止签名校验时序侧信道泄露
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

function buildIssueTitle(content) {
  const firstLine = String(content || "")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .find(Boolean) || "用户反馈";
  const shortText = firstLine.length > 50 ? `${firstLine.slice(0, 50)}…` : firstLine;
  return `[反馈] ${shortText}`;
}

function escapeMdCell(str, fallback = "") {
  const s = String(str || "").replace(/[\r\n]+/g, " ").replace(/\|/g, "\\|").replace(/`/g, "'").trim();
  return s || fallback;
}

function sanitizeIssueMarkdownBody(content) {
  // 用 4 反引号代码块隔离用户正文，防止反馈中含 Markdown/HTML 注入破坏 Issue 排版
  const safe = String(content || "（无内容）").replace(/````/g, "` ` ` `");
  return `\`\`\`\`text\n${safe}\n\`\`\`\``;
}

function buildIssueBody(record) {
  // 隐私保护：联系方式与 User-Agent 仅在飞书内部通知可见，绝不写入可能公开的 GitHub Issue
  const lines = [
    `## 反馈内容`,
    ``,
    sanitizeIssueMarkdownBody(record.content),
    ``,
    `---`,
    ``,
    `## 上下文信息`,
    ``,
    `| 字段 | 值 |`,
    `| --- | --- |`,
    `| 反馈 ID | \`${escapeMdCell(record.id)}\` |`,
    `| 来源页面 | ${escapeMdCell(record.page, "未知")} |`,
    `| App 版本 | \`${escapeMdCell(record.appVersion, "未知")}\` |`,
    `| 提交时间 | ${escapeMdCell(record.createdAtCn || record.createdAt, "未知")} (UTC+8) |`
  ];
  return lines.join("\n");
}

export async function onRequest(context) {
  const { request, env } = context;

  if (request.method !== "GET" && request.method !== "POST") {
    return htmlRes(
      renderMobilePage({
        title: "请求方式不支持",
        badge: "405 Method Not Allowed",
        badgeBg: "#fef2f2",
        badgeColor: "#dc2626",
        heading: "仅支持 GET / POST 访问",
        description: "请通过飞书卡片中的采纳按钮打开此页面。"
      }),
      405
    );
  }

  const url = new URL(request.url);
  let id = (url.searchParams.get("id") || "").trim();
  let sig = (url.searchParams.get("sig") || "").trim().toLowerCase();
  if (request.method === "POST" && (!id || !sig)) {
    try {
      const form = await request.formData();
      id = String(form.get("id") || "").trim();
      sig = String(form.get("sig") || "").trim().toLowerCase();
    } catch {}
  }

  const kv = env && env.FEEDBACK_KV;
  const signingSecret = env && env.SIGNING_SECRET ? String(env.SIGNING_SECRET).trim() : "";
  const githubRepo = env && env.GITHUB_REPO ? String(env.GITHUB_REPO).trim() : "";
  const githubToken = env && env.GITHUB_TOKEN ? String(env.GITHUB_TOKEN).trim() : "";

  // 1. 校验签名与参数
  if (!id || !sig || !signingSecret) {
    return htmlRes(
      renderMobilePage({
        title: "无权访问",
        badge: "403 Forbidden",
        badgeBg: "#fef2f2",
        badgeColor: "#dc2626",
        heading: "签名校验未通过",
        description: "链接缺少必要参数或服务端未配置签名密钥，拒绝访问。"
      }),
      403
    );
  }

  const expectedSig = await signFeedbackId(id, signingSecret);
  if (!timingSafeEqualStr(sig, expectedSig)) {
    return htmlRes(
      renderMobilePage({
        title: "无权访问",
        badge: "403 Forbidden",
        badgeBg: "#fef2f2",
        badgeColor: "#dc2626",
        heading: "链接签名无效",
        description: "该采纳链接签名校验失败，可能已被篡改或密钥不匹配。"
      }),
      403
    );
  }

  if (!kv) {
    return htmlRes(
      renderMobilePage({
        title: "服务未就绪",
        badge: "500 Config Error",
        badgeBg: "#fef2f2",
        badgeColor: "#dc2626",
        heading: "未绑定 FEEDBACK_KV",
        description: "请先在 Cloudflare Pages 与 wrangler.toml 中完成 FEEDBACK_KV 绑定。"
      }),
      500
    );
  }

  // 2. 从 KV 读取反馈记录
  const kvKey = `fb:${id}`;
  const rawRecord = await kv.get(kvKey);
  if (!rawRecord) {
    return htmlRes(
      renderMobilePage({
        title: "反馈不存在或已过期",
        badge: "404 Not Found",
        badgeBg: "#fffbeb",
        badgeColor: "#b45309",
        heading: "未找到该条反馈",
        description: "记录可能已超过 30 天保存期而被自动清理，或反馈 ID 无效。"
      }),
      404
    );
  }

  let record;
  try {
    record = JSON.parse(rawRecord);
  } catch {
    return htmlRes(
      renderMobilePage({
        title: "数据格式异常",
        badge: "500 Data Error",
        badgeBg: "#fef2f2",
        badgeColor: "#dc2626",
        heading: "反馈记录解析失败",
        description: "KV 中保存的记录不是有效的 JSON 格式。"
      }),
      500
    );
  }

  // 3. 防重复创建：若已采纳，直接展示原 Issue 链接
  if (record.status === "adopted") {
    return htmlRes(
      renderMobilePage({
        title: "反馈已采纳",
        badge: "已处理 · 防重复",
        badgeBg: "#eef2ff",
        badgeColor: "#4338ca",
        heading: "该反馈此前已被采纳",
        description: "无需重复创建 GitHub Issue，点击下方按钮可直接查看原 Issue。",
        detailHtml: escapeHtml(record.content || ""),
        actionUrl: record.issueUrl || "",
        actionText: "打开原 GitHub Issue →"
      }),
      200
    );
  }

  // 3.5 GET 请求仅展示确认页，防止链接预览/预抓取误创建 Issue
  if (request.method === "GET") {
    const confirmForm = `<form method="POST" action="${escapeHtml(url.pathname)}" onsubmit="var b=this.querySelector('button');if(b){b.disabled=true;b.textContent='正在创建 Issue…';}">
      <input type="hidden" name="id" value="${escapeHtml(id)}" />
      <input type="hidden" name="sig" value="${escapeHtml(sig)}" />
      <button type="submit" class="btn">✅ 确认采纳并创建 GitHub Issue</button>
    </form>`;
    return htmlRes(
      renderMobilePage({
        title: "确认采纳反馈",
        badge: "待确认",
        badgeBg: "#eff6ff",
        badgeColor: "#1d4ed8",
        heading: "确认将此反馈转为 GitHub Issue？",
        description: `点击下方按钮后将写入仓库 ${githubRepo || "（未配置）"} 并标记为已采纳。`,
        detailHtml: escapeHtml(record.content || ""),
        formHtml: confirmForm
      }),
      200
    );
  }

  // 4. 校验 GitHub 配置并创建 Issue
  if (!githubRepo || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(githubRepo) || !githubToken) {
    return htmlRes(
      renderMobilePage({
        title: "GitHub 配置缺失",
        badge: "500 Config Error",
        badgeBg: "#fef2f2",
        badgeColor: "#dc2626",
        heading: "服务端缺少 GitHub 配置",
        description: "请检查环境变量 GITHUB_REPO（格式 owner/repo）与 GITHUB_TOKEN 是否已配置。"
      }),
      500
    );
  }

  try {
    const ghRes = await fetch(`https://api.github.com/repos/${githubRepo}/issues`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${githubToken}`,
        Accept: "application/vnd.github+json",
        "User-Agent": "weread-notes-pwa-feedback",
        "X-GitHub-Api-Version": "2022-11-28",
        "Content-Type": "application/json; charset=utf-8"
      },
      body: JSON.stringify({
        title: buildIssueTitle(record.content),
        body: buildIssueBody(record),
        labels: ["feedback", "approved"]
      }),
      signal: AbortSignal.timeout(12000)
    });

    if (!ghRes.ok) {
      const errBody = await ghRes.json().catch(() => null);
      const errMsg = errBody && errBody.message ? errBody.message : `HTTP ${ghRes.status}`;
      return htmlRes(
        renderMobilePage({
          title: "创建 Issue 失败",
          badge: `GitHub Error (${ghRes.status})`,
          badgeBg: "#fef2f2",
          badgeColor: "#dc2626",
          heading: "调用 GitHub API 失败",
          description: `无法在仓库 ${githubRepo} 创建 Issue：${errMsg}`
        }),
        502
      );
    }

    const issue = await ghRes.json();
    const issueUrl = String(issue && issue.html_url ? issue.html_url : "");
    const issueNumber = issue && issue.number ? `#${issue.number}` : "";

    // 5. 更新 KV 状态为 adopted 并持久化 issueUrl（KV 瞬时失败不掩盖已建单结果）
    const updatedRecord = {
      ...record,
      status: "adopted",
      issueUrl,
      issueNumber: issue && issue.number ? issue.number : null,
      adoptedAt: new Date().toISOString()
    };
    try {
      await kv.put(kvKey, JSON.stringify(updatedRecord), {
        expirationTtl: KV_TTL_SECONDS
      });
    } catch (kvErr) {
      console.error("adopt kv.put failed:", kvErr);
    }

    return htmlRes(
      renderMobilePage({
        title: "已采纳并创建 Issue",
        badge: `✅ 采纳成功 ${issueNumber}`.trim(),
        badgeBg: "#dcfce7",
        badgeColor: "#15803d",
        heading: "已正式创建 GitHub Issue",
        description: `该条反馈已同步至 ${githubRepo}（已打上 feedback、approved 标签）。`,
        detailHtml: escapeHtml(record.content || ""),
        actionUrl: issueUrl,
        actionText: "前往查看 GitHub Issue →"
      }),
      200
    );
  } catch (err) {
    return htmlRes(
      renderMobilePage({
        title: "处理失败",
        badge: "500 Internal Error",
        badgeBg: "#fef2f2",
        badgeColor: "#dc2626",
        heading: "采纳流程发生异常",
        description: err && err.message ? err.message : "未知服务端错误，请稍后重试。"
      }),
      500
    );
  }
}
