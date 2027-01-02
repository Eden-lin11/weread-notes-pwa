#!/usr/bin/env node
/**
 * 发版版本号三端一致性硬校验与一键同步脚本
 * 单一真相源：version.json -> 强制校验/同步 app.js (APP_VERSION / APP_BUILD) 与 sw.js (CACHE_NAME)
 * 用法：
 *   node scripts/check-version-sync.mjs          # 仅校验（不一致时返回非 0 退出码）
 *   node scripts/check-version-sync.mjs --sync   # 以 version.json 为准一键同步 app.js 与 sw.js
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

const versionJsonPath = path.join(rootDir, "version.json");
const appJsPath = path.join(rootDir, "app.js");
const swJsPath = path.join(rootDir, "sw.js");

const shouldSync = process.argv.includes("--sync");

const vData = JSON.parse(fs.readFileSync(versionJsonPath, "utf8"));
const expectedVersion = String(vData.version || "").trim();
const expectedBuild = String(vData.build || "").trim();
if (!expectedVersion || !expectedBuild) {
  console.error("❌ version.json 缺少 version 或 build 字段");
  process.exit(1);
}

const shortBuild = expectedBuild.split("-").pop() || expectedBuild;
const expectedCacheName = `weread-zettel-pwa-${expectedVersion}-${shortBuild}`;

let appJs = fs.readFileSync(appJsPath, "utf8");
let swJs = fs.readFileSync(swJsPath, "utf8");

const appVerMatch = appJs.match(/const APP_VERSION\s*=\s*"([^"]+)";/);
const appBuildMatch = appJs.match(/const APP_BUILD\s*=\s*"([^"]+)";/);
const swCacheMatch = swJs.match(/const CACHE_NAME\s*=\s*"([^"]+)";/);

const actualAppVersion = appVerMatch ? appVerMatch[1] : "";
const actualAppBuild = appBuildMatch ? appBuildMatch[1] : "";
const actualSwCache = swCacheMatch ? swCacheMatch[1] : "";

if (shouldSync) {
  if (!appVerMatch || !appBuildMatch || !swCacheMatch) {
    console.error("❌ 无法在 app.js 或 sw.js 中定位版本号常量");
    process.exit(1);
  }
  appJs = appJs
    .replace(/const APP_VERSION\s*=\s*"[^"]+";/, `const APP_VERSION = "${expectedVersion}";`)
    .replace(/const APP_BUILD\s*=\s*"[^"]+";/, `const APP_BUILD = "${expectedBuild}";`);
  swJs = swJs.replace(/const CACHE_NAME\s*=\s*"[^"]+";/, `const CACHE_NAME = "${expectedCacheName}";`);
  fs.writeFileSync(appJsPath, appJs, "utf8");
  fs.writeFileSync(swJsPath, swJs, "utf8");
  console.log(`✅ 已按 version.json 一键同步三端版本：${expectedVersion} / ${expectedBuild} / ${expectedCacheName}`);
  process.exit(0);
}

const errors = [];
if (actualAppVersion !== expectedVersion) {
  errors.push(`app.js APP_VERSION (${actualAppVersion}) !== version.json version (${expectedVersion})`);
}
if (actualAppBuild !== expectedBuild) {
  errors.push(`app.js APP_BUILD (${actualAppBuild}) !== version.json build (${expectedBuild})`);
}
if (actualSwCache !== expectedCacheName) {
  errors.push(`sw.js CACHE_NAME (${actualSwCache}) !== 期望值 (${expectedCacheName})`);
}

if (errors.length) {
  console.error("❌ 版本号三端不一致（会导致线上无限弹出更新提醒且无法更新）：");
  errors.forEach((e) => console.error("  - " + e));
  console.error("💡 运行 `node scripts/check-version-sync.mjs --sync` 即可一键对齐。");
  process.exit(1);
}

console.log(`✅ 版本号三端校验通过：version.json == app.js (${expectedVersion} · ${expectedBuild}) == sw.js (${expectedCacheName})`);
