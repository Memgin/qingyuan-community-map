#!/usr/bin/env node
/**
 * 清远社区共享地图 —— Web 静态站点安全打包脚本（隔离 Android / 鸿蒙 / 内部资料 / 私钥）
 *
 * 背景：
 *   根 wrangler.toml 原配置 pages_build_output_dir = "."，若在包含 qymap-Android、
 *   qymap-harmony、docs、.local-data、*.keystore 的多端工作区直接执行 wrangler pages deploy，
 *   会把非公开源码、APK、签名库与内部文档一起上传至 Cloudflare Pages 静态托管。
 *
 * 用法：
 *   node scripts/stage-web.mjs
 *   npx wrangler pages deploy dist-web
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const OUT_DIR = path.join(ROOT, "dist-web");

// 仅按白名单复制公开 Web 运行必需的静态文件与目录
const ALLOW_FILES = [
  "index.html",
  "all.html",
  "recent.html",
  "register.html",
  "shared.html",
  "admin.html",
  "style.css",
  "app.js",
  "all.js",
  "admin.js",
  "demo-data.js",
  "remote-seed.js",
  "roadshow-annotations.js",
  "favicon.svg"
];

const ALLOW_DIRS = [
  "assets",
  "models"
];

// 禁止出现在静态构建产物中的敏感扩展名或目录名（双重校验）
const FORBIDDEN_PATTERNS = [
  /\.keystore$/i,
  /\.jks$/i,
  /\.apk$/i,
  /\.aab$/i,
  /\.sqlite$/i,
  /^qymap-Android/i,
  /^qymap-harmony/i,
  /^docs\//i,
  /^compete\//i,
  /^\.workbuddy/i,
  /^\.local-data/i,
  /^migrations\//i,
  /^worker\//i
];

function rmDirSafe(dir) {
  if (fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function copyRecursive(src, dest) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      copyRecursive(path.join(src, entry), path.join(dest, entry));
    }
  } else {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }
}

function listAllRelative(dir, base = dir) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir)) {
    const full = path.join(dir, entry);
    const rel = path.relative(base, full).replace(/\\/g, "/");
    if (fs.statSync(full).isDirectory()) {
      results.push(...listAllRelative(full, base));
    } else {
      results.push(rel);
    }
  }
  return results;
}

rmDirSafe(OUT_DIR);
fs.mkdirSync(OUT_DIR, { recursive: true });

for (const file of ALLOW_FILES) {
  const src = path.join(ROOT, file);
  if (!fs.existsSync(src)) {
    console.error(`[ERROR] 缺失必需 Web 文件: ${file}`);
    process.exit(1);
  }
  copyRecursive(src, path.join(OUT_DIR, file));
}

for (const dir of ALLOW_DIRS) {
  const src = path.join(ROOT, dir);
  if (fs.existsSync(src)) {
    copyRecursive(src, path.join(OUT_DIR, dir));
  }
}

// 写入安全响应头
fs.writeFileSync(
  path.join(OUT_DIR, "_headers"),
  `/*\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: strict-origin-when-cross-origin\n`,
  "utf8"
);

const staged = listAllRelative(OUT_DIR);
const violations = staged.filter((rel) => FORBIDDEN_PATTERNS.some((re) => re.test(rel)));
if (violations.length > 0) {
  console.error("[FATAL] 检测到禁止发布的敏感或非 Web 文件:", violations);
  process.exit(2);
}

console.log(`[OK] Web 静态输出目录已生成: ${OUT_DIR}`);
console.log(`[OK] 共收录 ${staged.length} 个公开静态文件，0 个 Android/密钥/内部文档泄漏:`);
for (const f of staged) {
  console.log(`  - ${f}`);
}
