#!/usr/bin/env node
/**
 * Lumina v3.0.1 整改专项回归测试（覆盖 A01-A05 后端契约 + D01-D12 算法与反例 + 独立校验器负例）
 * 运行：node scripts/test-lumina-v301-regression.mjs
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { verifyRouteStandalone } from "./independent-verifier.mjs";
import { handleRequest } from "../../functions/_lib/api.js";

const require = createRequire(import.meta.url);
const E = require("../qymap-app/src/main/assets/lumina/lumina-v3-engine.js");

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    console.log(`[PASS] ${name}`);
    passed++;
  } catch (err) {
    console.error(`[FAIL] ${name}\n  `, err.message || err);
    process.exitCode = 1;
  }
}

/* ---------------- Mock D1 for A01-A05 Backend Contract Tests ---------------- */
function makeMockEnv({ authed = true, hasAiKey = true, rateExceeded = false } = {}) {
  return {
    AI_API_URL: hasAiKey ? "https://mock-llm.local/v1/chat/completions" : "",
    AI_API_KEY: hasAiKey ? "mock-key-not-real" : "",
    AI_MODEL: "deepseek-chat",
    DB: {
      prepare(sql) {
        return {
          bind(...args) {
            return {
              async first() {
                if (sql.includes("FROM sessions JOIN users")) {
                  return authed ? { id: 1, username: "test11", nickname: "测试用户", must_change_password: 0 } : null;
                }
                if (sql.includes("rate_limits")) {
                  return { count: rateExceeded ? 99 : 0 };
                }
                return null;
              },
              async run() { return { success: true }; },
              async all() { return { results: [] }; }
            };
          }
        };
      }
    }
  };
}

/* =========================================================================
 * A01-A05：AI 鉴权、限流、契约与降级测试（真实调用 functions/_lib/api.js）
 * ========================================================================= */
await test("A01-1：未携带 Bearer Token 请求 /api/lumina/interpret 返回 401", async () => {
  const req = new Request("https://qymap.pages.dev/api/lumina/interpret", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ requestId: "req_a01_unauth", members: [{ member: "A", text: "想拍江景" }] })
  });
  const res = await handleRequest(req, makeMockEnv({ authed: true }));
  assert.equal(res.status, 401);
});

await test("A01-2：携带无效/过期 Bearer Token 返回 401", async () => {
  const req = new Request("https://qymap.pages.dev/api/lumina/interpret", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer expired-token" },
    body: JSON.stringify({ requestId: "req_a01_exp", members: [{ member: "A", text: "想拍江景" }] })
  });
  const res = await handleRequest(req, makeMockEnv({ authed: false }));
  assert.equal(res.status, 401);
});

await test("A04-1：缺少 AI_API_URL / AI_API_KEY 配置时返回 503", async () => {
  const req = new Request("https://qymap.pages.dev/api/lumina/interpret", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer valid-token" },
    body: JSON.stringify({ requestId: "req_a04_nokey", members: [{ member: "A", text: "想拍江景" }] })
  });
  const res = await handleRequest(req, makeMockEnv({ authed: true, hasAiKey: false }));
  assert.equal(res.status, 503);
});

await test("A02+A04-2：模拟供应商返回混合合法/非法项（-1/9999/串位/注入），服务端精确过滤并透传 requestId", async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    id: "chatcmpl-mock-001",
    choices: [{
      finish_reason: "stop",
      message: {
        content: JSON.stringify({
          facts: [
            { member: "C", field: "excludedTag", value: "爬山", kind: "hard", evidence: "别安排爬山" },
            { member: "C", field: "excludedTag", value: "爬山", kind: "soft", evidence: "别安排爬山" }, // 禁止降级为 soft
            { member: "A", field: "preferTag", value: "爬山", kind: "soft", evidence: "别安排爬山" } // 跨成员串位
          ],
          questions: [
            { id: "q_bad", member: "C", evidence: "四点要走", options: [{ field: "returnByMin", value: -1 }, { field: "returnByMin", value: 9999 }] },
            { id: "q_ok", member: "C", evidence: "四点要走", prompt: "16:00 含义", options: [{ field: "departLastByMin", value: 960 }, { field: "returnByMin", value: 960 }] }
          ],
          missing: []
        })
      }
    }]
  }), { status: 200, headers: { "Content-Type": "application/json" } });

  try {
    const req = new Request("https://qymap.pages.dev/api/lumina/interpret", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer valid-token" },
      body: JSON.stringify({
        requestId: "req_a02_trace",
        timePeriod: "下午",
        members: [
          { member: "A", text: "我想拍江景" },
          { member: "C", text: "我四点要走，别安排爬山" }
        ]
      })
    });
    const res = await handleRequest(req, makeMockEnv({ authed: true, hasAiKey: true }));
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.requestId, "req_a02_trace");
    assert.equal(body.mode, "cloud");
    assert.equal(body.providerResponseId, "chatcmpl-mock-001");
    assert.equal(body.facts.length, 1);
    assert.equal(body.questions.length, 1);
    assert.equal(body.questions[0].id, "q_ok");
    assert.equal(body.rejectedCount, 3);
  } finally {
    globalThis.fetch = origFetch;
  }
});

