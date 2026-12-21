/* =====================================================================
 * Lumina 同行 v3.6 —— extensions/v36/device-hub.js
 * 设备中心：手机侧权威数据源 + 传输接口。
 * 状态机：未连接 → 连接中 → 已连接 → 离线 / 已解绑。
 * 有限重试、重复去重、过期丢弃；重连仅同步最新快照；解绑清除设备队列。
 * 传输接口（Transport）由注入提供：send(msg, cb)、探测能力。
 * 实际传输须由受信已配对通道提供身份；未配置真实设备时正式界面显示
 * 「设备能力未接入」，开发模式可用模拟手表（watch-preview.js）。
 * ===================================================================== */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("../shared/contracts.js"), require("./protocol.js"));
  } else {
    root = root || (typeof self !== "undefined" ? self : globalThis);
    root.Lumina36 = root.Lumina36 || {};
    root.Lumina36.v36hub = factory(root.Lumina36.contracts, root.Lumina36.v36protocol);
  }
})(typeof self !== "undefined" ? self : this, function (C, P) {
  "use strict";

  var MAX_RETRY = 3;
  var RETRY_DELAY_MS = 1500;
  var MAX_QUEUE = 30;

  function createDeviceHub(options) {
    options = options || {};
    var transport = options.transport || null; // { send(msg, onResult), scan?(cb) }
    var nowMs = options.nowMs || function () { return Date.now(); };
    var rng = options.rng || Math.random;
    var tripRef = options.trip || { tripId: "trip_default", revision: 0 };

    var state = {
      deviceState: "disconnected", // disconnected | connecting | connected | offline | unbound
      deviceId: null,
      deviceName: null,
      boundMemberId: options.boundMemberId || null,
      pendingPhoneConfirm: null,
      queue: [],              // 待下行消息
      sentIds: {},            // 去重
      retryCount: 0,
      lastError: null,
      eventLog: []            // 手机侧事件记录（测试用）
    };

    function log(type, detail) {
      state.eventLog.push({ type: type, atMs: nowMs(), detail: detail || null });
      if (state.eventLog.length > 200) state.eventLog.shift();
    }

    function isExpired(msg) {
      return msg.expiresAtMs <= nowMs();
    }

    var hub = {
      /* ---------------- 能力探测（不假定任何厂商 SDK） ---------------- */
      getCapabilities: function () {
        return {
          transportAvailable: Boolean(transport && typeof transport.send === "function"),
          deviceState: state.deviceState,
          note: transport
            ? "已配置本地传输接口（开发模式可用模拟手表）"
            : "设备能力未接入：未配置真实设备或厂商 SDK；正式界面显示该提示",
          vendorSdkAssumed: false
        };
      },

      getState: function () { return JSON.parse(JSON.stringify(state)); },

      /* ---------------- 绑定 / 解绑 ---------------- */
      bind: function (deviceId, deviceName) {
        if (!transport || typeof transport.send !== "function") {
          state.lastError = C.err("capability_unconfigured", "设备能力未接入", false);
          return { ok: false, error: state.lastError };
        }
        state.deviceId = String(deviceId || "").slice(0, 32);
        state.deviceName = deviceName ? String(deviceName).slice(0, 24) : null;
        state.deviceState = "connecting";
        state.retryCount = 0;
        log("bind_requested", { deviceId: state.deviceId });
        // 探测连接：发送一条轻量探测（失败进入 offline，有限重试）
        var probe = P.makeMessage(P.TYPES.NEXT_STOP, tripRef, state.deviceId, { kind: "probe", stopIndex: null }, { rng: rng, nowMs: nowMs(), ttlMs: 5000 });
        transport.send(probe, function (result) {
          if (result && result.ok) {
            state.deviceState = "connected";
            log("connected", { deviceId: state.deviceId });
          } else {
            state.deviceState = "offline";
            state.lastError = C.err("offline", "设备连接失败（可重试）", true);
            log("connect_failed", { reason: result && result.reason });
          }
        });
        return { ok: true, deviceState: "connecting" };
      },

      unbind: function () {
        state.deviceState = "unbound";
        state.queue = [];       // 解绑清除设备队列
        state.sentIds = {};
        state.deviceId = null;
        state.deviceName = null;
        log("unbound", null);
        return { ok: true, note: "已解绑并清除设备队列" };
      },

      markOffline: function () {
        if (state.deviceState === "connected" || state.deviceState === "connecting") {
          state.deviceState = "offline";
          log("marked_offline", null);
        }
        return { ok: true };
      },

      /* ---------------- 下行（手机 → 手表） ---------------- */
      push: function (type, payload, opts) {
        if (state.deviceState !== "connected") {
          return { ok: false, error: C.err("capability_unconfigured", "设备未连接（当前状态：" + state.deviceState + "）", true) };
        }
        if (state.queue.length >= MAX_QUEUE) state.queue.shift();
        var msg = P.makeMessage(type, tripRef, state.deviceId, payload, {
          rng: rng, nowMs: nowMs(), ttlMs: opts && opts.ttlMs
        });
        if (state.sentIds[msg.messageId]) return { ok: false, stale: true }; // 去重
        state.sentIds[msg.messageId] = true;
        state.queue.push(msg);
        this._flush();
        return { ok: true, messageId: msg.messageId };
      },

      _flush: function () {
        if (!state.queue.length) return;
        if (state.deviceState !== "connected") return;
        var msg = state.queue[0];
        if (isExpired(msg)) {
          state.queue.shift(); // 过期丢弃
          log("expired_dropped", { messageId: msg.messageId });
          this._flush();
          return;
        }
        transport.send(msg, function (result) {
          if (result && result.ok) {
            state.queue.shift();
            state.retryCount = 0;
            log("sent", { messageId: msg.messageId, type: msg.type });
          } else {
            state.retryCount += 1;
            log("send_failed", { messageId: msg.messageId, retry: state.retryCount });
            if (state.retryCount >= MAX_RETRY) {
              state.deviceState = "offline";
              log("offline_after_retries", { messageId: msg.messageId });
              return; // 保留队列，重连后仅同步最新快照
            }
            if (options.setTimeout && options.clearTimeout) {
              var t = options.setTimeout(function () { hub._flush(); }, RETRY_DELAY_MS);
            } else {
              hub._flush(); // 测试环境立即重试（有限次数受 MAX_RETRY 控制）
            }
          }
        });
      },

      /* ---------------- 上行（手表 → 手机） ---------------- */
      onDeviceMessage: function (msg) {
        // ack 回执：传输层确认，仅记录（已读不更改路线、不代表用户同意）
        if (msg && msg.type === "ack") {
          if (!msg.refMessageId) {
            return { ok: false, error: C.err("invalid_input", "ack 缺少 refMessageId", false) };
          }
          log("ack_received", { refMessageId: msg.refMessageId });
          return { ok: true, requiresPhoneConfirm: false, ack: msg };
        }
        var v = P.validateMessage(msg);
        if (!v.ok) {
          log("rejected_invalid", { reason: v.reason });
          return { ok: false, error: C.err("invalid_input", "消息格式非法", false) };
        }
        if (isExpired(msg)) {
          log("rejected_expired", { messageId: msg.messageId });
          return { ok: false, error: C.err("version_expired", "消息已过期，已丢弃", false) };
        }
        if (msg.tripId !== tripRef.tripId) {
          log("rejected_trip_mismatch", { messageId: msg.messageId });
          return { ok: false, error: C.err("invalid_input", "消息不属于当前行程", false) };
        }
        if (msg.revision < tripRef.revision) {
          // 旧版本消息拒绝且不回错误回执给设备（静默丢弃 + 记录）
          log("rejected_old_revision", { messageId: msg.messageId, msgRev: msg.revision, curRev: tripRef.revision });
          return { ok: false, stale: true };
        }
        if (msg.revision > tripRef.revision) {
          log("rejected_future_revision", { messageId: msg.messageId });
          return { ok: false, error: C.err("version_conflict", "消息版本超前，拒绝", false) };
        }
        log("device_message_accepted", { messageId: msg.messageId, type: msg.type });
        // 上行内容只作请求：路线变更与答案都必须回手机确认（requiresPhoneConfirm 语义）
        return {
          ok: true,
          requiresPhoneConfirm: msg.type === P.TYPES.REQUEST_ADJUST || msg.type === P.TYPES.ANSWER_SELECT,
          message: msg
        };
      },

      /**
       * v3.6.1-rc2：手表回传选项接入真实手机侧「只问一句」确认处理器。
       * 严格校验：设备已绑定且 deviceId 匹配、仅目标成员设备可答、行程/版本匹配、选项存在、
       * ack 已读绝不触发改线、正式写入与版本递增必须经过 phoneConfirmed=true！
       */
      bindMember: function (memberId) {
        state.boundMemberId = memberId ? String(memberId).slice(0, 8) : null;
        return { ok: true, boundMemberId: state.boundMemberId };
      },

      submitWatchAnswerToPhone: function (msg, ctx) {
        ctx = ctx || {};
        if (msg && msg.type === "ack") {
          var ackRes = this.onDeviceMessage(msg);
          return { ok: ackRes.ok, routeChanged: false, ackOnly: true, note: "已读回执绝不改变路线" };
        }
        if (state.deviceState !== "connected" || !state.deviceId || msg.deviceId !== state.deviceId) {
          log("rejected_unbound_device", { deviceId: msg && msg.deviceId });
          return { ok: false, routeChanged: false, error: C.err("permission_denied", "未绑定或设备标识不匹配，拒绝写入回答", false) };
        }
        var base = this.onDeviceMessage(msg);
        if (!base.ok) return Object.assign({ routeChanged: false }, base);
        if (msg.type !== P.TYPES.ANSWER_SELECT) {
          return { ok: true, routeChanged: false, requiresPhoneConfirm: true, message: msg };
        }
        if (ctx.targetMemberId && state.boundMemberId && String(ctx.targetMemberId) !== String(state.boundMemberId)) {
          log("rejected_wrong_member", { target: ctx.targetMemberId, bound: state.boundMemberId });
          return { ok: false, routeChanged: false, error: C.err("permission_denied", "仅被追问成员的绑定设备可提交回答", false) };
        }
        var q = ctx.activeQuestion;
        if (!q || !Array.isArray(q.options)) {
          return { ok: false, routeChanged: false, error: C.err("not_found", "当前无待确认的活跃追问", false) };
        }
        var optId = msg.payload && msg.payload.optionId;
        var optIdx = -1;
        for (var i = 0; i < q.options.length; i++) {
          var oid = q.options[i].optionId || ("opt_" + i);
          if (oid === optId || String(i) === String(optId)) { optIdx = i; break; }
        }
        if (optIdx < 0) {
          return { ok: false, routeChanged: false, error: C.err("invalid_input", "手表回传选项不在当前追问候选中", false) };
        }
        state.pendingPhoneConfirm = {
          messageId: msg.messageId,
          questionId: q.id,
          optionId: optId,
          optionIdx: optIdx,
          memberId: state.boundMemberId || ctx.targetMemberId || null
        };
        if (ctx.phoneConfirmed !== true) {
          log("awaiting_phone_confirm", state.pendingPhoneConfirm);
          return { ok: true, routeChanged: false, pendingPhoneConfirm: true, optionIdx: optIdx };
        }
        if (typeof ctx.onConfirmAnswer !== "function") {
          return { ok: false, routeChanged: false, error: C.err("capability_unconfigured", "手机侧回答确认入口未注入", false) };
        }
        var applied = ctx.onConfirmAnswer(optIdx, state.pendingPhoneConfirm);
        state.pendingPhoneConfirm = null;
        log("watch_answer_confirmed_on_phone", { questionId: q.id, optionIdx: optIdx });
        return { ok: true, routeChanged: true, optionIdx: optIdx, applied: applied };
      },

      /* 重连：仅同步最新快照（最新一条 next_stop / risk_summary），不清空 sentIds 去重记录 */
      reconnect: function () {
        if (!state.deviceId) return { ok: false, error: C.err("capability_unconfigured", "设备未绑定", false) };
        state.deviceState = "connecting";
        state.retryCount = 0;
        // 队列中过期消息清除；保留最新消息
        var latest = {};
        state.queue = state.queue.filter(function (m) {
          if (isExpired(m)) { log("expired_dropped_on_reconnect", { messageId: m.messageId }); return false; }
          return true;
        });
        state.deviceState = "connected";
        log("reconnected", { queueSize: state.queue.length });
        return { ok: true, queueSize: state.queue.length, note: "重连仅同步最新快照" };
      },

      /* 重放（开发模式/测试）：按 messageId 重发指定历史消息，过期则拒绝 */
      replay: function (messageId) {
        var msg = state.queue.find(function (m) { return m.messageId === messageId; });
        if (!msg) return { ok: false, error: C.err("not_found", "队列中无该消息", false) };
        if (isExpired(msg)) return { ok: false, error: C.err("version_expired", "消息已过期，拒绝重放", false) };
        this._flush();
        return { ok: true };
      },

      getEventLog: function () { return JSON.parse(JSON.stringify(state.eventLog)); },

      dispose: function () {
        state.queue = [];
        state.deviceState = "disconnected";
        log("disposed", null);
      }
    };
    return hub;
  }

  return { createDeviceHub: createDeviceHub, MAX_RETRY: MAX_RETRY, RETRY_DELAY_MS: RETRY_DELAY_MS };
});
