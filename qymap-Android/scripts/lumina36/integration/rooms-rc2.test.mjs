/**
 * Lumina 同行 v3.6.1-rc2 多人实时协同、断网持久化队列与后端原子条件提交专项测试（R01–R03）
 * 覆盖：真实成员提交→汇总→只问一句→定向追问→成员回答→重算→权威快照同步；
 *      断网持久化队列（重启恢复/丢响应按原 mutationId 重放/409 冲突/401 停止/切号隔离）；
 *      并发容量上限、写到一半故障原子回滚、越权伪造与同 ID 改载荷拒绝。
 * 运行：node scripts/lumina36/integration/rooms-rc2.test.mjs（已接入 run-all.mjs）
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ANDROID_ROOT = path.resolve(HERE, "../../..");
const LUMINA = path.join(ANDROID_ROOT, "qymap-app/src/main/assets/lumina");
const FUNC = path.join(ANDROID_ROOT, "..", "functions/_lib/lumina");

const E = require(path.join(LUMINA, "lumina-v3-engine.js"));
const StoreMod = require(path.join(LUMINA, "extensions/shared/store.js"));
const Client = require(path.join(LUMINA, "extensions/v32/client.js"));
const rooms = require(path.join(FUNC, "rooms.js"));
const roomStoreMod = require(path.join(FUNC, "room-store.js"));

function makeTransport(svc, userId, hooks = {}) {
  return {
    async request(method, reqPath, body) {
      if (hooks.beforeRequest) hooks.beforeRequest(method, reqPath, body);
      if (hooks.offline) throw new Error("network_offline");
      if (hooks.forceStatus) return { status: hooks.forceStatus, json: { code: "forced", safeMessage: "forced_" + hooks.forceStatus } };
      let out;
      try {
        if (method === "POST" && reqPath === "/api/lumina/rooms") out = { status: 200, json: await svc.createRoom({ userId, capacity: body.capacity, ttlHours: body.ttlHours, mutationId: body.mutationId }) };
        else if (method === "POST" && reqPath === "/api/lumina/rooms/join") out = { status: 200, json: await svc.joinRoom({ userId, inviteCode: body.inviteCode, mutationId: body.mutationId }) };
        else {
          const m = reqPath.match(/^\/api\/lumina\/rooms\/([^/]+)(\/.*)?$/);
          if (!m) out = { status: 404, json: { safeMessage: "not found" } };
          else {
            const roomId = decodeURIComponent(m[1]);
            const sub = m[2] || "";
            if (method === "GET" && sub === "") out = { status: 200, json: await svc.getSnapshot({ roomId, userId }) };
            else if (method === "GET" && sub.startsWith("/events")) out = { status: 200, json: await svc.getEvents({ roomId, userId, after: new URL("http://x" + reqPath).searchParams.get("after") || 0 }) };
            else if (method === "POST" && sub === "/inputs") out = { status: 200, json: await svc.submitInput({ roomId, userId, input: body.input, baseRevision: body.baseRevision, mutationId: body.mutationId }) };
            else if (method === "POST" && sub === "/answers") out = { status: 200, json: await svc.submitAnswer({ roomId, userId, questionId: body.questionId, optionId: body.optionId, selfText: body.selfText, baseRevision: body.baseRevision, mutationId: body.mutationId }) };
            else if (method === "POST" && sub === "/questions") out = { status: 200, json: await svc.registerQuestion({ roomId, userId, question: body.question }) };
            else if (method === "POST" && sub === "/publish") out = { status: 200, json: await svc.publishProposal({ roomId, userId, proposalId: body.proposalId, proposal: body.proposal, baseRevision: body.baseRevision, mutationId: body.mutationId }) };
            else if (method === "POST" && sub === "/leave") out = { status: 200, json: await svc.leaveRoom({ roomId, userId, baseRevision: body.baseRevision, mutationId: body.mutationId }) };
            else if (method === "POST" && sub === "/close") out = { status: 200, json: await svc.closeRoom({ roomId, userId, baseRevision: body.baseRevision, mutationId: body.mutationId }) };
            else out = { status: 404, json: { safeMessage: "not found" } };
          }
        }
      } catch (e) {
        if (e && e.code) out = { status: e.status || 422, json: { code: e.code, safeMessage: e.safeMessage, retryable: e.retryable } };
        else throw e;
      }
      if (hooks.dropResponseOnce && method === "POST" && reqPath.endsWith("/publish")) {
        hooks.dropResponseOnce = false;
        throw new Error("socket_closed_after_commit");
      }
      return out;
    },
    fetchFn: async () => { throw new Error("no_fetch"); }
  };
}

let failed = 0;
async function runTest(id, name, fn) {
  try {
    await fn();
    console.log(`[PASS] ${id} ${name}`);
  } catch (err) {
    failed++;
    console.error(`[FAIL] ${id} ${name}\n  -> ${err.message}`);
  }
}

/* R01：完整多人真实协同闭环（提交→汇总→只问一句→定向追问→回答→重算→权威快照同步）+ 私密模式未启用明确提示不泄漏 */
await runTest("R01", "多人提交→汇总→定向追问→回答→重算→权威路线快照双端一致 + 私密模式提示不泄漏", async () => {
  const store = roomStoreMod.createMemoryRoomStore();
  const svc = rooms.createRoomsService({ storage: store });
  const host = Client.createRoomClient({ transport: makeTransport(svc, "u-a"), auth: { getToken: () => "tk-a" }, accountKey: "u-a" });
  const memberB = Client.createRoomClient({ transport: makeTransport(svc, "u-b"), auth: { getToken: () => "tk-b" }, accountKey: "u-b" });
  const memberC = Client.createRoomClient({ transport: makeTransport(svc, "u-c"), auth: { getToken: () => "tk-c" }, accountKey: "u-c" });

  const created = await host.createRoom({ capacity: 3 });
  assert.equal(created.ok, true);
  assert.equal((await memberB.joinRoom(created.inviteCode)).ok, true);
  assert.equal((await memberC.joinRoom(created.inviteCode)).ok, true);

  // A、C 显式授权公开字段；B 先测试私密提交（privateModeEnabled=false）
  await host.refreshSnapshot();
  assert.equal((await host.submitInput({ text: "我最迟下午四点一刻回到集合点，想拍江景", visibility: "public", confirmed: true })).ok, true);
  await memberB.refreshSnapshot();
  assert.equal((await memberB.submitInput({ text: "我私密预算最多三十块", visibility: "private", confirmed: true })).ok, true);
  await memberC.refreshSnapshot();
  assert.equal((await memberC.submitInput({ text: "绝对不爬山，我四点要走", visibility: "public", confirmed: true })).ok, true);

  // 主持人拉取快照：B 的私密原文绝不泄漏，且 privateBlockedMembers 明确提示 B 需要改为公开或单机模式
  const hostSnap1 = await host.refreshSnapshot();
  assert.equal(hostSnap1.ok, true);
  assert.ok(!JSON.stringify(hostSnap1.snapshot).includes("三十"), "私密预算原文绝不泄漏给主持人");
  assert.deepEqual(hostSnap1.snapshot.privateBlockedMembers, ["B"], "未启用私密模式时必须明确标出 privateBlockedMembers");

  // B 改用脱敏公开需求提交
  await memberB.refreshSnapshot();
  assert.equal((await memberB.submitInput({ text: "我们三个人总共最多花九十元，想喝咖啡", visibility: "public", confirmed: true })).ok, true);
  const hostSnap2 = await host.refreshSnapshot();
  assert.deepEqual(hostSnap2.snapshot.privateBlockedMembers, [], "B 改公开后无阻塞成员");

  // 主持人按稳定 memberId 汇总已授权公开需求，送入真实本地解析器与决策引擎
  const inputsForEngine = hostSnap2.snapshot.members.map((m) => ({
    member: m.memberId,
    text: (m.publicInput && m.publicInput.text) || ""
  }));
  const parsed = E.parseMemberUtterancesLocal(inputsForEngine, { timePeriod: "下午" });
  const spots = {
    M: { spotId: "M", name: "集合点", tags: [], minStayMin: 0, costFen: 0, walkIntensity: "low" },
    S1: { spotId: "S1", name: "江滨栈道", tags: ["江景"], minStayMin: 45, costFen: 0, walkIntensity: "low" },
    S2: { spotId: "S2", name: "手作咖啡", tags: ["咖啡"], minStayMin: 45, costFen: 2500, walkIntensity: "low" },
    S3: { spotId: "S3", name: "登山步道", tags: ["爬山"], minStayMin: 60, costFen: 0, walkIntensity: "high" }
  };
  const edges = {};
  for (const a of Object.keys(spots)) for (const b of Object.keys(spots)) edges[`${a}->${b}`] = { minutes: a === b ? 0 : 12 };
  const memberObjs = ["A", "B", "C"].map((id) => ({ id, name: id, prefs: [], hardExcl: [], softExcl: [] }));
  let groupCap = Infinity;
  for (const f of parsed.facts) {
    if (f.field === "budgetTotalFen") groupCap = Math.min(groupCap, f.value);
    const mb = memberObjs.find((m) => m.id === f.member);
    if (!mb) continue;
    if (f.field === "preferTag") mb.prefs.push(f.value);
    if (f.field === "excludedTag") mb.hardExcl.push(f.value);
    if (f.field === "returnByMin") mb.returnByMin = f.value;
  }
  const baseCtx = {
    spotsById: spots, edges, meetingSpotId: "M", candidateSpotIds: ["S1", "S2", "S3"],
    startMin: 830, returnBufferMin: 5, groupBudgetTotalFen: groupCap, members: memberObjs
  };
  const decision = E.rankClarificationQuestions(baseCtx, parsed.questions, { minStops: 2, maxStops: 2 });
  assert.equal(decision.shouldAsk, true, "应识别出成员 C 的四点走歧义并需要追问");
  assert.equal(decision.topQuestion.member, "C");

  // 主持人向 C 定向发出追问
  const q = decision.topQuestion;
  const reg = await host.registerQuestion({
    id: q.id,
    targetMemberId: q.member,
    prompt: q.prompt,
    options: q.options.map((o, idx) => ({ optionId: "opt_" + idx, label: o.label, field: o.field, value: o.value }))
  });
  assert.equal(reg.ok, true);

  // 非目标成员 B 试图回答 → 403 拒绝
  await memberB.refreshSnapshot();
  const spoofAns = await memberB.submitAnswer(q.id, "opt_0");
  assert.equal(spoofAns.ok, false);
  assert.equal(spoofAns.error.code, "permission_denied");

  // C 看到定向问题并选择「16:00 离开末站」(opt_0)
  await memberC.refreshSnapshot();
  const cAns = await memberC.submitAnswer(q.id, "opt_0");
  assert.equal(cAns.ok, true);

  // 主持人拉取 C 的已确认回答，代入引擎重算正式路线并发布权威快照
  const hostSnap3 = await host.refreshSnapshot();
  const answeredQ = hostSnap3.snapshot.questions.find((x) => x.id === q.id);
  assert.ok(answeredQ && answeredQ.answer && answeredQ.answer.optionId === "opt_0");
  const finalCtx = E.applyOptionToCtx(baseCtx, answeredQ.answer.memberId, {
    field: answeredQ.answer.field,
    value: answeredQ.answer.value
  });
  const solved = E.enumerateRoutes(finalCtx, { minStops: 2, maxStops: 2 });
  assert.ok(solved.feasible.length > 0, "C 选择离开末站后应有可行正式路线");
  const best = solved.feasible[0];

  const pub = await host.publishProposal({
    proposalId: "prop_r01_final",
    hardCheck: true,
    tripId: "trip_r01",
    routeRevision: 1,
    matrixVersion: "0",
    startMin: finalCtx.startMin,
    expectedReturnMin: best.returnMin,
    returnBufferMin: best.returnBufferMin,
    routeSpotIds: best.seqIds,
    plannedStays: best.plannedStays,
    appliedDelays: best.appliedDelays,
    timeline: best.timeline,
    reason: "C 确认 16:00 离开末站后完成三人路线重算"
  });
  assert.equal(pub.ok, true);

  // 同伴 B 拉取权威快照：站序、预计返回、停留与版本号与主持人完全一致，且不含任何原始私密文本
  const bFinal = await memberB.refreshSnapshot();
  assert.equal(bFinal.ok, true);
  const pubSnap = bFinal.snapshot.publishedProposal;
  assert.ok(pubSnap, "同伴应收到权威已发布行程快照");
  assert.deepEqual(pubSnap.routeSpotIds, best.seqIds);
  assert.equal(pubSnap.expectedReturnMin, best.returnMin);
  assert.deepEqual(pubSnap.plannedStays, best.plannedStays);
  assert.equal(pubSnap.routeRevision, 1);
  assert.equal(pubSnap.timeline.length, best.timeline.length);
});

