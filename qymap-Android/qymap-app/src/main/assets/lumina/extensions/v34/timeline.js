/* =====================================================================
 * Lumina 同行 v3.6 —— extensions/v34/timeline.js
 * 行程时间线：从实际路段（有向边 minutes）与停留累加预计返回时刻。
 * 端到端预计值由路段真实累加得出，禁止把期望值直接当求解结果。
 * ===================================================================== */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("../shared/contracts.js"));
  } else {
    root = root || (typeof self !== "undefined" ? self : globalThis);
    root.Lumina36 = root.Lumina36 || {};
    root.Lumina36.v34timeline = factory(root.Lumina36.contracts);
  }
})(typeof self !== "undefined" ? self : this, function (C) {
  "use strict";

  /* routeSeq: [spotId...]（不含集合点）；meetingSpotId；edges["A->B"]={minutes}；
   * stays: { spotId: stayMin }；startMin；delayMin 附加到指定边（delayKey）。 */
  function computeTimeline(params) {
    var seq = params.routeSeq || [];
    var meeting = params.meetingSpotId;
    var edges = params.edges || {};
    var stays = params.stays || {};
    var startMin = params.startMin;
    var extraDelays = params.extraDelays || []; // [{ edgeKey, delayMin, delayKey }]

    if (meeting == null || typeof startMin !== "number") {
      return { ok: false, error: C.err("missing_data", "缺少集合点或出发时间", false) };
    }

    var clock = startMin;
    var legLogs = [];
    if (!seq.length) {
      // 无剩余站点：直接在集合点，预计返回即出发时刻
      return { ok: true, expectedReturnMin: startMin, legs: legLogs, startMin: startMin, expectedReturnLabel: min2hm(startMin), emptyRoute: true };
    }
    var fullPath = [meeting].concat(seq).concat([meeting]);
    for (var i = 0; i < fullPath.length - 1; i++) {
      var a = fullPath[i], b = fullPath[i + 1];
      var edge = edges[a + "->" + b];
      var minutes = edge && typeof edge.minutes === "number" ? edge.minutes : null;
      if (minutes == null) {
        return {
          ok: false,
          error: C.err("missing_data", "路段 " + a + "->" + b + " 无可用耗时（未查询或不可达）", false),
          leg: a + "->" + b
        };
      }
      var extra = extraDelays.filter(function (d) { return d.edgeKey === (a + "->" + b); })
        .reduce(function (s, d) { return s + d.delayMin; }, 0);
      clock += minutes + extra;
      legLogs.push({ from: a, to: b, minutes: minutes, extraDelayMin: extra, arriveMin: clock });
      if (i < fullPath.length - 2 && stays[b] != null) {
        clock += stays[b];
        legLogs.push({ stayAt: b, minutes: stays[b], departMin: clock });
      }
    }
    return {
      ok: true,
      expectedReturnMin: clock,
      legs: legLogs,
      startMin: startMin,
      // 分钟转 "HH:MM"（Asia/Shanghai 单日语义）
      expectedReturnLabel: min2hm(clock)
    };
  }

  function min2hm(m) {
    var mm = Math.max(0, Math.round(m));
    var h = Math.floor(mm / 60) % 24;
    var r = mm % 60;
    return (h < 10 ? "0" : "") + h + ":" + (r < 10 ? "0" : "") + r;
  }

  /* 展示触发原因、时间差、影响成员与证据（事件卡视图模型） */
  function eventCards(processedEvents) {
    return (processedEvents.valid || []).map(function (ev) {
      return {
        eventId: ev.eventId,
        type: ev.type,
        timeLabel: min2hm(typeof ev.payload.atMin === "number" ? ev.payload.atMin : 0),
        delayMin: ev.payload.delayMin || 0,
        reason: ev.payload.reason || "手动事件",
        affectedMembers: ev.payload.memberIds || [],
        evidence: ev.payload.evidence || null,
        source: ev.source
      };
    });
  }

  return {
    computeTimeline: computeTimeline,
    eventCards: eventCards,
    min2hm: min2hm
  };
});
