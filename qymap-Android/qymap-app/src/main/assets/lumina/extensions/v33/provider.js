/* =====================================================================
 * Lumina 同行 v3.6 —— extensions/v33/provider.js
 * 路网数据提供者适配边界：
 *  - FixtureRouteProvider：本地样例（显著标记 fixture，生产默认不启用）
 *  - ManualRouteProvider：手工录入（人工修正）
 *  - createRemoteRouteProvider：已授权服务的适配器骨架——接口与参数
 *    以已核实的文档为准；本工作区无凭据，不得虚构高德接口或在线成功。
 * 坐标约定：WGS/GCJ 由数据源声明（coordinateSystem），未核实前禁止二次转换。
 * ===================================================================== */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("../shared/contracts.js"));
  } else {
    root = root || (typeof self !== "undefined" ? self : globalThis);
    root.Lumina36 = root.Lumina36 || {};
    root.Lumina36.v33provider = factory(root.Lumina36.contracts);
  }
})(typeof self !== "undefined" ? self : this, function (C) {
  "use strict";

  var MODES = { walk: true, drive: true };

  /* ---------------- fixture 提供者 ---------------- */
  function createFixtureProvider(fixture, options) {
    options = options || {};
    var now = options.now || function () { return new Date().toISOString(); };
    if (!fixture || !fixture.nodes || !fixture.directedSeconds) {
      throw new Error("fixture 格式非法：需要 nodes 与 directedSeconds");
    }
    var overrideById = fixture.overrides || {};
    return {
      kind: "fixture",
      matrixVersion: fixture.version || "fixture",
      coordinateSystem: fixture.coordinateSystem || "GCJ-02",
      latLngOrder: fixture.latLngOrder || "lat,lng",
      capabilities: { modes: Object.keys(MODES), online: false },

      getSegment: function (fromId, toId, mode) {
        if (!MODES[mode]) return { ok: false, error: C.err("invalid_input", "mode 必须为 walk/drive", false) };
        var key = fromId + "->" + toId;
        if (String(fromId) === String(toId)) {
          return { ok: true, segment: buildSegment(fromId, toId, mode, 0, 0, "available", "local") };
        }
        var seconds = fixture.directedSeconds[key];
        if (seconds == null) {
          // 明确缺边：未查询状态，不得用直线距离替换
          return { ok: true, segment: buildSegment(fromId, toId, mode, null, null, "unknown", "local") };
        }
        var override = overrideById[key];
        if (override && override.kind === "banned") {
          return { ok: true, segment: buildSegment(fromId, toId, mode, null, null, "unreachable", "local") };
        }
        var minutes = Math.ceil(seconds / 60); // 秒转分钟向上取整
        var status = override && override.kind === "detour" ? "available" : "estimated";
        return { ok: true, segment: buildSegment(fromId, toId, mode, minutes, Math.round(seconds * (mode === "walk" ? 1.2 : 0.8)), status, "fixture") };
      },

      observedAt: function () { return now(); }
    };
  }

  function buildSegment(fromId, toId, mode, minutes, meters, status, source, validUntil) {
    return {
      fromId: String(fromId),
      toId: String(toId),
      mode: mode,
      minutes: minutes,
      meters: meters === undefined ? null : meters,
      status: status,
      source: source,
      observedAt: new Date().toISOString(),
      validUntil: validUntil || null
    };
  }

  /* ---------------- 手工录入提供者（人工修正） ---------------- */
  function createManualProvider(options) {
    options = options || {};
    var manual = {}; // key mode|fromId|toId -> {minutes, meters}
    return {
      kind: "manual",
      matrixVersion: "manual",
      coordinateSystem: "declared-by-user",
      latLngOrder: "lat,lng",
      capabilities: { modes: Object.keys(MODES), online: false },
      setManual: function (fromId, toId, mode, minutes, meters) {
        var v = C.validateSegment(buildSegment(fromId, toId, mode, minutes, meters, "available", "manual"));
        if (!v.ok) return { ok: false, error: C.err("invalid_input", v.reason, false) };
        manual[C.segmentKey(fromId, toId, mode)] = { minutes: minutes, meters: meters === undefined ? null : meters };
        return { ok: true };
      },
      clearManual: function (fromId, toId, mode) {
        delete manual[C.segmentKey(fromId, toId, mode)];
        return { ok: true };
      },
      getSegment: function (fromId, toId, mode) {
        if (!MODES[mode]) return { ok: false, error: C.err("invalid_input", "mode 必须为 walk/drive", false) };
        var m = manual[C.segmentKey(fromId, toId, mode)];
        if (m) {
          return { ok: true, segment: buildSegment(fromId, toId, mode, m.minutes, m.meters, "available", "manual") };
        }
        return { ok: true, segment: buildSegment(fromId, toId, mode, null, null, "unknown", "local") };
      }
    };
  }

  /* ---------------- 远程提供者适配骨架（无凭据，不虚构在线成功） ----------------
   * 接入真实路网服务前必须完成：
   *  1. 服务商与接口文档核实（写入 DEPENDENCIES.md）；
   *  2. 服务端代理（客户端不持有 Web 服务 Key）；
   *  3. 响应 → segment 映射与坐标系统一声明。
   * 在此之前 requestRemote 永远返回 capability_unconfigured。
   */
  function createRemoteRouteProvider(options) {
    options = options || {};
    var configured = options.configured === true; // 显式传入，不自动探测
    return {
      kind: "remote",
      matrixVersion: options.matrixVersion || "remote-unconfigured",
      coordinateSystem: options.coordinateSystem || null,
      latLngOrder: options.latLngOrder || "lat,lng",
      capabilities: { modes: Object.keys(MODES), online: configured },
      getSegment: function (fromId, toId, mode) {
        if (!configured) {
          return {
            ok: false,
            error: C.err("capability_unconfigured", "路网服务未配置：无凭据、无已核实接口文档；可使用手动录入或本地样例", false)
          };
        }
        // 已核实服务接入后在此实现真实请求（服务端代理），当前不返回任何伪造结果
        return { ok: false, error: C.err("capability_unconfigured", "远程路网请求待接入已核实的接口", true) };
      }
    };
  }

  return {
    createFixtureProvider: createFixtureProvider,
    createManualProvider: createManualProvider,
    createRemoteRouteProvider: createRemoteRouteProvider,
    MODES: MODES
  };
});
