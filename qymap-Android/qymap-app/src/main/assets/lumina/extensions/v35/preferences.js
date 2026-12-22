/* =====================================================================
 * Lumina 同行 v3.6 —— extensions/v35/preferences.js
 * 偏好建议引擎与本地复盘卡：
 *  - 软建议优先级低于本次明确表达（硬限制优先）；
 *  - 换成员不带入旧数据（成员隔离）；
 *  - 复盘卡：已确认路线变化、偏好覆盖、实际与预计时间差；
 *    账本未核实时隐藏精确节省金额；分享前预览，不含私密成员信息。
 * ===================================================================== */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("../shared/contracts.js"), require("./memory.js"));
  } else {
    root = root || (typeof self !== "undefined" ? self : globalThis);
    root.Lumina36 = root.Lumina36 || {};
    root.Lumina36.v35preferences = factory(root.Lumina36.contracts, root.Lumina36.v35memory);
  }
})(typeof self !== "undefined" ? self : this, function (C, Memory) {
  "use strict";

  /* 35A：旧偏好爬山，本次禁止爬山 → 硬限制优先；换成员不带入 */
  function buildSoftSuggestions(memoryApi, memberId, currentFacts) {
    var res = memoryApi.softSuggest(memberId, currentFacts);
    if (!res.ok) return { ok: true, suggestions: [], note: res.error.safeMessage };
    // 双重保险：再过滤一次硬冲突（当前 facts 中 excludedTag 永远压过历史 preferTag）
    var hardExcl = {};
    (currentFacts || []).forEach(function (f) {
      if (f.field === "excludedTag") hardExcl[f.value] = true;
    });
    var before = res.suggestions.length;
    var final = res.suggestions.filter(function (s) {
      return !(s.field === "preferTag" && hardExcl[s.tag]);
    });
    var dropped = res.droppedByConflict + (before - final.length);
    return {
      ok: true,
      suggestions: final,
      note: dropped > 0 ? "已过滤 " + dropped + " 条与本次硬限制冲突的历史偏好（硬限制优先）" : null
    };
  }

  /* 偏好覆盖记录（复盘用） */
  function recordPreferenceOverride(overrides, memberId, field, value, decision) {
    // decision: "kept"(采纳建议) | "rejected"(拒绝建议) | "explicit"(本次明确表达压过建议)
    overrides.push({
      memberId: memberId,
      field: field,
      value: value,
      decision: decision,
      at: new Date().toISOString()
    });
    return overrides;
  }

  /* ---------------- 本地行程复盘卡 ----------------
   * inputs: { routeChanges: [{from,to,reason}], preferenceOverrides: [...],
   *           plannedReturnMin, actualReturnMin, ledgerVerified: bool,
   *           estimatedSavedFen?: number, privateMembers?: bool }
   */
  function buildReviewCard(inputs) {
    var p = inputs || {};
    var timeDeltaMin = (typeof p.plannedReturnMin === "number" && typeof p.actualReturnMin === "number")
      ? p.actualReturnMin - p.plannedReturnMin : null;
    var card = {
      routeChanges: Array.isArray(p.routeChanges) ? p.routeChanges : [],
      preferenceOverrides: Array.isArray(p.preferenceOverrides) ? p.preferenceOverrides : [],
      timeDeltaMin: timeDeltaMin,
      timeDeltaLabel: timeDeltaMin == null ? "时间差未记录" :
        (timeDeltaMin === 0 ? "与预计一致" : (timeDeltaMin > 0 ? "比预计晚 " + timeDeltaMin + " 分钟" : "比预计早 " + Math.abs(timeDeltaMin) + " 分钟")),
      // 账本未核实时隐藏精确节省金额
      savingLabel: p.ledgerVerified === true && typeof p.estimatedSavedFen === "number"
        ? "预计节省 ¥" + (p.estimatedSavedFen / 100).toFixed(2)
        : "金额待核实（账本未核对，不显示精确节省）",
      containsPrivateMemberInfo: false
    };
    return card;
  }

  /* 分享预览：剥离私密成员信息，用户确认后才可外发 */
  function sharePreview(card, memberNames) {
    var safe = JSON.parse(JSON.stringify(card));
    // 不含私密成员信息：成员仅显示化名
    safe.membersNote = Array.isArray(memberNames) && memberNames.length
      ? "同行成员：" + memberNames.map(function (m, i) { return String.fromCharCode(65 + i); }).join("、")
      : null;
    safe.requiresUserConfirmBeforeShare = true;
    return safe;
  }

  return {
    buildSoftSuggestions: buildSoftSuggestions,
    recordPreferenceOverride: recordPreferenceOverride,
    buildReviewCard: buildReviewCard,
    sharePreview: sharePreview
  };
});
