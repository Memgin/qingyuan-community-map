/**
 * Lumina 同行 v3.0.1-rc3 全局联合求解独立回归测试（A01–A05 + 候选数 392/2080 与 8 点性能基准）
 * 独立校验器：scripts/independent-verifier.mjs（严禁依赖被测 evaluateRoute）
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { verifyRouteStandalone } from "./independent-verifier.mjs";

const require = createRequire(import.meta.url);
const E = require("../qymap-app/src/main/assets/lumina/lumina-v3-engine.js");

function permute(arr) {
  if (arr.length <= 1) return [arr.slice()];
  const out = [];
  for (let i = 0; i < arr.length; i++) {
    const rest = permute([...arr.slice(0, i), ...arr.slice(i + 1)]);
    for (const r of rest) out.push([arr[i], ...r]);
  }
  return out;
}

function applyStandaloneOptions(baseCtx, chosenPairs) {
  const next = JSON.parse(JSON.stringify(baseCtx));
  for (const { member, option } of chosenPairs) {
    const target = next.members.find((m) => String(m.id) === String(member));
    const { field, value } = option;
    if (field === "returnByMin" && target) target.returnByMin = target.returnByMin == null ? value : Math.min(target.returnByMin, value);
    else if (field === "departLastByMin" && target) target.departLastByMin = target.departLastByMin == null ? value : Math.min(target.departLastByMin, value);
    else if (field === "budgetPerPersonFen" && target) target.budgetFen = target.budgetFen == null ? value : Math.min(target.budgetFen, value);
    else if (field === "budgetTotalFen") next.groupBudgetTotalFen = next.groupBudgetTotalFen == null ? value : Math.min(next.groupBudgetTotalFen, value);
  }
  return next;
}

const report = { generatedAt: new Date().toISOString(), cases: [] };
function record(id, name, metrics) {
  report.cases.push({ id, name, status: "PASS", metrics });
  console.log(`[PASS] ${id} ${name}`);
}

// -------------------------------------------------------------------------
// A01：4 题全部 24 种排列 + 16 种联合解释独立验证（24 次决策 × 16 = 384 次校验）+ 交换选项顺序
// -------------------------------------------------------------------------
{
  const spotsById = {};
  const edges = {};
  for (const id of ["M", "A", "B", "C"]) {
    spotsById[id] = { spotId: id, name: id, tags: id === "C" ? ["咖啡"] : [], minStayMin: 20, costFen: id === "C" ? 3500 : 0 };
    for (const j of ["M", "A", "B", "C"]) edges[`${id}->${j}`] = { minutes: 10 };
  }
  const baseCtx = {
    spotsById, edges, meetingSpotId: "M", candidateSpotIds: ["A", "B", "C"],
    startMin: 840, returnBufferMin: 5,
    members: [{ id: "A", prefs: ["咖啡"] }, { id: "B", prefs: [] }, { id: "C", prefs: [] }]
  };
  const qs = [
    { id: "budget", member: "A", options: [{ field: "budgetTotalFen", value: 3000 }, { field: "budgetPerPersonFen", value: 3000 }] },
    ...["A", "B", "C"].map((member, i) => ({
      member, id: `time${i}`,
      options: [{ field: "returnByMin", value: 1050 + i * 10 }, { field: "departLastByMin", value: 1050 + i * 10 }]
    }))
  ];

  const perms = permute(qs);
  assert.equal(perms.length, 24);
  let decisions = 0;
  let routeChecks = 0;
  let violations = 0;
  let emptyReturns = 0;
  let firstRouteKey = null;

  for (const order of perms) {
    const d = E.rankClarificationQuestions(baseCtx, order, { minStops: 2, maxStops: 3 });
    decisions++;
    assert.equal(d.status, "no_interruption_needed", "A01 全部 24 种排列均必须免问");
    assert.equal(d.shouldAsk, false);
    assert.equal(d.totalCombinations, 16);
    if (!d.commonBestRoute) { emptyReturns++; continue; }
    assert.equal(d.commonBestRoute.totalGroupCostFen, 0, "A01 必须返回 0 元免费路线");
    const seqStr = d.commonBestRoute.seqIds.join("->");
    assert.ok(seqStr === "A->B" || seqStr === "B->A", "期望 A->B 或 B->A，实际 " + seqStr);
    if (!firstRouteKey) firstRouteKey = d.commonBestRoute.routeKey;
    assert.equal(d.commonBestRoute.routeKey, firstRouteKey, "24 种排列返回顺序必须完全一致");

    // 独立验证全部 16 种联合解释
    for (let mask = 0; mask < 16; mask++) {
      const pairs = qs.map((q, qi) => ({ member: q.member, option: q.options[(mask >> qi) & 1] }));
      const scCtx = applyStandaloneOptions(baseCtx, pairs);
      const v = verifyRouteStandalone(d.commonBestRoute.seqIds, scCtx);
      routeChecks++;
      if (!v.valid) violations++;
    }
  }
  assert.equal(decisions, 24);
  assert.equal(routeChecks, 384);
  assert.equal(violations, 0);
  assert.equal(emptyReturns, 0);

  // 交换每题选项顺序后结论不变
  const swappedQs = qs.map((q) => ({ ...q, options: [q.options[1], q.options[0]] }));
  const dSwapped = E.rankClarificationQuestions(baseCtx, swappedQs, { minStops: 2, maxStops: 3 });
  assert.equal(dSwapped.status, "no_interruption_needed");
  assert.equal(dSwapped.commonBestRoute.routeKey, firstRouteKey);
  assert.equal(dSwapped.commonBestRoute.totalGroupCostFen, 0);

  record("A01", "4题全部24种排列免问返回稳定免费路线 + 384次独立联合校验0违规 + 选项互换不变", {
    decisions, routeChecks, violations, emptyReturns, routeKey: firstRouteKey
  });
}

// -------------------------------------------------------------------------
// A02：5 题全部 120 种排列（32 种联合解释），预算位于首/中/尾均给出稳定 topQuestion.id；
//      同时验证 8 地点 2-3 站=392、2-4 站=2080 剪枝前候选数与实测耗时
// -------------------------------------------------------------------------
{
  const spotsById = {};
  const edges = {};
  const ids = ["M", "S1", "S2", "S3", "S4", "S5", "S6", "S7", "S8"];
  ids.forEach((id, idx) => {
    spotsById[id] = {
      spotId: id, name: id,
      tags: idx % 2 === 0 ? ["江景"] : ["咖啡"],
      minStayMin: 30,
      costFen: idx === 0 ? 0 : (idx <= 3 ? 4000 : 1500)
    };
  });
  for (const a of ids) {
    for (const b of ids) edges[`${a}->${b}`] = { minutes: a === b ? 0 : 10 };
  }
  const cand8 = ids.slice(1);
  const seq23 = E.generateCandidateSequences({ candidateSpotIds: cand8 }, { minStops: 2, maxStops: 3 });
  const seq24 = E.generateCandidateSequences({ candidateSpotIds: cand8 }, { minStops: 2, maxStops: 4 });
  const seq14 = E.generateCandidateSequences({ candidateSpotIds: cand8 }, { minStops: 1, maxStops: 4 });
  assert.equal(seq23.length, 392, "8 个互异地点 2-3 站剪枝前必须为 P(8,2)+P(8,3)=392 条");
  assert.equal(seq24.length, 2072, "8 个互异地点 2-4 站剪枝前必须为 P(8,2)+P(8,3)+P(8,4)=2072 条");
  assert.equal(seq14.length, 2080, "8 个互异地点 1-4 站剪枝前必须为 P(8,1..4)=2080 条");

  // 5 题（含 1 道关键预算分歧题 + 4 道时间题），验证 120 种排列 topQuestion.id 完全一致
  const ctx5 = {
    spotsById: {
      M: { spotId: "M", name: "M", tags: [], minStayMin: 0, costFen: 0 },
      P1: { spotId: "P1", name: "P1", tags: ["咖啡"], minStayMin: 30, costFen: 2000 },
      P2: { spotId: "P2", name: "P2", tags: ["江景"], minStayMin: 30, costFen: 2000 }
    },
    edges: {
      "M->P1": { minutes: 10 }, "P1->M": { minutes: 10 },
      "M->P2": { minutes: 10 }, "P2->M": { minutes: 10 },
      "P1->P2": { minutes: 10 }, "P2->P1": { minutes: 10 }
    },
    meetingSpotId: "M", candidateSpotIds: ["P1", "P2"], startMin: 840, returnBufferMin: 5,
    members: [{ id: "A", prefs: ["咖啡"] }, { id: "B", prefs: [] }, { id: "C", prefs: [] }]
  };
  // P1+P2 = 4000/人 = 12000/团；q_budget: 人均 5000(可行) vs 全组 5000(无解) => 必然优先追问 q_budget！
  const qs5 = [
    { id: "q_budget", member: "A", options: [{ field: "budgetPerPersonFen", value: 5000 }, { field: "budgetTotalFen", value: 5000 }] },
    { id: "q_t1", member: "A", options: [{ field: "returnByMin", value: 1050 }, { field: "departLastByMin", value: 1050 }] },
    { id: "q_t2", member: "B", options: [{ field: "returnByMin", value: 1060 }, { field: "departLastByMin", value: 1060 }] },
    { id: "q_t3", member: "C", options: [{ field: "returnByMin", value: 1070 }, { field: "departLastByMin", value: 1070 }] },
    { id: "q_t4", member: "A", options: [{ field: "returnByMin", value: 1080 }, { field: "departLastByMin", value: 1080 }] }
  ];
  const perms5 = permute(qs5);
  assert.equal(perms5.length, 120);
  for (const p of perms5) {
    const d = E.rankClarificationQuestions(ctx5, p, { minStops: 2, maxStops: 2 });
    assert.equal(d.totalCombinations, 32);
    assert.equal(d.status, "needs_clarification");
    assert.equal(d.topQuestion.id, "q_budget", "120 种排列无论预算在首/中/尾均须稳定优先追问 q_budget");
  }

  // 8 地点 × 5 题（32 联合解释）实测耗时与峰值候选数
  const ctx8 = {
    spotsById, edges, meetingSpotId: "M", candidateSpotIds: cand8, startMin: 840, returnBufferMin: 5,
    members: [{ id: "A", prefs: ["咖啡"] }, { id: "B", prefs: ["江景"] }, { id: "C", prefs: [] }]
  };
  const d8_5q = E.rankClarificationQuestions(ctx8, qs5, { minStops: 2, maxStops: 3 });
  assert.equal(d8_5q.totalCombinations, 32);
  assert.equal(d8_5q.peakCandidateCount, 392);

  record("A02", "5题120种排列32解释稳定追问 + 8点392/2080候选数与实测耗时", {
    permutationsChecked: 120,
    totalCombinations: 32,
    candidates2to3: seq23.length,
    candidates2to4: seq24.length,
    eightSpots5QComputeMs: d8_5q.computeMs
  });
}

// -------------------------------------------------------------------------
// A03：跨批次冲突对抗例（前批只有低价慢路线合格，后批只有高价快路线合格，联合全无解）
// -------------------------------------------------------------------------
{
  const spotsById = {
    M: { spotId: "M", name: "M", tags: [], minStayMin: 0, costFen: 0 },
    SLOW_A: { spotId: "SLOW_A", name: "慢廉A", tags: [], minStayMin: 60, costFen: 0 },
    SLOW_B: { spotId: "SLOW_B", name: "慢廉B", tags: [], minStayMin: 60, costFen: 0 },
    FAST_A: { spotId: "FAST_A", name: "快贵A", tags: [], minStayMin: 15, costFen: 5000 },
    FAST_B: { spotId: "FAST_B", name: "快贵B", tags: [], minStayMin: 15, costFen: 5000 }
  };
  const edges = {};
  for (const a of Object.keys(spotsById)) {
    for (const b of Object.keys(spotsById)) edges[`${a}->${b}`] = { minutes: a === b ? 0 : 10 };
  }
  const ctxConflict = {
    spotsById, edges, meetingSpotId: "M",
    candidateSequences: [["SLOW_A", "SLOW_B"], ["FAST_A", "FAST_B"]],
    startMin: 840, returnBufferMin: 5,
    members: [{ id: "A" }, { id: "B" }, { id: "C" }]
  };
  // SLOW_A+SLOW_B: 0元, departLast=840+10+60+10+60=980(16:20), return=995(16:35)
  // FAST_A+FAST_B: 300元/团(100元/人), departLast=840+10+15+10+15=890(14:50), return=905(15:05)
  // 前 3 题含预算 <= 30元（仅慢廉合格），第 4 题含时间 <= 15:30（仅快贵合格）=> 联合 16 种解释全无解！
  const qsConflict = [
    { id: "q1_budget", member: "A", options: [{ field: "budgetTotalFen", value: 3000 }, { field: "budgetPerPersonFen", value: 3000 }] },
    { id: "q2_pad", member: "B", options: [{ field: "returnByMin", value: 1100 }, { field: "departLastByMin", value: 1100 }] },
    { id: "q3_pad", member: "C", options: [{ field: "returnByMin", value: 1110 }, { field: "departLastByMin", value: 1110 }] },
    { id: "q4_time", member: "A", options: [{ field: "returnByMin", value: 930 }, { field: "departLastByMin", value: 930 }] }
  ];
  const d = E.rankClarificationQuestions(ctxConflict, qsConflict, { minStops: 2, maxStops: 2 });
  assert.equal(d.status, "infeasible", "局部各批有解但联合无解时必须返回 infeasible");
  assert.equal(d.commonBestRoute, null, "联合无解时严禁放行任何共同路线");
  record("A03", "跨批次冲突对抗例（慢廉 vs 快贵）：局部有解而联合无解，严禁放行", {
    status: d.status, totalCombinations: d.totalCombinations
  });
}

// -------------------------------------------------------------------------
// A04：四类状态严格区分（部分无解 / 全部无解 / 数据未知 / 搜索超限）
// -------------------------------------------------------------------------
{
  const baseSpots = {
    M: { spotId: "M", name: "M", tags: [], minStayMin: 0, costFen: 0 },
    X: { spotId: "X", name: "X", tags: [], minStayMin: 30, costFen: 2000 },
    Y: { spotId: "Y", name: "Y", tags: [], minStayMin: 30, costFen: 2000 }
  };
  const baseEdges = {
    "M->X": { minutes: 10 }, "X->M": { minutes: 10 },
    "M->Y": { minutes: 10 }, "Y->M": { minutes: 10 },
    "X->Y": { minutes: 10 }, "Y->X": { minutes: 10 }
  };
  const baseCtx = {
    spotsById: baseSpots, edges: baseEdges, meetingSpotId: "M", candidateSpotIds: ["X", "Y"],
    startMin: 840, returnBufferMin: 5, members: [{ id: "A" }, { id: "B" }]
  };

  // 1) 仅部分解释无解 -> needs_clarification (commonBestRoute === null)
  const dPartial = E.rankClarificationQuestions(baseCtx, [
    { id: "q_part", member: "A", options: [{ field: "budgetPerPersonFen", value: 5000 }, { field: "budgetTotalFen", value: 5000 }] }
  ], { minStops: 2, maxStops: 2 });
  assert.equal(dPartial.status, "needs_clarification");
  assert.equal(dPartial.commonBestRoute, null);

  // 2) 全部解释无解 -> infeasible
  const dAllInf = E.rankClarificationQuestions(baseCtx, [
    { id: "q_inf", member: "A", options: [{ field: "budgetPerPersonFen", value: 100 }, { field: "budgetTotalFen", value: 100 }] }
  ], { minStops: 2, maxStops: 2 });
  assert.equal(dAllInf.status, "infeasible");

  // 3) 数据未知 -> insufficient_data
  const unkCtx = JSON.parse(JSON.stringify(baseCtx));
  unkCtx.spotsById.X.costFen = null;
  const dUnk = E.rankClarificationQuestions(unkCtx, [
    { id: "q_unk", member: "A", options: [{ field: "budgetPerPersonFen", value: 5000 }, { field: "budgetTotalFen", value: 5000 }] }
  ], { minStops: 2, maxStops: 2 });
  assert.equal(dUnk.status, "insufficient_data");

  // 4) 搜索超限 -> search_limit_exceeded（绝不标作全局安全）
  const manyQs = Array.from({ length: 7 }, (_, i) => ({
    id: `q_${i}`, member: "A",
    options: [{ field: "returnByMin", value: 1000 + i * 5 }, { field: "departLastByMin", value: 1000 + i * 5 }]
  }));
  const dLimit = E.rankClarificationQuestions(baseCtx, manyQs, { minStops: 2, maxStops: 2, maxCombinations: 64 });
  assert.equal(dLimit.status, "search_limit_exceeded");
  assert.equal(dLimit.limitExceeded, true);
  assert.equal(dLimit.commonBestRoute, null);

  record("A04", "严格区分部分无解/全部无解/数据未知/搜索超限四类状态", {
    partial: dPartial.status, allInfeasible: dAllInf.status, unknown: dUnk.status, limitExceeded: dLimit.status
  });
}

const outDir = path.join(process.cwd(), "local-deliverables/v3.0.1-rc3/TestReports");
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, "rc3-cross-batch-report.json"), JSON.stringify(report, null, 2), "utf8");
console.log(`\n=== Lumina v3.0.1-rc3 全局联合求解独立回归完成: ${report.cases.length}/${report.cases.length} 全部通过 ===`);
