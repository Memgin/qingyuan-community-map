/**
 * v3.2 同行房间测试（用例 32A / 32B / 32C + 离线草稿 + 游标）
 * 模拟两个独立客户端与第三位成员，共用同一服务处理器（MemoryRoomStore）。
 * 运行：node scripts/lumina36/v32/rooms.test.mjs（或经 run-all.mjs）
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const ANDROID_ROOT = path.join(here, "../../..");
const LUMINA = path.join(ANDROID_ROOT, "qymap-app/src/main/assets/lumina/extensions");
const FUNC = path.join(ANDROID_ROOT, "..", "functions/_lib/lumina");

const rooms = require(path.join(FUNC, "rooms.js"));
const storeMod = require(path.join(FUNC, "room-store.js"));
const Client = require(path.join(LUMINA, "v32/client.js"));
const Sync = require(path.join(LUMINA, "v32/sync.js"));
const View = require(path.join(LUMINA, "v32/room-view.js"));

const results = [];
function record(id, name, pass, detail) {
  results.push({ id, name, status: pass ? "PASS" : "FAIL", detail: detail || "" });
  console.log(`[${pass ? "PASS" : "FAIL"}] ${id} ${name}${detail ? " — " + detail : ""}`);
}

/* ---------------- 测试服务台：同一处理器 + 内存存储 ---------------- */
function makeService() {
  const store = storeMod.createMemoryRoomStore();
  const svc = rooms.createRoomsService({ storage: store, now: () => new Date().toISOString(), rng: Math.random });
  return { store, svc };
}

/** 把服务包成 HTTP 风格 transport（复用 api.js 的错误→状态码映射语义） */
function makeTransport(svc, userId) {
  async function handle(method, path, body) {
    try {
      if (method === "POST" && path === "/api/lumina/rooms") return { status: 200, json: await svc.createRoom({ userId, capacity: body.capacity, ttlHours: body.ttlHours, mutationId: body.mutationId }) };
      if (method === "POST" && path === "/api/lumina/rooms/join") return { status: 200, json: await svc.joinRoom({ userId, inviteCode: body.inviteCode, mutationId: body.mutationId }) };
      const m = path.match(/^\/api\/lumina\/rooms\/([^/]+)(\/.*)?$/);
      if (!m) return { status: 404, json: { safeMessage: "not found" } };
      const roomId = decodeURIComponent(m[1]);
      const sub = m[2] || "";
      if (method === "GET" && sub === "") return { status: 200, json: await svc.getSnapshot({ roomId, userId }) };
      if (method === "GET" && sub.startsWith("/events")) return { status: 200, json: await svc.getEvents({ roomId, userId, after: new URL("http://x" + path).searchParams.get("after") || 0 }) };
      if (method === "POST" && sub === "/inputs") return { status: 200, json: await svc.submitInput({ roomId, userId, input: body.input, baseRevision: body.baseRevision, mutationId: body.mutationId }) };
      if (method === "POST" && sub === "/answers") return { status: 200, json: await svc.submitAnswer({ roomId, userId, questionId: body.questionId, optionId: body.optionId, selfText: body.selfText, baseRevision: body.baseRevision, mutationId: body.mutationId }) };
      if (method === "POST" && sub === "/questions") return { status: 200, json: await svc.registerQuestion({ roomId, userId, question: body.question }) };
      if (method === "POST" && sub === "/publish") return { status: 200, json: await svc.publishProposal({ roomId, userId, proposalId: body.proposalId, proposal: body.proposal, baseRevision: body.baseRevision, mutationId: body.mutationId }) };
      if (method === "POST" && sub === "/leave") return { status: 200, json: await svc.leaveRoom({ roomId, userId, baseRevision: body.baseRevision, mutationId: body.mutationId }) };
      if (method === "POST" && sub === "/close") return { status: 200, json: await svc.closeRoom({ roomId, userId, baseRevision: body.baseRevision, mutationId: body.mutationId }) };
      return { status: 404, json: { safeMessage: "not found" } };
    } catch (e) {
      if (e && e.code) return { status: e.status || 422, json: { code: e.code, safeMessage: e.safeMessage, retryable: e.retryable } };
      throw e;
    }
  }
  return {
    request: handle,
    fetchFn: async () => { throw new Error("no-network-in-test"); }
  };
}

