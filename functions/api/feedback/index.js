// Cloudflare Pages Function: POST /api/feedback
// 接收前端用户反馈 -> 暂存至 FEEDBACK_KV（30天过期）-> 生成 HMAC-SHA256 签名采纳链接 -> 推送飞书自定义机器人交互卡片

const KV_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 天
const MAX_CONTENT_LENGTH = 5000;
const MAX_CONTACT_LENGTH = 200;
const MAX_META_LENGTH = 500;
const MAX_BODY_BYTES = 20480;
const FEISHU_PREVIEW_MAX_CHARS = 1500;

function getCorsHeaders(request) {
  const reqOrigin = request && request.headers ? (request.headers.get("Origin") || "") : "";
  const selfOrigin = request && request.url ? new URL(request.url).origin : "";
  const headers = {
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type"
  };
  if (reqOrigin && reqOrigin === selfOrigin) {
    headers["Access-Control-Allow-Origin"] = reqOrigin;
    headers["Vary"] = "Origin";
  }
  return headers;
}

function jsonRes(data, status = 200, request = null) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...getCorsHeaders(request)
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

// 使用 Web Crypto API 计算 HMAC-SHA256 十六进制签名（用于采纳链接校验）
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

// 计算飞书自定义机器人「签名校验」所需的 Base64 签名
// 飞书官方算法：以 `${timestamp}\n${secret}` 作为密钥，对空消息做 HMAC-SHA256，再 Base64 编码
async function signFeishuWebhook(timestamp, secret) {
  const encoder = new TextEncoder();
  const stringToSign = `${timestamp}\n${secret}`;
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(stringToSign),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign("HMAC", key, new Uint8Array(0));
  const bytes = new Uint8Array(signature);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function escapeLarkMdInline(str) {
  return String(str || "")
    .replace(/\r?\n/g, " ")
    .replace(/[<>]/g, (ch) => (ch === "<" ? "＜" : "＞"));
}

function buildFeishuCardPayload(record, adoptUrl) {
  // 卡片预览适当截断超长正文，完整内容保留在 KV 中供采纳后写入 GitHub Issue
  const previewContent =
    record.content.length > FEISHU_PREVIEW_MAX_CHARS
      ? `${record.content.slice(0, FEISHU_PREVIEW_MAX_CHARS)}...\n\n（内容较长已截断预览，点击下方按钮采纳后完整写入 GitHub Issue）`
      : record.content;

  return {
    msg_type: "interactive",
    card: {
      config: {
        wide_screen_mode: true
      },
      header: {
        template: "blue",
        title: {
          tag: "plain_text",
          content: "📬 收到新的用户反馈"
        }
      },
      elements: [
        {
          tag: "div",
          text: {
            tag: "lark_md",
            content: "**反馈内容**"
          }
        },
        {
          tag: "div",
          text: {
            tag: "plain_text",
            content: previewContent
          }
        },
        {
          tag: "hr"
        },
        {
          tag: "div",
          fields: [
            {
              is_short: true,
              text: {
                tag: "lark_md",
                content: `**联系方式**\n${escapeLarkMdInline(record.contact) || "未填写"}`
              }
            },
            {
              is_short: true,
              text: {
                tag: "lark_md",
                content: `**App 版本**\n${escapeLarkMdInline(record.appVersion) || "未知"}`
              }
            },
            {
              is_short: true,
              text: {
                tag: "lark_md",
                content: `**来源页面**\n${escapeLarkMdInline(record.page) || "未知"}`
              }
            },
            {
              is_short: true,
              text: {
                tag: "lark_md",
                content: `**提交时间**\n${record.createdAtCn}`
              }
            }
          ]
        },
        {
          tag: "action",
          actions: [
            {
              tag: "button",
              text: {
                tag: "plain_text",
                content: "✅ 采纳并转为 GitHub Issue"
              },
              type: "primary",
              url: adoptUrl
            }
          ]
        }
      ]
    }
  };
}

export async function onRequest(context) {
  const { request, env } = context;

  // 处理 CORS 预检请求
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: getCorsHeaders(request)
    });
  }

  if (request.method !== "POST") {
    return jsonRes({ ok: false, error: "仅支持 POST 请求" }, 405, request);
  }

  // 同源 Origin 校验：防止第三方站点跨站刷爆飞书反馈通知
  const reqOrigin = (request.headers.get("Origin") || "").trim();
  const selfOrigin = new URL(request.url).origin;
  if (reqOrigin && reqOrigin !== selfOrigin) {
    return jsonRes({ ok: false, error: "拒绝跨站来源提交反馈" }, 403, request);
  }

  const contentLength = Number(request.headers.get("Content-Length") || 0);
  if (contentLength > MAX_BODY_BYTES) {
    return jsonRes({ ok: false, error: "提交内容过大，请精简后重试" }, 413, request);
  }

  // 基于边缘缓存做 30 秒单 IP 节流（仅检查，校验通过且推送成功后再写入，避免失败无法重试）
  const clientIp = (request.headers.get("CF-Connecting-IP") || "").trim();
  const rateKey = (clientIp && typeof caches !== "undefined" && caches.default)
    ? new Request(`https://feedback-rate.local/${encodeURIComponent(clientIp)}`)
    : null;
  if (rateKey) {
    try {
      if (await caches.default.match(rateKey)) {
        return jsonRes({ ok: false, error: "提交过于频繁，请 30 秒后再试" }, 429, request);
      }
    } catch {}
  }

  // 检查必备绑定与环境变量
  const kv = env && env.FEEDBACK_KV;
  const signingSecret = env && env.SIGNING_SECRET ? String(env.SIGNING_SECRET).trim() : "";
  const feishuWebhookUrl = env && env.FEISHU_WEBHOOK_URL ? String(env.FEISHU_WEBHOOK_URL).trim() : "";
  const feishuWebhookSecret = env && env.FEISHU_WEBHOOK_SECRET ? String(env.FEISHU_WEBHOOK_SECRET).trim() : "";

  if (!kv) {
    return jsonRes({ ok: false, error: "服务端未绑定 FEEDBACK_KV" }, 500, request);
  }
  if (!signingSecret) {
    return jsonRes({ ok: false, error: "服务端未配置 SIGNING_SECRET" }, 500, request);
  }
  if (!feishuWebhookUrl) {
    return jsonRes({ ok: false, error: "服务端未配置 FEISHU_WEBHOOK_URL" }, 500, request);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonRes({ ok: false, error: "请求体不是合法的 JSON" }, 400, request);
  }

  const honeypot = sanitizeText(body && body.website, 200);
  if (honeypot) {
    return jsonRes({ ok: true, id: "ignored" }, 200, request);
  }

  const content = sanitizeText(body && body.content, MAX_CONTENT_LENGTH);
  if (!content) {
    return jsonRes({ ok: false, error: "反馈内容不能为空" }, 400, request);
  }

  // 全局每日反馈软上限（保护 Cloudflare KV 免费日写入额度与飞书通知不被恶意刷爆）
  const dailyKey = `fb:daily:${new Date().toISOString().slice(0, 10)}`;
  const dailyMax = Math.max(20, Number(env && env.FEEDBACK_DAILY_LIMIT) || 80);
  let dailyUsed = 0;
  try {
    dailyUsed = Number((await kv.get(dailyKey)) || 0);
    if (dailyUsed >= dailyMax) {
      return jsonRes({ ok: false, error: "今日反馈通道已满，请明天再试，感谢理解" }, 429, request);
    }
  } catch {}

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
    // 1. 暂存到 KV（30 天过期）并累加当日计数
    await kv.put(`fb:${id}`, JSON.stringify(record), {
      expirationTtl: KV_TTL_SECONDS
    });
    try {
      await kv.put(dailyKey, String(dailyUsed + 1), { expirationTtl: 48 * 60 * 60 });
    } catch {}

    // 2. 生成签名采纳链接
    const sig = await signFeedbackId(id, signingSecret);
    const origin = new URL(request.url).origin;
    const adoptUrl = `${origin}/api/feedback/adopt?id=${encodeURIComponent(id)}&sig=${sig}`;

    // 3. 构造飞书交互卡片并推送（若配置了 FEISHU_WEBHOOK_SECRET 则自动附带安全签名）
    const payload = buildFeishuCardPayload(record, adoptUrl);
    if (feishuWebhookSecret) {
      const timestamp = String(Math.floor(Date.now() / 1000));
      payload.timestamp = timestamp;
      payload.sign = await signFeishuWebhook(timestamp, feishuWebhookSecret);
    }

    const feishuRes = await fetch(feishuWebhookUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=utf-8"
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(12000)
    });

    if (!feishuRes.ok) {
      return jsonRes(
        { ok: false, error: `推送飞书通知失败（HTTP ${feishuRes.status}）` },
        502,
        request
      );
    }

    const feishuData = await feishuRes.json().catch(() => null);
    const feishuCode = feishuData
      ? (typeof feishuData.code === "number"
        ? feishuData.code
        : (typeof feishuData.StatusCode === "number" ? feishuData.StatusCode : 0))
      : 0;
    if (feishuCode !== 0) {
      const errMsg = (feishuData && (feishuData.msg || feishuData.StatusMessage)) || "未知错误";
      return jsonRes(
        { ok: false, error: `飞书机器人返回错误（${feishuCode}）：${errMsg}` },
        502,
        request
      );
    }

    if (rateKey) {
      try {
        await caches.default.put(rateKey, new Response("1", { headers: { "Cache-Control": "max-age=30" } }));
      } catch {}
    }

    return jsonRes({ ok: true, id }, 200, request);
  } catch (err) {
    console.error("feedback submit error:", err);
    return jsonRes(
      { ok: false, error: "提交反馈失败，请稍后重试" },
      500,
      request
    );
  }
}
