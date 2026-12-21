/* =====================================================================
 * Lumina 同行 v3.6 —— extensions/v35/confidence.js
 * 社区可信度：对地点营业、价格、无障碍设施分别做证据评估。
 * 区分来源、更新时间、独立佐证数与冲突，输出：
 *   recently_verified / unverified / conflicting / outdated + 理由。
 * 无来源保持 unknown；不以热度或好评替代事实。
 * ===================================================================== */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("../shared/contracts.js"));
  } else {
    root = root || (typeof self !== "undefined" ? self : globalThis);
    root.Lumina36 = root.Lumina36 || {};
    root.Lumina36.v35confidence = factory(root.Lumina36.contracts);
  }
})(typeof self !== "undefined" ? self : this, function (C) {
  "use strict";

  var FRESH_DAYS = 30;       // 近期核实窗口
  var STALE_DAYS = 180;      // 过期阈值
  var MIN_INDEPENDENT_SOURCES = 2;

  /* evidences: [{ sourceKind: "official"|"editor"|"user_report"|"aggregate",
   *              value: "open"|"closed"|"price:3000"|"wheelchair:true"|...,
   *              observedAt: ISO, weight? }]
   * 返回 { status, reasons[], details } */
  function assess(evidences, options) {
    options = options || {};
    var nowMs = options.nowMs || Date.now();
    if (!Array.isArray(evidences) || evidences.length === 0) {
      return {
        status: "unknown",
        label: "无来源，保持未知",
        reasons: ["没有任何来源记录，不以热度或好评替代事实"],
        independentSources: 0
      };
    }
    var distinctSources = {};
    var values = {};
    evidences.forEach(function (ev) {
      if (!ev || typeof ev.value !== "string") return;
      distinctSources[ev.sourceKind || "unknown"] = (distinctSources[ev.sourceKind || "unknown"] || 0) + 1;
      if (!values[ev.value]) values[ev.value] = [];
      values[ev.value].push(ev);
    });
    var distinctValueKeys = Object.keys(values);
    var independentSources = Object.keys(distinctSources).length;
    var reasons = [];

    // 冲突：同一字段存在互相矛盾的值
    if (distinctValueKeys.length > 1) {
      reasons.push("存在 " + distinctValueKeys.length + " 种互相矛盾的信息（" + distinctValueKeys.join(" / ") + "）");
      reasons.push("信息冲突时不保证营业或价格，请在行程中给出备选并核实");
      return {
        status: "conflicting",
        label: "信息冲突",
        reasons: reasons,
        independentSources: independentSources,
        conflictingValues: distinctValueKeys
      };
    }

    // 新鲜度
    var newest = evidences.reduce(function (m, ev) {
      var t = Date.parse(ev.observedAt || "");
      return isNaN(t) ? m : Math.max(m, t);
    }, 0);
    var ageDays = newest ? (nowMs - newest) / 86400000 : null;
    if (ageDays == null) {
      reasons.push("来源缺少可信的更新时间");
      return { status: "unverified", label: "待核实", reasons: reasons, independentSources: independentSources };
    }
    if (ageDays <= FRESH_DAYS) {
      reasons.push("最近 " + Math.round(ageDays) + " 天内有来源更新");
      if (independentSources >= MIN_INDEPENDENT_SOURCES) {
        reasons.push("有 " + independentSources + " 类独立来源佐证");
        return { status: "recently_verified", label: "近期核实", reasons: reasons, independentSources: independentSources };
      }
      reasons.push("独立来源不足（" + independentSources + "/" + MIN_INDEPENDENT_SOURCES + "）：标记待核实");
      return { status: "unverified", label: "待核实", reasons: reasons, independentSources: independentSources };
    }
    if (ageDays > STALE_DAYS) {
      reasons.push("最近更新距今 " + Math.round(ageDays) + " 天，超过 " + STALE_DAYS + " 天阈值");
      return { status: "outdated", label: "已过期", reasons: reasons, independentSources: independentSources };
    }
    reasons.push("更新时间在 " + FRESH_DAYS + " 天之外：信息不保证仍然有效");
    return { status: "unverified", label: "待核实", reasons: reasons, independentSources: independentSources };
  }

  /* 争议地点在行程里给出备选与核实入口 */
  function disputeCard(spotId, spotName, assessment) {
    if (!assessment || assessment.status !== "conflicting") return null;
    return {
      spotId: spotId,
      spotName: spotName,
      message: "「" + spotName + "」的信息存在冲突（" + assessment.conflictingValues.join(" / ") + "）。",
      alternatives: "建议查看备选地点并先核实再前往",
      verifyEntry: "ext36:verify-spot:" + spotId
    };
  }

  return {
    assess: assess,
    disputeCard: disputeCard,
    FRESH_DAYS: FRESH_DAYS,
    STALE_DAYS: STALE_DAYS,
    MIN_INDEPENDENT_SOURCES: MIN_INDEPENDENT_SOURCES
  };
});
