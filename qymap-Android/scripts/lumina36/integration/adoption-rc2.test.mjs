/**
 * Lumina 同行 v3.6.1-rc2 守护建议采纳、停留时间闭环与 6 维版本控制专项测试（A01–A03）
 * 直接加载真实 lumina-v3-engine.js、lumina-v3-ui.js、extensions/v34/proposal.js 与 timeline.js。
 * 运行：node scripts/lumina36/integration/adoption-rc2.test.mjs（已接入 run-all.mjs）
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ANDROID_ROOT = path.resolve(HERE, "../../..");
const LUMINA_DIR = path.join(ANDROID_ROOT, "qymap-app/src/main/assets/lumina");
const engineCode = fs.readFileSync(path.join(LUMINA_DIR, "lumina-v3-engine.js"), "utf8");
const uiCode = fs.readFileSync(path.join(LUMINA_DIR, "lumina-v3-ui.js"), "utf8");
const Proposal = require(path.join(LUMINA_DIR, "extensions/v34/proposal.js"));

function createHarness({ failStorage = false } = {}) {
  const storage = new Map();
  let shouldFailWrite = failStorage;
  const elements = new Map();
  const makeEl = (id) => ({
    id: id || "", hidden: false, innerHTML: "", textContent: "",
    querySelector: () => null, querySelectorAll: () => [],
    getContext: () => ({ scale() {}, fillRect() {}, beginPath() {}, arc() {}, fill() {}, moveTo() {}, lineTo() {}, stroke() {}, save() {}, restore() {}, setLineDash() {}, fillText() {} })
  });
  const document = {
    head: { appendChild() {} },
    body: { appendChild(el) { if (el.id) elements.set(el.id, el); } },
    createElement(tag) { return makeEl(tag); },
    getElementById(id) { return elements.get(id) || null; }
  };
  const sandbox = {
    console, setTimeout, clearTimeout, AbortController, Date, Math, JSON,
    Number, String, Array, Object, Boolean, Promise, Error, isFinite, isNaN, parseInt, parseFloat,
    document,
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => {
        if (shouldFailWrite) throw new Error("QuotaExceededError");
        storage.set(k, String(v));
      },
      removeItem: (k) => storage.delete(k)
    },
    fetch: () => Promise.reject(new Error("offline")),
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
    setFailStorage: (v) => { shouldFailWrite = v; }
  };
}

/**
 * 基准算例 A02：
 * 出发 14:00 (840)；3 条有向边各 10 分钟（M->S1, S1->S2, S2->M）；
 * S1 最短停留 25 / 计划停留 45；S2 最短停留 15 / 计划停留 30；
 * 集合点返程缓冲 5 分钟（只计一次），成员硬返回上限 16:00 (960)。
 * 手算基准：
 *   初始：840 + 10 + 45 + 10 + 30 + 10 + 5 = 950 (15:50)
 *   末段延误 +23 分钟（S2->M）：950 + 23 = 973 (16:13) > 960 (超时 13 分钟)
 *   缩短停留至 S1=30、S2=20：840 + 10 + 30 + 10 + 20 + (10+23) + 5 = 948 (15:48) <= 960（可行！）
 */
function makeBenchmarkA02Snap() {
  const spots = [
    { spotId: "M", name: "清远集合点", lng: 113.056, lat: 23.6818, tags: [], minStayMin: 0, plannedStayMin: 0, costFen: 0, walkIntensity: "low" },
    { spotId: "S1", name: "北江江滨公园", lng: 113.060, lat: 23.686, tags: ["江景", "公园"], minStayMin: 25, plannedStayMin: 45, costFen: 0, walkIntensity: "low" },
    { spotId: "S2", name: "江岸手作咖啡", lng: 113.065, lat: 23.690, tags: ["咖啡", "江景"], minStayMin: 15, plannedStayMin: 30, costFen: 2000, walkIntensity: "low" }
  ];
  const edges = {
    "M->S1": { minutes: 10, source: "fixture" },
    "S1->M": { minutes: 10, source: "fixture" },
    "S1->S2": { minutes: 10, source: "fixture" },
    "S2->S1": { minutes: 10, source: "fixture" },
    "S2->M": { minutes: 10, source: "fixture" },
    "M->S2": { minutes: 10, source: "fixture" }
  };
  const spotsById = Object.fromEntries(spots.map((s) => [s.spotId, s]));
  return { spots, spotsById, edges, meetingSpotId: "M", usingSampleFallback: false };
}

let failed = 0;
function runTest(id, name, fn) {
  try {
    fn();
    console.log(`[PASS] ${id} ${name}`);
  } catch (err) {
    failed++;
    console.error(`[FAIL] ${id} ${name}\n  -> ${err.message}`);
  }
}

