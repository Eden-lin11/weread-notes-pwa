// Cloudflare Pages Function: POST /api/feedback
// 接收前端用户反馈 -> 暂存至 FEEDBACK_KV（30天过期）-> 生成 HMAC-SHA256 签名采纳链接 -> 推送企业微信机器人

const KV_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 天
const MAX_CONTENT_LENGTH = 5000;
const MAX_CONTACT_LENGTH = 200;
const MAX_META_LENGTH = 500;
const WECOM_PREVIEW_MAX_CHARS = 1200;

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type"
};

function jsonRes(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...CORS_HEADERS
    }
  });
}

function formatBeijingTime(date = new Date()) {
  const bj = new Date(date.getTime() + 8 * 3600 * 1000);
  const pad = (n) => String(n).padStart(2, "0");
  return `${bj.getUTCFullYear()}-${pad(bj.getUTCMonth() + 1)}-${pad(bj.getUTCDate())} ${pad(bj.getUTCHours())}:${pad(bj.getUTCMinutes())}:${pad(bj.getUTCSeconds())}`;
}

function sanitizeText(value, maxLen) {
  return String(value ?? "").trim().slice(0, maxLen);
}

// 使用 Web Crypto API 计算 HMAC-SHA256 十六进制签名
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

function escapeWeComMarkdownInline(str) {
  return String(str || "")
    .replace(/\r?\n/g, " ")
    .replace(/[<>]/g, (ch) => (ch === "<" ? "＜" : "＞"));
}

function buildWeComMarkdown(record, adoptUrl) {
  // 企业微信 Markdown 单条上限 4096 字节，超长正文在通知中截断，完整内容保留在 KV 中供建 Issue 使用
  const previewContent =
    record.content.length > WECOM_PREVIEW_MAX_CHARS
      ? `${record.content.slice(0, WECOM_PREVIEW_MAX_CHARS)}...\n\n>（内容较长已截断预览，采纳后完整写入 GitHub Issue）`
      : record.content;

  const quotedBody = previewContent
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join("\n");

  const lines = [
    `### 📬 收到新的用户反馈`,
    ``,
    quotedBody,
    ``,
    `- **联系方式**：${escapeWeComMarkdownInline(record.contact) || "未填写"}`,
    `- **来源页面**：${escapeWeComMarkdownInline(record.page) || "未知"}`,
    `- **App 版本**：\`${escapeWeComMarkdownInline(record.appVersion) || "未知"}\``,
    `- **提交时间**：${record.createdAtCn} (UTC+8)`,
    ``,
    `[✅ 采纳并转为 GitHub Issue](${adoptUrl})`
  ];

  return lines.join("\n");
}

export async function onRequest(context) {
  const { request, env } = context;

  // 处理 CORS 预检请求
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: CORS_HEADERS
    });
  }

  if (request.method !== "POST") {
    return jsonRes({ ok: false, error: "仅支持 POST 请求" }, 405);
  }

  // 检查必备绑定与环境变量
  const kv = env && env.FEEDBACK_KV;
  const signingSecret = env && env.SIGNING_SECRET ? String(env.SIGNING_SECRET).trim() : "";
  const wecomWebhookUrl = env && env.WECOM_WEBHOOK_URL ? String(env.WECOM_WEBHOOK_URL).trim() : "";

  if (!kv) {
    return jsonRes({ ok: false, error: "服务端未绑定 FEEDBACK_KV" }, 500);
  }
  if (!signingSecret) {
    return jsonRes({ ok: false, error: "服务端未配置 SIGNING_SECRET" }, 500);
  }
  if (!wecomWebhookUrl) {
    return jsonRes({ ok: false, error: "服务端未配置 WECOM_WEBHOOK_URL" }, 500);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonRes({ ok: false, error: "请求体不是合法的 JSON" }, 400);
  }

  const content = sanitizeText(body && body.content, MAX_CONTENT_LENGTH);
  if (!content) {
    return jsonRes({ ok: false, error: "反馈内容不能为空" }, 400);
  }

  const contact = sanitizeText(body && body.contact, MAX_CONTACT_LENGTH);
  const page = sanitizeText(body && body.page, MAX_META_LENGTH);
  const userAgent = sanitizeText(
    (body && body.userAgent) || request.headers.get("User-Agent") || "",
    MAX_META_LENGTH
  );
  const appVersion = sanitizeText(body && body.appVersion, 64);

  const id = crypto.randomUUID();
  const now = new Date();
  const record = {
    id,
    status: "pending",
    content,
    contact,
    page,
    userAgent,
    appVersion,
    createdAt: now.toISOString(),
    createdAtCn: formatBeijingTime(now),
    issueUrl: "",
    adoptedAt: ""
  };

  try {
    // 1. 暂存到 KV（30 天过期）
    await kv.put(`fb:${id}`, JSON.stringify(record), {
      expirationTtl: KV_TTL_SECONDS
    });

    // 2. 生成签名采纳链接
    const sig = await signFeedbackId(id, signingSecret);
    const origin = new URL(request.url).origin;
    const adoptUrl = `${origin}/api/feedback/adopt?id=${encodeURIComponent(id)}&sig=${sig}`;

    // 3. 推送企业微信机器人 Markdown 消息
    const markdownContent = buildWeComMarkdown(record, adoptUrl);
    const wecomRes = await fetch(wecomWebhookUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=utf-8"
      },
      body: JSON.stringify({
        msgtype: "markdown",
        markdown: {
          content: markdownContent
        }
      })
    });

    if (!wecomRes.ok) {
      return jsonRes(
        { ok: false, error: `推送通知失败（HTTP ${wecomRes.status}）` },
        502
      );
    }

    const wecomData = await wecomRes.json().catch(() => null);
    if (wecomData && typeof wecomData.errcode === "number" && wecomData.errcode !== 0) {
      return jsonRes(
        { ok: false, error: `企业微信机器人返回错误（${wecomData.errcode}）` },
        502
      );
    }

    return jsonRes({ ok: true, id }, 200);
  } catch (err) {
    return jsonRes(
      { ok: false, error: `提交反馈失败：${err && err.message ? err.message : "未知错误"}` },
      500
    );
  }
}
