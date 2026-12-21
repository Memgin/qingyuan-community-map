/**
 * Lumina 同行 v3.6.1-rc2 六模块真实数据联动专项测试（M01–M03）
 * 覆盖：
 *  M01: v31 导入脱敏/取消令牌→真实解析求解 + v33 有向边禁用绝不回退直线估算
 *  M02: v35 账号隔离偏好记忆（硬禁忌必压过历史偏好）+ 真实双快照行程复盘（绝不编造收益）
 *  M03: v36 手表回传接入真实手机只问一句回答入口（绑定/成员/版本/已读不改线/手机二次确认）
 * 运行：node scripts/lumina36/integration/modules-rc2.test.mjs（已接入 run-all.mjs）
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
const LUMINA = path.join(ANDROID_ROOT, "qymap-app/src/main/assets/lumina");

const E = require(path.join(LUMINA, "lumina-v3-engine.js"));
const StoreMod = require(path.join(LUMINA, "extensions/shared/store.js"));
const Import = require(path.join(LUMINA, "extensions/v31/import.js"));
const Redact = require(path.join(LUMINA, "extensions/v31/redact.js"));
const Provider = require(path.join(LUMINA, "extensions/v33/provider.js"));
const Matrix = require(path.join(LUMINA, "extensions/v33/matrix.js"));
const Memory = require(path.join(LUMINA, "extensions/v35/memory.js"));
const Review = require(path.join(LUMINA, "extensions/v35/review.js"));
const P = require(path.join(LUMINA, "extensions/v36/protocol.js"));
const Hub = require(path.join(LUMINA, "extensions/v36/device-hub.js"));
const Watch = require(path.join(LUMINA, "extensions/v36/watch-preview.js"));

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

/* M01：v31 脱敏导入与取消防晚到 + v33 禁用边绝不回退直线估算 */
runTest("M01", "v31 OCR/语音行脱敏→真实求解 + 取消令牌拒绝晚到 + v33 禁用边绝不回退直线", () => {
  // 1) v31：模拟 OCR/语音识别出含手机号的真实文本 -> 脱敏 -> 分人 -> 送入真实本地解析器
  const sess = Import.createImportSession();
  sess.setCaptureToken("tok_ocr_1");
  const rawLine1 = "我手机号13800138000，下午四点一刻前回到集合点，想拍江景";
  const redacted1 = Redact.redactText(rawLine1);
  assert.ok(!redacted1.text.includes("13800138000"), "手机号必须脱敏");
  sess.addRecognizedLine(redacted1.text, "ocr", "tok_ocr_1");
  sess.addRecognizedLine("我们仨总共最多花九十元，想喝咖啡", "speech", "tok_ocr_1");
  sess.addManualLine("绝对不爬山");

  const lines = sess.getLines();
  sess.assignSpeaker(lines[0].sourceLineId, "A");
  sess.assignSpeaker(lines[1].sourceLineId, "B");
  sess.assignSpeaker(lines[2].sourceLineId, "C");
  const confirmed = sess.buildConfirmedInput({ scope: "interpret_text_only", confirmed: true });
  assert.equal(confirmed.ok, true);
  assert.ok(!JSON.stringify(confirmed.input).includes("13800138000"), "提交给解析器的文本不得含明文手机号");

  // 真实解析器消费导入结果
  const parsed = E.parseMemberUtterancesLocal(
    confirmed.input.members.map((m) => ({ member: m.memberId, text: m.text })),
    { timePeriod: "下午" }
  );
  assert.ok(parsed.facts.some((f) => f.field === "budgetTotalFen" && f.value === 9000), "导入文本须真实解析出团队预算 9000 分");
  assert.ok(parsed.facts.some((f) => f.field === "excludedTag" && f.value === "爬山"), "导入文本须真实解析出禁止爬山");

  // 取消后晚到识别回调必须被拒绝
  const cancelSess = Import.createImportSession();
  cancelSess.setCaptureToken("tok_cancel_2");
  cancelSess.cancel();
  assert.throws(() => cancelSess.addRecognizedLine("晚到 OCR 行", "ocr", "tok_cancel_2"), "取消后晚到回调必须拒绝");

  // 2) v33：禁用边（S1->S2）绝不回退直线估算，直接导致引擎判定缺少通行边
  const prov = Provider.createFixtureProvider({
    version: "m01-v1", mode: "drive", coordinateSystem: "GCJ-02", latLngOrder: "lat,lng",
    nodes: { M: {}, S1: {}, S2: {} },
    directedSeconds: {
      "M->S1": 600, "S1->M": 600,
      "S1->S2": 720, "S2->S1": 600,
      "M->S2": 600, "S2->M": 600
    }
  });
  const mat = Matrix.createMatrix({ providers: { fixture: prov }, mode: "drive" });
  const before = mat.buildEngineEdges(["M", "S1", "S2"], {});
  assert.equal(before.edges["S1->S2"].minutes, 12);
  assert.equal(before.edges["S2->S1"].minutes, 10, "有向边 A->B 与 B->A 独立");

  mat.setBannedEdge("S1", "S2", "道路施工封闭");
  const after = mat.buildEngineEdges(["M", "S1", "S2"], {});
  assert.equal(after.edges["S1->S2"], undefined, "禁用边必须从可行边表中移除，绝不回退直线估算");
  assert.ok(after.unreachableEdges.includes("S1->S2"));
  assert.equal(after.edges["S2->S1"].minutes, 10, "禁用单向边不得影响反向边");

  const spotsById = {
    M: { spotId: "M", name: "集合点", tags: [], minStayMin: 0, costFen: 0, walkIntensity: "low" },
    S1: { spotId: "S1", name: "江滨", tags: ["江景"], minStayMin: 30, costFen: 0, walkIntensity: "low" },
    S2: { spotId: "S2", name: "咖啡", tags: ["咖啡"], minStayMin: 30, costFen: 2000, walkIntensity: "low" }
  };
  const evBanned = E.evaluateRoute(["S1", "S2"], {
    spotsById, edges: after.edges, meetingSpotId: "M", startMin: 840, returnBufferMin: 5,
    members: [{ id: "A", prefs: [], hardExcl: [] }]
  });
  assert.equal(evBanned.status, "unknown_data");
  assert.equal(evBanned.violationCode, "missing_edge", "引擎遇到禁用边必须阻断而非直线兜底");
});

