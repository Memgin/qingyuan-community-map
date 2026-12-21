#!/usr/bin/env node
/**
 * Lumina v3.0.1 严谨三组多轮对照实验（20 组 2-4 人场景）+ 30 条中文语义提取评测
 * 特点：
 * - 每道题 A/B 选项语义严格不同（杜绝同义/同值凑数）
 * - 三组策略（全量提问 / 原顺序动态追问 / 影响排序动态追问）均连续多轮跑完直到停止条件
 * - 每条产出路线经独立校验器 verifyRouteStandalone 复核（零复用 evaluateRoute）
 * - 真实结果如实记录，写入 local-deliverables/v3.0.1/experiment-results.json
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";
import { verifyRouteStandalone } from "./independent-verifier.mjs";

const require = createRequire(import.meta.url);
const E = require("../qymap-app/src/main/assets/lumina/lumina-v3-engine.js");

function buildBenchGraph() {
  const specs = [
    { id: "s1", name: "江滨栈道", tags: ["江景", "公园"], stay: 35, cost: 0, walk: "low" },
    { id: "s2", name: "江岸咖啡", tags: ["咖啡", "江景"], stay: 40, cost: 3500, walk: "low" },
    { id: "s3", name: "老城美食", tags: ["美食", "人文"], stay: 40, cost: 4000, walk: "medium" },
    { id: "s4", name: "湿地观景", tags: ["江景", "摄影"], stay: 45, cost: 0, walk: "medium" },
    { id: "s5", name: "登山步道", tags: ["爬山", "摄影"], stay: 70, cost: 6000, walk: "high" },
    { id: "s6", name: "书院茶舍", tags: ["咖啡", "人文"], stay: 35, cost: 2500, walk: "low" },
    { id: "s7", name: "古村漫步", tags: ["人文", "公园"], stay: 45, cost: 1500, walk: "medium" },
    { id: "s8", name: "温泉休闲", tags: ["温泉", "散步"], stay: 60, cost: 8000, walk: "low" }
  ];
  const spotsById = { meet: { spotId: "meet", name: "实验集合点", tags: [], minStayMin: 0, costFen: 0, walkIntensity: "low" } };
  const candidateSpotIds = [];
  specs.forEach((s) => {
    candidateSpotIds.push(s.id);
    spotsById[s.id] = { spotId: s.id, name: s.name, tags: s.tags, minStayMin: s.stay, costFen: s.cost, walkIntensity: s.walk };
  });
  const all = ["meet", ...candidateSpotIds];
  const edges = {};
  for (let i = 0; i < all.length; i++) {
    for (let j = 0; j < all.length; j++) {
      if (i === j) continue;
      edges[`${all[i]}->${all[j]}`] = { minutes: 10 + ((i * 5 + j * 7) % 18), source: "bench" };
    }
  }
  return { spotsById, candidateSpotIds, edges };
}

function build20Scenarios() {
  const graph = buildBenchGraph();
  const cases = [];
  for (let i = 0; i < 20; i++) {
    const startMin = 810 + (i % 4) * 15; // 13:30..14:15
    const memberCount = 2 + (i % 3); // 2, 3, or 4 members
    const members = [
      { id: "A", name: "A", returnByMin: 1080, budgetFen: 15000, hardExcl: [], prefs: ["江景", "摄影"] },
      { id: "B", name: "B", returnByMin: 1080, budgetFen: 12000, hardExcl: [], prefs: ["咖啡", "人文"] },
      { id: "C", name: "C", returnByMin: 1080, budgetFen: 12000, hardExcl: [], prefs: ["美食"] },
      { id: "D", name: "D", returnByMin: 1080, budgetFen: 12000, hardExcl: [], prefs: ["公园"] }
    ].slice(0, memberCount);

    const cutoff = 935 + (i % 5) * 20; // 15:35..16:55
    const budgetVal = 4000 + (i % 4) * 2000;
    // 3 道语义严格不同的问题（每题 A vs B 语义完全不同）
    const questions = [
      {
        id: "q_climb",
        member: members[0].id,
        options: [
          { field: "excludedTag", value: "爬山" },
          { field: "softExcludedTag", value: "爬山" }
        ]
      },
      {
        id: "q_budget",
        member: members[1].id,
        options: [
          { field: "budgetPerPersonFen", value: budgetVal },
          { field: "budgetTotalFen", value: budgetVal }
        ]
      },
      {
        id: "q_time",
        member: members[members.length - 1].id,
        options: [
          { field: "departLastByMin", value: cutoff },
          { field: "returnByMin", value: cutoff }
        ]
      }
    ];
    // 固定隐藏真实答案（确定性种子）
    const truth = {
      q_climb: i % 2,
      q_budget: Math.floor(i / 2) % 2,
      q_time: Math.floor(i / 4) % 2
    };
    // 特殊边缘场景：第 19 组模拟缺返程边（数据不足）
    const edges = { ...graph.edges };
    if (i === 19) {
      for (const sid of graph.candidateSpotIds) delete edges[`${sid}->meet`];
    }
    cases.push({
      caseId: `C${String(i + 1).padStart(2, "0")}`,
      ctx: {
        spotsById: graph.spotsById,
        edges,
        meetingSpotId: "meet",
        candidateSpotIds: graph.candidateSpotIds,
        startMin,
        returnBufferMin: 5,
        members
      },
      questions,
      truth
    });
  }
  return cases;
}

function runStrategy(sc, mode) {
  const t0 = performance.now();
  let ctx = sc.ctx;
  let rem = sc.questions.slice();
  let asked = [];
  let endStatus = "ready";
  let finalRoute = null;

  if (mode === "ask_all") {
    for (const q of rem) {
      asked.push(q.id);
      ctx = E.applyOptionToCtx(ctx, q.member, q.options[sc.truth[q.id]]);
    }
    const sol = E.enumerateRoutes(ctx, { minStops: 2, maxStops: 3 });
    if (sol.feasible.length > 0) { finalRoute = sol.feasible[0]; endStatus = "feasible"; }
    else endStatus = sol.unknownData.length > 0 ? "insufficient_data" : "infeasible";
  } else {
    // sequential_dynamic 或 impact_ranked：共用完全相同的停止条件（rankClarificationQuestions.shouldAsk）
    while (rem.length > 0) {
      const rank = E.rankClarificationQuestions(ctx, rem, { minStops: 2, maxStops: 3 });
      if (rank.status === "insufficient_data" || rank.status === "infeasible") {
        endStatus = rank.status;
        finalRoute = null;
        break;
      }
      if (!rank.shouldAsk) {
        finalRoute = rank.commonBestRoute;
        endStatus = finalRoute ? "feasible" : "infeasible";
        break;
      }
      const nextQ = mode === "impact_ranked" ? rank.topQuestion : rem[0];
      asked.push(nextQ.id);
      ctx = E.applyOptionToCtx(ctx, nextQ.member, nextQ.options[sc.truth[nextQ.id]]);
      rem = rem.filter((q) => q.id !== nextQ.id);
    }
    if (finalRoute == null && endStatus === "ready") {
      const sol = E.enumerateRoutes(ctx, { minStops: 2, maxStops: 3 });
      if (sol.feasible.length > 0) { finalRoute = sol.feasible[0]; endStatus = "feasible"; }
      else endStatus = sol.unknownData.length > 0 ? "insufficient_data" : "infeasible";
    }
  }

  const elapsedMs = Number((performance.now() - t0).toFixed(2));
  // 按全部真实答案构建全知上下文，用独立校验器验证产出的路线
  let oracleCtx = sc.ctx;
  for (const q of sc.questions) {
    oracleCtx = E.applyOptionToCtx(oracleCtx, q.member, q.options[sc.truth[q.id]]);
  }
  const indep = finalRoute ? verifyRouteStandalone(finalRoute.seqIds, oracleCtx) : null;
  const oracleScore = finalRoute ? E.evaluateRoute(finalRoute.seqIds, oracleCtx) : null;
  return {
    caseId: sc.caseId,
    mode,
    askedCount: asked.length,
    askedTrace: asked,
    endStatus,
    elapsedMs,
    indepValid: indep ? indep.valid : null,
    indepErrors: indep ? indep.errors : [],
    scoreUnderTruth: oracleScore && oracleScore.status === "feasible" ? oracleScore.score : null
  };
}

const scenarios = build20Scenarios();
const summary = { ask_all: [], sequential_dynamic: [], impact_ranked: [] };
for (const sc of scenarios) {
  summary.ask_all.push(runStrategy(sc, "ask_all"));
  summary.sequential_dynamic.push(runStrategy(sc, "sequential_dynamic"));
  summary.impact_ranked.push(runStrategy(sc, "impact_ranked"));
}

function stats(list, oracleList) {
  const avgAsked = list.reduce((a, b) => a + b.askedCount, 0) / list.length;
  const feasibleCnt = list.filter((x) => x.endStatus === "feasible").length;
  const infeasibleCnt = list.filter((x) => x.endStatus === "infeasible").length;
  const unknownCnt = list.filter((x) => x.endStatus === "insufficient_data").length;
  const indepViolations = list.filter((x) => x.endStatus === "feasible" && x.indepValid === false).length;
  const losses = [];
  for (let i = 0; i < list.length; i++) {
    if (oracleList[i].scoreUnderTruth != null && list[i].scoreUnderTruth != null) {
      losses.push(Math.max(0, oracleList[i].scoreUnderTruth - list[i].scoreUnderTruth));
    }
  }
  const avgLoss = losses.length ? losses.reduce((a, b) => a + b, 0) / losses.length : 0;
  const times = list.map((x) => x.elapsedMs).sort((a, b) => a - b);
  return {
    samples: list.length,
    avgAsked: Number(avgAsked.toFixed(2)),
    feasibleCnt,
    infeasibleCnt,
    unknownCnt,
    indepViolations,
    avgUtilityLossVsOracle: Number(avgLoss.toFixed(4)),
    p50Ms: times[Math.floor(times.length * 0.5)],
    p95Ms: times[Math.floor(times.length * 0.95)]
  };
}

/* ---------------- 30 条人工标注中文语义提取评测（本地规则基线） ---------------- */
const NLP_30 = [
  { text: "我想拍江景，五点得回到集合点", exp: [{ field: "preferTag", value: "江景" }, { field: "returnByMin", value: 1020 }] },
  { text: "最好少走点，想喝咖啡", exp: [{ field: "lowWalking", value: true }, { field: "preferTag", value: "咖啡" }] },
  { text: "我四点要走，别安排爬山", exp: [{ field: "excludedTag", value: "爬山" }], expQ: 1 },
  { text: "大家总共30元，我想拍江景", exp: [{ field: "budgetTotalFen", value: 3000 }, { field: "preferTag", value: "江景" }] },
  { text: "我们仨加起来最多花九十块", exp: [{ field: "budgetTotalFen", value: 9000 }] },
  { text: "我16:00必须回到集合点", exp: [{ field: "returnByMin", value: 960 }] },
  { text: "我下午四点前一定要回到集合点", exp: [{ field: "returnByMin", value: 960 }] },
  { text: "我最迟得在下午四点一刻赶回集合的地方", exp: [{ field: "returnByMin", value: 975 }] },
  { text: "最好少走，但绝对不爬山", exp: [{ field: "lowWalking", value: true }, { field: "excludedTag", value: "爬山" }] },
  { text: "人均80元，想吃清远鸡", exp: [{ field: "budgetPerPersonFen", value: 8000 }, { field: "preferTag", value: "美食" }] },
  { text: "不要漂流，最好不逛街", exp: [{ field: "excludedTag", value: "漂流" }, { field: "softExcludedTag", value: "逛街" }] },
  { text: "尽量不爬山，想去逛公园", exp: [{ field: "softExcludedTag", value: "爬山" }, { field: "preferTag", value: "公园" }] },
  { text: "不去游泳，想泡温泉", exp: [{ field: "excludedTag", value: "游泳" }, { field: "preferTag", value: "温泉" }] },
  { text: "下午五点半前回集合点", exp: [{ field: "returnByMin", value: 1050 }] },
  { text: "17:30必须回到集合点", exp: [{ field: "returnByMin", value: 1050 }] },
  { text: "我下午4点半要走", exp: [], expQ: 1 },
  { text: "我16:00要走", exp: [], expQ: 1 },
  { text: "每人预算50元", exp: [{ field: "budgetPerPersonFen", value: 5000 }] },
  { text: "全组预算200元", exp: [{ field: "budgetTotalFen", value: 20000 }] },
  { text: "想看古迹人文，顺便拍照", exp: [{ field: "preferTag", value: "人文" }, { field: "preferTag", value: "摄影" }] },
  { text: "别去爬山，也别去漂流", exp: [{ field: "excludedTag", value: "爬山" }, { field: "excludedTag", value: "漂流" }] },
  { text: "我想去江边散步", exp: [{ field: "preferTag", value: "公园" }] },
  { text: "预算不超过100元", exp: [{ field: "budgetPerPersonFen", value: 10000 }] },
  { text: "一共花120元以内", exp: [{ field: "budgetTotalFen", value: 12000 }] }, // 预期暴露失败案例（“一共花”带“花”）
  { text: "最好不要游泳，想喝点咖啡", exp: [{ field: "softExcludedTag", value: "游泳" }, { field: "preferTag", value: "咖啡" }] }, // “最好不要”
  { text: "晚上六点前回", exp: [{ field: "returnByMin", value: 1080 }] },
  { text: "我想吃点好的", exp: [{ field: "preferTag", value: "美食" }] },
  { text: "尽量少走一点，去博物馆", exp: [{ field: "lowWalking", value: true }, { field: "preferTag", value: "人文" }] },
  { text: "我下午三点半得走", exp: [], expQ: 1 },
  { text: "没有特别要求，随便逛逛", exp: [] }
];

