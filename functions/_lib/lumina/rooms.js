/* =====================================================================
 * Lumina 同行 v3.6 —— functions/_lib/lumina/rooms.js
 * 一人一句 · 同行房间：服务端纯业务逻辑（存储适配器注入）。
 *
 * 边界：
 * - 身份一律由调用方（api.js 的 authenticatedUser）传入，绝不信任 body 角色；
 * - 写入按 revision 条件更新；mutationId 幂等（同 ID 同载荷返回原结果，不同载荷冲突）；
 * - 公共事件只含可公开摘要；私密字段只保存在 room_inputs 且按可见范围脱敏输出；
 * - 私密模式（服务端复用纯求解内核）未配置时禁用并解释，不伪造。
 * 测试与生产共用本模块（临时存储适配器 / D1 适配器）。
 * ===================================================================== */

/* 版本条件更新与 ID 生成：与端侧 shared/contracts.js 保持同一语义。
 * 为满足 Pages Functions 打包边界（不引用 functions 目录之外的源码），
 * 此处内联最小实现；scripts/lumina36/check-wiring.mjs 用同一组向量比对两端实现一致。 */
function checkRevision(current, expected) {
  const isInt = (v) => Number.isInteger(v) && v >= 0 && v <= 0x7fffffff;
  if (!isInt(expected)) {
    return { ok: false, error: { code: "invalid_input", safeMessage: "baseRevision 非法", retryable: false } };
  }
  if (current === expected) return { ok: true };
  if (current > expected) {
    return {
      ok: false,
      error: { code: "version_conflict", safeMessage: "版本已前进（当前 r" + current + "，提交基于 r" + expected + "）", retryable: false }
    };
  }
  return {
    ok: false,
    error: { code: "version_expired", safeMessage: "提交基于过期版本 r" + expected + "，当前 r" + current, retryable: false }
  };
}

function newId(prefix, rng) {
  const r = typeof rng === "function" ? rng : Math.random;
  const n = Math.floor(r() * 0xffffffff).toString(16) + Math.floor(r() * 0xffffffff).toString(16);
  return (prefix || "id") + "_" + Date.now().toString(16) + "_" + n.slice(0, 12);
}

/* ---------------- 统一错误 ---------------- */
export class RoomError extends Error {
  constructor(code, safeMessage, retryable = false, status = 422) {
    super(safeMessage);
    this.code = code;
    this.safeMessage = safeMessage;
    this.retryable = retryable;
    this.status = status;
  }
}

const MAX_MEMBERS = 4;
const MIN_MEMBERS = 2;
const DEFAULT_TTL_HOURS = 6;
const MAX_INPUT_CHARS = 2000;

const ROOM_ACTIONS = new Set([
  "create", "join", "submit_input", "answer", "publish", "leave", "close"
]);

/* =====================================================================
 * 存储适配器接口（均为 async）：
 *   rooms.get(roomId) / rooms.put(roomRow)
 *   rooms.putConditional(roomRow, expectedRevision)  ← v3.6.1 条件更新（原子判定，冲突抛 StorageConflict）
 *   members.listByRoom(roomId) / members.put(memberRow) / members.get(roomId, userId)
 *   inputs.get(roomId, memberId) / inputs.put(inputRow) / inputs.listByRoom(roomId)
 *   events.append(roomRow, eventRow)  → 事件 seq 由存储层唯一保障
 *   events.listAfter(roomId, afterSeq, limit)
 *   mutations.get(mutationKey) / mutations.put(mutationRow)  → 同键不同载荷抛 StorageConflict
 * ===================================================================== */