/* M02：v35 账号隔离记忆（硬禁忌必压过历史）+ 真实双快照历史复盘（不编造收益） */
runTest("M02", "v35 不同账号记忆隔离 + 硬禁忌优先压过历史偏好 + 双快照真实行程复盘", () => {
  const sharedStorage = StoreMod.createMemoryStorage();
  const memA = Memory.createMemory({ storage: sharedStorage, userId: "acct_A" });
  const memB = Memory.createMemory({ storage: sharedStorage, userId: "acct_B" });

  // 账号 A 显式保存「爬山」「咖啡」偏好并开启跨行程记忆
  assert.equal(memA.save({ memberId: "A", field: "preferTag", tag: "爬山", origin: "explicit_user" }).ok, true);
  assert.equal(memA.save({ memberId: "A", field: "preferTag", tag: "咖啡", origin: "explicit_user" }).ok, true);
  memA.enableCrossTrip();

  // 账号 B 绝不能读到账号 A 的任何记忆
  memB.enableCrossTrip();
  assert.equal(memB.list().length, 0, "不同账号间记忆必须严格隔离");

  // 本次行程存在硬禁忌「绝对不爬山」：历史「爬山」偏好必须被过滤，仅保留不冲突的「咖啡」软建议
  const sug = memA.softSuggest("A", [{ member: "C", field: "excludedTag", value: "爬山", kind: "hard" }]);
  assert.equal(sug.ok, true);
  assert.equal(sug.droppedByConflict, 1, "与本次硬禁忌冲突的历史偏好必须被丢弃");
  assert.equal(sug.suggestions.length, 1);
  assert.equal(sug.suggestions[0].tag, "咖啡");

  // 真实历史行程复盘：按账号隔离，缺快照时明确拒绝编造收益
  const revA = Review.createTripReviewStore({ storage: sharedStorage, userId: "acct_A" });
  const revB = Review.createTripReviewStore({ storage: sharedStorage, userId: "acct_B" });

  revA.recordInitial("trip_m02", {
    routeRevision: 1,
    route: { seqIds: ["S1", "S2", "S3"], returnMin: 970, totalGroupCostFen: 22500, spentTotalFen: 0, plannedStays: { S1: 45, S2: 40, S3: 45 }, appliedDelays: [] },
    ctx: { completedStops: [] }
  });
  const incomplete = revA.computeReview("trip_m02");
  assert.equal(incomplete.ok, false);
  assert.equal(incomplete.incomplete, true, "仅有初始快照时绝不编造复盘结果");

  revA.recordFinal("trip_m02", {
    routeRevision: 2,
    route: { seqIds: ["S1", "S3"], returnMin: 948, totalGroupCostFen: 10500, spentTotalFen: 10500, plannedStays: { S1: 30, S3: 30 }, appliedDelays: [{ eventId: "ev1", edgeKey: "S3->M", delayMin: 23 }] },
    ctx: { completedStops: [{ spotId: "S1" }] }
  });
  const diff = revA.computeReview("trip_m02");
  assert.equal(diff.ok, true);
  assert.deepEqual(diff.droppedStopIds, ["S2"]);
  assert.equal(diff.returnDeltaMin, -22, "真实返程变化 = 948 - 970 = -22 分钟");
  assert.equal(diff.actualSpentFen, 10500);
  assert.equal(diff.appliedDelaysTotalMin, 23);
  assert.equal(revB.listTripIds().length, 0, "不同账号复盘记录必须严格隔离");
});

