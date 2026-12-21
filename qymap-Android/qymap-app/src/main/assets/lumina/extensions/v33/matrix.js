/* =====================================================================
 * Lumina 同行 v3.6 —— extensions/v33/matrix.js
 * 道路时间矩阵：读取集合点与候选点，构建有方向路线边（A→B 与 B→A 可不同）。
 * 输出适配为现有引擎所需的 edges["A->B"]={minutes} 结构，同时保留
 * meters/source/observedAt/validUntil/status 元数据。未知与不可达严格区分。
 * ===================================================================== */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("../shared/contracts.js"), require("./cache.js"), require("./provider.js"));
  } else {
    root = root || (typeof self !== "undefined" ? self : globalThis);
    root.Lumina36 = root.Lumina36 || {};
    root.Lumina36.v33matrix = factory(root.Lumina36.contracts, root.Lumina36.v33cache, root.Lumina36.v33provider);
  }
})(typeof self !== "undefined" ? self : this, function (C, Cache, Provider) {
  "use strict";

  function createMatrix(options) {
    options = options || {};
    var providers = options.providers || {}; // { fixture, manual, remote }
    var cache = options.cache || Cache.createSegmentCache(options.cacheOptions || {});
    var mode = options.mode === "walk" ? "walk" : "drive";
    var coordVersion = options.coordVersion || "v0";
    var manualOverrides = {}; // "fromId->toId@mode" -> segment（仅覆盖当前行程对应方向）
    var bannedEdges = {};     // "fromId->toId@mode" -> { reason, updatedAt }（禁用边绝不回退直线估算）

    function resolveProviderChain() {
      // 优先级：人工修正 > 已配置远程 > 本地样例（显式声明）
      var chain = [];
      if (providers.manual) chain.push(providers.manual);
      if (providers.remote && providers.remote.capabilities && providers.remote.capabilities.online) chain.push(providers.remote);
      if (providers.fixture) chain.push(providers.fixture);
      return chain;
    }

    function applyManualOverride(seg) {
      var ov = manualOverrides[C.segmentKey(seg.fromId, seg.toId, seg.mode)];
      if (!ov) return seg;
      // 手动调整仅覆盖当前行程对应方向（不反向生效）
      return Object.assign({}, seg, {
        minutes: ov.minutes,
        meters: ov.meters,
        status: "available",
        source: "manual",
        observedAt: ov.observedAt
      });
    }

    return {
      getMode: function () { return mode; },
      getCoordVersion: function () { return coordVersion; },
      getMatrixVersion: function () {
        return mode + "@" + coordVersion + "@" + (providers.fixture ? providers.fixture.matrixVersion : "no-fixture");
      },

      setMode: function (nextMode) {
        if (nextMode !== "walk" && nextMode !== "drive") {
          return { ok: false, error: C.err("invalid_input", "mode 必须为 walk/drive", false) };
        }
        var changed = nextMode !== mode;
        mode = nextMode; // 切换模式触发上层重算（缓存按 mode 隔离，天然不复用错误缓存）
        return { ok: true, changed: changed, mode: mode };
      },

      setCoordVersion: function (v) {
        coordVersion = String(v || "v0");
        cache.bumpCoordVersion(coordVersion);
        return { ok: true };
      },

      /* ---------------- 单条路段 ---------------- */
      getSegment: function (fromId, toId) {
        var ovKey = C.segmentKey(fromId, toId, mode);
        if (bannedEdges[ovKey]) {
          return {
            ok: true,
            segment: {
              fromId: String(fromId), toId: String(toId), mode: mode,
              minutes: null, meters: null, status: "unreachable",
              source: "manual_ban", observedAt: bannedEdges[ovKey].updatedAt, validUntil: null,
              reason: bannedEdges[ovKey].reason || "路段已禁用"
            },
            sourceChain: ["manual_ban"]
          };
        }
        if (manualOverrides[ovKey]) {
          var seg = manualOverrides[ovKey];
          return { ok: true, segment: seg, sourceChain: ["manual"] };
        }
        var chain = resolveProviderChain();
        var primarySource = chain.length && chain[0] && chain[0].source ? chain[0].source : "fixture";
        var cached = cache.get(fromId, toId, mode, primarySource);
        if (cached.hit && !cached.stale) {
          return { ok: true, segment: applyManualOverride(cached.segment), fromCache: true };
        }
        for (var i = 0; i < chain.length; i++) {
          var res = chain[i].getSegment(fromId, toId, mode);
          if (res && res.ok && res.segment) {
            var seg2 = res.segment;
            if (seg2.status !== "unknown" && seg2.status !== "unreachable") {
              cache.put(seg2);
            }
            return { ok: true, segment: applyManualOverride(seg2), fromCache: false };
          }
          if (res && res.ok && res.segment === null) continue;
        }
        // 全链无数据：unknown（未查询），绝不以直线距离替换
        return {
          ok: true,
          segment: {
            fromId: String(fromId), toId: String(toId), mode: mode,
            minutes: null, meters: null, status: "unknown",
            source: "local", observedAt: null, validUntil: null
          },
          fromCache: false
        };
      },

      /* ---------------- 批量构建引擎 edges ---------------- */
      buildEngineEdges: function (nodeIds, edgesOut) {
        var out = edgesOut || {};
        var meta = {};
        var missing = [];
        var unreachable = [];
        for (var i = 0; i < nodeIds.length; i++) {
          for (var j = 0; j < nodeIds.length; j++) {
            if (i === j) continue;
            var a = nodeIds[i], b = nodeIds[j];
            var res = this.getSegment(a, b);
            var seg = res.segment;
            meta[C.segmentKey(a, b, mode)] = seg;
            if (seg.status === "unreachable") { unreachable.push(a + "->" + b); continue; }
            if (seg.status === "unknown" || seg.minutes == null) { missing.push(a + "->" + b); continue; }
            out[a + "->" + b] = { minutes: seg.minutes, source: seg.source, meters: seg.meters };
          }
        }
        return { ok: true, edges: out, meta: meta, missingEdges: missing, unreachableEdges: unreachable, mode: mode, matrixVersion: this.getMatrixVersion() };
      },

      /* ---------------- 人工修正 ---------------- */
      setManualOverride: function (fromId, toId, minutes, meters) {
        var probe = C.validateSegment({
          fromId: fromId, toId: toId, mode: mode,
          minutes: minutes, meters: meters == null ? null : meters,
          status: "available", source: "manual", observedAt: new Date().toISOString(), validUntil: null
        });
        if (!probe.ok) return { ok: false, error: C.err("invalid_input", probe.reason, false) };
        manualOverrides[C.segmentKey(fromId, toId, mode)] = probe.ok ? {
          fromId: String(fromId), toId: String(toId), mode: mode,
          minutes: minutes, meters: meters == null ? null : meters,
          status: "available", source: "manual", observedAt: new Date().toISOString(), validUntil: null
        } : null;
        return { ok: true };
      },

      clearManualOverride: function (fromId, toId) {
        delete manualOverrides[C.segmentKey(fromId, toId, mode)];
        return { ok: true };
      },

      setBannedEdge: function (fromId, toId, reason) {
        var k = C.segmentKey(fromId, toId, mode);
        delete manualOverrides[k];
        bannedEdges[k] = { reason: String(reason || "道路封闭或禁用"), updatedAt: new Date().toISOString() };
        return { ok: true, key: k };
      },

      clearBannedEdge: function (fromId, toId) {
        delete bannedEdges[C.segmentKey(fromId, toId, mode)];
        return { ok: true };
      },

      listManualOverrides: function () {
        return Object.keys(manualOverrides).map(function (k) { return manualOverrides[k]; });
      },

      /* 模式差异说明（供切换展示） */
      describeModeChange: function (fromMode, toMode, nodeIds) {
        this.setMode(fromMode);
        var before = this.buildEngineEdges(nodeIds, {});
        this.setMode(toMode);
        var after = this.buildEngineEdges(nodeIds, {});
        // 统一去掉模式后缀比较方向差异
        var stripMode = function (k) { return k.split("@")[0]; };
        var beforeByDir = {};
        Object.keys(before.meta).forEach(function (k) { beforeByDir[stripMode(k)] = before.meta[k]; });
        var afterByDir = {};
        Object.keys(after.meta).forEach(function (k) { afterByDir[stripMode(k)] = after.meta[k]; });
        var diffs = [];
        Object.keys(beforeByDir).forEach(function (k) {
          var b = beforeByDir[k], a = afterByDir[k];
          if (!a) return;
          if (b.minutes !== a.minutes || b.status !== a.status) {
            diffs.push({ edge: k, before: b.minutes, after: a.minutes, statusBefore: b.status, statusAfter: a.status });
          }
        });
        return { diffs: diffs, missingAfter: after.missingEdges, unreachableAfter: after.unreachableEdges };
      },

      dispose: function () { cache.dispose(); }
    };
  }

  /* 可达性硬校验：未知距离不能证明满足步行硬上限 */
  function assertWalkLimitProvable(segment, maxMeters) {
    if (!segment) return { provable: false, reason: "missing_segment" };
    if (segment.status === "unknown" || segment.status === "stale") return { provable: false, reason: "no_data" };
    if (segment.status === "unreachable") return { provable: false, reason: "unreachable" };
    if (segment.meters == null) return { provable: false, reason: "no_meters" };
    return { provable: segment.meters <= maxMeters, meters: segment.meters };
  }

  return {
    createMatrix: createMatrix,
    assertWalkLimitProvable: assertWalkLimitProvable
  };
});
