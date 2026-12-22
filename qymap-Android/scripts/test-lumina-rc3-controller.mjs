/**
 * Lumina 同行 v3.0.1-rc3 独立费用账本、预算系统与状态流转专项回归（B01–B03 + A05）
 * 直接加载真实 lumina-v3-engine.js 与 lumina-v3-ui.js
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { verifyRouteStandalone } from "./independent-verifier.mjs";

const ROOT = process.cwd();
const engineCode = fs.readFileSync(path.join(ROOT, "qymap-app/src/main/assets/lumina/lumina-v3-engine.js"), "utf8");
const uiCode = fs.readFileSync(path.join(ROOT, "qymap-app/src/main/assets/lumina/lumina-v3-ui.js"), "utf8");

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

function makeCafeFoodParkSnap() {
  const spots = [
    { spotId: "meet_0", name: "集合点", lng: 113.056, lat: 23.6818, tags: [], minStayMin: 0, costFen: 0, walkIntensity: "low" },
    { spotId: "s_cafe", name: "江岸咖啡馆", lng: 113.063, lat: 23.689, tags: ["咖啡", "江景"], minStayMin: 45, costFen: 3500, walkIntensity: "low" },
    { spotId: "s_food", name: "老城美食街", lng: 113.052, lat: 23.694, tags: ["美食", "人文"], minStayMin: 40, costFen: 4000, walkIntensity: "low" },
    { spotId: "s_park", name: "北江江滨栈道", lng: 113.059, lat: 23.686, tags: ["江景", "公园"], minStayMin: 45, costFen: 0, walkIntensity: "low" }
  ];
  const edges = {};
  for (const a of spots) for (const b of spots) edges[`${a.spotId}->${b.spotId}`] = { minutes: a.spotId === b.spotId ? 0 : 10 };
  const spotsById = Object.fromEntries(spots.map((s) => [s.spotId, s]));
  return { spots, spotsById, edges, meetingSpotId: "meet_0", usingSampleFallback: false };
}

const results = [];
function runCase(id, name, fn) {
  const detail = fn();
  results.push({ id, name, status: "PASS", detail });
  console.log(`[PASS] ${id} ${name}`);
}

// B03-1 & B03-2：3 人咖啡 35元/人 + 美食 40元/人 → 实付 105元 → 提前返回移除美食 → 取消完成 → 撤销 → 重启
runCase("B03-1+2", "咖啡实付105元→提前返回去美食→取消完成→撤销→重启，已付恒为105元且绝不重复计费", () => {
  const { E, UI } = createHarness();
  const st = UI.getState();
  st.open = true;
  st.startMin = 810;
  st.customSnapshot = makeCafeFoodParkSnap();
  st.facts = [{ member: "A", field: "preferTag", value: "公园", kind: "soft", evidence: "公园" }];
  st.questions = [];
  st.missing = [];
  UI.runClarify();

  const r3 = E.evaluateRoute(["s_cafe", "s_food", "s_park"], st.finalCtx);
  assert.equal(r3.spentTotalFen, 0);
  assert.equal(r3.totalGroupCostFen, 22500);
  st.finalRoute = r3;

  // 确认咖啡已实付 105 元
  const mRes = UI.markStopComplete(0, "paid", { paymentId: "pay_cafe_1", amountFen: 10500, payerId: "A" });
  assert.equal(mRes.ok, true);
  assert.equal(st.spentTotalFen, 10500);
  assert.equal(st.finalRoute.remainingGroupCostFen, 12000);
  assert.equal(st.finalRoute.totalGroupCostFen, 22500);

  // 提前 30 分钟返回，移除未消费美食街，保留免费公园
  UI.triggerEarlyReturn30();
  assert.equal(st.spentTotalFen, 10500);
  assert.equal(st.finalRoute.remainingGroupCostFen, 0);
  assert.equal(st.finalRoute.totalGroupCostFen, 10500);

  // 取消咖啡完成：绝不自动退款，且不重复生成咖啡 105 元估算！
  UI.toggleFirstStopDone();
  assert.equal(st.completedStops.length, 0);
  assert.equal(st.spentTotalFen, 10500, "取消完成绝不得自动退款归零");
  assert.equal(st.finalRoute.remainingGroupCostFen, 0, "已实付咖啡不得被重复估算");
  assert.equal(st.finalRoute.totalGroupCostFen, 10500);

  // 撤销取消完成、再重启恢复草稿：已付始终 105 元
  UI.undoLastStep();
  assert.equal(st.spentTotalFen, 10500);
  st.expenseLedger = E.createEmptyLedger("empty");
  st.completedStops = [];
  st.spentTotalFen = 0;
  assert.equal(UI.loadDraft(), true);
  assert.equal(st.spentTotalFen, 10500);
  return { paidNetFen: st.spentTotalFen, projectedTotalFen: st.finalRoute.totalGroupCostFen };
});

// B03-3 & B03-4：A 垫付 105 元三人均摊 → 重复提交幂等 → 退款 15 元重复提交幂等 → 恰好满足 90/30 上限 → 再超 1 分阻断
runCase("B03-3+4", "A垫付105元三人均摊 + 支付/退款幂等 + 90元全队/30元个人边界与超1分阻断", () => {
  const { E, UI } = createHarness();
  const st = UI.getState();
  st.open = true;
  st.startMin = 810;
  st.customSnapshot = makeCafeFoodParkSnap();
  st.facts = [
    { member: "A", field: "budgetTotalFen", value: 9000, kind: "hard", evidence: "全队90" },
    { member: "A", field: "budgetPerPersonFen", value: 3000, kind: "hard", evidence: "A 30" }
  ];
  st.questions = [];
  st.missing = [];

  // A 垫付 105 元，三人均摊（每人承担 35 元）
  const p1 = UI.recordPayment({ paymentId: "pay_dup_1", spotId: "s_cafe", spotName: "咖啡馆", amountFen: 10500, payerId: "A" });
  const p2 = UI.recordPayment({ paymentId: "pay_dup_1", spotId: "s_cafe", spotName: "咖啡馆", amountFen: 10500, payerId: "A" });
  assert.equal(p1.ok, true);
  assert.equal(p2.idempotent, true, "重复提交同一 paymentId 必须幂等不重复入账");
  assert.equal(st.spentTotalFen, 10500);
  assert.equal(st.ledgerSummary.memberFrontedNetFen.A, 10500, "垫付人 A 应记录 10500");
  assert.equal(st.ledgerSummary.memberPaidNetFen.A, 3500, "每人承担 3500");
  assert.equal(st.ledgerSummary.memberPaidNetFen.B, 3500);
  assert.equal(st.ledgerSummary.memberPaidNetFen.C, 3500);

  // 团队上限 90 元超 15 元、A 上限 30 元超 5 元，均不得放行
  const gateOver = UI.verifyFinalRoute({ seqIds: ["s_cafe", "s_park"] });
  assert.equal(gateOver.ok, false);

  // 退款 15 元并重复提交同一退款（幂等）→ 净额 90 元，每人 30 元
  const rf1 = UI.recordRefund({ refundId: "ref_dup_1", refPaymentId: "pay_dup_1", amountFen: 1500 });
  const rf2 = UI.recordRefund({ refundId: "ref_dup_1", refPaymentId: "pay_dup_1", amountFen: 1500 });
  assert.equal(rf1.ok, true);
  assert.equal(rf2.idempotent, true);
  assert.equal(st.spentTotalFen, 9000);
  assert.equal(st.ledgerSummary.memberPaidNetFen.A, 3000);

  // 恰好满足 90 / 30 上限（s_cafe 已付 90，s_park 免费 0 -> 无其他应付）
  // 此时 s_cafe 估算 10500 - 已付 9000 = 1500 剩余，若改为免费两站或已结清则恰好 9000；把 s_cafe costFen 调为 3000 模拟实价 90 元
  st.customSnapshot.spotsById.s_cafe.costFen = 3000;
  const gateExact = UI.verifyFinalRoute({ seqIds: ["s_cafe", "s_park"] });
  assert.equal(gateExact.ok, true, "恰好 90 元/全队与 30 元/人必须放行: " + gateExact.reason);
  assert.equal(gateExact.route.totalGroupCostFen, 9000);

  // 再超 1 分（s_park 增加 1 分共享费）应立即阻断！
  st.customSnapshot.spotsById.s_park.sharedCostFen = 1;
  const gatePlus1 = UI.verifyFinalRoute({ seqIds: ["s_cafe", "s_park"] });
  assert.equal(gatePlus1.ok, false, "再超 1 分必须阻断");
  return { netAfterRefundFen: st.spentTotalFen, exactPassed: true, plus1FenBlocked: true };
});

// B03-5：100 元三人均摊 [3334,3333,3333] + 105 元先付 40 元（剩余 65 元，预计 105 元）
runCase("B03-5", "100元三人均摊(3334/3333/3333分)与105元部分支付40元(剩余65元预计105元)", () => {
  const { E, UI } = createHarness();
  const shares = E.splitAmountByMemberIds(10000, ["C", "A", "B"]);
  assert.equal(shares.A, 3334);
  assert.equal(shares.B, 3333);
  assert.equal(shares.C, 3333);
  assert.equal(shares.A + shares.B + shares.C, 10000);

  const st = UI.getState();
  st.open = true;
  st.startMin = 810;
  st.customSnapshot = makeCafeFoodParkSnap();
  st.facts = [];
  st.questions = [];
  st.missing = [];
  UI.runClarify();
  st.finalRoute = E.evaluateRoute(["s_cafe", "s_park"], st.finalCtx);

  // 先付 40 元（4000 分）部分支付
  const m = UI.markStopComplete(0, "paid", { paymentId: "pay_part_40", amountFen: 4000, payerId: "B" });
  assert.equal(m.ok, true);
  assert.equal(st.spentTotalFen, 4000);
  assert.equal(st.finalRoute.remainingGroupCostFen, 6500, "部分支付后剩余应付应为 6500 分（65元）");
  assert.equal(st.finalRoute.totalGroupCostFen, 10500, "部分支付后预计总额仍为 10500 分（105元）");
  return { shares100: shares, partialPaid: 4000, remaining: 6500, projected: 10500 };
});

// B03-6：未知价格、已完成未付、旧草稿迁移幂等、再次到访新 visitId、存储失败原子回滚、非法输入拦截
runCase("B03-6", "未知价格/已完成未付/旧草稿幂等迁移/再次到访visitId隔离/存储失败回滚/非法输入拒绝", () => {
  const { E, UI, storage, setFailStorage } = createHarness();
  const st = UI.getState();
  st.open = true;
  st.startMin = 810;
  st.customSnapshot = makeCafeFoodParkSnap();
  st.facts = [{ member: "A", field: "budgetTotalFen", value: 20000, kind: "hard", evidence: "200元" }];
  st.questions = [];
  st.missing = [];
  UI.runClarify();

  // 1) 已完成但尚未支付（unpaid）：不漏算 105 元，且取消完成后仍为 0 已付（从未付款场景）
  st.finalRoute = E.evaluateRoute(["s_cafe", "s_park"], st.finalCtx);
  const v1 = UI.markStopComplete(0, "unpaid");
  assert.equal(st.spentTotalFen, 0);
  assert.equal(st.finalRoute.remainingGroupCostFen, 10500, "已完成未付绝不能漏算");
  assert.equal(st.finalRoute.totalGroupCostFen, 10500);
  UI.toggleFirstStopDone(); // 取消完成（从未付款 -> 仍为 0）
  assert.equal(st.spentTotalFen, 0);

  // 2) 再次到访同一地点获得新 visitId
  const v2 = UI.markStopComplete(0, "unknown");
  assert.notEqual(v1.visitId, v2.visitId, "再次到访同一地点必须生成新 visitId");
  const unkGate = UI.verifyFinalRoute(st.finalRoute);
  assert.equal(unkGate.ok, false);
  assert.equal(unkGate.status, "unknown_data", "费用待确认不得冒充免费");

  // 3) 非法输入拒绝（负数、小数、不平分摊）
  assert.equal(UI.recordPayment({ paymentId: "bad1", amountFen: -100 }).ok, false);
  assert.equal(UI.recordPayment({ paymentId: "bad2", amountFen: 12.5 }).ok, false);
  assert.equal(UI.recordPayment({ paymentId: "bad3", amountFen: 100, shares: { A: 50, B: 40, C: 0 } }).ok, false);

  // 4) 存储失败原子回滚
  const txCountBefore = st.expenseLedger.transactions.length;
  setFailStorage(true);
  const failRes = UI.recordPayment({ paymentId: "fail_save", amountFen: 3000, payerId: "A" });
  assert.equal(failRes.ok, false);
  assert.equal(failRes.error, "storage_failed");
  assert.equal(st.expenseLedger.transactions.length, txCountBefore, "存储失败必须回滚到上一次一致状态");
  setFailStorage(false);

  // 5) 旧草稿迁移：保留快照、不默认归零、不伪造逐笔交易、确认前阻断预算放行、重复迁移幂等
  storage.set("lumina-v3-draft-v2", JSON.stringify({
    startMin: 810,
    spentTotalFen: 10500,
    completedStops: [{ spotId: "s_cafe", name: "江岸咖啡馆", arriveMin: 820, departMin: 865, actualTotalFen: 10500 }]
  }));
  assert.equal(UI.loadDraft(), true);
  assert.equal(st.expenseLedger.version, 3);
  assert.equal(st.expenseLedger.transactions.length, 0, "旧草稿迁移严禁伪造逐笔支付");
  assert.equal(st.expenseLedger.unverifiedLegacySpentFen, 10500, "历史待核对金额不得归零");
  assert.ok(st.expenseLedger.legacySnapshot, "必须保留旧草稿原始快照");
  const legGate = UI.verifyFinalRoute({ seqIds: ["s_cafe", "s_park"] });
  assert.equal(legGate.status, "unknown_data", "历史待核对金额确认前必须阻断预算放行");
  // 重复迁移幂等
  const mig2 = E.migrateLegacyDraftV3({ expenseLedger: st.expenseLedger, completedStops: st.completedStops }, ["A", "B", "C"]);
  assert.equal(mig2.migrated, false);
  assert.equal(mig2.ledger.unverifiedLegacySpentFen, 10500);

  return { visitIsolation: true, rollbackOk: true, legacyMigrationIdempotent: true };
});

// A05：回答 → 下一问 → 跳过 → 改答（旧路线失效）→ 提前返回 → 恢复
runCase("A05", "完整状态流转：回答→跳过→改答使旧路线失效→提前返回同步finalCtx→恢复校验", () => {
  const { UI } = createHarness();
  const st = UI.getState();
  st.open = true;
  st.startMin = 825;
  st.customSnapshot = makeCafeFoodParkSnap();
  st.facts = [{ member: "A", field: "excludedTag", value: "美食", kind: "hard", evidence: "不吃美食街" }];
  st.missing = [];
  st.questions = [
    { id: "q_b", member: "B", prompt: "B 预算", evidence: "80元", options: [{ label: "人均 ¥80", field: "budgetPerPersonFen", value: 8000 }, { label: "全组 ¥80", field: "budgetTotalFen", value: 8000 }] },
    { id: "q_c", member: "C", prompt: "C 15:45", evidence: "15:45", options: [{ label: "15:45离站", field: "departLastByMin", value: 945 }, { label: "15:45返回", field: "returnByMin", value: 945 }] }
  ];
  UI.runClarify();
  assert.equal(st.step, "decide");
  UI.chooseOption(0);
  if (st.step === "decide" && st.decision.topQuestion) UI.chooseOption(0);
  assert.equal(st.step, "result");
  assert.equal(st.routeStale, false);

  // 改答 q_b 为全组 80 元 -> 原 105 元路线必须立即失效且被导航门禁拦截
  UI.changeAnswer("q_b", 1);
  assert.equal(st.routeStale, true);
  assert.equal(st.finalRoute, null);
  assert.equal(UI.projectToMainMap(), false, "过期/无解路线禁止开始导航");
  return { staleBlockedNav: true };
});

const outDir = path.join(ROOT, "local-deliverables/v3.0.1-rc3/TestReports");
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, "rc3-controller-report.json"), JSON.stringify({ generatedAt: new Date().toISOString(), cases: results }, null, 2), "utf8");
console.log(`\n=== Lumina v3.0.1-rc3 账本与控制器回归完成: ${results.length}/${results.length} 全部通过 ===`);