export function createRoomsService(options) {
  const storage = options.storage;
  const nowIso = options.now || (() => new Date().toISOString());
  const rng = options.rng || Math.random;
  const solver = options.solver || null; // 私密模式服务端纯求解内核（未配置为 null）

  function assertStorage(storageRef) {
    if (!storageRef) throw new RoomError("capability_unconfigured", "房间存储未配置", false, 503);
  }

  async function getRoomOrThrow(roomId) {
    assertStorage(storage);
    const room = await storage.rooms.get(String(roomId));
    if (!room) throw new RoomError("not_found", "房间不存在或已关闭", false, 404);
    if (room.status === "closed") throw new RoomError("version_expired", "房间已关闭", false, 410);
    if (room.expiresAt && room.expiresAt <= nowIso()) {
      await closeRoomInternal(room, "expired");
      throw new RoomError("version_expired", "房间邀请或房间已过期", false, 410);
    }
    return room;
  }

  async function closeRoomInternal(room, reason) {
    room.status = "closed";
    room.closedReason = reason;
    room.closedAt = nowIso();
    const ev = newEvent(room, "room_closed", "all", { reason: reason === "expired" ? "expired" : "closed" });
    await putRoom(room, room.revision); // 条件更新（revision 未变，防并发关闭/过期竞争）
    await saveEvent(room, ev);
  }

  async function appendEvent(room, type, visibility, payload) {
    const ev = {
      roomId: room.roomId,
      seq: room.eventSeq + 1,
      schemaVersion: 1,
      eventId: newId("rev", rng),
      type,
      revision: room.revision,
      occurredAt: nowIso(),
      visibility, // "all" | "host" | "member:<memberId>"
      payload: payload && typeof payload === "object" ? payload : {}
    };
    room.eventSeq = ev.seq;
    await storage.events.append(room, ev);
    return ev;
  }

  /* ---------------- v3.6.1 存储层条件写入辅助 ----------------
   * putRoom：房间行条件更新（expectedRevision 为读出时的 revision；null 表示建房）。
   * 冲突（另一请求已推进）抛 409，失败时后续写入不发生（序列化点先行）。
   * newEvent：只构建事件并把 eventSeq 前移（不落盘），putRoom 之后由 saveEvent 落盘。
   */
  async function withAtomic(fn) {
    if (storage && typeof storage.runAtomic === "function") {
      return await storage.runAtomic(fn);
    }
    return await fn();
  }

  async function putRoom(room, expectedRevision) {
    let res = null;
    try {
      res = await storage.rooms.putConditional(room, expectedRevision);
    } catch (e) {
      if (e && e.name === "StorageConflict") res = { ok: false };
      else throw e;
    }
    if (!res || !res.ok) {
      throw new RoomError("version_conflict", "房间已被其他操作更新，请刷新后重试", true, 409);
    }
    return res;
  }

  function newEvent(room, type, visibility, payload) {
    const ev = {
      roomId: room.roomId,
      seq: room.eventSeq + 1,
      schemaVersion: 1,
      eventId: newId("rev", rng),
      type,
      revision: room.revision,
      occurredAt: nowIso(),
      visibility,
      payload: payload && typeof payload === "object" ? payload : {}
    };
    room.eventSeq = ev.seq;
    return ev;
  }

  async function saveEvent(room, ev) {
    try {
      await storage.events.append(room, ev);
    } catch (e) {
      if (e && e.name === "StorageConflict") {
        throw new RoomError("version_conflict", "房间事件写入冲突（可能并发操作），请刷新后重试", true, 409);
      }
      throw e;
    }
  }

  async function putMember(m) {
    try {
      await storage.members.put(m);
    } catch (e) {
      if (e && e.name === "StorageConflict") {
        throw new RoomError("version_conflict", "房间成员写入冲突（可能并发加入），请刷新后重试", true, 409);
      }
      throw e;
    }
  }

  /* ---------------- mutationId 幂等 ---------------- */
  function mutationKey(roomId, userId, action, mutationId) {
    return [roomId || "_", userId, action, String(mutationId)].join("|");
  }

  async function beginMutation(roomId, userId, action, mutationId, payloadDigest) {
    if (!ROOM_ACTIONS.has(action)) throw new RoomError("invalid_input", "未知动作", false);
    if (typeof mutationId !== "string" || mutationId.length < 8 || mutationId.length > 80) {
      throw new RoomError("invalid_input", "mutationId 非法（需 8..80 字符）", false);
    }
    const key = mutationKey(roomId, userId, action, mutationId);
    const existing = await storage.mutations.get(key);
    if (existing) {
      if (existing.payloadDigest !== payloadDigest) {
        throw new RoomError("conflict", "同一 mutationId 携带不同载荷", false, 409);
      }
      return { replay: true, result: existing.result };
    }
    return { replay: false, key, payloadDigest };
  }

  async function commitMutation(key, payloadDigest, result) {
    await storage.mutations.put({ key, payloadDigest, result, createdAt: nowIso() });
  }

  function digest(obj) {
    try { return JSON.stringify(obj); } catch (e) { return String(obj); }
  }

  /* ---------------- 建房 ---------------- */
  async function createRoom({ userId, capacity, ttlHours, mutationId }) {
    assertStorage(storage);
    const cap = Number.isInteger(capacity) ? Math.min(Math.max(capacity, MIN_MEMBERS), MAX_MEMBERS) : MAX_MEMBERS;
    const ttl = Number.isInteger(ttlHours) ? Math.min(Math.max(ttlHours, 1), 24) : DEFAULT_TTL_HOURS;
    const now = nowIso();
    const payloadDigest = digest({ capacity: cap, ttlHours: ttl });
    const mutation = await beginMutation(null, userId, "create", mutationId, payloadDigest);
    if (mutation.replay) return mutation.result;

    const createdAt = now;
    const expiresAt = new Date(Date.parse(now) + ttl * 3600 * 1000).toISOString();
    const room = {
      roomId: newId("room", rng),
      hostUserId: userId,
      status: "open",
      capacity: cap,
      revision: 0,
      eventSeq: 0,
      createdAt,
      expiresAt,
      inviteCode: makeInviteCode(rng),
      inviteExpiresAt: expiresAt,
      inviteRevoked: false,
      privateModeEnabled: Boolean(solver) // 服务端求解内核未配置则禁用
    };
    // v3.6.1：建房走存储层 INSERT-if-absent；成员与事件随后写入（失败即整体失败，不留半间房）
    const event = newEvent(room, "room_created", "all", { capacity: cap, expiresAt });
    await putRoom(room, null);
    const hostMember = {
      roomId: room.roomId,
      userId,
      memberId: "A",
      role: "host",
      joinedAt: createdAt,
      leftAt: null
    };
    await putMember(hostMember);
    await saveEvent(room, event);
    const result = {
      roomId: room.roomId,
      inviteCode: room.inviteCode,
      role: "host",
      memberId: "A",
      revision: room.revision,
      expiresAt,
      nextCursor: event.seq,
      privateModeEnabled: room.privateModeEnabled
    };
    await commitMutation(mutation.key, payloadDigest, result);
    return result;
  }

  function makeInviteCode(rngFn) {
    const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // 去掉易混淆字符
    let code = "";
    for (let i = 0; i < 8; i++) code += alphabet[Math.floor(rngFn() * alphabet.length)];
    return code;
  }

  /* ---------------- 加入 ---------------- */
  async function joinRoom({ userId, inviteCode, mutationId }) {
    assertStorage(storage);
    if (typeof inviteCode !== "string" || !/^[A-Z2-9]{8}$/.test(inviteCode)) {
      throw new RoomError("invalid_input", "邀请码格式非法", false);
    }
    const mutation = await beginMutation(null, userId, "join", mutationId, digest({ inviteCode }));
    if (mutation.replay) return mutation.result;

    const room = await findByInviteCode(inviteCode);
    if (room.inviteRevoked || room.inviteExpiresAt <= nowIso()) {
      throw new RoomError("version_expired", "邀请码已过期或被撤销", false, 410);
    }
    const existing = await storage.members.get(room.roomId, userId);
    if (existing) {
      if (existing.leftAt) throw new RoomError("permission_denied", "已离开的成员不能重新加入同一房间", false, 403);
      const snap = await redactedSnapshot(room, existing, storage);
      const result = { ...snap, nextCursor: room.eventSeq };
      await commitMutation(mutation.key, digest({ inviteCode }), result);
      return result;
    }
    const members = await storage.members.listByRoom(room.roomId);
    const active = members.filter((m) => !m.leftAt);
    if (active.length >= room.capacity) {
      throw new RoomError("conflict", "房间已满（2–4 人）", false, 409);
    }
    const used = new Set(active.map((m) => m.memberId));
    let memberId = null;
    for (const cand of ["A", "B", "C", "D"]) {
      if (!used.has(cand)) { memberId = cand; break; }
    }
    const memberRow = {
      roomId: room.roomId,
      userId,
      memberId,
      role: memberId === "A" ? "host" : "member",
      joinedAt: nowIso(),
      leftAt: null
    };
    // v3.6.1-rc2：原子事务边界——容量校验 + 房间条件更新 + 成员槽位 + 事件 + 幂等键一起成败
    return await withAtomic(async () => {
      const freshRoom = await storage.rooms.get(room.roomId);
      if (!freshRoom || freshRoom.status === "closed") throw new RoomError("not_found", "房间已关闭", false, 404);
      const freshMembers = await storage.members.listByRoom(freshRoom.roomId);
      const freshActive = freshMembers.filter((m) => !m.leftAt);
      if (freshActive.length >= freshRoom.capacity) {
        throw new RoomError("conflict", "房间已满（2–4 人）", false, 409);
      }
      const freshUsed = new Set(freshActive.map((m) => m.memberId));
      let assignedMemberId = null;
      for (const cand of ["A", "B", "C", "D"]) {
        if (!freshUsed.has(cand)) { assignedMemberId = cand; break; }
      }
      if (!assignedMemberId) throw new RoomError("conflict", "房间已满（2–4 人）", false, 409);
      const mRow = {
        roomId: freshRoom.roomId,
        userId,
        memberId: assignedMemberId,
        role: assignedMemberId === "A" ? "host" : "member",
        joinedAt: nowIso(),
        leftAt: null
      };
      const expectedRev = freshRoom.revision;
      const event = newEvent(freshRoom, "member_joined", "all", { memberId: assignedMemberId, role: mRow.role });
      await putMember(mRow);
      await putRoom(freshRoom, expectedRev);
      await saveEvent(freshRoom, event);
      const snap = await redactedSnapshot(freshRoom, mRow, storage);
      const result = { ...snap, nextCursor: event.seq };
      await commitMutation(mutation.key, digest({ inviteCode }), result);
      return result;
    });
  }

  async function findByInviteCode(inviteCode) {
    const room = await storage.rooms.findByInviteCode(inviteCode);
    if (!room || room.status === "closed") throw new RoomError("not_found", "邀请码无效", false, 404);
    return room;
  }

  /* ---------------- 提交本人输入（仅本人已确认字段） ---------------- */
  async function submitInput({ roomId, userId, memberId, input, baseRevision, mutationId }) {
    const room = await getRoomOrThrow(roomId);
    const member = await requireMember(room, userId);
    const payloadDigest = digest({ memberId: member.memberId, input, baseRevision });
    const mutation = await beginMutation(room.roomId, userId, "submit_input", mutationId, payloadDigest);
    if (mutation.replay) return mutation.result;

    const rev = checkRevision(room.revision, baseRevision);
    if (!rev.ok) throw new RoomError(rev.error.code, rev.error.safeMessage, rev.error.retryable, rev.error.code === "version_conflict" ? 409 : 409);

    const text = String(input && input.text || "").slice(0, MAX_INPUT_CHARS);
    if (!text) throw new RoomError("invalid_input", "输入文本为空", false);
    const visible = input && input.visibility === "public" ? "public" : "private";
    const sanitizeSharedFacts = (rawFacts) => {
      if (visible !== "public" || !Array.isArray(rawFacts)) return [];
      return rawFacts.slice(0, 16).filter((f) => f && typeof f === "object" && typeof f.field === "string").map((f) => ({
        member: member.memberId,
        field: String(f.field).slice(0, 32),
        value: f.value,
        kind: f.kind === "hard" ? "hard" : "soft",
        evidence: String(f.evidence || "").slice(0, 80)
      }));
    };
    const sanitizeSharedQuestions = (rawQs) => {
      if (visible !== "public" || !Array.isArray(rawQs)) return [];
      return rawQs.slice(0, 6).filter((q) => q && typeof q === "object" && q.id && Array.isArray(q.options) && q.options.length === 2).map((q) => ({
        id: String(q.id).slice(0, 40),
        member: member.memberId,
        prompt: String(q.prompt || "").slice(0, 160),
        evidence: String(q.evidence || "").slice(0, 80),
        options: q.options.slice(0, 2).map((o) => ({
          label: String(o.label || "").slice(0, 60),
          field: String(o.field || "").slice(0, 32),
          value: o.value
        }))
      }));
    };
    const prev = await storage.inputs.get(room.roomId, member.memberId);
    const inputRow = {
      roomId: room.roomId,
      memberId: member.memberId,
      text,
      confirmed: input && input.confirmed === true,
      visibility: visible,
      sharedFacts: sanitizeSharedFacts(input && input.sharedFacts),
      sharedQuestions: sanitizeSharedQuestions(input && input.sharedQuestions),
      consentScope: typeof (input && input.consentScope) === "string" ? input.consentScope : "interpret_text_only",
      baseRevision: baseRevision,
      updatedAt: nowIso(),
      updateCount: (prev && prev.updateCount || 0) + 1
    };
    return await withAtomic(async () => {
      // v3.6.1-rc2：条件更新作为序列化点先行 + 原子事务保障任一写入异常完整回滚
      const expectedRevision = room.revision;
      room.revision += 1;
      const event = newEvent(room, "input_submitted", "all", {
        memberId: member.memberId,
        confirmed: inputRow.confirmed,
        visibility: visible,
        // 公共事件只含摘要：仅当成员选择公开时才带文本，否则只报告「已提交」
        summary: visible === "public" ? text.slice(0, 120) : null
      });
      await putRoom(room, expectedRevision);
      await storage.inputs.put(inputRow);
      await saveEvent(room, event);
      const result = {
        revision: room.revision,
        savedAt: inputRow.updatedAt,
        memberId: member.memberId,
        nextCursor: event.seq
      };
      await commitMutation(mutation.key, payloadDigest, result);
      return result;
    });
  }

  /* ---------------- 定向回答 ---------------- */
  async function submitAnswer({ roomId, userId, questionId, optionId, selfText, baseRevision, mutationId }) {
    const room = await getRoomOrThrow(roomId);
    const member = await requireMember(room, userId);
    const question = (room.questions || []).find((q) => q.id === questionId);
    if (!question) throw new RoomError("not_found", "问题不存在或已失效", false, 404);
    if (question.status !== "open" || question.revision !== room.revision) {
      throw new RoomError("version_expired", "旧问题已失效", false, 410);
    }
    if (question.targetMemberId !== member.memberId) {
      throw new RoomError("permission_denied", "只有被追问的成员可以回答", false, 403);
    }
    const payloadDigest = digest({ questionId, optionId: optionId || null, selfText: selfText || null, baseRevision });
    const mutation = await beginMutation(room.roomId, userId, "answer", mutationId, payloadDigest);
    if (mutation.replay) return mutation.result;

    const rev = checkRevision(room.revision, baseRevision);
    if (!rev.ok) throw new RoomError(rev.error.code, rev.error.safeMessage, false, 409);

    const option = (question.options || []).find((o) => o.optionId === optionId);
    if (!option && !(typeof selfText === "string" && selfText.trim())) {
      throw new RoomError("invalid_input", "需选择选项或自填答案", false);
    }
    question.status = "answered";
    question.answer = {
      memberId: member.memberId,
      optionId: option ? option.optionId : null,
      field: option ? option.field : null,
      value: option ? option.value : null,
      selfText: option ? null : String(selfText).slice(0, 200),
      answeredAt: nowIso()
    };
    return await withAtomic(async () => {
      // v3.6.1-rc2：条件更新 + 原子事务保障无半写入
      const expectedRevision = room.revision;
      room.revision += 1;
      const event = newEvent(room, "question_answered", "all", {
        questionId,
        memberId: member.memberId,
        field: question.answer.field, // 仅字段与归属，不含金额等私密值
        selfAnswered: !option
      });
      await putRoom(room, expectedRevision);
      await saveEvent(room, event);
      const result = { revision: room.revision, questionId, nextCursor: event.seq };
      await commitMutation(mutation.key, payloadDigest, result);
      return result;
    });
  }

  /* ---------------- 主持人发布已验证方案 ---------------- */
  async function publishProposal({ roomId, userId, proposalId, proposal, baseRevision, mutationId }) {
    const room = await getRoomOrThrow(roomId);
    const member = await requireMember(room, userId);
    if (member.role !== "host") {
      throw new RoomError("permission_denied", "仅主持人可发布方案", false, 403);
    }
    const payloadDigest = digest({ proposalId, proposal, baseRevision });
    const mutation = await beginMutation(room.roomId, userId, "publish", mutationId, payloadDigest);
    if (mutation.replay) return mutation.result;

    const rev = checkRevision(room.revision, baseRevision);
    if (!rev.ok) throw new RoomError(rev.error.code, rev.error.safeMessage, false, 409);

    if (!proposal || proposal.hardCheck !== true) {
      throw new RoomError("invalid_input", "方案必须先通过硬约束复验（hardCheck）", false);
    }
    return await withAtomic(async () => {
      const expectedRevision = room.revision;
      room.revision += 1;
      room.publishedProposal = {
        proposalId: String(proposalId).slice(0, 64),
        revision: room.revision,
        publishedAt: nowIso(),
        summary: sanitizeProposalSummary(proposal, room.revision, proposalId)
      };
      const event = newEvent(room, "proposal_published", "all", {
        proposalId: room.publishedProposal.proposalId,
        revision: room.revision,
        summary: room.publishedProposal.summary
      });
      await putRoom(room, expectedRevision);
      await saveEvent(room, event);
      const result = { revision: room.revision, proposalId: room.publishedProposal.proposalId, nextCursor: event.seq };
      await commitMutation(mutation.key, payloadDigest, result);
      return result;
    });
  }

  function sanitizeProposalSummary(proposal, roomRevision, proposalId) {
    // 权威公开行程快照：仅保留可公开路线字段（站序/时间轴/停留/延误/版本），严禁携带原始聊天或个人预算明细
    const rawSpotIds = Array.isArray(proposal.routeSpotIds)
      ? proposal.routeSpotIds
      : (Array.isArray(proposal.routeSeq) ? proposal.routeSeq : []);
    const cleanStays = {};
    const srcStays = proposal.plannedStays || proposal.stays || {};
    if (srcStays && typeof srcStays === "object") {
      Object.keys(srcStays).slice(0, 12).forEach((k) => {
        const v = Number(srcStays[k]);
        if (Number.isInteger(v) && v >= 0 && v <= 600) cleanStays[String(k).slice(0, 48)] = v;
      });
    }
    const cleanDelays = Array.isArray(proposal.appliedDelays)
      ? proposal.appliedDelays.slice(0, 12).map((d) => ({
        eventId: d && d.eventId ? String(d.eventId).slice(0, 64) : null,
        edgeKey: d && d.edgeKey ? String(d.edgeKey).slice(0, 80) : "",
        delayMin: d && Number.isFinite(Number(d.delayMin)) ? Math.round(Number(d.delayMin)) : 0
      })).filter((d) => d.edgeKey && d.delayMin > 0)
      : [];
    const cleanTimeline = Array.isArray(proposal.timeline)
      ? proposal.timeline.slice(0, 8).map((st) => ({
        spotId: String(st.spotId || "").slice(0, 48),
        name: String(st.name || "").slice(0, 60),
        arriveMin: Number.isFinite(st.arriveMin) ? Math.round(st.arriveMin) : null,
        departMin: Number.isFinite(st.departMin) ? Math.round(st.departMin) : null,
        stayMin: Number.isFinite(st.stayMin) ? Math.round(st.stayMin) : null,
        travelMin: Number.isFinite(st.travelMin) ? Math.round(st.travelMin) : null,
        done: st.done === true
      }))
      : [];
    return {
      proposalId: String(proposalId || proposal.proposalId || "").slice(0, 64),
      roomRevision: typeof roomRevision === "number" ? roomRevision : null,
      tripId: proposal.tripId ? String(proposal.tripId).slice(0, 64) : null,
      routeRevision: Number.isInteger(proposal.routeRevision) ? proposal.routeRevision : null,
      matrixVersion: proposal.matrixVersion != null ? String(proposal.matrixVersion).slice(0, 64) : null,
      startMin: Number.isFinite(proposal.startMin) ? Math.round(proposal.startMin) : null,
      expectedReturnMin: Number.isFinite(proposal.expectedReturnMin) ? Math.round(proposal.expectedReturnMin) : null,
      returnBufferMin: Number.isFinite(proposal.returnBufferMin) ? Math.round(proposal.returnBufferMin) : null,
      routeSpotIds: rawSpotIds.slice(0, 8).map(String),
      plannedStays: cleanStays,
      appliedDelays: cleanDelays,
      timeline: cleanTimeline,
      reason: String(proposal.reason || "").slice(0, 160)
    };
  }

  /* ---------------- 追问登记（主持人或服务端根据 inputs 生成） ---------------- */
  async function registerQuestion({ roomId, userId, question }) {
    const room = await getRoomOrThrow(roomId);
    const member = await requireMember(room, userId);
    if (member.role !== "host") {
      throw new RoomError("permission_denied", "仅主持人可登记追问", false, 403);
    }
    if (!question || !question.id || !question.targetMemberId) {
      throw new RoomError("invalid_input", "追问缺少 id 或目标成员", false);
    }
    const target = (await storage.members.listByRoom(room.roomId))
      .find((m) => !m.leftAt && m.memberId === question.targetMemberId);
    if (!target) throw new RoomError("not_found", "目标成员不在房间", false, 404);
    room.revision += 1;
    room.questions = (room.questions || []).map((q) => ({ ...q, status: q.status === "open" ? "invalidated" : q.status }));
    room.questions = (room.questions || []).concat([{
      id: String(question.id).slice(0, 40),
      targetMemberId: question.targetMemberId,
      prompt: String(question.prompt || "").slice(0, 200),
      options: Array.isArray(question.options) ? question.options.slice(0, 2).map((o, i) => ({
        optionId: String(o.optionId || "opt" + i).slice(0, 24),
        label: String(o.label || "").slice(0, 60),
        field: String(o.field || "").slice(0, 32),
        value: o.value === undefined ? null : o.value
      })) : [],
      status: "open",
      revision: room.revision,
      createdAt: nowIso()
    }]);
    const event = newEvent(room, "question_opened", "member:" + question.targetMemberId, {
      questionId: question.id,
      prompt: String(question.prompt || "").slice(0, 200)
    });
    // 其余成员只看到「有问题提出」的公开摘要，看不到内容
    const publicEvent = newEvent(room, "question_opened_public", "all", {
      questionId: question.id,
      targetMemberId: question.targetMemberId
    });
    // v3.6.1：条件更新作为序列化点先行，随后两条事件按序落盘
    const expectedRevision = room.revision - 1;
    await putRoom(room, expectedRevision);
    await saveEvent(room, event);
    await saveEvent(room, publicEvent);
    return { revision: room.revision, questionId: question.id, nextCursor: publicEvent.seq };
  }

  /* ---------------- 离开 / 关闭 ---------------- */
  async function leaveRoom({ roomId, userId, baseRevision, mutationId }) {
    const room = await getRoomOrThrow(roomId);
    const member = await requireMember(room, userId);
    const payloadDigest = digest({ baseRevision });
    const mutation = await beginMutation(room.roomId, userId, "leave", mutationId, payloadDigest);
    if (mutation.replay) return mutation.result;
    const rev = checkRevision(room.revision, baseRevision);
    if (!rev.ok) throw new RoomError(rev.error.code, rev.error.safeMessage, false, 409);
    member.leftAt = nowIso();
    // v3.6.1：条件更新作为序列化点先行，离开成员行随后落盘
    const expectedRevision = room.revision;
    room.revision += 1;
    const event = newEvent(room, "member_left", "all", { memberId: member.memberId });
    await putRoom(room, expectedRevision);
    await putMember(member);
    await saveEvent(room, event);
    // 撤销该成员后续访问：快照与事件对其 userId 不再可见（requireMember 已拒绝）
    const result = { revision: room.revision, nextCursor: event.seq, left: true };
    await commitMutation(mutation.key, payloadDigest, result);
    return result;
  }

  async function closeRoom({ roomId, userId, baseRevision, mutationId }) {
    const room = await getRoomOrThrow(roomId);
    const member = await requireMember(room, userId);
    if (member.role !== "host") {
      throw new RoomError("permission_denied", "仅主持人可关闭房间", false, 403);
    }
    const payloadDigest = digest({ baseRevision });
    const mutation = await beginMutation(room.roomId, userId, "close", mutationId, payloadDigest);
    if (mutation.replay) return mutation.result;
    const rev = checkRevision(room.revision, baseRevision);
    if (!rev.ok) throw new RoomError(rev.error.code, rev.error.safeMessage, false, 409);
    await closeRoomInternal(room, "host_closed");
    const result = { closed: true };
    await commitMutation(mutation.key, payloadDigest, result);
    return result;
  }

  async function revokeInvite({ roomId, userId }) {
    const room = await getRoomOrThrow(roomId);
    const member = await requireMember(room, userId);
    if (member.role !== "host") throw new RoomError("permission_denied", "仅主持人可撤销邀请码", false, 403);
    room.inviteRevoked = true;
    await putRoom(room, room.revision); // v3.6.1：条件更新防并发竞争
    return { revoked: true };
  }

  /* ---------------- 身份与访问控制 ---------------- */
  async function requireMember(room, userId) {
    const member = await storage.members.get(room.roomId, userId);
    if (!member || member.leftAt) {
      throw new RoomError("permission_denied", "不是房间成员或已离开", false, 403);
    }
    return member;
  }

  /* ---------------- 分角色脱敏快照 ---------------- */
  async function redactedSnapshot(room, viewer, storageRef) {
    const members = (await storageRef.members.listByRoom(room.roomId)).filter((m) => !m.leftAt);
    const inputs = await storageRef.inputs.listByRoom(room.roomId);
    const inputByMember = {};
    inputs.forEach((i) => { inputByMember[i.memberId] = i; });
    const questions = (room.questions || []).filter((q) => q.status !== "invalidated").map((q) => {
      const mine = q.targetMemberId === viewer.memberId;
      return {
        id: q.id,
        prompt: q.prompt,
        targetMemberId: q.targetMemberId,
        // 选项只在被追问成员的快照中出现（定向追问）
        options: mine ? q.options : undefined,
        status: q.status,
        revision: q.revision,
        answer: q.answer && (q.answer.memberId === viewer.memberId || viewer.role === "host")
          ? {
            memberId: q.answer.memberId,
            optionId: q.answer.optionId,
            field: q.answer.field,
            // 仅对非个人预算字段向主持人暴露已选数值用于重算，绝不泄露个人预算数额
            value: (q.answer.memberId === viewer.memberId || (viewer.role === "host" && q.answer.field !== "budgetPerPersonFen"))
              ? q.answer.value
              : undefined,
            selfAnswered: !q.answer.optionId
          }
          : undefined
      };
    });
    const privateBlockedMembers = [];
    members.forEach((m) => {
      const inp = inputByMember[m.memberId];
      if (inp && inp.visibility === "private" && !room.privateModeEnabled) {
        privateBlockedMembers.push(m.memberId);
      }
    });
    return {
      roomId: room.roomId,
      revision: room.revision,
      role: viewer.role,
      memberId: viewer.memberId,
      capacity: room.capacity,
      expiresAt: room.expiresAt,
      privateModeEnabled: room.privateModeEnabled,
      privateBlockedMembers,
      members: members.map((m) => {
        const inp = inputByMember[m.memberId];
        const isPublic = Boolean(inp && inp.visibility === "public" && inp.confirmed);
        return {
          memberId: m.memberId,
          role: m.role,
          hasInput: Boolean(inp && inp.confirmed),
          inputVisibility: inp ? inp.visibility : null,
          privateModeBlocked: Boolean(inp && inp.visibility === "private" && !room.privateModeEnabled),
          // 仅成员显式授权 public 时向主持人暴露公开摘要与选定的结构化条件供汇总求解；private 原文绝不跨成员下发！
          publicInput: (viewer.role === "host" && isPublic)
            ? {
              text: inp.text,
              confirmed: true,
              sharedFacts: Array.isArray(inp.sharedFacts) ? inp.sharedFacts : [],
              sharedQuestions: Array.isArray(inp.sharedQuestions) ? inp.sharedQuestions : []
            }
            : undefined,
          // 他人私密输入一律不下发原文；本人输入下发已确认文本
          myInput: m.memberId === viewer.memberId && inp
            ? { text: inp.text, confirmed: inp.confirmed, visibility: inp.visibility }
            : undefined
        };
      }),
      questions,
      publishedProposal: room.publishedProposal ? room.publishedProposal.summary : null
    };
  }

  async function getSnapshot({ roomId, userId }) {
    const room = await getRoomOrThrow(roomId);
    const viewer = await requireMember(room, userId);
    const snap = await redactedSnapshot(room, viewer, storage);
    return { ...snap, nextCursor: room.eventSeq };
  }

  /* ---------------- 增量事件（分角色脱敏 + 游标） ---------------- */
  async function getEvents({ roomId, userId, after }) {
    const room = await getRoomOrThrow(roomId);
    const viewer = await requireMember(room, userId);
    const afterNum = Number(after);
    if (!Number.isInteger(afterNum) || afterNum < 0) {
      throw new RoomError("invalid_input", "游标非法", false);
    }
    if (afterNum > room.eventSeq) {
      // 游标失效：要求重取快照
      return { resync: true, reason: "cursor_ahead", nextCursor: room.eventSeq, events: [] };
    }
    const rows = await storage.events.listAfter(room.roomId, afterNum, 100);
    const visible = rows.filter((ev) => {
      if (ev.visibility === "all") return true;
      if (ev.visibility === "host") return viewer.role === "host";
      return ev.visibility === "member:" + viewer.memberId;
    });
    return {
      events: visible.map((ev) => ({
        schemaVersion: ev.schemaVersion,
        eventId: ev.eventId,
        seq: ev.seq,
        type: ev.type,
        revision: ev.revision,
        occurredAt: ev.occurredAt,
        source: "local",
        payload: ev.payload
      })),
      nextCursor: rows.length ? rows[rows.length - 1].seq : afterNum,
      revision: room.revision
    };
  }

  return {
    createRoom,
    joinRoom,
    submitInput,
    submitAnswer,
    registerQuestion,
    publishProposal,
    leaveRoom,
    closeRoom,
    revokeInvite,
    getSnapshot,
    getEvents
  };
}

export const ROOM_LIMITS = { MAX_MEMBERS, MIN_MEMBERS, DEFAULT_TTL_HOURS, MAX_INPUT_CHARS };
