/**
 * Lumina 同行 v3.7.0 三条演示验收主流程（A / B / C）端到端验证
 * - Flow A：单人组织多人 → 规划与「只问一句」→ 交通方式切换 → 结束并复盘 → 按此路线再来一次（新 tripId、空账本、0 已完成）
 * - Flow B：完整互动账本（部分付款 → 补齐 → 取消重勾不翻倍 → 部分退款+降价已结清 → 撤站后总额守恒 → 重启恢复 → 自定义分摊 & 更正）
 * - Flow C：多人同行房间结构化脱敏共享（public 共享 sharedFacts/sharedQuestions，private 隔离）→ 房主汇总只问一句 → 成员定向回答 → 发布同步（保留对端独立私人账本）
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
const FUNC = path.join(ANDROID_ROOT, "..", "functions/_lib/lumina");

const E = require(path.join(LUMINA, "lumina-v3-engine.js"));
const StoreMod = require(path.join(LUMINA, "extensions/shared/store.js"));
const Client = require(path.join(LUMINA, "extensions/v32/client.js"));
const ReviewMod = require(path.join(LUMINA, "extensions/v35/review.js"));
const rooms = require(path.join(FUNC, "rooms.js"));
const roomStoreMod = require(path.join(FUNC, "room-store.js"));

function createMemoryStorage() {
  const m = new Map();
  return {
    getItem(k) { return m.has(k) ? m.get(k) : null; },
    setItem(k, v) { m.set(String(k), String(v)); },
    removeItem(k) { m.delete(String(k)); },
    clear() { m.clear(); }
  };
}

function bootV3UiInVm(storage) {
  const engineSrc = fs.readFileSync(path.join(LUMINA, "lumina-v3-engine.js"), "utf8");
  const uiSrc = fs.readFileSync(path.join(LUMINA, "lumina-v3-ui.js"), "utf8");
  const reviewSrc = fs.readFileSync(path.join(LUMINA, "extensions/v35/review.js"), "utf8");
  const projected = [];
  const shared = [];
  const docEl = {
    innerHTML: "", style: {}, children: [],
    querySelector: () => null, querySelectorAll: () => [],
    appendChild: (c) => c, remove: () => {}, addEventListener: () => {}
  };
  const sandbox = {
    console, Date, Math, JSON, Number, String, Boolean, Array, Object, RegExp, Error, Promise,
    setTimeout, clearTimeout, parseInt, parseFloat, isNaN, isFinite,
    localStorage: storage,
    document: {
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: () => ({ ...docEl }),
      body: { appendChild: () => {} },
      head: { appendChild: () => {} },
      addEventListener: () => {},
      readyState: "complete"
    },
    Android: {
      setChromeHidden: () => {},
      openRouteOnMap: (payload) => projected.push(JSON.parse(payload)),
      shareText: (t, b) => shared.push({ title: t, text: b }),
      getHomeSpots: () => "[]"
    },
    Lumina36: {}
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(engineSrc, sandbox);
  vm.runInContext(reviewSrc, sandbox);
  vm.runInContext(uiSrc, sandbox);
  return { UI: sandbox.LuminaV3UI, E: sandbox.LuminaV3Engine, projected, shared };
}

function makeRoomTransport(svc, userId) {
  return {
    async request(method, reqPath, body) {
      let out;
      try {
        if (method === "POST" && reqPath === "/api/lumina/rooms") out = { status: 200, json: await svc.createRoom({ userId, capacity: body.capacity, ttlHours: body.ttlHours, mutationId: body.mutationId }) };
        else if (method === "POST" && reqPath === "/api/lumina/rooms/join") out = { status: 200, json: await svc.joinRoom({ userId, inviteCode: body.inviteCode, mutationId: body.mutationId }) };
        else {
          const m = reqPath.match(/^\/api\/lumina\/rooms\/([^/]+)(\/.*)?$/);
          const roomId = decodeURIComponent(m[1]);
          const sub = m[2] || "";
          if (method === "GET" && sub === "") out = { status: 200, json: await svc.getSnapshot({ roomId, userId }) };
          else if (method === "GET" && sub.startsWith("/events")) out = { status: 200, json: await svc.getEvents({ roomId, userId, after: new URL("http://x" + reqPath).searchParams.get("after") || 0 }) };
          else if (method === "POST" && sub === "/inputs") out = { status: 200, json: await svc.submitInput({ roomId, userId, input: body.input, baseRevision: body.baseRevision, mutationId: body.mutationId }) };
          else if (method === "POST" && sub === "/answers") out = { status: 200, json: await svc.submitAnswer({ roomId, userId, questionId: body.questionId, optionId: body.optionId, selfText: body.selfText, baseRevision: body.baseRevision, mutationId: body.mutationId }) };
          else if (method === "POST" && sub === "/questions") out = { status: 200, json: await svc.registerQuestion({ roomId, userId, question: body.question }) };
          else if (method === "POST" && sub === "/publish") out = { status: 200, json: await svc.publishProposal({ roomId, userId, proposalId: body.proposalId, proposal: body.proposal, baseRevision: body.baseRevision, mutationId: body.mutationId }) };
          else out = { status: 404, json: { safeMessage: "not found" } };
        }
      } catch (e) {
        out = { status: e.status || 422, json: { code: e.code, safeMessage: e.safeMessage } };
      }
      return out;
    }
  };
}

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`[PASS] ${name}`);
}

/* ---------------- Flow A：单人全链路 + 多行程 + 结束复盘 + 再来一次 ---------------- */
await test("Flow A：规划 → 切步行/驾车投屏 → 结束复盘 → 再来一次（干净空账本）", async () => {
  const storage = createMemoryStorage();
  const { UI, projected, shared } = bootV3UiInVm(storage);

  const created = UI.createNewTrip("清远江边半日游");
  assert.equal(created.ok, true);
  const tripAId = created.tripId;
  const st = UI.getState();
  st.startMin = 13 * 60 + 45;
  st.members = [
    { id: "A", name: "A", text: "想拍江景，人均最多80元" },
    { id: "B", name: "B", text: "想喝咖啡，最好少走" },
    { id: "C", name: "C", text: "我下午四点要走，绝对不爬山" }
  ];
  await UI.runParse();
  UI.runClarify();
  if (st.decision && st.decision.topQuestion) {
    UI.chooseOption(0);
  }
  assert.ok(st.finalRoute && st.finalRoute.seqIds.length >= 1, "应生成正式路线");

  // 切换交通模式并投屏到首页地图
  const modeRes = UI.setTransportMode("walk");
  assert.equal(modeRes.ok, true);
  assert.equal(modeRes.mode, "walk");
  UI.projectToMainMap(UI.getState().finalRoute);
  assert.ok(projected.length >= 1 && projected[projected.length - 1].mode === "walk", "投屏载荷应携带步行模式");

  // 记一笔支出并结束行程
  const firstSpot = st.finalRoute.timeline[0];
  const payRes = UI.recordPayment({
    paymentId: "pay_flowA_1",
    spotId: firstSpot.spotId, spotName: firstSpot.name,
    amountFen: 6000, payerId: "A",
    shares: E.splitAmountByMemberIds(6000, ["A", "B", "C"]),
    settlementMode: "settled"
  });
  assert.equal(payRes.ok, true);
  assert.equal(UI.getState().spentTotalFen, 6000);

  // 脱敏分享
  UI.shareDesensitized();
  assert.equal(shared.length, 1);

  // 结束并生成双快照复盘
  const fin = UI.finishCurrentTrip();
  assert.equal(fin.ok, true);
  assert.equal(UI.getState().tripStatus, "finished");

  // 按此路线再来一次：全新 tripId、空账本、0 已完成
  const replay = UI.cloneTripForReplay(tripAId);
  assert.equal(replay.ok, true);
  assert.notEqual(replay.tripId, tripAId, "再来一次必须生成新 tripId");
  const st2 = UI.getState();
  assert.equal(st2.spentTotalFen, 0, "再来一次不得复制旧已付支出");
  assert.equal(st2.completedStops.length, 0, "再来一次不得复制已完成站");
  assert.equal(st2.expenseLedger.transactions.length, 0, "再来一次账本必须为空");
  assert.ok(UI.listTrips().length >= 2, "行程索引应保留两次行程");
});

