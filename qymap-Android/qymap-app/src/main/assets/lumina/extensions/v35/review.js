/* =====================================================================
 * Lumina 同行 v3.6.1-rc2 —— extensions/v35/review.js
 * 真实历史行程复盘：按账号隔离保存行程初始快照、最终快照与真实账本/延误记录，
 * 复盘结论严格由两份已保存快照与真实事件计算得出，绝不编造「节省了多少分钟」。
 * ===================================================================== */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("../shared/contracts.js"), require("../shared/store.js"));
  } else {
    root = root || (typeof self !== "undefined" ? self : globalThis);
    root.Lumina36 = root.Lumina36 || {};
    root.Lumina36.v35review = factory(root.Lumina36.contracts, root.Lumina36.store);
  }
})(typeof self !== "undefined" ? self : this, function (C, StoreMod) {
  "use strict";

  function createTripReviewStore(options) {
    options = options || {};
    var storage = options.storage || StoreMod.createMemoryStorage();
    var accountKey = String(options.userId || options.accountKey || "guest");
    var store = new StoreMod.Store(storage, "review:" + accountKey);
    var now = options.now || function () { return new Date().toISOString(); };

    function recordSnapshot(tripId, phase, snap) {
      if (!tripId || (phase !== "initial" && phase !== "final")) {
        return { ok: false, error: C.err("invalid_input", "tripId 或 phase 非法", false) };
      }
      if (!snap || !snap.route || !Array.isArray(snap.route.seqIds)) {
        return { ok: false, error: C.err("invalid_input", "快照缺少真实路线数据", false) };
      }
      var key = "trip_" + String(tripId);
      var rec = store.get(key) || {
        tripId: String(tripId),
        accountKey: accountKey,
        initial: null,
        final: null,
        updatedAt: now()
      };
      var clean = {
        capturedAt: now(),
        routeRevision: snap.routeRevision || 0,
        seqIds: snap.route.seqIds.slice(),
        returnMin: typeof snap.route.returnMin === "number" ? snap.route.returnMin : null,
        totalGroupCostFen: typeof snap.route.totalGroupCostFen === "number" ? snap.route.totalGroupCostFen : null,
        spentTotalFen: typeof snap.route.spentTotalFen === "number" ? snap.route.spentTotalFen : 0,
        plannedStays: snap.route.plannedStays ? JSON.parse(JSON.stringify(snap.route.plannedStays)) : {},
        appliedDelays: Array.isArray(snap.route.appliedDelays) ? JSON.parse(JSON.stringify(snap.route.appliedDelays)) : [],
        completedStopIds: (snap.ctx && Array.isArray(snap.ctx.completedStops))
          ? snap.ctx.completedStops.map(function (c) { return String(c.spotId); })
          : []
      };
      if (phase === "initial" && !rec.initial) rec.initial = clean;
      else if (phase === "initial") rec.initial = clean;
      else rec.final = clean;
      rec.updatedAt = now();
      var w = store.set(key, rec);
      return w.ok ? { ok: true, record: rec } : w;
    }

    function computeReview(tripId) {
      var rec = store.get("trip_" + String(tripId || ""));
      if (!rec || !rec.initial || !rec.final) {
        return {
          ok: false,
          incomplete: true,
          error: C.err("missing_data", "缺少初始或最终真实行程快照，无法计算真实复盘对比（绝不编造收益）", false)
        };
      }
      var a = rec.initial;
      var b = rec.final;
      var setA = {};
      var setB = {};
      a.seqIds.forEach(function (id) { setA[id] = true; });
      b.seqIds.forEach(function (id) { setB[id] = true; });
      var droppedStopIds = a.seqIds.filter(function (id) { return !setB[id]; });
      var addedStopIds = b.seqIds.filter(function (id) { return !setA[id]; });
      var reordered = JSON.stringify(a.seqIds) !== JSON.stringify(b.seqIds);
      var returnDeltaMin = (typeof a.returnMin === "number" && typeof b.returnMin === "number")
        ? (b.returnMin - a.returnMin)
        : null;
      var costDeltaFen = (typeof a.totalGroupCostFen === "number" && typeof b.totalGroupCostFen === "number")
        ? (b.totalGroupCostFen - a.totalGroupCostFen)
        : null;
      var totalDelayMin = (b.appliedDelays || []).reduce(function (s, d) {
        return s + (typeof d.delayMin === "number" && d.delayMin > 0 ? d.delayMin : 0);
      }, 0);

      return {
        ok: true,
        tripId: rec.tripId,
        accountKey: accountKey,
        initialRevision: a.routeRevision,
        finalRevision: b.routeRevision,
        plannedStopsCount: a.seqIds.length,
        finalStopsCount: b.seqIds.length,
        completedStopsCount: (b.completedStopIds || []).length,
        droppedStopIds: droppedStopIds,
        addedStopIds: addedStopIds,
        reordered: reordered,
        initialReturnMin: a.returnMin,
        finalReturnMin: b.returnMin,
        returnDeltaMin: returnDeltaMin,
        initialEstimatedFen: a.totalGroupCostFen,
        finalTotalFen: b.totalGroupCostFen,
        actualSpentFen: b.spentTotalFen,
        costDeltaFen: costDeltaFen,
        appliedDelaysTotalMin: totalDelayMin
      };
    }

    function listTripIds() {
      return store.keys().filter(function (k) { return k.indexOf("trip_") === 0; }).map(function (k) { return k.slice(5); });
    }

    return {
      recordInitial: function (tripId, snap) { return recordSnapshot(tripId, "initial", snap); },
      recordFinal: function (tripId, snap) { return recordSnapshot(tripId, "final", snap); },
      computeReview: computeReview,
      listTripIds: listTripIds
    };
  }

  return { createTripReviewStore: createTripReviewStore };
});