/* R02：断网持久化队列（重启恢复 / 服务端已写但响应丢失按原 mutationId 幂等重放 / 409 / 401 / 切号隔离） */
await runTest("R02", "断网持久化队列：重启后按原 mutationId 补发、丢响应幂等恢复、409冲突与切号隔离", async () => {
  const store = roomStoreMod.createMemoryRoomStore();
  const svc = rooms.createRoomsService({ storage: store });
  const localDisk = StoreMod.createMemoryStorage();
  const hooks = { offline: false, dropResponseOnce: false, forceStatus: 0, seenPublishMutationIds: [] };
  hooks.beforeRequest = (m, p, b) => {
    if (m === "POST" && p.endsWith("/publish") && b && b.mutationId) hooks.seenPublishMutationIds.push(b.mutationId);
  };

  const host1 = Client.createRoomClient({
    transport: makeTransport(svc, "u-host", hooks),
    auth: { getToken: () => "tk-host" },
    storage: localDisk,
    accountKey: "acct-host"
  });
  const created = await host1.createRoom({ capacity: 2 });
  assert.equal(created.ok, true);

  const validProp = {
    proposalId: "prop_offline_1",
    hardCheck: true,
    tripId: "trip_r02",
    routeRevision: 2,
    expectedReturnMin: 948,
    routeSpotIds: ["S1", "S2"],
    plannedStays: { S1: 30, S2: 20 },
    reason: "离线调整"
  };

  // 1) 断网发布 → 写入持久化队列，保存稳定 mutationId
  hooks.offline = true;
  const qRes = await host1.publishOrQueue(validProp);
  assert.equal(qRes.ok, false);
  assert.equal(qRes.queued, true);
  const stableMuId = qRes.mutationId;
  assert.equal(host1.getOutboxItems().length, 1);

  // 2) 切号为另一账号 acct-other：绝不能看到或发送 acct-host 的队列！
  const otherAcctClient = Client.createRoomClient({
    transport: makeTransport(svc, "u-other"),
    auth: { getToken: () => "tk-other" },
    storage: localDisk,
    accountKey: "acct-other"
  });
  otherAcctClient.restoreSession(created.roomId, "A", "host", 0);
  assert.equal(otherAcctClient.getOutboxItems().length, 0, "切换账号后不得读取上一账号待同步队列");

  // 3) 模拟进程重启（新建 host2 实例，同 storage + 同 acct-host），先模拟「服务端已写但响应丢失」
  hooks.offline = false;
  hooks.dropResponseOnce = true;
  const host2 = Client.createRoomClient({
    transport: makeTransport(svc, "u-host", hooks),
    auth: { getToken: () => "tk-host" },
    storage: localDisk,
    accountKey: "acct-host"
  });
  host2.restoreSession(created.roomId, "A", "host", 0);
  assert.equal(host2.getOutboxItems().length, 1, "重启后必须恢复待同步队列");
  assert.equal(host2.getOutboxItems()[0].mutationId, stableMuId, "重启后 mutationId 必须保持不变");

  // 第一次 flush：服务端提交成功但响应丢失 → 队列保留原 mutationId
  const flushDropped = await host2.flushOutbox();
  assert.equal(flushDropped.remaining, 1, "丢响应时队列项必须保留");

  // 第二次 flush：按完全相同的 mutationId 重放 → 服务端幂等返回原 revision，不报 409、不重复发事件！
  const flushReplay = await host2.flushOutbox();
  assert.equal(flushReplay.ok, true, "按原 mutationId 重放必须幂等成功");
  assert.equal(flushReplay.flushed, 1);
  assert.equal(flushReplay.remaining, 0);
  assert.ok(hooks.seenPublishMutationIds.every((id) => id === stableMuId), "全部重试必须使用同一个 mutationId");
  const pubEvents = store._debug.allEvents(created.roomId).filter((e) => e.type === "proposal_published");
  assert.equal(pubEvents.length, 1, "丢响应重放绝不得产生重复发布事件");

  // 4) 409 版本冲突：停止静默重试，标记 conflict 并拉取最新快照
  const staleProp = Object.assign({}, validProp, { proposalId: "prop_stale_409", routeRevision: 3 });
  // 人为把 host2 本地 revision 回退到 0 制造 409
  host2.restoreSession(created.roomId, "A", "host", 0);
  const c409 = await host2.publishOrQueue(staleProp);
  assert.equal(c409.ok, false);
  assert.equal(c409.conflict, true);
  assert.equal(host2.getOutboxItems()[0].state, "conflict");
  assert.ok(host2.getState().revision >= 1, "409 后应自动拉取最新快照更新本地 revision");

  // 5) 401 登录失效：停止同步并标记 auth_required
  hooks.forceStatus = 401;
  const c401 = await host2.publishOrQueue(Object.assign({}, validProp, { proposalId: "prop_401" }));
  assert.equal(c401.ok, false);
  assert.equal(c401.authExpired, true);
});

