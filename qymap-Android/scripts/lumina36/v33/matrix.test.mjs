/**
 * v3.3 道路时间矩阵测试（用例 33A / 33B + 缓存与模式切换）
 * 运行：node scripts/lumina36/v33/matrix.test.mjs（或经 run-all.mjs）
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const ANDROID_ROOT = path.join(here, "../../..");
const LUMINA = path.join(ANDROID_ROOT, "qymap-app/src/main/assets/lumina/extensions");

const C = require(path.join(LUMINA, "shared/contracts.js"));
const Provider = require(path.join(LUMINA, "v33/provider.js"));
const Cache = require(path.join(LUMINA, "v33/cache.js"));
const Matrix = require(path.join(LUMINA, "v33/matrix.js"));
const Edge = require(path.join(LUMINA, "v33/edge-editor.js"));

const fixture = JSON.parse(fs.readFileSync(path.join(here, "../fixtures/matrix-edges.json"), "utf8"));

const results = [];
function record(id, name, pass, detail) {
  results.push({ id, name, status: pass ? "PASS" : "FAIL", detail: detail || "" });
  console.log(`[${pass ? "PASS" : "FAIL"}] ${id} ${name}${detail ? " — " + detail : ""}`);
}

/* ---------------- 33A：A→B 601 秒 / B→A 840 秒，切换模式不复用错误缓存 ---------------- */
{
  const prov = Provider.createFixtureProvider(fixture);
  const matrix = Matrix.createMatrix({ providers: { fixture: prov }, mode: "drive" });
  const ab = matrix.getSegment("A", "B");
  const ba = matrix.getSegment("B", "A");
  assert.equal(ab.segment.minutes, 11, "A→B 601 秒 → 11 分钟（向上取整）");
  assert.equal(ba.segment.minutes, 14, "B→A 840 秒 → 14 分钟");
  assert.notEqual(ab.segment.minutes, ba.segment.minutes, "方向不可互换（非对称）");
  assert.equal(ab.segment.status, "available", "跨江绕行标记");
  assert.equal(ba.segment.status, "estimated", "单行路反向为估算");

  // 切换模式不复用错误缓存
  const cache = Cache.createSegmentCache({ ttlMs: 10 * 60 * 1000 });
  const seg0 = prov.getSegment("A", "B", "drive").segment;
  cache.put(seg0);
  const walkSeg = prov.getSegment("A", "B", "walk").segment;
  const cachedWalk = cache.get("A", "B", "walk", "fixture");
  assert.equal(cachedWalk.hit, false, "walk 模式未命中 drive 缓存（按模式隔离）");

  const nodeIds = ["M", "A", "B", "C"];
  const diff = matrix.describeModeChange("drive", "walk", nodeIds);
  assert.ok(Array.isArray(diff.diffs), "模式切换有差异说明");
  const modeAfter = matrix.setMode("walk");
  assert.ok(modeAfter.ok && modeAfter.mode === "walk", "切换至步行模式");
  const abWalk = matrix.getSegment("A", "B");
  assert.equal(abWalk.segment.mode, "walk", "新路段模式正确");
  record("33A", "非对称有向边与模式隔离", true);
}

