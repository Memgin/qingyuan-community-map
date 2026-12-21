/**
 * Lumina 同行 v3.0.1-rc2 真实 UI 控制器与算法 16 项专项回归测试
 * 覆盖：C01–C06（决策与多轮追问）、B01–B05（统一费用账本与预算守恒）、A01–A05（AI 生命周期与动态出发时间复用）
 * 直接加载真实 lumina-v3-engine.js 与 lumina-v3-ui.js（绝非仅测纯函数或伪造逻辑）。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { verifyRouteStandalone } from "./independent-verifier.mjs";

const ROOT = process.cwd();
const engineCode = fs.readFileSync(path.join(ROOT, "qymap-app/src/main/assets/lumina/lumina-v3-engine.js"), "utf8");
const uiCode = fs.readFileSync(path.join(ROOT, "qymap-app/src/main/assets/lumina/lumina-v3-ui.js"), "utf8");

function createControllerHarness({ authToken = "test-bearer-token-redacted", fetchImpl = null } = {}) {
  const storage = new Map();
  if (authToken) storage.set("qingyuan-auth-token", authToken);

  const elements = new Map();
  const makeEl = (id) => ({
    id: id || "",
    hidden: false,
    innerHTML: "",
    textContent: "",
    querySelector: () => null,
    querySelectorAll: () => [],
    getContext: () => ({
      scale() {}, fillRect() {}, beginPath() {}, arc() {}, fill() {},
      moveTo() {}, lineTo() {}, stroke() {}, save() {}, restore() {},
      setLineDash() {}, fillText() {}
    })
  });

  const document = {
    head: { appendChild() {} },
    body: { appendChild(el) { if (el.id) elements.set(el.id, el); } },
    createElement(tag) { return makeEl(tag); },
    getElementById(id) { return elements.get(id) || null; }
  };

  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    AbortController,
    Date,
    Math,
    JSON,
    Number,
    String,
    Array,
    Object,
    Boolean,
    Promise,
    Error,
    isFinite,
    isNaN,
    parseInt,
    parseFloat,
    document,
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k)
    },
    fetch: fetchImpl || (() => Promise.reject(new Error("fetch not mocked"))),
    toast: () => {}
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.window.location = { origin: "https://qymap.pages.dev", href: "https://qymap.pages.dev/__lumina__/index.html" };

  vm.createContext(sandbox);
  vm.runInContext(engineCode, sandbox, { filename: "lumina-v3-engine.js" });
  vm.runInContext(uiCode, sandbox, { filename: "lumina-v3-ui.js" });
  return {
    E: sandbox.window.LuminaV3Engine,
    UI: sandbox.window.LuminaV3UI,
    storage,
    setFetch: (fn) => { sandbox.fetch = fn; }
  };
}

function makeFixedSnapshot() {
  const spots = [
    { spotId: "meet_0", name: "集合点", lng: 113.056, lat: 23.6818, tags: [], minStayMin: 0, costFen: 0, walkIntensity: "low" },
    { spotId: "s_cafe", name: "江岸咖啡馆", lng: 113.063, lat: 23.689, tags: ["咖啡", "江景"], minStayMin: 45, costFen: 3500, walkIntensity: "low" },
    { spotId: "s_food", name: "老城美食街", lng: 113.052, lat: 23.694, tags: ["美食", "人文"], minStayMin: 40, costFen: 4000, walkIntensity: "low" },
    { spotId: "s_park", name: "北江江滨栈道", lng: 113.059, lat: 23.686, tags: ["江景", "公园", "摄影"], minStayMin: 45, costFen: 0, walkIntensity: "low" }
  ];
  const edges = {
    "meet_0->s_cafe": { minutes: 10 }, "s_cafe->meet_0": { minutes: 10 },
    "meet_0->s_food": { minutes: 10 }, "s_food->meet_0": { minutes: 10 },
    "meet_0->s_park": { minutes: 10 }, "s_park->meet_0": { minutes: 10 },
    "s_cafe->s_food": { minutes: 10 }, "s_food->s_cafe": { minutes: 10 },
    "s_cafe->s_park": { minutes: 10 }, "s_park->s_cafe": { minutes: 10 },
    "s_food->s_park": { minutes: 10 }, "s_park->s_food": { minutes: 10 }
  };
  const spotsById = Object.fromEntries(spots.map((s) => [s.spotId, s]));
  return { spots, spotsById, edges, meetingSpotId: "meet_0", usingSampleFallback: false };
}

const results = [];
async function runCase(id, name, fn) {
  const t0 = Date.now();
  try {
    const detail = await fn();
    results.push({ id, name, status: "PASS", ms: Date.now() - t0, detail: detail || "ok" });
    console.log(`[PASS] ${id} ${name}`);
  } catch (err) {
    results.push({ id, name, status: "FAIL", ms: Date.now() - t0, error: err && err.message ? err.message : String(err) });
    console.error(`[FAIL] ${id} ${name}: ${err && err.message ? err.message : err}`);
    throw err;
  }
}

// =========================================================================
// C01–C06：决策循环、延后问题、跳过、改答、撤销、关键缺失阻断
// =========================================================================

await runCase("C01", "第4个延后关键问题绝不被静默遗漏（前3题宽松、第4题1元预算）", () => {
  const { UI } = createControllerHarness();
  const st = UI.getState();
  st.open = true;
  st.startMin = 810; // 13:30
  st.customSnapshot = makeFixedSnapshot();
  // 去掉免费公园，让候选路线必然包含咖啡馆+美食街（最低 105元/团 或 225元/团）
  const snapPaid = makeFixedSnapshot();
  snapPaid.spots = snapPaid.spots.filter((s) => s.spotId !== "s_park");
  snapPaid.spotsById = Object.fromEntries(snapPaid.spots.map((s) => [s.spotId, s]));
  st.customSnapshot = snapPaid;

  st.facts = [];
  st.missing = [];
  st.questions = [
    { id: "q1", member: "A", prompt: "A 19:00", evidence: "19点", options: [{ label: "19:00离站", field: "departLastByMin", value: 1140 }, { label: "19:00返回", field: "returnByMin", value: 1140 }] },
    { id: "q2", member: "B", prompt: "B 19:30", evidence: "19:30", options: [{ label: "19:30离站", field: "departLastByMin", value: 1170 }, { label: "19:30返回", field: "returnByMin", value: 1170 }] },
    { id: "q3", member: "C", prompt: "C 20:00", evidence: "20点", options: [{ label: "20:00离站", field: "departLastByMin", value: 1200 }, { label: "20:00返回", field: "returnByMin", value: 1200 }] },
    { id: "q4", member: "B", prompt: "1元是人均还是全组", evidence: "1元", options: [{ label: "人均上限 ¥1", field: "budgetPerPersonFen", value: 100 }, { label: "全组总预算 ¥1", field: "budgetTotalFen", value: 100 }] }
  ];
  UI.runClarify();

  assert.notEqual(st.step, "result", "第4个关键预算问题存在时，绝不能直接进入 result 放行 225元路线");
  assert.notEqual(st.decision.status, "no_interruption_needed", "状态绝不能是 no_interruption_needed");
  assert.equal(st.finalRoute, null, "1元预算下不得放行任何超支路线");
  return { step: st.step, status: st.decision.status };
});

await runCase("C02", "跳过问题不等于取消硬限制：无跨情景共同路线时禁止放行正式行程", () => {
  const { UI } = createControllerHarness();
  const st = UI.getState();
  st.open = true;
  st.startMin = 840; // 14:00
  const snap = makeFixedSnapshot();
  snap.spots = snap.spots.filter((s) => s.spotId !== "s_park"); // 2站: 45+40+10+10+10+5=120m => return 16:00, departLast 15:45
  snap.edges["s_food->meet_0"] = { minutes: 20 }; // return 16:10
  snap.edges["s_cafe->meet_0"] = { minutes: 20 }; // return 16:10
  snap.spotsById = Object.fromEntries(snap.spots.map((s) => [s.spotId, s]));
  st.customSnapshot = snap;
  st.facts = [];
  st.missing = [];
  st.questions = [
    { id: "q_c", member: "C", prompt: "C 四点要走", evidence: "四点要走", options: [{ label: "16:00离站", field: "departLastByMin", value: 960 }, { label: "16:00返回", field: "returnByMin", value: 960 }] }
  ];
  UI.runClarify();
  assert.equal(st.decision.status, "needs_clarification");
  assert.equal(st.decision.commonBestRoute, null);

  UI.skipQuestion();
  assert.equal(st.step, "decide", "无共同路线时跳过不得放行到 result");
  assert.equal(st.finalRoute, null, "无共同路线时 finalRoute 必须为 null");
  return { step: st.step, label: st.selectedAnswer.label };
});

await runCase("C03", "多轮追问改答后全量重算，绝不丢失其他成员已确认硬限制", () => {
  const { UI } = createControllerHarness();
  const st = UI.getState();
  st.open = true;
  st.startMin = 825; // 13:45
  st.customSnapshot = makeFixedSnapshot();
  st.facts = [{ member: "A", field: "excludedTag", value: "美食", kind: "hard", evidence: "不吃美食街" }];
  st.missing = [];
  st.questions = [
    { id: "q_b", member: "B", prompt: "B 预算", evidence: "80元", options: [{ label: "人均 ¥80", field: "budgetPerPersonFen", value: 8000 }, { label: "全组 ¥80", field: "budgetTotalFen", value: 8000 }] },
    { id: "q_c", member: "C", prompt: "C 15:45", evidence: "15:45", options: [{ label: "15:45离站", field: "departLastByMin", value: 945 }, { label: "15:45返回", field: "returnByMin", value: 945 }] }
  ];
  UI.runClarify();
  assert.ok(st.decision.topQuestion, "应识别出关键追问");
  const firstQid = st.decision.topQuestion.id;
  UI.chooseOption(0);
  if (st.step === "decide" && st.decision.topQuestion) {
    UI.chooseOption(0);
  }
  assert.equal(st.step, "result");
  // 改答 q_b 为全组 80 元（105 元路线将不再可行）
  UI.changeAnswer("q_b", 1);
  assert.equal(st.finalCtx.groupBudgetTotalFen, 8000, "改答后团队总预算应生效");
  assert.ok(st.finalCtx.members.find((m) => m.id === "A").hardExcl.includes("美食"), "成员 A 的硬禁忌必须保留");
  assert.equal(st.finalRoute, null, "全组 80 元下 105 元路线必须被拦截");
  return { firstQid, groupBudgetTotalFen: st.finalCtx.groupBudgetTotalFen, blockedAfterChange: true };
});

await runCase("C04", "撤销操作完整恢复历史决策、已确认答案与费用状态", () => {
  const { UI } = createControllerHarness();
  const st = UI.getState();
  st.open = true;
  st.startMin = 810; // 13:30
  st.customSnapshot = makeFixedSnapshot();
  st.facts = [];
  st.questions = [];
  st.missing = [];
  UI.runClarify();
  assert.equal(st.step, "result");
  const initialRouteKey = st.finalRoute.routeKey;
  UI.toggleFirstStopDone();
  assert.ok(st.completedStops.length === 1);
  UI.undoLastStep();
  assert.equal(st.completedStops.length, 0, "撤销后已完成站必须恢复为空");
  assert.equal(st.spentTotalFen, 0, "撤销后已花费用必须恢复为 0");
  assert.equal(st.finalRoute.routeKey, initialRouteKey);
  return { restoredRoute: initialRouteKey };
});

await runCase("C05", "AI 返回关键 missing（请确认团队预算）时阻断放行，补充预算后正常求解", () => {
  const { UI } = createControllerHarness();
  const st = UI.getState();
  st.open = true;
  st.startMin = 810;
  st.customSnapshot = makeFixedSnapshot();
  st.facts = [];
  st.questions = [];
  st.missing = ["请确认团队预算"];
  st.dismissedMissing = [];

  UI.runClarify();
  assert.equal(st.decision.status, "needs_missing_info", "关键预算缺失必须阻断并进入 needs_missing_info");
  assert.equal(st.step, "decide", "不得进入 result");
  assert.equal(st.finalRoute, null, "不得推荐 225 元路线");

  // 补充团队总预算 110 元（仅能容纳 105 元的 咖啡馆+江滨栈道，拒绝 225 元）
  UI.supplementGroupBudgetYuan(110);
  assert.equal(st.step, "result");
  assert.ok(st.finalRoute, "补充预算后应生成合法路线");
  assert.ok(st.finalRoute.totalGroupCostFen <= 11000, "补充 110 元总预算后路线总费不得超 11000 分");
  return { blockedStatus: "needs_missing_info", postSupplementCostFen: st.finalRoute.totalGroupCostFen };
});

await runCase("C06", "普通兴趣偏好 missing 不阻断正式行程生成", () => {
  const { UI } = createControllerHarness();
  const st = UI.getState();
  st.open = true;
  st.startMin = 810;
  st.customSnapshot = makeFixedSnapshot();
  st.facts = [];
  st.questions = [];
  st.missing = ["可补充是否想看夜景"];
  st.dismissedMissing = [];

  UI.runClarify();
  assert.equal(st.decision.status, "ready", "非关键偏好缺失不应阻断 ready");
  assert.equal(st.step, "result");
  assert.ok(st.finalRoute);
  assert.equal(st.decision.optionalMissing.length, 1);
  return { status: st.decision.status };
});

// =========================================================================
// B01–B05：统一费用账本、重排守恒、未知费用、精确分摊、个人超支拦截
// =========================================================================

await runCase("B01", "标记咖啡馆已完成(105元)后提前30分重排取消美食街，已花105元绝不归零", () => {
  const { E, UI } = createControllerHarness();
  const st = UI.getState();
  st.open = true;
  st.startMin = 810; // 13:30
  st.customSnapshot = makeFixedSnapshot();
  // 成员 A 偏好公园（仅江滨栈道具备），使提前 30 分钟重排优先保留免费江滨栈道、取消美食街
  st.facts = [{ member: "A", field: "preferTag", value: "公园", kind: "soft", evidence: "公园" }];
  st.questions = [];
  st.missing = [];
  UI.runClarify();

  // 固定初始 3 站路线：[s_cafe(35*3=105), s_food(40*3=120), s_park(0)] = 225元
  const r3 = E.evaluateRoute(["s_cafe", "s_food", "s_park"], st.finalCtx);
  assert.equal(r3.status, "feasible");
  assert.equal(r3.totalGroupCostFen, 22500, "初始3站总计划费用应为 22500 分");
  st.finalRoute = r3;

  // 标记第 1 站咖啡馆已完成
  UI.toggleFirstStopDone();
  assert.equal(st.spentTotalFen, 10500, "标记咖啡馆完成后已花应为 10500 分");
  assert.equal(st.finalRoute.spentTotalFen, 10500);
  assert.equal(st.finalRoute.remainingGroupCostFen, 12000);
  assert.equal(st.finalRoute.totalGroupCostFen, 22500, "标记完成瞬间总费用应守恒为 22500 分");

  // 提前 30 分钟返程重排：应保留已完成咖啡馆，丢弃美食街，剩免费江滨栈道（或仅剩咖啡馆）
  UI.triggerEarlyReturn30();
  assert.equal(st.spentTotalFen, 10500, "重排后已花费用必须保持 10500 分，绝不能归零！");
  assert.equal(st.finalRoute.spentTotalFen, 10500);
  assert.equal(st.finalRoute.remainingGroupCostFen, 0, "剩余仅含免费站时剩余预计费用为 0");
  assert.equal(st.finalRoute.totalGroupCostFen, 10500, "累计总费用必须为 10500 分（105元）");
  const check = verifyRouteStandalone(st.finalRoute.seqIds, {
    ...st.finalCtx,
    returnByMin: r3.returnMin - 30
  });
  assert.equal(check.valid, true, "独立校验器复核失败: " + check.errors.join(";"));
  assert.equal(check.computed.totalGroupCost, 10500);
  return {
    seqIds: st.finalRoute.seqIds,
    spentTotalFen: st.finalRoute.spentTotalFen,
    remainingGroupCostFen: st.finalRoute.remainingGroupCostFen,
    totalGroupCostFen: st.finalRoute.totalGroupCostFen
  };
});

await runCase("B02", "取消完成、撤销与重启草稿恢复全程保持费用守恒", () => {
  const { E, UI } = createControllerHarness();
  const st = UI.getState();
  st.open = true;
  st.startMin = 810;
  st.customSnapshot = makeFixedSnapshot();
  st.facts = [];
  st.questions = [];
  st.missing = [];
  UI.runClarify();
  st.finalRoute = E.evaluateRoute(["s_cafe", "s_food", "s_park"], st.finalCtx);

  UI.toggleFirstStopDone();
  assert.equal(st.spentTotalFen, 10500);

  // 模拟进程重启：清空内存后从 localStorage 恢复草稿
  st.completedStops = [];
  st.spentTotalFen = 0;
  const loaded = UI.loadDraft();
  assert.equal(loaded, true);
  assert.equal(st.spentTotalFen, 10500, "重启恢复后已花 10500 分必须保留");
  assert.equal(st.completedStops.length, 1);

  // 取消已完成标记
  UI.toggleFirstStopDone();
  assert.equal(st.spentTotalFen, 0, "取消完成后已花归 0");
  assert.equal(st.finalRoute.totalGroupCostFen, 22500, "取消完成后总费用仍守恒为 22500 分");
  return { restoredSpentFen: 10500, uncheckedTotalFen: st.finalRoute.totalGroupCostFen };
});

await runCase("B03", "未知费用(null)在存在预算约束时绝不默认免费，必须判为 unknown_data", () => {
  const { E } = createControllerHarness();
  const snap = makeFixedSnapshot();
  snap.spotsById.s_cafe.costFen = null;
  const ctx = {
    spotsById: snap.spotsById,
    edges: snap.edges,
    meetingSpotId: "meet_0",
    startMin: 810,
    groupBudgetTotalFen: 9000,
    members: [{ id: "A", hardExcl: [], prefs: [] }, { id: "B", hardExcl: [], prefs: [] }, { id: "C", hardExcl: [], prefs: [] }]
  };
  const ev = E.evaluateRoute(["s_cafe", "s_park"], ctx);
  assert.equal(ev.status, "unknown_data", "未知费用在有预算约束时必须返回 unknown_data");
  return { status: ev.status, reason: ev.reason };
});

await runCase("B04", "整数分共享费用分摊严格守恒（100分/3人 = [34,33,33]，总和=100）", () => {
  const { E } = createControllerHarness();
  const shares = Array.from(E.splitSharedCostExact(100, 3));
  assert.deepEqual(shares, [34, 33, 33]);
  assert.equal(shares.reduce((a, b) => a + b, 0), 100);
  const shares0 = Array.from(E.splitSharedCostExact(0, 3));
  assert.deepEqual(shares0, [0, 0, 0]);
  return { shares };
});

await runCase("B05", "禁止用团队平均掩盖单个成员个人超支（A已花45元限额50元，新站10元/人必拒）", () => {
  const { E } = createControllerHarness();
  const snap = makeFixedSnapshot();
  snap.spotsById.s_cafe.costFen = 1000; // 10元/人
  const ctx = {
    spotsById: snap.spotsById,
    edges: snap.edges,
    meetingSpotId: "meet_0",
    startMin: 810,
    groupBudgetTotalFen: 30000, // 团队预算很宽松（300元）
    members: [
      { id: "A", name: "A", budgetFen: 5000, spentFen: 4500, hardExcl: [], prefs: [] },
      { id: "B", name: "B", budgetFen: 20000, spentFen: 0, hardExcl: [], prefs: [] },
      { id: "C", name: "C", budgetFen: 20000, spentFen: 0, hardExcl: [], prefs: [] }
    ]
  };
  const ev = E.evaluateRoute(["s_cafe", "s_park"], ctx);
  assert.equal(ev.status, "infeasible", "成员 A 累计 5500 > 5000，即使团队人均仅 2500 也必须判为不可行");
  assert.equal(ev.violationCode, "budget_exceeded");
  const v = verifyRouteStandalone(["s_cafe", "s_park"], ctx);
  assert.equal(v.valid, false, "独立校验器也必须拦截成员 A 个人超支");
  return { reason: ev.reason, standaloneErrors: v.errors };
});

// =========================================================================
// A01–A05：动态出发时间复用（零重复扣费）与 AI 请求生命周期严格保护
// =========================================================================

await runCase("A01", "冻结快照切换 13:30 / 13:45 / 14:00 复用同一次 AI 语义且 aiCallCount 恒为 1", async () => {
  const mockFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        requestId: body.requestId,
        mode: "cloud",
        model: "mock-deepseek-flash",
        providerResponseId: "mock_resp_a01",
        rejectedCount: 0,
        facts: [
          { member: "A", field: "returnByMin", value: 975, kind: "hard", evidence: "下午四点一刻" },
          { member: "B", field: "budgetTotalFen", value: 9000, kind: "hard", evidence: "最多花九十块" },
          { member: "C", field: "lowWalking", value: true, kind: "soft", evidence: "最好少走" },
          { member: "C", field: "excludedTag", value: "爬山", kind: "hard", evidence: "绝对不爬山" }
        ],
        questions: [
          {
            id: "q_c_time",
            member: "C",
            evidence: "四点要走",
            prompt: "成员 C 说「四点要走」，是指哪一种？",
            options: [
              { label: "16:00 离开最后一站", field: "departLastByMin", value: 960 },
              { label: "16:00 已回到集合点", field: "returnByMin", value: 960 }
            ]
          }
        ],
        missing: []
      })
    };
  };

  const { UI } = createControllerHarness({ fetchImpl: mockFetch });
  const st = UI.getState();
  st.open = true;
  st.cloudOptIn = true;
  // 冻结 2 站（咖啡馆 20元/人 + 江滨栈道 0元 = 全组60元 <= 90元），总停留 90m + 路程 30m + buffer 5m = 125m
  // 13:30(810) => departLast 15:20(920), return 15:35(935) <= 16:00 => 无需追问
  // 13:45(825) => departLast 15:35(935) <= 16:00, return 16:03(963) > 16:00（通过设置回程 23m）=> 必追问 C！
  // 14:00(840) => departLast 15:50(950), return 16:18(978) > 16:15(975) => 无可行路线！
  const snap = {
    meetingSpotId: "meet_0",
    usingSampleFallback: false,
    spots: [
      { spotId: "meet_0", name: "集合点", lng: 113.056, lat: 23.6818, tags: [], minStayMin: 0, costFen: 0, walkIntensity: "low" },
      { spotId: "s_cafe", name: "江岸咖啡馆", lng: 113.063, lat: 23.689, tags: ["咖啡", "江景"], minStayMin: 45, costFen: 2000, walkIntensity: "low" },
      { spotId: "s_park", name: "北江江滨栈道", lng: 113.059, lat: 23.686, tags: ["江景", "公园"], minStayMin: 45, costFen: 0, walkIntensity: "low" }
    ],
    edges: {
      "meet_0->s_cafe": { minutes: 10 }, "s_cafe->meet_0": { minutes: 23 },
      "meet_0->s_park": { minutes: 10 }, "s_park->meet_0": { minutes: 23 },
      "s_cafe->s_park": { minutes: 10 }, "s_park->s_cafe": { minutes: 10 }
    }
  };
  snap.spotsById = Object.fromEntries(snap.spots.map((s) => [s.spotId, s]));
  st.customSnapshot = snap;

  await UI.runParse();
  assert.equal(st.parseSource, "cloud");
  assert.equal(st.aiCallCount, 1);

  // 13:30 -> 无需追问
  st.startMin = 810;
  UI.runClarify();
  assert.equal(st.decision.status, "no_interruption_needed", "13:30 应无需追问");
  assert.equal(st.aiCallCount, 1);

  // 13:45 -> 必须追问 C；选 A（16:00 离站）预计 16:03 返回，选 B（16:00 返回）无解
  UI.setStartMin(825);
  assert.equal(st.decision.status, "needs_clarification", "13:45 必须追问 C");
  assert.equal(st.decision.topQuestion.branchAPreview.returnMin, 963, "选 A 预计 16:03 (963) 返回");
  assert.equal(st.decision.topQuestion.branchBPreview, null, "选 B（16:00 返回）无可行路线");
  assert.equal(st.aiCallCount, 1);

  // 14:00 -> 违反 A 的 16:15 硬返程，无可行路线
  UI.setStartMin(840);
  assert.equal(st.decision.status, "infeasible", "14:00 应无可行路线");
  assert.equal(st.aiCallCount, 1, "切换三次出发时间绝不重复调用付费模型");

  return { aiCallCount: st.aiCallCount, t1330: "no_interruption_needed", t1345: "needs_clarification(16:03 vs infeasible)", t1400: "infeasible" };
});

await runCase("A02", "严格校验 requestId：拒绝 wrongid 与缺失 requestId，绝不用本地 ID 替换", async () => {
  const { UI, setFetch } = createControllerHarness();
  const st = UI.getState();
  st.open = true;
  st.cloudOptIn = true;

  // 1) wrongid
  setFetch(async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      requestId: "wrongid",
      mode: "cloud",
      facts: [{ member: "C", field: "excludedTag", value: "爬山", kind: "hard", evidence: "绝对不爬山" }],
      questions: [],
      missing: []
    })
  }));
  await UI.runParse();
  assert.notEqual(st.parseSource, "cloud", "收到 wrongid 时绝不允许标记为 cloud");
  assert.equal(st.lastTrace.code, "request_id_mismatch");

  // 2) missing requestId
  setFetch(async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      mode: "cloud",
      facts: [{ member: "C", field: "excludedTag", value: "爬山", kind: "hard", evidence: "绝对不爬山" }],
      questions: [],
      missing: []
    })
  }));
  await UI.runParse();
  assert.notEqual(st.parseSource, "cloud", "缺失 requestId 时绝不允许自动用本地 ID 替换");
  assert.equal(st.lastTrace.code, "request_id_mismatch");
  return { rejectedWrongId: true, rejectedMissingId: true };
});

await runCase("A03", "改稿/撤权/登出后废弃在途旧响应，绝不污染当前状态", async () => {
  let resolveFetch;
  const mockFetch = (url, init) => new Promise((resolve) => {
    const body = JSON.parse(init.body);
    resolveFetch = () => resolve({
      ok: true,
      status: 200,
      json: async () => ({
        requestId: body.requestId,
        mode: "cloud",
        facts: [{ member: "C", field: "excludedTag", value: "爬山", kind: "hard", evidence: "绝对不爬山" }],
        questions: [],
        missing: []
      })
    });
  });

  const { UI, storage } = createControllerHarness({ fetchImpl: mockFetch });
  const st = UI.getState();
  st.open = true;
  st.cloudOptIn = true;
  st.parseSource = "local";

  const p = UI.runParse();
  assert.equal(st.inFlight, true);
  // 用户中途修改原话并退出登录
  UI.markInputDirty("text_edited");
  storage.delete("qingyuan-auth-token");
  resolveFetch();
  const res = await p;
  assert.equal(res.discarded, true, "旧响应必须被废弃");
  assert.notEqual(st.parseSource, "cloud", "废弃的旧响应不得将状态改为 cloud");
  return { discarded: true };
});

await runCase("A04", "防重入锁：在途请求未完成时重复点击不会发起第二次请求", async () => {
  let fetchCalls = 0;
  let resolveFetch;
  const mockFetch = (url, init) => {
    fetchCalls += 1;
    const body = JSON.parse(init.body);
    return new Promise((resolve) => {
      resolveFetch = () => resolve({
        ok: true,
        status: 200,
        json: async () => ({
          requestId: body.requestId,
          mode: "cloud",
          facts: [{ member: "C", field: "excludedTag", value: "爬山", kind: "hard", evidence: "绝对不爬山" }],
          questions: [],
          missing: []
        })
      });
    });
  };
  const { UI } = createControllerHarness({ fetchImpl: mockFetch });
  const st = UI.getState();
  st.open = true;
  st.cloudOptIn = true;

  const p1 = UI.runParse();
  const p2 = await UI.runParse();
  assert.equal(p2.skipped, true);
  assert.equal(p2.reason, "in_flight");
  assert.equal(fetchCalls, 1, "并发点击只能发出 1 次真实网络请求");
  resolveFetch();
  await p1;
  assert.equal(st.inFlight, false);
  return { fetchCalls };
});

await runCase("A05", "完整处理 401 / 403 / 404 / 429 与 AbortError 超时并安全降级本地规则", async () => {
  const codes = [401, 403, 404, 429];
  const { UI, setFetch } = createControllerHarness();
  const st = UI.getState();
  st.open = true;
  st.cloudOptIn = true;

  for (const code of codes) {
    setFetch(async () => ({
      ok: false,
      status: code,
      json: async () => ({ error: `HTTP ${code}` })
    }));
    await UI.runParse();
    assert.equal(st.parseSource, "local");
    assert.equal(st.lastTrace.httpStatus, code);
    assert.ok(st.cloudNotice.includes(String(code)), `提示文案应包含状态码 ${code}`);
  }

  // AbortError 超时
  setFetch(async () => {
    const e = new Error("aborted");
    e.name = "AbortError";
    throw e;
  });
  await UI.runParse();
  assert.equal(st.parseSource, "local");
  assert.equal(st.lastTrace.code, "timeout");
  return { handledCodes: [...codes, "AbortError"] };
});

// 保存脱敏 Mock 测试证据至 AI-Evidence/mock/（严禁混入 real/）
const outDir = path.join(ROOT, "local-deliverables/v3.0.1-rc2/AI-Evidence/mock");
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(
  path.join(outDir, "rc2-controller-mock-evidence.json"),
  JSON.stringify({
    kind: "mock_controller_regression",
    generatedAt: new Date().toISOString(),
    total: results.length,
    passed: results.filter((r) => r.status === "PASS").length,
    failed: results.filter((r) => r.status === "FAIL").length,
    cases: results
  }, null, 2),
  "utf8"
);

console.log(`\n=== Lumina v3.0.1-rc2 控制器 16 项专项回归完成: ${results.length}/${results.length} 全部通过 ===`);