function makeClient(svc, userId, opts) {
  return Client.createRoomClient({
    transport: makeTransport(svc, userId),
    auth: { getToken: () => "token-" + userId },
    storage: opts && opts.storage || null,
    tripId: opts && opts.tripId || "trip_default"
  });
}

/* ---------------- 32A：三客户端、私密预算、定向问题 ---------------- */
{
  const { svc, store } = makeService();
  const host = makeClient(svc, "user-host");
  const b = makeClient(svc, "user-b");
  const c = makeClient(svc, "user-c");

  const created = await host.createRoom({ capacity: 4 });
  assert.ok(created.ok, "建房成功");
  const joinedB = await b.joinRoom(created.inviteCode);
  const joinedC = await c.joinRoom(created.inviteCode);
  assert.ok(joinedB.ok && joinedC.ok, "B/C 加入成功");
  assert.notEqual(joinedB.memberId, joinedC.memberId, "成员代号唯一");

  // B 提交私密预算（visibility=private）
  const submitted = await b.submitInput({ text: "我私人预算最多三十元", visibility: "private", confirmed: true });
  assert.ok(submitted.ok, "B 私密输入保存成功");

  // 主持人快照不得包含 B 的原文
  const hostSnap = await host.refreshSnapshot();
  assert.ok(hostSnap.ok, "主持人快照获取成功");
  const hostStr = JSON.stringify(hostSnap.snapshot);
  assert.ok(!hostStr.includes("三十"), "主持人快照无 B 私密原文");
  const bHasInput = hostSnap.snapshot.members.find((m) => m.memberId === joinedB.memberId);
  assert.equal(bHasInput.hasInput, true, "仅显示他人已提交状态");

  // 事件流（主持人视角）也不含私密原文
  const evs = await svc.getEvents({ roomId: host.getState().roomId, userId: "user-host", after: 0 });
  const evStr = JSON.stringify(evs);
  assert.ok(!evStr.includes("三十"), "公共事件无私密字段（32A 硬性要求）");
  // 存储层审计：私密原文只存在于 inputs，绝不出现在 events
  const rawEvents = store._debug.allEvents(host.getState().roomId);
  assert.ok(!JSON.stringify(rawEvents).includes("三十"), "事件表无私密原文");

  // 定向问题：只有 C 可回答
  await host.registerQuestion({ id: "q1", targetMemberId: joinedC.memberId, prompt: "「四点走」指离开还是回到集合点？", options: [{ optionId: "o1", label: "16:00 离开末站", field: "departLastByMin", value: 960 }, { optionId: "o2", label: "16:00 已回到集合点", field: "returnByMin", value: 960 }] });
  const bAnswer = await b.submitAnswer("q1", "o2");
  assert.equal(bAnswer.ok, false, "非目标成员不能回答");
  assert.equal(bAnswer.error.code, "permission_denied", "越权回答 403 语义");
  const cSnap = await c.refreshSnapshot();
  assert.ok(cSnap.ok, "C 刷新快照（获得最新版本）");
  assert.ok(cSnap.snapshot.questions.some((q) => q.id === "q1" && Array.isArray(q.options)), "定向成员快照含选项");
  const cAnswer = await c.submitAnswer("q1", "o2");
  assert.ok(cAnswer.ok, "目标成员 C 可回答");

  // B 的成员视图：无他人内容，无未答问题的选项
  const bSnap = await b.refreshSnapshot();
  const bView = View.buildView(bSnap.snapshot);
  assert.equal(bView.kind, "member");
  assert.ok(!JSON.stringify(bView).includes("q1") || !bView.pendingQuestion, "B 看不到指向 C 的定向问题选项");
  record("32A", "三客户端、私密预算、定向问题", true);
}