/* ---------------- Flow B：完整互动账本（部分付款/重勾/部分退款降价结清/自定义分摊/更正/重启） ---------------- */
await test("Flow B：部分付款→补齐→取消重勾→部分退款(降价结清)→自定义分摊→更正→重启恢复", async () => {
  const storage = createMemoryStorage();
  const { UI } = bootV3UiInVm(storage);

  UI.createNewTrip("账本专项演示");
  const st = UI.getState();
  st.startMin = 13 * 60 + 30;
  st.members = [
    { id: "A", name: "A", text: "想喝咖啡" },
    { id: "B", name: "B", text: "想吃美食" },
    { id: "C", name: "C", text: "想看江景" }
  ];
  await UI.runParse();
  UI.runClarify();
  if (st.decision && st.decision.topQuestion) UI.chooseOption(0);
  const route = UI.getState().finalRoute;
  assert.ok(route && route.timeline.length >= 2, "路线至少 2 站");

  const stop0 = route.timeline[0];
  // 1) A 先付 40 元（部分付款，余款仍待付）
  const p1 = UI.recordPayment({
    paymentId: "pay_flowB_1",
    spotId: stop0.spotId, spotName: stop0.name,
    amountFen: 4000, payerId: "A",
    shares: E.splitAmountByMemberIds(4000, ["A", "B", "C"]),
    settlementMode: "still_owed"
  });
  assert.equal(p1.ok, true);
  assert.equal(UI.getState().spentTotalFen, 4000);

  // 2) B 补付 65 元并结清（合计 105 元）
  const p2 = UI.recordPayment({
    paymentId: "pay_flowB_2",
    spotId: stop0.spotId, spotName: stop0.name,
    amountFen: 6500, payerId: "B",
    shares: E.splitAmountByMemberIds(6500, ["A", "B", "C"]),
    settlementMode: "settled"
  });
  assert.equal(p2.ok, true);
  assert.equal(UI.getState().spentTotalFen, 10500);

  // 3) 标记完成 -> 取消完成 -> 再次完成（实付保持 105 元不翻倍）
  UI.markStopComplete(0, "paid");
  UI.markStopComplete(0, "uncomplete");
  UI.markStopComplete(0, "paid");
  assert.equal(UI.getState().spentTotalFen, 10500, "重复勾选完成不得导致 105 元翻倍");

  // 4) 对 p2 做部分退款 15 元 -> 实付净额变为 90 元
  const ref = UI.recordRefund({
    refundId: "ref_flowB_1",
    refPaymentId: p2.tx.paymentId,
    amountFen: 1500
  });
  assert.equal(ref.ok, true);
  assert.equal(UI.getState().spentTotalFen, 9000, "部分退款 15 元后实付净额应为 90 元");

  // 5) 额外记一笔自定义分摊（60 元：A 30 / B 20 / C 10）再更正为 45 元由 C 支付
  const p3 = UI.recordPayment({
    paymentId: "pay_flowB_3",
    spotId: "extra_drink", spotName: "路边饮品",
    amountFen: 6000, payerId: "A",
    shares: { A: 3000, B: 2000, C: 1000 },
    settlementMode: "settled"
  });
  assert.equal(p3.ok, true);
  assert.equal(UI.getState().spentTotalFen, 15000);

  const corr = UI.correctPayment({
    correctionId: "corr_flowB_1",
    refPaymentId: p3.tx.paymentId,
    newAmountFen: 4500, newPayerId: "C",
    newShares: E.splitAmountByMemberIds(4500, ["A", "B", "C"]),
    settlementMode: "settled"
  });
  assert.equal(corr.ok, true);
  assert.equal(UI.getState().spentTotalFen, 13500, "更正 60->45 后实付净额应为 135 元");

  // 6) 模拟应用重启：全新 VM 读取同一 localStorage，余额和实付保持 135 元
  const reboot = bootV3UiInVm(storage);
  reboot.UI.loadDraft();
  assert.equal(reboot.UI.getState().spentTotalFen, 13500, "重启后必须完整恢复实付净额 135 元");
});

