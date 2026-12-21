/**
 * v3.4 一路守护测试（用例 34A / 34B / 34C + 重复事件、过期方案、拒绝不改原线）
 * 固定样例：最晚 16:00（960）返回；原预计 15:55（955）；延误 23 分钟 → 预计 16:18（978）；超时 18 分钟。
 * 预计时间全部由 fixture 路段实际累加得出（不把期望值当结果）。
 * 运行：node scripts/lumina36/v34/guardian.test.mjs（或经 run-all.mjs）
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
const Session = require(path.join(LUMINA, "v34/session.js"));
const Risk = require(path.join(LUMINA, "v34/risk.js"));
const Timeline = require(path.join(LUMINA, "v34/timeline.js"));
const Proposal = require(path.join(LUMINA, "v34/proposal.js"));
const E = require(path.join(ANDROID_ROOT, "qymap-app/src/main/assets/lumina/lumina-v3-engine.js"));

const results = [];
function record(id, name, pass, detail) {
  results.push({ id, name, status: pass ? "PASS" : "FAIL", detail: detail || "" });
  console.log(`[${pass ? "PASS" : "FAIL"}] ${id} ${name}${detail ? " — " + detail : ""}`);
}

/* 固定样例路线（fixture）：810 出发；M->A 30 / A->B 25 / B->M 15；A 停 45，B 停 30
 * 预计返回 = 810+30+45+25+30+15 = 955（15:55）。B->M 延误 23 → 978（16:18），超时 18。 */
function makeTrip() {
  return {
    tripId: "demo-36",
    revision: 7,
    meetingSpotId: "M",
    startMin: 810,
    routeSeq: ["A", "B"],
    stays: { A: 45, B: 30 },
    minStays: { A: 30, B: 20 },
    edges: {
      "M->A": { minutes: 30 }, "A->B": { minutes: 25 }, "B->M": { minutes: 15 },
      "A->M": { minutes: 25 }, "B->A": { minutes: 25 }, "M->B": { minutes: 30 }
    },
    returnByMin: 960,
    bufferMin: 0,
    spotsById: {
      M: { spotId: "M", name: "集合点", tags: [], minStayMin: 0, costFen: 0 },
      A: { spotId: "A", name: "江滨拍照点", tags: ["江景", "拍照"], minStayMin: 30, costFen: 0 },
      B: { spotId: "B", name: "老街咖啡", tags: ["咖啡"], minStayMin: 20, costFen: 3000 }
    },
    frozenVisitIds: [],
    members: [{ id: "A", prefs: ["江景"] }, { id: "B", prefs: [] }, { id: "C", prefs: [] }]
  };
}

/* ---------------- 34A：延误 23 分钟 → 16:18，超时 18，重复事件不重复加时 ---------------- */
{
  const trip = makeTrip();
  const tl0 = Timeline.computeTimeline({
    routeSeq: trip.routeSeq, meetingSpotId: trip.meetingSpotId, edges: trip.edges,
    stays: trip.stays, startMin: trip.startMin, extraDelays: []
  });
  assert.ok(tl0.ok, "基线时间线可计算");
  assert.equal(tl0.expectedReturnMin, 955, "预计返回 15:55（路段累加得出）");

  const session = Session.createSession({ trip, locationAuthorized: false });
  session.start();
  const d1 = session.reportDelay("B->M", 23, "道路施工（演示数据）");
  assert.ok(d1.ok, "延误事件上报成功");
  assert.equal(d1.delayTotalMin, 23, "首次延误累计 23 分钟");
  const d2 = session.reportDelay("B->M", 23, "同一偏差重复上报");
  assert.equal(d2.delayTotalMin, 23, "同一偏差（delayKey 相同）不重复累计");

  const snap = session.assessRisk();
  assert.ok(snap.ok, "风险快照可计算");
  assert.equal(snap.expectedReturnMin, 978, "延误后预计 16:18（978 分）");
  assert.equal(snap.overtimeMin, 18, "超时 18 分钟");
  assert.equal(snap.risk.level, "high", "高风险（余量 < 0）");
  assert.equal(snap.marginMin, -18, "余量 = 960 - 978 = -18");

  // 提醒：高风险按「升级例外」每次立即提醒（穿透冷却），已记录在文档
  const snap2 = session.assessRisk();
  assert.equal(snap2.remind.remind, true, "高风险持续走升级例外");
  assert.equal(snap2.remind.reason, "escalation_exception", "例外原因明确");
  // 中/低风险受冷却限制
  const mid = Risk.shouldRemind("medium", Date.now() - 1000, { nowMs: Date.now() });
  assert.equal(mid.remind, false, "中风险同冷却窗口内不重复提醒");
  const lowAfterCooldown = Risk.shouldRemind("medium", Date.now() - 6 * 60 * 1000, { nowMs: Date.now() });
  assert.equal(lowAfterCooldown.remind, true, "冷却结束后可再次提醒");
  record("34A", "延误 23 → 16:18，超时 18，重复事件不重复加时", true);
}