/* ---------------- 33B：绕行、过期、禁行、无障碍信息缺失 ---------------- */
{
  const prov = Provider.createFixtureProvider(fixture);
  const matrix = Matrix.createMatrix({ providers: { fixture: prov }, mode: "drive" });

  // 行人禁行（C→B banned）→ unreachable，不得以直线距离替代
  const cb = matrix.getSegment("C", "B");
  assert.equal(cb.segment.status, "unreachable", "禁行边标记 unreachable");
  assert.equal(cb.segment.minutes, null, "禁行边无耗时值");

  // 缺一条边（C->A, A->C missing）→ unknown
  const ca = matrix.getSegment("C", "A");
  assert.equal(ca.segment.status, "unknown", "缺边标记 unknown（未查询）");
  assert.equal(ca.segment.minutes, null, "缺边无耗时");

  // 引擎 edges 构建：unknown 与 unreachable 都不产生 minutes 边
  const built = matrix.buildEngineEdges(["M", "A", "B", "C"], {});
  assert.ok(built.edges["A->B"].minutes === 11, "有效边进入引擎结构");
  assert.ok(built.missingEdges.includes("C->A"), "缺边明确上报");
  assert.ok(built.unreachableEdges.includes("C->B"), "禁行边明确上报");
  assert.ok(built.edges["C->B"] === undefined, "禁行不得以直线距离替换");

  // 步行硬上限不可被未知数据"证明"
  const walk = Matrix.assertWalkLimitProvable({ status: "unknown", meters: null }, 1000);
  assert.equal(walk.provable, false, "未知距离不能证明满足步行硬上限");
  const provable = Matrix.assertWalkLimitProvable({ status: "available", meters: 800 }, 1000);
  assert.equal(provable.provable, true, "有米数且达标可证明");

  // 过期缓存 → stale 标记
  let fakeNow = Date.now();
  const cache = Cache.createSegmentCache({ now: () => fakeNow, ttlMs: 1000 });
  const seg = prov.getSegment("M", "A", "drive").segment;
  cache.put(seg);
  fakeNow += 2000;
  const expired = cache.get("M", "A", "drive", "fixture");
  assert.equal(expired.stale, true, "过期数据标记 stale（保留但降级）");
  assert.equal(expired.segment.status, "stale", "状态转换为 stale");

  // 人工修正仅覆盖当前方向
  const edit = matrix.setManualOverride("A", "B", 20, 1500);
  assert.ok(edit.ok, "人工修正成功");
  const edited = matrix.getSegment("A", "B");
  assert.equal(edited.segment.minutes, 20, "人工修正生效");
  assert.equal(edited.segment.source, "manual", "来源为 manual");
  assert.equal(matrix.getSegment("B", "A").segment.source, "fixture", "反方向不受人工修正影响");
  matrix.clearManualOverride("A", "B");
  assert.equal(matrix.getSegment("A", "B").segment.minutes, 11, "撤销人工修正恢复原值");

  // 无障碍声明
  const opts = Edge.walkingPreferenceOptions();
  const avoidSteps = opts.find((o) => o.key === "avoidSteps");
  assert.equal(avoidSteps.verifiable, false, "避免台阶无可核实设施来源");
  assert.ok(Edge.accessibilityDisclaimer().includes("待核实"), "无障碍信息显示待核实");
  record("33B", "绕行、过期、禁行、缺边与人工修正", true);
}

/* ---------------- 远程提供者：无凭据不得伪造在线成功 ---------------- */
{
  const remote = Provider.createRemoteRouteProvider({});
  const res = remote.getSegment("A", "B", "drive");
  assert.equal(res.ok, false, "未配置远程提供者拒绝请求");
  assert.equal(res.error.code, "capability_unconfigured", "统一错误码");
  assert.equal(remote.capabilities.online, false, "能力如实标注 offline");
  // 契约校验：路段对象
  const segCheck = C.validateSegment({
    fromId: "A", toId: "B", mode: "drive", minutes: 11, meters: 900,
    status: "estimated", source: "fixture", observedAt: new Date().toISOString(), validUntil: null
  });
  assert.ok(segCheck.ok, "路段契约校验通过");
  const badCheck = C.validateSegment({
    fromId: "A", toId: "A", mode: "drive", minutes: 0, meters: 0,
    status: "available", source: "manual", observedAt: null, validUntil: null
  });
  assert.equal(badCheck.ok, false, "自环路段被契约拒绝");
  record("33C", "远程未配置与路段契约", true);
}

const failed = results.filter((r) => r.status === "FAIL");
console.log(`\nv33 测试完成：${results.length - failed.length}/${results.length} 通过`);
if (failed.length) process.exit(1);