/* =========================================================================
 * D01-D12：核心算法反例与边界回归
 * ========================================================================= */
await test("D01：团队总预算 30 元（3人）严格拒绝人均 35 元（总计 105 元）的路线", () => {
  const parsed = E.parseMemberUtterancesLocal([
    { member: "A", text: "大家总共30元，我想拍江景" },
    { member: "B", text: "最好少走点，想喝咖啡" },
    { member: "C", text: "我四点要走，别安排爬山" }
  ], { timePeriod: "下午" });
  const totalFact = parsed.facts.find((f) => f.field === "budgetTotalFen");
  assert.ok(totalFact && totalFact.value === 3000, "应识别 budgetTotalFen=3000");

  const spotsById = {
    meet: { spotId: "meet", name: "集合点", tags: [], minStayMin: 0, costFen: 0 },
    park: { spotId: "park", name: "免费江滨公园", tags: ["江景"], minStayMin: 35, costFen: 0 },
    cafe: { spotId: "cafe", name: "35元咖啡馆", tags: ["咖啡"], minStayMin: 35, costFen: 3500 }
  };
  const edges = {
    "meet->park": { minutes: 10 }, "park->meet": { minutes: 10 },
    "meet->cafe": { minutes: 10 }, "cafe->meet": { minutes: 10 },
    "park->cafe": { minutes: 10 }, "cafe->park": { minutes: 10 }
  };
  const ctx = {
    spotsById, edges, meetingSpotId: "meet", startMin: 840, returnByMin: 1020,
    groupBudgetTotalFen: 3000,
    members: [
      { id: "A", hardExcl: [], prefs: ["江景"] },
      { id: "B", hardExcl: [], prefs: ["咖啡"] },
      { id: "C", hardExcl: ["爬山"], prefs: [] }
    ]
  };
  const ev = E.evaluateRoute(["park", "cafe"], ctx);
  assert.equal(ev.status, "infeasible");
  assert.equal(ev.violationCode, "group_budget_exceeded");
  assert.equal(ev.totalGroupCostFen, 10500);
  // 独立校验器同样报错
  const indep = verifyRouteStandalone(["park", "cafe"], ctx);
  assert.equal(indep.valid, false);
});

await test("D02：两人同时歧义（A 与 C 均说下午四点要走），回答 A 后仍保留并追问 C", () => {
  const parsed = E.parseMemberUtterancesLocal([
    { member: "A", text: "我下午四点要走，想拍江景" },
    { member: "B", text: "最好少走点，想喝咖啡" },
    { member: "C", text: "我下午四点要走，别安排爬山" }
  ], { timePeriod: "下午" });
  assert.equal(parsed.questions.length, 2);

  const spotsById = {
    meet: { spotId: "meet", name: "集合点", tags: [], minStayMin: 0, costFen: 0 },
    s1: { spotId: "s1", name: "江景摄影台", tags: ["江景", "摄影"], minStayMin: 45, costFen: 0 },
    s2: { spotId: "s2", name: "咖啡乙", tags: ["咖啡"], minStayMin: 40, costFen: 2000 },
    s3: { spotId: "s3", name: "速览丙", tags: ["江景"], minStayMin: 20, costFen: 0 }
  };
  const edges = {
    "meet->s1": { minutes: 15 }, "s1->s2": { minutes: 15 }, "s2->meet": { minutes: 20 },
    "meet->s3": { minutes: 10 }, "s3->s2": { minutes: 10 }, "s1->meet": { minutes: 15 },
    "s2->s1": { minutes: 15 }, "s2->s3": { minutes: 10 }, "s3->s1": { minutes: 10 }, "meet->s2": { minutes: 15 }, "s3->meet": { minutes: 10 }, "s1->s3": { minutes: 10 }
  };
  let ctx = {
    spotsById, edges, meetingSpotId: "meet", candidateSpotIds: ["s1", "s2", "s3"],
    startMin: 845, returnBufferMin: 5, // 14:05 出发
    members: [
      { id: "A", hardExcl: [], prefs: ["江景", "摄影"] },
      { id: "B", hardExcl: [], prefs: ["咖啡"] },
      { id: "C", hardExcl: ["爬山"], prefs: [] }
    ]
  };
  // 第 1 轮：问第一个人（假设选 departLastByMin=960）
  const r1 = E.rankClarificationQuestions(ctx, parsed.questions, { minStops: 2, maxStops: 2 });
  assert.equal(r1.shouldAsk, true);
  const q1 = r1.topQuestion;
  ctx = E.applyOptionToCtx(ctx, q1.member, q1.options[0]); // 选 16:00 离开末站
  const rem = parsed.questions.filter((q) => q.id !== q1.id);
  assert.equal(rem.length, 1);

  // 第 2 轮：对剩余的第二个人继续评估，仍应要求追问（因为 C 若选 16:00 回集合点会改变路线）
  const r2 = E.rankClarificationQuestions(ctx, rem, { minStops: 2, maxStops: 2 });
  assert.equal(r2.shouldAsk, true);
  const q2 = r2.topQuestion;
  assert.notEqual(q2.member, q1.member);
  ctx = E.applyOptionToCtx(ctx, q2.member, q2.options[1]); // C 选 16:00 回集合点
  const finalSol = E.enumerateRoutes(ctx, { minStops: 2, maxStops: 2 });
  assert.ok(finalSol.feasible.length > 0);
  // 最终方案必须满足 C 的 16:00 返回限制（<= 960），绝不能出现 16:05 返回
  assert.ok(finalSol.feasible[0].returnMin <= 960, `实际返程 ${finalSol.feasible[0].returnMin}`);
  assert.equal(verifyRouteStandalone(finalSol.feasible[0].seqIds, ctx).valid, true);
});

