/* =====================================================================
 * Lumina 同行 v3.6 —— extensions/v36/protocol.js
 * 手机 ↔ 手表消息协议（手机为权威数据源）：
 *  下行：下一站、出发提醒、风险摘要、定向追问。
 *  上行：已读、延后提醒、选择答案、请求调整（路线变更必须回手机确认）。
 * 禁止下发：聊天原文、个人预算、完整坐标轨迹、支付明细。
 * 消息字段：版本、唯一 ID、过期时间、目标设备、行程及版本。
 * 确认回执（ack）与用户同意（consent）分离。
 * 实际传输须由受信已配对通道提供身份——消息字段本身不能证明身份。
 * ===================================================================== */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("../shared/contracts.js"));
  } else {
    root = root || (typeof self !== "undefined" ? self : globalThis);
    root.Lumina36 = root.Lumina36 || {};
    root.Lumina36.v36protocol = factory(root.Lumina36.contracts);
  }
})(typeof self !== "undefined" ? self : this, function (C) {
  "use strict";

  var SCHEMA = 1;
  var TYPES = {
    // 下行（手机 → 手表）
    NEXT_STOP: "next_stop",
    DEPART_REMINDER: "depart_reminder",
    RISK_SUMMARY: "risk_summary",
    DIRECTED_QUESTION: "directed_question",
    // 上行（手表 → 手机）
    READ_ACK: "read_ack",
    SNOOZE_REMINDER: "snooze_reminder",
    ANSWER_SELECT: "answer_select",
    REQUEST_ADJUST: "request_adjust"
  };

  var DEVICE_STATES = { disconnected: true, connecting: true, connected: true, offline: true, unbound: true };

  /* 类型值集合（msg.type 存的是值，如 "next_stop"） */
  var TYPE_VALUES = {};
  Object.keys(TYPES).forEach(function (k) { TYPE_VALUES[TYPES[k]] = true; });

  var FORBIDDEN_PAYLOAD_KEYS = ["chatText", "budgetFen", "budgetTotalFen", "paymentFen", "track", "rawRoute"];

  function validateMessage(msg) {
    if (!msg || typeof msg !== "object") return { ok: false, reason: "消息不是对象" };
    if (msg.schemaVersion !== SCHEMA) return { ok: false, reason: "schemaVersion 不受支持" };
    if (typeof msg.messageId !== "string" || !msg.messageId.length || msg.messageId.length > 64) {
      return { ok: false, reason: "messageId 非法" };
    }
    if (!TYPE_VALUES[msg.type]) return { ok: false, reason: "未知消息类型：" + msg.type };
    if (typeof msg.tripId !== "string" || !msg.tripId.length) return { ok: false, reason: "tripId 非法" };
    if (!Number.isInteger(msg.revision) || msg.revision < 0) return { ok: false, reason: "revision 非法" };
    if (typeof msg.deviceId !== "string" || !msg.deviceId.length) return { ok: false, reason: "目标设备缺失" };
    if (!Number.isInteger(msg.expiresAtMs) || msg.expiresAtMs <= 0) return { ok: false, reason: "过期时间缺失" };
    if (!msg.payload || typeof msg.payload !== "object") return { ok: false, reason: "payload 缺失" };
    // 禁止内容白名单外泄（结构性检查）
    for (var i = 0; i < FORBIDDEN_PAYLOAD_KEYS.length; i++) {
      if (msg.payload[FORBIDDEN_PAYLOAD_KEYS[i]] !== undefined) {
        return { ok: false, reason: "payload 含禁止下发的字段：" + FORBIDDEN_PAYLOAD_KEYS[i] };
      }
    }
    return { ok: true };
  }

  function makeMessage(type, trip, deviceId, payload, options) {
    options = options || {};
    var msg = {
      schemaVersion: SCHEMA,
      messageId: C.newId("msg", options.rng),
      type: type,
      tripId: trip.tripId,
      revision: trip.revision || 0,
      deviceId: deviceId,
      createdAtMs: options.nowMs || Date.now(),
      expiresAtMs: (options.nowMs || Date.now()) + (options.ttlMs || 10 * 60 * 1000),
      payload: payload && typeof payload === "object" ? payload : {},
      requiresPhoneConfirm: type === TYPES.REQUEST_ADJUST || type === TYPES.ANSWER_SELECT
        ? false // 上行到手机后是否产生新版本由手机确认，不因消息本身生效
        : false
    };
    var v = validateMessage(msg);
    if (!v.ok) throw new Error("makeMessage: " + v.reason);
    return msg;
  }

  function isExpired(msg, nowMs) {
    return !msg || Date.now !== undefined && msg.expiresAtMs <= (nowMs || Date.now());
  }

  /* 确认回执与用户同意分离：ack 只代表设备收到，consent 才产生新版本 */
  function ackOf(msg, options) {
    return {
      schemaVersion: SCHEMA,
      messageId: C.newId("ack", options && options.rng),
      refMessageId: msg.messageId,
      type: "ack",
      tripId: msg.tripId,
      revision: msg.revision,
      deviceId: msg.deviceId,
      atMs: (options && options.nowMs) || Date.now(),
      note: "ack 仅代表设备收到消息，不代表用户同意任何变更"
    };
  }

  return {
    SCHEMA: SCHEMA,
    TYPES: TYPES,
    DEVICE_STATES: DEVICE_STATES,
    FORBIDDEN_PAYLOAD_KEYS: FORBIDDEN_PAYLOAD_KEYS,
    validateMessage: validateMessage,
    makeMessage: makeMessage,
    isExpired: isExpired,
    ackOf: ackOf
  };
});