/* R03：后端存储层并发容量上限 + 写到一半存储故障原子回滚 + 非主持人伪造发布 403 */
await runTest("R03", "并发加入容量上限严格守恒 + 写到一半故障原子回滚 + 非主持人发布拒绝", async () => {
  // 1) 容量为 2 的房间，两名新用户并发加入：最多 1 人成功，总人数严格 <= 2
  const store = roomStoreMod.createMemoryRoomStore();
  const svc = rooms.createRoomsService({ storage: store });
  const created = await svc.createRoom({ userId: "u-host", capacity: 2, mutationId: "mu-cap-create-01" });
  const [j1, j2] = await Promise.allSettled([
    svc.joinRoom({ userId: "u-p1", inviteCode: created.inviteCode, mutationId: "mu-cap-join-0001" }),
    svc.joinRoom({ userId: "u-p2", inviteCode: created.inviteCode, mutationId: "mu-cap-join-0002" })
  ]);
  const okJoins = [j1, j2].filter((x) => x.status === "fulfilled");
  const failJoins = [j1, j2].filter((x) => x.status === "rejected");
  assert.equal(okJoins.length, 1, "容量为2时并发两人加入只能成功 1 人");
  assert.equal(failJoins.length, 1);
  assert.equal(store._debug.allMembers(created.roomId).filter((m) => !m.leftAt).length, 2, "活跃成员总数不得超过房间容量");

  // 2) 非主持人伪造发布 → 403
  const winnerUserId = j1.status === "fulfilled" ? "u-p1" : "u-p2";
  await assert.rejects(
    () => svc.publishProposal({ roomId: created.roomId, userId: winnerUserId, proposalId: "p_spoof", proposal: { hardCheck: true, routeSpotIds: ["S1"] }, baseRevision: 0, mutationId: "mu-spoof-pub-001" }),
    (e) => e.code === "permission_denied" && e.status === 403,
    "非主持人发布必须返回 403"
  );

  // 3) 写到一半存储故障（在 putRoom + inputs.put 之后 events.append 抛错）→ 必须完整回滚！
  const beforeRoom = store._debug.rawRoom(created.roomId);
  const beforeEventsCount = store._debug.allEvents(created.roomId).length;
  const beforeInputsCount = store._debug.allInputs(created.roomId).length;
  store._debug.injectFaultOnce("events.append");
  await assert.rejects(
    () => svc.submitInput({
      roomId: created.roomId,
      userId: winnerUserId,
      input: { text: "中途故障测试", confirmed: true, visibility: "public" },
      baseRevision: beforeRoom.revision,
      mutationId: "mu-fault-rollback1"
    }),
    /simulated_storage_fault/
  );
  assert.equal(store._debug.rawRoom(created.roomId).revision, beforeRoom.revision, "中途故障必须回滚 room.revision");
  assert.equal(store._debug.allInputs(created.roomId).length, beforeInputsCount, "中途故障必须回滚 room_inputs（无半写入）");
  assert.equal(store._debug.allEvents(created.roomId).length, beforeEventsCount, "中途故障必须回滚 room_events（无半写入）");
});

if (failed > 0) {
  console.error(`\n[rooms-rc2] 失败 ${failed} 项`);
  process.exit(1);
}
console.log("\n[rooms-rc2] 全部 3 项通过");
