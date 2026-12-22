/**
 * Lumina36 总测试入口（run-all.mjs）
 * 从 map 根目录执行：node qymap-Android/scripts/lumina36/run-all.mjs
 * 或从 qymap-Android 执行：node scripts/lumina36/run-all.mjs
 *
 * 组成：
 *  1. v31–v36 各模块 *.test.mjs（真实模块导入，禁止测试内重写业务逻辑）
 *  2. 集成 E01/E02/S01/S02
 *  3. 旧 rc3 回归：在临时隔离树中复跑 test-lumina-rc3-cross-batch.mjs、
 *     test-lumina-rc3-controller.mjs、run-rc3-experiments.mjs（避免覆盖旧报告；
 *     旧结果仅防回归，不代表 rc4 问题已解决）
 * 任一失败返回非零退出码。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ANDROID_ROOT = path.resolve(HERE, "../..");
const nodeBin = process.execPath;

const jobs = [
  { id: "v31", cmd: [nodeBin, path.join(HERE, "v31/import.test.mjs")] },
  { id: "v32", cmd: [nodeBin, path.join(HERE, "v32/rooms.test.mjs")] },
  { id: "v33", cmd: [nodeBin, path.join(HERE, "v33/matrix.test.mjs")] },
  { id: "v34", cmd: [nodeBin, path.join(HERE, "v34/guardian.test.mjs")] },
  { id: "v35", cmd: [nodeBin, path.join(HERE, "v35/memory.test.mjs")] },
  { id: "v36", cmd: [nodeBin, path.join(HERE, "v36/companion.test.mjs")] },
  { id: "integration", cmd: [nodeBin, path.join(HERE, "integration/e2e.test.mjs")] },
  { id: "rc2:ledger", cmd: [nodeBin, path.join(HERE, "integration/ledger-rc2.test.mjs")] },
  { id: "rc2:adoption", cmd: [nodeBin, path.join(HERE, "integration/adoption-rc2.test.mjs")] },
  { id: "rc2:rooms", cmd: [nodeBin, path.join(HERE, "integration/rooms-rc2.test.mjs")] },
  { id: "rc2:modules", cmd: [nodeBin, path.join(HERE, "integration/modules-rc2.test.mjs")] },
  { id: "v370:flows", cmd: [nodeBin, path.join(HERE, "integration/v370-flows.test.mjs")] }
];

/* ---------------- 旧 rc3 脚本：隔离临时树 ---------------- */
function prepareIsolatedTree() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lumina36-rc3-"));
  const assetsSrc = path.join(ANDROID_ROOT, "qymap-app/src/main/assets/lumina");
  const assetsDst = path.join(tmp, "qymap-app/src/main/assets/lumina");
  fs.mkdirSync(path.dirname(assetsDst), { recursive: true });
  fs.cpSync(assetsSrc, assetsDst, { recursive: true });
  return tmp;
}

const legacyJobs = [
  { id: "legacy:cross-batch", script: path.join(ANDROID_ROOT, "scripts/test-lumina-rc3-cross-batch.mjs"), isolated: false },
  { id: "legacy:controller", script: path.join(ANDROID_ROOT, "scripts/test-lumina-rc3-controller.mjs"), isolated: true },
  { id: "legacy:experiments", script: path.join(ANDROID_ROOT, "scripts/run-rc3-experiments.mjs"), isolated: true }
];

let failed = 0;
const summary = [];

console.log("=== Lumina36 run-all（v3.6 源码候选 · 全部为本地运行）===\n");

for (const job of jobs) {
  const res = spawnSync(job.cmd[0], job.cmd.slice(1), { cwd: ANDROID_ROOT, encoding: "utf8", timeout: 120000 });
  const ok = res.status === 0;
  if (!ok) failed++;
  summary.push({ id: job.id, status: ok ? "PASS" : "FAIL", exit: res.status });
  console.log(`[${ok ? "PASS" : "FAIL"}] ${job.id} (exit=${res.status})`);
  if (!ok && res.stderr) console.error(res.stderr.slice(0, 2000));
}

const isolatedRoot = prepareIsolatedTree();
console.log(`\n旧 rc3 回归隔离树：${isolatedRoot}\n`);
for (const job of legacyJobs) {
  const cwd = job.isolated ? isolatedRoot : ANDROID_ROOT;
  const res = spawnSync(nodeBin, [job.script], { cwd, encoding: "utf8", timeout: 180000 });
  const ok = res.status === 0;
  if (!ok) failed++;
  summary.push({ id: job.id, status: ok ? "PASS" : "FAIL", exit: res.status });
  console.log(`[${ok ? "PASS" : "FAIL"}] ${job.id} (exit=${res.status}${job.isolated ? ", 隔离树运行" : ""})`);
  if (!ok && res.stderr) console.error(res.stderr.slice(0, 2000));
}

console.log("\n=== 汇总 ===");
summary.forEach((s) => console.log(`${s.status}  ${s.id} (exit=${s.exit})`));
console.log(`\n结果：${summary.length - failed}/${summary.length} 通过`);
console.log("说明：以上均为 Node 本地逻辑测试；原生 Kotlin 仅静态存在性检查（未编译）；云端路由仅语法/导入检查（未部署）。");
process.exit(failed ? 1 : 0);