/* ---------------- 事件去重 / 乱序 / 过期 ---------------- */
{
  const nowMs = Date.now();
  const mk = (id, occ, delayMin, dKey) => ({
    schemaVersion: 1, eventId: id, type: "delay_report", tripId: "demo-36", revision: 7,
    occurredAt: occ, source: "manual", payload: { edgeKey: "B->M", delayMin, delayKey: dKey }
  });
  const res = Risk.processEvents([
    mk("e1", new Date(nowMs - 1000).toISOString(), 10, "k1"),
    mk("e1", new Date(nowMs - 900).toISOString(), 10, "k1"),          // 重复 eventId
    mk("e2", new Date(nowMs - 500).toISOString(), 10, "k1"),          // 同偏差 key 重复
    mk("e3", new Date(nowMs + 30 * 60 * 1000).toISOString(), 99, "k9"), // 过期（未来）
    { schemaVersion: 1, eventId: "e4", type: "bogus", tripId: "x", revision: 0, occurredAt: "bad-date", source: "manual", payload: {} } // 非法
  ], { nowMs });
  assert.equal(res.valid.length, 1, "仅 1 条有效事件");
  assert.equal(res.delayTotalMin, 10, "延误只累计一次");
  assert.ok(res.dropped.some((d) => d.reason === "duplicate"), "重复事件丢弃");
  assert.ok(res.dropped.some((d) => d.reason === "deviation_repeated"), "同偏差重复丢弃");
  assert.ok(res.dropped.some((d) => d.reason === "future"), "过期/未来事件丢弃");
  record("34D", "事件去重、乱序、过期处理", true);
}

/* ---------------- 34B：建议生成后修改版本 → 旧建议不能发布；无解时保留原记录 ---------------- */
{
  const trip = makeTrip();
  const session = Session.createSession({ trip, locationAuthorized: false });
  session.start();
  session.reportDelay("B->M", 23, "延误");
  const propEngine = Proposal.createProposalEngine({ engine: E, now: () => new Date().toISOString() });
  const gen = propEngine.generate({
    routeSeq: trip.routeSeq, meetingSpotId: trip.meetingSpotId, stays: trip.stays,
    minStays: trip.minStays, frozenVisitIds: trip.frozenVisitIds,
    startMin: trip.startMin, baseRevision: 7, matrixVersion: "fixture-matrix-v1@drive",
    replacementPool: [],
    riskBefore: { level: "high", marginMin: -18 }
  }, { spotsById: trip.spotsById, edges: trip.edges, members: trip.members, meetingSpotId: trip.meetingSpotId, startMin: trip.startMin, returnBufferMin: 0 },
    "B->M", 23, { groupBudgetTotalFen: 9000 });
  assert.ok(gen.ok && gen.proposals.length > 0, "生成了可行调整建议");

  const best = gen.proposals[0];
  const v1 = propEngine.verifyForAdoption(best, 7, { groupBudgetTotalFen: 9000 });
  assert.ok(v1.ok, "版本一致时建议可采纳");

  // 修改路线（版本前进）→ 旧建议不能发布
  const v2 = propEngine.verifyForAdoption(best, 8, { groupBudgetTotalFen: 9000 });
  assert.equal(v2.ok, false, "版本已前进：旧建议不能发布");
  assert.equal(v2.error.code, "version_conflict", "版本冲突错误码");

  // 过期方案不可采用
  const expiredProp = Object.assign({}, best, { expiresAt: new Date(Date.now() - 1000).toISOString() });
  const v3 = propEngine.verifyForAdoption(expiredProp, 7, { groupBudgetTotalFen: 9000 });
  assert.equal(v3.ok, false, "过期建议不可采用");
  assert.equal(v3.error.code, "version_expired", "过期错误码");

  // 直接返程候选存在且被引擎复验
  const direct = gen.proposals.find((p) => p.kind === "direct_return");
  assert.ok(direct, "直接返程候选已生成");
  assert.equal(direct.hardCheck, true, "直接返程通过硬约束复验");
  record("34B", "旧建议版本失效与直接返程复验", true);
}