/* A01：本地存储失败时，采纳建议必须返回 storage_failed，全部内存状态/版本号/历史/已采纳ID 完整回滚，恢复后同 ID 重试成功 */
runTest("A01", "存储失败时采纳建议完整回滚（版本号、路线、历史、通知均不污染），恢复存储后重试成功", () => {
  const { UI, setFailStorage } = createHarness();
  const st = UI.getState();
  st.open = true;
  st.startMin = 840;
  st.customSnapshot = makeBenchmarkA02Snap();
  st.facts = [{ member: "A", field: "returnByMin", value: 960, kind: "hard", evidence: "16:00前返回" }];
  st.questions = [];
  st.missing = [];
  UI.runClarify();

  const beforeSnap = UI.getFinalRouteSnapshot();
  assert.ok(beforeSnap && beforeSnap.route, "应已生成初始正式路线");
  const prevRev = beforeSnap.routeRevision;
  const prevSeq = beforeSnap.route.seqIds.slice();
  const prevHistoryLen = st.history.length;

  let notifyCount = 0;
  if (typeof UI.setTripAdoptedListener === "function") {
    UI.setTripAdoptedListener(() => { notifyCount++; });
  }

  const prop = {
    proposalId: "prop_storage_fail_1",
    tripId: beforeSnap.tripId,
    baseRevision: beforeSnap.routeRevision,
    inputRevision: beforeSnap.inputRevision,
    matrixVersion: beforeSnap.matrixVersion,
    ledgerRevision: beforeSnap.ledgerRevision || 0,
    progressRevision: beforeSnap.progressRevision || 0,
    routeSeq: ["S1"],
    plannedStays: { S1: 45 },
    appliedDelays: []
  };

  setFailStorage(true);
  const resFail = UI.adoptGuardianProposal(prop);
  assert.equal(resFail.ok, false, "存储失败时 adoptGuardianProposal 必须返回 ok=false");
  assert.equal(resFail.error && resFail.error.code, "storage_failed", "错误码必须为 storage_failed");

  const afterFail = UI.getFinalRouteSnapshot();
  assert.equal(afterFail.routeRevision, prevRev, "存储失败后 routeRevision 绝不得递增");
  assert.deepEqual(afterFail.route.seqIds, prevSeq, "存储失败后正式路线必须回滚");
  assert.equal(st.history.length, prevHistoryLen, "存储失败后撤销历史必须回滚");
  assert.equal(notifyCount, 0, "存储失败后绝不得触发成功通知");

  // 恢复存储后用同一个 proposalId 重试：必须成功（证明 adoptedProposalIds 也被正确回滚）
  setFailStorage(false);
  const resRetry = UI.adoptGuardianProposal(prop);
  assert.equal(resRetry.ok, true, "存储恢复后同一 proposalId 重试必须成功");
  assert.equal(resRetry.routeRevision, prevRev + 1);
  assert.deepEqual(UI.getFinalRouteSnapshot().route.seqIds, ["S1"]);
});