/* ---------------- 32B：并发改答、重复提交、乱序重连 ---------------- */
{
  const { svc } = makeService();
  const host = makeClient(svc, "user-host");
  const m1 = makeClient(svc, "user-m1");
  const created = await host.createRoom({ capacity: 4 });
  await m1.joinRoom(created.inviteCode);

  // 重复 mutationId：同载荷 → 原结果；不同载荷 → 冲突
  const muId = "mu-input-fixed-12345678";
  const r1 = await svc.submitInput({ roomId: created.roomId, userId: "user-m1", input: { text: "v1", confirmed: true, visibility: "public" }, baseRevision: m1.getState().revision, mutationId: muId });
  const r2 = await svc.submitInput({ roomId: created.roomId, userId: "user-m1", input: { text: "v1", confirmed: true, visibility: "public" }, baseRevision: m1.getState().revision, mutationId: muId });
  assert.equal(r1.revision, r2.revision, "同 ID 同载荷幂等返回原结果");
  await assert.rejects(
    () => svc.submitInput({ roomId: created.roomId, userId: "user-m1", input: { text: "v2!", confirmed: true, visibility: "public" }, baseRevision: 0, mutationId: muId }),
    (e) => e.code === "conflict",
    "同 ID 不同载荷返回冲突"
  );

  // 过期 baseRevision → version_conflict/version_expired，禁止盲目覆盖
  const stale = await m1.submitInput({ text: "基于旧版本的写入", confirmed: true });
  // 先制造版本前进
  await host.registerQuestion({ id: "qz1", targetMemberId: "B", prompt: "测试", options: [] });
  const staleState = m1.getState().revision; // m1 未刷新，落后
  const staleRes = await m1.submitInput({ text: "落后写入", confirmed: true });
  assert.equal(staleRes.ok, false, "落后版本写入被拒绝");
  assert.ok(staleRes.error.code === "version_conflict" || staleRes.error.code === "version_expired", "统一版本错误码");

  // 乱序事件游标：after 大于当前 seq → resync 指示
  const resync = await svc.getEvents({ roomId: created.roomId, userId: "user-host", after: 9999 });
  assert.equal(resync.resync, true, "游标失效返回重取快照指示");
  // 重复拉取同游标：无重复事件
  const ev1 = await svc.getEvents({ roomId: created.roomId, userId: "user-host", after: 0 });
  const ev2 = await svc.getEvents({ roomId: created.roomId, userId: "user-host", after: ev1.nextCursor });
  const ids1 = ev1.events.map((e) => e.eventId);
  const ids2 = ev2.events.map((e) => e.eventId);
  assert.ok(ids1.every((id, i) => !ids2.includes(id)) || ids2.length === 0, "增量无重复事件");

  // 版本单调
  const finalRev = svc ? (await svc.getSnapshot({ roomId: created.roomId, userId: "user-host" })).revision : 0;
  assert.ok(finalRev >= ev1.revision, "版本单调不减");
  record("32B", "并发改答、重复提交、乱序重连", true);
}