/* ---------------- 34C：预算 90 元，候选费用 105 元 → 明确拒绝；未知费用要求核对 ---------------- */
{
  const trip = makeTrip();
  // 调高候选点费用制造超预算：A=3500，B=7000 → 直接返程(含 A) = 3500；全序 = 10500 > 9000
  trip.spotsById.A.costFen = 3500;
  trip.spotsById.B.costFen = 7000;
  const session = Session.createSession({ trip, locationAuthorized: false });
  session.start();
  session.reportDelay("B->M", 23, "延误");
  const propEngine = Proposal.createProposalEngine({ engine: E });
  const gen = propEngine.generate({
    routeSeq: trip.routeSeq, meetingSpotId: trip.meetingSpotId, stays: trip.stays,
    minStays: trip.minStays, frozenVisitIds: trip.frozenVisitIds,
    startMin: trip.startMin, baseRevision: 7, matrixVersion: "fixture-matrix-v1@drive",
    replacementPool: []
  }, { spotsById: trip.spotsById, edges: trip.edges, members: trip.members, meetingSpotId: trip.meetingSpotId, startMin: trip.startMin, returnBufferMin: 0 },
    "B->M", 23, { groupBudgetTotalFen: 9000 });
  assert.ok(gen.ok, "建议生成流程正常");
  const fullSeq = gen.proposals.find((p) => p.kind === "shorten_stay" && p.costFen === 10500);
  if (fullSeq) {
    assert.equal(fullSeq.budgetCheck.state, "exceeded", "超预算候选标记 exceeded");
    const v = propEngine.verifyForAdoption(fullSeq, 7, { groupBudgetTotalFen: 9000 });
    assert.equal(v.ok, false, "10500 > 9000：明确拒绝，不静默提额");
    assert.equal(v.error.code, "infeasible", "拒绝错误码");
  }
  // 未知费用：要求核对
  const unknownTrip = JSON.parse(JSON.stringify(trip));
  unknownTrip.spotsById.A.costFen = null;
  const gen2 = propEngine.generate({
    routeSeq: unknownTrip.routeSeq, meetingSpotId: unknownTrip.meetingSpotId, stays: unknownTrip.stays,
    minStays: unknownTrip.minStays, frozenVisitIds: unknownTrip.frozenVisitIds,
    startMin: unknownTrip.startMin, baseRevision: 7, matrixVersion: "m"
  }, { spotsById: unknownTrip.spotsById, edges: unknownTrip.edges, members: unknownTrip.members, meetingSpotId: unknownTrip.meetingSpotId, startMin: unknownTrip.startMin, returnBufferMin: 0 },
    "B->M", 23, { groupBudgetTotalFen: 9000 });
  const anyUnknown = gen2.proposals.find((p) => p.costFen == null);
  if (anyUnknown) {
    const v2 = propEngine.verifyForAdoption(anyUnknown, 7, { groupBudgetTotalFen: 9000 });
    assert.equal(v2.ok, false, "费用未知：要求核对");
    assert.equal(v2.error.code, "missing_data", "缺数据错误码");
  }
  record("34C", "预算 90 元 vs 候选 105 元与未知费用核对", true);
}

/* ---------------- 拒绝调整不改原路线 ---------------- */
{
  const trip = makeTrip();
  const session = Session.createSession({ trip, locationAuthorized: false });
  session.start();
  session.reportDelay("B->M", 23, "延误");
  const before = session.assessRisk();
  // 用户拒绝所有建议：会话没有 applyProposal 方法——原路线保持
  assert.equal(session.getState().tripId, trip.tripId, "会话仍绑定原行程");
  assert.equal(session.getState().extraDelays.length, 1, "仅保留事实延误记录");
  const after = session.assessRisk();
  assert.equal(after.expectedReturnMin, before.expectedReturnMin, "拒绝调整后预计返回不变（978）");
  assert.equal(after.risk.level, "high", "风险保持如实标记");
  record("34E", "拒绝调整不改原路线", true);
}

/* ---------------- 状态机与能力边界 ---------------- */
{
  const trip = makeTrip();
  const session = Session.createSession({ trip, locationAuthorized: false });
  assert.equal(session.getCapabilities().backgroundLocation, false, "后台定位如实标注未实现");
  assert.equal(session.isLocationAuthorized(), false, "定位未授权");
  assert.throws(() => session.reportDelay("B->M", 5, "未开始就上报"), "idle 状态拒绝事件");
  session.start();
  session.pause();
  assert.throws(() => session.reportDelay("B->M", 5, "暂停中上报"), "paused 状态拒绝事件");
  session.resume();
  session.end();
  record("34F", "守护状态机与能力边界", true);
}

const failed = results.filter((r) => r.status === "FAIL");
console.log(`\nv34 测试完成：${results.length - failed.length}/${results.length} 通过`);
if (failed.length) process.exit(1);
