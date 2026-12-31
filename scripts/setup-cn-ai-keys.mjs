#!/usr/bin/env node
/**
 * 国内免费 AI API Key 交互式配置、连通性自检与 Cloudflare Pages 同步脚本
 * 使用方式：node scripts/setup-cn-ai-keys.mjs
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { spawnSync } from "node:child_process";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.basename(SCRIPT_DIR) === "scripts" ? path.resolve(SCRIPT_DIR, "..") : SCRIPT_DIR;
const DEV_VARS_PATH = path.join(ROOT_DIR, ".dev.vars");
const CF_PROJECT_NAME = "weread-notes-pwa";

const PROVIDERS = [
  {
    key: "ZHIPU_API_KEY",
    name: "智谱 AI BigModel（永久免费 glm-4.7-flash，推荐首选）",
    url: "https://open.bigmodel.cn/usercenter/apikeys",
    endpoint: "https://open.bigmodel.cn/api/paas/v4/chat/completions",
    testModel: "glm-4.7-flash",
    extraBody: { thinking: { type: "disabled" } }
  },
  {
    key: "MODELSCOPE_API_KEY",
    name: "魔搭社区 ModelScope（每日 2000 次免费 Qwen3.8 / Qwen3.5）",
    url: "https://modelscope.cn/my/myaccesstoken",
    endpoint: "https://api-inference.modelscope.cn/v1/chat/completions",
    testModel: "Qwen/Qwen3.8-Flash-Next",
    extraBody: { enable_thinking: false }
  },
  {
    key: "HUNYUAN_API_KEY",
    name: "腾讯云 TokenHub 新加坡（免费体验包 hy4-flash，100 万 Tokens / 1 年有效）",
    url: "https://console.cloud.tencent.com/tokenhub/apikey?regionId=9",
    endpoint: "https://tokenhub-intl.tencentmaas.com/v1/chat/completions",
    testModel: "hy4-flash",
    extraBody: null
  }
];

function maskSecret(val) {
  const s = String(val || "").trim();
  if (!s) return "未配置";
  if (s.length <= 8) return "••••••••";
  return `${s.slice(0, 4)}••••••${s.slice(-4)}`;
}

function cleanInput(raw) {
  return String(raw || "").trim().replace(/^["'`]+|["'`]+$/g, "").trim();
}

function parseDevVars(filePath) {
  const map = new Map();
  if (!fs.existsSync(filePath)) return map;
  const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const k = trimmed.slice(0, eq).trim();
    const v = cleanInput(trimmed.slice(eq + 1));
    map.set(k, v);
  }
  return map;
}

function writeDevVars(filePath, map) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const lines = [
    "# 本地 Wrangler 开发环境变量（已在 .gitignore 忽略，绝不提交到 Git）",
    ...Array.from(map.entries()).map(([k, v]) => `${k}=${v}`)
  ];
  fs.writeFileSync(filePath, `${lines.join("\n")}\n`, "utf8");
  if (process.platform !== "win32") {
    try {
      fs.chmodSync(filePath, 0o600);
    } catch {}
  }
}

async function testProviderConnectivity(provider, apiKey) {
  const baseBody = {
    model: provider.testModel,
    messages: [{ role: "user", content: '只回复JSON：{"ok":true}' }],
    temperature: 0.1,
    max_tokens: 24
  };
  const send = async (withExtra) => {
    const body = withExtra && provider.extraBody ? { ...baseBody, ...provider.extraBody } : baseBody;
    return fetch(provider.endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000)
    });
  };
  const startedAt = Date.now();
  try {
    let resp = await send(true);
    if (resp.status === 400 && provider.extraBody) {
      resp = await send(false);
    }
    const elapsed = Date.now() - startedAt;
    if (!resp.ok) {
      const errJson = await resp.json().catch(() => null);
      const errMsg = errJson?.error?.message || errJson?.message || `HTTP ${resp.status}`;
      return { ok: false, msg: `${errMsg}（${elapsed}ms）` };
    }
    const data = await resp.json().catch(() => null);
    const content = data?.choices?.[0]?.message?.content;
    if (!content) return { ok: false, msg: `返回内容为空（${elapsed}ms）` };
    return { ok: true, msg: `连通正常 · 模型 ${provider.testModel} · 耗时 ${elapsed}ms` };
  } catch (err) {
    return { ok: false, msg: err?.message || "网络超时或无法访问" };
  }
}

async function main() {
  const rl = readline.createInterface({ input, output });
  try {
    console.log("\n========================================================");
    console.log("  ☁️ 国内免费 AI API Key 交互式配置向导（weread-notes-pwa）");
    console.log("========================================================");
    console.log("说明：直接回车=保留原值，输入 - =清空该项，自动去除首尾空格与引号。\n");

    const envMap = parseDevVars(DEV_VARS_PATH);
    const configuredKeys = [];

    for (const p of PROVIDERS) {
      const current = envMap.get(p.key) || "";
      console.log(`▶ ${p.name}`);
      console.log(`  获取地址：${p.url}`);
      console.log(`  当前状态：${maskSecret(current)}`);
      const ans = await rl.question(`  请粘贴 ${p.key}（直接回车跳过）：`);
      const cleaned = cleanInput(ans);
      if (cleaned === "-") {
        envMap.delete(p.key);
        console.log(`  已清空 ${p.key}\n`);
      } else if (cleaned) {
        envMap.set(p.key, cleaned);
        console.log(`  已暂存 ${p.key}（${maskSecret(cleaned)}）\n`);
      } else {
        console.log("  保持不变\n");
      }
      if (envMap.get(p.key)) {
        configuredKeys.push({ provider: p, value: envMap.get(p.key) });
      }
    }

    writeDevVars(DEV_VARS_PATH, envMap);
    console.log(`✅ 已安全写入本地 ${DEV_VARS_PATH}${process.platform !== "win32" ? "（权限 600）" : ""}。`);

    if (!configuredKeys.length) {
      console.log("ℹ️ 当前未配置任何国内免费 Key，已跳过连通性校验与云端推送。");
      return;
    }

    console.log("\n🔍 正在逐一校验已配置 Key 的真实连通性……");
    for (const item of configuredKeys) {
      const res = await testProviderConnectivity(item.provider, item.value);
      const icon = res.ok ? "✅" : "❌";
      console.log(`  ${icon} ${item.provider.key}：${res.msg}`);
    }

    const pushAns = cleanInput(
      await rl.question(`\n🚀 是否立即通过 wrangler 推送到线上 Cloudflare Pages（${CF_PROJECT_NAME}）？(y/N)：`)
    ).toLowerCase();

    if (pushAns === "y" || pushAns === "yes") {
      // Windows 下直接调用 npx.cmd（不传 shell:true），避免 Node [DEP0190] 参数拼接安全告警
      const npxBin = process.platform === "win32" ? "npx.cmd" : "npx";
      const whoami = spawnSync(npxBin, ["-y", "wrangler", "whoami"], {
        encoding: "utf8",
        stdio: "pipe"
      });
      if (whoami.status !== 0) {
        console.log("\n🌐 检测到当前电脑尚未登录 Cloudflare，即将自动打开浏览器请你点一下「Allow」授权……");
        spawnSync(npxBin, ["-y", "wrangler", "login"], { stdio: "inherit" });
      }
      for (const item of configuredKeys) {
        console.log(`  正在写入线上 Secret：${item.provider.key} ...`);
        const proc = spawnSync(
          npxBin,
          ["-y", "wrangler", "pages", "secret", "put", item.provider.key, "--project-name", CF_PROJECT_NAME],
          { input: `${item.value}\n`, encoding: "utf8", stdio: ["pipe", "inherit", "inherit"] }
        );
        if (proc.status !== 0) {
          console.log(`  ⚠️ ${item.provider.key} 推送未成功（若尚未登录请先执行 npx wrangler login，或改在 Cloudflare 后台粘贴）。`);
        } else {
          console.log(`  ✅ ${item.provider.key} 已同步到 Cloudflare Pages！`);
        }
      }
      console.log("\n🎉 全部完成！去网页「⚙️ 设置 → 偏好与工具 → 私人云端 AI」点「🔐 保存并验证连接」即可看到新通道。");
    } else {
      console.log("\nℹ️ 未推送到线上。你也可以随时登录 Cloudflare Pages 后台（Settings → Variables and Secrets）粘贴上述变量名与 Key。");
    }
  } finally {
    rl.close();
  }
}

main().catch((err) => {
  console.error("❌ 脚本执行异常：", err?.message || err);
  process.exit(1);
});