/* ---------------- 32C：第五人、过期码、已离开成员 ---------------- */
{
  const { svc, store } = makeService();
  const host = makeClient(svc, "user-host");
  const created = await host.createRoom({ capacity: 3 }); // 容量含主持人：host+2 人便于快速验证
  const ids = ["user-1", "user-2"];
  for (const id of ids) {
    const r = await makeClient(svc, id).joinRoom(created.inviteCode);
    assert.ok(r.ok, id + " 加入成功");
  }
  const fifth = await makeClient(svc, "user-5").joinRoom(created.inviteCode);
  assert.equal(fifth.ok, false, "第五人被拒绝");
  assert.ok(["conflict", "invalid_input", "version_conflict"].includes(fifth.error.code),
    "满员错误语义（客户端把 409 统一映射为 version_conflict）");

  // 已离开成员：不能访问、不能再加入（邀请码仍有效期内验证成员规则）
  const m3 = makeClient(svc, "user-1");
  const rejoined = await m3.joinRoom(created.inviteCode); // 同一身份再次 join 返回既有成员身份
  assert.ok(rejoined.ok, "在册成员 join 返回本人身份");
  const left = await m3.leave();
  assert.ok(left.ok, "成员可以离开");
  const afterLeave = await m3.refreshSnapshot();
  assert.equal(afterLeave.ok, false, "离开后快照不可访问");
  assert.equal(afterLeave.error.code, "permission_denied", "403 语义");
  const rejoin = await makeClient(svc, "user-1").joinRoom(created.inviteCode);
  assert.equal(rejoin.ok, false, "已离开成员禁止再加入");
  assert.equal(rejoin.error.code, "permission_denied", "已离开成员 403 语义");

  // 过期邀请码
  const raw = store._debug.rawRoom(created.roomId);
  raw.inviteExpiresAt = new Date(Date.now() - 1000).toISOString(); // 置为过去
  await store.rooms.put(raw);
  const late = await makeClient(svc, "user-6").joinRoom(created.inviteCode);
  assert.equal(late.ok, false, "过期码被拒绝");
  assert.equal(late.error.code, "version_expired", "410 语义");
  // 恢复邀请码（仅测试存储操作），供主持人关闭房间
  raw.inviteExpiresAt = new Date(Date.now() + 3600 * 1000).toISOString();
  await store.rooms.put(raw);
  // 关闭后：任何人不可访问
  const host2 = makeClient(svc, "user-host");
  const hostJoin = await host2.joinRoom(created.inviteCode); // 主持人身份经服务端会话确定
  assert.ok(hostJoin.ok, "主持人 join 返回既有身份");
  const refreshed = await host2.refreshSnapshot();
  assert.ok(refreshed.ok, "主持人刷新至最新版本");
  const closed = await host2.close();
  assert.ok(closed.ok, "主持人关闭房间");
  const afterClose = await makeClient(svc, "user-2").refreshSnapshot();
  assert.equal(afterClose.ok, false, "关闭后访问被拒绝");
  record("32C", "第五人、过期码、已离开成员", true);
}

/* ---------------- 离线草稿与轮询暂停 ---------------- */
{
  // 内存版 storage（与 store.MemoryStorage 语义相同的简易实现）
  const mem = new Map();
  const storage = {
    setItem: (k, v) => mem.set(k, String(v)),
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    removeItem: (k) => mem.delete(k)
  };
  const draft = Sync.createOfflineDraft(storage, "trip_default");
  assert.ok(draft.save("离线草稿内容").ok, "草稿保存成功");
  assert.equal(draft.load().text, "离线草稿内容", "草稿读取一致");

  // 轮询循环：isForeground=false 时暂停，不发请求
  let fetchCount = 0;
  const timers = [];
  const loop = Sync.createSyncLoop({
    fetch: async () => { fetchCount++; return { ok: true, status: 200, json: async () => ({ events: [], revision: 1 }) }; },
    setTimeout: (fn, ms) => { timers.push(fn); return timers.length; },
    clearTimeout: () => { },
    isForeground: () => false
  });
  loop.start(0);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(fetchCount, 0, "后台状态不发请求");
  assert.equal(loop.getState().transport, "http-polling", "传输层如实标注为 HTTP 轮询");
  loop.stop();
  loop.dispose();
  record("32D", "离线草稿与后台轮询暂停", true);
}

