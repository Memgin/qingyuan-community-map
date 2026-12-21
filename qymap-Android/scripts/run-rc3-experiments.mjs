/**
 * Lumina 同行 v3.0.1-rc3 对照实验（A06：重跑 rc2 24 组 + 新增 6 组对抗样例 = 30 组）
 * 输出总数、免问数、追问数、无解数、未知数、误放行数、漏解数（分母为零写不适用）
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { verifyRouteStandalone } from "./independent-verifier.mjs";

const require = createRequire(import.meta.url);
const E = require("../qymap-app/src/main/assets/lumina/lumina-v3-engine.js");

function makeSpotsAndEdges() {
  const spots = [
    { spotId: "meet", name: "江滨集合点", lng: 113.056, lat: 23.6818, tags: [], minStayMin: 0, costFen: 0, walkIntensity: "low" },
    { spotId: "s1", name: "北江栈道", lng: 113.059, lat: 23.686, tags: ["江景", "公园", "摄影"], minStayMin: 40, costFen: 0, walkIntensity: "low" },
    { spotId: "s2", name: "江岸咖啡", lng: 113.063, lat: 23.689, tags: ["咖啡", "江景"], minStayMin: 45, costFen: 3500, walkIntensity: "low" },
    { spotId: "s3", name: "飞来湖公园", lng: 113.028, lat: 23.702, tags: ["公园", "江景", "摄影"], minStayMin: 50, costFen: 0, walkIntensity: "low" },
    { spotId: "s4", name: "老城美食街", lng: 113.052, lat: 23.694, tags: ["美食", "人文"], minStayMin: 40, costFen: 4000, walkIntensity: "low" },
    { spotId: "s5", name: "笔架山步道", lng: 113.042, lat: 23.736, tags: ["爬山", "摄影"], minStayMin: 75, costFen: 6000, walkIntensity: "high" }
  ];
  const spotsById = Object.fromEntries(spots.map((s) => [s.spotId, s]));
  const edges = {};
  for (const a of spots) {
    for (const b of spots) {
      if (a.spotId === b.spotId) continue;
      const km = Math.hypot((a.lng - b.lng) * 102, (a.lat - b.lat) * 111);
      edges[`${a.spotId}->${b.spotId}`] = { minutes: Math.max(8, Math.round((km / 24) * 60) + 6) };
    }
  }
  return { spotsById, edges };
}

function buildScenarios() {
  const { spotsById, edges } = makeSpotsAndEdges();
  const baseCandidates = ["s1", "s2", "s3", "s4", "s5"];
  const rc2Cases = [];

  for (let i = 0; i < 24; i++) {
    const startMin = 780 + (i % 6) * 15;
    const spentTotalFen = (i % 4 === 0) ? 3000 : 0;
    const members = [
      { id: "A", name: "A", budgetFen: null, hardExcl: (i % 3 === 0 ? ["爬山"] : []), prefs: ["江景"] },
      { id: "B", name: "B", budgetFen: null, hardExcl: [], prefs: ["咖啡"] },
      { id: "C", name: "C", budgetFen: null, hardExcl: (i % 2 === 0 ? ["爬山"] : []), prefs: ["美食"] }
    ];
    const questions = [
      { id: "q_loose_1", member: "A", options: [{ field: "departLastByMin", value: 1200 }, { field: "returnByMin", value: 1200 }] },
      { id: "q_time_c", member: "C", options: [{ field: "departLastByMin", value: 960 }, { field: "returnByMin", value: 960 }] },
      { id: "q_budget_b", member: "B", options: [{ field: "budgetPerPersonFen", value: 12000 }, { field: "budgetTotalFen", value: 12000 }] }
    ];
    if (i >= 16) {
      questions.unshift({ id: "q_loose_0", member: "A", options: [{ field: "departLastByMin", value: 1260 }, { field: "returnByMin", value: 1260 }] });
      if (i >= 20) {
        questions.push({ id: "q_tight_5", member: "B", options: [{ field: "budgetPerPersonFen", value: 3000 }, { field: "budgetTotalFen", value: 3000 }] });
      }
    }
    const groundTruth = {};
    questions.forEach((q, qi) => { groundTruth[q.id] = (i + qi) % 2; });
    rc2Cases.push({
      id: `RC2_BASE_${String(i + 1).padStart(2, "0")}`,
      group: "rc2_baseline",
      ctx: { spotsById, edges, meetingSpotId: "meet", candidateSpotIds: baseCandidates, startMin, returnBufferMin: 5, spentTotalFen, members },
      questions,
      groundTruth
    });
  }

  // 新增 6 组对抗样例（跨批预算放首/尾、5 题 32 解释、慢廉 vs 快贵冲突、未知价格阻断）
  const advCases = [];
  const a01Spots = {
    M: { spotId: "M", name: "M", tags: [], minStayMin: 0, costFen: 0 },
    A: { spotId: "A", name: "A", tags: [], minStayMin: 20, costFen: 0 },
    B: { spotId: "B", name: "B", tags: [], minStayMin: 20, costFen: 0 },
    C: { spotId: "C", name: "C", tags: ["咖啡"], minStayMin: 20, costFen: 3500 }
  };
  const a01Edges = {};
  for (const x of Object.keys(a01Spots)) for (const y of Object.keys(a01Spots)) a01Edges[`${x}->${y}`] = { minutes: 10 };
  const a01Qs = [
    { id: "budget", member: "A", options: [{ field: "budgetTotalFen", value: 3000 }, { field: "budgetPerPersonFen", value: 3000 }] },
    { id: "time0", member: "A", options: [{ field: "returnByMin", value: 1050 }, { field: "departLastByMin", value: 1050 }] },
    { id: "time1", member: "B", options: [{ field: "returnByMin", value: 1060 }, { field: "departLastByMin", value: 1060 }] },
    { id: "time2", member: "C", options: [{ field: "returnByMin", value: 1070 }, { field: "departLastByMin", value: 1070 }] }
  ];
  advCases.push({
    id: "ADV_01_BUDGET_FIRST", group: "adversarial",
    ctx: { spotsById: a01Spots, edges: a01Edges, meetingSpotId: "M", candidateSpotIds: ["A", "B", "C"], startMin: 840, returnBufferMin: 5, members: [{ id: "A", prefs: ["咖啡"] }, { id: "B" }, { id: "C" }] },
    questions: a01Qs, groundTruth: { budget: 0, time0: 0, time1: 1, time2: 0 }
  });
  advCases.push({
    id: "ADV_02_BUDGET_LAST", group: "adversarial",
    ctx: { spotsById: a01Spots, edges: a01Edges, meetingSpotId: "M", candidateSpotIds: ["A", "B", "C"], startMin: 840, returnBufferMin: 5, members: [{ id: "A", prefs: ["咖啡"] }, { id: "B" }, { id: "C" }] },
    questions: a01Qs.slice().reverse(), groundTruth: { budget: 1, time0: 1, time1: 0, time2: 1 }
  });
  advCases.push({
    id: "ADV_03_FIVE_Q_32_INTERP", group: "adversarial",
    ctx: { spotsById: a01Spots, edges: a01Edges, meetingSpotId: "M", candidateSpotIds: ["A", "B", "C"], startMin: 840, returnBufferMin: 5, members: [{ id: "A", prefs: ["咖啡"] }, { id: "B" }, { id: "C" }] },
    questions: [...a01Qs, { id: "time3", member: "A", options: [{ field: "returnByMin", value: 1080 }, { field: "departLastByMin", value: 1080 }] }],
    groundTruth: { budget: 0, time0: 0, time1: 0, time2: 0, time3: 1 }
  });

  // ADV_04：慢廉 vs 快贵跨批冲突（全局无解）
  const cSpots = {
    M: { spotId: "M", name: "M", tags: [], minStayMin: 0, costFen: 0 },
    SLOW_A: { spotId: "SLOW_A", name: "慢廉A", tags: [], minStayMin: 60, costFen: 0 },
    SLOW_B: { spotId: "SLOW_B", name: "慢廉B", tags: [], minStayMin: 60, costFen: 0 },
    FAST_A: { spotId: "FAST_A", name: "快贵A", tags: [], minStayMin: 15, costFen: 5000 },
    FAST_B: { spotId: "FAST_B", name: "快贵B", tags: [], minStayMin: 15, costFen: 5000 }
  };
  const cEdges = {};
  for (const x of Object.keys(cSpots)) for (const y of Object.keys(cSpots)) cEdges[`${x}->${y}`] = { minutes: 10 };
  advCases.push({
    id: "ADV_04_JOINT_INFEASIBLE", group: "adversarial",
    ctx: { spotsById: cSpots, edges: cEdges, meetingSpotId: "M", candidateSequences: [["SLOW_A", "SLOW_B"], ["FAST_A", "FAST_B"]], startMin: 840, returnBufferMin: 5, members: [{ id: "A" }, { id: "B" }, { id: "C" }] },
    questions: [
      { id: "q1_b", member: "A", options: [{ field: "budgetTotalFen", value: 3000 }, { field: "budgetPerPersonFen", value: 3000 }] },
      { id: "q2_p", member: "B", options: [{ field: "returnByMin", value: 1100 }, { field: "departLastByMin", value: 1100 }] },
      { id: "q3_p", member: "C", options: [{ field: "returnByMin", value: 1110 }, { field: "departLastByMin", value: 1110 }] },
      { id: "q4_t", member: "A", options: [{ field: "returnByMin", value: 930 }, { field: "departLastByMin", value: 930 }] }
    ],
    groundTruth: { q1_b: 0, q2_p: 0, q3_p: 0, q4_t: 0 }
  });

  // ADV_05：未知费用 + 预算约束（必须返回 unknown / insufficient_data）
  const uSpots = JSON.parse(JSON.stringify(a01Spots));
  uSpots.A.costFen = null;
  uSpots.B.costFen = null;
  advCases.push({
    id: "ADV_05_UNKNOWN_COST", group: "adversarial",
    ctx: { spotsById: uSpots, edges: a01Edges, meetingSpotId: "M", candidateSpotIds: ["A", "B", "C"], startMin: 840, returnBufferMin: 5, members: [{ id: "A" }, { id: "B" }, { id: "C" }] },
    questions: a01Qs, groundTruth: { budget: 0, time0: 0, time1: 0, time2: 0 }
  });

  // ADV_06：单人已花超支风险（A 已花 2500，预算 3000）
  advCases.push({
    id: "ADV_06_PERSONAL_SPENT_CAP", group: "adversarial",
    ctx: { spotsById: a01Spots, edges: a01Edges, meetingSpotId: "M", candidateSpotIds: ["A", "B", "C"], startMin: 840, returnBufferMin: 5, members: [{ id: "A", spentFen: 2500, budgetFen: 3000, prefs: ["咖啡"] }, { id: "B" }, { id: "C" }] },
    questions: a01Qs.slice(1), groundTruth: { time0: 0, time1: 0, time2: 0 }
  });

  return { rc2Cases, advCases };
}

function evalGroup(list) {
  let noAsk = 0, askedCases = 0, totalAsked = 0, infeasible = 0, unknown = 0, falseRelease = 0, missedSolution = 0;
  const times = [];

  for (const sc of list) {
    // 穷举真值检查：真实 groundTruth 下是否存在可行解
    let truthCtx = sc.ctx;
    for (const q of sc.questions) truthCtx = E.applyOptionToCtx(truthCtx, q.member, q.options[sc.groundTruth[q.id]]);
    const truthSol = E.enumerateRoutes(truthCtx, { minStops: 2, maxStops: 3 });
    const truthHasSolution = truthSol.feasible.length > 0;

    let ctx = sc.ctx;
    let rem = sc.questions.slice();
    let asked = 0;
    let finalRoute = null;
    let finalStatus = "ready";
    const t0 = performance.now();

    while (rem.length > 0) {
      const dec = E.rankClarificationQuestions(ctx, rem, { minStops: 2, maxStops: 3 });
      finalStatus = dec.status;
      if (dec.status === "infeasible" || dec.status === "insufficient_data" || dec.status === "search_limit_exceeded") {
        finalRoute = null;
        break;
      }
      if (!dec.shouldAsk) {
        finalRoute = dec.commonBestRoute || null;
        break;
      }
      asked++;
      const q = dec.topQuestion;
      ctx = E.applyOptionToCtx(ctx, q.member, q.options[sc.groundTruth[q.id]]);
      rem = rem.filter((x) => x.id !== q.id);
      if (rem.length === 0) {
        const sol = E.enumerateRoutes(ctx, { minStops: 2, maxStops: 3 });
        finalStatus = sol.feasible.length > 0 ? "ready" : (sol.unknownData.length > 0 ? "insufficient_data" : "infeasible");
        finalRoute = sol.feasible[0] || null;
      }
    }
    times.push(performance.now() - t0);

    totalAsked += asked;
    if (asked === 0 && finalRoute) noAsk++;
    if (asked > 0) askedCases++;
    if (finalStatus === "infeasible") infeasible++;
    if (finalStatus === "insufficient_data") unknown++;

    if (finalRoute) {
      const v = verifyRouteStandalone(finalRoute.seqIds, truthCtx);
      if (!v.valid) falseRelease++;
    } else if (truthHasSolution && finalStatus !== "insufficient_data") {
      missedSolution++;
    }
  }

  times.sort((a, b) => a - b);
  return {
    total: list.length,
    noAsk,
    askedCases,
    avgAsked: list.length ? Number((totalAsked / list.length).toFixed(2)) : "不适用",
    infeasible,
    unknown,
    falseRelease,
    missedSolution,
    p50Ms: Number(times[Math.floor(times.length * 0.5)].toFixed(2)),
    p95Ms: Number(times[Math.min(times.length - 1, Math.floor(times.length * 0.95))].toFixed(2))
  };
}

const { rc2Cases, advCases } = buildScenarios();
const rc2Summary = evalGroup(rc2Cases);
const advSummary = evalGroup(advCases);

const outDir = path.join(process.cwd(), "local-deliverables/v3.0.1-rc3/Experiments");
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(
  path.join(outDir, "rc3-experiment-results.json"),
  JSON.stringify({ generatedAt: new Date().toISOString(), version: "3.0.1-rc3", rc2Summary, advSummary }, null, 2),
  "utf8"
);

console.log("=== Lumina v3.0.1-rc3 对照与对抗实验汇总 ===");
console.log("  [rc2 24组重跑]", JSON.stringify(rc2Summary));
console.log("  [新增 6组对抗]", JSON.stringify(advSummary));
if (rc2Summary.falseRelease > 0 || advSummary.falseRelease > 0 || rc2Summary.missedSolution > 0 || advSummary.missedSolution > 0) {
  throw new Error("实验存在误放行或漏解！");
}
