/* =====================================================================
 * Lumina 同行 v3.6 —— extensions/v33/edge-editor.js
 * 有向边编辑器视图逻辑：列表、编辑、撤销、模式切换提示。
 * "少走路 / 避免台阶 / 休息点"偏好选项（无设施证据时显示待核实，
 * 不宣称轮椅可达）。纯逻辑，供 WebView 视图层消费。
 * ===================================================================== */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("../shared/contracts.js"));
  } else {
    root = root || (typeof self !== "undefined" ? self : globalThis);
    root.Lumina36 = root.Lumina36 || {};
    root.Lumina36.v33edge = factory(root.Lumina36.contracts);
  }
})(typeof self !== "undefined" ? self : this, function (C) {
  "use strict";

  var WALKING_PREFERENCES = [
    { key: "lowWalking", label: "尽量少走路", evidence: "engine-supported" },
    { key: "avoidSteps", label: "避免台阶", evidence: "none" },
    { key: "restPoints", label: "沿途需要休息点", evidence: "none" }
  ];

  function listEdges(matrix, nodeIds) {
    var edges = [];
    for (var i = 0; i < nodeIds.length; i++) {
      for (var j = 0; j < nodeIds.length; j++) {
        if (i === j) continue;
        var res = matrix.getSegment(nodeIds[i], nodeIds[j]);
        edges.push({
          key: nodeIds[i] + "->" + nodeIds[j],
          fromId: nodeIds[i],
          toId: nodeIds[j],
          minutes: res.segment.minutes,
          meters: res.segment.meters,
          status: res.segment.status,
          source: res.segment.source,
          editable: true,
          note: statusNote(res.segment.status)
        });
      }
    }
    return edges;
  }

  function statusNote(status) {
    switch (status) {
      case "available": return "已证实可达";
      case "estimated": return "估算值（低可信来源）";
      case "unknown": return "未查询，不代表可达或不可达";
      case "unreachable": return "已证实不可达（不用直线距离替代）";
      case "stale": return "数据已过期，仅供降级参考";
      default: return "待核实";
    }
  }

  function editEdge(matrix, fromId, toId, minutesText) {
    var minutes = Number(minutesText);
    if (!Number.isInteger(minutes) || minutes < 0 || minutes > 1440) {
      return { ok: false, error: C.err("invalid_input", "耗时须为 0..1440 的整数分钟", false) };
    }
    var res = matrix.setManualOverride(fromId, toId, minutes, null);
    if (!res.ok) return res;
    return { ok: true, note: "仅覆盖当前行程的 " + fromId + "→" + toId + " 方向" };
  }

  function undoEdge(matrix, fromId, toId) {
    return matrix.clearManualOverride(fromId, toId);
  }

  /* 偏好选项说明：没有设施证据显示待核实，不宣称轮椅可达 */
  function walkingPreferenceOptions() {
    return WALKING_PREFERENCES.map(function (p) {
      return {
        key: p.key,
        label: p.label,
        verifiable: p.evidence === "engine-supported",
        note: p.evidence === "engine-supported"
          ? "作为引擎软偏好参与求解"
          : "暂无设施证据来源：显示待核实，不宣称可达性"
      };
    });
  }

  function accessibilityDisclaimer() {
    return "无障碍设施信息未经证实：显示待核实。本应用不会以热度或好评替代事实，也不会宣称轮椅可达。";
  }

  return {
    listEdges: listEdges,
    editEdge: editEdge,
    undoEdge: undoEdge,
    statusNote: statusNote,
    walkingPreferenceOptions: walkingPreferenceOptions,
    accessibilityDisclaimer: accessibilityDisclaimer,
    WALKING_PREFERENCES: WALKING_PREFERENCES
  };
});