/* A02：基准算例（14:00 -> 15:50 -> 末段延误+23m=16:13 -> 缩短停留至30m/20m=15:48<=16:00），预览=正式=重启，不修改minStayMin；单向边12->29净增17m */
runTest("A02", "停留时间与延误闭环：预览与正式路线严格一致（15:50→16:13→15:48），重启后一致且不改minStayMin", () => {
  const { E, UI, storage } = createHarness();
  const st = UI.getState();
  st.open = true;
  st.startMin = 840; // 14:00
  st.customSnapshot = makeBenchmarkA02Snap();
  st.facts = [{ member: "A", field: "returnByMin", value: 960, kind: "hard", evidence: "16:00前返回" }];
  st.questions = [];
  st.missing = [];
  UI.runClarify();

  // 确认初始路线按计划停留（45+30）+ 3*10 交通 + 5 缓冲 = 950 (15:50)
  const snap0 = UI.getFinalRouteSnapshot();
  assert.ok(snap0 && snap0.route, "应生成初始路线");
  assert.deepEqual(snap0.route.seqIds, ["S1", "S2"]);
  assert.equal(snap0.route.returnMin, 950, "初始预计返回必须为 15:50 (950分)");

  // 末段 S2->M 延误 +23 分钟后，原停留方案预计 973 (16:13) > 960（超时13分钟）
  const extraDelays = [{ eventId: "ev_delay_23", edgeKey: "S2->M", delayMin: 23 }];
  const propsRes = Proposal.generateProposals({
    tripId: snap0.tripId,
    baseRevision: snap0.routeRevision,
    inputRevision: snap0.inputRevision,
    matrixVersion: snap0.matrixVersion,
    ledgerRevision: snap0.ledgerRevision || 0,
    progressRevision: snap0.progressRevision || 0,
    routeSeq: ["S1", "S2"],
    meetingSpotId: "M",
    edges: snap0.ctx.edges,
    spotsById: snap0.ctx.spotsById,
    stays: { S1: 45, S2: 30 },
    minStays: { S1: 25, S2: 15 },
    startMin: 840,
    returnBufferMin: 5,
    extraDelays,
    engine: E,
    engineCtx: snap0.ctx,
    targetStayOverride: { S1: 30, S2: 20 }
  });

  // 在缩短停留候选中找到 S1=30、S2=20（或显式构造该候选通过 Proposal.evaluateCandidate 预览再采纳）
  const shortenProposal = {
    proposalId: "prop_a02_shorten",
    strategy: "shorten_stay",
    tripId: snap0.tripId,
    baseRevision: snap0.routeRevision,
    inputRevision: snap0.inputRevision,
    matrixVersion: snap0.matrixVersion,
    ledgerRevision: snap0.ledgerRevision || 0,
    progressRevision: snap0.progressRevision || 0,
    routeSeq: ["S1", "S2"],
    stays: { S1: 30, S2: 20 },
    plannedStays: { S1: 30, S2: 20 },
    appliedDelays: extraDelays
  };

  // 先检查预览返回时刻（与 Proposal.evaluateCandidate 口径）
  const preview = Proposal.evaluateCandidate({
    routeSeq: ["S1", "S2"],
    meetingSpotId: "M",
    edges: snap0.ctx.edges,
    spotsById: snap0.ctx.spotsById,
    stays: { S1: 30, S2: 20 },
    startMin: 840,
    returnBufferMin: 5,
    extraDelays,
    engine: E,
    engineCtx: snap0.ctx
  });
  assert.equal(preview.ok, true, "缩短停留至 30/20 预览应可行");
  assert.equal(preview.expectedReturnMin, 948, "缩短停留预览预计返回必须为 15:48 (948分)");
  assert.equal(preview.hardCheck, true);

  // 正式采纳该建议
  const adoptRes = UI.adoptGuardianProposal(shortenProposal);
  assert.equal(adoptRes.ok, true, "缩短停留正式采纳必须成功");
  const snap1 = UI.getFinalRouteSnapshot();
  assert.equal(snap1.route.returnMin, 948, "正式路线预计返回必须与预览完全一致：15:48 (948分)");
  assert.equal(snap1.route.timeline[0].departMin - snap1.route.timeline[0].arriveMin, 30, "S1 正式停留必须变为 30 分钟");
  assert.equal(snap1.route.timeline[1].departMin - snap1.route.timeline[1].arriveMin, 20, "S2 正式停留必须变为 20 分钟");
  assert.equal(snap1.ctx.spotsById.S1.minStayMin, 25, "严禁修改地点固有 minStayMin");
  assert.equal(snap1.ctx.spotsById.S2.minStayMin, 15, "严禁修改地点固有 minStayMin");

  // 模拟进程重启恢复草稿：预计返回与停留必须仍为 15:48 (948分)
  const h2 = createHarness();
  for (const [k, v] of storage.entries()) h2.storage.set(k, v);
  h2.UI.loadDraft();
  const snapAfterRestart = h2.UI.getFinalRouteSnapshot();
  assert.ok(snapAfterRestart && snapAfterRestart.route, "重启后必须恢复正式路线");
  assert.equal(snapAfterRestart.route.returnMin, 948, "重启后预计返回必须保持 15:48 (948分)");

  // 边耗时基准：单向边 S1->S2 由 10 -> 12 -> 29，净增 17 分钟，反向边 S2->S1 不变
  const ov1 = UI.setEdgeOverride("S1", "S2", 12);
  assert.equal(ov1.ok, true);
  const retAt12 = UI.getFinalRouteSnapshot().route.returnMin;
  const ov2 = UI.setEdgeOverride("S1", "S2", 29);
  assert.equal(ov2.ok, true);
  const snapAt29 = UI.getFinalRouteSnapshot();
  // 注意：若 29 导致超时(>960)则可能变不可行/改线，测试有向边值本身正确且反向边不受影响
  assert.equal(UI.getTripContextSnapshot().edges["S1->S2"].minutes, 29);
  assert.equal(UI.getTripContextSnapshot().edges["S2->S1"].minutes, 10, "修改单向边不得影响反向边");
  // 在宽松上限下精确核对净增 +17 分钟
  const eval12 = E.evaluateRoute(["S1", "S2"], { ...snap0.ctx, returnByMin: 1200, members: [{ id: "A", prefs: [], hardExcl: [] }], edges: { ...snap0.ctx.edges, "S1->S2": { minutes: 12 } } });
  const eval29 = E.evaluateRoute(["S1", "S2"], { ...snap0.ctx, returnByMin: 1200, members: [{ id: "A", prefs: [], hardExcl: [] }], edges: { ...snap0.ctx.edges, "S1->S2": { minutes: 29 } } });
  assert.equal(eval29.returnMin - eval12.returnMin, 17, "单向边 12->29 分钟净增必须准确为 17 分钟");
  void propsRes; void retAt12; void snapAt29;
});