let tp = 0, fp = 0, fn = 0, hardMiss = 0, hardFalsePos = 0;
const nlpFailures = [];
for (const row of NLP_30) {
  const res = E.parseMemberUtterancesLocal([{ member: "A", text: row.text }], { timePeriod: "下午" });
  const gotKeys = new Set(res.facts.map((f) => `${f.field}:${f.value}`));
  const expKeys = new Set(row.exp.map((e) => `${e.field}:${e.value}`));
  for (const k of expKeys) {
    if (gotKeys.has(k)) tp++;
    else {
      fn++;
      if (k.startsWith("excludedTag:") || k.startsWith("returnByMin:") || k.startsWith("budget")) hardMiss++;
      nlpFailures.push({ text: row.text, type: "miss", expected: k });
    }
  }
  for (const k of gotKeys) {
    if (!expKeys.has(k)) {
      fp++;
      if (k.startsWith("excludedTag:") || k.startsWith("returnByMin:") || k.startsWith("budget")) hardFalsePos++;
      nlpFailures.push({ text: row.text, type: "extra", got: k });
    }
  }
}
const precision = tp + fp > 0 ? Number((tp / (tp + fp)).toFixed(4)) : 1;
const recall = tp + fn > 0 ? Number((tp / (tp + fn)).toFixed(4)) : 1;

const report = {
  generatedAt: new Date().toISOString(),
  environment: `Node ${process.version} on ${process.platform}`,
  threeWaySummary: {
    ask_all: stats(summary.ask_all, summary.ask_all),
    sequential_dynamic: stats(summary.sequential_dynamic, summary.ask_all),
    impact_ranked: stats(summary.impact_ranked, summary.ask_all)
  },
  nlp30LocalBaseline: {
    totalSentences: NLP_30.length,
    tp, fp, fn, precision, recall,
    hardConstraintMisses: hardMiss,
    hardConstraintFalsePositives: hardFalsePos,
    failures: nlpFailures
  },
  perCase: summary
};

fs.mkdirSync(path.resolve("local-deliverables/v3.0.1"), { recursive: true });
fs.writeFileSync(path.resolve("local-deliverables/v3.0.1/experiment-results.json"), JSON.stringify(report, null, 2), "utf8");

console.log("=== 三组多轮对照实验（20 组 2-4 人场景，独立校验器复核）===");
console.table(report.threeWaySummary);
console.log("=== 30 条中文语义提取评测（本地规则基线）===");
console.log({ tp, fp, fn, precision, recall, hardMiss, hardFalsePos, failureCount: nlpFailures.length });
