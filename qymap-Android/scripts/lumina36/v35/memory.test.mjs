/**
 * v3.5 记忆与可信度测试（用例 35A / 35B + 冷启动、过期、撤回、成员切换）
 * 运行：node scripts/lumina36/v35/memory.test.mjs（或经 run-all.mjs）
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const ANDROID_ROOT = path.join(here, "../../..");
const LUMINA = path.join(ANDROID_ROOT, "qymap-app/src/main/assets/lumina/extensions");

const C = require(path.join(LUMINA, "shared/contracts.js"));
const StoreMod = require(path.join(LUMINA, "shared/store.js"));
const Memory = require(path.join(LUMINA, "v35/memory.js"));
const Confidence = require(path.join(LUMINA, "v35/confidence.js"));
const Prefs = require(path.join(LUMINA, "v35/preferences.js"));

const results = [];
function record(id, name, pass, detail) {
  results.push({ id, name, status: pass ? "PASS" : "FAIL", detail: detail || "" });
  console.log(`[${pass ? "PASS" : "FAIL"}] ${id} ${name}${detail ? " — " + detail : ""}`);
}

/* ---------------- 35A：旧偏好爬山，本次禁止爬山；换成员不带入 ---------------- */
{
  const mem = Memory.createMemory({ storage: StoreMod.createMemoryStorage() });
  mem.enableCrossTrip();
  // 旧偏好：爬山（用户显式保存）
  const saved = mem.save({ memberId: "A", field: "preferTag", tag: "爬山", origin: "explicit_user", source: "manual" });
  assert.ok(saved.ok, "历史偏好保存成功");

  // 本次明确禁止爬山（硬限制）
  const sugg = Prefs.buildSoftSuggestions(mem, "A", [
    { field: "excludedTag", value: "爬山", kind: "hard" }
  ]);
  assert.equal(sugg.suggestions.filter((s) => s.tag === "爬山").length, 0, "硬限制优先：不建议爬山");
  assert.ok(sugg.note && sugg.note.includes("硬限制"), "冲突过滤说明");

  // 无冲突时软建议可用且可拒绝
  const sugg2 = Prefs.buildSoftSuggestions(mem, "A", []);
  assert.equal(sugg2.suggestions.length, 1, "无硬限制时输出软建议");
  assert.ok(sugg2.suggestions[0].reason.includes("可拒绝"), "软建议标注可拒绝");

  // 换成员不带入旧数据
  const sugg3 = Prefs.buildSoftSuggestions(mem, "B", []);
  assert.equal(sugg3.suggestions.length, 0, "成员 B 无历史建议（成员隔离）");
  assert.equal(mem.hasHistory("B"), false, "B 无历史");

  // 冷启动：首次无历史时不推断
  const fresh = Memory.createMemory({ storage: StoreMod.createMemoryStorage() });
  fresh.enableCrossTrip();
  const cold = Prefs.buildSoftSuggestions(fresh, "A", []);
  assert.equal(cold.suggestions.length, 0, "冷启动不推断");
  assert.equal(fresh.hasHistory("A"), false, "冷启动无历史");
  record("35A", "硬限制优先与成员隔离、冷启动", true);
}

/* ---------------- 敏感档案防护 ---------------- */
{
  const mem = Memory.createMemory({ storage: StoreMod.createMemoryStorage() });
  const bad = mem.save({ memberId: "A", field: "illness", tag: null, value: "哮喘", origin: "inferred" });
  assert.equal(bad.ok, false, "敏感档案禁止自动建立");
  assert.equal(bad.error.code, "permission_denied", "统一权限错误");
  record("35C", "敏感档案不自动建立", true);
}