await test("D03：已有 15:00 硬返回限制，后续 16:00 回答不得覆盖放宽", () => {
  const c0 = { members: [{ id: "A", returnByMin: 900 }] };
  const c1 = E.applyOptionToCtx(c0, "A", { field: "returnByMin", value: 960 });
  assert.equal(c1.members[0].returnByMin, 900);
});

await test("D04：客户端 validateInterpretPayload 拒绝 -1 / 9999 / 浮点 / 同义重复选项", () => {
  const v = E.validateInterpretPayload({
    mode: "cloud",
    facts: [
      { member: "A", field: "returnByMin", value: 960.5, kind: "hard", evidence: "四点" },
      { member: "A", field: "returnByMin", value: "960", kind: "hard", evidence: "四点" }
    ],
    questions: [
      { id: "q1", member: "A", evidence: "四点", options: [{ field: "returnByMin", value: -1 }, { field: "returnByMin", value: 9999 }] },
      { id: "q2", member: "A", evidence: "四点", options: [{ field: "preferTag", value: "江景" }, { field: "preferTag", value: "江景" }] }
    ]
  }, [{ member: "A", text: "我四点要走" }]);
  assert.equal(v.data.facts.length, 0);
  assert.equal(v.data.questions.length, 0);
  assert.equal(v.rejectedCount, 4);
});

await test("D05：本地规则正确解析 16:00 / 下午四点前一定要回到集合点 / 九十块 / 绝对不爬山", () => {
  const p = E.parseMemberUtterancesLocal([
    { member: "A", text: "我16:00必须回到集合点" },
    { member: "B", text: "我下午四点前一定要回到集合点，我们仨加起来最多花九十块" },
    { member: "C", text: "我最迟得在下午四点一刻赶回集合的地方，绝对不爬山" }
  ], { timePeriod: "下午" });
  assert.ok(p.facts.some((f) => f.member === "A" && f.field === "returnByMin" && f.value === 960));
  assert.ok(p.facts.some((f) => f.member === "B" && f.field === "returnByMin" && f.value === 960));
  assert.ok(p.facts.some((f) => f.member === "B" && f.field === "budgetTotalFen" && f.value === 9000));
  assert.ok(p.facts.some((f) => f.member === "C" && f.field === "returnByMin" && f.value === 975));
  assert.ok(p.facts.some((f) => f.member === "C" && f.field === "excludedTag" && f.value === "爬山" && f.kind === "hard"));
});

await test("D09：已花 20 元 + 剩余共享 15 元 + 3 人各 10 元 = 65 元 > 团队总额 60 元，超支 5 元且不重复计费", () => {
  const spotsById = {
    meet: { spotId: "meet", name: "集合点", tags: [], minStayMin: 0, costFen: 0 },
    done1: { spotId: "done1", name: "已完成站", tags: [], minStayMin: 30, costFen: 2000 },
    next1: { spotId: "next1", name: "下一站", tags: ["江景"], minStayMin: 30, costFen: 1000, sharedCostFen: 1500 }
  };
  const edges = { "meet->done1": { minutes: 10 }, "done1->next1": { minutes: 10 }, "next1->meet": { minutes: 10 } };
  const ctx = {
    spotsById, edges, meetingSpotId: "meet", startMin: 840, returnByMin: 1020,
    spentTotalFen: 2000,
    groupBudgetTotalFen: 6000,
    completedStops: [{ spotId: "done1", arriveMin: 850, departMin: 880 }],
    members: [{ id: "A" }, { id: "B" }, { id: "C" }]
  };
  const ev = E.evaluateRoute(["done1", "next1"], ctx);
  assert.equal(ev.status, "infeasible");
  assert.equal(ev.violationCode, "group_budget_exceeded");
  assert.equal(ev.totalGroupCostFen, 6500);
  assert.equal(ev.overBudgetFen, 500);
  // 独立校验器同样算出 6500 > 6000
  const indep = verifyRouteStandalone(["done1", "next1"], ctx);
  assert.equal(indep.valid, false);
  assert.equal(indep.computed.totalGroupCost, 6500);
});