/* M03：v36 手表回答进入真实只问一句 UI 控制器（设备绑定/成员/版本/已读不改线/手机二次确认） */
runTest("M03", "v36 手表回答经绑定/成员/版本/手机确认后进入真实 chooseOption，已读 ack 绝不改线", () => {
  const engineCode = fs.readFileSync(path.join(LUMINA, "lumina-v3-engine.js"), "utf8");
  const uiCode = fs.readFileSync(path.join(LUMINA, "lumina-v3-ui.js"), "utf8");
  const storage = new Map();
  const makeEl = () => ({ id: "", hidden: false, innerHTML: "", textContent: "", querySelector: () => null, querySelectorAll: () => [], getContext: () => ({ scale() {}, fillRect() {}, beginPath() {}, arc() {}, fill() {}, moveTo() {}, lineTo() {}, stroke() {}, save() {}, restore() {}, setLineDash() {}, fillText() {} }) });
  const sandbox = {
    console, setTimeout, clearTimeout, AbortController, Date, Math, JSON, Number, String, Array, Object, Boolean, Promise, Error, isFinite, isNaN, parseInt, parseFloat,
    document: { head: { appendChild() {} }, body: { appendChild() {} }, createElement: makeEl, getElementById: () => null },
    localStorage: { getItem: (k) => storage.has(k) ? storage.get(k) : null, setItem: (k, v) => storage.set(k, String(v)), removeItem: (k) => storage.delete(k) },
    fetch: () => Promise.reject(new Error("offline")),
    toast: () => {}
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.window.location = { origin: "https://qymap.pages.dev", href: "https://qymap.pages.dev/__lumina__/index.html" };
  vm.createContext(sandbox);
  vm.runInContext(engineCode, sandbox);
  vm.runInContext(uiCode, sandbox);
  const UI = sandbox.window.LuminaV3UI;
  const st = UI.getState();
  st.open = true;
  st.startMin = 830;
  const spots = [
    { spotId: "M", name: "集合点", lng: 113.056, lat: 23.6818, tags: [], minStayMin: 0, costFen: 0, walkIntensity: "low" },
    { spotId: "S1", name: "江滨", lng: 113.060, lat: 23.686, tags: ["江景"], minStayMin: 45, costFen: 0, walkIntensity: "low" },
    { spotId: "S2", name: "咖啡", lng: 113.064, lat: 23.690, tags: ["咖啡"], minStayMin: 45, costFen: 2000, walkIntensity: "low" }
  ];
  const edges = {};
  for (const a of spots) for (const b of spots) edges[`${a.spotId}->${b.spotId}`] = { minutes: a.spotId === b.spotId ? 0 : 12 };
  st.customSnapshot = { spots, spotsById: Object.fromEntries(spots.map((s) => [s.spotId, s])), edges, meetingSpotId: "M", usingSampleFallback: false };
  st.members = [
    { id: "A", name: "A", text: "想拍江景" },
    { id: "B", name: "B", text: "想喝咖啡" },
    { id: "C", name: "C", text: "我四点要走" }
  ];
  UI.runParse();
  UI.runClarify();
  assert.equal(st.step, "decide");
  assert.ok(st.decision && st.decision.topQuestion && st.decision.topQuestion.member === "C");
  const activeQ = st.decision.topQuestion;
  const tripRef = { tripId: st.tripId, revision: st.routeRevision };

  const uplink = [];
  const watch = Watch.createSimulatedWatch({ tripRef, onSendToPhone: (m) => uplink.push(m) });
  watch.connect();
  const hub = Hub.createDeviceHub({ transport: watch.transport, trip: tripRef, boundMemberId: "C" });
  hub.bind(watch.deviceId, "C的手表");
  hub.push(P.TYPES.DIRECTED_QUESTION, {
    questionId: activeQ.id,
    prompt: activeQ.prompt,
    options: activeQ.options.map((o, i) => ({ optionId: "opt_" + i, label: o.label }))
  });
  const qMsg = watch.latest(P.TYPES.DIRECTED_QUESTION);

  // 1) 已读 ack 绝不改变路线或触发回答
  watch.markRead(qMsg.messageId);
  const ackMsg = uplink.find((m) => m.type === "ack");
  const ackRes = hub.submitWatchAnswerToPhone(ackMsg, { activeQuestion: activeQ, targetMemberId: "C", phoneConfirmed: true, onConfirmAnswer: (i) => UI.chooseOption(i) });
  assert.equal(ackRes.ok, true);
  assert.equal(ackRes.routeChanged, false);
  assert.equal(st.step, "decide", "已读回执绝不得改变行程决策状态");

  // 2) 非目标成员设备试图回答必须被拒绝
  hub.bindMember("B");
  watch.selectAnswer(qMsg.messageId, "opt_0");
  const ansMsg = uplink.find((m) => m.type === P.TYPES.ANSWER_SELECT);
  const wrongMemberRes = hub.submitWatchAnswerToPhone(ansMsg, { activeQuestion: activeQ, targetMemberId: "C", phoneConfirmed: true, onConfirmAnswer: (i) => UI.chooseOption(i) });
  assert.equal(wrongMemberRes.ok, false);
  assert.equal(wrongMemberRes.error.code, "permission_denied");

  // 3) 绑定回目标成员 C：未经手机确认（phoneConfirmed=false）时停在待确认态，不改正式路线
  hub.bindMember("C");
  const pendingRes = hub.submitWatchAnswerToPhone(ansMsg, { activeQuestion: activeQ, targetMemberId: "C", phoneConfirmed: false, onConfirmAnswer: (i) => UI.chooseOption(i) });
  assert.equal(pendingRes.ok, true);
  assert.equal(pendingRes.pendingPhoneConfirm, true);
  assert.equal(pendingRes.routeChanged, false);
  assert.equal(st.step, "decide");

  // 4) 手机确认（phoneConfirmed=true）→ 调用真实 UI.chooseOption(0)，正式进入 result 并算出真实路线！
  const confirmedRes = hub.submitWatchAnswerToPhone(ansMsg, { activeQuestion: activeQ, targetMemberId: "C", phoneConfirmed: true, onConfirmAnswer: (i) => UI.chooseOption(i) });
  assert.equal(confirmedRes.ok, true);
  assert.equal(confirmedRes.routeChanged, true);
  assert.equal(st.step, "result", "手表选项经手机确认后必须通过真实 chooseOption 推进到正式结果");
  assert.ok(st.finalRoute && st.finalRoute.status === "feasible");
});

if (failed > 0) {
  console.error(`\n[modules-rc2] 失败 ${failed} 项`);
  process.exit(1);
}
console.log("\n[modules-rc2] 全部 3 项通过");
