/* =====================================================================
 * Lumina 同行 v3.6 —— extensions/v32/client.js
 * 同行房间客户端：建房 → 邀请 → 加入 → 提交 → 追问 → 回答 → 确认 → 离开/关闭。
 * 复用现有登录态（token 由注入的 auth 提供）；身份由服务端从会话确定，
 * 客户端绝不自称角色。离线保留本地草稿；版本冲突拉取最新快照后提示确认。
 * ===================================================================== */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("../shared/contracts.js"), require("./sync.js"));
  } else {
    root = root || (typeof self !== "undefined" ? self : globalThis);
    root.Lumina36 = root.Lumina36 || {};
    root.Lumina36.v32client = factory(root.Lumina36.contracts, root.Lumina36.v32sync);
  }
})(typeof self !== "undefined" ? self : this, function (C, Sync) {
  "use strict";

  function createRoomClient(options) {
    options = options || {};
    var transport = options.transport; // { request(method, path, body) -> {status, json} }
    var auth = options.auth || { getToken: function () { return null; } };
    var rng = options.rng || Math.random;
    var storage = options.storage || null; // 本地草稿与待同步队列存储
    var tripId = options.tripId || "trip_default";
    var accountKey = String(options.accountKey || "anon");

    if (!transport || typeof transport.request !== "function") {
      throw new Error("createRoomClient: 需要注入 transport.request");
    }

    function getOutbox() {
      if (!storage || !state.roomId || !Sync.createPersistentOutbox) return null;
      return Sync.createPersistentOutbox(storage, accountKey, state.roomId);
    }

    var state = {
      phase: "idle", // idle | creating | joined | closed | error
      roomId: null,
      memberId: null,
      role: null,
      revision: 0,
      cursor: 0,
      snapshot: null,
      lastError: null,
      sync: null
    };

    function authHeaders() {
      var token = auth.getToken();
      return token ? { Authorization: "Bearer " + token } : {};
    }

    function applySnapshotOrError(status, json) {
      if (status === 401) return { ok: false, error: C.err("permission_denied", "请先登录（复用现有社区登录态）", false) };
      if (status === 403) return { ok: false, error: C.err("permission_denied", json && json.safeMessage || "无权限", false) };
      if (status === 409) return { ok: false, error: C.err("version_conflict", json && json.safeMessage || "版本冲突", false) };
      if (status === 410) return { ok: false, error: C.err("version_expired", json && json.safeMessage || "已过期", false) };
      if (status === 422) return { ok: false, error: C.err("invalid_input", json && json.safeMessage || "输入非法", false) };
      if (status === 429) return { ok: false, error: C.err("rate_limited", "请求过于频繁，请稍后再试", true) };
      if (status >= 500 || status === 0) return { ok: false, error: C.err("offline", "服务暂不可用（本地草稿仍可编辑）", true) };
      return null;
    }

    function nextMutationId(action) {
      return C.newId("mu_" + action, rng);
    }

    var client = {
      getState: function () { return JSON.parse(JSON.stringify(state)); },

      /* ---------------- 建房 ---------------- */
      createRoom: async function (opts) {
        opts = opts || {};
        var res = await transport.request("POST", "/api/lumina/rooms", {
          capacity: opts.capacity || 4,
          ttlHours: opts.ttlHours || 6,
          mutationId: nextMutationId("create")
        }, authHeaders());
        var err = applySnapshotOrError(res.status, res.json);
        if (err) { state.lastError = err.error; state.phase = "error"; return err; }
        state.phase = "joined";
        state.roomId = res.json.roomId;
        state.memberId = res.json.memberId;
        state.role = res.json.role;
        state.revision = res.json.revision;
        state.cursor = res.json.nextCursor || 0;
        return { ok: true, inviteCode: res.json.inviteCode, roomId: state.roomId, role: state.role };
      },

      /* ---------------- 加入 ---------------- */
      joinRoom: async function (inviteCode) {
        var res = await transport.request("POST", "/api/lumina/rooms/join", {
          inviteCode: String(inviteCode || "").toUpperCase(),
          mutationId: nextMutationId("join")
        }, authHeaders());
        var err = applySnapshotOrError(res.status, res.json);
        if (err) { state.lastError = err.error; state.phase = "error"; return err; }
        state.phase = "joined";
        state.roomId = res.json.roomId;
        state.memberId = res.json.memberId;
        state.role = res.json.role;
        state.revision = res.json.revision;
        state.cursor = res.json.nextCursor || 0;
        return { ok: true, roomId: state.roomId, memberId: state.memberId, role: state.role };
      },

      /* ---------------- 拉取分角色快照 ---------------- */
      refreshSnapshot: async function () {
        if (!state.roomId) return { ok: false, error: C.err("invalid_input", "尚未加入房间", false) };
        var res = await transport.request("GET", "/api/lumina/rooms/" + encodeURIComponent(state.roomId), null, authHeaders());
        var err = applySnapshotOrError(res.status, res.json);
        if (err) return err;
        state.snapshot = res.json;
        state.revision = res.json.revision;
        return { ok: true, snapshot: res.json };
      },

      /* ---------------- 提交本人已确认输入 ---------------- */
      submitInput: async function (input) {
        if (!state.roomId) return { ok: false, error: C.err("invalid_input", "尚未加入房间", false) };
        if (!input || input.confirmed !== true) {
          return { ok: false, error: C.err("permission_denied", "仅可提交本人已确认的输入", false) };
        }
        var vis = input.visibility || "private";
        var payloadInput = { text: input.text, visibility: vis, confirmed: true, consentScope: input.consentScope || "interpret_text_only" };
        if (vis === "public") {
          if (Array.isArray(input.sharedFacts)) payloadInput.sharedFacts = input.sharedFacts;
          if (Array.isArray(input.sharedQuestions)) payloadInput.sharedQuestions = input.sharedQuestions;
        }
        var res = await transport.request("POST", "/api/lumina/rooms/" + encodeURIComponent(state.roomId) + "/inputs", {
          memberId: state.memberId,
          input: payloadInput,
          baseRevision: state.revision,
          mutationId: nextMutationId("input")
        }, authHeaders());
        var err = applySnapshotOrError(res.status, res.json);
        if (err) {
          // 版本冲突：不盲目覆盖，提示拉取最新
          return err;
        }
        state.revision = res.json.revision;
        state.cursor = res.json.nextCursor || state.cursor;
        return { ok: true, revision: res.json.revision };
      },

      /* ---------------- 回答定向问题 ---------------- */
      submitAnswer: async function (questionId, optionId, selfText) {
        if (!state.roomId) return { ok: false, error: C.err("invalid_input", "尚未加入房间", false) };
        var res = await transport.request("POST", "/api/lumina/rooms/" + encodeURIComponent(state.roomId) + "/answers", {
          questionId: questionId,
          optionId: optionId || null,
          selfText: selfText || null,
          baseRevision: state.revision,
          mutationId: nextMutationId("answer")
        }, authHeaders());
        var err = applySnapshotOrError(res.status, res.json);
        if (err) return err;
        state.revision = res.json.revision;
        state.cursor = res.json.nextCursor || state.cursor;
        return { ok: true, revision: res.json.revision };
      },

      /* ---------------- 主持人登记追问 / 发布已验证方案 ---------------- */
      registerQuestion: async function (question) {
        if (!state.roomId) return { ok: false, error: C.err("invalid_input", "尚未加入房间", false) };
        var res = await transport.request("POST", "/api/lumina/rooms/" + encodeURIComponent(state.roomId) + "/questions", {
          question: question,
          baseRevision: state.revision,
          mutationId: nextMutationId("question")
        }, authHeaders());
        var err = applySnapshotOrError(res.status, res.json);
        if (err) return err;
        state.revision = res.json.revision;
        return { ok: true, revision: res.json.revision };
      },

      publishProposal: async function (proposal, opts) {
        opts = opts || {};
        if (!state.roomId) return { ok: false, error: C.err("invalid_input", "尚未加入房间", false) };
        if (!proposal || proposal.hardCheck !== true) {
          return { ok: false, error: C.err("invalid_input", "方案必须先通过硬约束复验", false) };
        }
        var muId = opts.mutationId || nextMutationId("publish");
        var baseRev = typeof opts.baseRevision === "number" ? opts.baseRevision : state.revision;
        var res;
        try {
          res = await transport.request("POST", "/api/lumina/rooms/" + encodeURIComponent(state.roomId) + "/publish", {
            proposalId: proposal.proposalId,
            proposal: proposal,
            baseRevision: baseRev,
            mutationId: muId
          }, authHeaders());
        } catch (netErr) {
          return { ok: false, error: C.err("offline", "网络异常，已保留待同步记录（不丢弃本地变更）", true), mutationId: muId, baseRevision: baseRev };
        }
        var err = applySnapshotOrError(res.status, res.json);
        if (err) {
          if (res.status === 401 || res.status === 403) {
            if (state.sync) state.sync.stop();
          }
          err.httpStatus = res.status;
          err.mutationId = muId;
          err.baseRevision = baseRev;
          return err;
        }
        state.revision = res.json.revision;
        state.cursor = res.json.nextCursor || state.cursor;
        return { ok: true, revision: res.json.revision, mutationId: muId };
      },

      /**
       * v3.6.1-rc2 持久化离线队列发布：
       * 先将稳定 mutationId / proposalId / baseRoomRevision 写入本地存储，再发请求；
       * 断网或丢响应时保留原 mutationId，恢复联网/重启后按原 ID 幂等重试；
       * 409 标记冲突并拉取最新快照；401 停止同步等待重登。
       */
      publishOrQueue: async function (proposal) {
        if (!state.roomId) return { ok: false, error: C.err("invalid_input", "尚未加入房间", false) };
        if (!proposal || proposal.hardCheck !== true) {
          return { ok: false, error: C.err("invalid_input", "方案必须先通过硬约束复验", false) };
        }
        var muId = nextMutationId("publish");
        var baseRev = state.revision;
        var ob = getOutbox();
        if (ob) {
          var enq = ob.enqueue({
            mutationId: muId,
            proposalId: proposal.proposalId,
            baseRoomRevision: baseRev,
            proposal: proposal
          });
          if (!enq.ok) return enq;
          muId = enq.item.mutationId;
          baseRev = enq.item.baseRoomRevision;
        }
        var res = await client.publishProposal(proposal, { mutationId: muId, baseRevision: baseRev });
        if (res.ok) {
          if (ob) ob.remove(muId);
          return { ok: true, revision: res.revision, mutationId: muId, queued: false };
        }
        if (res.error && res.error.code === "version_conflict") {
          if (ob) ob.updateState(muId, "conflict", res.error.safeMessage);
          await client.refreshSnapshot();
          return { ok: false, conflict: true, queued: true, mutationId: muId, error: res.error };
        }
        if (res.error && res.error.code === "permission_denied") {
          if (ob) ob.updateState(muId, "auth_required", res.error.safeMessage);
          return { ok: false, authExpired: true, queued: true, mutationId: muId, error: res.error };
        }
        return { ok: false, queued: true, retryable: true, mutationId: muId, baseRevision: baseRev, error: res.error };
      },

      getOutboxItems: function () {
        var ob = getOutbox();
        return ob ? ob.list() : [];
      },

      flushOutbox: async function () {
        var ob = getOutbox();
        if (!ob) return { ok: true, flushed: 0, remaining: 0 };
        var items = ob.list();
        var flushed = 0;
        var conflicts = 0;
        var authBlocked = false;
        for (var i = 0; i < items.length; i++) {
          var it = items[i];
          if (it.accountKey !== accountKey || it.roomId !== state.roomId) continue;
          if (it.state === "conflict") { conflicts++; continue; }
          var r = await client.publishProposal(it.proposal, { mutationId: it.mutationId, baseRevision: it.baseRoomRevision });
          if (r.ok) {
            ob.remove(it.mutationId);
            flushed++;
          } else if (r.error && r.error.code === "version_conflict") {
            ob.updateState(it.mutationId, "conflict", r.error.safeMessage);
            conflicts++;
            await client.refreshSnapshot();
          } else if (r.error && r.error.code === "permission_denied") {
            ob.updateState(it.mutationId, "auth_required", r.error.safeMessage);
            authBlocked = true;
            break;
          } else {
            break; // 仍离线，保留原 mutationId 等待下次重连
          }
        }
        return {
          ok: !authBlocked && conflicts === 0,
          flushed: flushed,
          conflicts: conflicts,
          authBlocked: authBlocked,
          remaining: ob.list().length
        };
      },

      /* ---------------- 离开 / 关闭 ---------------- */
      leave: async function () {
        if (!state.roomId) return { ok: false, error: C.err("invalid_input", "尚未加入房间", false) };
        var res = await transport.request("POST", "/api/lumina/rooms/" + encodeURIComponent(state.roomId) + "/leave", {
          baseRevision: state.revision,
          mutationId: nextMutationId("leave")
        }, authHeaders());
        var err = applySnapshotOrError(res.status, res.json);
        if (err) return err;
        state.revision = res.json.revision;
        state.phase = "closed";
        if (state.sync) state.sync.stop();
        return { ok: true };
      },

      close: async function () {
        if (!state.roomId) return { ok: false, error: C.err("invalid_input", "尚未加入房间", false) };
        var res = await transport.request("POST", "/api/lumina/rooms/" + encodeURIComponent(state.roomId) + "/close", {
          baseRevision: state.revision,
          mutationId: nextMutationId("close")
        }, authHeaders());
        var err = applySnapshotOrError(res.status, res.json);
        if (err) return err;
        state.phase = "closed";
        if (state.sync) state.sync.stop();
        return { ok: true };
      },

      /* ---------------- 增量同步（HTTP 轮询，前台） ---------------- */
      startSync: function (pollingOptions) {
        if (!state.roomId) return { ok: false, error: C.err("invalid_input", "尚未加入房间", false) };
        if (state.sync) state.sync.dispose();
        state.sync = Sync.createSyncLoop(Object.assign({
          fetch: transport.fetchFn || null,
          buildUrl: function (cursor) {
            return "/api/lumina/rooms/" + encodeURIComponent(state.roomId) + "/events?after=" + cursor;
          },
          buildRequest: function () { return { method: "GET", headers: authHeaders() }; }
        }, pollingOptions || {}));
        state.sync.onEvent(function (ev) {
          if (ev.type === "event" && ev.event) {
            state.cursor = Math.max(state.cursor, ev.event.seq);
            if (typeof ev.event.revision === "number") {
              state.revision = Math.max(state.revision, ev.event.revision);
            }
          }
        });
        state.sync.start(state.cursor);
        return { ok: true, transport: state.sync.getState().transport };
      },

      stopSync: function () {
        if (state.sync) { state.sync.stop(); return { ok: true }; }
        return { ok: false, stale: true };
      },

      /* ---------------- 断线重连：恢复房间会话 + 刷新快照 + 自动按原 mutationId 补发队列 ---------------- */
      restoreSession: function (roomId, memberId, role, revision) {
        state.roomId = roomId;
        state.memberId = memberId || null;
        state.role = role || null;
        state.revision = typeof revision === "number" ? revision : 0;
        state.phase = "joined";
      },
      reconnect: async function () {
        var snap = await this.refreshSnapshot();
        if (!snap.ok) return snap;
        var flushRes = await this.flushOutbox();
        if (state.sync) {
          await state.sync.reconnect(state.cursor);
        } else {
          this.startSync();
        }
        return { ok: true, revision: state.revision, outbox: flushRes };
      },

      /* ---------------- 离线草稿 ---------------- */
      saveDraft: function (text) {
        var draft = Sync.createOfflineDraft(storage, tripId + ":" + (state.roomId || "local"));
        return draft.save(text);
      },
      loadDraft: function () {
        var draft = Sync.createOfflineDraft(storage, tripId + ":" + (state.roomId || "local"));
        return draft.load();
      },

      dispose: function () {
        if (state.sync) state.sync.dispose();
        state.sync = null;
        state.phase = "closed";
      }
    };

    return client;
  }

  return { createRoomClient: createRoomClient };
});