await test("D11：同一地点集合不同顺序，仅一种顺序赶得上预约，不得按集合提前去重", () => {
  const spotsById = {
    meet: { spotId: "meet", name: "集合点", tags: [], minStayMin: 0, costFen: 0 },
    appt: { spotId: "appt", name: "预约馆", tags: ["人文"], minStayMin: 30, appointmentMin: 860, costFen: 0 },
    park: { spotId: "park", name: "普通公园", tags: ["江景"], minStayMin: 40, costFen: 0 }
  };
  const edges = {
    "meet->appt": { minutes: 15 }, "appt->park": { minutes: 10 }, "park->meet": { minutes: 10 },
    "meet->park": { minutes: 15 }, "park->appt": { minutes: 10 }, "appt->meet": { minutes: 10 }
  };
  const ctx = {
    spotsById, edges, meetingSpotId: "meet", candidateSpotIds: ["park", "appt"],
    startMin: 840, returnByMin: 1020, members: [{ id: "A", prefs: ["江景", "人文"] }]
  };
  const sol = E.enumerateRoutes(ctx, { minStops: 2, maxStops: 2 });
  assert.equal(sol.feasible.length, 1);
  assert.deepEqual(sol.feasible[0].seqIds, ["appt", "park"]);
  assert.equal(verifyRouteStandalone(sol.feasible[0].seqIds, ctx).valid, true);
});

await test("D12：第 4 个歧义含硬限制时保留在 deferredQuestions，绝不静默丢弃", () => {
  const qs = [
    { id: "q1", member: "A", options: [{ field: "departLastByMin", value: 960 }, { field: "returnByMin", value: 960 }] },
    { id: "q2", member: "B", options: [{ field: "departLastByMin", value: 990 }, { field: "returnByMin", value: 990 }] },
    { id: "q3", member: "C", options: [{ field: "budgetPerPersonFen", value: 5000 }, { field: "budgetTotalFen", value: 5000 }] },
    { id: "q4", member: "C", options: [{ field: "excludedTag", value: "爬山" }, { field: "softExcludedTag", value: "爬山" }] }
  ];
  const spotsById = {
    meet: { spotId: "meet", name: "集合点", tags: [], minStayMin: 0, costFen: 0 },
    s1: { spotId: "s1", name: "点1", tags: ["江景"], minStayMin: 30, costFen: 1000 },
    s2: { spotId: "s2", name: "点2", tags: ["咖啡"], minStayMin: 30, costFen: 1000 }
  };
  const edges = { "meet->s1": { minutes: 10 }, "s1->s2": { minutes: 10 }, "s2->meet": { minutes: 10 }, "meet->s2": { minutes: 10 }, "s2->s1": { minutes: 10 }, "s1->meet": { minutes: 10 } };
  const ctx = { spotsById, edges, meetingSpotId: "meet", candidateSpotIds: ["s1", "s2"], startMin: 840, members: [{ id: "A" }, { id: "B" }, { id: "C" }] };
  const res = E.rankClarificationQuestions(ctx, qs, { minStops: 2, maxStops: 2 });
  assert.equal(res.deferredQuestions.length, 1);
  assert.equal(res.deferredQuestions[0].id, "q4");
});

await test("独立校验器负例自检：人为破坏返程时间、预算与硬禁忌时必须报错", () => {
  const base = {
    spotsById: {
      meet: { spotId: "meet", name: "集合点", tags: [], minStayMin: 0, costFen: 0 },
      hill: { spotId: "hill", name: "高山", tags: ["爬山"], minStayMin: 60, costFen: 5000 }
    },
    edges: { "meet->hill": { minutes: 20 }, "hill->meet": { minutes: 20 } },
    meetingSpotId: "meet", startMin: 840,
    members: [{ id: "C", hardExcl: ["爬山"], budgetFen: 1000, returnByMin: 900 }]
  };
  const res = verifyRouteStandalone(["hill"], base);
  assert.equal(res.valid, false);
  assert.ok(res.errors.length >= 3, `应捕获禁忌/预算/超时 3 类违规，实际：${res.errors.join("; ")}`);
});

console.log(`\n=== Lumina v3.0.1 专项回归完成: ${passed} 项通过 ===`);