/* A03：6 类状态变化（预算/账本/路网边/进度/切换行程/过期）均使旧建议失效，禁止采纳 */
runTest("A03", "预算、账本、路网、进度、行程ID变化及过期均必须拦截旧建议采纳", () => {
  function setupFresh() {
    const h = createHarness();
    const st = h.UI.getState();
    st.open = true;
    st.startMin = 840;
    st.customSnapshot = makeBenchmarkA02Snap();
    st.facts = [{ member: "A", field: "returnByMin", value: 960, kind: "hard", evidence: "16:00前返回" }];
    st.questions = [];
    st.missing = [];
    h.UI.runClarify();
    const snap = h.UI.getFinalRouteSnapshot();
    const baseProp = {
      proposalId: "prop_stale_check",
      tripId: snap.tripId,
      baseRevision: snap.routeRevision,
      inputRevision: snap.inputRevision,
      matrixVersion: snap.matrixVersion,
      ledgerRevision: snap.ledgerRevision || 0,
      progressRevision: snap.progressRevision || 0,
      expiresAt: Date.now() + 60000,
      routeSeq: ["S1"],
      plannedStays: { S1: 45 },
      appliedDelays: []
    };
    return { ...h, st, snap, baseProp };
  }

  // 1) 预算/需求变更 -> inputRevision 变化 -> 拒绝旧建议
  {
    const { UI, baseProp } = setupFresh();
    UI.supplementGroupBudgetYuan(50);
    const r = UI.adoptGuardianProposal({ ...baseProp, proposalId: "prop_stale_1" });
    assert.equal(r.ok, false, "预算变更后旧建议必须被拒绝");
  }

  // 2) 账本新增实付 -> ledgerRevision 变化 -> 拒绝旧建议
  {
    const { UI, baseProp } = setupFresh();
    UI.recordPayment({ paymentId: "pay_a03", visitId: "v_a03", spotId: "S2", spotName: "咖啡", amountFen: 2000, payerId: "A" });
    const r = UI.adoptGuardianProposal({ ...baseProp, proposalId: "prop_stale_2" });
    assert.equal(r.ok, false, "账本变更后旧建议必须被拒绝");
  }

  // 3) 路网边人工修正 -> matrixVersion 变化 -> 拒绝旧建议
  {
    const { UI, baseProp } = setupFresh();
    UI.setEdgeOverride("M", "S1", 12);
    const r = UI.adoptGuardianProposal({ ...baseProp, proposalId: "prop_stale_3" });
    assert.equal(r.ok, false, "路网边修正后旧建议必须被拒绝");
  }

  // 4) 完成一站进度变化 -> progressRevision 变化 -> 拒绝旧建议
  {
    const { UI, baseProp } = setupFresh();
    UI.markStopComplete(0, "unpaid");
    const r = UI.adoptGuardianProposal({ ...baseProp, proposalId: "prop_stale_4" });
    assert.equal(r.ok, false, "进度变更后旧建议必须被拒绝");
  }

  // 5) 切换行程 -> tripId 不匹配 -> 拒绝旧建议
  {
    const { UI, st, baseProp } = setupFresh();
    st.tripId = "trip_other_999";
    const r = UI.adoptGuardianProposal({ ...baseProp, proposalId: "prop_stale_5" });
    assert.equal(r.ok, false, "切换 tripId 后旧建议必须被拒绝");
  }

  // 6) 建议已过期 -> expiresAt < now -> 拒绝旧建议
  {
    const { UI, baseProp } = setupFresh();
    const r = UI.adoptGuardianProposal({ ...baseProp, proposalId: "prop_stale_6", expiresAt: Date.now() - 1000 });
    assert.equal(r.ok, false, "已过期建议必须被拒绝");
  }
});

if (failed > 0) {
  console.error(`\n[adoption-rc2] 失败 ${failed} 项`);
  process.exit(1);
}
console.log("\n[adoption-rc2] 全部 3 项通过");
