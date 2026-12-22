/* =====================================================================
 * Lumina 同行 v3.6 —— extensions/v34/risk.js
 * 动态风险计算（纯函数）：
 *  - 返程余量 = 最晚返回时刻 − 预计返回时刻（离开末站限制另算，不混用）
 *  - 分级：高风险 余量 < 0；中风险 0–15 分钟；低风险 > 15 分钟；缺数据单列 unknown
 *  - 事件流去重：同一偏差不重复累计；过期、乱序、重复事件丢弃
 *  - 提醒冷却与风险升级例外
 * 阈值可配置；不显示未校准概率；不虚构天气或路况。
 * ===================================================================== */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("../shared/contracts.js"));
  } else {
    root = root || (typeof self !== "undefined" ? self : globalThis);
    root.Lumina36 = root.Lumina36 || {};
    root.Lumina36.v34risk = factory(root.Lumina36.contracts);
  }
})(typeof self !== "undefined" ? self : this, function (C) {
  "use strict";

  var DEFAULT_THRESHOLDS = { highBelowMin: 0, mediumAboveMin: 15 };
  var DEFAULT_COOLDOWN_MS = 5 * 60 * 1000; // 提醒冷却 5 分钟

  function computeReturnMargin(returnByMin, expectedReturnMin) {
    if (typeof returnByMin !== "number" || typeof expectedReturnMin !== "number") {
      return { unknown: true, marginMin: null };
    }
    return { unknown: false, marginMin: returnByMin - expectedReturnMin };
  }

  function classifyRisk(marginMin, thresholds) {
    var th = thresholds || DEFAULT_THRESHOLDS;
    if (typeof marginMin !== "number" || !isFinite(marginMin)) {
      return { level: "unknown", label: "数据不足", marginMin: null };
    }
    if (marginMin < th.highBelowMin) return { level: "high", label: "高风险：预计超时", marginMin: marginMin };
    if (marginMin <= th.mediumAboveMin) return { level: "medium", label: "中风险：余量紧张", marginMin: marginMin };
    return { level: "low", label: "低风险：余量充足", marginMin: marginMin };
  }

  /* ---------------- 事件流处理 ----------------
   * 输入事件数组（可乱序、重复、过期），输出有效事件与累计延误。
   * 规则：
   *  - occurredAt 晚于 now + 5min 视为过期（时钟偏差容忍），丢弃；
   *  - eventId 重复丢弃；同 key（如同一 delayKey）的偏差不重复累计；
   *  - 风险升级例外：升级中的事件可穿透提醒冷却立即提示。
   */
  function processEvents(rawEvents, options) {
    options = options || {};
    var nowMs = options.nowMs || Date.now();
    var processed = options.processed || { seenEventIds: {}, delayKeys: {} };
    var valid = [];
    var dropped = [];
    (rawEvents || []).forEach(function (ev) {
      if (!C.validateEvent(ev).ok) { dropped.push({ eventId: ev && ev.eventId, reason: "invalid" }); return; }
      var t = Date.parse(ev.occurredAt);
      if (t > nowMs + 5 * 60 * 1000) { dropped.push({ eventId: ev.eventId, reason: "future" }); return; }
      if (processed.seenEventIds[ev.eventId]) { dropped.push({ eventId: ev.eventId, reason: "duplicate" }); return; }
      var dKey = ev.payload && ev.payload.delayKey;
      if (ev.type === "delay_report" && dKey) {
        if (processed.delayKeys[dKey]) { dropped.push({ eventId: ev.eventId, reason: "deviation_repeated" }); return; }
        processed.delayKeys[dKey] = true;
      }
      processed.seenEventIds[ev.eventId] = true;
      valid.push(ev);
    });
    var delayTotal = 0;
    valid.forEach(function (ev) {
      if (ev.type === "delay_report" && typeof ev.payload.delayMin === "number" && ev.payload.delayMin > 0) {
        delayTotal += ev.payload.delayMin;
      }
    });
    return { valid: valid, dropped: dropped, delayTotalMin: delayTotal, processed: processed };
  }

  /* ---------------- 提醒决策（含冷却与升级例外） ---------------- */
  function shouldRemind(riskLevel, lastRemind, options) {
    options = options || {};
    var nowMs = options.nowMs || Date.now();
    var cooldownMs = options.cooldownMs || DEFAULT_COOLDOWN_MS;
    if (riskLevel === "unknown") return { remind: false, reason: "risk_unknown" };
    if (riskLevel === "high") return { remind: true, reason: "escalation_exception" }; // 升级例外穿透冷却
    if (!lastRemind) return { remind: true, reason: "first" };
    if (nowMs - lastRemind >= cooldownMs) return { remind: true, reason: "cooldown_elapsed" };
    return { remind: false, reason: "cooldown_active" };
  }

  /* ---------------- 剩余路程汇总 ---------------- */
  function summarizeRemaining(params) {
    // params: { remainingMin, requiredStayMin, waitingMin, returnLegMin, bufferMin, returnByMin, departLastByMin }
    var p = params || {};
    var parts = {
      remainingMin: typeof p.remainingMin === "number" ? p.remainingMin : null,
      requiredStayMin: typeof p.requiredStayMin === "number" ? p.requiredStayMin : null,
      waitingMin: typeof p.waitingMin === "number" ? p.waitingMin : null,
      returnLegMin: typeof p.returnLegMin === "number" ? p.returnLegMin : null,
      bufferMin: typeof p.bufferMin === "number" ? p.bufferMin : null // 缓冲只算一次
    };
    var anyUnknown = Object.keys(parts).some(function (k) { return parts[k] === null && k !== "departLastByMin"; });
    if (anyUnknown) return { unknown: true, marginMin: null, parts: parts };
    var expected = parts.remainingMin + parts.requiredStayMin + parts.waitingMin + parts.returnLegMin;
    var margin;
    if (typeof p.returnByMin === "number") {
      margin = { unknown: false, marginMin: p.returnByMin - expected - parts.bufferMin, basis: "returnByMin", expectedMin: expected + parts.bufferMin };
    } else if (typeof p.departLastByMin === "number") {
      // 离开末站限制另算：只看各段剩余与离开时刻，不与返程混用
      margin = { unknown: false, marginMin: p.departLastByMin - parts.remainingMin - parts.requiredStayMin - parts.waitingMin, basis: "departLastByMin", expectedMin: expected };
    } else {
      return { unknown: true, marginMin: null, parts: parts };
    }
    return margin;
  }

  return {
    computeReturnMargin: computeReturnMargin,
    classifyRisk: classifyRisk,
    processEvents: processEvents,
    shouldRemind: shouldRemind,
    summarizeRemaining: summarizeRemaining,
    DEFAULT_THRESHOLDS: DEFAULT_THRESHOLDS,
    DEFAULT_COOLDOWN_MS: DEFAULT_COOLDOWN_MS
  };
});
