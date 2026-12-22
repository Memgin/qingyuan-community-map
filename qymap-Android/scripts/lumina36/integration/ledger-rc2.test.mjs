/**
 * Lumina 同行 v3.6.1-rc2 费用账本与原子持久化专项测试（L01–L05）
 * 直接加载真实 lumina-v3-engine.js 与 lumina-v3-ui.js，并附带独立金额复算器。
 * 运行：node scripts/lumina36/integration/ledger-rc2.test.mjs（已接入 run-all.mjs）
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ANDROID_ROOT = path.resolve(HERE, "../../..");
const engineCode = fs.readFileSync(path.join(ANDROID_ROOT, "qymap-app/src/main/assets/lumina/lumina-v3-engine.js"), "utf8");
const uiCode = fs.readFileSync(path.join(ANDROID_ROOT, "qymap-app/src/main/assets/lumina/lumina-v3-ui.js"), "utf8");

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

/* 独立账本核对器：不复用引擎 summarizeExpenseLedger，直接从原始交易数组独立核对每笔实付/退款与成员净额 */
function independentAuditLedger(ledger, memberIds) {
  const paidByMember = {};
  const frontedByMember = {};
  const byVisit = {};
  const byPaymentNet = {};
  for (const m of memberIds) {
    paidByMember[m] = 0;
    frontedByMember[m] = 0;
  }
  let totalNet = 0;
  for (const tx of (ledger.transactions || [])) {
    assert.ok(Number.isInteger(tx.amountFen) && tx.amountFen > 0, `交易金额必须为正整数分: ${tx.paymentId}`);
    const shareSum = Object.values(tx.shares || {}).reduce((s, v) => s + v, 0);
    assert.equal(shareSum, tx.amountFen, `交易分摊之和必须等于金额: ${tx.paymentId}`);
    const sign = tx.type === "refund" ? -1 : 1;
    totalNet += sign * tx.amountFen;
    if (tx.payerId) frontedByMember[tx.payerId] = (frontedByMember[tx.payerId] || 0) + sign * tx.amountFen;
    for (const [mid, val] of Object.entries(tx.shares || {})) {
      assert.ok(Number.isInteger(val) && val >= 0, `分摊项必须为非负整数分: ${tx.paymentId}/${mid}`);
      paidByMember[mid] = (paidByMember[mid] || 0) + sign * val;
    }
    if (tx.visitId) byVisit[tx.visitId] = (byVisit[tx.visitId] || 0) + sign * tx.amountFen;
    if (tx.type === "payment") {
      byPaymentNet[tx.paymentId] = (byPaymentNet[tx.paymentId] || 0) + tx.amountFen;
    } else if (tx.type === "refund") {
      byPaymentNet[tx.refPaymentId] = (byPaymentNet[tx.refPaymentId] || 0) - tx.amountFen;
    }
  }
  for (const [mid, net] of Object.entries(paidByMember)) {
    assert.ok(net >= 0, `成员 ${mid} 净支出不得为负（当前 ${net} 分）`);
  }
  for (const [pid, net] of Object.entries(byPaymentNet)) {
    assert.ok(net >= 0, `原支付 ${pid} 退款后余额不得为负（当前 ${net} 分）`);
  }
  const memberSum = Object.values(paidByMember).reduce((s, v) => s + v, 0);
  assert.equal(memberSum, totalNet, "成员净支出总和必须等于账本总净支出");
  return { totalNet, paidByMember, frontedByMember, byVisit, byPaymentNet };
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

/* L01：取消完成后再次确认同一站，费用保持 105 元不翻倍为 210 元；且同 paymentId 改载荷必须拒绝 */
runTest("L01", "取消完成后再次确认同一站不重复计费（105元不翻倍为210元）+ 同ID改载荷拒绝", () => {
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
  st.finalRoute = r3;
  // 首次完成咖啡馆并支付 105 元
  const m1 = UI.markStopComplete(0, "paid", { amountFen: 10500, payerId: "A" });
  assert.equal(m1.ok, true);
  const firstVisitId = m1.visitId;
  assert.equal(st.spentTotalFen, 10500);
  assert.equal(st.expenseLedger.transactions.length, 1);

  // 取消完成：保留已实付 105 元
  UI.toggleFirstStopDone();
  assert.equal(st.completedStops.length, 0);
  assert.equal(st.spentTotalFen, 10500);

  // 再次确认同一站完成：必须复用稳定 visitId 和已有支付记录，绝不能变成 210 元！
  const m2 = UI.markStopComplete(0, "paid", { amountFen: 10500, payerId: "A" });
  assert.equal(m2.ok, true);
  assert.equal(m2.visitId, firstVisitId, "再次确认同一站必须保持同一个稳定 visitId");
  assert.equal(st.spentTotalFen, 10500, "重复确认同一站后已付金额必须保持 10500 分，不得翻倍为 21000 分");
  assert.equal(st.expenseLedger.transactions.length, 1, "不得生成第二笔重复支付交易");

  // 同一 paymentId 携带不同金额时必须拒绝（防伪幂等覆盖）
  const badDup = UI.recordPayment({
    paymentId: m1.payment.paymentId,
    visitId: firstVisitId,
    spotId: "s_cafe",
    spotName: "江岸咖啡馆",
    amountFen: 9900,
    payerId: "A"
  });
  assert.equal(badDup.ok, false, "同一 paymentId 更改金额必须拒绝");

  const audit = independentAuditLedger(st.expenseLedger, ["A", "B", "C"]);
  assert.equal(audit.totalNet, 10500);
});

/* L02：3 人分摊 300 分，分 3 次各退 100 分后每名成员净额均为 0（无负数）；+ 部分付/结清与精确小数解析 */
runTest("L02", "3人消费300分分3次各退100分全员净额归零（无负数）+ 小数转分无漂移", () => {
  const { E } = createHarness();
  const ledger = E.createEmptyLedger("trip_l02");
  const members = ["A", "B", "C"];

  // 3 人消费 300 分（均摊 100/100/100）
  const p = E.addLedgerPayment(ledger, {
    paymentId: "pay_300",
    visitId: "v_300",
    spotId: "s_tea",
    spotName: "茶饮",
    amountFen: 300,
    payerId: "A"
  }, members);
  assert.equal(p.ok, true);

  // 分三次各退 100 分（不同 refundId）
  for (let i = 1; i <= 3; i++) {
    const r = E.addLedgerRefund(ledger, {
      refundId: `ref_100_${i}`,
      refPaymentId: "pay_300",
      amountFen: 100
    }, members);
    assert.equal(r.ok, true, `第 ${i} 次退款应成功`);
    independentAuditLedger(ledger, members);
  }

  const sum = E.summarizeExpenseLedger(ledger, members);
  assert.equal(sum.paidNetTotalFen, 0);
  assert.deepEqual(Object.assign({}, sum.memberPaidNetFen), { A: 0, B: 0, C: 0 }, "3次各退100分后每人净额必须全部为 0，不得出现负数");

  // 再次退款必须被拦截
  const overRef = E.addLedgerRefund(ledger, { refundId: "ref_over", refPaymentId: "pay_300", amountFen: 1 }, members);
  assert.equal(overRef.ok, false);

  // 非均摊分摊 + 自定义逐人退款超额拒绝
  const p2 = E.addLedgerPayment(ledger, {
    paymentId: "pay_uneven",
    visitId: "v_uneven",
    spotId: "s_snack",
    spotName: "小吃",
    amountFen: 100,
    payerId: "B",
    shares: { A: 60, B: 30, C: 10 }
  }, members);
  assert.equal(p2.ok, true);
  const badMemberRefund = E.addLedgerRefund(ledger, {
    refundId: "ref_bad_c",
    refPaymentId: "pay_uneven",
    amountFen: 20,
    shares: { A: 0, B: 0, C: 20 }
  }, members);
  assert.equal(badMemberRefund.ok, false, "单人退款超过其剩余未退份额必须拒绝");

  // 精确十进制字符串转分（19.99 -> 1999，拒绝 19.999 / 负数）
  assert.equal(typeof E.parseYuanToFenStrict, "function", "必须提供精确字符串转分函数 parseYuanToFenStrict");
  assert.equal(E.parseYuanToFenStrict("19.99").fen, 1999);
  assert.equal(E.parseYuanToFenStrict("0.10").fen, 10);
  assert.equal(E.parseYuanToFenStrict("19.999").ok, false);
  assert.equal(E.parseYuanToFenStrict("-5").ok, false);
});

/* L03：同一 spotId 二次到访（V1 已实付 105 元，V2 计划再消费 105 元，团队预算 150 元）绝不按 paidBySpotId 误抵扣 */
runTest("L03", "重复到访同一地点按 visitId 独立核算（V1实付105+V2预计105=210元超150元预算被拦截）", () => {
  const { E } = createHarness();
  const snap = makeCafeFoodParkSnap();
  const ledger = E.createEmptyLedger("trip_l03");
  const members = ["A", "B", "C"];

  // V1 已对 s_cafe 实付 105 元
  const p1 = E.addLedgerPayment(ledger, {
    paymentId: "pay_v1",
    visitId: "visit_cafe_1",
    spotId: "s_cafe",
    spotName: "江岸咖啡馆",
    amountFen: 10500,
    payerId: "A"
  }, members);
  assert.equal(p1.ok, true);
  const sum = E.summarizeExpenseLedger(ledger, members);

  // V2 是对同一地点 s_cafe 的第二次计划访问（visitId = "visit_cafe_2"），团队总预算 150 元（15000 分）
  const baseCtx = {
    spotsById: snap.spotsById,
    edges: snap.edges,
    meetingSpotId: "meet_0",
    startMin: 810,
    groupBudgetTotalFen: 15000,
    spentTotalFen: sum.paidNetTotalFen,
    paidByVisitId: sum.paidByVisitId,
    paidBySpotId: sum.paidBySpotId, // 即使传入 paidBySpotId，引擎也绝不可拿 V1 抵扣 V2！
    settledByVisitId: sum.settledByVisitId || {},
    plannedVisitIds: ["visit_cafe_2", "visit_park_1"],
    members: [
      { id: "A", spentFen: sum.memberPaidNetFen.A, prefs: [], hardExcl: [] },
      { id: "B", spentFen: sum.memberPaidNetFen.B, prefs: [], hardExcl: [] },
      { id: "C", spentFen: sum.memberPaidNetFen.C, prefs: [], hardExcl: [] }
    ]
  };

  // 预计总费用 = V1已付 10500 + V2未付 10500 + 公园 0 = 21000 > 15000（超支 6000 分），必须 infeasible！
  const evalWithRevisit = E.evaluateRoute(["s_cafe", "s_park"], baseCtx);
  assert.equal(evalWithRevisit.status, "infeasible", "V1已付105元 + V2新到访105元 = 210元，超150元预算必须拦截");
  assert.equal(evalWithRevisit.violationCode, "group_budget_exceeded");

  // 提高预算到 250 元验证预计总费用准确等于 21000 分（10500 已付 + 10500 未来）
  const evalHigherCap = E.evaluateRoute(["s_cafe", "s_park"], { ...baseCtx, groupBudgetTotalFen: 25000 });
  assert.equal(evalHigherCap.status, "feasible");
  assert.equal(evalHigherCap.spentTotalFen, 10500);
  assert.equal(evalHigherCap.remainingGroupCostFen, 10500, "V2 不得被 V1 的 paidBySpotId 抵扣成 0");
  assert.equal(evalHigherCap.totalGroupCostFen, 21000);

  // 移除 V2 只保留免费公园：保留 V1 已付 10500，总计 10500 <= 15000 可行
  const evalRemovedV2 = E.evaluateRoute(["s_park"], { ...baseCtx, plannedVisitIds: ["visit_park_1"] });
  assert.equal(evalRemovedV2.status, "feasible");
  assert.equal(evalRemovedV2.spentTotalFen, 10500);
  assert.equal(evalRemovedV2.remainingGroupCostFen, 0);
  assert.equal(evalRemovedV2.totalGroupCostFen, 10500);
});

/* L04：价格优惠结清（98元结清105元）vs 部分支付（先付40元欠65元） */
runTest("L04", "优惠结清（98元结清105元）与部分支付（先付40元仍欠65元）区分清晰", () => {
  const { E } = createHarness();
  const snap = makeCafeFoodParkSnap();
  const members = ["A", "B", "C"];

  // 场景1：优惠结清 —— 报价 10500，实付 9800 且 confirmedSettled=true -> 未付=0，预计总计=9800
  const lSettled = E.createEmptyLedger("trip_settled");
  E.addLedgerPayment(lSettled, {
    paymentId: "pay_98",
    visitId: "v_cafe_s",
    spotId: "s_cafe",
    spotName: "江岸咖啡馆",
    amountFen: 9800,
    payerId: "A",
    settlementMode: "settled"
  }, members);
  const sumS = E.summarizeExpenseLedger(lSettled, members);
  const rS = E.evaluateRoute(["s_cafe", "s_park"], {
    spotsById: snap.spotsById, edges: snap.edges, meetingSpotId: "meet_0", startMin: 810,
    groupBudgetTotalFen: 10000,
    spentTotalFen: sumS.paidNetTotalFen,
    paidByVisitId: sumS.paidByVisitId,
    settledByVisitId: sumS.settledByVisitId,
    plannedVisitIds: ["v_cafe_s", "v_park_s"],
    completedStops: [{ visitId: "v_cafe_s", spotId: "s_cafe", name: "江岸咖啡馆", arriveMin: 820, departMin: 865, paymentState: "paid", confirmedSettled: true, estimatedTotalFen: 10500 }],
    members: members.map((id) => ({ id, spentFen: sumS.memberPaidNetFen[id], prefs: [], hardExcl: [] }))
  });
  assert.equal(rS.status, "feasible", "98元已确认结清不得再补齐7元差额");
  assert.equal(rS.totalGroupCostFen, 9800);
  assert.equal(rS.remainingGroupCostFen, 0);

  // 场景2：部分支付 —— 报价 10500，先付 4000 且 confirmedSettled=false -> 未付=6500，预计总计=10500
  const lPartial = E.createEmptyLedger("trip_partial");
  E.addLedgerPayment(lPartial, {
    paymentId: "pay_40",
    visitId: "v_cafe_p",
    spotId: "s_cafe",
    spotName: "江岸咖啡馆",
    amountFen: 4000,
    payerId: "A",
    settlementMode: "still_owed"
  }, members);
  const sumP = E.summarizeExpenseLedger(lPartial, members);
  const rP = E.evaluateRoute(["s_cafe", "s_park"], {
    spotsById: snap.spotsById, edges: snap.edges, meetingSpotId: "meet_0", startMin: 810,
    groupBudgetTotalFen: 12000,
    spentTotalFen: sumP.paidNetTotalFen,
    paidByVisitId: sumP.paidByVisitId,
    settledByVisitId: sumP.settledByVisitId,
    plannedVisitIds: ["v_cafe_p", "v_park_p"],
    completedStops: [{ visitId: "v_cafe_p", spotId: "s_cafe", name: "江岸咖啡馆", arriveMin: 820, departMin: 865, paymentState: "paid", confirmedSettled: false, estimatedTotalFen: 10500 }],
    members: members.map((id) => ({ id, spentFen: sumP.memberPaidNetFen[id], prefs: [], hardExcl: [] }))
  });
  assert.equal(rP.status, "feasible");
  assert.equal(rP.spentTotalFen, 4000);
  assert.equal(rP.remainingGroupCostFen, 6500);
  assert.equal(rP.totalGroupCostFen, 10500);
});

/* L05：本地存储写入失败时，完成站点与账本变动全部原子回滚，不留半写入态 */
runTest("L05", "本地存储失败时完成标记与账本状态完整回滚（progressRevision 与 ledgerRevision 不漂移）", () => {
  const { E, UI, setFailStorage } = createHarness();
  const st = UI.getState();
  st.open = true;
  st.startMin = 810;
  st.customSnapshot = makeCafeFoodParkSnap();
  st.facts = [];
  st.questions = [];
  st.missing = [];
  UI.runClarify();
  st.finalRoute = E.evaluateRoute(["s_cafe", "s_park"], st.finalCtx);

  const prevLedgerRev = st.ledgerRevision || 0;
  const prevProgressRev = st.progressRevision || 0;
  const prevHistoryLen = st.history.length;

  setFailStorage(true);
  const res = UI.markStopComplete(0, "paid", { amountFen: 10500, payerId: "A" });
  assert.equal(res.ok, false, "存储失败时 markStopComplete 必须返回失败");
  assert.equal(st.completedStops.length, 0, "存储失败必须回滚 completedStops");
  assert.equal(st.spentTotalFen, 0, "存储失败必须回滚 spentTotalFen");
  assert.equal(st.expenseLedger.transactions.length, 0, "存储失败必须回滚账本交易");
  assert.equal(st.ledgerRevision || 0, prevLedgerRev, "存储失败不得递增 ledgerRevision");
  assert.equal(st.progressRevision || 0, prevProgressRev, "存储失败不得递增 progressRevision");
  assert.equal(st.history.length, prevHistoryLen, "存储失败不得污染撤销历史");
});

if (failed > 0) {
  console.error(`\n[ledger-rc2] 失败 ${failed} 项`);
  process.exit(1);
}
console.log("\n[ledger-rc2] 全部 5 项通过");