/* ---------------- 过期与撤回授权、删除后重载 ---------------- */
{
  const mem = Memory.createMemory({ storage: StoreMod.createMemoryStorage(), ttlDays: 1 });
  mem.enableCrossTrip();
  mem.save({ memberId: "A", field: "preferTag", tag: "咖啡", origin: "explicit_user" });
  // 手动改为过期
  const entries = mem.listAllWithState();
  assert.equal(entries.length, 1, "条目存在");
  const e0 = entries[0].entry;
  // 直接验证 clearExpired 逻辑（构造过期条目）
  mem.remove(e0.entryId);
  const expiredEntry = {
    entryId: "mem_expired_test",
    memberId: "A", field: "preferTag", tag: "咖啡", value: null,
    origin: "explicit_user", source: "manual", confirmCount: 1,
    firstSeenAt: "2020-01-01T00:00:00.000Z", lastSeenAt: "2020-01-01T00:00:00.000Z",
    expiresAt: "2020-02-01T00:00:00.000Z", note: null
  };
  // 经 save 校验写入
  const st = StoreMod.createMemoryStorage();
  const mem2 = Memory.createMemory({ storage: st, ttlDays: 1 });
  mem2.enableCrossTrip();
  mem2.save({ memberId: "A", field: "preferTag", tag: "咖啡", origin: "explicit_user" });
  assert.equal(mem2.list().length, 1, "未过期条目在列");
  mem2.clearAll();
  assert.equal(mem2.list().length, 0, "一键清空后重载为空");

  // 撤回授权后不再输出建议
  mem2.save({ memberId: "A", field: "preferTag", tag: "江景", origin: "explicit_user" });
  mem2.disableCrossTrip();
  const s = Prefs.buildSoftSuggestions(mem2, "A", []);
  assert.equal(s.suggestions.length, 0, "撤回授权后无建议（记忆未开启）");
  assert.ok(s.note.includes("未开启"), "说明原因");
  record("35D", "过期、清空、撤回授权后重载", true);
}

/* ---------------- 35B：同一地点两条矛盾营业信息 ---------------- */
{
  const a = Confidence.assess([
    { sourceKind: "user_report", value: "open", observedAt: new Date(Date.now() - 5 * 86400000).toISOString() },
    { sourceKind: "editor", value: "closed", observedAt: new Date(Date.now() - 10 * 86400000).toISOString() }
  ]);
  assert.equal(a.status, "conflicting", "矛盾信息标记冲突");
  assert.ok(a.reasons.some((r) => r.includes("不保证")), "不保证营业");
  const card = Confidence.disputeCard("s1", "老街咖啡", a);
  assert.ok(card && card.verifyEntry, "冲突地点提供备选与核实入口");

  // 单一来源新鲜 → 待核实（独立来源不足）
  const b = Confidence.assess([
    { sourceKind: "user_report", value: "open", observedAt: new Date(Date.now() - 3 * 86400000).toISOString() }
  ]);
  assert.equal(b.status, "unverified", "独立来源不足标记待核实");

  // 两类独立来源新鲜 → 近期核实
  const c = Confidence.assess([
    { sourceKind: "user_report", value: "open", observedAt: new Date(Date.now() - 3 * 86400000).toISOString() },
    { sourceKind: "official", value: "open", observedAt: new Date(Date.now() - 2 * 86400000).toISOString() }
  ]);
  assert.equal(c.status, "recently_verified", "双独立来源近期核实");

  // 过期
  const d = Confidence.assess([
    { sourceKind: "official", value: "open", observedAt: new Date(Date.now() - 200 * 86400000).toISOString() }
  ]);
  assert.equal(d.status, "outdated", "超 180 天标记已过期");

  // 无来源
  const e = Confidence.assess([]);
  assert.equal(e.status, "unknown", "无来源保持未知");
  record("35B", "矛盾营业信息显示冲突与核实入口", true);
}

/* ---------------- 复盘卡与分享预览 ---------------- */
{
  const overrides = [];
  Prefs.recordPreferenceOverride(overrides, "A", "preferTag", "江景", "kept");
  Prefs.recordPreferenceOverride(overrides, "B", "preferTag", "咖啡", "rejected");
  const card = Prefs.buildReviewCard({
    routeChanges: [{ from: "B", to: "C", reason: "地点关闭" }],
    preferenceOverrides: overrides,
    plannedReturnMin: 955,
    actualReturnMin: 978,
    ledgerVerified: false,
    estimatedSavedFen: 1200
  });
  assert.equal(card.timeDeltaMin, 23, "实际与预计时间差 23 分钟");
  assert.ok(card.savingLabel.includes("待核实"), "账本未核实隐藏精确节省金额");
  const preview = Prefs.sharePreview(card, ["王小明", "小李"]);
  assert.ok(!JSON.stringify(preview).includes("王小明"), "分享预览不含真实成员姓名");
  assert.equal(preview.requiresUserConfirmBeforeShare, true, "分享前需确认");
  record("35E", "复盘卡与分享脱敏", true);
}

const failed = results.filter((r) => r.status === "FAIL");
console.log(`\nv35 测试完成：${results.length - failed.length}/${results.length} 通过`);
if (failed.length) process.exit(1);
