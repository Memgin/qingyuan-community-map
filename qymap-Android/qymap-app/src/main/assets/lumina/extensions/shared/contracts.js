/* =====================================================================
 * Lumina 同行 v3.6 —— extensions/shared/contracts.js
 * 公共契约：统一事件、输入、行程、访问、路段、调整建议与统一错误。
 * 依据 docs/innovation/v3.6-workbuddy/02-接口与验收.md 第一节。
 * UMD：Node 直接 require，浏览器挂 root.Lumina36.contracts。
 * ===================================================================== */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root = root || (typeof self !== "undefined" ? self : globalThis);
    root.Lumina36 = root.Lumina36 || {};
    root.Lumina36.contracts = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var SCHEMA_VERSION = 1;
  var SCHEMA_EVENT_VERSION = 1;

  var EVENT_SOURCES = { manual: true, local: true, fixture: true, provider: true };
  var SEGMENT_STATUSES = { available: true, estimated: true, unknown: true, unreachable: true, stale: true };
  var VISIT_STATUSES = { planned: true, arrived: true, done: true, skipped: true, replaced: true };
  var TRIP_TIMEZONE = "Asia/Shanghai";

  var ERROR_CODES = {
    permission_denied: true,
    capability_unconfigured: true,
    offline: true,
    version_conflict: true,
    version_expired: true,
    timeout: true,
    missing_data: true,
    infeasible: true,
    invalid_input: true,
    rate_limited: true,
    not_found: true,
    conflict: true
  };

  function isNonEmptyStr(v, max) {
    if (typeof v !== "string" || !v.length) return false;
    return typeof max !== "number" || v.length <= max;
  }

  function isInt(v, min, max) {
    return typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
  }

  function isUtcIso(v) {
    if (!isNonEmptyStr(v, 40)) return false;
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(v)) return false;
    return !isNaN(Date.parse(v));
  }

  function newId(prefix, rng) {
    var r = typeof rng === "function" ? rng : Math.random;
    var n = Math.floor(r() * 0xffffffff).toString(16) + Math.floor(r() * 0xffffffff).toString(16);
    return (prefix || "id") + "_" + Date.now().toString(16) + "_" + n.slice(0, 12);
  }

  /* ---------------- 统一事件 ---------------- */
  function validateEvent(ev) {
    if (!ev || typeof ev !== "object") return { ok: false, reason: "事件不是对象" };
    if (ev.schemaVersion !== SCHEMA_EVENT_VERSION) return { ok: false, reason: "schemaVersion 不受支持" };
    if (!isNonEmptyStr(ev.eventId, 64)) return { ok: false, reason: "eventId 非法" };
    if (!isNonEmptyStr(ev.type, 48)) return { ok: false, reason: "type 非法" };
    if (!isNonEmptyStr(ev.tripId, 64)) return { ok: false, reason: "tripId 非法" };
    if (!isInt(ev.revision, 0, 0x7fffffff)) return { ok: false, reason: "revision 非法" };
    if (!isUtcIso(ev.occurredAt)) return { ok: false, reason: "occurredAt 必须是 UTC ISO" };
    if (!EVENT_SOURCES[ev.source]) return { ok: false, reason: "source 必须是 manual/local/fixture/provider" };
    if (!ev.payload || typeof ev.payload !== "object" || Array.isArray(ev.payload)) {
      return { ok: false, reason: "payload 必须是对象" };
    }
    return { ok: true };
  }

  function makeEvent(type, tripId, revision, source, payload, nowIso, rng) {
    var ev = {
      schemaVersion: SCHEMA_EVENT_VERSION,
      eventId: newId("ev", rng),
      type: String(type || ""),
      tripId: String(tripId || ""),
      revision: isInt(revision, 0, 0x7fffffff) ? revision : 0,
      occurredAt: nowIso || new Date().toISOString(),
      source: EVENT_SOURCES[source] ? source : "local",
      payload: payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {}
    };
    var v = validateEvent(ev);
    if (!v.ok) throw new Error("makeEvent: " + v.reason);
    return ev;
  }

  /* ---------------- 输入 ---------------- */
  function validateInput(input) {
    if (!input || typeof input !== "object") return { ok: false, reason: "输入不是对象" };
    if (!isNonEmptyStr(input.memberId, 16)) return { ok: false, reason: "memberId 非法" };
    if (!isNonEmptyStr(input.text, 2000)) return { ok: false, reason: "text 缺失或超长" };
    if (input.sourceLineIds != null && !Array.isArray(input.sourceLineIds)) {
      return { ok: false, reason: "sourceLineIds 必须为数组" };
    }
    if (typeof input.confirmed !== "boolean") return { ok: false, reason: "confirmed 必须为布尔" };
    if (!isNonEmptyStr(input.consentScope, 32)) return { ok: false, reason: "consentScope 非法" };
    return { ok: true };
  }

  /* ---------------- 访问 ---------------- */
  function validateVisit(visit) {
    if (!visit || typeof visit !== "object") return { ok: false, reason: "访问不是对象" };
    if (!isNonEmptyStr(visit.visitId, 64)) return { ok: false, reason: "visitId 非法" };
    if (!isNonEmptyStr(visit.spotId, 64)) return { ok: false, reason: "spotId 非法" };
    if (!isInt(visit.order, 0, 999)) return { ok: false, reason: "order 非法" };
    if (!VISIT_STATUSES[visit.status]) return { ok: false, reason: "status 非法" };
    return { ok: true };
  }

  /* ---------------- 路段（有向，方向不可互换） ---------------- */
  function validateSegment(seg) {
    if (!seg || typeof seg !== "object") return { ok: false, reason: "路段不是对象" };
    if (!isNonEmptyStr(seg.fromId, 64) || !isNonEmptyStr(seg.toId, 64)) return { ok: false, reason: "fromId/toId 非法" };
    if (String(seg.fromId) === String(seg.toId)) return { ok: false, reason: "路段不可自环" };
    if (seg.mode !== "walk" && seg.mode !== "drive") return { ok: false, reason: "mode 必须为 walk/drive" };
    if (!isInt(seg.minutes, 0, 24 * 60)) return { ok: false, reason: "minutes 必须为 0..1440 整数分钟" };
    if (seg.meters !== null && !isInt(seg.meters, 0, 500000)) return { ok: false, reason: "meters 必须为整数米或 null" };
    if (!SEGMENT_STATUSES[seg.status]) return { ok: false, reason: "status 必须为 available/estimated/unknown/unreachable/stale" };
    if (!EVENT_SOURCES[seg.source]) return { ok: false, reason: "source 必须为 manual/local/fixture/provider" };
    if (seg.observedAt != null && !isUtcIso(seg.observedAt)) return { ok: false, reason: "observedAt 必须 UTC ISO 或 null" };
    if (seg.validUntil != null && !isUtcIso(seg.validUntil)) return { ok: false, reason: "validUntil 必须 UTC ISO 或 null" };
    return { ok: true };
  }

  function segmentKey(fromId, toId, mode) {
    return String(fromId) + "->" + String(toId) + "@" + String(mode);
  }

  /* ---------------- 调整建议 ---------------- */
  function validateProposal(p) {
    if (!p || typeof p !== "object") return { ok: false, reason: "建议不是对象" };
    if (!isNonEmptyStr(p.proposalId, 64)) return { ok: false, reason: "proposalId 非法" };
    if (!isInt(p.baseRevision, 0, 0x7fffffff)) return { ok: false, reason: "baseRevision 非法" };
    if (!isNonEmptyStr(p.matrixVersion, 64)) return { ok: false, reason: "matrixVersion 非法" };
    if (!isNonEmptyStr(p.reason, 400)) return { ok: false, reason: "reason 非法" };
    if (!Array.isArray(p.changes) || !p.changes.length) return { ok: false, reason: "changes 必须为非空数组" };
    if (!p.riskBefore || !p.riskAfter || typeof p.riskBefore !== "object" || typeof p.riskAfter !== "object") {
      return { ok: false, reason: "riskBefore/riskAfter 缺失" };
    }
    if (p.hardCheck !== true) return { ok: false, reason: "采纳前必须完成 hardCheck 硬约束复验" };
    if (!isUtcIso(p.expiresAt)) return { ok: false, reason: "expiresAt 必须 UTC ISO" };
    return { ok: true };
  }

  /* ---------------- 行程 ---------------- */
  function validateTrip(trip) {
    if (!trip || typeof trip !== "object") return { ok: false, reason: "行程不是对象" };
    if (!isNonEmptyStr(trip.tripId, 64)) return { ok: false, reason: "tripId 非法" };
    if (!isInt(trip.revision, 0, 0x7fffffff)) return { ok: false, reason: "revision 非法" };
    if (trip.timeZone !== TRIP_TIMEZONE) return { ok: false, reason: "timeZone 必须为 " + TRIP_TIMEZONE };
    if (trip.startMin != null && !isInt(trip.startMin, 0, 1439)) return { ok: false, reason: "startMin 非法" };
    if (!Array.isArray(trip.members) || trip.members.length < 1 || trip.members.length > 4) {
      return { ok: false, reason: "members 必须为 1..4 人" };
    }
    if (trip.visits != null && !Array.isArray(trip.visits)) return { ok: false, reason: "visits 必须为数组" };
    if (trip.visits) {
      for (var i = 0; i < trip.visits.length; i++) {
        var vv = validateVisit(trip.visits[i]);
        if (!vv.ok) return vv;
      }
    }
    return { ok: true };
  }

  /* ---------------- 统一错误 ---------------- */
  function err(code, safeMessage, retryable, traceId) {
    if (!ERROR_CODES[code]) throw new Error("未知错误码: " + code);
    return {
      code: code,
      safeMessage: String(safeMessage || code),
      retryable: retryable === true,
      traceId: traceId || newId("tr")
    };
  }

  function isErrObject(o) {
    return Boolean(o && typeof o === "object" && ERROR_CODES[o.code] &&
      typeof o.safeMessage === "string" && typeof o.retryable === "boolean");
  }

  /* ---------------- 版本比较（条件更新） ---------------- */
  function checkRevision(current, expected) {
    if (!isInt(expected, 0, 0x7fffffff)) return { ok: false, error: err("invalid_input", "baseRevision 非法", false) };
    if (current === expected) return { ok: true };
    if (current > expected) {
      return { ok: false, error: err("version_conflict", "版本已前进（当前 r" + current + "，提交基于 r" + expected + "）", false) };
    }
    return { ok: false, error: err("version_expired", "提交基于过期版本 r" + expected + "，当前 r" + current, false) };
  }

  return {
    SCHEMA_VERSION: SCHEMA_VERSION,
    TRIP_TIMEZONE: TRIP_TIMEZONE,
    EVENT_SOURCES: EVENT_SOURCES,
    SEGMENT_STATUSES: SEGMENT_STATUSES,
    VISIT_STATUSES: VISIT_STATUSES,
    ERROR_CODES: ERROR_CODES,
    isUtcIso: isUtcIso,
    newId: newId,
    makeEvent: makeEvent,
    validateEvent: validateEvent,
    validateInput: validateInput,
    validateVisit: validateVisit,
    validateSegment: validateSegment,
    validateProposal: validateProposal,
    validateTrip: validateTrip,
    segmentKey: segmentKey,
    err: err,
    isErrObject: isErrObject,
    checkRevision: checkRevision
  };
});