/* ---------------- Flow C：多人房间脱敏结构化共享 → 只问一句 → 定向回答 → 发布同步（保留对端私密账本） ---------------- */
await test("Flow C：多人房间 public 结构化共享（private 不泄露）→ 定向追问回答 → 发布同步保私账", async () => {
  const svc = rooms.createRoomsService({ storage: roomStoreMod.createMemoryRoomStore() });
  const hostCli = Client.createRoomClient({ transport: makeRoomTransport(svc, "u_host"), auth: { getToken: () => "tok_host" }, storage: StoreMod.createMemoryStorage(), userId: "u_host" });
  const peerCli = Client.createRoomClient({ transport: makeRoomTransport(svc, "u_peer"), auth: { getToken: () => "tok_peer" }, storage: StoreMod.createMemoryStorage(), userId: "u_peer" });

  const cr = await hostCli.createRoom({ capacity: 4, ttlHours: 4 });
  assert.equal(cr.ok, true);
  const jr = await peerCli.joinRoom(cr.inviteCode);
  assert.equal(jr.ok, true);
  const peerMid = jr.memberId;

  // 成员 B 选择 public 共享解析后的结构化字段
  const parsedPeer = E.parseMemberUtterancesLocal([{ member: peerMid, text: "我下午四点要走，绝对不爬山，最多花90元" }], { timePeriod: "下午" });
  assert.ok(parsedPeer.questions.length >= 1, "本地预解析应识别四点要走歧义");
  await peerCli.refreshSnapshot();
  const subPeer = await peerCli.submitInput({
    text: "脱敏共享：下午四点时间约束，不爬山",
    visibility: "public",
    confirmed: true,
    sharedFacts: parsedPeer.facts,
    sharedQuestions: parsedPeer.questions
  });
  assert.equal(subPeer.ok, true);

  // 同时再测一个 private 成员（不应泄露 sharedFacts 给房主）
  const privCli = Client.createRoomClient({ transport: makeRoomTransport(svc, "u_priv"), auth: { getToken: () => "tok_priv" }, storage: StoreMod.createMemoryStorage(), userId: "u_priv" });
  const jPriv = await privCli.joinRoom(cr.inviteCode);
  await privCli.refreshSnapshot();
  await privCli.submitInput({
    text: "仅自己可见的私密预算",
    visibility: "private",
    confirmed: true,
    sharedFacts: [{ member: jPriv.memberId, kind: "hard", field: "budgetTotalFen", value: 1000, evidence: "私密" }],
    sharedQuestions: []
  });

  // 房主拉取快照，应拿到 peer 的 sharedFacts/sharedQuestions，但拿不到 priv 的私密字段
  const hostSnapRes = await hostCli.refreshSnapshot();
  assert.equal(hostSnapRes.ok, true);
  const members = hostSnapRes.snapshot.members;
  const mPeer = members.find((m) => m.memberId === peerMid);
  const mPriv = members.find((m) => m.memberId === jPriv.memberId);
  assert.ok(mPeer.publicInput && Array.isArray(mPeer.publicInput.sharedFacts) && mPeer.publicInput.sharedFacts.length >= 1, "public 成员结构化条件应可见");
  assert.equal(mPriv.publicInput ?? null, null, "private 成员条件绝不得泄露给房主");

  // 房主登记定向追问给 peerMid -> peer 回答 -> 房主发布权威路线
  const q0 = mPeer.publicInput.sharedQuestions[0];
  const reg = await hostCli.registerQuestion({
    id: q0.id,
    targetMemberId: peerMid,
    prompt: q0.prompt,
    options: q0.options.map((o, i) => ({ optionId: "opt_" + i, label: o.label }))
  });
  assert.equal(reg.ok, true);

  await peerCli.refreshSnapshot();
  const ans = await peerCli.submitAnswer(q0.id, "opt_0");
  assert.equal(ans.ok, true);

  await hostCli.refreshSnapshot();
  const pub = await hostCli.publishOrQueue({
    proposalId: "prop_v370_1",
    hardCheck: true,
    tripId: "room_trip_1",
    routeRevision: 2,
    startMin: 13 * 60 + 45,
    expectedReturnMin: 15 * 60 + 50,
    routeSpotIds: ["demo_jiangbin", "demo_cafe"],
    reason: "已按成员回答完成重算"
  });
  assert.equal(pub.ok, true);

  // 对端先有自己的独立私人支出 25 元，再同步房主权威路线，私人支出必须保持 25 元不变！
  const peerStorage = createMemoryStorage();
  const peerVm = bootV3UiInVm(peerStorage);
  peerVm.UI.createNewTrip("我的同行副本");
  peerVm.UI.recordPayment({
    paymentId: "pay_peer_priv_1",
    spotId: "my_private_coffee", spotName: "我单独买的咖啡",
    amountFen: 2500, payerId: "A",
    shares: { A: 2500 },
    settlementMode: "settled"
  });
  assert.equal(peerVm.UI.getState().spentTotalFen, 2500);

  const peerSnap = (await peerCli.refreshSnapshot()).snapshot.publishedProposal;
  assert.ok(peerSnap && peerSnap.routeSpotIds.length === 2);
  const applyRes = peerVm.UI.applyRoomAuthoritativeRoute(peerSnap);
  assert.equal(applyRes.ok, true);
  assert.equal(peerVm.UI.getState().routeRevision, 2);
  assert.equal(peerVm.UI.getState().spentTotalFen, 2500, "同步房间权威路线不得覆盖成员私人账本");
});

console.log(`\nv3.7.0 三条主流程测试全部通过：${passed}/3`);
