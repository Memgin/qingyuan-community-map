/* =====================================================================
 * Lumina 同行 v3.6 —— extensions/v36/watch-preview.js
 * 模拟手表（开发模式）：可双向运行的本地模拟接收端。
 *  - 显示下行消息（下一站/提醒/风险摘要/追问）；
 *  - 可回传已读、延后提醒、选择答案、请求调整；
 *  - 可模拟断连与重放事件；
 *  - 显著标注「模拟」，生产默认不启用。
 * 正式界面（未配置真实设备时）显示「设备能力未接入」。
 * ===================================================================== */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("../shared/contracts.js"), require("./protocol.js"));
  } else {
    root = root || (typeof self !== "undefined" ? self : globalThis);
    root.Lumina36 = root.Lumina36 || {};
    root.Lumina36.v36watch = factory(root.Lumina36.contracts, root.Lumina36.v36protocol);
  }
})(typeof self !== "undefined" ? self : this, function (C, P) {
  "use strict";

  /* 创建模拟手表：同时扮演 Transport（手机侧注入）与 Watch UI 模型 */
  function createSimulatedWatch(options) {
    options = options || {};
    var rng = options.rng || Math.random;
    var nowMs = options.nowMs || function () { return Date.now(); };
    var deviceId = options.deviceId || "watch-sim-01";
    var connected = false;
    var sendToPhone = options.onSendToPhone || null; // 手表 → 手机 的上行通道（由 hub.onDeviceMessage 消费）

    var watch = {
      deviceId: deviceId,
      isSimulated: true,      // 显著标记
      label: "模拟手表（开发模式）",
      inbox: [],              // 收到的下行消息
      readIds: {},
      snoozedIds: {},
      droppedIds: {},
      eventLog: [],

      _log: function (type, detail) {
        watch.eventLog.push({ type: type, atMs: nowMs(), detail: detail || null });
        if (watch.eventLog.length > 200) watch.eventLog.shift();
      },

      /* ---------------- 手机侧注入的 transport ---------------- */
      transport: {
        send: function (msg, onResult) {
          if (!connected) {
            onResult({ ok: false, reason: "disconnected" });
            return;
          }
          var v = P.validateMessage(msg);
          if (!v.ok) { onResult({ ok: false, reason: "invalid" }); return; }
          if (msg.expiresAtMs <= nowMs()) {
            watch._log("expired_dropped", { messageId: msg.messageId });
            onResult({ ok: true }); // 过期消息丢弃但链路成功（不阻塞队列）
            return;
          }
          if (watch.droppedIds[msg.messageId]) {
            onResult({ ok: true });
            return;
          }
          watch.inbox.push(msg);
          watch._log("received", { messageId: msg.messageId, type: msg.type });
          onResult({ ok: true });
        }
      },

      /* ---------------- 手表侧操作 ---------------- */
      connect: function () {
        connected = true;
        watch._log("connected", null);
        return { ok: true };
      },
      disconnect: function () {
        connected = false;
        watch._log("disconnected", null);
        return { ok: true };
      },
      isConnected: function () { return connected; },

      getInbox: function () { return JSON.parse(JSON.stringify(watch.inbox)); },
      latest: function (type) {
        for (var i = watch.inbox.length - 1; i >= 0; i--) {
          if (!type || watch.inbox[i].type === type) return JSON.parse(JSON.stringify(watch.inbox[i]));
        }
        return null;
      },

      /* 已读：不会更改路线（仅回执语义） */
      markRead: function (messageId) {
        var msg = watch.inbox.find(function (m) { return m.messageId === messageId; });
        if (!msg) return { ok: false, error: C.err("not_found", "无该消息", false) };
        watch.readIds[messageId] = true;
        var ack = P.ackOf(msg, { rng: rng, nowMs: nowMs() });
        watch._log("read_ack", { messageId: messageId });
        if (sendToPhone) sendToPhone(ack);
        return { ok: true, note: "已读不会更改路线" };
      },

      /* 延后提醒 */
      snooze: function (messageId, minutes) {
        var msg = watch.inbox.find(function (m) { return m.messageId === messageId; });
        if (!msg) return { ok: false, error: C.err("not_found", "无该消息", false) };
        watch.snoozedIds[messageId] = (watch.snoozedIds[messageId] || 0) + 1;
        var up = P.makeMessage(P.TYPES.SNOOZE_REMINDER, { tripId: msg.tripId, revision: msg.revision }, deviceId,
          { refMessageId: messageId, snoozeMin: Math.max(1, Math.min(30, minutes || 5)) },
          { rng: rng, nowMs: nowMs() });
        watch._log("snooze", { messageId: messageId, snoozeMin: up.payload.snoozeMin });
        if (sendToPhone) sendToPhone(up);
        return { ok: true };
      },

      /* 选择答案（定向追问的回传） */
      selectAnswer: function (questionMessageId, optionId) {
        var msg = watch.inbox.find(function (m) { return m.messageId === questionMessageId; });
        if (!msg || msg.type !== P.TYPES.DIRECTED_QUESTION) {
          return { ok: false, error: C.err("not_found", "无该追问消息", false) };
        }
        var up = P.makeMessage(P.TYPES.ANSWER_SELECT, { tripId: msg.tripId, revision: msg.revision }, deviceId,
          { refMessageId: questionMessageId, optionId: String(optionId || "").slice(0, 24) },
          { rng: rng, nowMs: nowMs() });
        watch._log("answer_select", { questionId: questionMessageId, optionId: optionId });
        if (sendToPhone) sendToPhone(up);
        return { ok: true, note: "答案回手机确认后才会产生新版本" };
      },

      /* 请求调整（路线变更必须回手机确认） */
      requestAdjust: function (reason) {
        if (!connected) return { ok: false, error: C.err("offline", "手表离线，无法请求调整", true) };
        var tripRef = options.tripRef || { tripId: "trip_default", revision: 0 };
        var up = P.makeMessage(P.TYPES.REQUEST_ADJUST, tripRef, deviceId,
          { reason: String(reason || "手表请求调整").slice(0, 60) },
          { rng: rng, nowMs: nowMs() });
        watch._log("request_adjust", { reason: up.payload.reason });
        if (sendToPhone) sendToPhone(up);
        return { ok: true, note: "路线变更必须回手机确认" };
      },

      /* 模拟断连（对某条消息置为丢弃，模拟失败路径） */
      simulateDrop: function (messageId) {
        watch.droppedIds[messageId] = true;
        watch._log("simulate_drop", { messageId: messageId });
        return { ok: true };
      },

      /* 重放事件（开发模式诊断） */
      getEventLog: function () { return JSON.parse(JSON.stringify(watch.eventLog)); },

      clearInbox: function () { watch.inbox = []; return { ok: true }; }
    };
    return watch;
  }

  /* 正式界面提示（未配置真实设备） */
  function unavailableNotice() {
    return {
      title: "设备能力未接入",
      detail: "未检测到已配对的真实手表通道。设备协同的开发能力仅在开发模式的「模拟手表」面板中提供；接入真实设备需厂商 SDK、配对与权限清单（见 HANDOFF.md）。",
      devPanelAvailable: true
    };
  }

  return {
    createSimulatedWatch: createSimulatedWatch,
    unavailableNotice: unavailableNotice
  };
});
