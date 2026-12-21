/* =====================================================================
 * Lumina 同行 v3.6 —— extensions/v34/session.js
 * 守护会话状态机：前台、用户主动 开始/暂停/结束。
 * 支持手动到达、离开、延误、地点关闭、道路耗时更新与调试时钟。
 * 后台持续定位只预留能力（enableBackgroundLocation 恒为未配置），
 * 禁止默认启动常驻服务。定位未授权时使用手动事件。
 * ===================================================================== */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("../shared/contracts.js"), require("./risk.js"), require("./timeline.js"));
  } else {
    root = root || (typeof self !== "undefined" ? self : globalThis);
    root.Lumina36 = root.Lumina36 || {};
    root.Lumina36.v34session = factory(root.Lumina36.contracts, root.Lumina36.v34risk, root.Lumina36.v34timeline);
  }
})(typeof self !== "undefined" ? self : this, function (C, Risk, Timeline) {
  "use strict";

  /* 基线 trip：来自「只问一句」已确认路线快照（只读），守护层不直接改写 */
  function createSession(options) {
    options = options || {};
    var trip = options.trip; // { tripId, revision, meetingSpotId, startMin, routeSeq, stays, edges, returnByMin, departLastByMin, memberIds }
    if (!trip || !trip.tripId) throw new Error("createSession: 需要 trip 快照");

    var state = {
      phase: "idle", // idle | active | paused | ended
      tripId: trip.tripId,
      baseRevision: trip.revision || 0,
      startedAt: null,
      pausedAt: null,
      endedAt: null,
      events: [],           // 已上报原始事件（含无效标记）
      processed: { seenEventIds: {}, delayKeys: {} },
      extraDelays: [],      // 已采纳的路网/手动延误 [{edgeKey,delayMin,delayKey}]
      visitStates: {},      // spotId -> planned|arrived|done|closed
      debugClockMin: options.debugClockMin != null ? options.debugClockMin : null,
      lastRemindAt: null,
      thresholds: options.thresholds || Risk.DEFAULT_THRESHOLDS,
      locationAuthorized: options.locationAuthorized === true, // 未授权→手动事件
      riskHistory: [],
      eventLog: []          // 统一事件记录（schemaVersion 事件）
    };

    function nowMs() {
      return Date.now();
    }

    function logEvent(type, source, payload) {
      var ev = C.makeEvent(type, trip.tripId, state.baseRevision, source, payload, new Date().toISOString());
      state.eventLog.push(ev);
      return ev;
    }

    function assertActive() {
      if (state.phase !== "active") {
        throw new Error("session_not_active"); // idle/paused/ended 均拒绝新事件
      }
    }

    var api = {
      getState: function () { return JSON.parse(JSON.stringify(state)); },
      isLocationAuthorized: function () { return state.locationAuthorized; },

      /* 能力声明：后台持续定位未实现，如实标注 */
      getCapabilities: function () {
        return {
          foregroundSession: true,
          backgroundLocation: false,   // 仅预留，禁止默启常驻服务
          realLocation: state.locationAuthorized,
          debugClock: true
        };
      },

      /* ---------------- 用户主动控制 ---------------- */
      start: function () {
        if (state.phase === "active") return { ok: false, stale: true };
        state.phase = "active";
        state.startedAt = new Date().toISOString();
        logEvent("guardian_started", "manual", {});
        return { ok: true };
      },
      pause: function () {
        if (state.phase !== "active") return { ok: false, stale: true };
        state.phase = "paused";
        state.pausedAt = new Date().toISOString();
        logEvent("guardian_paused", "manual", {});
        return { ok: true };
      },
      resume: function () {
        if (state.phase !== "paused") return { ok: false, stale: true };
        state.phase = "active";
        logEvent("guardian_resumed", "manual", {});
        return { ok: true };
      },
      end: function () {
        if (state.phase === "ended") return { ok: false, stale: true };
        state.phase = "ended";
        state.endedAt = new Date().toISOString();
        logEvent("guardian_ended", "manual", {});
        return { ok: true };
      },

      /* ---------------- 手动事件（定位未授权时的真实路径） ---------------- */
      reportArrival: function (spotId) {
        assertActive();
        state.visitStates[spotId] = "arrived";
        logEvent("arrival_report", "manual", { spotId: spotId });
        return { ok: true };
      },
      reportDeparture: function (spotId) {
        assertActive();
        state.visitStates[spotId] = "done";
        logEvent("departure_report", "manual", { spotId: spotId });
        return { ok: true };
      },
      reportSpotClosed: function (spotId) {
        assertActive();
        state.visitStates[spotId] = "closed";
        logEvent("spot_closed", "manual", { spotId: spotId });
        return { ok: true };
      },
      reportDelay: function (edgeKey, delayMin, evidence) {
        assertActive();
        var ev = {
          schemaVersion: 1,
          eventId: C.newId("ev"),
          type: "delay_report",
          tripId: trip.tripId,
          revision: state.baseRevision,
          occurredAt: new Date().toISOString(),
          source: state.locationAuthorized ? "local" : "manual",
          payload: { edgeKey: edgeKey, delayMin: delayMin, delayKey: edgeKey, reason: evidence || "用户上报延误", evidence: evidence || null }
        };
        state.events.push(ev);
        // 增量处理：只处理新事件（历史事件已登记在 processed，避免重复丢弃语义）
        var res = Risk.processEvents([ev], { nowMs: nowMs(), processed: state.processed });
        if (res.valid.length) {
          state.extraDelays.push({ edgeKey: ev.payload.edgeKey, delayMin: ev.payload.delayMin, delayKey: ev.payload.delayKey });
        }
        var total = state.extraDelays.reduce(function (s, d) { return s + d.delayMin; }, 0);
        return { ok: true, delayTotalMin: total, dropped: res.dropped };
      },
      reportRoadUpdate: function (edgeKey, newMinutes) {
        assertActive();
        logEvent("road_time_update", "manual", { edgeKey: edgeKey, newMinutes: newMinutes });
        return { ok: true };
      },

      /* ---------------- 风险快照 ---------------- */
      assessRisk: function () {
        var tl = Timeline.computeTimeline({
          routeSeq: trip.routeSeq,
          meetingSpotId: trip.meetingSpotId,
          edges: trip.edges,
          stays: trip.stays,
          startMin: trip.startMin,
          extraDelays: state.extraDelays
        });
        if (!tl.ok) {
          return { ok: false, error: tl.error };
        }
        var marginRes = Risk.summarizeRemaining({
          remainingMin: 0, // 全程模型：expectedReturnMin 已含全部路段与停留
          requiredStayMin: 0,
          waitingMin: 0,
          returnLegMin: 0,
          bufferMin: trip.bufferMin || 0,
          returnByMin: trip.returnByMin,
          departLastByMin: trip.departLastByMin
        });
        // 全程模型直接用 margin = returnByMin - expectedReturnMin（缓冲只算一次）
        var margin;
        if (typeof trip.returnByMin === "number") {
          margin = { unknown: false, marginMin: trip.returnByMin - tl.expectedReturnMin - (trip.bufferMin || 0) };
        } else if (typeof trip.departLastByMin === "number") {
          margin = { unknown: false, marginMin: trip.departLastByMin - tl.expectedReturnMin };
        } else {
          margin = { unknown: true, marginMin: null };
        }
        var risk = Risk.classifyRisk(margin.unknown ? null : margin.marginMin, state.thresholds);
        var remind = Risk.shouldRemind(risk.level, state.lastRemindAt, { nowMs: nowMs(), cooldownMs: 5 * 60 * 1000 });
        var snap = {
          ok: true,
          expectedReturnMin: tl.expectedReturnMin,
          expectedReturnLabel: tl.expectedReturnLabel,
          marginMin: margin.unknown ? null : margin.marginMin,
          risk: risk,
          legs: tl.legs,
          extraDelays: state.extraDelays.slice(),
          overtimeMin: risk.level === "high" ? Math.abs(margin.marginMin) : 0,
          remind: remind,
          visitStates: JSON.parse(JSON.stringify(state.visitStates)),
          debugClockMin: state.debugClockMin
        };
        state.riskHistory.push({ at: new Date().toISOString(), level: risk.level, marginMin: snap.marginMin });
        if (remind.remind) state.lastRemindAt = nowMs();
        return snap;
      },

      /* ---------------- 调试时钟（测试与开发演示） ---------------- */
      setDebugClock: function (min) {
        if (min != null && (!Number.isInteger(min) || min < 0 || min > 1439)) {
          return { ok: false, error: C.err("invalid_input", "调试时钟须为 0..1439 整数分钟", false) };
        }
        state.debugClockMin = min;
        return { ok: true };
      },

      getEventLog: function () { return JSON.parse(JSON.stringify(state.eventLog)); },

      dispose: function () {
        state.phase = "ended";
        state.events = [];
        state.extraDelays = [];
      }
    };
    return api;
  }

  return { createSession: createSession };
});