/* ---------------- 32E：存储层并发条件更新（v3.6.1 新增反例） ---------------- */
{
  const { svc, store } = makeService();
  const host = makeClient(svc, "user-host");
  const m1 = makeClient(svc, "user-m1");
  const created = await host.createRoom({ capacity: 4 });
  const joined = await m1.joinRoom(created.inviteCode);
  assert.ok(joined.ok, "m1 加入成功");

  // 反例 1：两个请求持同一 baseRevision 同时提交，仅一次有效推进，另一请求 409 刷新后重试
  const baseRev = m1.getState().revision;
  const p1 = svc.submitInput({ roomId: created.roomId, userId: "user-m1", input: { text: "并发A", confirmed: true, visibility: "public" }, baseRevision: baseRev, mutationId: "mutation-conc-aaaaaaa1" });
  const p2 = svc.submitInput({ roomId: created.roomId, userId: "user-m1", input: { text: "并发B", confirmed: true, visibility: "public" }, baseRevision: baseRev, mutationId: "mutation-conc-bbbbbbb2" });
  const outcomes = await Promise.allSettled([p1, p2]);
  const okCount = outcomes.filter((o) => o.status === "fulfilled").length;
  const conflictCount = outcomes.filter((o) => o.status === "rejected" && o.reason && o.reason.code === "version_conflict").length;
  assert.equal(okCount, 1, "并发同版本双写：仅一次有效推进");
  assert.equal(conflictCount, 1, "并发同版本双写：另一请求收到 version_conflict（409）");

  // 反例 2：条件更新失败时后续写入不发生（无半写入：输入行与事件都不存在）
  const rawEvents = store._debug.allEvents(created.roomId);
  const inputEvents = rawEvents.filter((e) => e.type === "input_submitted");
  assert.equal(inputEvents.length, 1, "失败请求未留下事件（无半写入）");
  const storedInputs = store._debug.allInputs(created.roomId);
  assert.equal(storedInputs.length, 1, "失败请求未留下输入行（无半写入）");

  // 反例 3：重复 mutationId 相同载荷幂等命中，不同载荷在存储层抛冲突
  const curRev = (await svc.getSnapshot({ roomId: created.roomId, userId: "user-m1" })).revision;
  const muId = "mutation-idem-99999991";
  const s1 = await svc.submitInput({ roomId: created.roomId, userId: "user-m1", input: { text: "幂等载荷", confirmed: true, visibility: "public" }, baseRevision: curRev, mutationId: muId });
  const s2 = await svc.submitInput({ roomId: created.roomId, userId: "user-m1", input: { text: "幂等载荷", confirmed: true, visibility: "public" }, baseRevision: curRev, mutationId: muId });
  assert.equal(s1.revision, s2.revision, "同 ID 同载荷幂等返回原结果");
  await assert.rejects(
    () => svc.submitInput({ roomId: created.roomId, userId: "user-m1", input: { text: "换载荷!", confirmed: true, visibility: "public" }, baseRevision: 0, mutationId: muId }),
    (e) => e.code === "conflict" || e.code === "version_conflict",
    "同 ID 不同载荷冲突"
  );

  // 反例 4：事件 seq 由存储层唯一保障（直接向存储层重复追加同 seq 必须失败）
  const rawRoom = store._debug.rawRoom(created.roomId);
  const dupEvent = { roomId: created.roomId, seq: rawRoom.eventSeq, schemaVersion: 1, eventId: "rev_dup_test", type: "dup_probe", revision: rawRoom.revision, occurredAt: new Date().toISOString(), visibility: "all", payload: {} };
  await assert.rejects(() => store.events.append(rawRoom, dupEvent), undefined, "存储层拒绝重复事件 seq");
  // 反例 5：成员槽位唯一由存储层保障（另一用户抢同一 member_id 必须失败）
  const slotProbe = { roomId: created.roomId, userId: "user-intruder", memberId: "B", role: "member", joinedAt: new Date().toISOString(), leftAt: null };
  await assert.rejects(() => store.members.put(slotProbe), undefined, "存储层拒绝重复成员槽位");

  // 刷新后重试：冲突客户端以最新版本重试成功
  const fresh = await m1.refreshSnapshot();
  assert.ok(fresh.ok, "冲突后拉取最新快照");
  const retry = await m1.submitInput({ text: "刷新后重试成功", confirmed: true });
  assert.ok(retry.ok, "刷新后重试成功");
  record("32E", "存储层并发条件更新、幂等与唯一性", true);
}

const failed = results.filter((r) => r.status === "FAIL");
console.log(`\nv32 测试完成：${results.length - failed.length}/${results.length} 通过`);
if (failed.length) process.exit(1);
