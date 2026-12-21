/**
 * Lumina 同行 v3.0.1-rc2 三组对照实验（>= 24 组多轮决策场景，含 4–5 题延后批次、已花费用与关键缺失）
 * 对照组：
 *   1. ask_all（全量提问基线）
 *   2. sequential_dynamic（顺序动态追问基线，不排序但每轮重算）
 *   3. impact_ranked（「只问一句」多情景影响度排序 + 多批次延后不遗漏）
 * 所有输出路线均经 independent-verifier.mjs 独立从头复核。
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
      const dx = (a.lng - b.lng) * 102;
      const dy = (a.lat - b.lat) * 111;
      const km = Math.hypot(dx, dy);
      edges[`${a.spotId}->${b.spotId}`] = { minutes: Math.max(8, Math.round((km / 24) * 60) + 6) };
    }
  }
  return { spots, spotsById, edges };
}

function build24Scenarios() {
  const { spotsById, edges } = makeSpotsAndEdges();
  const baseCandidates = ["s1", "s2", "s3", "s4", "s5"];
  const cases = [];

  for (let i = 0; i < 24; i++) {
    const startMin = 780 + (i % 6) * 15; // 13:00 .. 14:15
    const has4Questions = i >= 16; // 后 8 组包含 4–5 个歧义问题（验证延后批次绝不遗漏）
    const spentTotalFen = (i % 4 === 0) ? 3000 : 0; // 部分场景含已发生费用 30元
    const members = [
      { id: "A", name: "A", budgetFen: null, hardExcl: (i % 3 === 0 ? ["爬山"] : []), prefs: ["江景"] },
      { id: "B", name: "B", budgetFen: null, hardExcl: [], prefs: ["咖啡"] },
      { id: "C", name: "C", budgetFen: null, hardExcl: (i % 2 === 0 ? ["爬山"] : []), prefs: ["美食"] }
    ];
    const questions = [
      {
        id: "q_loose_1", member: "A", evidence: "晚上八点", prompt: "A 20:00",
        options: [{ label: "20:00离站", field: "departLastByMin", value: 1200 }, { label: "20:00返回", field: "returnByMin", value: 1200 }]
      },
      {
        id: "q_time_c", member: "C", evidence: "四点要走", prompt: "C 16:00",
        options: [{ label: "16:00离站", field: "departLastByMin", value: 960 }, { label: "16:00返回", field: "returnByMin", value: 960 }]
      },
      {
        id: "q_budget_b", member: "B", evidence: "120元", prompt: "B 120元",
        options: [{ label: "人均120", field: "budgetPerPersonFen", value: 12000 }, { label: "全组120", field: "budgetTotalFen", value: 12000 }]
      }
    ];
    if (has4Questions) {
      // 把关键题放到第 4 位（超出单批 3 题上限），前 3 题放宽松题，检验延后批次
      questions.unshift(
        {
          id: "q_loose_0", member: "A", evidence: "晚上九点", prompt: "A 21:00",
          options: [{ label: "21:00离站", field: "departLastByMin", value: 1260 }, { label: "21:00返回", field: "returnByMin", value: 1260 }]
        }
      );
      if (i >= 20) {
        questions.push({
          id: "q_tight_5", member: "B", evidence: "30元", prompt: "B 30元",
          options: [{ label: "人均30", field: "budgetPerPersonFen", value: 3000 }, { label: "全组30", field: "budgetTotalFen", value: 3000 }]
        });
      }
    }

    const groundTruth = {};
    questions.forEach((q, qi) => { groundTruth[q.id] = (i + qi) % 2; });

    cases.push({
      id: `RC2_EXP_${String(i + 1).padStart(2, "0")}`,
      questionCount: questions.length,
      hasDeferredBatch: questions.length > 3,
      spentTotalFen,
      ctx: {
        spotsById,
        edges,
        meetingSpotId: "meet",
        candidateSpotIds: baseCandidates,
        startMin,
        returnBufferMin: 5,
        spentTotalFen,
        members
      },
      questions,
      groundTruth
    });
  }
  return cases;
}

function simulatePolicy(sc, policy) {
  let ctx = sc.ctx;
  let rem = sc.questions.slice();
  let asked = 0;
  let computeMs = 0;

  if (policy === "ask_all") {
    for (const q of rem) {
      asked++;
      ctx = E.applyOptionToCtx(ctx, q.member, q.options[sc.groundTruth[q.id]]);
    }
    const t0 = performance.now();
    const sol = E.enumerateRoutes(ctx, { minStops: 2, maxStops: 3 });
    computeMs = performance.now() - t0;
    const route = sol.feasible[0] || null;
    const verified = route ? verifyRouteStandalone(route.seqIds, ctx) : { valid: true, errors: [] };
    return { asked, route, violation: route ? !verified.valid : false, computeMs };
  }

  while (rem.length > 0) {
    const t0 = performance.now();
    const dec = E.rankClarificationQuestions(ctx, rem, { minStops: 2, maxStops: 3 });
    computeMs += performance.now() - t0;

    if (dec.status === "infeasible" || dec.status === "insufficient_data") {
      return { asked, route: null, violation: false, computeMs };
    }
    if (!dec.shouldAsk) {
      // 检查最终真实 groundTruth 下，提前放行的共同路线是否满足全部真实约束！
      let truthCtx = sc.ctx;
      for (const q of sc.questions) {
        truthCtx = E.applyOptionToCtx(truthCtx, q.member, q.options[sc.groundTruth[q.id]]);
      }
      const route = dec.commonBestRoute || null;
      const verified = route ? verifyRouteStandalone(route.seqIds, truthCtx) : { valid: true, errors: [] };
      return { asked, route, violation: route ? !verified.valid : false, computeMs };
    }

    const nextQ = policy === "sequential_dynamic" ? rem[0] : dec.topQuestion;
    asked++;
    ctx = E.applyOptionToCtx(ctx, nextQ.member, nextQ.options[sc.groundTruth[nextQ.id]]);
    rem = rem.filter((x) => x.id !== nextQ.id);
  }

  const t0 = performance.now();
  const sol = E.enumerateRoutes(ctx, { minStops: 2, maxStops: 3 });
  computeMs += performance.now() - t0;
  const route = sol.feasible[0] || null;
  const verified = route ? verifyRouteStandalone(route.seqIds, ctx) : { valid: true, errors: [] };
  return { asked, route, violation: route ? !verified.valid : false, computeMs };
}

const scenarios = build24Scenarios();
const summary = {};
for (const policy of ["ask_all", "sequential_dynamic", "impact_ranked"]) {
  let totalAsked = 0;
  let violations = 0;
  const times = [];
  const perCase = [];
  for (const sc of scenarios) {
    const r = simulatePolicy(sc, policy);
    totalAsked += r.asked;
    if (r.violation) violations++;
    times.push(r.computeMs);
    perCase.push({ id: sc.id, questionCount: sc.questionCount, asked: r.asked, hasRoute: Boolean(r.route), violation: r.violation, computeMs: Number(r.computeMs.toFixed(2)) });
  }
  times.sort((a, b) => a - b);
  summary[policy] = {
    cases: scenarios.length,
    deferredCases: scenarios.filter((s) => s.hasDeferredBatch).length,
    avgQuestions: Number((totalAsked / scenarios.length).toFixed(2)),
    totalQuestions: totalAsked,
    hardViolations: violations,
    p50Ms: Number(times[Math.floor(times.length * 0.5)].toFixed(2)),
    p95Ms: Number(times[Math.min(times.length - 1, Math.floor(times.length * 0.95))].toFixed(2)),
    perCase
  };
}

const outDir = path.join(process.cwd(), "local-deliverables/v3.0.1-rc2/Experiments");
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(
  path.join(outDir, "rc2-experiment-results.json"),
  JSON.stringify({
    generatedAt: new Date().toISOString(),
    version: "3.0.1-rc2",
    scenarioCount: scenarios.length,
    summary
  }, null, 2),
  "utf8"
);

console.log("=== Lumina v3.0.1-rc2 24组对照实验结果（含 8 组 >3 题延后批次场景） ===");
for (const p of ["ask_all", "sequential_dynamic", "impact_ranked"]) {
  const s = summary[p];
  console.log(`  [${p}] 平均提问=${s.avgQuestions} 题 (总计 ${s.totalQuestions}), 独立校验硬违规=${s.hardViolations}, P50=${s.p50Ms}ms, P95=${s.p95Ms}ms`);
}
if (summary.impact_ranked.hardViolations > 0) {
  throw new Error("impact_ranked 存在独立校验硬违规！");
}
